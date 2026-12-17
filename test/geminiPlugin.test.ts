/**
 * dogs-gemini 0.2.1, Plugin `gemini`: POST /api/gemini/token praegt aus dem eigenen Key des angemeldeten Nutzers ein
 * Ephemeral Token, mit `{ kennel }` ersatzweise aus dem Besitzer-Key; POST /api/gemini/token/besucher nur aus dem Besitzer-Key.
 * Geprueft: Reihenfolge der Abweisungen (401, 503, 429, 409), die Anfrage an Google genau nach Doku, Client-Body ohne Wirkung,
 * nur { token, ablauf, modell } zurueck, feste Codes fuer jeden Fehler, Laufzeit je Weg (30 oder 10 Minuten, B1), Ratenlimits
 * (Minute in Anfragen, Tag in Einheiten zu 5 Minuten), und dass der Key in keiner Antwort und keinem Log steht. Host und Google
 * sind Attrappen, kein Netz.
 *
 * Schluessel und Tokens entstehen zur Laufzeit (randomBytes); Vergleiche mit ihnen laufen ueber `assert.ok(…, Text)`,
 * damit ein Fehlschlag sie nicht ausgibt.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
    GEMINI_ALIAS,
    GEMINI_MODELL,
    GEMINI_MODELL_PFAD,
    GEMINI_PLUGIN,
    GEMINI_PLUGIN_NAME,
    GEMINI_SITZUNGSSTART_MS,
    GEMINI_TOKEN_EINHEIT_MS,
    GEMINI_TOKEN_FELDMASKE,
    GEMINI_TOKEN_LEBENSDAUER_KURZ_MS,
    GEMINI_TOKEN_LEBENSDAUER_MS,
    GEMINI_TOKEN_PFAD,
    GEMINI_TOKEN_URL,
    GeminiRatenlimit,
    GeminiStatus,
    GeminiTokenDienst,
    GeminiTokenPraeger,
    erzeugeGeminiPlugin,
    geminiTokenGewicht,
    type GeminiPluginAntwort,
    type GeminiPluginHost,
    type GeminiPluginOptionen,
    type GeminiPluginRoute,
} from '@martinschmieschek/slopdogs-dogs-gemini';

const START = Date.parse('2026-12-16T09:00:00Z');

interface Aufruf {
    url: string;
    init: RequestInit;
}

type Google = (aufruf: Aufruf) => Promise<Response>;

interface Aufbau {
    host: GeminiPluginHost;
    route: GeminiPluginRoute;
    key: string;
    token: string;
    aufrufe: Aufruf[];
    logs: { stufe: string; text: string }[];
    schluesselFragen: { nutzerId: string; alias?: string }[];
    uhr: { jetzt: number };
    google: { antwort: Google };
    keys: Map<string, string>;
}

function neuerKey(): string {
    return `AIza${randomBytes(24).toString('base64url')}`;
}

function neuesToken(): string {
    return `auth_tokens/${randomBytes(32).toString('hex')}`;
}

function json(status: number, daten: unknown, kopf: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(daten), { status, headers: { 'content-type': 'application/json', ...kopf } });
}

/** Host mit alice (eigener Key), Google antwortet standardmaessig mit einem Token. */
function aufbau(opts: { ohneSchluesselMethode?: boolean; optionen?: GeminiPluginOptionen } = {}): Aufbau {
    const key = neuerKey();
    const token = neuesToken();
    const aufrufe: Aufruf[] = [];
    const logs: { stufe: string; text: string }[] = [];
    const schluesselFragen: { nutzerId: string; alias?: string }[] = [];
    const uhr = { jetzt: START };
    const keys = new Map<string, string>([['alice', key]]);
    const google: { antwort: Google } = {
        antwort: async () => json(200, { name: token, expireTime: new Date(uhr.jetzt + 300_000).toISOString(), uses: 1 }),
    };
    const host: GeminiPluginHost = {
        basis: () => 'https://slopdogs.example',
        fetch: (async (url: string | URL | Request, init?: RequestInit) => {
            const aufruf = { url: String(url), init: init ?? {} };
            aufrufe.push(aufruf);
            return google.antwort(aufruf);
        }) as typeof fetch,
        log: (stufe, text) => logs.push({ stufe, text }),
        now: () => uhr.jetzt,
    };
    if (!opts.ohneSchluesselMethode) {
        host.schluessel = async (nutzerId: string, alias?: string) => {
            schluesselFragen.push({ nutzerId, alias });
            return alias === GEMINI_ALIAS ? (keys.get(nutzerId) ?? null) : null;
        };
    }
    const p = erzeugeGeminiPlugin(host, opts.optionen);
    const route = p.routen!.find((r) => r.methode === 'POST' && r.pfad === '/token');
    assert.ok(route, 'Route POST /token fehlt');
    return { host, route, key, token, aufrufe, logs, schluesselFragen, uhr, google, keys };
}

function anfrage(nutzerId: string | null = 'alice', body: unknown = null) {
    return {
        params: {},
        query: {},
        body,
        nutzerId,
        roh: null,
        kopf: () => undefined,
        signal: new AbortController().signal,
    };
}

function feld(a: GeminiPluginAntwort): Record<string, unknown> {
    return a.json as Record<string, unknown>;
}

/** Weder Key noch Token stehen in Antwort-JSON, Kopf oder Log. */
function ohneGeheimnis(h: Aufbau, a: GeminiPluginAntwort, mitToken = false): void {
    const text = JSON.stringify({ json: a.json, kopf: a.kopf, logs: h.logs });
    assert.ok(!text.includes(h.key), 'der Key steht in Antwort oder Log');
    assert.ok(!text.includes(h.key.slice(4)), 'ein Teil des Keys steht in Antwort oder Log');
    if (!mitToken) assert.ok(!text.includes(h.token), 'das Token steht in einer Fehlerantwort oder im Log');
}

test('Plugin: Form wie core IDogPlugin — Name gemini, Routen POST /token (Pflicht) und POST /token/besucher (frei), an GeminiStatus', () => {
    assert.equal((GeminiStatus as unknown as { plugin: unknown }).plugin, GEMINI_PLUGIN);
    assert.equal(GEMINI_PLUGIN.version, 1);
    assert.equal(GEMINI_PLUGIN.name, 'gemini');
    assert.match(GEMINI_PLUGIN.name, /^[a-z][a-z0-9]{1,31}$/);
    const h = aufbau();
    const instanz = GEMINI_PLUGIN.erzeuge(h.host);
    assert.equal(instanz.routen?.length, 2);
    const [r, besucher] = instanz.routen!;
    assert.deepEqual(
        { methode: besucher.methode, pfad: besucher.pfad, anmeldung: besucher.anmeldung },
        { methode: 'POST', pfad: '/token/besucher', anmeldung: 'frei' },
    );
    assert.deepEqual(
        { methode: r.methode, pfad: r.pfad, anmeldung: r.anmeldung },
        { methode: 'POST', pfad: '/token', anmeldung: 'pflicht' },
    );
    assert.equal(GEMINI_TOKEN_PFAD, `/api/${GEMINI_PLUGIN_NAME}${r.pfad}`);
    assert.equal(GEMINI_MODELL, 'gemini-4-live');
    assert.equal(GEMINI_MODELL_PFAD, 'models/gemini-4-live');
    assert.equal(GEMINI_TOKEN_LEBENSDAUER_MS, 30 * 60_000);
    assert.equal(GEMINI_TOKEN_LEBENSDAUER_KURZ_MS, 10 * 60_000);
    assert.equal(GEMINI_TOKEN_EINHEIT_MS, 5 * 60_000);
    assert.equal(geminiTokenGewicht(GEMINI_TOKEN_LEBENSDAUER_MS), 6);
    assert.equal(geminiTokenGewicht(GEMINI_TOKEN_LEBENSDAUER_KURZ_MS), 2);
    assert.equal(GEMINI_SITZUNGSSTART_MS, 60_000);
});

