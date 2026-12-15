/**
 * dogs-drive 0.4.0 (Teil 8 / Teil 5): der richtige Grund ohne Verbindung (core 0.3.8 `verbindungsLuecke`/`ablageLuecke`),
 * die Datei-Grenze des Besitzers (`dateiGrenzen`), der Kennel-Ordner (`SlopDogs/<kennel>`): Ablegen nur durch den
 * Besitzer, Liste je Kennel, die beschraenkte Lese-Verbindung im Lauf (`kennelVerbindung`, `bereich=kennel`), und ein
 * Lauf ueberschreibt nie, was der Besitzer selbst dort abgelegt hat. Drive und Host sind Attrappen, kein Netz.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    DriveAblageFehler,
    base64Bytes,
    DriveClient,
    erzeugeDateienPlugin,
    legeAb,
    leseDrive,
    parseDriveQuery,
    type DateienPluginInstanz,
    type DriveLaufKontext,
    type DriveLuecke,
    type DriveNichtVerbunden,
    type DriveVerbunden,
    type DrivePluginWerkzeugErgebnis,
} from '@martinschmieschek/slopdogs-dogs-drive';
import { FakeDrive } from './support/fakeDrive';
import { fakeHost, type FakeHost } from './support/fakePluginHost';

const KIB = 1024;

function bytes(n: number, seed = 5): Uint8Array {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = (i * 13 + seed) & 0xff;
    return out;
}

/** Ein Lauf-Kontext (core 0.3.8): volle Verbindung, Kennel-Verbindung und Luecke einzeln einstellbar. */
function kontext(opts: {
    voll?: FakeDrive | null;
    kennel?: FakeDrive | null;
    luecke?: DriveLuecke | null;
    ablageLuecke?: DriveLuecke | null;
}): { kontext: DriveLaufKontext; aufrufe: { voll: number; kennel: number } } {
    const aufrufe = { voll: 0, kennel: 0 };
    const k: DriveLaufKontext = {
        nutzerId: 'editor',
        anonym: false,
        persoenlich: false,
        verbindung: async () => {
            aufrufe.voll++;
            return opts.voll ? { art: 'google', fetch: opts.voll.fetch } : null;
        },
        kennelVerbindung: async () => {
            aufrufe.kennel++;
            return opts.kennel ? { art: 'google', fetch: opts.kennel.fetch } : null;
        },
        verbindungsLuecke: async () => opts.luecke ?? null,
        ablage: async () => null,
        ablageLuecke: async () => opts.ablageLuecke ?? null,
    };
    return { kontext: k, aufrufe };
}

function ohneKennel(k: DriveLaufKontext): DriveLaufKontext {
    const rest = { ...k };
    delete rest.kennelVerbindung;
    return rest;
}

// ------------------------------------------------------------------ Punkt 1: der richtige Grund

test('Grund ohne Verbindung: nicht_bestaetigt mit Bestaetigen-Pfad, fremde Dogs/Kennel ohne Verbinden-Pfad', async () => {
    const faelle: [DriveLuecke, string | undefined, string | undefined][] = [
        [{ grund: 'nicht_verbunden' }, '/auth/verbinden/google', undefined],
        [{ grund: 'verbindung_ungueltig' }, '/auth/verbinden/google', undefined],
        [{ grund: 'nicht_bestaetigt', bestaetigenPfad: '/kennels/k1/edit' }, undefined, '/kennels/k1/edit'],
        [{ grund: 'fremde_dogs' }, undefined, undefined],
        [{ grund: 'fremder_kennel' }, undefined, undefined],
    ];
    for (const [luecke, verbinden, bestaetigen] of faelle) {
        const r = (await leseDrive(ohneKennel(kontext({ luecke }).kontext), parseDriveQuery({}))) as DriveNichtVerbunden;
        assert.equal(r.verbunden, false);
        assert.equal(r.grund, luecke.grund);
        assert.equal(r.verbindenPfad, verbinden, `${luecke.grund}: verbindenPfad`);
        assert.equal(r.bestaetigenPfad, bestaetigen, `${luecke.grund}: bestaetigenPfad`);
        assert.ok(r.hinweis.length > 20);
    }
    const unbestaetigt = (await leseDrive(
        ohneKennel(kontext({ luecke: { grund: 'nicht_bestaetigt', bestaetigenPfad: '/kennels/k1/edit' } }).kontext),
        parseDriveQuery({}),
    )) as DriveNichtVerbunden;
    assert.match(unbestaetigt.hinweis, /besitzBestaetigen/);
    // Aelterer Server ohne Grund: der alte, allgemeine Hinweis mit Verbinden-Pfad.
    const alt = (await leseDrive(ohneKennel(kontext({}).kontext), parseDriveQuery({}))) as DriveNichtVerbunden;
    assert.equal(alt.grund, 'nicht_verbunden');
    assert.equal(alt.verbindenPfad, '/auth/verbinden/google');
});

