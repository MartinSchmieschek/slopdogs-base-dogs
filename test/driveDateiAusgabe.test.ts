/* eslint-disable @typescript-eslint/no-explicit-any -- Dog-Klassen und Attrappen werden strukturell angesprochen */
/**
 * dogs-drive 0.3.0, Teil 7: der Ausgabe-Dog (`?datei=<publicId>` / `?link=<Drive-Link>`), der Link-Parser, die
 * Kennel-Ablage im Drive-Client und der Ablage-Dog. Der Lauf-Kontext hat die Form aus core 0.3.7 (rohParameter,
 * freigabe, ablage); dieses Repo testet gegen core 0.3.0, die Kennel-Laeufe setzen den Kontext deshalb in einer
 * Unterklasse. Drive ist test/support/fakeDrive.ts. Kein Netz.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    DateiAusgabeFehler,
    DriveAblageFehler,
    DriveAblagePact,
    DriveAblageRetriever,
    DriveClient,
    DriveDateiAusgabeRetriever,
    DriveFehler,
    driveIdAusLink,
    erzeugeDateienPlugin,
    legeAb,
    liefereDatei,
    nameAusDisposition,
    setzeOeffentlichFetch,
    type DriveDateiQuelle,
    type DriveKennelAblage,
    type DriveLaufFreigabe,
} from '@martinschmieschek/slopdogs-dogs-drive';
import { KennelRun, QueryRetriever, BodyRetriever } from '@martinschmieschek/slopdogs-core/runtime';
import { FakeDrive } from './support/fakeDrive';
import { fakeHost } from './support/fakePluginHost';
import { supplier, type DogClass } from './support/openMeteoKit';

const PUB = 'AbCdEfGhIjKlMnOpQrStUv';
const ID = 'abcDEF1234567890_-xyz';
const MB = 1024 * 1024;

function bytes(n: number, seed = 5): Uint8Array {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = (i * 13 + seed) & 0xff;
    return out;
}

/** Wie `istDateiAusgabeFehler` in core 0.3.7: an der Form erkannt. */
function istAusgabeFehler(e: unknown, code: string, status: number): boolean {
    const x = e as { name?: unknown; code?: unknown; status?: unknown };
    return (
        x?.name === 'DateiAusgabeFehler' &&
        x.code === code &&
        x.status === status &&
        /^[a-z][a-z0-9_]{0,47}$/.test(String(x.code)) &&
        [400, 404, 413, 416, 502, 503].includes(Number(x.status))
    );
}

interface Aufrufe {
    verbindung: number;
    freigabe: number;
    ablage: number;
    gemeldet: string[];
}

/** Ein Lauf-Kontext in der Form von core 0.3.7. */
function laufKontext(
    opts: {
        nutzerId?: string | null;
        query?: Record<string, string>;
        freigaben?: DriveLaufFreigabe[];
        drive?: FakeDrive | null;
        ablage?: DriveKennelAblage | null;
    } = {},
) {
    const aufrufe: Aufrufe = { verbindung: 0, freigabe: 0, ablage: 0, gemeldet: [] };
    const nutzerId = opts.nutzerId === undefined ? 'alice' : opts.nutzerId;
    const query = opts.query ?? {};
    const kontext = {
        nutzerId,
        anonym: nutzerId === null,
        persoenlich: false,
        verbindung: async () => {
            aufrufe.verbindung++;
            return opts.drive ? { art: 'google' as const, fetch: opts.drive.fetch } : null;
        },
        rohParameter: (name: string) => (Object.prototype.hasOwnProperty.call(query, name) ? query[name] : null),
        freigabe: async (id: string) => {
            aufrufe.freigabe++;
            return (opts.freigaben ?? []).find((f) => f.publicId === id) ?? null;
        },
        ablage: async () => {
            aufrufe.ablage++;
            return opts.ablage ?? null;
        },
        driveDateiMelden: async (id: string) => {
            aufrufe.gemeldet.push(id);
        },
    };
    return { kontext, aufrufe };
}

async function oeffentlicheDatei(drive: FakeDrive, name: string, mimeType: string, inhalt: Uint8Array, teilen = true) {
    const client = new DriveClient(drive.fetch);
    const d = await client.ladeHoch({ name, mimeType }, inhalt);
    if (teilen) await client.oeffentlichMachen(d.id);
    return d;
}

async function lies(res: Response): Promise<number[]> {
    return [...new Uint8Array(await res.arrayBuffer())];
}

const SIGNAL = new AbortController().signal;

// ------------------------------------------------------------------ Link-Parser

async function stromBytes(strom: ReadableStream<Uint8Array>): Promise<Uint8Array> {
    const teile: Uint8Array[] = [];
    for await (const teil of strom as unknown as AsyncIterable<Uint8Array>) teile.push(teil);
    const out = new Uint8Array(teile.reduce((n, t) => n + t.byteLength, 0));
    let pos = 0;
    for (const t of teile) {
        out.set(t, pos);
        pos += t.byteLength;
    }
    return out;
}

test('Link: die vier Formen von Google Drive → Drive-ID', () => {
    for (const link of [
        `https://drive.google.com/file/d/${ID}/view?usp=sharing`,
        `https://drive.google.com/file/d/${ID}`,
        `https://drive.google.com/file/d/${ID}/edit`,
        `https://drive.google.com/open?id=${ID}`,
        `https://drive.google.com/uc?id=${ID}&export=download`,
        `https://drive.google.com/uc?export=download&id=${ID}`,
        `https://drive.usercontent.google.com/download?id=${ID}&export=download&authuser=0`,
        `  https://DRIVE.GOOGLE.COM/file/d/${ID}/view  `,
    ])
        assert.equal(driveIdAusLink(link), ID, link);
});