test('Route: ohne Nutzer 401, nichts gefragt, nichts gesendet', async () => {
    const h = aufbau();
    const a = await h.route.behandle(anfrage(null));
    assert.equal(a.status, 401);
    assert.equal(h.schluesselFragen.length, 0);
    assert.equal(h.aufrufe.length, 0);
    assert.equal(a.kopf?.['cache-control'], 'no-store');
});

test('Route: aelterer Server ohne host.schluessel → 503 nicht_verfuegbar, nichts gesendet', async () => {
    const h = aufbau({ ohneSchluesselMethode: true });
    const a = await h.route.behandle(anfrage());
    assert.equal(a.status, 503);
    assert.deepEqual(a.json, { fehler: 'nicht_verfuegbar' });
    assert.equal(h.aufrufe.length, 0);
});

test('Route: ohne eigenen Key 409 kein_schluessel mit Hinweis und keyPfad, nichts gesendet', async () => {
    const h = aufbau();
    const a = await h.route.behandle(anfrage('bob'));
    assert.equal(a.status, 409);
    assert.equal(feld(a).fehler, 'kein_schluessel');
    assert.equal(feld(a).keyPfad, '/account?tab=keys');
    assert.match(String(feld(a).hinweis), /Key-Liste der Kontoseite/);
    assert.deepEqual(h.schluesselFragen, [{ nutzerId: 'bob', alias: 'gemini' }]);
    assert.equal(h.aufrufe.length, 0);
});

test('Route: host.schluessel wirft → 503 nicht_verfuegbar, fester Log-Code, nichts gesendet', async () => {
    const h = aufbau();
    h.host.schluessel = async () => {
        throw new Error(`Tresor kaputt ${h.key}`);
    };
    const a = await h.route.behandle(anfrage());
    assert.equal(a.status, 503);
    assert.deepEqual(a.json, { fehler: 'nicht_verfuegbar' });
    assert.equal(h.aufrufe.length, 0);
    assert.deepEqual(
        h.logs.map((l) => l.text),
        ['[gemini] token: schluessel_unlesbar'],
    );
    ohneGeheimnis(h, a);
});

test('Anfrage an Google: genau URL, Methode, zwei Kopfzeilen (Key nur im Kopf), Body ungewickelt, redirect error, Frist', async () => {
    const h = aufbau();
    const a = await h.route.behandle(anfrage());
    assert.equal(a.status, 200);
    assert.equal(h.aufrufe.length, 1);
    const { url, init } = h.aufrufe[0];
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/auth_tokens');
    assert.equal(url, GEMINI_TOKEN_URL);
    assert.ok(!url.includes(h.key), 'der Key steht in der URL');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal, 'ohne Abbruch-Signal (Frist)');
    const kopf = init.headers as Record<string, string>;
    assert.deepEqual(Object.keys(kopf).sort(), ['content-type', 'x-goog-api-key']);
    assert.ok(kopf['x-goog-api-key'] === h.key, 'x-goog-api-key ist nicht der Key des Nutzers');
    assert.equal(kopf['content-type'], 'application/json');
    assert.equal(typeof init.body, 'string');
    assert.ok(!String(init.body).includes(h.key), 'der Key steht im Body');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), ['bidiGenerateContentSetup', 'expireTime', 'fieldMask', 'newSessionExpireTime', 'uses']);
    assert.equal(body.uses, 1);
    assert.deepEqual(body.bidiGenerateContentSetup, { model: 'models/gemini-4-live' });
    // Nur das Modell gesperrt: Systemanweisung, Sprache, Werkzeuge und Transkription kommen aus dem Setup der Verbindung.
    assert.equal(body.fieldMask, 'model');
    assert.equal(GEMINI_TOKEN_FELDMASKE, 'model');
    const rfc3339Utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
    assert.match(String(body.expireTime), rfc3339Utc);
    assert.match(String(body.newSessionExpireTime), rfc3339Utc);
    const ablauf = Date.parse(String(body.expireTime));
    const sitzung = Date.parse(String(body.newSessionExpireTime));
    // 30 min (Standard von Google); eine neue Sitzung weiter nur binnen 1 min, uses 1
    assert.equal(ablauf - START, 30 * 60_000);
    assert.equal(sitzung - START, 60_000);
    assert.ok(sitzung > START && ablauf > sitzung, 'Zeiten nicht in der Zukunft oder falsch herum');
});

test('Client-Body ohne Wirkung: anderes Modell, uses, Zeiten, fieldMask und Key werden ignoriert', async () => {
    const h = aufbau();
    const fremd = {
        model: 'models/gemini-ultra',
        uses: 99,
        expireTime: '2030-01-01T00:00:00Z',
        newSessionExpireTime: '2030-01-01T00:00:00Z',
        bidiGenerateContentSetup: { model: 'models/anderes' },
        fieldMask: 'model,systemInstruction',
        key: 'fremder-key',
        url: 'https://evil.example/',
    };
    const a = await h.route.behandle(anfrage('alice', fremd));
    assert.equal(a.status, 200);
    const { url, init } = h.aufrufe[0];
    assert.equal(url, GEMINI_TOKEN_URL);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    assert.equal(body.uses, 1);
    assert.deepEqual(body.bidiGenerateContentSetup, { model: 'models/gemini-4-live' });
    assert.equal(body.fieldMask, 'model');
    assert.equal(body.expireTime, new Date(START + 30 * 60_000).toISOString());
    assert.ok((init.headers as Record<string, string>)['x-goog-api-key'] === h.key, 'fremder Key uebernommen');
    assert.equal(feld(a).modell, 'gemini-4-live');
});

test('Erfolg: nur { token, ablauf, modell }, Status 200, no-store; ablauf = gesendetes expireTime; Key nirgends', async () => {
    const h = aufbau();
    // Google liefert mehr Felder (auch ein anderes expireTime) — nichts davon geht weiter.
    h.google.antwort = async () =>
        json(200, { name: h.token, expireTime: '2099-01-01T00:00:00Z', uses: 1, extra: 'x', bidiGenerateContentSetup: {} });
    const a = await h.route.behandle(anfrage());
    assert.equal(a.status, 200);
    assert.equal(a.kopf?.['cache-control'], 'no-store');
    const j = feld(a);
    assert.deepEqual(Object.keys(j).sort(), ['ablauf', 'modell', 'token']);
    assert.ok(j.token === h.token, 'token ist nicht name aus der Antwort');
    assert.equal(j.ablauf, new Date(START + 30 * 60_000).toISOString());
    assert.equal(j.modell, 'gemini-4-live');
    assert.deepEqual(h.logs, []);
    ohneGeheimnis(h, a, true);
});

/** Ein Google-Fehlerfall: Antwort, erwarteter Status und erwartetes JSON. */
interface Fall {
    name: string;
    google: (h: Aufbau) => Promise<Response>;
    status: number;
    json: Record<string, unknown>;
    log: string;
}

const spiegel = (h: Aufbau, status: number) =>
    // Eine boese Fehlerantwort spiegelt Key und Token im Text und im Kopf.
    new Response(JSON.stringify({ error: { message: `API key not valid: ${h.key}`, token: h.token } }), {
        status,
        headers: { 'content-type': 'application/json', 'x-echo': h.key },
    });