test('Ablage ohne Freigabe: der Fehler traegt den Grund des Servers (nicht_bestaetigt, fremde_dogs), Code bleibt schreiben_aus', async () => {
    for (const grund of ['nicht_bestaetigt', 'fremde_dogs', 'fremder_kennel'] as const) {
        const { kontext: k } = kontext({ ablageLuecke: { grund } });
        await assert.rejects(
            legeAb(k, { name: 'a.txt', mimeType: 'text/plain', inhalt: 'x' }),
            (e: unknown) => e instanceof DriveAblageFehler && e.code === 'schreiben_aus' && (e as { grund?: string }).grund === grund,
        );
    }
});

// ------------------------------------------------------------------ Teil 5: Kennel-Ordner im Lauf

test('Kennel-Ordner im Lauf: ohne volle Verbindung ersatzweise die Kennel-Verbindung (bereich kennel); bereich=kennel fragt die volle nie', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    await client.ladeHoch({ name: 'k.txt', mimeType: 'text/plain', kennel: 'k1' }, bytes(4));

    const ersatz = kontext({ voll: null, kennel: drive });
    const r = (await leseDrive(ersatz.kontext, parseDriveQuery({}))) as DriveVerbunden;
    assert.equal(r.verbunden, true);
    assert.equal(r.bereich, 'kennel');
    assert.equal(ersatz.aufrufe.voll, 1);
    assert.equal(ersatz.aufrufe.kennel, 1);

    const nurKennel = kontext({ voll: drive, kennel: drive });
    const k = (await leseDrive(nurKennel.kontext, parseDriveQuery({ bereich: 'kennel' }))) as DriveVerbunden;
    assert.equal(k.bereich, 'kennel');
    assert.equal(nurKennel.aufrufe.voll, 0, 'bereich=kennel nimmt nie die volle Verbindung');

    const voll = kontext({ voll: drive, kennel: drive });
    const v = (await leseDrive(voll.kontext, parseDriveQuery({}))) as DriveVerbunden;
    assert.equal(v.bereich, 'drive');
    assert.equal(voll.aufrufe.kennel, 0, 'mit voller Verbindung keine Kennel-Verbindung');

    // Weder volle noch Kennel-Verbindung: der Grund des Servers.
    const keine = (await leseDrive(kontext({ luecke: { grund: 'fremde_dogs' } }).kontext, parseDriveQuery({}))) as DriveNichtVerbunden;
    assert.equal(keine.grund, 'fremde_dogs');
});

test('DriveClient Kennel-Ordner: Liste nur dieses Ordners (Eltern, nicht Marker), Suchen legt nichts an', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    assert.equal(await client.kennelOrdnerFinden('k1'), null);
    assert.deepEqual(await client.listeKennel('k1'), { dateien: [], naechsteSeite: null });
    assert.equal(drive.folderId(), null, 'Lesen legt weder Wurzel noch Kennel-Ordner an');

    const drin = await client.ladeHoch({ name: 'drin.png', mimeType: 'image/png', kennel: 'k1' }, bytes(8));
    await client.ladeHoch({ name: 'draussen.png', mimeType: 'image/png' }, bytes(8));
    await client.ladeHoch({ name: 'anderer.png', mimeType: 'image/png', kennel: 'k2' }, bytes(8));
    const ordner = await client.kennelOrdnerFinden('k1');
    assert.ok(ordner);
    const roh = drive.files.get(drin.id)!;
    assert.deepEqual(roh.parents, [ordner]);
    assert.equal(roh.appProperties.kennel, 'k1');
    assert.equal(roh.appProperties.herkunft, 'besitzer');
    // Eine hinausgeschobene Datei traegt den Marker weiter, zaehlt aber nicht mehr zum Ordner.
    const verschoben = await client.ladeHoch({ name: 'verschoben.png', mimeType: 'image/png', kennel: 'k1' }, bytes(8));
    drive.files.get(verschoben.id)!.parents = [drive.folderId()!];
    const { dateien } = await client.listeKennel('k1');
    assert.deepEqual(
        dateien.map((d) => d.name),
        ['drin.png'],
    );
    assert.throws(() => DriveClient.pruefeKennelId("k1' or 'x"), /Kennel-ID/);
});

