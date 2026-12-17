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
    GEMINI_EIGEN_SICHER_LIMIT,
    GEMINI_MODELL,
    GEMINI_NOTBREMSE,
    GEMINI_NOTBREMSE_STANDARD,
    GEMINI_MODELL_PFAD,
    GEMINI_PLUGIN,
    GEMINI_PLUGIN_NAME,
    GEMINI_RATENLIMIT_PRO_TAG,
    GEMINI_SITZUNGSSTART_MS,
    GEMINI_TOKEN_EINHEIT_MS,
    GEMINI_TOKEN_FELDMASKE,
    GEMINI_TOKEN_LEBENSDAUER_KURZ_MS,
    GEMINI_TOKEN_LEBENSDAUER_MS,
    GEMINI_TOKEN_PFAD,
    GEMINI_TOKEN_URL,
    GeminiNotbremse,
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
    assert.equal(instanz.routen?.length, 5);
    const [r, besucher, ...notbremse] = instanz.routen!;
    assert.deepEqual(
        notbremse.map((x) => ({ methode: x.methode, pfad: x.pfad, anmeldung: x.anmeldung, nurSitzung: x.nurSitzung === true })),
        [
            { methode: 'GET', pfad: '/notbremse', anmeldung: 'pflicht', nurSitzung: false },
            { methode: 'PUT', pfad: '/notbremse', anmeldung: 'pflicht', nurSitzung: true },
            { methode: 'POST', pfad: '/notbremse/entriegeln', anmeldung: 'pflicht', nurSitzung: true },
        ],
    );
    assert.deepEqual(
        (instanz as { werkzeuge?: { name: string }[] }).werkzeuge?.map((w) => w.name),
        ['gemini_notbremse'],
    );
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
        json: { fehler: 'gemini_kontingent', bremse: 'google' },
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
    assert.deepEqual(zuViel.json, { fehler: 'ratenlimit', bremse: 'slopdogs_minute', wartenSekunden: 60 });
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
    // Wartezeit im Tagesfenster: bis das erste Token (6 Einheiten) aus dem Fenster faellt.
    assert.deepEqual(zuViel.json, { fehler: 'ratenlimit', bremse: 'slopdogs_tag', wartenSekunden: 24 * 3600 - 10 * 11 });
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
    assert.deepEqual(zuViel.json, { fehler: 'ratenlimit', bremse: 'slopdogs_tag', wartenSekunden: 24 * 3600 - 30 * 11 });
    assert.equal(t.h.aufrufe.length, 30);
});

