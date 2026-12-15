/**
 * dogs-drive: Drive-Client (Ordner per Marker, Liste, Metadaten, Inhalt mit Range, multipart und resumable Upload,
 * 25-MB-Grenze ohne Rest in Drive, Ersetzen, Papierkorb, Freigabe-Property) und der Base-Dog, der nur liest und ohne
 * Verbindung klar antwortet. Drive ist eine Attrappe (test/support/fakeDrive.ts), kein Netz.
 *
 * Der Kennel-Lauf mit Lauf-Kontext braucht core >= 0.3.4; dieses Repo testet gegen genau einen core (noch 0.3.0).
 * Den echten Lauf (Freigabe, Nutzer-Namensraum, Katalog) prueft deshalb die Startup-Suite des Servers mit core 0.3.4;
 * hier laeuft der Lesevorgang (`leseDrive`) mit einem Kontext in der Form von core.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    DRIVE_MAX_BYTES,
    DriveClient,
    DriveDateienRetriever,
    DriveFehler,
    DriveQueryError,
    leseDrive,
    oeffentlicheAdresse,
    parseDriveQuery,
    setzeOeffentlicheBasis,
    type DriveNichtVerbunden,
    type DriveVerbunden,
} from '@martinschmieschek/slopdogs-dogs-drive';
import { FakeDrive, concat } from './support/fakeDrive';
import { MemoryCacheHandler } from './support/openMeteoKit';

const KIB = 1024;
const BASE = 'https://slopdogs.example/k/datei?datei=';
const PUBLIC_ID = 'AbCdEfGhIjKlMnOpQrStUv';

function bytes(n: number, seed = 7): Uint8Array {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = (i * 31 + seed) & 0xff;
    return out;
}

async function* pieces(data: Uint8Array, size: number): AsyncIterable<Uint8Array> {
    for (let i = 0; i < data.byteLength; i += size) yield data.subarray(i, i + size);
}

/** Ein Lauf-Kontext wie aus core: anonym, ohne Verbindung, oder mit der Attrappe als Verbindung. */
function kontext(drive: FakeDrive | null, opts: { anonym?: boolean; wirft?: string } = {}) {
    return {
        nutzerId: opts.anonym ? null : 'u1',
        anonym: !!opts.anonym,
        persoenlich: false,
        verbindung: async () => {
            if (opts.wirft) throw Object.assign(new Error('x'), { code: opts.wirft });
            return drive ? { art: 'google' as const, fetch: drive.fetch } : null;
        },
    };
}

test('Ordner: per Marker gesucht, Lesen legt keinen an, Schreiben legt genau einen an', async () => {
    const drive = new FakeDrive();
    drive.addFile({ name: 'SlopDogs', mimeType: 'application/vnd.google-apps.folder', appProperties: {} }); // gleicher Name, kein Marker
    const client = new DriveClient(drive.fetch);
    assert.deepEqual(await client.liste(), { dateien: [], naechsteSeite: null });
    assert.equal(drive.folderId(), null, 'Lesen legt keinen Ordner an');
    await client.ladeHoch({ name: 'a.txt', mimeType: 'text/plain' }, new TextEncoder().encode('hallo'));
    const ordner = drive.folderId();
    assert.ok(ordner);
    await client.ladeHoch({ name: 'b.txt', mimeType: 'text/plain' }, new TextEncoder().encode('du'));
    const neuerClient = new DriveClient(drive.fetch);
    await neuerClient.ladeHoch({ name: 'c.txt', mimeType: 'text/plain' }, new TextEncoder().encode('!'));
    const ordnerListe = [...drive.files.values()].filter((f) => f.appProperties.slopdogs === 'ordner');
    assert.equal(ordnerListe.length, 1, 'genau ein Ordner mit Marker');
    assert.equal([...drive.files.values()].filter((f) => f.parents.includes(ordner!)).length, 3);
});

test('Liste: nur Dateien mit Marker im Ordner, ohne Papierkorb; oeffentliche Adresse nur in gueltiger Form', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    const a = await client.ladeHoch({ name: 'bild.png', mimeType: 'image/png' }, bytes(100));
    const ordner = drive.folderId()!;
    drive.addFile({ name: 'fremd.txt', parents: [ordner], appProperties: {} });
    drive.addFile({ name: 'weg.txt', parents: [ordner], trashed: true });
    drive.addFile({
        name: 'boese.txt',
        parents: [ordner],
        appProperties: { slopdogs: 'datei', slopdogsOeffentlich: 'javascript:alert(1)' },
    });
    await client.setzeFreigabe(a.id, BASE + PUBLIC_ID);
    const { dateien } = await client.liste();
    assert.deepEqual(dateien.map((d) => d.name).sort(), ['bild.png', 'boese.txt']);
    const bild = dateien.find((d) => d.name === 'bild.png')!;
    assert.equal(bild.groesse, 100);
    assert.equal(bild.mimeType, 'image/png');
    assert.equal(bild.oeffentlich, BASE + PUBLIC_ID);
    assert.equal(dateien.find((d) => d.name === 'boese.txt')!.oeffentlich, null);
    await client.setzeFreigabe(a.id, null);
    assert.equal((await client.metadaten(a.id)).oeffentlich, null);
    await assert.rejects(client.setzeFreigabe(a.id, 'https://x/f/kurz'), (e: DriveFehler) => e.code === 'ungueltig');
    // 0.4.0: die alte Form wird nicht mehr geschrieben ...
    await assert.rejects(client.setzeFreigabe(a.id, 'https://slopdogs.example/f/' + PUBLIC_ID), (e: DriveFehler) => e.code === 'ungueltig');
    // ... und eine gespeicherte alte Adresse nie gezeigt: aus ihr wird die neue Form gebaut (Ursprung + ID).
    drive.files.get(a.id)!.appProperties.slopdogsOeffentlich = 'https://slopdogs.example/f/' + PUBLIC_ID;
    assert.equal((await client.metadaten(a.id)).oeffentlich, BASE + PUBLIC_ID);
    drive.files.get(a.id)!.appProperties.slopdogsOeffentlich = 'https://slopdogs.example/f/' + PUBLIC_ID + 'x';
    assert.equal((await client.metadaten(a.id)).oeffentlich, null, 'unbekannte Form: keine Adresse');
});