test('Link: Ordner und Google Docs → nicht_unterstuetzt; fremde Hosts, http, Port, Zugangsdaten, kaputte IDs → link_ungueltig', () => {
    for (const link of [
        `https://drive.google.com/drive/folders/${ID}`,
        `https://drive.google.com/drive/u/0/folders/${ID}?usp=sharing`,
        `https://drive.google.com/embeddedfolderview?id=${ID}`,
        `https://docs.google.com/document/d/${ID}/edit`,
        `https://docs.google.com/spreadsheets/d/${ID}/edit`,
        `http://docs.google.com/presentation/d/${ID}`,
    ])
        assert.throws(
            () => driveIdAusLink(link),
            (e) => istAusgabeFehler(e, 'nicht_unterstuetzt', 400),
            link,
        );
    for (const link of [
        `http://drive.google.com/file/d/${ID}/view`,
        `https://drive.google.com.evil.example/file/d/${ID}/view`,
        `https://evil.example/file/d/${ID}/view`,
        `https://drive.google.com:8443/file/d/${ID}/view`,
        `https://user:pw@drive.google.com/file/d/${ID}/view`,
        `https://drive.google.com/file/d/kurz/view`,
        `https://drive.google.com/file/d/${ID}%2F..%2Fx/view`,
        `https://drive.google.com/open?id=`,
        `https://drive.google.com/drive/my-drive`,
        `https://drive.usercontent.google.com/uc?id=${ID}`,
        `https://lh3.googleusercontent.com/d/${ID}`,
        `ftp://drive.google.com/file/d/${ID}`,
        'kein link',
        '',
        `https://drive.google.com/file/d/${'a'.repeat(3000)}`,
    ])
        assert.throws(
            () => driveIdAusLink(link),
            (e: any) => istAusgabeFehler(e, 'link_ungueltig', 400) && !String(e.message).includes(ID),
            link,
        );
});

// ------------------------------------------------------------------ Ausgabe: Eingaben

test('Ausgabe: ohne Kontext 503, genau eine Eingabe sonst 400, kaputte datei-ID 400, unbekannte 404', async () => {
    await assert.rejects(liefereDatei(undefined), (e) => istAusgabeFehler(e, 'kein_kontext', 503));
    await assert.rejects(liefereDatei(laufKontext().kontext), (e) => istAusgabeFehler(e, 'eingabe_ungueltig', 400));
    await assert.rejects(
        liefereDatei(laufKontext({ query: { datei: PUB, link: `https://drive.google.com/open?id=${ID}` } }).kontext),
        (e) => istAusgabeFehler(e, 'eingabe_ungueltig', 400),
    );
    await assert.rejects(liefereDatei(laufKontext({ query: { datei: '  ' } }).kontext), (e) =>
        istAusgabeFehler(e, 'eingabe_ungueltig', 400),
    );
    const kaputt = laufKontext({ query: { datei: 'zu-kurz' } });
    await assert.rejects(liefereDatei(kaputt.kontext), (e) => istAusgabeFehler(e, 'datei_ungueltig', 400));
    assert.equal(kaputt.aufrufe.freigabe, 0);
    const unbekannt = laufKontext({ query: { datei: PUB } });
    await assert.rejects(liefereDatei(unbekannt.kontext), (e) => istAusgabeFehler(e, 'nicht_gefunden', 404));
    assert.equal(unbekannt.aufrufe.verbindung, 0);
    // Aeltere Kontexte ohne freigabe(): 503 statt Absturz.
    const { kontext } = laufKontext({ query: { datei: PUB } });
    await assert.rejects(liefereDatei({ ...kontext, freigabe: undefined }), (e) => istAusgabeFehler(e, 'kein_kontext', 503));
});

// ------------------------------------------------------------------ Ausgabe: datei=<publicId>

test('datei oeffentlich: Quelle ohne Verbindung, Typ/Name aus der Tabelle, keine Laenge und kein ETag; Bereich 206; Inhaltswechsel in Drive geht durch', async () => {
    const drive = new FakeDrive();
    const inhalt = bytes(100);
    const d = await oeffentlicheDatei(drive, 'bild.png', 'image/png', inhalt);
    const zeile: DriveLaufFreigabe = {
        publicId: PUB,
        besitzerId: 'alice',
        driveFileId: d.id,
        name: 'Bild.png',
        mimeType: 'image/png',
        groesse: 100,
        oeffentlich: true,
    };
    const { kontext, aufrufe } = laufKontext({ nutzerId: 'bob', query: { datei: PUB }, freigaben: [zeile], drive });
    const aus = await liefereDatei(kontext, { fetch: drive.oeffentlichFetch });
    assert.deepEqual(Object.keys(aus).sort(), ['art', 'inhalt', 'mimeType', 'name']);
    assert.equal(aus.art, 'datei');
    assert.equal(aus.name, 'Bild.png');
    assert.equal(aus.mimeType, 'image/png');
    assert.ok(!JSON.stringify(aus).includes(d.id), 'keine Drive-ID im Ergebnis');
    const quelle = aus.inhalt as DriveDateiQuelle;
    const ganz = await quelle.lade(null, SIGNAL);
    assert.equal(ganz.status, 200);
    assert.deepEqual(await lies(ganz), [...inhalt]);
    const teil = await quelle.lade('bytes=2-5', SIGNAL);
    assert.equal(teil.status, 206);
    assert.deepEqual(await lies(teil), [...inhalt.subarray(2, 6)]);
    // Inhalt in Drive geaendert (andere Laenge): keine Laengenpruefung gegen die Tabelle mehr.
    drive.files.get(d.id)!.content = bytes(250, 9);
    assert.equal((await lies(await quelle.lade(null, SIGNAL))).length, 250);
    assert.equal(aufrufe.verbindung, 0, 'der oeffentliche Weg fragt nie nach einer Verbindung');
    // Entzogen in Drive: 404, ohne Drive-ID im Text.
    await new DriveClient(drive.fetch).oeffentlichEntziehen(d.id);
    await assert.rejects(quelle.lade(null, SIGNAL), (e: any) => istAusgabeFehler(e, 'nicht_gefunden', 404) && !e.message.includes(d.id));
    // Bereich ausserhalb → 416; Google drosselt → 503.
    await new DriveClient(drive.fetch).oeffentlichMachen(d.id);
    await assert.rejects(quelle.lade('bytes=9999-', SIGNAL), (e) => istAusgabeFehler(e, 'bereich_ungueltig', 416));
    drive.oeffentlichStoerung = () => new Response('slow', { status: 429 });
    await assert.rejects(quelle.lade(null, SIGNAL), (e) => istAusgabeFehler(e, 'drive_ausgelastet', 503));
    drive.oeffentlichStoerung = () =>
        new Response('<html>quota</html>', { status: 200, headers: { 'content-type': 'text/html', 'content-disposition': 'attachment' } });
    await assert.rejects(quelle.lade(null, SIGNAL), (e) => istAusgabeFehler(e, 'keine_datei', 503));
});