const FAELLE: Fall[] = [
    {
        name: 'Google 400 (Key ungueltig)',
        google: async (h) => spiegel(h, 400),
        status: 502,
        json: { fehler: 'gemini_abgelehnt', status: 400 },
        log: '[gemini] token: gemini_abgelehnt (400)',
    },
    {
        name: 'Google 403 (Region/Tarif)',
        google: async (h) => spiegel(h, 403),
        status: 502,
        json: { fehler: 'gemini_abgelehnt', status: 403 },
        log: '[gemini] token: gemini_abgelehnt (403)',
    },
    {
        name: 'Google 404 (anderer 4xx)',
        google: async (h) => spiegel(h, 404),
        status: 502,
        json: { fehler: 'gemini_abgelehnt', status: 404 },
        log: '[gemini] token: gemini_abgelehnt (404)',
    },
    {
        name: 'Google 429 (Kontingent)',
        google: async (h) => spiegel(h, 429),
        status: 429,
        json: { fehler: 'gemini_kontingent' },
        log: '[gemini] token: gemini_kontingent (429)',
    },
    {
        name: 'Google 500',
        google: async (h) => spiegel(h, 500),
        status: 502,
        json: { fehler: 'gemini_nicht_erreichbar' },
        log: '[gemini] token: gemini_nicht_erreichbar (500)',
    },
    {
        name: 'Netzfehler',
        google: async (h) => {
            throw new TypeError(`fetch failed for ${h.key}`);
        },
        status: 502,
        json: { fehler: 'gemini_nicht_erreichbar' },
        log: '[gemini] token: gemini_nicht_erreichbar',
    },
    {
        name: 'kaputtes JSON',
        google: async (h) => new Response(`{"name":"${h.token}"`, { status: 200 }),
        status: 502,
        json: { fehler: 'gemini_antwort_ungueltig' },
        log: '[gemini] token: gemini_antwort_ungueltig',
    },
    {
        name: 'name fehlt',
        google: async () => json(200, { expireTime: '2026-12-16T09:05:00Z' }),
        status: 502,
        json: { fehler: 'gemini_antwort_ungueltig' },
        log: '[gemini] token: gemini_antwort_ungueltig',
    },
    {
        name: 'name leer',
        google: async () => json(200, { name: '' }),
        status: 502,
        json: { fehler: 'gemini_antwort_ungueltig' },
        log: '[gemini] token: gemini_antwort_ungueltig',
    },
    {
        name: 'name keine Zeichenkette',
        google: async () => json(200, { name: 12345 }),
        status: 502,
        json: { fehler: 'gemini_antwort_ungueltig' },
        log: '[gemini] token: gemini_antwort_ungueltig',
    },
    {
        name: 'name zu lang',
        google: async () => json(200, { name: 'a'.repeat(2049) }),
        status: 502,
        json: { fehler: 'gemini_antwort_ungueltig' },
        log: '[gemini] token: gemini_antwort_ungueltig',
    },
    {
        name: 'name mit Steuerzeichen',
        google: async (h) => json(200, { name: `${h.token}\r\nset-cookie: x` }),
        status: 502,
        json: { fehler: 'gemini_antwort_ungueltig' },
        log: '[gemini] token: gemini_antwort_ungueltig',
    },
    {
        name: 'JSON ohne Objekt',
        google: async () => json(200, null),
        status: 502,
        json: { fehler: 'gemini_antwort_ungueltig' },
        log: '[gemini] token: gemini_antwort_ungueltig',
    },
];

for (const f of FAELLE) {
    test(`Google-Fehler: ${f.name} → ${f.status} ${String(f.json.fehler)}, nur fester Log-Code, kein Key, kein Text von Google`, async () => {
        const h = aufbau();
        h.google.antwort = () => f.google(h);
        const a = await h.route.behandle(anfrage());
        assert.equal(a.status, f.status);
        assert.deepEqual(a.json, f.json);
        assert.deepEqual(
            h.logs.map((l) => l.text),
            [f.log],
        );
        assert.equal(a.kopf?.['cache-control'], 'no-store');
        assert.ok(!JSON.stringify(a).includes('API key not valid'), 'Text von Google weitergereicht');
        ohneGeheimnis(h, a);
    });
}

test('Name mit genau 2048 Zeichen geht noch durch', async () => {
    const h = aufbau();
    const lang = 'b'.repeat(2048);
    h.google.antwort = async () => json(200, { name: lang });
    const a = await h.route.behandle(anfrage());
    assert.equal(a.status, 200);
    assert.ok(feld(a).token === lang, 'langes Token nicht weitergegeben');
});

test('Frist: haengt Google, bricht die Anfrage nach timeoutMs ab → 502 gemini_nicht_erreichbar', async () => {
    const h = aufbau({ optionen: { timeoutMs: 30 } });
    h.google.antwort = ({ init }) =>
        new Promise<Response>((_, reject) => {
            init.signal?.addEventListener('abort', () => reject(new DOMException('timeout', 'TimeoutError')), { once: true });
        });
    const a = await h.route.behandle(anfrage());
    assert.equal(a.status, 502);
    assert.deepEqual(a.json, { fehler: 'gemini_nicht_erreichbar' });
    assert.equal(h.aufrufe[0].init.signal?.aborted, true);
});

test('Abbruch des Clients bricht die Anfrage an Google ab', async () => {
    const h = aufbau();
    const steuerung = new AbortController();
    h.google.antwort = ({ init }) =>
        new Promise<Response>((_, reject) => {
            init.signal?.addEventListener('abort', () => reject(new DOMException('abgebrochen', 'AbortError')), { once: true });
            setTimeout(() => steuerung.abort(), 5);
        });
    const a = await h.route.behandle({ ...anfrage(), signal: steuerung.signal });
    assert.equal(a.status, 502);
    assert.deepEqual(a.json, { fehler: 'gemini_nicht_erreichbar' });
});

test('Ratenlimit: 6 je Minute, dann 429 ratenlimit mit retry-after; nach einer Minute wieder frei; je Nutzer getrennt', async () => {
    const h = aufbau();
    h.keys.set('carol', neuerKey());
    for (let i = 0; i < 6; i++) assert.equal((await h.route.behandle(anfrage())).status, 200, `Versuch ${i + 1}`);
    const zuViel = await h.route.behandle(anfrage());
    assert.equal(zuViel.status, 429);
    assert.deepEqual(zuViel.json, { fehler: 'ratenlimit' });
    assert.equal(zuViel.kopf?.['retry-after'], '60');
    assert.equal(h.aufrufe.length, 6, 'nach dem Limit noch an Google gesendet');
    // Ein anderer Nutzer ist nicht betroffen.
    assert.equal((await h.route.behandle(anfrage('carol'))).status, 200);
    h.uhr.jetzt += 60_001;
    assert.equal((await h.route.behandle(anfrage())).status, 200);
});

test('Ratenlimit: 60 Einheiten je 24 Stunden = 10 lange Tokens (30 min); auch Versuche ohne Key zaehlen; vergissNutzer setzt zurueck', async () => {
    const h = aufbau();
    const p = erzeugeGeminiPlugin(h.host);
    const route = p.routen![0];
    for (let i = 0; i < 10; i++) {
        const a = await route.behandle(anfrage());
        assert.equal(a.status, 200, `Versuch ${i + 1}`);
        h.uhr.jetzt += 11_000; // hoechstens 6 je Minute
    }
    const zuViel = await route.behandle(anfrage());
    assert.equal(zuViel.status, 429);
    assert.deepEqual(zuViel.json, { fehler: 'ratenlimit' });
    // Wartezeit im Tagesfenster: bis das erste Token (6 Einheiten) aus dem Fenster faellt.
    assert.equal(zuViel.kopf?.['retry-after'], String(24 * 3600 - 10 * 11));
    assert.equal(h.aufrufe.length, 10, 'nach dem Limit noch an Google gesendet');
    // Ein Tag nach dem ersten Versuch ist wieder Platz.
    h.uhr.jetzt = START + 24 * 3600_000 + 1;
    assert.equal((await route.behandle(anfrage())).status, 200);

    // Versuche ohne Key zaehlen (sonst liesse sich der Tresor beliebig oft fragen).
    for (let i = 0; i < 6; i++) assert.equal((await route.behandle(anfrage('dave'))).status, 409);
    assert.equal((await route.behandle(anfrage('dave'))).status, 429);
    await p.vergissNutzer!('dave');
    assert.equal((await route.behandle(anfrage('dave'))).status, 409);
});