test('Oeffentliche Adresse 0.4.0: mit der Basis des Hosts gebaut, ersatzweise mit dem gespeicherten Ursprung', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    const a = await client.ladeHoch({ name: 'b.png', mimeType: 'image/png' }, bytes(10));
    drive.files.get(a.id)!.appProperties.slopdogsOeffentlich = 'https://alt.example/f/' + PUBLIC_ID;
    setzeOeffentlicheBasis(() => 'https://neu.example');
    try {
        assert.equal((await client.metadaten(a.id)).oeffentlich, 'https://neu.example/k/datei?datei=' + PUBLIC_ID);
        setzeOeffentlicheBasis(() => 'https://neu.example/');
        assert.equal((await client.metadaten(a.id)).oeffentlich, 'https://neu.example/k/datei?datei=' + PUBLIC_ID, 'Schraegstrich am Ende');
        setzeOeffentlicheBasis(() => 'https://neu.example/pfad');
        assert.equal(
            (await client.metadaten(a.id)).oeffentlich,
            'https://alt.example/k/datei?datei=' + PUBLIC_ID,
            'kaputte Basis: Ursprung',
        );
    } finally {
        setzeOeffentlicheBasis(null);
    }
    assert.equal(oeffentlicheAdresse('zu-kurz', 'https://x.example'), null);
});

test('Liste blaettert mit naechsteSeite', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    for (let i = 0; i < 5; i++) await client.ladeHoch({ name: `d${i}.txt`, mimeType: 'text/plain' }, bytes(3));
    const eins = await client.liste({ anzahl: 2 });
    assert.equal(eins.dateien.length, 2);
    assert.ok(eins.naechsteSeite);
    const zwei = await client.liste({ anzahl: 2, seite: eins.naechsteSeite });
    assert.equal(zwei.dateien.length, 2);
    await assert.rejects(client.liste({ seite: 'mit leerzeichen' }), (e: DriveFehler) => e.code === 'ungueltig');
});

test('Metadaten: fremd, Papierkorb und unbekannt → nicht_gefunden; ungueltige ID ohne Aufruf', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    const fremd = drive.addFile({ name: 'x', appProperties: {} });
    const weg = drive.addFile({ name: 'y', trashed: true });
    for (const id of [fremd.id, weg.id, 'unbekannt0000000']) {
        await assert.rejects(client.metadaten(id), (e: DriveFehler) => e.code === 'nicht_gefunden' && e.status === 404);
    }
    const vorher = drive.calls.length;
    for (const id of ['../x', 'a', 'abc/def0000000', 'abc?alt=media00']) {
        await assert.rejects(client.metadaten(id), (e: DriveFehler) => e.code === 'ungueltig');
        await assert.rejects(client.inhalt(id), (e: DriveFehler) => e.code === 'ungueltig');
    }
    assert.equal(drive.calls.length, vorher, 'keine Anfrage mit ungueltiger ID');
});

test('Inhalt: ganz (200) und mit Range (206), Range wird geprueft', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    const data = bytes(1000);
    const d = await client.ladeHoch({ name: 'f.bin', mimeType: 'application/octet-stream' }, data);
    const ganz = await client.inhalt(d.id);
    assert.equal(ganz.status, 200);
    assert.deepEqual(new Uint8Array(await ganz.arrayBuffer()), data);
    const teil = await client.inhalt(d.id, { range: 'bytes=10-19' });
    assert.equal(teil.status, 206);
    assert.equal(teil.headers.get('content-range'), 'bytes 10-19/1000');
    assert.deepEqual(new Uint8Array(await teil.arrayBuffer()), data.subarray(10, 20));
    await assert.rejects(client.inhalt(d.id, { range: 'bytes=0-1,5-6' }), (e: DriveFehler) => e.code === 'bereich_ungueltig');
    await assert.rejects(
        client.inhalt(d.id, { range: 'bytes=5000-' }),
        (e: DriveFehler) => e.code === 'bereich_ungueltig' && e.status === 416,
    );
});