test('Ordner-Suche nur ueber eigene Ordner (Nira): ein geteilter fremder Ordner mit denselben Markern wird nie Wurzel oder Kennel-Ordner', async () => {
    const drive = new FakeDrive();
    const fremdeWurzel = drive.addFile({
        name: 'SlopDogs',
        mimeType: 'application/vnd.google-apps.folder',
        appProperties: { slopdogs: 'ordner' },
        fremd: true,
    });
    drive.addFile({
        name: 'k1',
        mimeType: 'application/vnd.google-apps.folder',
        parents: [fremdeWurzel.id],
        appProperties: { slopdogs: 'kennel', kennel: 'k1' },
        fremd: true,
    });
    const client = new DriveClient(drive.fetch);
    assert.equal(await client.kennelOrdnerFinden('k1'), null, 'fremder Kennel-Ordner gefunden');
    const eigen = await client.ladeHoch({ name: 'eigen.png', mimeType: 'image/png', kennel: 'k1' }, bytes(8));
    const wurzel = drive.folderId();
    assert.ok(wurzel && wurzel !== fremdeWurzel.id, 'fremde Wurzel benutzt');
    const ordner = await client.kennelOrdnerFinden('k1');
    assert.ok(ordner && drive.files.get(ordner)!.fremd !== true);
    assert.deepEqual(drive.files.get(eigen.id)!.parents, [ordner]);
    // Auch ohne `'me' in owners` im Ergebnis (Google ignoriert es nie, aber doppelt geprueft): ownedByMe false faellt raus.
    assert.ok(
        drive.calls.some((c) => c.url.includes('ownedByMe')),
        'ownedByMe nicht angefragt',
    );
});

test('Kennel-Ablage eines Laufs ueberschreibt nie, was der Besitzer selbst in den Kennel-Ordner gelegt hat', async () => {
    const drive = new FakeDrive();
    const client = new DriveClient(drive.fetch);
    const eigen = await client.ladeHoch({ name: 'stand.json', mimeType: 'application/json', kennel: 'k1' }, bytes(3));
    const r = await client.schreibeKennelDatei('k1', { name: 'stand.json', mimeType: 'application/json', inhalt: bytes(5, 9) });
    assert.equal(r.ueberschrieben, false);
    assert.equal(drive.files.get(eigen.id)!.content.byteLength, 3, 'die Datei des Besitzers bleibt');
    const zweite = await client.schreibeKennelDatei('k1', { name: 'stand.json', mimeType: 'application/json', inhalt: bytes(6, 9) });
    assert.equal(zweite.ueberschrieben, true, 'die Ablage-Datei des Laufs wird weiter ueberschrieben');
});

// ------------------------------------------------------------------ Plugin: Ablegen in den Kennel-Ordner, Grenze

function aufbau(): { h: FakeHost; p: DateienPluginInstanz; alice: FakeDrive } {
    const h = fakeHost();
    const alice = new FakeDrive('alice');
    h.drives.set('alice', alice);
    const p = erzeugeDateienPlugin(h.host, { stueckBytes: 256 * KIB, heilPauseMs: 0, leerlaufMs: 60 });
    return { h, p, alice };
}

async function werkzeug(p: DateienPluginInstanz, name: string, args: Record<string, unknown>): Promise<DrivePluginWerkzeugErgebnis> {
    const w = p.werkzeuge!.find((x) => x.name === name)!;
    return w.behandle(args, { nutzerId: 'alice' });
}

function fehlerText(e: DrivePluginWerkzeugErgebnis): string {
    assert.equal(e.ok, false);
    return (e as { fehler: string }).fehler;
}