test('Ratenlimit: je Plugin-Instanz eigene Zaehler', async () => {
    const h = aufbau();
    for (let i = 0; i < 6; i++) await h.route.behandle(anfrage());
    assert.equal((await h.route.behandle(anfrage())).status, 429);
    const neu = erzeugeGeminiPlugin(h.host).routen![0];
    assert.equal((await neu.behandle(anfrage())).status, 200);
});

test('Route wirft nie: kaputtes host.fetch (synchroner Wurf) → 502, Log ohne Text', async () => {
    const h = aufbau();
    h.google.antwort = () => {
        throw new Error(`synchron ${h.key}`);
    };
    const a = await h.route.behandle(anfrage());
    assert.equal(a.status, 502);
    assert.deepEqual(a.json, { fehler: 'gemini_nicht_erreichbar' });
    ohneGeheimnis(h, a);
});

test('Ratenlimit: abgelaufene Nutzer werden ausgekehrt (hoechstens einmal je Minute)', () => {
    const uhr = { jetzt: START };
    const limit = new GeminiRatenlimit(() => uhr.jetzt);
    for (let i = 0; i < 1000; i++) assert.equal(limit.zaehle(`n${i}`).erlaubt, true);
    assert.equal(limit.groesse, 1000);
    uhr.jetzt += 24 * 3600_000 + 1;
    assert.equal(limit.zaehle('neu').erlaubt, true);
    assert.equal(limit.groesse, 1);
});

test('host.fetch wird am Host gerufen (ein fetch, das this braucht, funktioniert)', async () => {
    const key = neuerKey();
    const token = neuesToken();
    class Host implements GeminiPluginHost {
        aufrufe = 0;
        basis(): string {
            return 'https://slopdogs.example';
        }
        log(): void {}
        now(): number {
            return START;
        }
        async schluessel(): Promise<string | null> {
            return key;
        }
        fetch = async function (this: Host): Promise<Response> {
            if (!(this instanceof Host)) throw new TypeError('Illegal invocation');
            this.aufrufe++;
            return json(200, { name: token });
        } as unknown as typeof fetch;
    }
    const host = new Host();
    const a = await erzeugeGeminiPlugin(host).routen![0].behandle(anfrage());
    assert.equal(a.status, 200);
    assert.equal(host.aufrufe, 1);
});

// --- Kennel-Shell: Token fuer einen Kennel (eigener Key zuerst, sonst Besitzer-Key ueber den Server) ---

type Fund =
    { wert: string; herkunft: 'eigener' | 'besitzer'; besitzerId?: string } | { grund: 'kein_key' | 'besucher_limit_erreicht' } | null;

function mitKennel(
    fund: () => Fund,
    opts: { eigeneKeys?: boolean; eigenSicher?: (kennel: string, nutzerId: string) => Promise<boolean> } = {},
) {
    const h = aufbau();
    const fragen: { kennel: string; nutzerId: string | null }[] = [];
    const sicherFragen: { kennel: string; nutzerId: string }[] = [];
    h.host.schluesselFuerKennel = async (kennel, nutzerId) => {
        fragen.push({ kennel, nutzerId });
        return fund();
    };
    const eigenSicher = opts.eigenSicher;
    if (eigenSicher) {
        h.host.kennelEigenSicher = (kennel, nutzerId) => {
            sicherFragen.push({ kennel, nutzerId });
            return eigenSicher(kennel, nutzerId);
        };
    }
    if (opts.eigeneKeys === false) h.keys.clear();
    const p = erzeugeGeminiPlugin(h.host);
    const route = p.routen!.find((r) => r.pfad === '/token')!;
    const besucher = p.routen!.find((r) => r.pfad === '/token/besucher')!;
    return { h, p, fragen, sicherFragen, route, besucher };
}

function gesendeterKey(h: Aufbau): string {
    const kopf = new Headers(h.aufrufe[h.aufrufe.length - 1].init.headers);
    return kopf.get('x-goog-api-key') ?? '';
}

test('Kennel: eigener Key des Besuchers zuerst — der Server wird nicht gefragt, der Besitzer-Key nie benutzt', async () => {
    const besitzerKey = neuerKey();
    const t = mitKennel(() => ({ wert: besitzerKey, herkunft: 'besitzer', besitzerId: 'olga' }));
    const a = await t.route.behandle(anfrage('alice', { kennel: 'mein-kennel' }));
    assert.equal(a.status, 200);
    assert.equal(t.fragen.length, 0, 'der Server wurde gefragt, obwohl der Besucher einen eigenen Key hat');
    assert.ok(gesendeterKey(t.h) === t.h.key, 'es ging nicht der eigene Key an Google');
    assert.ok(gesendeterKey(t.h) !== besitzerKey, 'der Besitzer-Key wurde benutzt');
    assert.deepEqual(Object.keys(feld(a)).sort(), ['ablauf', 'modell', 'token']);
});

test('Kennel: ohne eigenen Key zieht der freigegebene Besitzer-Key; der Server bekommt Kennel und Nutzer', async () => {
    const besitzerKey = neuerKey();
    const t = mitKennel(() => ({ wert: besitzerKey, herkunft: 'besitzer', besitzerId: 'olga' }), { eigeneKeys: false });
    const a = await t.route.behandle(anfrage('alice', { kennel: 'mein-kennel' }));
    assert.equal(a.status, 200);
    assert.deepEqual(t.fragen, [{ kennel: 'mein-kennel', nutzerId: 'alice' }]);
    assert.ok(gesendeterKey(t.h) === besitzerKey, 'der Besitzer-Key ging nicht an Google');
    assert.ok(!JSON.stringify(a).includes(besitzerKey), 'der Besitzer-Key steht in der Antwort');
});

test('Kennel: Besitzer-Key nicht freigegeben oder kein Key → 409 kein_key, nichts an Google', async () => {
    for (const fund of [null, { grund: 'kein_key' as const }]) {
        const t = mitKennel(() => fund, { eigeneKeys: false });
        const a = await t.route.behandle(anfrage('alice', { kennel: 'mein-kennel' }));
        assert.equal(a.status, 409);
        assert.equal(feld(a).fehler, 'kein_key');
        assert.equal(t.h.aufrufe.length, 0);
    }
});

test('Kennel: Tageslimit des Besitzer-Keys erreicht → 429 besucher_limit_erreicht, nichts an Google', async () => {
    const t = mitKennel(() => ({ grund: 'besucher_limit_erreicht' }), { eigeneKeys: false });
    const a = await t.route.behandle(anfrage('alice', { kennel: 'mein-kennel' }));
    assert.equal(a.status, 429);
    assert.equal(feld(a).fehler, 'besucher_limit_erreicht');
    assert.equal(t.h.aufrufe.length, 0);
});

