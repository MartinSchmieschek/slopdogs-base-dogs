/**
 * dogs-drive 0.3.0, Plugin `dateien` (Teil 7.8): was frueher im Server lag (DriveDateien, HochladeTokens,
 * DateienRouteHandler, mcp/tools/dateien.ts) — Werkzeuge, Routen, Upload-Token, kein halber Zustand, Konto-Pruefung,
 * Upload-Plaetze, Ablauf-Hinweis, Ruecknahme-Warteschlange, Heilung des Altbestands beim Start, vergissNutzer.
 * Host und Tabelle sind Attrappen (test/support/fakePluginHost.ts), Drive ist test/support/fakeDrive.ts. Kein Netz.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    DATEIEN_PLUGIN,
    DateienDienst,
    DriveClient,
    DriveDateienRetriever,
    HochladeTokens,
    erzeugeDateienPlugin,
    mitLeerlauf,
    type DateienPluginInstanz,
    type DrivePluginAntwort,
    type DrivePluginRoute,
    type DrivePluginWerkzeugErgebnis,
} from '@martinschmieschek/slopdogs-dogs-drive';
import { FakeDrive } from './support/fakeDrive';
import { BASIS, anfrage, fakeHost, teile, type FakeHost } from './support/fakePluginHost';

const KIB = 1024;
const ADRESSE_RX = /^https:\/\/slopdogs\.example\/k\/datei\?datei=[A-Za-z0-9_-]{22}$/;

function bytes(n: number, seed = 3): Uint8Array {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = (i * 17 + seed) & 0xff;
    return out;
}

function base64(b: Uint8Array): string {
    return Buffer.from(b).toString('base64');
}

/** Host mit verbundener alice (und optional bob), Plugin mit kleinen Stuecken und ohne Pausen. */
function aufbau(opts: { bob?: boolean } = {}): { h: FakeHost; p: DateienPluginInstanz; alice: FakeDrive; bob: FakeDrive | null } {
    const h = fakeHost();
    const alice = new FakeDrive('alice');
    h.drives.set('alice', alice);
    const bob = opts.bob ? new FakeDrive('bobbb') : null;
    if (bob) h.drives.set('bob', bob);
    const p = erzeugeDateienPlugin(h.host, { stueckBytes: 256 * KIB, heilPauseMs: 0, leerlaufMs: 60 });
    return { h, p, alice, bob };
}

async function werkzeug(p: DateienPluginInstanz, name: string, args: Record<string, unknown>, nutzerId: string | null = 'alice') {
    const w = p.werkzeuge!.find((x) => x.name === name);
    assert.ok(w, `Werkzeug ${name} fehlt`);
    return w.behandle(args, { nutzerId });
}

function daten(e: DrivePluginWerkzeugErgebnis): Record<string, unknown> {
    assert.equal(e.ok, true, e.ok ? '' : e.fehler);
    return (e as { daten: Record<string, unknown> }).daten;
}

function fehler(e: DrivePluginWerkzeugErgebnis): string {
    assert.equal(e.ok, false, 'Fehler erwartet');
    return (e as { fehler: string }).fehler;
}

function route(p: DateienPluginInstanz, methode: string, pfad: string): DrivePluginRoute {
    const r = p.routen!.find((x) => x.methode === methode && x.pfad === pfad);
    assert.ok(r, `Route ${methode} ${pfad} fehlt`);
    return r;
}

function json(a: DrivePluginAntwort): Record<string, unknown> {
    return a.json as Record<string, unknown>;
}