test('Upload: klein per multipart (ein Aufruf), gross resumable in Stuecken, Inhalt identisch', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch, { stueckBytes: 256 * KIB });
    await client.ordnerId(true);
    const klein = bytes(200 * KIB);
    drive.calls.length = 0;
    const k = await client.ladeHoch({ name: 'klein.bin', mimeType: 'application/octet-stream' }, klein);
    assert.equal(drive.calls.length, 1);
    assert.match(drive.calls[0].url, /uploadType=multipart/);
    assert.deepEqual(drive.files.get(k.id)!.content, klein);
    assert.equal(drive.files.get(k.id)!.appProperties.slopdogs, 'datei');

    const gross = bytes(1000 * KIB, 3);
    drive.calls.length = 0;
    const g = await client.ladeHochStrom({ name: 'gross.bin', mimeType: 'video/mp4' }, pieces(gross, 64 * KIB));
    assert.deepEqual(drive.files.get(g.id)!.content, gross);
    assert.equal(g.mimeType, 'video/mp4');
    assert.match(drive.calls[0].url, /uploadType=resumable/);
    const puts = drive.calls.filter((c) => c.method === 'PUT');
    assert.equal(puts.length, 4, '3 Zwischenstuecke zu 256 KiB, dann der Rest mit Gesamtgroesse');
    assert.equal(puts[0].headers['content-range'], `bytes 0-${256 * KIB - 1}/*`);
    assert.equal(puts[3].headers['content-range'], `bytes ${768 * KIB}-${1000 * KIB - 1}/${1000 * KIB}`);
});

test('Upload resumable: Drive bestaetigt weniger → der Rest wird nachgesendet', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch, { stueckBytes: 256 * KIB });
    drive.acceptOnly = 1000;
    const data = bytes(600 * KIB, 5);
    const d = await client.ladeHochStrom({ name: 'r.bin', mimeType: 'application/octet-stream' }, pieces(data, 100 * KIB));
    assert.deepEqual(drive.files.get(d.id)!.content, data);
});

test('Grenze: mehr als maxBytes → zu_gross, Sitzung verworfen, keine Datei; beim Ersetzen bleibt der alte Inhalt', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch, { stueckBytes: 256 * KIB });
    await client.ordnerId(true);
    const vorher = drive.files.size;
    await assert.rejects(
        client.ladeHochStrom({ name: 'zu.bin', mimeType: 'application/octet-stream' }, pieces(bytes(900 * KIB), 64 * KIB), {
            maxBytes: 800 * KIB,
        }),
        (e: DriveFehler) => e.code === 'zu_gross' && e.status === 413,
    );
    assert.equal(drive.files.size, vorher, 'keine Datei entstanden');
    assert.equal(drive.sessions.size, 0, 'Sitzung verworfen');
    assert.ok(drive.calls.some((c) => c.method === 'DELETE' && /upload_id=/.test(c.url)));

    const alt = await client.ladeHoch({ name: 'alt.txt', mimeType: 'text/plain' }, new TextEncoder().encode('alt'));
    await assert.rejects(
        client.ladeHochStrom({ name: 'alt.txt', mimeType: 'text/plain', ersetzeId: alt.id }, pieces(bytes(900 * KIB), 64 * KIB), {
            maxBytes: 800 * KIB,
        }),
        (e: DriveFehler) => e.code === 'zu_gross',
    );
    assert.equal(new TextDecoder().decode(drive.files.get(alt.id)!.content), 'alt');
    await assert.rejects(
        client.ladeHoch({ name: 'x', mimeType: 'text/plain' }, bytes(10), { maxBytes: 5 }),
        (e: DriveFehler) => e.code === 'zu_gross',
    );
    assert.equal(DRIVE_MAX_BYTES, 25 * 1024 * 1024);
});

test('Ersetzen: gleiche ID, neuer Inhalt; nur Dateien von SlopDogs', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    const d = await client.ladeHoch({ name: 'n.txt', mimeType: 'text/plain' }, new TextEncoder().encode('eins'));
    const e = await client.ladeHoch({ name: 'n.txt', mimeType: 'text/plain', ersetzeId: d.id }, new TextEncoder().encode('zwei'));
    assert.equal(e.id, d.id);
    assert.equal(new TextDecoder().decode(drive.files.get(d.id)!.content), 'zwei');
    const fremd = drive.addFile({ name: 'fremd', appProperties: {} });
    await assert.rejects(
        client.ladeHoch({ name: 'f', mimeType: 'text/plain', ersetzeId: fremd.id }, bytes(3)),
        (err: DriveFehler) => err.code === 'nicht_gefunden',
    );
});

test('Name und Typ werden geprueft; Google-eigene Typen sind keine Dateien', async () => {
    assert.equal(DriveClient.pruefeMimeType(''), 'application/octet-stream');
    assert.equal(DriveClient.pruefeMimeType('Image/PNG; charset=x'), 'image/png');
    assert.throws(() => DriveClient.pruefeMimeType('application/vnd.google-apps.folder'), DriveFehler);
    assert.throws(() => DriveClient.pruefeMimeType('text/html\r\nx-evil: 1'), DriveFehler);
    assert.throws(() => DriveClient.pruefeName(''), DriveFehler);
    assert.throws(() => DriveClient.pruefeName('a\nb'), DriveFehler);
    assert.throws(() => DriveClient.pruefeName('x'.repeat(256)), DriveFehler);
    assert.equal(DriveClient.pruefeName('  Foto 1.jpg '), 'Foto 1.jpg');
});