test('datei Altbestand: nur der Besitzer laedt ganz ueber seine Verbindung; fremd und anonym 503 ohne Verbindungsanfrage', async () => {
    const drive = new FakeDrive();
    const inhalt = bytes(300);
    const d = await oeffentlicheDatei(drive, 'alt.bin', 'application/octet-stream', inhalt, false);
    const zeile: DriveLaufFreigabe = {
        publicId: PUB,
        besitzerId: 'alice',
        driveFileId: d.id,
        name: 'alt.bin',
        mimeType: 'application/pdf',
        groesse: 300,
        oeffentlich: false,
    };
    const besitzer = laufKontext({ nutzerId: 'alice', query: { datei: PUB }, freigaben: [zeile], drive });
    const aus = await liefereDatei(besitzer.kontext, { fetch: drive.oeffentlichFetch });
    assert.equal(aus.mimeType, 'application/pdf', 'Typ aus der Tabelle');
    // 0.4.0 (OOM): als Strom, nie ganz im Speicher des Dogs.
    assert.ok(aus.inhalt instanceof ReadableStream, 'Altbestand kommt als Strom');
    assert.deepEqual([...(await stromBytes(aus.inhalt as ReadableStream<Uint8Array>))], [...inhalt]);
    assert.equal(aus.groesse, 300);
    assert.equal(besitzer.aufrufe.verbindung, 1);
    assert.equal(drive.oeffentlichCalls.length, 0);

    for (const nutzerId of ['bob', null]) {
        const fremd = laufKontext({ nutzerId, query: { datei: PUB }, freigaben: [zeile], drive });
        await assert.rejects(
            liefereDatei(fremd.kontext, { fetch: drive.oeffentlichFetch }),
            (e: any) => istAusgabeFehler(e, 'nicht_oeffentlich', 503) && !e.message.includes(d.id),
        );
        assert.equal(fremd.aufrufe.verbindung, 0, 'fremde und anonyme Laeufe fragen keine Verbindung an');
    }
    const ohne = laufKontext({ nutzerId: 'alice', query: { datei: PUB }, freigaben: [zeile], drive: null });
    await assert.rejects(liefereDatei(ohne.kontext), (e) => istAusgabeFehler(e, 'nicht_oeffentlich', 503));
    drive.files.get(d.id)!.trashed = true;
    await assert.rejects(liefereDatei(besitzer.kontext), (e) => istAusgabeFehler(e, 'nicht_gefunden', 404));
});

test('datei Altbestand: Gesamtfrist bricht einen haengenden Download ab — Signal bis zum Inhalt, Body ohne Signal-Kenntnis', async () => {
    assert.equal(DriveDateiAusgabeRetriever.ALTBESTAND_FRIST_MS, 60_000);
    const drive = new FakeDrive();
    const d = await oeffentlicheDatei(drive, 'alt.bin', 'application/octet-stream', bytes(300), false);
    const zeile: DriveLaufFreigabe = {
        publicId: PUB,
        besitzerId: 'alice',
        driveFileId: d.id,
        name: 'alt.bin',
        mimeType: 'application/octet-stream',
        groesse: 300,
        oeffentlich: false,
    };
    const istMedia = (url: string) => new URL(url).searchParams.get('alt') === 'media';

    // 1) Google antwortet nicht: der Abruf des Inhalts haengt, bis sein Signal abbricht.
    let inhaltSignal: AbortSignal | undefined;
    const haengt = {
        fetch: (url: string, init: RequestInit = {}): Promise<Response> => {
            if (!istMedia(url)) return drive.fetch(url, init);
            inhaltSignal = init.signal ?? undefined;
            return new Promise<Response>((_, reject) => {
                if (!init.signal) return; // ohne Signal haengt es fuer immer — der Test liefe in seine Zeitgrenze
                init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
            });
        },
    } as unknown as FakeDrive;
    const k1 = laufKontext({ nutzerId: 'alice', query: { datei: PUB }, freigaben: [zeile], drive: haengt });
    const start1 = Date.now();
    await assert.rejects(liefereDatei(k1.kontext, { altbestandFristMs: 50 }), (e) => istAusgabeFehler(e, 'nicht_erreichbar', 503));
    assert.ok(inhaltSignal, 'der Inhalt bekommt ein Signal');
    assert.equal(inhaltSignal!.aborted, true, 'nach der Frist abgebrochen');
    assert.ok(Date.now() - start1 < 5_000, 'bricht nach der Frist ab, nicht nach Stunden');

    // 2) Die Kopfzeilen kommen, der Body stockt nach dem ersten Stueck: der Dog gibt den Strom weiter (0.4.0, nie ganz im
    // Speicher), die Frist gilt nur bis zu den Kopfzeilen und bricht den Rumpf danach nicht ab — Leerlauf und Gesamtfrist
    // des Stroms traegt der Server. Wird der Strom nicht ausgeliefert, bricht cancel() den Abruf ab.
    let abgebrochen = false;
    const stockt = {
        fetch: (url: string, init: RequestInit = {}): Promise<Response> => {
            if (!istMedia(url)) return drive.fetch(url, init);
            const body = new ReadableStream<Uint8Array>({
                start(c) {
                    c.enqueue(bytes(10));
                },
                cancel() {
                    abgebrochen = true;
                },
            });
            return Promise.resolve(new Response(body, { status: 200 }));
        },
    } as unknown as FakeDrive;
    const k2 = laufKontext({ nutzerId: 'alice', query: { datei: PUB }, freigaben: [zeile], drive: stockt });
    const strom = (await liefereDatei(k2.kontext, { altbestandFristMs: 50 })).inhalt as ReadableStream<Uint8Array>;
    assert.ok(strom instanceof ReadableStream);
    await new Promise((r) => setTimeout(r, 120));
    const leser = strom.getReader();
    const erstes = await leser.read();
    assert.equal(erstes.value?.byteLength, 10, 'nach Ablauf der Frist noch lesbar');
    await leser.cancel();
    assert.equal(abgebrochen, true, 'cancel() bricht den Abruf ab');

    // 3) Ohne Stoerung laedt derselbe Weg innerhalb der Frist ganz.
    const k3 = laufKontext({ nutzerId: 'alice', query: { datei: PUB }, freigaben: [zeile], drive });
    const aus = await liefereDatei(k3.kontext, { altbestandFristMs: 5_000 });
    assert.equal(aus.groesse, 300);
});