test('Plugin: Form wie core IDogPlugin — Name dateien, Werkzeuge, Routen, Kurzweg, System-Kennel, Ablage; dateiDienst bleibt', () => {
    const plugin = (DriveDateienRetriever as unknown as { plugin: typeof DATEIEN_PLUGIN }).plugin;
    assert.equal(plugin, DATEIEN_PLUGIN);
    assert.equal(plugin.version, 1);
    assert.equal(plugin.name, 'dateien');
    assert.ok(DriveDateienRetriever.dateiDienst, 'dateiDienst fuer aeltere Server');
    const { p } = aufbau();
    assert.deepEqual(
        p.werkzeuge!.map((w) => w.name),
        ['dateien_liste', 'dateien_ablegen', 'dateien_hochladen_adresse', 'dateien_freigeben', 'dateien_loeschen'],
    );
    for (const w of p.werkzeuge!) {
        assert.match(w.name, /^[a-z][a-z0-9_]{2,63}$/);
        assert.equal((w.inputSchema as { type: string }).type, 'object');
        assert.doesNotMatch(w.description, /\/f\//, `${w.name}: keine /f/-Adresse mehr im Text`);
    }
    assert.match(p.werkzeuge![3].description, /k\/datei\?datei=/);
    assert.deepEqual(
        p.routen!.map((r) => `${r.methode} ${r.pfad} ${r.anmeldung}${r.roh ? ' roh' : ''}`),
        [
            'GET  pflicht',
            'POST /hochladen-adresse pflicht',
            'PUT /hochladen/:token frei roh',
            'POST /:id/freigabe pflicht',
            'DELETE /:id/freigabe pflicht',
            'DELETE /:id pflicht',
        ],
    );
    assert.equal(p.kurzweg!.praefix, 'f');
    assert.ok(p.kurzweg!.idMuster.test('AbCdEfGhIjKlMnOpQrStUv'));
    assert.ok(!p.kurzweg!.idMuster.test('AbCdEfGhIjKlMnOpQrStU'));
    assert.ok(!p.kurzweg!.idMuster.test('../../etc/passwd0000000'));
    assert.equal(p.kurzweg!.ziel('AbCdEfGhIjKlMnOpQrStUv'), '/k/datei?datei=AbCdEfGhIjKlMnOpQrStUv');
    assert.equal(p.systemKennel!.id, 'datei');
    assert.equal(p.systemKennel!.name, 'Datei');
    assert.deepEqual(p.systemKennel!.dogIds, ['base:DriveDateiAusgabeRetriever']);
    assert.ok(p.systemKennel!.beschreibung.length > 20);
    assert.equal(p.ablage!.art, 'google');
    assert.deepEqual(p.ablage!.rechte, ['drive.file']);
    assert.equal(typeof p.start, 'function');
    assert.equal(typeof p.vergissNutzer, 'function');
});

test('Werkzeuge: ohne Anmeldung no_identity, ohne Verbindung Fehler mit Verbinden-Link (basis + verbindenPfad)', async () => {
    const { p, h } = aufbau();
    assert.match(fehler(await werkzeug(p, 'dateien_liste', {}, null)), /^no_identity: /);
    const ohne = fehler(await werkzeug(p, 'dateien_liste', {}, 'carol'));
    assert.match(ohne, /^nicht_verbunden: .* Connect: https:\/\/slopdogs\.example\/auth\/verbinden\/google — Open the connect link/);
    // Immer die eigene Verbindung des Aufrufers, mit drive.file.
    assert.deepEqual(h.verbindungen.at(-1), { nutzerId: 'carol', rechte: ['drive.file'] });
});

test('dateien_ablegen mit freigeben: Datei in Drive, oeffentlich ueber /k/datei, Zeile mit Konto, Drive „Jeder mit dem Link“', async () => {
    const { p, h, alice } = aufbau();
    const inhalt = bytes(5000);
    const d = daten(
        await werkzeug(p, 'dateien_ablegen', { name: 'bild.png', mimeType: 'image/png', inhaltBase64: base64(inhalt), freigeben: true }),
    );
    const datei = d.datei as { id: string; oeffentlich: string; groesse: number };
    assert.equal(d.ok, true);
    assert.match(datei.oeffentlich, ADRESSE_RX);
    assert.ok(!datei.oeffentlich.includes(datei.id), 'die Drive-ID steht nie in der oeffentlichen Adresse');
    assert.equal(datei.groesse, 5000);
    assert.deepEqual([...alice.files.get(datei.id)!.content], [...inhalt]);
    assert.ok(alice.istOeffentlich(datei.id));
    assert.equal(h.freigaben.zeilen.length, 1);
    const zeile = h.freigaben.zeilen[0];
    assert.equal(zeile.driveOeffentlich, true);
    assert.equal(zeile.kontoMail, 'alice@example.com');
    assert.equal(datei.oeffentlich, `${BASIS}/k/datei?datei=${zeile.publicId}`);
    // Anzeige fuer den Lese-Dog: die appProperty traegt dieselbe Adresse.
    const [gelistet] = (await new DriveClient(alice.fetch).liste()).dateien;
    assert.equal(gelistet.oeffentlich, datei.oeffentlich);
    // Liste ueber das Werkzeug: dieselbe Adresse, maxBytes.
    const liste = daten(await werkzeug(p, 'dateien_liste', {}));
    assert.equal((liste.dateien as { oeffentlich: string }[])[0].oeffentlich, datei.oeffentlich);
    assert.equal(liste.maxBytes, 25 * 1024 * 1024);
});

test('dateien_ablegen: kein Base64 → ungueltig, mehr als 3 MB → zu_gross, beides ohne Aufruf an Drive', async () => {
    const { p, alice } = aufbau();
    assert.match(fehler(await werkzeug(p, 'dateien_ablegen', { name: 'a.txt', inhaltBase64: '###' })), /^ungueltig: /);
    const gross = base64(bytes(DateienDienst.ABLEGEN_MAX_BYTES + 1));
    assert.match(
        fehler(await werkzeug(p, 'dateien_ablegen', { name: 'a.bin', inhaltBase64: gross })),
        /^zu_gross: .*dateien_hochladen_adresse/,
    );
    assert.equal(alice.calls.length, 0);
});

test('dateien_freigeben an/aus: Adresse und Drive-Freigabe kommen und gehen zusammen; Altbestand ohne Drive-Freigabe auch ohne Verbindung', async () => {
    const { p, h, alice } = aufbau();
    const id = (daten(await werkzeug(p, 'dateien_ablegen', { name: 'a.txt', inhaltBase64: base64(bytes(10)) })).datei as { id: string }).id;
    const an = daten(await werkzeug(p, 'dateien_freigeben', { datei: id, an: true }));
    assert.match(String(an.oeffentlich), ADRESSE_RX);
    assert.ok(alice.istOeffentlich(id));
    const aus = daten(await werkzeug(p, 'dateien_freigeben', { datei: id, an: false }));
    assert.equal(aus.entzogen, true);
    assert.equal(alice.istOeffentlich(id), false);
    assert.equal(h.freigaben.zeilen.length, 0);
    assert.equal((await new DriveClient(alice.fetch).metadaten(id)).oeffentlich, null, 'Anzeige entfernt');
    // Altbestand (ohne Drive-Freigabe) und Verbindung weg: entziehen geht trotzdem.
    await h.freigaben.freigeben('alice', id, { name: 'a.txt', mimeType: 'text/plain', size: 10, etag: null });
    h.drives.delete('alice');
    assert.equal(daten(await werkzeug(p, 'dateien_freigeben', { datei: id, an: false })).entzogen, true);
    assert.equal(h.freigaben.zeilen.length, 0);
});

test('Kein halber Zustand: Tabelle scheitert → Drive-Freigabe zurueck; Drive lehnt ab → keine Zeile', async () => {
    const { p, h, alice } = aufbau();
    const id = (daten(await werkzeug(p, 'dateien_ablegen', { name: 'a.txt', inhaltBase64: base64(bytes(10)) })).datei as { id: string }).id;
    h.freigaben.kaputt.add('freigeben');
    assert.equal((await werkzeug(p, 'dateien_freigeben', { datei: id, an: true })).ok, false);
    assert.equal(alice.istOeffentlich(id), false, 'Berechtigung zurueckgenommen');
    assert.equal(h.freigaben.zeilen.length, 0);
    h.freigaben.kaputt.delete('freigeben');

    alice.stoerung = (u, m) =>
        m === 'POST' && u.pathname.endsWith('/permissions')
            ? new Response(JSON.stringify({ error: { errors: [{ reason: 'publishOutNotPermitted' }] } }), { status: 403 })
            : null;
    const abgelehnt = fehler(await werkzeug(p, 'dateien_freigeben', { datei: id, an: true }));
    assert.match(abgelehnt, /^keine_rechte: Google Drive hat die Freigabe abgelehnt: .*Nichts wurde freigegeben\./);
    assert.equal(h.freigaben.zeilen.length, 0);
    assert.equal(alice.istOeffentlich(id), false);
});

test('Kein halber Zustand: Entziehen und Loeschen, wenn Drive die Berechtigung nicht hergibt → alles bleibt; Tabelle scheitert → Berechtigung zurueck', async () => {
    const { p, h, alice } = aufbau();
    const id = (
        daten(await werkzeug(p, 'dateien_ablegen', { name: 'a.txt', inhaltBase64: base64(bytes(10)), freigeben: true })).datei as {
            id: string;
        }
    ).id;
    alice.stoerung = (u, m) => (m === 'DELETE' && u.pathname.includes('/permissions/') ? new Response('{}', { status: 500 }) : null);
    assert.match(
        fehler(await werkzeug(p, 'dateien_freigeben', { datei: id, an: false })),
        new RegExp(DateienDienst.NICHTS_GEAENDERT_ENTZUG.slice(0, 30)),
    );
    assert.equal(h.freigaben.zeilen.length, 1);
    assert.ok(alice.istOeffentlich(id));
    assert.match(fehler(await werkzeug(p, 'dateien_loeschen', { datei: id })), /Nichts wurde geloescht\./);
    assert.equal(h.freigaben.zeilen.length, 1);
    assert.equal(alice.files.get(id)!.trashed, false);
    alice.stoerung = null;

    h.freigaben.kaputt.add('entziehe');
    assert.equal((await werkzeug(p, 'dateien_freigeben', { datei: id, an: false })).ok, false);
    assert.ok(alice.istOeffentlich(id), 'Drive-Freigabe wiederhergestellt');
    assert.equal(h.freigaben.zeilen.length, 1);
    h.freigaben.kaputt.delete('entziehe');

    assert.equal(daten(await werkzeug(p, 'dateien_loeschen', { datei: id })).ok, true);
    assert.equal(h.freigaben.zeilen.length, 0);
    assert.equal(alice.istOeffentlich(id), false);
    assert.equal(alice.files.get(id)!.trashed, true, 'in den Papierkorb');
});

test('Konto-Pruefung: mit anderem Google-Konto verbunden → 409 anderes_konto (maskiert), nichts aendert sich', async () => {
    const { p, h, alice } = aufbau();
    const id = (
        daten(await werkzeug(p, 'dateien_ablegen', { name: 'a.txt', inhaltBase64: base64(bytes(10)), freigeben: true })).datei as {
            id: string;
        }
    ).id;
    h.status.set('alice', { kontoMail: 'zweites@example.org' });
    const e1 = fehler(await werkzeug(p, 'dateien_freigeben', { datei: id, an: false }));
    assert.match(e1, /^anderes_konto: .*a\*\*\*@example\.com.* Connect: https:\/\/slopdogs\.example\/auth\/verbinden\/google/);
    assert.ok(!e1.includes('alice@example.com'), 'Konto nur maskiert');
    assert.match(fehler(await werkzeug(p, 'dateien_loeschen', { datei: id })), /^anderes_konto: /);
    assert.equal(h.freigaben.zeilen.length, 1);
    assert.ok(alice.istOeffentlich(id));
    assert.equal(alice.files.get(id)!.trashed, false);
    assert.equal(DateienDienst.maskiere('x'), '***');
});

test('Ablauf-Hinweis: laeuft die Verbindung in 24 h ab, traegt jede Werkzeug-Antwort verbindungHinweis mit Link', async () => {
    const { p, h } = aufbau();
    h.status.set('alice', { hinweisFaellig: true, laeuftVoraussichtlichAb: '2026-12-15T10:00:00.000Z' });
    const d = daten(await werkzeug(p, 'dateien_liste', {}));
    assert.match(String(d.verbindungHinweis), /2026-12-15T10:00:00\.000Z.*https:\/\/slopdogs\.example\/auth\/verbinden\/google/);
    h.status.set('alice', { hinweisFaellig: false, laeuftVoraussichtlichAb: '2026-12-20T10:00:00.000Z' });
    assert.equal(daten(await werkzeug(p, 'dateien_liste', {})).verbindungHinweis, undefined);
});

test('Routen: Liste, Upload-Adresse, Upload-PUT als Strom (resumable), Freigabe an/aus, Loeschen — gleiche Status und JSON', async () => {
    const { p, h, alice } = aufbau();
    const leer = await route(p, 'GET', '').behandle(anfrage());
    assert.equal(leer.status, 200);
    assert.equal(leer.kopf?.['cache-control'], 'no-store');
    assert.deepEqual(json(leer), { ok: true, ordner: 'SlopDogs', dateien: [], naechsteSeite: null, maxBytes: 25 * 1024 * 1024 });
    assert.equal((await route(p, 'GET', '').behandle(anfrage({ nutzerId: null }))).status, 401);

    const adr = await route(p, 'POST', '/hochladen-adresse').behandle(anfrage({ body: { name: 'gross.bin', freigeben: true } }));
    assert.equal(adr.status, 200);
    const a = json(adr) as { ok: boolean; uploadPfad: string; uploadUrl: string; method: string; expiresAt: string; maxBytes: number };
    assert.match(a.uploadPfad, /^\/api\/dateien\/hochladen\/[A-Za-z0-9_-]{43}$/);
    assert.equal(a.uploadUrl, BASIS + a.uploadPfad);
    assert.equal(a.method, 'PUT');
    assert.equal(Date.parse(a.expiresAt), h.uhr.jetzt + HochladeTokens.GUELTIG_MS);
    const token = a.uploadPfad.split('/').pop()!;

    const inhalt = bytes(700 * KIB);
    const put = await route(p, 'PUT', '/hochladen/:token').behandle(
        anfrage({
            params: { token },
            nutzerId: null,
            roh: teile(inhalt),
            kopf: { 'Content-Type': 'application/x-test', 'Content-Length': String(inhalt.byteLength) },
        }),
    );
    assert.equal(put.status, 200, JSON.stringify(put.json));
    const datei = (json(put) as { datei: { id: string; oeffentlich: string; mimeType: string } }).datei;
    assert.match(datei.oeffentlich, ADRESSE_RX);
    assert.equal(datei.mimeType, 'application/x-test');
    assert.deepEqual([...alice.files.get(datei.id)!.content], [...inhalt]);
    assert.ok(
        alice.calls.some((c) => c.url.includes('uploadType=resumable')),
        'gross → resumable',
    );

    const nochmal = await route(p, 'PUT', '/hochladen/:token').behandle(anfrage({ params: { token }, roh: teile(bytes(5)) }));
    assert.equal(nochmal.status, 404);
    assert.equal(json(nochmal).error, 'upload_token_ungueltig');

    const aus = await route(p, 'DELETE', '/:id/freigabe').behandle(anfrage({ params: { id: datei.id } }));
    assert.deepEqual(json(aus), { ok: true, entzogen: true });
    const an = await route(p, 'POST', '/:id/freigabe').behandle(anfrage({ params: { id: datei.id } }));
    assert.equal(an.status, 200);
    assert.match(String(json(an).oeffentlich), ADRESSE_RX);
    const weg = await route(p, 'DELETE', '/:id').behandle(anfrage({ params: { id: datei.id } }));
    assert.deepEqual(json(weg), { ok: true });
    assert.equal(alice.files.get(datei.id)!.trashed, true);

    const fremd = await route(p, 'DELETE', '/:id').behandle(anfrage({ params: { id: datei.id }, nutzerId: 'bob' }));
    assert.equal(fremd.status, 409);
    assert.deepEqual(Object.keys(json(fremd)).sort(), ['error', 'error_description', 'verbindenPfad']);
    assert.equal(json(fremd).verbindenPfad, '/auth/verbinden/google');
    const kaputt = await route(p, 'DELETE', '/:id').behandle(anfrage({ params: { id: 'x' } }));
    assert.equal(kaputt.status, 400);
    assert.equal(json(kaputt).error, 'ungueltig');
});

test('Upload-PUT: fremder Nutzer 403, zu gross 413 (nichts in Drive), Body fehlt 400, Plaetze voll 429 mit Retry-After — Token bleibt gueltig', async () => {
    const { p, alice } = aufbau();
    const neu = async (name: string) =>
        ((await route(p, 'POST', '/hochladen-adresse').behandle(anfrage({ body: { name } }))).json as { uploadPfad: string }).uploadPfad
            .split('/')
            .pop()!;
    const put = route(p, 'PUT', '/hochladen/:token');

    const t1 = await neu('a.bin');
    const fremd = await put.behandle(anfrage({ params: { token: t1 }, nutzerId: 'bob', roh: teile(bytes(5)) }));
    assert.equal(fremd.status, 403);
    assert.equal(json(fremd).error, 'fremder_nutzer');
    assert.equal((await put.behandle(anfrage({ params: { token: t1 }, roh: teile(bytes(5)) }))).status, 404, 'fail-closed: verbraucht');

    const t2 = await neu('b.bin');
    const gross = await put.behandle(
        anfrage({ params: { token: t2 }, roh: teile(bytes(5)), kopf: { 'content-length': String(26 * 1024 * 1024) } }),
    );
    assert.equal(gross.status, 413);
    const t3 = await neu('c.bin');
    assert.equal((await put.behandle(anfrage({ params: { token: t3 } }))).status, 400);
    assert.equal([...alice.files.values()].filter((f) => f.appProperties.slopdogs === 'datei').length, 0);

    // Beide Plaetze von alice belegt → 429, das Token bleibt gueltig.
    const t4 = await neu('d.bin');
    const frei1 = p.dienst.belegePlatz('alice')!;
    const frei2 = p.dienst.belegePlatz('alice')!;
    assert.equal(p.dienst.belegePlatz('alice'), null);
    const voll = await put.behandle(anfrage({ params: { token: t4 }, roh: teile(bytes(5)) }));
    assert.equal(voll.status, 429);
    assert.equal(voll.kopf?.['retry-after'], '5');
    assert.equal(json(voll).error, 'zu_viele_uploads');
    frei1();
    frei2();
    frei2();
    const ok = await put.behandle(anfrage({ params: { token: t4 }, roh: teile(bytes(5)) }));
    assert.equal(ok.status, 200);
    // Gesamtgrenze: 4 Plaetze im Prozess.
    const f = [p.dienst.belegePlatz('u1'), p.dienst.belegePlatz('u2'), p.dienst.belegePlatz('u3'), p.dienst.belegePlatz('u4')];
    assert.ok(f.every(Boolean));
    assert.equal(p.dienst.belegePlatz('u5'), null);
    f.forEach((x) => x!());
});

test('Upload-PUT: stehender Body (kein Byte im Leerlauf) bricht ab — 408, nichts in Drive, Platz frei', async () => {
    const { p, alice } = aufbau();
    const token = (
        (await route(p, 'POST', '/hochladen-adresse').behandle(anfrage({ body: { name: 'h.bin' } }))).json as { uploadPfad: string }
    ).uploadPfad
        .split('/')
        .pop()!;
    async function* haengt(): AsyncIterable<Uint8Array> {
        yield bytes(10);
        await new Promise(() => undefined);
    }
    const r = await route(p, 'PUT', '/hochladen/:token').behandle(anfrage({ params: { token }, roh: haengt() }));
    assert.equal(r.status, 408);
    assert.equal(json(r).error, 'upload_leerlauf');
    assert.equal([...alice.files.values()].filter((f) => f.appProperties.slopdogs === 'datei').length, 0);
    assert.ok(p.dienst.belegePlatz('alice'), 'Platz wieder frei');
    // Abbruch durch den Client (Signal) ebenso.
    const ac = new AbortController();
    const it = mitLeerlauf(haengt(), 10_000, ac.signal)[Symbol.asyncIterator]();
    await it.next();
    setTimeout(() => ac.abort(), 5);
    await assert.rejects(it.next(), (e: { code?: string }) => e.code === 'upload_leerlauf');
});

test('Upload-Token: 10 min, einmal, an den Nutzer gebunden, gedeckelt; nur der Hash liegt im Speicher', () => {
    let jetzt = 1_000_000;
    const t = new HochladeTokens(() => jetzt);
    const ziel = { userId: 'u', name: 'a', ersetzeId: null, freigeben: false };
    const a = t.ausgeben(ziel)!;
    assert.match(a.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(a.ablaufMs, jetzt + HochladeTokens.GUELTIG_MS);
    assert.equal(t.besitzerVon(a.token), 'u');
    assert.ok(!JSON.stringify([...(t as unknown as { eintraege: Map<string, unknown> }).eintraege.keys()]).includes(a.token));
    assert.deepEqual(t.einloesen(a.token, null), { ok: true, ziel });
    assert.deepEqual(t.einloesen(a.token, null), { ok: false, grund: 'upload_token_ungueltig' });
    const b = t.ausgeben(ziel)!;
    jetzt += HochladeTokens.GUELTIG_MS;
    assert.equal(t.besitzerVon(b.token), null);
    assert.deepEqual(t.einloesen(b.token, 'u'), { ok: false, grund: 'upload_token_ungueltig' });
    jetzt += 1;
    for (let i = 0; i < HochladeTokens.MAX_JE_NUTZER; i++) assert.ok(t.ausgeben(ziel));
    assert.equal(t.ausgeben(ziel), null);
    t.vergissNutzer('u');
    assert.equal(t.anzahl, 0);
    assert.deepEqual(t.einloesen('kurz', null), { ok: false, grund: 'upload_token_ungueltig' });
});

test('start(): Altbestand heilt mit der Verbindung des Besitzers; ohne Verbindung bleibt er; scheitert der Vermerk, geht die Berechtigung weg; keine Drive-ID im Log', async () => {
    const { p, h, alice, bob } = aufbau({ bob: true });
    const c = new DriveClient(alice.fetch);
    const a1 = await c.ladeHoch({ name: 'alt1.txt', mimeType: 'text/plain' }, bytes(10));
    const a2 = await c.ladeHoch({ name: 'alt2.txt', mimeType: 'text/plain' }, bytes(11));
    const b1 = await new DriveClient(bob!.fetch).ladeHoch({ name: 'bob.txt', mimeType: 'text/plain' }, bytes(12));
    for (const [o, d] of [
        ['alice', a1],
        ['alice', a2],
        ['bob', b1],
        ['carol', { id: 'carolsDatei0000xyz', name: 'c', mimeType: 'text/plain', groesse: 1 }],
    ] as const)
        await h.freigaben.freigeben(o, d.id, { name: d.name, mimeType: d.mimeType, size: d.groesse ?? 0, etag: null });
    h.drives.delete('bob');
    await p.start!();
    const zeile = (id: string) => h.freigaben.zeilen.find((z) => z.driveFileId === id)!;
    assert.equal(zeile(a1.id).driveOeffentlich, true);
    assert.equal(zeile(a2.id).driveOeffentlich, true);
    assert.ok(alice.istOeffentlich(a1.id) && alice.istOeffentlich(a2.id));
    assert.equal(zeile(b1.id).driveOeffentlich, false, 'ohne Verbindung des Besitzers bleibt der Altbestand');
    assert.equal(bob!.istOeffentlich(b1.id), false);
    const log = JSON.stringify(h.logs);
    for (const id of [a1.id, a2.id, b1.id, 'carolsDatei0000xyz']) assert.ok(!log.includes(id), 'keine Drive-ID im Log');
    assert.match(log, /2 geheilt/);

    // Vermerk scheitert: die gerade gesetzte Berechtigung wird wieder entfernt (die Tabelle bleibt die Wahrheit).
    h.drives.set('bob', bob!);
    h.freigaben.kaputt.add('vermerkeDriveOeffentlich');
    await p.start!();
    assert.equal(bob!.istOeffentlich(b1.id), false);
    assert.equal(zeile(b1.id).driveOeffentlich, false);
    h.freigaben.kaputt.delete('vermerkeDriveOeffentlich');
    // Tabelle nicht lesbar: start() wirft nicht.
    h.freigaben.kaputt.add('ohneOeffentlich');
    await p.start!();
});

test('Ruecknahme-Warteschlange: scheitert das Zuruecknehmen einer Berechtigung ohne Zeile, wird es nachgeholt', async () => {
    const { p, h, alice } = aufbau();
    const id = (daten(await werkzeug(p, 'dateien_ablegen', { name: 'a.txt', inhaltBase64: base64(bytes(10)) })).datei as { id: string }).id;
    h.freigaben.kaputt.add('freigeben');
    alice.stoerung = (u, m) => (m === 'DELETE' && u.pathname.includes('/permissions/') ? new Response('{}', { status: 500 }) : null);
    assert.equal((await werkzeug(p, 'dateien_freigeben', { datei: id, an: true })).ok, false);
    assert.ok(alice.istOeffentlich(id), 'Ruecknahme gescheitert');
    assert.equal(p.dienst.ruecknahmenOffen, 1);
    alice.stoerung = null;
    await p.dienst.ruecknahmenNachholen(true);
    assert.equal(alice.istOeffentlich(id), false);
    assert.equal(p.dienst.ruecknahmenOffen, 0);
    p.dienst.stoppe();
});

test('vergissNutzer: Drive-Freigaben weg, Zeilen weg, offene Upload-Adressen verfallen', async () => {
    const { p, h, alice } = aufbau();
    const id = (
        daten(await werkzeug(p, 'dateien_ablegen', { name: 'a.txt', inhaltBase64: base64(bytes(10)), freigeben: true })).datei as {
            id: string;
        }
    ).id;
    await route(p, 'POST', '/hochladen-adresse').behandle(anfrage({ body: { name: 'x' } }));
    assert.equal(p.dienst.tokens.anzahl, 1);
    await p.vergissNutzer!('alice');
    assert.equal(h.freigaben.zeilen.length, 0);
    assert.equal(alice.istOeffentlich(id), false);
    assert.equal(p.dienst.tokens.anzahl, 0);
});