test('Kennel: ungueltige Kennel-ID im Body wird wie ohne Kennel behandelt (kein Besitzer-Key)', async () => {
    const t = mitKennel(() => ({ wert: neuerKey(), herkunft: 'besitzer' }), { eigeneKeys: false });
    const a = await t.route.behandle(anfrage('alice', { kennel: 'Gross/../x' }));
    assert.equal(a.status, 409);
    assert.equal(t.fragen.length, 0);
});

test('Besucher-Route: anonym — nur mit Kennel, nie ein eigener Key, nur der Besitzer-Key; ohne Kennel 400', async () => {
    const besitzerKey = neuerKey();
    const t = mitKennel(() => ({ wert: besitzerKey, herkunft: 'besitzer', besitzerId: 'olga' }));
    const ohne = await t.besucher.behandle(anfrage(null, {}));
    assert.equal(ohne.status, 400);
    assert.equal(feld(ohne).fehler, 'kennel_fehlt');
    const a = await t.besucher.behandle({ ...anfrage(null, { kennel: 'mein-kennel' }), quelle: 'adresse-1' });
    assert.equal(a.status, 200);
    assert.deepEqual(t.fragen, [{ kennel: 'mein-kennel', nutzerId: null }]);
    assert.ok(gesendeterKey(t.h) === besitzerKey, 'anonym ging nicht der Besitzer-Key an Google');
    // C9: wer angemeldet ist, nimmt die Sitzungs-Route (eigener Key zuerst); die Besucher-Route weist ihn ab, ohne den Server zu fragen.
    const vorher = t.fragen.length;
    const angemeldet = await t.besucher.behandle(anfrage('alice', { kennel: 'mein-kennel' }));
    assert.equal(angemeldet.status, 409);
    assert.equal(feld(angemeldet).fehler, 'nutze_token_route');
    assert.equal(t.fragen.length, vorher);
});

test('Besucher-Route: Besitzer-Key nicht freigegeben → 409 kein_key; Limit erreicht → 429 besucher_limit_erreicht', async () => {
    const kein = mitKennel(() => null);
    assert.equal((await kein.besucher.behandle(anfrage(null, { kennel: 'k' }))).status, 409);
    const voll = mitKennel(() => ({ grund: 'besucher_limit_erreicht' }));
    const a = await voll.besucher.behandle(anfrage(null, { kennel: 'k' }));
    assert.equal(a.status, 429);
    assert.equal(feld(a).fehler, 'besucher_limit_erreicht');
});

test('Besucher-Route: Drossel fuer den Besitzer-Key je Quelle (3 je Minute) und je Kennel (20 je Minute)', async () => {
    const t = mitKennel(() => ({ wert: neuerKey(), herkunft: 'besitzer', besitzerId: 'olga' }));
    const stati: number[] = [];
    for (let i = 0; i < 5; i++) stati.push((await t.besucher.behandle({ ...anfrage(null, { kennel: 'k' }), quelle: 'adresse-1' })).status);
    assert.deepEqual(stati, [200, 200, 200, 429, 429]);
    // eine andere Quelle ist frei
    assert.equal((await t.besucher.behandle({ ...anfrage(null, { kennel: 'k' }), quelle: 'adresse-2' })).status, 200);
});

test('GeminiStatus: die Anmeldung traegt kein besucherErlaubt (C1: Schritt 2 der Base-Dog-Schluessel bleibt zu)', () => {
    const anm = (GeminiStatus as unknown as { anmeldung: { alias: string; besucherErlaubt?: boolean }[] }).anmeldung[0];
    assert.equal(anm.alias, 'gemini');
    assert.equal(anm.besucherErlaubt, undefined);
});

test('Kennel-IDs mit Grossbuchstaben, Punkt und Unterstrich (A.b_c) gehen durch beide Routen (B5)', async () => {
    const t = mitKennel(() => ({ wert: neuerKey(), herkunft: 'besitzer', besitzerId: 'olga' }), { eigeneKeys: false });
    assert.equal((await t.route.behandle(anfrage('alice', { kennel: 'A.b_c' }))).status, 200);
    assert.equal((await t.besucher.behandle(anfrage(null, { kennel: 'A.b_c' }))).status, 200);
    assert.deepEqual(
        t.fragen.map((f) => f.kennel),
        ['A.b_c', 'A.b_c'],
    );
    for (const schlecht of ['.a', 'a/b', 'a%2Fb', ''])
        assert.equal((await t.besucher.behandle(anfrage(null, { kennel: schlecht }))).status, 400, schlecht);
});

test('C5: abgelehnte Versuche (kein Key) verbrauchen die Besitzer-Eimer nicht', async () => {
    let fund: Fund = null;
    const t = mitKennel(() => fund, { eigeneKeys: false });
    const q = { quelle: 'adresse-9' };
    for (let i = 0; i < 3; i++) assert.equal((await t.besucher.behandle({ ...anfrage(null, { kennel: 'k' }), ...q })).status, 409);
    fund = { wert: neuerKey(), herkunft: 'besitzer', besitzerId: 'olga' };
    // der Eimer je Quelle fasst 3 Tokens je Minute; die drei Fehlversuche haben keinen davon verbraucht
    const stati: number[] = [];
    for (let i = 0; i < 3; i++) stati.push((await t.besucher.behandle({ ...anfrage(null, { kennel: 'k' }), ...q })).status);
    assert.ok(stati.includes(200) && stati[0] === 200, JSON.stringify(stati));
});

test('N8: gleichzeitige Anfragen ueberschreiten den Eimer je Quelle nicht (vorgebucht vor dem await); Fehlversuche geben ihren Platz zurueck', async () => {
    const warte = () => new Promise<void>((r) => setTimeout(r, 15));
    let fund: Fund = { wert: neuerKey(), herkunft: 'besitzer', besitzerId: 'olga' };
    const t = mitKennel(() => fund);
    const alt = t.h.host.schluesselFuerKennel!;
    t.h.host.schluesselFuerKennel = async (k, n) => {
        await warte();
        return alt(k, n);
    };
    const q = { quelle: 'adresse-par' };
    const gleichzeitig = await Promise.all(
        Array.from({ length: 6 }, () => t.besucher.behandle({ ...anfrage(null, { kennel: 'k' }), ...q })),
    );
    const stati = gleichzeitig.map((a) => a.status).sort();
    assert.deepEqual(stati, [200, 200, 200, 429, 429, 429], 'drei je Minute, auch gleichzeitig');
    // Fehlversuche (kein Key) bleiben nicht im Eimer haengen
    fund = null;
    const t2 = mitKennel(() => fund, { eigeneKeys: false });
    const alt2 = t2.h.host.schluesselFuerKennel!;
    t2.h.host.schluesselFuerKennel = async (k, n) => {
        await warte();
        return alt2(k, n);
    };
    const q2 = { quelle: 'adresse-par2' };
    const fehl = await Promise.all(Array.from({ length: 3 }, () => t2.besucher.behandle({ ...anfrage(null, { kennel: 'k' }), ...q2 })));
    assert.deepEqual(
        fehl.map((a) => a.status),
        [409, 409, 409],
    );
    fund = { wert: neuerKey(), herkunft: 'besitzer', besitzerId: 'olga' };
    const danach = await Promise.all(Array.from({ length: 3 }, () => t2.besucher.behandle({ ...anfrage(null, { kennel: 'k' }), ...q2 })));
    assert.deepEqual(
        danach.map((a) => a.status),
        [200, 200, 200],
        'die Fehlversuche haben keinen Platz verbraucht',
    );
});

// --- B1: Laufzeit je Weg (30 min nur eigener Key ohne Kennel oder im eigenen, sicheren Kennel; sonst 10 min) ---

const LANG = 30 * 60_000;
const KURZ = 10 * 60_000;