test('DriveClient.leseBegrenzt: ein schon abgebrochenes Signal liest nichts und bricht den Body ab', async () => {
    let abgebrochen = false;
    const body = new ReadableStream<Uint8Array>({
        start(c) {
            c.enqueue(bytes(4));
        },
        cancel() {
            abgebrochen = true;
        },
    });
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
        DriveClient.leseBegrenzt(new Response(body), 100, ac.signal),
        (e: any) => e instanceof DriveFehler && e.status === 503,
    );
    assert.equal(abgebrochen, true);
    // Ohne Signal wie bisher.
    assert.deepEqual([...(await DriveClient.leseBegrenzt(new Response(bytes(3)), 100))], [...bytes(3)]);
});

// ------------------------------------------------------------------ Ausgabe: link=<Drive-Link>

test('link: der Lauf laedt nichts; Name/Typ kommen mit der Antwort (kopfAusQuelle); jeder Abruf neu; nie Verbindung', async () => {
    const drive = new FakeDrive();
    const inhalt = bytes(64);
    const d = await oeffentlicheDatei(drive, 'Karte 1.png', 'image/png', inhalt);
    const { kontext, aufrufe } = laufKontext({
        nutzerId: 'alice',
        query: { link: `https://drive.google.com/file/d/${d.id}/view?usp=sharing` },
        drive,
    });
    const vorher = drive.calls.length;
    const aus = await liefereDatei(kontext, { fetch: drive.oeffentlichFetch });
    assert.equal(aus.kopfAusQuelle, true);
    assert.equal(aus.name, 'datei', 'Vorgabe ohne Drive-ID');
    assert.equal(aus.mimeType, 'application/octet-stream');
    assert.ok(!JSON.stringify(aus).includes(d.id));
    assert.equal(drive.oeffentlichCalls.length, 0, 'der Lauf ruft Google nicht ab (Review B2)');
    const quelle = aus.inhalt as DriveDateiQuelle;
    const ganz = await quelle.lade(null, SIGNAL);
    assert.equal(ganz.headers.get('content-type')?.split(';')[0], 'image/png');
    assert.match(ganz.headers.get('content-disposition') ?? '', /Karte 1\.png|Karte%201\.png/);
    assert.deepEqual(await lies(ganz), [...inhalt]);
    assert.equal(drive.oeffentlichCalls.length, 1);
    const teil = await quelle.lade('bytes=0-9', SIGNAL);
    assert.equal(teil.status, 206);
    assert.equal((await lies(teil)).length, 10);
    assert.equal(drive.oeffentlichCalls.length, 2);
    // Gegenprobe: der Ausfuehrende ist verbunden — trotzdem keine Verbindung, kein Aufruf an die API.
    assert.equal(aufrufe.verbindung, 0);
    assert.equal(aufrufe.freigabe, 0);
    assert.equal(drive.calls.length, vorher);
    // Teil 8: die Drive-ID wird dem Server gemeldet (Grenzen des Besitzers), genau einmal, vor dem Laden.
    assert.deepEqual(aufrufe.gemeldet, [d.id]);
    for (const c of drive.oeffentlichCalls) {
        assert.equal(c.init.credentials, 'omit');
        assert.equal(c.init.redirect, 'manual');
        assert.equal(new Headers(c.init.headers).get('authorization'), null);
    }
});