test('Loeschen legt in den Papierkorb; danach nicht mehr in Liste und Metadaten', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    const d = await client.ladeHoch({ name: 'l.txt', mimeType: 'text/plain' }, bytes(4));
    await client.loesche(d.id);
    assert.equal(drive.files.get(d.id)!.trashed, true);
    assert.deepEqual((await client.liste()).dateien, []);
    await assert.rejects(client.metadaten(d.id), (e: DriveFehler) => e.code === 'nicht_gefunden');
});

test('Fehler: 401 → verbindung_ungueltig, 403 storageQuotaExceeded → speicher_voll; der Client setzt nie Authorization', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    await client.ladeHoch({ name: 'x.txt', mimeType: 'text/plain' }, bytes(2));
    drive.failWith = 401;
    await assert.rejects(new DriveClient(drive.fetch).liste(), (e: DriveFehler) => e.code === 'verbindung_ungueltig' && e.status === 401);
    const quota = new Response(JSON.stringify({ error: { errors: [{ reason: 'storageQuotaExceeded' }] } }), { status: 403 });
    assert.equal((await DriveClient.fehlerAus(quota)).code, 'speicher_voll');
    assert.ok(drive.calls.every((c) => !('authorization' in c.headers)));
});

test('ETag: MD5 von Drive, sonst Version', () => {
    assert.equal(
        DriveClient.etagVon({ id: 'abcdefghijkl', md5: 'D41D8CD98F00B204E9800998ECF8427E', version: '3' }),
        '"d41d8cd98f00b204e9800998ecf8427e"',
    );
    assert.equal(DriveClient.etagVon({ id: 'abcdefghijkl', md5: null, version: '3' }), '"v3-abcdefghijkl"');
});

// ---------------------------------------------------------------------------------------------- Base-Dog

test('Dog: static anmeldung in der Form des Katalogs (drive.file kurz), setLaufKontext vorhanden', () => {
    const anmeldung = (DriveDateienRetriever as unknown as { anmeldung: { art: string; rechte: string[]; wozu: string }[] }).anmeldung;
    assert.deepEqual(
        anmeldung.map((a) => [a.art, a.rechte]),
        [['google', ['drive.file']]],
    );
    // dieselbe Regel wie core anmeldungenOf (RECHT_RX): eine volle Scope-URL fiele dort still weg
    for (const recht of anmeldung[0].rechte) assert.match(recht, /^[a-z][a-z0-9._-]{0,127}$/);
    assert.ok(anmeldung[0].wozu.length > 10);
    assert.equal(typeof new DriveDateienRetriever().setLaufKontext, 'function');
    assert.equal((DriveDateienRetriever as unknown as { cacheClass: string }).cacheClass, 'persoenlich');
    assert.match(String((DriveDateienRetriever as unknown as { mcpGuidance: string }).mcpGuidance), /NUR/);
});

test('Dog ohne Verbindung: kein Kontext, anonym, nicht verbunden, abgelaufen — Antwort statt Fehler, mit Verbinden-Pfad', async () => {
    const faelle: [ReturnType<typeof kontext> | undefined, DriveNichtVerbunden['grund']][] = [
        [undefined, 'kein_kontext'],
        [kontext(new FakeDrive(), { anonym: true }), 'anonym'],
        [kontext(null), 'nicht_verbunden'],
        [kontext(null, { wirft: 'verbindung_ungueltig' }), 'verbindung_ungueltig'],
        [kontext(null, { wirft: 'nicht_verbunden' }), 'nicht_verbunden'],
    ];
    for (const [k, grund] of faelle) {
        const r = (await leseDrive(k, parseDriveQuery({}))) as DriveNichtVerbunden;
        assert.equal(r.verbunden, false);
        assert.equal(r.grund, grund);
        // 0.4.0: der Verbinden-Pfad nur, wo Verbinden hilft — nie anonym oder ohne Kontext.
        assert.equal(r.verbindenPfad, grund === 'anonym' || grund === 'kein_kontext' ? undefined : '/auth/verbinden/google');
    }
    const abgelaufen = new FakeDrive();
    abgelaufen.failWith = 401;
    const r = (await leseDrive(kontext(abgelaufen), parseDriveQuery({}))) as DriveNichtVerbunden;
    assert.equal(r.grund, 'verbindung_ungueltig');
});