test('Gewichtung: reicht der Tag nicht fuer das ganze Gewicht → 429 mit Wartezeit bis genug frei ist; der Versuch bleibt gebucht', async () => {
    const t = mitKennel(besitzerFund, { eigenSicher: async () => false });
    for (let i = 0; i < 29; i++) {
        assert.equal((await t.route.behandle(anfrage('alice', { kennel: 'k' }))).status, 200, `Token ${i + 1}`);
        t.h.uhr.jetzt += 11_000;
    }
    // 58 Einheiten belegt; ein langes Token (eigener Key ohne kennel) braucht 6 (Versuch 1 + 5 nachgebucht) → 64 > 60.
    const lang = await t.route.behandle(anfrage('alice'));
    assert.equal(lang.status, 429);
    assert.deepEqual(lang.json, { fehler: 'ratenlimit', bremse: 'slopdogs_tag', wartenSekunden: 24 * 3600 - 27 * 11 });
    assert.equal(t.h.aufrufe.length, 29, 'trotz Ablehnung an Google gesendet');
    // Der abgelehnte Versuch bleibt gebucht (59). Ein neuer Anlauf braucht 6 Einheiten: frei erst, wenn die drei aeltesten kurzen
    // Tokens (je 2) aus dem Fenster fallen — das drittaelteste zaehlt.
    assert.equal(lang.kopf?.['retry-after'], String(24 * 3600 - 27 * 11));
    t.h.uhr.jetzt += Number(lang.kopf?.['retry-after']) * 1000;
    const danach = await t.route.behandle(anfrage('alice'));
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
    assert.deepEqual(abgelehnt.json, { fehler: 'ratenlimit', bremse: 'slopdogs_tag', wartenSekunden: 24 * 3600 });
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
    assert.deepEqual(zuViel.json, { fehler: 'ratenlimit', bremse: 'besitzer_limit', wartenSekunden: Number(zuViel.kopf?.['retry-after']) });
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

// --- Besitzer im eigenen, sicheren Kennel: kein Tageslimit, 12 je Minute; 429 sagt in `bremse`, wer gebremst hat ---

/** Besitzer alice mit eigenem Key; `sicher` entscheidet, ob der Host ihren Kennel eigen und sicher nennt. */
function besitzerHeim(sicher: () => Promise<boolean> = async () => true) {
    return mitKennel(besitzerFund, { eigenSicher: sicher });
}
const heim = (nutzer = 'alice', extra: Record<string, unknown> = {}) => anfrage(nutzer, { kennel: 'mein-kennel', ...extra });

test('Eigen und sicher: Konstanten — 12 je Minute ohne Tag; Notbremse Standard 500 Einheiten, 60 min, Grenzen 30–5000 und 0–1440', () => {
    assert.deepEqual(GEMINI_EIGEN_SICHER_LIMIT, { proMinute: 12, proTag: Number.POSITIVE_INFINITY });
    assert.deepEqual(GEMINI_NOTBREMSE, {
        grenzeStandard: 500,
        grenzeMin: 30,
        grenzeMax: 5000,
        entriegelnStandardMinuten: 60,
        entriegelnMaxMinuten: 1440,
    });
    assert.deepEqual(GEMINI_NOTBREMSE_STANDARD, { grenze: 500, entriegelnNachMinuten: 60 });
});

test('Eigen und sicher: nicht das Nutzer-Limit — 40 lange Tokens am Tag (sonst 10), jedes 30 min, alle aus dem eigenen Key', async () => {
    const t = besitzerHeim();
    for (let i = 0; i < 40; i++) {
        const a = await t.route.behandle(heim());
        assert.equal(a.status, 200, `Token ${i + 1}`);
        assert.equal(laufzeiten(t.h, a).ablauf, LANG);
        assert.ok(gesendeterKey(t.h) === t.h.key, 'es ging nicht der eigene Key an Google');
        t.h.uhr.jetzt += 5_001; // knapp unter 12 je Minute
    }
    assert.equal(t.h.aufrufe.length, 40);
    assert.equal(t.fragen.length, 0, 'der Server wurde nach einem Besitzer-Key gefragt');
});

test('Eigen und sicher: zuhause leert das Nutzer-Limit nicht — danach ohne Kennel noch 10 lange Tokens wie immer', async () => {
    const t = besitzerHeim();
    for (let i = 0; i < 20; i++) {
        assert.equal((await t.route.behandle(heim())).status, 200, `zuhause ${i + 1}`);
        t.h.uhr.jetzt += 5_001;
    }
    for (let i = 0; i < 10; i++) {
        assert.equal((await t.route.behandle(anfrage('alice'))).status, 200, `ohne Kennel ${i + 1}`);
        t.h.uhr.jetzt += 11_000;
    }
    const zuViel = await t.route.behandle(anfrage('alice'));
    assert.equal(zuViel.status, 429);
    assert.equal(feld(zuViel).bremse, 'slopdogs_tag');
});

test('Eigen und sicher: ein volles Nutzer-Limit (Tag) sperrt den Besitzer zuhause nicht', async () => {
    const t = besitzerHeim();
    for (let i = 0; i < 10; i++) {
        assert.equal((await t.route.behandle(anfrage('alice'))).status, 200, `ohne Kennel ${i + 1}`);
        t.h.uhr.jetzt += 11_000;
    }
    assert.equal(feld(await t.route.behandle(anfrage('alice'))).bremse, 'slopdogs_tag');
    const zuhause = await t.route.behandle(heim());
    assert.equal(zuhause.status, 200);
    assert.equal(laufzeiten(t.h, zuhause).ablauf, LANG);
});

test('Eigen und sicher: Minutenfenster 12 — das 13. → 429 slopdogs_minute mit 60 s; der Server wird dann nicht mehr gefragt', async () => {
    const t = besitzerHeim();
    for (let i = 0; i < 12; i++) assert.equal((await t.route.behandle(heim())).status, 200, `Anfrage ${i + 1}`);
    const fragenVorher = { sicher: t.sicherFragen.length, schluessel: t.h.schluesselFragen.length };
    const zuViel = await t.route.behandle(heim());
    assert.equal(zuViel.status, 429);
    assert.deepEqual(zuViel.json, { fehler: 'ratenlimit', bremse: 'slopdogs_minute', wartenSekunden: 60 });
    assert.equal(zuViel.kopf?.['retry-after'], '60');
    assert.equal(t.h.aufrufe.length, 12);
    assert.deepEqual({ sicher: t.sicherFragen.length, schluessel: t.h.schluesselFragen.length }, fragenVorher);
    t.h.uhr.jetzt += 60_001;
    assert.equal((await t.route.behandle(heim())).status, 200);
});

test('Eigen und sicher: der Host wird je Anfrage genau einmal gefragt (Key und Kennel)', async () => {
    const t = besitzerHeim();
    assert.equal((await t.route.behandle(heim())).status, 200);
    assert.deepEqual(t.sicherFragen, [{ kennel: 'mein-kennel', nutzerId: 'alice' }]);
    assert.deepEqual(t.h.schluesselFragen, [{ nutzerId: 'alice', alias: GEMINI_ALIAS }]);
});

const UNVERAENDERT: { name: string; sicher?: () => Promise<boolean> }[] = [
    { name: 'fremder oder nicht sicherer Kennel (false)', sicher: async () => false },
    { name: 'Methode fehlt (aelterer Server)' },
    {
        name: 'Methode wirft',
        sicher: async () => {
            throw new Error('kaputt');
        },
    },
];

for (const f of UNVERAENDERT) {
    test(`Eigener Key, ${f.name}: Nutzer-Limit unveraendert — 6 je Minute, das 7. und das 13. → 429 wie bisher`, async () => {
        const t = mitKennel(besitzerFund, { eigenSicher: f.sicher });
        for (let i = 0; i < 6; i++)
            assert.equal((await t.route.behandle(anfrage('alice', { kennel: 'fremd' }))).status, 200, `Anfrage ${i + 1}`);
        for (let i = 7; i <= 14; i++) {
            const zuViel = await t.route.behandle(anfrage('alice', { kennel: 'fremd' }));
            assert.equal(zuViel.status, 429, `Anfrage ${i}`);
            assert.deepEqual(zuViel.json, { fehler: 'ratenlimit', bremse: 'slopdogs_minute', wartenSekunden: 60 }, `Anfrage ${i}`);
            assert.equal(zuViel.kopf?.['retry-after'], '60');
        }
        assert.equal(t.h.aufrufe.length, 6);
        // Hoechstens 12 Fragen an den Server je Minute, auch wenn jemand haemmert.
        assert.ok(t.h.schluesselFragen.length <= 12, String(t.h.schluesselFragen.length));
        t.h.uhr.jetzt += 60_001;
        const danach = await t.route.behandle(anfrage('alice', { kennel: 'fremd' }));
        assert.equal(danach.status, 200);
        assert.equal(laufzeiten(t.h, danach).ablauf, KURZ);
    });
}

test('Fremder Kennel: Tag unveraendert slopdogs_tag; ist zusaetzlich das Minutenfenster (12) voll, meldet es slopdogs_minute', async () => {
    const t = mitKennel(besitzerFund, { eigenSicher: async () => false });
    for (let i = 0; i < 30; i++) {
        assert.equal((await t.route.behandle(anfrage('alice', { kennel: 'k' }))).status, 200, `Token ${i + 1}`);
        t.h.uhr.jetzt += 11_000;
    }
    const bremsen: unknown[] = [];
    for (let i = 0; i < 14; i++) {
        const a = await t.route.behandle(anfrage('alice', { kennel: 'k' }));
        assert.equal(a.status, 429);
        bremsen.push(feld(a).bremse);
    }
    // Die Tokens liegen 11 s auseinander: 5 davon in der letzten Minute, Platz im Minutenfenster fuer 7 weitere, die am Tag scheitern
    assert.deepEqual(bremsen, [...Array(7).fill('slopdogs_tag'), ...Array(7).fill('slopdogs_minute')]);
});

test('Eigen und sicher, Grenzfall: Nutzer-Limit (Tag) voll und zuhause mehr als 12 je Minute → slopdogs_minute mit der Wartezeit des Fensters', async () => {
    const t = besitzerHeim();
    for (let i = 0; i < 10; i++) {
        assert.equal((await t.route.behandle(anfrage('alice'))).status, 200, `ohne Kennel ${i + 1}`);
        t.h.uhr.jetzt += 11_000;
    }
    for (let i = 0; i < 12; i++) assert.equal((await t.route.behandle(heim())).status, 200, `zuhause ${i + 1}`);
    const zuViel = await t.route.behandle(heim());
    assert.deepEqual(zuViel.json, { fehler: 'ratenlimit', bremse: 'slopdogs_minute', wartenSekunden: 60 });
    t.h.uhr.jetzt += 60_001;
    assert.equal((await t.route.behandle(heim())).status, 200);
});

test('Besitzer ohne eigenen Key im eigenen Kennel: Besitzer-Weg wie bisher (kurz, Besitzer-Eimer, Nutzer-Limit)', async () => {
    const t = mitKennel(besitzerFund, { eigeneKeys: false, eigenSicher: async () => true });
    for (let i = 0; i < 3; i++) assert.equal((await t.route.behandle(heim())).status, 200, `Anfrage ${i + 1}`);
    const zuViel = await t.route.behandle(heim());
    assert.equal(zuViel.status, 429);
    assert.deepEqual(zuViel.json, { fehler: 'ratenlimit', bremse: 'besitzer_limit', wartenSekunden: 60 });
    assert.equal(t.sicherFragen.length, 0);
});

test('Besucher (anonym, Besitzer-Key): unveraendert 3 je Minute je Quelle → 429 besitzer_limit; Tageslimit des Keys → besitzer_limit ohne Wartezeit', async () => {
    const t = mitKennel(besitzerFund, { eigenSicher: async () => true });
    const von = () => t.besucher.behandle({ ...anfrage(null, { kennel: 'mein-kennel' }), quelle: 'adresse-1' });
    for (let i = 0; i < 3; i++) assert.equal((await von()).status, 200);
    const zuViel = await von();
    assert.deepEqual(zuViel.json, { fehler: 'ratenlimit', bremse: 'besitzer_limit', wartenSekunden: 60 });
    assert.equal(zuViel.kopf?.['retry-after'], '60');
    assert.equal(t.sicherFragen.length, 0);

    const voll = mitKennel(() => ({ grund: 'besucher_limit_erreicht' }));
    const a = await voll.besucher.behandle({ ...anfrage(null, { kennel: 'k' }), quelle: 'adresse-1' });
    assert.equal(a.status, 429);
    assert.deepEqual(a.json, { fehler: 'besucher_limit_erreicht', bremse: 'besitzer_limit' });
    assert.equal(a.kopf?.['retry-after'], undefined);
});

test('Besucher (anonym): Nutzer-Limit je Quelle unveraendert 6 je Minute → 429 slopdogs_minute', async () => {
    const t = mitKennel(besitzerFund);
    const stati: unknown[] = [];
    for (let i = 0; i < 7; i++) {
        const a = await t.besucher.behandle({ ...anfrage(null, { kennel: `k${i}` }), quelle: 'adresse-1' });
        stati.push(a.status === 429 ? feld(a).bremse : a.status);
    }
    assert.deepEqual(stati, [200, 200, 200, 200, 200, 200, 'slopdogs_minute']);
});

test('Eigen und sicher: Google 429 → 429 gemini_kontingent mit bremse google, ohne Wartezeit', async () => {
    const t = besitzerHeim();
    t.h.google.antwort = async () => json(429, { error: { message: 'Quota exceeded' } }, { 'retry-after': '17' });
    const a = await t.route.behandle(heim());
    assert.equal(a.status, 429);
    assert.deepEqual(a.json, { fehler: 'gemini_kontingent', bremse: 'google' });
    assert.equal(a.kopf?.['retry-after'], undefined, 'nichts aus Googles Antwort wird weitergegeben');
    ohneGeheimnis(t.h, a);
});

test('Eigen und sicher: ohneKarte prueft der Server weiter (nach dem Minutenfenster) — nicht gedeckt → 409 karte_noetig', async () => {
    const t = besitzerHeim();
    const gefragt: boolean[] = [];
    t.h.host.shellStartPruefen = async (_k, _n, p) => {
        gefragt.push(p.ohneKarte);
        return p.ohneKarte ? 'karte_noetig' : 'ok';
    };
    const p = erzeugeGeminiPlugin(t.h.host);
    const route = p.routen!.find((r) => r.pfad === '/token')!;
    const a = await route.behandle(heim('alice', { ohneKarte: true }));
    assert.equal(a.status, 409);
    assert.equal(feld(a).fehler, 'karte_noetig');
    assert.deepEqual(gefragt, [true]);
    assert.equal(t.h.aufrufe.length, 0);
});

test('Eigen und sicher: vergissNutzer leert auch das Minutenfenster', async () => {
    const t = besitzerHeim();
    for (let i = 0; i < 12; i++) await t.route.behandle(heim());
    assert.equal((await t.route.behandle(heim())).status, 429);
    await t.p.vergissNutzer!('alice');
    assert.equal((await t.route.behandle(heim())).status, 200);
});

test('GeminiRatenlimit: die Ablehnung nennt ihr Fenster; proTag Infinity hat kein Tagesfenster', () => {
    const uhr = { jetzt: START };
    const limit = new GeminiRatenlimit(() => uhr.jetzt, { proMinute: 2, proTag: 3 });
    limit.zaehle('a', 3);
    assert.deepEqual(limit.pruefe('a'), { erlaubt: false, wartenSekunden: 24 * 3600, fenster: 'tag' });
    const minute = new GeminiRatenlimit(() => uhr.jetzt, { proMinute: 1, proTag: 100 });
    minute.zaehle('a');
    assert.deepEqual(minute.pruefe('a'), { erlaubt: false, wartenSekunden: 60, fenster: 'minute' });
    const offen = new GeminiRatenlimit(() => uhr.jetzt, { proMinute: 12, proTag: Number.POSITIVE_INFINITY });
    for (let i = 0; i < 12; i++) assert.equal(offen.zaehle('a', 1_000_000).erlaubt, true);
    assert.deepEqual(offen.pruefe('a'), { erlaubt: false, wartenSekunden: 60, fenster: 'minute' });
    // ohne Tagesfenster behaelt der Eimer nur die letzte Minute (C2): nach einer Minute ist er leer
    uhr.jetzt += 60_001;
    assert.equal(offen.zaehle('a').erlaubt, true);
    offen.vergiss('b');
    assert.equal(offen.groesse, 1);
});

// --- Nira 17.12.: Tages-Notbremse des Besitzer-Wegs, leerer Key, Kippen von eigen und sicher ---

// Diese Tests rechnen aus dem Standard: aendert er sich, aendert sich nur die Konstante (und ihr Pin-Test oben).
const NOTBREMSE = GEMINI_NOTBREMSE.grenzeStandard;
const ENTRIEGELN_S = GEMINI_NOTBREMSE.entriegelnStandardMinuten * 60;

test('Notbremse (Standard): floor(500 / 6) = 83 lange Tokens, das naechste → 429 notbremse mit Grenze und 60 min; danach entriegelt sie sich selbst', async () => {
    const t = besitzerHeim();
    const passen = Math.floor(NOTBREMSE / 6);
    for (let i = 0; i < passen; i++) {
        assert.equal((await t.route.behandle(heim())).status, 200, `Token ${i + 1}`);
        t.h.uhr.jetzt += 5_001;
    }
    const zuViel = await t.route.behandle(heim());
    assert.equal(zuViel.status, 429);
    assert.deepEqual(zuViel.json, {
        fehler: 'ratenlimit',
        bremse: 'notbremse',
        grenze: NOTBREMSE,
        wartenSekunden: ENTRIEGELN_S,
        entriegelnPfad: '/api/gemini/notbremse/entriegeln',
        einstellenPfad: '/account?tab=keys',
    });
    assert.equal(zuViel.kopf?.['retry-after'], String(ENTRIEGELN_S));
    assert.equal(t.h.aufrufe.length, passen);
    // Gezogen bleibt sie zu, auch wenn Platz waere: die Wartezeit laeuft herunter
    t.h.uhr.jetzt += 600_000;
    const spaeter = await t.route.behandle(heim());
    assert.deepEqual([feld(spaeter).bremse, feld(spaeter).wartenSekunden], ['notbremse', ENTRIEGELN_S - 600]);
    // Das Nutzer-Limit bleibt davon unberuehrt: ohne Kennel noch ein langes Token
    assert.equal((await t.route.behandle(anfrage('alice'))).status, 200);
    // Nach 60 min ist sie von selbst offen und leer: wieder lange Tokens
    t.h.uhr.jetzt += (ENTRIEGELN_S - 600) * 1000;
    const offen = await t.route.behandle(heim());
    assert.equal(offen.status, 200);
    assert.equal(laufzeiten(t.h, offen).ablauf, LANG);
    assert.ok(t.h.logs.some((l) => l.text === '[gemini] notbremse: selbst_entriegelt'));
});

test('Eigen und sicher: kein Token von Google → das Gewicht in der Notbremse faellt auf den Versuch (1 Einheit) zurueck', async () => {
    const t = besitzerHeim();
    t.h.google.antwort = async () => json(500, {});
    for (let i = 0; i < 100; i++) {
        assert.equal((await t.route.behandle(heim())).status, 502, `Versuch ${i + 1}`);
        t.h.uhr.jetzt += 5_001;
    }
    t.h.google.antwort = async () => json(200, { name: t.h.token });
    // 100 Einheiten belegt: noch floor((proTag - 100) / 6) lange Tokens passen (500: 66), das naechste nicht
    for (let i = 0; i < Math.floor((NOTBREMSE - 100) / 6); i++) {
        assert.equal((await t.route.behandle(heim())).status, 200, `Token ${i + 1}`);
        t.h.uhr.jetzt += 5_001;
    }
    assert.equal(feld(await t.route.behandle(heim())).bremse, 'notbremse');
});

test('Fremder Kennel mit "Immer" in der Schleife (C1): leert den alten Nutzer-Eimer, die Notbremse bleibt unberuehrt, zuhause geht es weiter', async () => {
    // Ein Nutzer, zwei Kennels: "fremd" (nicht eigen und sicher), "mein-kennel" (eigen und sicher)
    const t = mitKennel(besitzerFund, { eigenSicher: async (kennel) => kennel === 'mein-kennel' });
    mitSpeicher(t);
    // Strenge Notbremse, nur per Knopf: wuerde ein fremder Kennel zaehlen, stuende sie nach 30 Anfragen fuer immer
    assert.equal((await einstellen(t, { grenze: 30, entriegelnNachMinuten: 0 })).status, 200);
    const bremsen = new Set<unknown>();
    let ok = 0;
    for (let i = 0; i < 200; i++) {
        const a = await t.route.behandle(anfrage('alice', { kennel: 'fremd' }));
        if (a.status === 200) {
            ok++;
            assert.equal(laufzeiten(t.h, a).ablauf, KURZ, 'im fremden Kennel nur 10-min-Tokens');
        } else bremsen.add(feld(a).bremse);
        t.h.uhr.jetzt += 11_000; // 6 je Minute: das Minutenfenster des Nutzer-Limits greift nicht
    }
    // Der alte Eimer: 60 Einheiten je Tag, ein 10-min-Token kostet 2 → 30 Tokens, dann slopdogs_tag
    assert.equal(ok, GEMINI_RATENLIMIT_PRO_TAG / 2);
    assert.deepEqual([...bremsen], ['slopdogs_tag']);
    assert.equal(t.p.dienst.notbremse.groesse, 0, 'die Notbremse hat nichts gezaehlt');
    const stand = await notbremseRoute(t, 'GET', '/notbremse').behandle(mitKopf('alice', {}));
    assert.deepEqual([feld(stand).verbraucht, feld(stand).gesperrt], [0, false]);
    // Zuhause: lange Tokens, nur die Notbremse zaehlt (30 Einheiten = 5 lange Tokens)
    t.h.uhr.jetzt += 60_000;
    for (let i = 0; i < 5; i++) {
        const a = await t.route.behandle(heim());
        assert.equal(a.status, 200, `zuhause Token ${i + 1}`);
        assert.equal(laufzeiten(t.h, a).ablauf, LANG);
    }
    assert.deepEqual([feld(await t.route.behandle(heim())).bremse, feld(await t.route.behandle(heim())).grenze], ['notbremse', 30]);
});

test('Fremder Kennel: das Minutenfenster (12) bleibt vorn als Lastschutz fuer die Fragen an den Server', async () => {
    const t = mitKennel(besitzerFund, { eigenSicher: async () => false });
    t.h.keys.clear();
    for (let i = 0; i < 12; i++) await t.route.behandle(anfrage('alice', { kennel: 'fremd' }));
    const fragen = t.h.schluesselFragen.length;
    const zu = await t.route.behandle(anfrage('alice', { kennel: 'fremd' }));
    assert.equal(feld(zu).bremse, 'slopdogs_minute');
    assert.equal(t.h.schluesselFragen.length, fragen, 'trotz vollem Fenster nach dem Key gefragt');
    assert.equal(t.p.dienst.notbremse.groesse, 0);
});

test('Notbremse zieht im eigenen Kennel, Nutzer-Limit voll: im eigenen, sicheren Kennel bleibt es die Notbremse (das Nutzer-Limit gilt dort nicht)', async () => {
    const t = besitzerHeim();
    // Nutzer-Limit (ohne Kennel) voll machen
    for (let i = 0; i < 10; i++) {
        await t.route.behandle(anfrage('alice'));
        t.h.uhr.jetzt += 11_000;
    }
    assert.equal(feld(await t.route.behandle(anfrage('alice'))).bremse, 'slopdogs_tag');
    for (let i = 0; i < Math.floor(NOTBREMSE / 6); i++) {
        assert.equal((await t.route.behandle(heim())).status, 200, `Token ${i + 1}`);
        t.h.uhr.jetzt += 5_001;
    }
    const zu = await t.route.behandle(heim());
    assert.deepEqual([feld(zu).bremse, feld(zu).grenze, feld(zu).wartenSekunden], ['notbremse', NOTBREMSE, ENTRIEGELN_S]);
});

test('Notbremse (B1): von selbst hoechstens einmal je 24 h — zieht sie danach erneut, loest sie nur der Knopf; eine Schleife bekommt hoechstens zweimal die Grenze', async () => {
    const t = besitzerHeim();
    mitSpeicher(t);
    const lauf = async () => {
        let n = 0;
        for (;;) {
            const a = await t.route.behandle(heim());
            if (a.status !== 200) return { n, a };
            n++;
            t.h.uhr.jetzt += 5_001;
        }
    };
    const passen = Math.floor(NOTBREMSE / 6);
    const erst = await lauf();
    assert.deepEqual([erst.n, feld(erst.a).bremse, feld(erst.a).wartenSekunden], [passen, 'notbremse', ENTRIEGELN_S]);
    t.h.uhr.jetzt += ENTRIEGELN_S * 1000;
    const zweit = await lauf();
    assert.equal(zweit.n, passen, 'nach dem Selbst-Entriegeln noch einmal die Grenze');
    assert.equal(feld(zweit.a).bremse, 'notbremse');
    assert.equal('wartenSekunden' in feld(zweit.a), false, 'erneut gezogen: keine Wartezeit mehr');
    assert.equal(zweit.a.kopf?.['retry-after'], undefined);
    assert.ok(t.h.logs.some((l) => l.text === '[gemini] notbremse: erneut_gezogen'));
    // Eine Schleife steht jetzt: auch nach zwei Tagen kein Token mehr
    t.h.uhr.jetzt += 2 * 24 * 3600_000;
    const dritt = await lauf();
    assert.equal(dritt.n, 0);
    assert.equal(t.h.aufrufe.length, 2 * passen, 'hoechstens zweimal die Grenze');
    const stand = await notbremseRoute(t, 'GET', '/notbremse').behandle(mitKopf('alice', {}));
    assert.deepEqual([feld(stand).gesperrt, feld(stand).entriegeltUm, feld(stand).erneutGezogen], [true, null, true]);
    // Zwei Tage spaeter liegt das Selbst-Entriegeln ueber 24 h zurueck: nach dem Knopf entriegelt sie sich wieder einmal selbst
    assert.equal((await entriegeln(t)).status, 200);
    t.h.uhr.jetzt += 60_000; // das Minutenfenster der letzten Versuche ist leer
    const viert = await lauf();
    assert.deepEqual([viert.n, feld(viert.a).wartenSekunden], [passen, ENTRIEGELN_S]);
    const offen = await notbremseRoute(t, 'GET', '/notbremse').behandle(mitKopf('alice', {}));
    assert.equal(feld(offen).erneutGezogen, false);
});

test('Notbremse (B1): mehr als 24 h nach dem Selbst-Entriegeln zaehlt es wieder als erstes Mal; Knopf und Speichern vergessen es nicht', async () => {
    const t = besitzerHeim();
    mitSpeicher(t);
    await einstellen(t, { grenze: 30, entriegelnNachMinuten: 15 });
    const fuellen = async () => {
        for (let i = 0; i < 5; i++) assert.equal((await t.route.behandle(heim())).status, 200);
        return t.route.behandle(heim());
    };
    assert.equal(feld(await fuellen()).wartenSekunden, 900);
    t.h.uhr.jetzt += 900_000;
    // 24 h nach dem Selbst-Entriegeln (bei 15 min) ist die Frist um
    t.h.uhr.jetzt += 24 * 3600_000;
    assert.equal(feld(await fuellen()).wartenSekunden, 900, 'ueber 24 h her: wieder mit Wartezeit');
    t.h.uhr.jetzt += 900_000;
    assert.equal('wartenSekunden' in feld(await fuellen()), false, 'binnen 24 h erneut: nur Knopf');
    // Speichern loest sie, leert aber nicht: die naechste Anfrage zieht sie wieder, binnen 24 h nach dem Selbst-Entriegeln nur per Knopf
    assert.equal(feld(await einstellen(t, { grenze: 30, entriegelnNachMinuten: 15 })).gesperrt, false);
    const nachSpeichern = await t.route.behandle(heim());
    assert.equal(nachSpeichern.status, 429, 'der Eimer bleibt voll (Speichern leert nicht)');
    assert.equal('wartenSekunden' in feld(nachSpeichern), false, 'Speichern hat das Selbst-Entriegeln vergessen');
    // Der Knopf leert und loest, vergisst das Selbst-Entriegeln aber auch nicht: wieder voll → nur per Knopf
    t.h.uhr.jetzt += 60_000;
    assert.equal((await entriegeln(t)).status, 200);
    assert.equal('wartenSekunden' in feld(await fuellen()), false, 'der Knopf hat das Selbst-Entriegeln vergessen');
    // Erst wenn es ueber 24 h her ist, entriegelt sie sich wieder selbst
    t.h.uhr.jetzt += 24 * 3600_000;
    assert.equal((await entriegeln(t)).status, 200);
    assert.equal(feld(await fuellen()).wartenSekunden, 900);
});

test('Notbremse (C5): ein Lesen, das vor dem Speichern begann, ueberschreibt den gespeicherten Wert nicht; ein Lesefehler lockert nicht', async () => {
    const uhr = { jetzt: START };
    const ablage = new Map<string, unknown>();
    let halte: (() => void) | null = null;
    let kaputt = false;
    const nb = new GeminiNotbremse({
        now: () => uhr.jetzt,
        log: () => {},
        speicher: () => ({
            get: async (k: string) => {
                if (kaputt) throw new Error('db weg');
                const wert = ablage.get(k);
                if (halte === null) return wert;
                await new Promise<void>((los) => (halte = los));
                return wert;
            },
            set: async (k: string, w: unknown) => {
                ablage.set(k, w);
            },
        }),
    });
    ablage.set('notbremse', { grenze: 100, entriegelnNachMinuten: 0 });
    halte = () => {};
    const lesen = nb.einstellung('alice');
    await new Promise((r) => setTimeout(r, 5));
    await nb.speichere('alice', { grenze: 30, entriegelnNachMinuten: 0 });
    const weiter = halte as () => void;
    halte = null;
    weiter();
    await lesen;
    assert.deepEqual(await nb.einstellung('alice'), { grenze: 30, entriegelnNachMinuten: 0 }, 'der alte Wert steht im Cache');
    // Nach Ablauf des Caches ein Lesefehler: die strengere Einstellung gilt weiter, nicht der Standard
    uhr.jetzt += 61_000;
    kaputt = true;
    assert.deepEqual(await nb.einstellung('alice'), { grenze: 30, entriegelnNachMinuten: 0 });
});

test('Leerer eigener Key gilt als keiner (C4): im Kennel zieht der Besitzer-Key; im eigenen, sicheren Kennel ohne Besitzer-Key 409, nichts an Google', async () => {
    const besitzerKey = neuerKey();
    const t = mitKennel(() => ({ wert: besitzerKey, herkunft: 'besitzer', besitzerId: 'olga' }), { eigenSicher: async () => true });
    t.h.keys.set('alice', '');
    const a = await t.route.behandle(heim());
    assert.equal(a.status, 200);
    assert.ok(gesendeterKey(t.h) === besitzerKey, 'der Besitzer-Key ging nicht an Google');
    assert.equal(laufzeiten(t.h, a).ablauf, KURZ);
    assert.equal(t.sicherFragen.length, 0, 'mit leerem Key nie nach eigen und sicher gefragt');

    const ohne = mitKennel(() => null, { eigenSicher: async () => true });
    ohne.h.keys.set('alice', '');
    const b = await ohne.route.behandle(heim());
    assert.equal(b.status, 409);
    assert.equal(feld(b).fehler, 'kein_key');
    assert.equal(ohne.h.aufrufe.length, 0);
});

test('Eigen und sicher kippt zwischen zwei Anfragen: erst 30 min ohne Nutzer-Limit, dann 10 min mit Nutzer-Limit', async () => {
    let sicher = true;
    const t = besitzerHeim(async () => sicher);
    const lang = await t.route.behandle(heim());
    assert.equal(laufzeiten(t.h, lang).ablauf, LANG);
    sicher = false;
    // Das Nutzer-Limit ist unberuehrt (6 je Minute ab jetzt), und das Token ist kurz.
    for (let i = 0; i < 6; i++) {
        const a = await t.route.behandle(heim());
        assert.equal(a.status, 200, `Anfrage ${i + 1}`);
        assert.equal(laufzeiten(t.h, a).ablauf, KURZ);
    }
    assert.equal(feld(await t.route.behandle(heim())).bremse, 'slopdogs_minute');
    sicher = true;
    assert.equal((await t.route.behandle(heim())).status, 200, 'zuhause wieder frei: 8 von 12 im Minutenfenster');
});

// --- Notbremse: einstellbar (Speicher), entriegeln per Knopf, nur der Nutzer selbst, nur vom eigenen Origin ---

const EIGEN = { origin: 'https://slopdogs.example', 'sec-fetch-site': 'same-origin', host: 'slopdogs.example' };

/** Ein Host mit Plugin-Speicher (Map je Nutzer); `kaputt` laesst `get` werfen. */
function mitSpeicher(t: ReturnType<typeof besitzerHeim>, kaputt = false) {
    const ablage = new Map<string, unknown>();
    t.h.host.speicher = (nutzerId: string) => ({
        get: async (k: string) => {
            if (kaputt) throw new Error('db weg');
            return ablage.get(`${nutzerId}:${k}`);
        },
        set: async (k: string, w: unknown) => {
            ablage.set(`${nutzerId}:${k}`, w);
        },
    });
    return ablage;
}

function notbremseRoute(t: ReturnType<typeof besitzerHeim>, methode: string, pfad: string): GeminiPluginRoute {
    const r = t.p.routen!.find((x) => x.methode === methode && x.pfad === pfad);
    assert.ok(r, `${methode} ${pfad} fehlt`);
    return r;
}

function mitKopf(nutzerId: string | null, kopf: Record<string, string>, body: unknown = null) {
    return { ...anfrage(nutzerId, body), kopf: (n: string) => kopf[n.toLowerCase()] };
}

async function einstellen(t: ReturnType<typeof besitzerHeim>, einstellung: unknown, nutzer = 'alice') {
    return notbremseRoute(t, 'PUT', '/notbremse').behandle(mitKopf(nutzer, EIGEN, einstellung));
}

async function entriegeln(t: ReturnType<typeof besitzerHeim>, nutzer = 'alice', kopf: Record<string, string> = EIGEN) {
    return notbremseRoute(t, 'POST', '/notbremse/entriegeln').behandle(mitKopf(nutzer, kopf));
}

test('Notbremse einstellen: Grenze 30 → 5 lange Tokens, das 6. → 429 notbremse mit grenze 30; gespeichert im Plugin-Speicher', async () => {
    const t = besitzerHeim();
    const ablage = mitSpeicher(t);
    const a = await einstellen(t, { grenze: 30, entriegelnNachMinuten: 15 });
    assert.equal(a.status, 200);
    assert.deepEqual(feld(a).einstellung, { grenze: 30, entriegelnNachMinuten: 15 });
    assert.equal(feld(a).speicherbar, true);
    const gespeichert = ablage.get('alice:notbremse') as Record<string, unknown>;
    assert.deepEqual([gespeichert.grenze, gespeichert.entriegelnNachMinuten], [30, 15]);
    for (let i = 0; i < 5; i++) assert.equal((await t.route.behandle(heim())).status, 200, `Token ${i + 1}`);
    const zuViel = await t.route.behandle(heim());
    assert.deepEqual(
        [zuViel.status, feld(zuViel).bremse, feld(zuViel).grenze, feld(zuViel).wartenSekunden],
        [429, 'notbremse', 30, 15 * 60],
    );
    assert.equal(t.h.aufrufe.length, 5);
});

test('Notbremse "nur per Knopf" (0 min): keine Wartezeit, kein retry-after; nach zwei Tagen noch zu; der Knopf entriegelt und leert', async () => {
    const t = besitzerHeim();
    mitSpeicher(t);
    assert.equal((await einstellen(t, { grenze: 30, entriegelnNachMinuten: 0 })).status, 200);
    for (let i = 0; i < 5; i++) await t.route.behandle(heim());
    const zu = await t.route.behandle(heim());
    assert.equal(zu.status, 429);
    assert.equal(feld(zu).bremse, 'notbremse');
    assert.equal('wartenSekunden' in feld(zu), false);
    assert.equal(zu.kopf?.['retry-after'], undefined);
    t.h.uhr.jetzt += 2 * 24 * 3600_000;
    assert.equal(feld(await t.route.behandle(heim())).bremse, 'notbremse');
    // Stand: gezogen, ohne Uhrzeit
    const stand = await notbremseRoute(t, 'GET', '/notbremse').behandle(mitKopf('alice', {}));
    assert.deepEqual([feld(stand).gesperrt, feld(stand).entriegeltUm], [true, null]);
    const los = await entriegeln(t);
    assert.equal(los.status, 200);
    assert.deepEqual([feld(los).entriegelt, feld(los).gesperrt, feld(los).verbraucht], [true, false, 0]);
    assert.equal((await t.route.behandle(heim())).status, 200);
});

test('Notbremse entriegeln: nur vom eigenen Origin per Sitzung — ohne Koepfe, Origin null, fremd, cross-site oder ohne Nutzer abgewiesen', async () => {
    const t = besitzerHeim();
    mitSpeicher(t);
    await einstellen(t, { grenze: 30, entriegelnNachMinuten: 0 });
    for (let i = 0; i < 6; i++) await t.route.behandle(heim());
    const faelle: [string, string | null, Record<string, string>, number][] = [
        ['ohne Koepfe (kein Browser)', 'alice', {}, 403],
        ['Kennel-Seite in der Sandbox (Origin null)', 'alice', { ...EIGEN, origin: 'null', 'sec-fetch-site': 'cross-site' }, 403],
        ['Origin null, sec-fetch-site gefaelscht', 'alice', { ...EIGEN, origin: 'null' }, 403],
        ['fremde Seite', 'alice', { ...EIGEN, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, 403],
        ['nur Origin, ohne sec-fetch-site', 'alice', { origin: EIGEN.origin, host: EIGEN.host }, 403],
        ['same-site statt same-origin', 'alice', { ...EIGEN, 'sec-fetch-site': 'same-site' }, 403],
        ['Origin http statt https, fremder Host', 'alice', { ...EIGEN, origin: 'http://anders.example', host: 'slopdogs.example' }, 403],
        ['nicht angemeldet', null, EIGEN, 401],
    ];
    for (const [was, nutzer, kopf, status] of faelle) {
        const a = await entriegeln(t, nutzer as string, kopf);
        assert.equal(a.status, status, was);
        if (status === 403) assert.equal(feld(a).fehler, 'herkunft_abgelehnt', was);
        const b = await notbremseRoute(t, 'PUT', '/notbremse').behandle(mitKopf(nutzer, kopf, { grenze: null, entriegelnNachMinuten: 0 }));
        assert.equal(b.status, status, 'PUT: ' + was);
    }
    assert.equal(feld(await t.route.behandle(heim())).bremse, 'notbremse', 'die Bremse ist noch zu');
    // Ein Fremder (bob) entriegelt nur seinen eigenen Eimer, nie den von alice
    const bob = await entriegeln(t, 'bob');
    assert.deepEqual([bob.status, feld(bob).entriegelt], [200, false]);
    assert.equal(feld(await t.route.behandle(heim())).bremse, 'notbremse', 'bob hat alice entriegelt');
    // Hinter einem Proxy ohne passenden Host-Kopf zaehlt die Basis des Servers
    assert.equal(
        (await entriegeln(t, 'alice', { origin: EIGEN.origin, 'sec-fetch-site': 'same-origin', host: 'intern:3000' })).status,
        200,
    );
    assert.equal((await t.route.behandle(heim())).status, 200);
});

test('Notbremse aus (grenze null): kein Tages-Eimer mehr, das Minutenfenster 12 bleibt', async () => {
    const t = besitzerHeim();
    mitSpeicher(t);
    assert.equal((await einstellen(t, { grenze: null, entriegelnNachMinuten: 60 })).status, 200);
    for (let i = 0; i < 100; i++) {
        assert.equal((await t.route.behandle(heim())).status, 200, `Token ${i + 1}`);
        t.h.uhr.jetzt += 5_001;
    }
    for (let i = 0; i < 12; i++) await t.route.behandle(heim());
    assert.equal(feld(await t.route.behandle(heim())).bremse, 'slopdogs_minute');
    assert.equal(t.p.dienst.notbremse.groesse, 0, 'aus: nichts gemerkt');
});

test('Notbremse einstellen: nur ganze Zahlen in den Grenzen (30–5000 oder null, 0–1440) → sonst 400', async () => {
    const t = besitzerHeim();
    mitSpeicher(t);
    for (const [eingabe, fehler] of [
        [{ grenze: 29, entriegelnNachMinuten: 0 }, 'grenze_ungueltig'],
        [{ grenze: 5001, entriegelnNachMinuten: 0 }, 'grenze_ungueltig'],
        [{ grenze: 100.5, entriegelnNachMinuten: 0 }, 'grenze_ungueltig'],
        [{ grenze: '100', entriegelnNachMinuten: 0 }, 'grenze_ungueltig'],
        [{ entriegelnNachMinuten: 0 }, 'grenze_ungueltig'],
        [{ grenze: 100, entriegelnNachMinuten: -1 }, 'entriegeln_ungueltig'],
        [{ grenze: 100, entriegelnNachMinuten: 1441 }, 'entriegeln_ungueltig'],
        [{ grenze: 100 }, 'entriegeln_ungueltig'],
        [null, 'einstellung_fehlt'],
    ] as [unknown, string][]) {
        const a = await einstellen(t, eingabe);
        assert.deepEqual([a.status, feld(a).fehler], [400, fehler], JSON.stringify(eingabe));
    }
    for (const ok of [
        { grenze: 30, entriegelnNachMinuten: 0 },
        { grenze: 5000, entriegelnNachMinuten: 1440 },
    ]) {
        assert.equal((await einstellen(t, ok)).status, 200, JSON.stringify(ok));
    }
});

test('Notbremse ohne Speicher (aelterer Server): Standard gilt, GET zeigt speicherbar false, PUT → 503; Lesefehler → Standard und Log', async () => {
    const t = besitzerHeim();
    const stand = await notbremseRoute(t, 'GET', '/notbremse').behandle(mitKopf('alice', {}));
    assert.deepEqual(
        [stand.status, feld(stand).speicherbar, feld(stand).einstellung],
        [200, false, { grenze: 500, entriegelnNachMinuten: 60 }],
    );
    assert.equal((await einstellen(t, { grenze: 30, entriegelnNachMinuten: 0 })).status, 503);
    const kaputt = besitzerHeim();
    mitSpeicher(kaputt, true);
    const k = await notbremseRoute(kaputt, 'GET', '/notbremse').behandle(mitKopf('alice', {}));
    assert.deepEqual(feld(k).einstellung, { grenze: 500, entriegelnNachMinuten: 60 });
    assert.ok(kaputt.h.logs.some((l) => l.text === '[gemini] notbremse: einstellung_unlesbar'));
    assert.equal((await notbremseRoute(t, 'GET', '/notbremse').behandle(mitKopf(null, {}))).status, 401);
});

test('Notbremse: Speichern hebt eine Sperre auf; der Stand nennt verbraucht, gesperrtSeit und entriegeltUm', async () => {
    const t = besitzerHeim();
    mitSpeicher(t);
    await einstellen(t, { grenze: 30, entriegelnNachMinuten: 90 });
    for (let i = 0; i < 6; i++) await t.route.behandle(heim());
    const zu = await notbremseRoute(t, 'GET', '/notbremse').behandle(mitKopf('alice', {}));
    assert.deepEqual(
        [feld(zu).gesperrt, feld(zu).verbraucht, feld(zu).gesperrtSeit, feld(zu).entriegeltUm],
        [true, 30, new Date(START).toISOString(), new Date(START + 90 * 60_000).toISOString()],
    );
    const neu = await einstellen(t, { grenze: 100, entriegelnNachMinuten: 90 });
    assert.equal(feld(neu).gesperrt, false);
    assert.equal((await t.route.behandle(heim())).status, 200);
});

test('Notbremse: Werkzeug gemini_notbremse liest nur (Stand und Erklaerung); ohne Anmeldung ein Fehler', async () => {
    const t = besitzerHeim();
    const w = (t.p as unknown as { werkzeuge: { behandle: (a: object, b: { nutzerId: string | null }) => Promise<unknown> }[] })
        .werkzeuge[0];
    const ok = (await w.behandle({}, { nutzerId: 'alice' })) as { ok: true; daten: Record<string, unknown> };
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.daten.einstellung, { grenze: 500, entriegelnNachMinuten: 60 });
    assert.match(String(ok.daten.erklaerung), /1 unit = 5 minutes/);
    assert.deepEqual(await w.behandle({}, { nutzerId: null }), { ok: false, fehler: 'anmeldung_noetig' });
});

test('Notbremse: vergissNutzer leert sie (Eimer und gemerkte Einstellung)', async () => {
    const t = besitzerHeim();
    for (let i = 0; i < 90; i++) await t.route.behandle(heim());
    t.p.dienst.vergissNutzer('alice');
    assert.equal(t.p.dienst.notbremse.groesse, 0);
});