test('link: HTML statt Datei → 502 keine_datei; privat oder unbekannt → 404; zu gross → 413 (beim Laden); Google-Docs-Link → 400', async () => {
    const drive = new FakeDrive();
    const d = await oeffentlicheDatei(drive, 'x.bin', 'application/octet-stream', bytes(10));
    const link = `https://drive.usercontent.google.com/download?id=${d.id}&export=download`;
    const k = laufKontext({ query: { link }, drive }).kontext;
    const lade = async () => ((await liefereDatei(k, { fetch: drive.oeffentlichFetch })).inhalt as DriveDateiQuelle).lade(null, SIGNAL);
    drive.oeffentlichStoerung = () =>
        new Response('<html>Virus scan warning</html>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8', 'content-disposition': 'attachment; filename="x.bin"' },
        });
    await assert.rejects(lade(), (e: any) => istAusgabeFehler(e, 'keine_datei', 502) && !e.message.includes(d.id));
    drive.oeffentlichStoerung = () =>
        new Response('<html>no attachment</html>', { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    await assert.rejects(lade(), (e) => istAusgabeFehler(e, 'keine_datei', 502));
    drive.oeffentlichStoerung = () =>
        new Response(bytes(10), {
            status: 200,
            headers: { 'content-type': 'video/mp4', 'content-disposition': 'attachment', 'content-length': String(26 * MB) },
        });
    await assert.rejects(lade(), (e) => istAusgabeFehler(e, 'zu_gross', 413));
    drive.oeffentlichStoerung = null;
    await new DriveClient(drive.fetch).oeffentlichEntziehen(d.id);
    await assert.rejects(lade(), (e) => istAusgabeFehler(e, 'nicht_oeffentlich', 404));
    drive.oeffentlichStoerung = () => {
        throw new Error('netz weg');
    };
    await assert.rejects(lade(), (e) => istAusgabeFehler(e, 'nicht_erreichbar', 503));
    await assert.rejects(liefereDatei(laufKontext({ query: { link: `https://docs.google.com/document/d/${ID}/edit` } }).kontext), (e) =>
        istAusgabeFehler(e, 'nicht_unterstuetzt', 400),
    );
});

test('Dateiname aus Content-Disposition: filename* vor filename, bereinigt, nie mit Drive-ID', () => {
    assert.equal(
        nameAusDisposition(`attachment; filename="a.txt"; filename*=UTF-8''%C3%A4rger%20%26%20gl%C3%BCck.txt`, ID),
        'ärger & glück.txt',
    );
    assert.equal(nameAusDisposition('attachment; filename="sag \\"hallo\\".txt"', ID), 'sag "hallo".txt');
    assert.equal(nameAusDisposition('attachment; filename=plain.csv', ID), 'plain.csv');
    assert.equal(nameAusDisposition('attachment; filename="../../etc/passwd"', ID), '.._.._etc_passwd');
    assert.equal(nameAusDisposition('attachment; filename="a\u0001b.txt"', ID), 'ab.txt');
    assert.equal(nameAusDisposition(`attachment; filename="${ID}.bin"`, ID), 'datei');
    assert.equal(nameAusDisposition('attachment', ID), 'datei');
    assert.equal(nameAusDisposition(null, ID), 'datei');
    assert.equal(nameAusDisposition(`attachment; filename*=UTF-8''%E0%A4%A`, ID), 'datei');
});

test('Ausgabe-Dog: static ausgabe, anmeldung (drive.file), mcpGuidance mit Beispiel; im Kennel-Lauf nur rohParameter, keine Eltern', async () => {
    const C = DriveDateiAusgabeRetriever as unknown as {
        ausgabe: { art: string; typen: string[]; bereiche: boolean; eingaben: { name: string; muster?: string }[] };
        anmeldung: { art: string; rechte: string[]; wozu: string }[];
        mcpGuidance: string;
    };
    assert.equal(C.ausgabe.art, 'datei');
    assert.deepEqual(C.ausgabe.typen, []);
    assert.equal(C.ausgabe.bereiche, true);
    assert.deepEqual(
        C.ausgabe.eingaben.map((e) => e.name),
        ['datei', 'link'],
    );
    assert.equal(C.ausgabe.eingaben[0].muster, '^[A-Za-z0-9_-]{22}$');
    for (const e of C.ausgabe.eingaben) assert.match(e.name, /^[a-z][a-z0-9_]{0,31}$/);
    assert.deepEqual(
        C.anmeldung.map((a) => [a.art, a.rechte]),
        [['google', ['drive.file']]],
    );
    assert.match(C.mcpGuidance, /art: "datei", name: "x\.csv", mimeType: "text\/csv", inhalt: text/);
    assert.match(C.mcpGuidance, /8 MiB/);
    const dog = new DriveDateiAusgabeRetriever();
    assert.deepEqual([dog.required, dog.optional], [[], []]);
    assert.equal(typeof dog.setLaufKontext, 'function');

    // Kennel-Lauf (core 0.3.0): der Kontext kommt per Unterklasse, das fetch der Attrappe ueber den Plugin-Weg.
    const drive = new FakeDrive();
    const d = await oeffentlicheDatei(drive, 'lauf.txt', 'text/plain', bytes(5));
    const { kontext } = laufKontext({ query: { link: `https://drive.google.com/open?id=${d.id}`, datei: '' } });
    const D = class extends (DriveDateiAusgabeRetriever as any) {
        constructor() {
            super();
            this.setLaufKontext(kontext);
        }
        protected oeffentlichFetch() {
            return drive.oeffentlichFetch;
        }
    } as unknown as DogClass;
    const map = new Map<string, DogClass>();
    for (const K of [QueryRetriever, BodyRetriever, D] as DogClass[]) map.set(new K().name, K);
    const season = await new KennelRun({ id: 'test-datei', dogIds: ['base:DriveDateiAusgabeRetriever'] }, map).run();
    const ran = season.exhausted.find((x) => x.name === 'DriveDateiAusgabeRetriever') as unknown as { collected?: any; __error?: string };
    assert.equal(ran?.__error, undefined);
    assert.equal(ran?.collected?.art, 'datei');
    assert.equal(ran?.collected?.kopfAusQuelle, true);
    assert.equal(drive.oeffentlichCalls.length, 0, 'der Lauf laedt nichts');
    const antwort = await (ran?.collected?.inhalt as DriveDateiQuelle).lade(null, SIGNAL);
    assert.equal(antwort.headers.get('content-type')?.split(';')[0], 'text/plain');
});