/** expireTime im Body an Google, newSessionExpireTime und `ablauf` der Antwort — alle relativ zur Uhr. */
function laufzeiten(h: Aufbau, a: GeminiPluginAntwort): { google: number; sitzung: number; ablauf: number } {
    const body = JSON.parse(String(h.aufrufe[h.aufrufe.length - 1].init.body)) as Record<string, unknown>;
    return {
        google: Date.parse(String(body.expireTime)) - h.uhr.jetzt,
        sitzung: Date.parse(String(body.newSessionExpireTime)) - h.uhr.jetzt,
        ablauf: Date.parse(String(feld(a).ablauf)) - h.uhr.jetzt,
    };
}

const besitzerFund = (): Fund => ({ wert: neuerKey(), herkunft: 'besitzer', besitzerId: 'olga' });

test('Laufzeit: eigener Key ohne kennel → 30 min (Body an Google und ablauf); kennelEigenSicher wird nicht gefragt', async () => {
    const t = mitKennel(besitzerFund, { eigenSicher: async () => false });
    const a = await t.route.behandle(anfrage('alice'));
    assert.equal(a.status, 200);
    assert.deepEqual(laufzeiten(t.h, a), { google: LANG, sitzung: 60_000, ablauf: LANG });
    assert.equal(t.sicherFragen.length, 0);
});

test('Laufzeit: eigener Key im eigenen, sicheren Kennel (kennelEigenSicher true) → 30 min; gefragt mit Kennel und Nutzer', async () => {
    const t = mitKennel(besitzerFund, { eigenSicher: async () => true });
    const a = await t.route.behandle(anfrage('alice', { kennel: 'mein-kennel' }));
    assert.equal(a.status, 200);
    assert.deepEqual(laufzeiten(t.h, a), { google: LANG, sitzung: 60_000, ablauf: LANG });
    assert.deepEqual(t.sicherFragen, [{ kennel: 'mein-kennel', nutzerId: 'alice' }]);
    assert.ok(gesendeterKey(t.h) === t.h.key, 'es ging nicht der eigene Key an Google');
    assert.equal(t.fragen.length, 0);
});

/** Eigener Key mit Kennel, der Host sagt nicht ausdruecklich `true`: kurz (fail-safe). */
const KURZ_FAELLE: { name: string; eigenSicher?: () => Promise<boolean>; log?: string }[] = [
    { name: 'kennelEigenSicher false (fremder oder nicht sicherer Kennel)', eigenSicher: async () => false },
    { name: 'Methode fehlt (aelterer Server)' },
    {
        name: 'Methode wirft',
        eigenSicher: async () => {
            throw new Error('kaputt');
        },
        log: '[gemini] token: eigen_sicher_unlesbar',
    },
    { name: 'Methode liefert kein echtes true', eigenSicher: async () => 1 as unknown as boolean },
];

for (const f of KURZ_FAELLE) {
    test(`Laufzeit: eigener Key im Kennel, ${f.name} → 10 min, trotzdem ein Token aus dem eigenen Key`, async () => {
        const t = mitKennel(besitzerFund, { eigenSicher: f.eigenSicher });
        const a = await t.route.behandle(anfrage('alice', { kennel: 'fremd' }));
        assert.equal(a.status, 200);
        assert.deepEqual(laufzeiten(t.h, a), { google: KURZ, sitzung: 60_000, ablauf: KURZ });
        assert.ok(gesendeterKey(t.h) === t.h.key, 'es ging nicht der eigene Key an Google');
        assert.deepEqual(
            t.h.logs.map((l) => l.text),
            f.log ? [f.log] : [],
        );
        ohneGeheimnis(t.h, a, true);
    });
}

test('Laufzeit: Besitzer-Key (angemeldet ohne eigenen Key) → 10 min, auch wenn der Host den Kennel sicher nennt', async () => {
    const t = mitKennel(besitzerFund, { eigeneKeys: false, eigenSicher: async () => true });
    const a = await t.route.behandle(anfrage('alice', { kennel: 'k' }));
    assert.equal(a.status, 200);
    assert.deepEqual(laufzeiten(t.h, a), { google: KURZ, sitzung: 60_000, ablauf: KURZ });
    assert.equal(t.sicherFragen.length, 0, 'auf dem Besitzer-Weg nie nach eigen und sicher gefragt');
});

test('Laufzeit: Besucher-Route (anonym, Besitzer-Key) → 10 min', async () => {
    const t = mitKennel(besitzerFund, { eigenSicher: async () => true });
    const a = await t.besucher.behandle({ ...anfrage(null, { kennel: 'k' }), quelle: 'adresse-1' });
    assert.equal(a.status, 200);
    assert.deepEqual(laufzeiten(t.h, a), { google: KURZ, sitzung: 60_000, ablauf: KURZ });
    assert.equal(t.sicherFragen.length, 0);
});

// --- B1: Tageslimits in Einheiten (Gewicht je Token nach Laufzeit), Minutenlimits in Anfragen ---

test('Gewichtung: 30 kurze Tokens (eigener Key, nicht sicherer Kennel) je Nutzer und Tag, das 31. → 429', async () => {
    const t = mitKennel(besitzerFund, { eigenSicher: async () => false });
    for (let i = 0; i < 30; i++) {
        assert.equal((await t.route.behandle(anfrage('alice', { kennel: 'k' }))).status, 200, `Token ${i + 1}`);
        t.h.uhr.jetzt += 11_000;
    }
    const zuViel = await t.route.behandle(anfrage('alice', { kennel: 'k' }));
    assert.equal(zuViel.status, 429);
    assert.deepEqual(zuViel.json, { fehler: 'ratenlimit' });
    assert.equal(t.h.aufrufe.length, 30);
});

test('Gewichtung: reicht der Tag nicht fuer das ganze Gewicht → 429 mit Wartezeit bis genug frei ist; der Versuch bleibt gebucht', async () => {
    let sicher = false;
    const t = mitKennel(besitzerFund, { eigenSicher: async () => sicher });
    for (let i = 0; i < 29; i++) {
        assert.equal((await t.route.behandle(anfrage('alice', { kennel: 'k' }))).status, 200, `Token ${i + 1}`);
        t.h.uhr.jetzt += 11_000;
    }
    // 58 Einheiten belegt; ein langes Token braucht 6 (Versuch 1 + 5 nachgebucht) → 64 > 60.
    sicher = true;
    const lang = await t.route.behandle(anfrage('alice', { kennel: 'k' }));
    assert.equal(lang.status, 429);
    assert.deepEqual(lang.json, { fehler: 'ratenlimit' });
    assert.equal(t.h.aufrufe.length, 29, 'trotz Ablehnung an Google gesendet');
    // Der abgelehnte Versuch bleibt gebucht (59). Ein neuer Anlauf braucht 6 Einheiten: frei erst, wenn die drei aeltesten kurzen
    // Tokens (je 2) aus dem Fenster fallen — das drittaelteste zaehlt.
    assert.equal(lang.kopf?.['retry-after'], String(24 * 3600 - 27 * 11));
    t.h.uhr.jetzt += Number(lang.kopf?.['retry-after']) * 1000;
    const danach = await t.route.behandle(anfrage('alice', { kennel: 'k' }));
    assert.equal(danach.status, 200, 'nach retry-after ist Platz');
    assert.equal(laufzeiten(t.h, danach).ablauf, LANG);
});