test('Dog liest nur: Liste, Metadaten, Text bis 1 MB — jeder Aufruf an Drive ist ein GET', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    const t = await client.ladeHoch({ name: 'notiz.md', mimeType: 'text/markdown' }, new TextEncoder().encode('# Hallo'));
    const b = await client.ladeHoch({ name: 'bild.png', mimeType: 'image/png' }, bytes(50));
    const gross = await client.ladeHoch({ name: 'gross.txt', mimeType: 'text/plain' }, bytes(1024 * 1024 + 1));
    drive.calls.length = 0;
    const cache = new MemoryCacheHandler().asHandler();

    const liste = (await leseDrive(kontext(drive), parseDriveQuery({}), cache)) as DriveVerbunden;
    assert.equal(liste.verbunden, true);
    assert.equal(liste.dateien!.length, 3);
    const meta = (await leseDrive(kontext(drive), parseDriveQuery({ datei: b.id }), cache)) as DriveVerbunden;
    assert.equal(meta.datei!.name, 'bild.png');
    const text = (await leseDrive(kontext(drive), parseDriveQuery({ datei: t.id, inhalt: 'text' }), cache)) as DriveVerbunden;
    assert.equal(text.text, '# Hallo');
    const keinText = (await leseDrive(kontext(drive), parseDriveQuery({ datei: b.id, inhalt: 'text' }), cache)) as DriveVerbunden;
    assert.equal(keinText.fehler!.code, 'kein_text');
    const zuGross = (await leseDrive(kontext(drive), parseDriveQuery({ datei: gross.id, inhalt: 'text' }), cache)) as DriveVerbunden;
    assert.equal(zuGross.fehler!.code, 'zu_gross');
    assert.ok(drive.calls.length > 0);
    assert.ok(
        drive.calls.every((c) => c.method === 'GET'),
        `nur GET: ${drive.calls.map((c) => c.method).join(',')}`,
    );

    // zweiter Aufruf aus dem Cache: keine neue Anfrage
    const n = drive.calls.length;
    await leseDrive(kontext(drive), parseDriveQuery({}), cache);
    assert.equal(drive.calls.length, n);
});

test('Abfrage: nur datei, inhalt=text, seite — Schreib-Parameter gibt es nicht', () => {
    assert.deepEqual(parseDriveQuery({}), { datei: null, inhalt: null, seite: null, bereich: null });
    assert.equal(parseDriveQuery({ bereich: 'Kennel' }).bereich, 'kennel');
    assert.throws(() => parseDriveQuery({ bereich: 'alles' }), DriveQueryError);
    assert.throws(() => parseDriveQuery({ datei: '../etc' }), DriveQueryError);
    assert.throws(() => parseDriveQuery({ inhalt: 'text' }), DriveQueryError);
    assert.throws(() => parseDriveQuery({ datei: 'abcdefghijkl', inhalt: 'loeschen' }), DriveQueryError);
    const mitMuell = parseDriveQuery({ aktion: 'loeschen', freigeben: 'ja' } as unknown as Record<string, string>);
    assert.deepEqual(mitMuell, { datei: null, inhalt: null, seite: null, bereich: null });
});

test('Grosse Datei aus Teilen: hoechstens ein Stueck im Puffer (Zusammensetzen korrekt ueber Teilgrenzen)', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch, { stueckBytes: 256 * KIB });
    const data = bytes(256 * KIB * 2 + 1, 9);
    const d = await client.ladeHochStrom({ name: 'g.bin', mimeType: 'application/octet-stream' }, pieces(data, 100_000));
    assert.deepEqual(drive.files.get(d.id)!.content, data);
    assert.deepEqual(concat([data.subarray(0, 3), data.subarray(3)]), data);
});

test('Fehlergrund bleibt erhalten: Speicher voll beim resumable Stueck → speicher_voll, Drosselung → drive_ausgelastet; Sitzung verworfen', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch, { stueckBytes: 256 * KIB });
    const fehler = (reason: string) =>
        new Response(JSON.stringify({ error: { code: 403, errors: [{ reason }] } }), {
            status: 403,
            headers: { 'content-type': 'application/json' },
        });
    drive.stoerung = (u, m) => (m === 'PUT' && u.searchParams.has('upload_id') ? fehler('storageQuotaExceeded') : null);
    await assert.rejects(
        client.ladeHochStrom({ name: 'voll.bin', mimeType: 'application/octet-stream' }, pieces(bytes(700 * KIB), 64 * KIB)),
        (e: DriveFehler) => e.code === 'speicher_voll' && e.status === 507,
    );
    assert.equal(drive.sessions.size, 0, 'Sitzung verworfen');
    drive.stoerung = (u, m) => (m === 'GET' && u.searchParams.get('alt') === 'media' ? fehler('rateLimitExceeded') : null);
    const d = drive.addFile({ name: 'x.txt', parents: [], appProperties: { slopdogs: 'datei' }, content: new TextEncoder().encode('x') });
    await assert.rejects(client.inhalt(d.id), (e: DriveFehler) => e.code === 'drive_ausgelastet' && e.status === 503);
});

test('Liste ueber den Marker: Dateien aus zwei Ordnern (Wettlauf beim ersten Upload) bleiben sichtbar', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    const a = drive.addFile({
        name: 'SlopDogs',
        mimeType: 'application/vnd.google-apps.folder',
        parents: [],
        appProperties: { slopdogs: 'ordner' },
    });
    const b = drive.addFile({
        name: 'SlopDogs',
        mimeType: 'application/vnd.google-apps.folder',
        parents: [],
        appProperties: { slopdogs: 'ordner' },
    });
    drive.addFile({ name: 'eins.txt', parents: [a.id], appProperties: { slopdogs: 'datei' } });
    drive.addFile({ name: 'zwei.txt', parents: [b.id], appProperties: { slopdogs: 'datei' } });
    const namen = (await client.liste()).dateien.map((d) => d.name).sort();
    assert.deepEqual(namen, ['eins.txt', 'zwei.txt']);
});

// ------------------------------------------------------------------ 0.2.0: Freigabe in Drive, Download ohne Verbindung