test('Plugin-Host liefert das fetch des oeffentlichen Wegs (Server-Tests ersetzen es dort)', async () => {
    const h = fakeHost();
    const drive = new FakeDrive();
    h.drives.set('alice', drive);
    const d = await oeffentlicheDatei(drive, 'h.txt', 'text/plain', bytes(3));
    erzeugeDateienPlugin(h.host);
    try {
        const aus = await liefereDatei(laufKontext({ query: { link: `https://drive.google.com/uc?id=${d.id}` } }).kontext);
        await lies(await (aus.inhalt as DriveDateiQuelle).lade(null, SIGNAL));
        assert.equal(drive.oeffentlichCalls.length, 1);
    } finally {
        setzeOeffentlichFetch(null);
    }
});

// ------------------------------------------------------------------ Kennel-Ablage

test('Ablage (DriveClient): Unterordner SlopDogs/<kennel> per Marker, ueberschreibt nur die eigene Ablage dort, nie loeschen/freigeben', async () => {
    const drive = new FakeDrive();
    const c = new DriveClient(drive.fetch);
    const r1 = await c.schreibeKennelDatei('gaestebuch.v2', {
        name: "it's.csv",
        mimeType: 'text/csv',
        inhalt: new TextEncoder().encode('a,b'),
    });
    assert.deepEqual(r1, { name: "it's.csv", groesse: 3, ueberschrieben: false });
    const wurzel = drive.folderId()!;
    const ordner = [...drive.files.values()].filter((f) => f.appProperties.slopdogs === 'kennel');
    assert.equal(ordner.length, 1);
    assert.deepEqual(ordner[0].parents, [wurzel]);
    assert.equal(ordner[0].name, 'gaestebuch.v2');
    assert.equal(ordner[0].appProperties.kennel, 'gaestebuch.v2');
    const ablage = () =>
        [...drive.files.values()].filter((f) => f.appProperties.slopdogs === 'datei' && f.appProperties.kennel !== undefined);
    assert.equal(ablage().length, 1);
    const erste = ablage()[0];
    assert.deepEqual(erste.parents, [ordner[0].id]);
    assert.equal(erste.appProperties.kennel, 'gaestebuch.v2');
    // Der Besitzer sieht Ablage-Dateien in seiner Liste (freigeben/loeschen ueber SlopDogs moeglich).
    const liste = await new DriveClient(drive.fetch).liste();
    assert.ok(liste.dateien.some((d) => d.id === erste.id));

    // Gleichnamige Dateien, die NICHT die eigene Ablage dieses Kennel-Ordners sind, bleiben unberuehrt.
    const userDatei = drive.addFile({ name: "it's.csv", parents: [wurzel], content: 'user' });
    const imOrdnerOhneMarker = drive.addFile({
        name: "it's.csv",
        parents: [ordner[0].id],
        content: 'fremd',
        appProperties: { slopdogs: 'datei' },
    });
    const andererKennel = drive.addFile({
        name: "it's.csv",
        parents: [ordner[0].id],
        content: 'k2',
        appProperties: { slopdogs: 'datei', kennel: 'k2' },
    });

    const r2 = await new DriveClient(drive.fetch).schreibeKennelDatei('gaestebuch.v2', {
        name: "it's.csv",
        mimeType: 'text/csv',
        inhalt: new TextEncoder().encode('a,b\n1,2'),
    });
    assert.deepEqual(r2, { name: "it's.csv", groesse: 7, ueberschrieben: true });
    assert.equal(ablage().filter((f) => f.appProperties.kennel === 'gaestebuch.v2').length, 1, 'ueberschrieben, nicht verdoppelt');
    assert.equal(new TextDecoder().decode(drive.files.get(erste.id)!.content), 'a,b\n1,2');
    assert.equal(new TextDecoder().decode(userDatei.content), 'user');
    assert.equal(new TextDecoder().decode(imOrdnerOhneMarker.content), 'fremd');
    assert.equal(new TextDecoder().decode(andererKennel.content), 'k2');
    assert.equal([...drive.files.values()].filter((f) => f.appProperties.slopdogs === 'kennel').length, 1, 'ein Ordner je Kennel');

    // Nie loeschen, nie freigeben, nie Metadaten aendern (Papierkorb): nur Suche, Ordner anlegen, Upload.
    for (const call of drive.calls) {
        assert.ok(!call.url.includes('/permissions'), call.url);
        assert.notEqual(call.method, 'DELETE');
        if (call.method === 'PATCH')
            assert.match(call.url, /^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/files\/[^/?]+\?uploadType=/);
    }
    assert.ok([...drive.files.values()].every((f) => !f.trashed));
    assert.deepEqual([...drive.permissions.values()].flat(), []);
});

test('Ablage (DriveClient): eine freigegebene Ablage-Datei wird nie ueberschrieben, eine neue entsteht', async () => {
    const drive = new FakeDrive();
    const c = new DriveClient(drive.fetch);
    const text = (t: string) => new TextEncoder().encode(t);
    await c.schreibeKennelDatei('gb', { name: 'eintrag.txt', mimeType: 'text/plain', inhalt: text('erst') });
    const erste = [...drive.files.values()].find((f) => f.appProperties.kennel === 'gb' && f.appProperties.slopdogs === 'datei')!;
    // Der Besitzer gibt sie frei (die Freigabe traegt die Adresse als appProperty).
    erste.appProperties[DriveClient.FREIGABE_PROPERTY] = 'https://example.test/k/datei?datei=AbCdEfGhIjKlMnOpQrStUv';
    const r = await c.schreibeKennelDatei('gb', { name: 'eintrag.txt', mimeType: 'text/plain', inhalt: text('fremd') });
    assert.equal(r.ueberschrieben, false);
    assert.equal(new TextDecoder().decode(drive.files.get(erste.id)!.content), 'erst', 'freigegebene Datei unveraendert');
    const neu = [...drive.files.values()].filter((f) => f.appProperties.kennel === 'gb' && f.appProperties.slopdogs === 'datei');
    assert.equal(neu.length, 2);
    // Der naechste Lauf ueberschreibt die neue, nicht die freigegebene.
    const r2 = await c.schreibeKennelDatei('gb', { name: 'eintrag.txt', mimeType: 'text/plain', inhalt: text('dritt') });
    assert.equal(r2.ueberschrieben, true);
    assert.equal(new TextDecoder().decode(drive.files.get(erste.id)!.content), 'erst');
});