test('Gewichtung: lehnt das Nachbuchen auf dem Besitzer-Weg ab, werden die Besitzer-Eimer frei', async () => {
    let fund: Fund = null;
    const t = mitKennel(() => fund);
    const host = t.h.host;
    const jetzt = (): number => t.h.uhr.jetzt;
    // Klein: je Quelle 2 Einheiten (Versuch + ein kurzes Token), je Kennel 2 Einheiten (ein kurzes Token).
    const dienst = new GeminiTokenDienst(
        host,
        new GeminiRatenlimit(jetzt, { proMinute: 100, proTag: 2 }),
        new GeminiTokenPraeger((url, init) => host.fetch(url, init), jetzt),
        {
            besucher: new GeminiRatenlimit(jetzt, { proMinute: 100, proTag: 10 }),
            kennel: new GeminiRatenlimit(jetzt, { proMinute: 100, proTag: 2 }),
        },
    );
    const von = (quelle: string) => dienst.behandle({ ...anfrage(null, { kennel: 'k' }), quelle }, true);
    assert.equal((await von('adresse-a')).status, 409, 'Fehlversuch kostet 1 Einheit');
    fund = besitzerFund();
    const abgelehnt = await von('adresse-a');
    assert.equal(abgelehnt.status, 429);
    assert.deepEqual(abgelehnt.json, { fehler: 'ratenlimit' });
    assert.equal(t.h.aufrufe.length, 0);
    // Ohne Freigabe waere der Kennel-Eimer (2) voll; so bekommt eine andere Quelle im selben Kennel ihr Token.
    assert.equal((await von('adresse-b')).status, 200);
});

test('Gewichtung: Besitzer-Eimer je Besucher und Kennel fasst 5 Tokens am Tag (10 Einheiten), das 6. → 429; andere Quelle frei', async () => {
    const t = mitKennel(besitzerFund);
    const q = { quelle: 'adresse-tag' };
    for (let i = 0; i < 5; i++) {
        assert.equal((await t.besucher.behandle({ ...anfrage(null, { kennel: 'k' }), ...q })).status, 200, `Token ${i + 1}`);
        t.h.uhr.jetzt += 21_000; // hoechstens 3 je Minute
    }
    const zuViel = await t.besucher.behandle({ ...anfrage(null, { kennel: 'k' }), ...q });
    assert.equal(zuViel.status, 429);
    assert.deepEqual(zuViel.json, { fehler: 'ratenlimit' });
    assert.ok(Number(zuViel.kopf?.['retry-after']) > 3600, 'das Tagesfenster sperrt, nicht die Minute');
    assert.equal(t.h.aufrufe.length, 5);
    assert.equal((await t.besucher.behandle({ ...anfrage(null, { kennel: 'k' }), quelle: 'adresse-andere' })).status, 200);
});

test('Gewichtung: kein Token von Google → das Gewicht faellt auf den Versuch (1 Einheit) zurueck', async () => {
    const h = aufbau();
    h.google.antwort = async () => json(500, {});
    for (let i = 0; i < 12; i++) {
        assert.equal((await h.route.behandle(anfrage())).status, 502, `Versuch ${i + 1}`);
        h.uhr.jetzt += 11_000;
    }
    h.google.antwort = async () => json(200, { name: h.token });
    // 12 Einheiten belegt: noch 8 lange Tokens (48) passen, das 9. nicht.
    for (let i = 0; i < 8; i++) {
        assert.equal((await h.route.behandle(anfrage())).status, 200, `Token ${i + 1}`);
        h.uhr.jetzt += 11_000;
    }
    assert.equal((await h.route.behandle(anfrage())).status, 429);
});

test('GeminiRatenlimit: Minutenfenster zaehlt Anfragen, nicht Einheiten (ein langes Token sperrt die Minute nicht)', () => {
    const uhr = { jetzt: START };
    const limit = new GeminiRatenlimit(() => uhr.jetzt);
    assert.equal(limit.zaehle('x', 6).erlaubt, true);
    for (let i = 0; i < 5; i++) assert.equal(limit.zaehle('x').erlaubt, true, `Anfrage ${i + 2}`);
    const siebte = limit.zaehle('x');
    assert.equal(siebte.erlaubt, false);
    assert.equal(siebte.erlaubt ? 0 : siebte.wartenSekunden, 60);
});

test('GeminiRatenlimit: nachbuchen prueft nur den Tag; gibZurueck nimmt das ganze Gewicht zurueck', () => {
    const uhr = { jetzt: START };
    const limit = new GeminiRatenlimit(() => uhr.jetzt, { proMinute: 100, proTag: 10 });
    const b = limit.zaehle('x');
    assert.ok(b.erlaubt);
    assert.equal(limit.nachbuchen('x', b.beleg, 5).erlaubt, true);
    assert.equal(b.beleg.gewicht, 6);
    // 6 + 5 > 10: abgelehnt, das Gewicht bleibt
    assert.equal(limit.nachbuchen('x', b.beleg, 5).erlaubt, false);
    assert.equal(b.beleg.gewicht, 6);
    assert.equal(limit.pruefe('x', 5).erlaubt, false);
    limit.gibZurueck('x', b.beleg);
    assert.equal(limit.pruefe('x', 10).erlaubt, true);
    assert.equal(limit.groesse, 0);
    // Rueckbuchung (plus <= 0) ist immer erlaubt und faellt nie unter 1.
    const c = limit.buche('y', 6);
    assert.equal(limit.nachbuchen('y', c, -9).erlaubt, true);
    assert.equal(c.gewicht, 1);
    // Belege mit gleichem Zeitpunkt bleiben getrennt.
    const d = limit.buche('z', 2);
    const e = limit.buche('z', 6);
    limit.gibZurueck('z', e);
    assert.equal(limit.pruefe('z', 8).erlaubt, true);
    assert.equal(limit.pruefe('z', 9).erlaubt, false);
    assert.equal(d.gewicht, 2);
    // Vergessener Schluessel: nachbuchen bucht nichts.
    limit.vergiss('z');
    assert.equal(limit.nachbuchen('z', d, 1).erlaubt, false);
    assert.equal(limit.groesse, 1);
});

test('vergissNutzer leert auch den Besitzer-Eimer je Besucher und Kennel (Schluessel <nutzer>|<kennel>)', async () => {
    const t = mitKennel(besitzerFund, { eigeneKeys: false });
    for (let i = 0; i < 5; i++) {
        assert.equal((await t.route.behandle(anfrage('alice', { kennel: 'k' }))).status, 200, `Token ${i + 1}`);
        t.h.uhr.jetzt += 21_000;
    }
    assert.equal((await t.route.behandle(anfrage('alice', { kennel: 'k' }))).status, 429, 'Besitzer-Eimer alice|k voll');
    await t.p.vergissNutzer!('alice');
    assert.equal((await t.route.behandle(anfrage('alice', { kennel: 'k' }))).status, 200, 'nach dem Vergessen wieder frei');
});

test('GeminiRatenlimit: vergissPraefix vergisst alle zusammengesetzten Schluessel eines Nutzers (Besitzer-Eimer <nutzer>|<kennel>)', () => {
    const limit = new GeminiRatenlimit(() => START, { proMinute: 100, proTag: 2 });
    limit.buche('anna|k1', 2);
    limit.buche('anna|k2', 2);
    limit.buche('annabell|k1', 2);
    assert.equal(limit.pruefe('anna|k1').erlaubt, false);
    limit.vergissPraefix('anna|');
    assert.equal(limit.pruefe('anna|k1').erlaubt, true);
    assert.equal(limit.pruefe('anna|k2').erlaubt, true);
    assert.equal(limit.pruefe('annabell|k1').erlaubt, false, 'ein anderer Nutzer mit gleichem Anfang bleibt');
    assert.equal(limit.groesse, 1);
});