const OEFFENTLICH_HOST = 'https://drive.usercontent.google.com';

function antwort(status: number, body: string | Uint8Array | null, headers: Record<string, string>): Response {
    return new Response(body, { status, headers });
}

test('oeffentlichMachen: anyone/reader, nicht auffindbar, idempotent; Entziehen loescht, auch zweimal', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    const d = await client.ladeHoch({ name: 'ton.mp3', mimeType: 'audio/mpeg' }, bytes(500));
    await client.oeffentlichMachen(d.id);
    assert.deepEqual(drive.permissions.get(d.id), [{ id: 'anyoneWithLink', type: 'anyone', role: 'reader', allowFileDiscovery: false }]);
    const posts = () => drive.calls.filter((c) => c.method === 'POST' && c.url.includes('/permissions')).length;
    assert.equal(posts(), 1);
    await client.oeffentlichMachen(d.id);
    assert.equal(posts(), 1, 'zweites Freigeben legt keine zweite Berechtigung an');
    assert.equal(drive.permissions.get(d.id)!.length, 1);

    await client.oeffentlichEntziehen(d.id);
    assert.equal(drive.istOeffentlich(d.id), false);
    await client.oeffentlichEntziehen(d.id); // nichts mehr da: kein Fehler
    // Eine Berechtigung, die zwischen Liste und Loeschen verschwindet (404), gilt als erledigt.
    drive.permissions.set(d.id, [{ id: 'anyoneWithLink', type: 'anyone', role: 'reader' }]);
    drive.stoerung = (u, method) =>
        method === 'DELETE' && u.pathname.endsWith('/permissions/anyoneWithLink')
            ? new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 })
            : null;
    await client.oeffentlichEntziehen(d.id);
    drive.stoerung = null;
});

test('oeffentlichMachen: nur Dateien von SlopDogs (Marker), ungueltige ID ohne Aufruf; Rechte-Fehler klar', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    const fremd = drive.addFile({ name: 'fremd.png', appProperties: {} });
    await assert.rejects(client.oeffentlichMachen(fremd.id), (e: DriveFehler) => e.code === 'nicht_gefunden');
    assert.equal(drive.istOeffentlich(fremd.id), false);
    const vorher = drive.calls.length;
    for (const id of ['../x', 'abc/def0000000', 'a']) {
        await assert.rejects(client.oeffentlichMachen(id), (e: DriveFehler) => e.code === 'ungueltig');
        await assert.rejects(client.oeffentlichEntziehen(id), (e: DriveFehler) => e.code === 'ungueltig');
    }
    assert.equal(drive.calls.length, vorher);
    const d = await client.ladeHoch({ name: 'a.png', mimeType: 'image/png' }, bytes(10));
    drive.stoerung = (u, method) =>
        method === 'POST' && u.pathname.endsWith('/permissions')
            ? new Response(JSON.stringify({ error: { code: 403, errors: [{ reason: 'cannotShareTeamDriveWithNonGoogleAccounts' }] } }), {
                  status: 403,
              })
            : null;
    await assert.rejects(client.oeffentlichMachen(d.id), (e: DriveFehler) => e.code === 'keine_rechte' && e.status === 403);
    assert.equal(drive.istOeffentlich(d.id), false);
});

test('ladeOeffentlich: ganz (200) und Bereich (206), nur der eine Host, ohne Umleitung, ohne Zugang', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    const data = bytes(2000);
    const d = await client.ladeHoch({ name: 'ton.mp3', mimeType: 'audio/mpeg' }, data);
    await client.oeffentlichMachen(d.id);
    const ganz = await DriveClient.ladeOeffentlich(d.id, drive.oeffentlichFetch, { erwarteteGroesse: 2000, erwarteterTyp: 'audio/mpeg' });
    assert.equal(ganz.status, 200);
    assert.deepEqual(new Uint8Array(await ganz.arrayBuffer()), data);
    const teil = await DriveClient.ladeOeffentlich(d.id, drive.oeffentlichFetch, { range: 'bytes=100-199', erwarteteGroesse: 2000 });
    assert.equal(teil.status, 206);
    assert.deepEqual(new Uint8Array(await teil.arrayBuffer()), data.subarray(100, 200));
    const ende = await DriveClient.ladeOeffentlich(d.id, drive.oeffentlichFetch, { range: 'bytes=-10', erwarteteGroesse: 2000 });
    assert.equal(ende.status, 206);
    assert.deepEqual(new Uint8Array(await ende.arrayBuffer()), data.subarray(1990));

    const aufruf = drive.oeffentlichCalls[0];
    const url = new URL(aufruf.url);
    assert.equal(url.origin, OEFFENTLICH_HOST);
    assert.equal(url.pathname, '/download');
    assert.deepEqual([...url.searchParams.keys()].sort(), ['export', 'id']);
    assert.equal(aufruf.init.redirect, 'manual');
    assert.equal(aufruf.init.credentials, 'omit');
    const koepfe = new Headers(aufruf.init.headers);
    assert.equal(koepfe.get('authorization'), null);
    assert.equal(koepfe.get('cookie'), null);
    assert.equal(koepfe.get('accept-encoding'), 'identity', 'ungepackt verlangt');
    assert.equal(drive.calls.filter((c) => c.url.includes('alt=media')).length, 0, 'kein Abruf ueber die Verbindung');

    await assert.rejects(
        DriveClient.ladeOeffentlich(d.id, drive.oeffentlichFetch, { range: 'bytes=5000-', erwarteteGroesse: 2000 }),
        (e: DriveFehler) => e.code === 'bereich_ungueltig' && e.status === 416,
    );
    await assert.rejects(
        DriveClient.ladeOeffentlich(d.id, drive.oeffentlichFetch, { range: 'bytes=0-1,4-5' }),
        (e: DriveFehler) => e.code === 'bereich_ungueltig',
    );
    const vorher = drive.oeffentlichCalls.length;
    for (const id of ['../x', 'abc&id=000000000', 'a b c d e f g h']) {
        await assert.rejects(DriveClient.ladeOeffentlich(id, drive.oeffentlichFetch), (e: DriveFehler) => e.code === 'ungueltig');
    }
    assert.equal(drive.oeffentlichCalls.length, vorher, 'keine Anfrage mit ungueltiger ID');
});