test('Ablage (DriveClient): Kennel-ID und Name geprueft ohne Aufruf; 25 MB Grenze; Groesseres resumable', async () => {
    const drive = new FakeDrive();
    const c = new DriveClient(drive.fetch, { stueckBytes: 256 * 1024 });
    for (const k of ["a'b", '', 'x'.repeat(65), '../x', '..', 'a b', 'a/b'])
        await assert.rejects(
            c.schreibeKennelDatei(k, { name: 'a', mimeType: 'text/plain', inhalt: bytes(1) }),
            (e: DriveFehler) => e.code === 'ungueltig',
            k,
        );
    await assert.rejects(
        c.schreibeKennelDatei('k', { name: 'a\u0000', mimeType: 'text/plain', inhalt: bytes(1) }),
        (e: DriveFehler) => e.code === 'ungueltig',
    );
    await assert.rejects(
        c.schreibeKennelDatei('k', { name: 'a', mimeType: 'application/vnd.google-apps.document', inhalt: bytes(1) }),
        (e: DriveFehler) => e.code === 'ungueltig',
    );
    await assert.rejects(
        c.schreibeKennelDatei('k', { name: 'a', mimeType: 'text/plain', inhalt: new Uint8Array(25 * MB + 1) }),
        (e: DriveFehler) => e.code === 'zu_gross',
    );
    assert.equal(drive.calls.length, 0);
    assert.equal(DriveClient.queryText("a'b\\c"), "a\\'b\\\\c");
    const gross = bytes(600 * 1024);
    const r = await c.schreibeKennelDatei('k', { name: 'gross.bin', mimeType: 'application/octet-stream', inhalt: gross });
    assert.equal(r.groesse, gross.byteLength);
    const f = [...drive.files.values()].find((x) => x.appProperties.slopdogs === 'datei' && x.appProperties.kennel !== undefined)!;
    assert.deepEqual([...f.content], [...gross]);
    assert.ok(drive.calls.some((x) => x.url.includes('uploadType=resumable')));
});

test('Ablage (Plugin): schreibe mit der gegebenen Verbindung in den Kennel-Ordner', async () => {
    const h = fakeHost();
    const drive = new FakeDrive();
    h.drives.set('alice', drive);
    const p = erzeugeDateienPlugin(h.host);
    setzeOeffentlichFetch(null);
    const r = await p.ablage!.schreibe({ art: 'google', fetch: drive.fetch }, 'k1', {
        name: 'n.json',
        mimeType: 'application/json',
        inhalt: bytes(4),
    });
    assert.deepEqual(r, { name: 'n.json', groesse: 4, ueberschrieben: false });
    assert.equal(h.verbindungen.length, 0, 'die Ablage nimmt die Verbindung, die der Server gibt');
    await assert.rejects(
        p.ablage!.schreibe({ art: 'google', fetch: drive.fetch }, 'k1', {
            name: 'n',
            mimeType: 'text/plain',
            inhalt: 'text' as unknown as Uint8Array,
        }),
        (e: DriveFehler) => e.code === 'ungueltig',
    );
});

test('Ablage (Plugin): nie eine freigegebene Datei ueberschreiben — Tabelle zaehlt, auch ohne Marker; ohne Ziel nie ersetzen', async () => {
    const h = fakeHost();
    const drive = new FakeDrive();
    h.drives.set('alice', drive);
    const p = erzeugeDateienPlugin(h.host);
    setzeOeffentlichFetch(null);
    const v = { art: 'google' as const, fetch: drive.fetch };
    const datei = (t: string) => ({ name: 'e.txt', mimeType: 'text/plain', inhalt: new TextEncoder().encode(t) });
    await p.ablage!.schreibe(v, 'gb', datei('eins'), { nutzerId: 'alice' });
    const erste = [...drive.files.values()].find((f) => f.appProperties.kennel === 'gb' && f.appProperties.slopdogs === 'datei')!;
    // Eigene Datei, nicht freigegeben: wird ersetzt.
    const r1 = await p.ablage!.schreibe(v, 'gb', datei('zwei'), { nutzerId: 'alice' });
    assert.equal(r1.ueberschrieben, true);
    // Freigegeben laut Tabelle (der Marker in Drive fehlt): nie ersetzen, neue Datei.
    await h.freigaben.freigeben('alice', erste.id, { name: 'e.txt', mimeType: 'text/plain', size: 4, etag: null });
    assert.equal(erste.appProperties[DriveClient.FREIGABE_PROPERTY], undefined, 'Marker fehlt absichtlich');
    const r2 = await p.ablage!.schreibe(v, 'gb', datei('fremd'), { nutzerId: 'alice' });
    assert.equal(r2.ueberschrieben, false);
    assert.equal(new TextDecoder().decode(drive.files.get(erste.id)!.content), 'zwei');
    // Ohne Ziel: nie ersetzen.
    const ohne = await p.ablage!.schreibe(v, 'gb', datei('ohne'));
    assert.equal(ohne.ueberschrieben, false);
});