test('GeminiRatenlimit: Wartezeit im Tagesfenster — aelteste Buchungen abziehen, bis Platz ist; nie passend → ein Tag', () => {
    const uhr = { jetzt: START };
    const limit = new GeminiRatenlimit(() => uhr.jetzt, { proMinute: 100, proTag: 10 });
    limit.buche('x', 4);
    uhr.jetzt = START + 3600_000;
    limit.buche('x', 4);
    uhr.jetzt = START + 2 * 3600_000;
    limit.buche('x', 2);
    uhr.jetzt = START + 3 * 3600_000;
    const warte = (gewicht: number): number => {
        const e = limit.pruefe('x', gewicht);
        return e.erlaubt ? 0 : e.wartenSekunden;
    };
    assert.equal(warte(3), 21 * 3600, 'die aelteste Buchung (4) reicht');
    assert.equal(warte(5), 22 * 3600, 'erst die zweitaelteste macht Platz');
    assert.equal(warte(11), 24 * 3600, 'groesser als das Fenster');
    // Ein Tag nach der ersten Buchung ist sie heraus: 6 belegt, 4 passen.
    uhr.jetzt = START + 24 * 3600_000 + 1;
    assert.equal(warte(4), 0);
    assert.ok(warte(5) > 0);
});

// --- Kennel-Shell, Nira 6: Konto-Marke (B-neu-2) und Start ohne Karte (C-neu-1) ---

const MARKE_A = 'KontoAAAAAAAAAAAAAAA1';
const SCHLUESSEL = 'SchluesselSchluessel1';

/** Ein Host mit `shellStartPruefen` (Attrappe), der jede Frage festhaelt. */
function mitPruefung(urteil: (p: { konto?: string; ohneKarte: boolean }) => Promise<string>, opts: { eigeneKeys?: boolean } = {}) {
    const t = mitKennel(besitzerFund, { ...opts, eigenSicher: async () => true });
    const gefragt: Array<{ kennel: string; nutzerId: string | null; pruefung: unknown }> = [];
    t.h.host.shellStartPruefen = async (kennel, nutzerId, pruefung) => {
        gefragt.push({ kennel, nutzerId, pruefung });
        return urteil(pruefung) as never;
    };
    const p = erzeugeGeminiPlugin(t.h.host);
    return {
        ...t,
        gefragt,
        route: p.routen!.find((r) => r.pfad === '/token')!,
        besucher: p.routen!.find((r) => r.pfad === '/token/besucher')!,
    };
}

test('Nira 6: Konto-Marke passt nicht zur Sitzung → 409 konto_gewechselt vor dem Ratenlimit (der alte Tab zahlt nie), nichts an Google', async () => {
    const t = mitPruefung(async (p) => (p.konto === MARKE_A ? 'konto_gewechselt' : 'ok'));
    for (let i = 0; i < 8; i++) {
        const a = await t.route.behandle(anfrage('alice', { kennel: 'mein-kennel', konto: MARKE_A }));
        assert.equal(a.status, 409);
        assert.equal(feld(a).fehler, 'konto_gewechselt');
    }
    assert.equal(t.h.aufrufe.length, 0, 'nichts an Google');
    assert.deepEqual(t.gefragt[0], {
        kennel: 'mein-kennel',
        nutzerId: 'alice',
        pruefung: { konto: MARKE_A, ohneKarte: false, faehigkeit: 'token:gemini' },
    });
    // Das Minutenlimit (6) ist unberuehrt: die abgewiesenen Versuche haben nichts gebucht.
    for (let i = 0; i < 6; i++) {
        const ok = await t.route.behandle(anfrage('alice', { kennel: 'mein-kennel', konto: 'KontoBBBBBBBBBBBBBBB2' }));
        assert.equal(ok.status, 200, 'Versuch ' + i);
    }
});

test('Nira 6: Besucher-Route — ein anonymer Tab, dessen Geraet inzwischen angemeldet ist, bekommt konto_gewechselt (gegen den echten Nutzer)', async () => {
    const t = mitPruefung(async () => 'konto_gewechselt');
    const a = await t.besucher.behandle(anfrage('bob', { kennel: 'mein-kennel', konto: MARKE_A }));
    assert.equal(a.status, 409);
    assert.equal(feld(a).fehler, 'konto_gewechselt');
    assert.equal(t.gefragt[0].nutzerId, 'bob', 'gefragt mit dem Nutzer der Sitzung, nicht mit dem genullten');
});

test('Nira 6: ohneKarte — der Server deckt es nicht mehr → 409 karte_noetig nach dem Ratenlimit; deckt er es → Token', async () => {
    let urteil = 'karte_noetig';
    const t = mitPruefung(async (p) => (p.ohneKarte ? urteil : 'ok'));
    const body = { kennel: 'mein-kennel', konto: MARKE_A, erlaubnis: SCHLUESSEL, ohneKarte: true };
    const nein = await t.route.behandle(anfrage('alice', body));
    assert.equal(nein.status, 409);
    assert.equal(feld(nein).fehler, 'karte_noetig');
    assert.equal(t.h.aufrufe.length, 0);
    assert.deepEqual(t.gefragt[1].pruefung, { konto: MARKE_A, erlaubnis: SCHLUESSEL, ohneKarte: true, faehigkeit: 'token:gemini' });
    urteil = 'ok';
    const ja = await t.route.behandle(anfrage('alice', body));
    assert.equal(ja.status, 200);
    // Mit Karte (ohne ohneKarte) nur die Marke, kein zweites Urteil.
    const vorher = t.gefragt.length;
    urteil = 'karte_noetig';
    const mitKarte = await t.route.behandle(anfrage('alice', { kennel: 'mein-kennel', konto: MARKE_A, erlaubnis: SCHLUESSEL }));
    assert.equal(mitKarte.status, 200);
    assert.equal(t.gefragt.length, vorher + 1);
});

test('Nira 6: fail-safe — ohne Host-Methode oder wenn sie wirft: ohneKarte → karte_noetig, eine reine Marke wird nicht geprueft', async () => {
    const ohne = mitKennel(besitzerFund, { eigenSicher: async () => true });
    const a = await ohne.route.behandle(anfrage('alice', { kennel: 'k', konto: MARKE_A, ohneKarte: true }));
    assert.equal(a.status, 409);
    assert.equal(feld(a).fehler, 'karte_noetig');
    assert.equal((await ohne.route.behandle(anfrage('alice', { kennel: 'k', konto: MARKE_A }))).status, 200);
    const wirft = mitPruefung(async () => {
        throw new Error('DB weg');
    });
    const b = await wirft.route.behandle(anfrage('alice', { kennel: 'k', konto: MARKE_A, ohneKarte: true }));
    assert.equal(feld(b).fehler, 'karte_noetig');
    assert.ok(wirft.h.logs.some((l) => l.text === '[gemini] token: shell_pruefung_unlesbar'));
    assert.equal((await wirft.route.behandle(anfrage('alice', { kennel: 'k', konto: MARKE_A }))).status, 200);
    const fremd = mitPruefung(async () => 'vielleicht');
    assert.equal(feld(await fremd.route.behandle(anfrage('alice', { kennel: 'k', ohneKarte: true }))).fehler, 'karte_noetig');
});

test('Nira 6: Felder nur in fester Form — falsche Marke, ohneKarte als Text oder ohne Kennel fragen den Server nicht', async () => {
    const t = mitPruefung(async () => 'konto_gewechselt');
    for (const body of [
        { kennel: 'k', konto: 'kurz' },
        { kennel: 'k', konto: '"><x>1234567890123456' },
        { kennel: 'k', ohneKarte: 'true' },
        { konto: MARKE_A, ohneKarte: true },
    ]) {
        const a = await t.route.behandle(anfrage('alice', body));
        assert.equal(a.status, 200, JSON.stringify(body));
    }
    assert.equal(t.gefragt.length, 0);
});