test('ladeOeffentlich: nicht (mehr) freigegeben → nicht_oeffentlich, ohne die Drive-ID in der Meldung', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    const d = await client.ladeHoch({ name: 'privat.png', mimeType: 'image/png' }, bytes(50));
    await assert.rejects(
        DriveClient.ladeOeffentlich(d.id, drive.oeffentlichFetch, { erwarteteGroesse: 50 }),
        (e: DriveFehler) => e.code === 'nicht_oeffentlich' && e.status === 404 && !e.message.includes(d.id),
    );
    await client.oeffentlichMachen(d.id);
    await DriveClient.ladeOeffentlich(d.id, drive.oeffentlichFetch, { erwarteteGroesse: 50 }).then((r) => r.arrayBuffer());
    await client.oeffentlichEntziehen(d.id);
    await assert.rejects(DriveClient.ladeOeffentlich(d.id, drive.oeffentlichFetch), (e: DriveFehler) => e.code === 'nicht_oeffentlich');
});

test('ladeOeffentlich: HTML-Seite, Umleitung, falsche Laenge, falscher Bereich werden nie als Datei geliefert', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    const d = await client.ladeHoch({ name: 'bild.png', mimeType: 'image/png' }, bytes(300));
    await client.oeffentlichMachen(d.id);
    const opt = { erwarteteGroesse: 300, erwarteterTyp: 'image/png' };
    let abgebrochen = 0;
    const mitAbbruch = (res: Response): Response => {
        const body = new ReadableStream<Uint8Array>({
            start(c) {
                c.enqueue(new TextEncoder().encode('<html>Google Drive - Quota exceeded</html>'));
            },
            cancel() {
                abgebrochen++;
            },
        });
        return new Response(body, { status: res.status, headers: res.headers });
    };
    const html = { 'content-type': 'text/html; charset=utf-8' };
    const faelle: [string, Response, Partial<typeof opt> & { range?: string }][] = [
        ['Quota-Seite als 200 HTML ohne attachment', mitAbbruch(antwort(200, null, html)), opt],
        [
            'Virus-Scan-Seite: HTML mit attachment, aber PNG erwartet',
            antwort(200, '<html>scan</html>', { ...html, 'content-disposition': 'attachment' }),
            opt,
        ],
        ['XHTML', antwort(200, '<html/>', { 'content-type': 'application/xhtml+xml', 'content-disposition': 'attachment' }), opt],
        ['Binaer ohne attachment', antwort(200, bytes(300), { 'content-type': 'image/png', 'content-length': '300' }), opt],
        [
            'Laenge passt nicht',
            antwort(200, bytes(299), { 'content-type': 'image/png', 'content-disposition': 'attachment', 'content-length': '299' }),
            opt,
        ],
        ['Laenge fehlt', antwort(200, bytes(300), { 'content-type': 'image/png', 'content-disposition': 'attachment' }), opt],
        [
            '206 ohne Range-Anfrage',
            antwort(206, bytes(10), { 'content-type': 'image/png', 'content-disposition': 'attachment', 'content-range': 'bytes 0-9/300' }),
            opt,
        ],
        [
            '206 anderer Start',
            antwort(206, bytes(10), {
                'content-type': 'image/png',
                'content-disposition': 'attachment',
                'content-range': 'bytes 0-9/300',
                'content-length': '10',
            }),
            { ...opt, range: 'bytes=10-19' },
        ],
        [
            '206 andere Gesamtgroesse',
            antwort(206, bytes(10), {
                'content-type': 'image/png',
                'content-disposition': 'attachment',
                'content-range': 'bytes 10-19/999',
                'content-length': '10',
            }),
            { ...opt, range: 'bytes=10-19' },
        ],
    ];
    for (const [name, res, o] of faelle) {
        drive.oeffentlichStoerung = () => res;
        await assert.rejects(
            DriveClient.ladeOeffentlich(d.id, drive.oeffentlichFetch, o),
            (e: DriveFehler) => e.code === 'keine_datei' && !e.message.includes(d.id),
            name,
        );
    }
    assert.equal(abgebrochen, 1, 'der Body einer abgelehnten Antwort wird abgebrochen');

    for (const [status, code] of [
        [302, 'nicht_oeffentlich'],
        [303, 'nicht_oeffentlich'],
        [403, 'nicht_oeffentlich'],
        [429, 'drive_ausgelastet'],
        [500, 'drive_fehler'],
    ] as const) {
        drive.oeffentlichStoerung = () => antwort(status, '<html/>', { ...html, location: 'https://accounts.google.com/x' });
        await assert.rejects(
            DriveClient.ladeOeffentlich(d.id, drive.oeffentlichFetch, opt),
            (e: DriveFehler) => e.code === code,
            String(status),
        );
    }

    // Eine echte HTML-Datei (erwartet text/html) darf HTML sein — mit attachment und passender Laenge.
    const seite = new TextEncoder().encode('<p>hallo</p>');
    drive.oeffentlichStoerung = () =>
        antwort(200, seite, {
            'content-type': 'text/html',
            'content-disposition': 'attachment; filename="a.html"',
            'content-length': String(seite.byteLength),
        });
    const ok = await DriveClient.ladeOeffentlich(d.id, drive.oeffentlichFetch, {
        erwarteteGroesse: seite.byteLength,
        erwarteterTyp: 'text/html',
    });
    assert.equal(await ok.text(), '<p>hallo</p>');
    drive.oeffentlichStoerung = null;
});