function ablageAttrappe(stufe: 'nur_ich' | 'auch_andere' = 'nur_ich') {
    const gelegt: { name: string; mimeType: string; inhalt: Uint8Array | string }[] = [];
    const ablage: DriveKennelAblage = {
        stufe,
        async lege(datei) {
            gelegt.push(datei);
            const groesse = typeof datei.inhalt === 'string' ? Buffer.byteLength(datei.inhalt) : datei.inhalt.byteLength;
            return { name: datei.name, groesse, ueberschrieben: gelegt.length > 1 };
        },
    };
    return { ablage, gelegt };
}

test('Ablage-Dog: Pact-Form utf8/base64 und Datei-Form (Getter bytes); Ergebnis mit Stufe; ohne Erlaubnis klare Meldung', async () => {
    const { ablage, gelegt } = ablageAttrappe('auch_andere');
    const k = laufKontext({ ablage }).kontext;
    assert.deepEqual(await legeAb(k, { name: 'a.txt', mimeType: 'text/plain', inhalt: 'hallo' }), {
        gespeichert: true,
        name: 'a.txt',
        groesse: 5,
        ueberschrieben: false,
        stufe: 'auch_andere',
    });
    assert.equal(gelegt[0].inhalt, 'hallo');
    const b64 = await legeAb(k, {
        name: 'b.bin',
        mimeType: 'application/octet-stream',
        inhalt: Buffer.from([1, 2, 3]).toString('base64'),
        kodierung: 'base64',
    });
    assert.equal(b64.groesse, 3);
    assert.deepEqual([...(gelegt[1].inhalt as Uint8Array)], [1, 2, 3]);
    class DateiErgebnisArt {
        readonly art = 'datei';
        readonly name = 'c.png';
        readonly mimeType = 'image/png';
        readonly #b = new Uint8Array([9, 8]);
        get bytes() {
            return this.#b;
        }
    }
    assert.equal((await legeAb(k, new DateiErgebnisArt())).groesse, 2);
    assert.deepEqual([...(gelegt[2].inhalt as Uint8Array)], [9, 8]);
    assert.equal((await legeAb(k, { art: 'datei', name: 'd.csv', mimeType: 'text/csv', inhalt: 'x,y' })).groesse, 3);

    await assert.rejects(
        legeAb(laufKontext({ ablage: null }).kontext, { name: 'a', mimeType: 'text/plain', inhalt: 'x' }),
        (e: DriveAblageFehler) => e.code === 'schreiben_aus' && /nur_ich/.test(e.message) && /auch_andere/.test(e.message),
    );
    await assert.rejects(
        legeAb(undefined, { name: 'a', mimeType: 'text/plain', inhalt: 'x' }),
        (e: DriveAblageFehler) => e.code === 'kein_kontext',
    );
    for (const kaputt of [
        null,
        {},
        { name: '', mimeType: 'a/b', inhalt: 'x' },
        { name: 'a', mimeType: 'a/b', inhalt: 5 },
        { name: 'a', mimeType: 'a/b', inhalt: '%%', kodierung: 'base64' },
        { name: 'a', mimeType: 'a/b', inhalt: 'x', kodierung: 'hex' },
    ])
        await assert.rejects(legeAb(k, kaputt), (e: DriveAblageFehler) => e.code === 'eingabe_ungueltig', JSON.stringify(kaputt));
    const limit = {
        stufe: 'auch_andere' as const,
        lege: async () => {
            throw Object.assign(new Error('Tageslimit erreicht.'), { code: 'limit_erreicht' });
        },
    };
    await assert.rejects(
        legeAb(laufKontext({ ablage: limit }).kontext, { name: 'a', mimeType: 'text/plain', inhalt: 'x' }),
        (e: DriveAblageFehler) => e.code === 'limit_erreicht' && /Tageslimit/.test(e.message),
    );
});

test('Ablage-Dog: static anmeldung, mcpGuidance (Stufen, Freigabe), Pact als Elternteil; Kennel-Lauf mit Pact-Lieferant', async () => {
    const C = DriveAblageRetriever as unknown as { anmeldung: { art: string; rechte: string[] }[]; mcpGuidance: string };
    assert.deepEqual(
        C.anmeldung.map((a) => [a.art, a.rechte]),
        [['google', ['drive.file']]],
    );
    assert.match(C.mcpGuidance, /nur_ich/);
    assert.match(C.mcpGuidance, /auch_andere/);
    assert.match(C.mcpGuidance, /visitors may write/);
    assert.deepEqual(new DriveAblageRetriever().required, [DriveAblagePact]);

    const { ablage, gelegt } = ablageAttrappe();
    const { kontext } = laufKontext({ ablage });
    const D = class extends (DriveAblageRetriever as any) {
        constructor() {
            super();
            this.setLaufKontext(kontext);
        }
    } as unknown as DogClass;
    const map = new Map<string, DogClass>();
    for (const K of [
        QueryRetriever,
        BodyRetriever,
        D,
        supplier(DriveAblagePact, { name: 'lauf.txt', mimeType: 'text/plain', inhalt: 'aus dem Lauf' }),
    ] as DogClass[])
        map.set(new K().name, K);
    const season = await new KennelRun({ id: 'test-ablage', dogIds: ['base:DriveAblageRetriever', 'base:TestQuery'] }, map).run();
    const ran = season.exhausted.find((x) => x.name === 'DriveAblageRetriever') as unknown as { collected?: any; __error?: string };
    assert.equal(ran?.__error, undefined);
    assert.equal(ran?.collected?.gespeichert, true);
    assert.equal(ran?.collected?.stufe, 'nur_ich');
    assert.equal(gelegt[0].inhalt, 'aus dem Lauf');
});

test('DateiAusgabeFehler: Form wie core (name, code, status), Status-Standard 502', () => {
    const e = new DateiAusgabeFehler('x_y', 'text');
    assert.equal(e.name, 'DateiAusgabeFehler');
    assert.equal(e.status, 502);
    assert.ok(e instanceof Error);
});
