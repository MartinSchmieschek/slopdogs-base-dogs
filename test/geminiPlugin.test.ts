/**
 * dogs-gemini 0.1.0, Plugin `gemini` (Stufe 1): POST /api/gemini/token praegt aus dem eigenen Key des angemeldeten
 * Nutzers ein Ephemeral Token. Geprueft: Reihenfolge der Abweisungen (401, 503, 429, 409), die Anfrage an Google genau
 * nach Doku, Client-Body ohne Wirkung, nur { token, ablauf, modell } zurueck, feste Codes fuer jeden Fehler, Ratenlimit,
 * und dass der Key in keiner Antwort und keinem Log steht. Host und Google sind Attrappen, kein Netz.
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
    GEMINI_TOKEN_LEBENSDAUER_MS,
    GEMINI_TOKEN_PFAD,
    GEMINI_TOKEN_URL,
    GeminiRatenlimit,
    GeminiStatus,
    erzeugeGeminiPlugin,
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
    assert.equal(GEMINI_TOKEN_LEBENSDAUER_MS, 5 * 60_000);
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
    assert.deepEqual(Object.keys(body).sort(), ['bidiGenerateContentSetup', 'expireTime', 'newSessionExpireTime', 'uses']);
    assert.equal(body.uses, 1);
    assert.deepEqual(body.bidiGenerateContentSetup, { model: 'models/gemini-4-live' });
    const rfc3339Utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
    assert.match(String(body.expireTime), rfc3339Utc);
    assert.match(String(body.newSessionExpireTime), rfc3339Utc);
    const ablauf = Date.parse(String(body.expireTime));
    const sitzung = Date.parse(String(body.newSessionExpireTime));
    assert.equal(ablauf - START, 5 * 60_000);
    assert.equal(sitzung - START, 60_000);
    assert.ok(sitzung > START && ablauf > sitzung, 'Zeiten nicht in der Zukunft oder falsch herum');
});

test('Client-Body ohne Wirkung: anderes Modell, uses, Zeiten und Key werden ignoriert', async () => {
    const h = aufbau();
    const fremd = {
        model: 'models/gemini-ultra',
        uses: 99,
        expireTime: '2030-01-01T00:00:00Z',
        newSessionExpireTime: '2030-01-01T00:00:00Z',
        bidiGenerateContentSetup: { model: 'models/anderes' },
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
    assert.equal(body.expireTime, new Date(START + 300_000).toISOString());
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
    assert.equal(j.ablauf, new Date(START + 5 * 60_000).toISOString());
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

test('Ratenlimit: 60 je 24 Stunden; auch Versuche ohne Key zaehlen; vergissNutzer setzt zurueck', async () => {
    const h = aufbau();
    const p = erzeugeGeminiPlugin(h.host);
    const route = p.routen![0];
    for (let i = 0; i < 60; i++) {
        const a = await route.behandle(anfrage());
        assert.equal(a.status, 200, `Versuch ${i + 1}`);
        h.uhr.jetzt += 11_000; // hoechstens 6 je Minute
    }
    const zuViel = await route.behandle(anfrage());
    assert.equal(zuViel.status, 429);
    assert.deepEqual(zuViel.json, { fehler: 'ratenlimit' });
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

function mitKennel(fund: () => Fund, opts: { eigeneKeys?: boolean } = {}) {
    const h = aufbau();
    const fragen: { kennel: string; nutzerId: string | null }[] = [];
    h.host.schluesselFuerKennel = async (kennel, nutzerId) => {
        fragen.push({ kennel, nutzerId });
        return fund();
    };
    if (opts.eigeneKeys === false) h.keys.clear();
    const p = erzeugeGeminiPlugin(h.host);
    const route = p.routen!.find((r) => r.pfad === '/token')!;
    const besucher = p.routen!.find((r) => r.pfad === '/token/besucher')!;
    return { h, fragen, route, besucher };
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