test('ladeOeffentlich: Frist bis zu den Kopfzeilen; Abbruch des Aufrufers', async () => {
    const haengt = (_url: string, init: RequestInit = {}) =>
        new Promise<Response>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    const id = 'abcdefghijklmnop';
    await assert.rejects(
        DriveClient.ladeOeffentlich(id, haengt, { kopfFristMs: 20 }),
        (e: DriveFehler) => e.code === 'oeffentlich_nicht_erreichbar',
    );
    const ac = new AbortController();
    const laeuft = DriveClient.ladeOeffentlich(id, haengt, { signal: ac.signal, kopfFristMs: 60_000 });
    ac.abort();
    await assert.rejects(laeuft, (e: DriveFehler) => e.code === 'oeffentlich_nicht_erreichbar');
    assert.equal(DriveClient.OEFFENTLICH_DOWNLOAD, `${OEFFENTLICH_HOST}/download`);
});

test('ladeOeffentlich: gepackte Antwort und ein laengerer Bereich als verlangt werden abgelehnt', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    const d = await client.ladeHoch({ name: 'a.txt', mimeType: 'text/plain' }, bytes(400));
    await client.oeffentlichMachen(d.id);
    const datei = { 'content-type': 'text/plain', 'content-disposition': 'attachment' };
    drive.oeffentlichStoerung = () => antwort(200, bytes(400), { ...datei, 'content-encoding': 'gzip', 'content-length': '400' });
    await assert.rejects(
        DriveClient.ladeOeffentlich(d.id, drive.oeffentlichFetch, { erwarteteGroesse: 400 }),
        (e: DriveFehler) => e.code === 'keine_datei',
    );
    drive.oeffentlichStoerung = () => antwort(206, bytes(20), { ...datei, 'content-range': 'bytes 10-29/400', 'content-length': '20' });
    await assert.rejects(
        DriveClient.ladeOeffentlich(d.id, drive.oeffentlichFetch, { range: 'bytes=10-19', erwarteteGroesse: 400 }),
        (e: DriveFehler) => e.code === 'keine_datei',
    );
    drive.oeffentlichStoerung = null;
    const ok = await DriveClient.ladeOeffentlich(d.id, drive.oeffentlichFetch, { range: 'bytes=10-', erwarteteGroesse: 400 });
    assert.equal(ok.status, 206);
    assert.equal(ok.headers.get('content-range'), 'bytes 10-399/400');
});

test('dateiDienst: der Server findet Client, Fehlerklasse und Grenze an der Dog-Klasse', () => {
    const dienst = DriveDateienRetriever.dateiDienst;
    assert.equal(dienst.version, 1);
    assert.equal(dienst.DriveClient, DriveClient);
    assert.equal(dienst.DriveFehler, DriveFehler);
    assert.equal(dienst.maxBytes, DRIVE_MAX_BYTES);
    assert.ok(Object.isFrozen(dienst));
});

test('Papierkorb: oeffentlich weiter erreichbar (wie Google), metadaten nicht_gefunden, oeffentlichEntziehen wirkt', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    const d = await client.ladeHoch({ name: 'p.txt', mimeType: 'text/plain' }, bytes(40));
    await client.oeffentlichMachen(d.id);
    drive.files.get(d.id)!.trashed = true;
    const res = await DriveClient.ladeOeffentlich(d.id, drive.oeffentlichFetch, { erwarteteGroesse: 40 });
    assert.equal(res.status, 200, 'Google liefert Dateien im Papierkorb ueber den Link weiter');
    await res.body?.cancel();
    await assert.rejects(client.metadaten(d.id), (e: DriveFehler) => e.code === 'nicht_gefunden');
    await client.oeffentlichEntziehen(d.id);
    assert.equal(drive.istOeffentlich(d.id), false);
    await assert.rejects(
        DriveClient.ladeOeffentlich(d.id, drive.oeffentlichFetch, { erwarteteGroesse: 40 }),
        (e: DriveFehler) => e.code === 'nicht_oeffentlich',
    );
});