test('dateien_ablegen mit kennel: nur der Besitzer (Host), sonst 403; ein Host ohne istKennelBesitzer kennt keine Kennel-Ordner', async () => {
    const { h, p, alice } = aufbau();
    const inhaltBase64 = Buffer.from(bytes(10)).toString('base64');
    assert.match(fehlerText(await werkzeug(p, 'dateien_ablegen', { name: 'a.png', inhaltBase64, kennel: 'k1' })), /^kennel_ablage_fehlt/);
    Object.assign(h.host, { istKennelBesitzer: async (nutzer: string, kennel: string) => nutzer === 'alice' && kennel === 'k1' });
    assert.match(fehlerText(await werkzeug(p, 'dateien_ablegen', { name: 'a.png', inhaltBase64, kennel: 'k2' })), /^nicht_besitzer/);
    assert.match(fehlerText(await werkzeug(p, 'dateien_ablegen', { name: 'a.png', inhaltBase64, kennel: '../x' })), /^ungueltig/);
    const ok = await werkzeug(p, 'dateien_ablegen', { name: 'a.png', mimeType: 'image/png', inhaltBase64, kennel: 'k1' });
    assert.equal(ok.ok, true);
    const liste = await werkzeug(p, 'dateien_liste', { kennel: 'k1' });
    const daten = (liste as { daten: { ordner: string; dateien: { name: string }[] } }).daten;
    assert.equal(daten.ordner, 'SlopDogs/k1');
    assert.deepEqual(
        daten.dateien.map((d) => d.name),
        ['a.png'],
    );
    const client = new DriveClient(alice.fetch);
    assert.equal((await client.listeKennel('k1')).dateien.length, 1);
    const adresse = await werkzeug(p, 'dateien_hochladen_adresse', { name: 'b.png', kennel: 'k2' });
    assert.match(fehlerText(adresse), /^nicht_besitzer/);
});

test('Datei-Grenze des Besitzers (dateiGrenzen): Ablegen und Upload-Adresse halten sie ein, hoechstens die des Servers', async () => {
    const { h, p } = aufbau();
    Object.assign(h.host, { dateiGrenzen: async () => ({ maxDateiBytes: 8 }) });
    const zuGross = await werkzeug(p, 'dateien_ablegen', { name: 'a.bin', inhaltBase64: Buffer.from(bytes(9)).toString('base64') });
    assert.match(fehlerText(zuGross), /^zu_gross/);
    const passt = await werkzeug(p, 'dateien_ablegen', { name: 'a.bin', inhaltBase64: Buffer.from(bytes(8)).toString('base64') });
    assert.equal(passt.ok, true);
    const adresse = (await werkzeug(p, 'dateien_hochladen_adresse', { name: 'c.bin' })) as { daten: { maxBytes: number } };
    assert.equal(adresse.daten.maxBytes, 8);
    // Mehr als der Server erlaubt: die Grenze des Servers.
    Object.assign(h.host, { dateiGrenzen: async () => ({ maxDateiBytes: 10 ** 12 }) });
    const gross = (await werkzeug(p, 'dateien_hochladen_adresse', { name: 'd.bin' })) as { daten: { maxBytes: number } };
    assert.equal(gross.daten.maxBytes, 25 * 1024 * 1024);
    // Grenze nicht lesbar: lieber kein Upload.
    Object.assign(h.host, {
        dateiGrenzen: async () => {
            throw new Error('db weg');
        },
    });
    assert.match(fehlerText(await werkzeug(p, 'dateien_hochladen_adresse', { name: 'e.bin' })), /^grenzen_unbekannt/);
});

test('base64Bytes: base64 und base64url mit Leerraum, ohne Zwischenkopien; kein base64 → null', () => {
    const roh = bytes(1000, 11);
    const b64 = Buffer.from(roh).toString('base64');
    const url = Buffer.from(roh).toString('base64url');
    const mitUmbruch = b64.replace(/(.{76})/g, '$1\r\n');
    for (const text of [b64, url, mitUmbruch]) assert.deepEqual([...base64Bytes(text)!], [...roh]);
    assert.equal(base64Bytes('kein base64!'), null);
    assert.equal(base64Bytes('ab=c'), null, '= nur am Ende');
    assert.deepEqual([...base64Bytes('')!], []);
});

test('Fehler der Server-Verbindung bleiben am Code erkennbar (tageslimit_besitzer), ohne ihren Text', async () => {
    const drive = new FakeDrive();
    const wirft = {
        fetch: async () => {
            throw Object.assign(new Error('intern: owner xyz'), { code: 'tageslimit_besitzer', status: 429 });
        },
    } as unknown as FakeDrive;
    const r = (await leseDrive(kontext({ voll: null, kennel: wirft }).kontext, parseDriveQuery({}))) as DriveVerbunden;
    assert.equal(r.fehler!.code, 'tageslimit_besitzer');
    assert.doesNotMatch(r.fehler!.meldung, /xyz/);
    assert.ok(drive);
});
