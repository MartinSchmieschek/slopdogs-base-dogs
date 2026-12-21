/**
 * Attrappen fuer die Tests von dogs-telegram: Plugin-Speicher im Speicher (mit echter delete-Semantik und den Grenzen
 * aus core 0.3.9), ein Host mit stellbarer Uhr und Log, eine Bot-API-Attrappe hinter `host.fetch`, ein Lauf-Kontext mit
 * `eigenerLauf` und `schluessel` (zaehlt jede Anfrage) und Hilfen fuer Routen-Anfragen. Kein Netz.
 *
 * Tokens entstehen zur Laufzeit aus Zufallsbytes; kein Literal sieht aus wie ein echtes Token.
 */

import { randomBytes, randomInt } from 'node:crypto';
import type {
    TelegramLaufKontext,
    TelegramLuecke,
    TelegramPluginAnfrage,
    TelegramPluginHost,
    TelegramPluginSpeicher,
    TelegramSchluesselAnfrage,
} from '@martinschmieschek/slopdogs-dogs-telegram';

export const BASIS = 'https://slopdogs.example';

const SCHLUESSEL_RX = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/;
const WERT_MAX = 64 * 1024;
const LISTE_MAX = 500;

/** Ein Test-Token in der Form von @BotFather, je Aufruf neu. */
export function neuesToken(): string {
    return `${randomInt(100_000_000, 999_999_999)}:${randomBytes(27).toString('base64url')}`;
}

/** Wie der Plugin-Speicher des Servers: JSON-Kopien, Grenzen, genau ein delete gewinnt; jede Methode gibt einmal ab. */
export class FakeSpeicher implements TelegramPluginSpeicher {
    readonly daten = new Map<string, string>();

    async get(schluessel: string): Promise<unknown> {
        await Promise.resolve();
        const roh = this.daten.get(schluessel);
        return roh === undefined ? undefined : JSON.parse(roh);
    }
    async set(schluessel: string, wert: unknown): Promise<void> {
        if (!SCHLUESSEL_RX.test(schluessel)) throw new Error('ungueltiger Schluessel');
        const roh = JSON.stringify(wert);
        if (Buffer.byteLength(roh, 'utf8') > WERT_MAX) throw new Error('Wert zu gross');
        await Promise.resolve();
        this.daten.set(schluessel, roh);
    }
    async delete(schluessel: string): Promise<boolean> {
        await Promise.resolve();
        return this.daten.delete(schluessel);
    }
    async liste(praefix: string, grenze = LISTE_MAX): Promise<string[]> {
        await Promise.resolve();
        return [...this.daten.keys()]
            .filter((k) => k.startsWith(praefix))
            .sort()
            .slice(0, Math.min(grenze, LISTE_MAX));
    }
    async leere(): Promise<number> {
        await Promise.resolve();
        const n = this.daten.size;
        this.daten.clear();
        return n;
    }
    /** Alles als Text (fuer Leck-Pruefungen). */
    dump(): string {
        return [...this.daten.entries()].map(([k, v]) => `${k}=${v}`).join('\n');
    }
}

/** Ein Aufruf an die Bot-API-Attrappe. */
export interface ApiAufruf {
    readonly url: string;
    readonly methode: string;
    readonly token: string;
    readonly koerper: Record<string, unknown>;
    readonly redirect?: string;
    readonly signal: boolean;
}

/** Die Bot-API hinter `host.fetch`: antwortet je Methode, oder wirft (mit der URL in der Meldung, wie undici). */
export class FakeBotApi {
    readonly aufrufe: ApiAufruf[] = [];
    /** Je Methode: Antwort-Status und -JSON; fehlt sie, `{ ok: true, result: true }`. */
    readonly antworten = new Map<string, { status: number; json: unknown }>();
    /** Diese Methoden werfen beim fetch (`download` fuer den Datei-Abruf). */
    readonly werfen = new Set<string>();
    /** Dateien hinter `/file/bot<token>/<file_path>`; fehlt ein Pfad, antwortet die Attrappe 404. */
    readonly dateien = new Map<string, Uint8Array>();

    readonly fetch = (async (eingabe: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url = String(eingabe);
        const datei = /^https:\/\/api\.telegram\.org\/file\/bot([^/]+)\/(.+)$/.exec(url);
        if (datei) return this.lieferDatei(url, decodeURIComponent(datei[1]), datei[2], init);
        const m = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/([A-Za-z]+)$/.exec(url);
        if (!m) throw new Error(`FakeBotApi: unerwartete URL ${url}`);
        const [, kodiert, methode] = m;
        const token = decodeURIComponent(kodiert);
        this.aufrufe.push({
            url,
            methode,
            token,
            koerper: init?.body ? JSON.parse(String(init.body)) : {},
            redirect: init?.redirect,
            signal: !!init?.signal,
        });
        if (this.werfen.has(methode)) throw new TypeError(`fetch failed: ${url}`);
        const a = this.antworten.get(methode) ?? {
            status: 200,
            json: { ok: true, result: methode === 'getMe' ? { id: 1, is_bot: true, first_name: 'Testbot', username: 'test_bot' } : true },
        };
        return new Response(JSON.stringify(a.json), { status: a.status, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    private lieferDatei(url: string, token: string, pfad: string, init?: RequestInit): Response {
        this.aufrufe.push({ url, methode: 'download', token, koerper: { pfad }, redirect: init?.redirect, signal: !!init?.signal });
        if (this.werfen.has('download')) throw new TypeError(`fetch failed: ${url}`);
        const bytes = this.dateien.get(pfad);
        if (!bytes) return new Response(`{"ok":false,"description":"Not Found: ${url}"}`, { status: 404 });
        return new Response(bytes, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    }

    aufrufeVon(methode: string): ApiAufruf[] {
        return this.aufrufe.filter((a) => a.methode === methode);
    }
}

export interface FakeTelegramHost {
    host: TelegramPluginHost;
    api: FakeBotApi;
    global: FakeSpeicher;
    nutzer: Map<string, FakeSpeicher>;
    tokens: Map<string, string>;
    logs: { stufe: string; text: string }[];
    uhr: { jetzt: number };
    speicherVon(nutzerId: string): FakeSpeicher;
    /** Alles, was Speicher und Log enthalten (fuer Leck-Pruefungen). */
    alles(): string;
}

/** Ein Host mit allem aus core 0.3.9; `ohne` laesst Methoden weg (aelterer Server). */
export function fakeTelegramHost(ohne: Array<'speicher' | 'speicherGlobal' | 'schluessel'> = []): FakeTelegramHost {
    const api = new FakeBotApi();
    const global = new FakeSpeicher();
    const nutzer = new Map<string, FakeSpeicher>();
    const tokens = new Map<string, string>();
    const logs: { stufe: string; text: string }[] = [];
    const uhr = { jetzt: Date.parse('2026-12-16T10:00:00Z') };
    const speicherVon = (nutzerId: string): FakeSpeicher => {
        let s = nutzer.get(nutzerId);
        if (!s) nutzer.set(nutzerId, (s = new FakeSpeicher()));
        return s;
    };
    const host: TelegramPluginHost = {
        basis: () => BASIS,
        fetch: api.fetch,
        log: (stufe, text) => logs.push({ stufe, text }),
        now: () => uhr.jetzt,
        ...(ohne.includes('speicher') ? {} : { speicher: (nutzerId: string) => speicherVon(nutzerId) }),
        ...(ohne.includes('speicherGlobal') ? {} : { speicherGlobal: () => global }),
        ...(ohne.includes('schluessel')
            ? {}
            : {
                  schluessel: async (nutzerId: string, alias?: string) =>
                      alias === undefined || alias === 'telegram-bot' ? (tokens.get(nutzerId) ?? null) : null,
              }),
    };
    const alles = () =>
        [global.dump(), ...[...nutzer.values()].map((s) => s.dump()), ...logs.map((l) => `${l.stufe} ${l.text}`)].join('\n');
    return { host, api, global, nutzer, tokens, logs, uhr, speicherVon, alles };
}

/** Eine Anfrage an eine Plugin-Route. */
export function anfrage(
    teil: {
        params?: Record<string, string>;
        body?: unknown;
        nutzerId?: string | null;
        roh?: AsyncIterable<Uint8Array> | null;
        kopf?: Record<string, string>;
        quelle?: string;
    } = {},
): TelegramPluginAnfrage {
    const kopf = Object.fromEntries(Object.entries(teil.kopf ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    return {
        params: teil.params ?? {},
        query: {},
        body: teil.body ?? null,
        nutzerId: teil.nutzerId === undefined ? 'alice' : teil.nutzerId,
        roh: teil.roh ?? null,
        kopf: (name: string) => kopf[name.toLowerCase()],
        signal: new AbortController().signal,
        ...(teil.quelle !== undefined ? { quelle: teil.quelle } : {}),
    };
}

/** Ein roher Koerper in Teilen; `gelesen` zaehlt, wie viele Teile jemand abgeholt hat. */
export function rohKoerper(
    inhalt: string | Uint8Array,
    teilGroesse = 16 * 1024,
): { roh: AsyncIterable<Uint8Array>; gelesen: { teile: number } } {
    const bytes = typeof inhalt === 'string' ? new TextEncoder().encode(inhalt) : inhalt;
    const gelesen = { teile: 0 };
    async function* teile(): AsyncIterable<Uint8Array> {
        for (let i = 0; i < bytes.byteLength; i += teilGroesse) {
            gelesen.teile++;
            yield bytes.subarray(i, i + teilGroesse);
        }
    }
    return { roh: teile(), gelesen };
}

/** Ein Aufruf an `schluessel.fetch` im Lauf. */
export interface SchluesselAufruf {
    readonly url: string;
    readonly init?: TelegramSchluesselAnfrage;
}

export interface FakeKontext {
    kontext: TelegramLaufKontext;
    /** Wie oft `schluessel(alias)` gefragt wurde. */
    zaehler: { schluessel: number; eigenerLauf: number };
    aufrufe: SchluesselAufruf[];
}

/** Ein Lauf-Kontext; `antwort` bestimmt, was sendMessage liefert (Standard: ok). */
export function fakeKontext(
    teil: {
        nutzerId?: string | null;
        anonym?: boolean;
        eigenerLauf?: TelegramLuecke | null | 'fehlt' | 'wirft';
        herkunft?: 'eigener' | 'besitzer' | null;
        antwort?: (aufruf: SchluesselAufruf, nummer: number) => { status: number; json: unknown } | 'wirft';
    } = {},
): FakeKontext {
    const zaehler = { schluessel: 0, eigenerLauf: 0 };
    const aufrufe: SchluesselAufruf[] = [];
    const lauf = teil.eigenerLauf === undefined ? null : teil.eigenerLauf;
    const herkunft = teil.herkunft === undefined ? 'eigener' : teil.herkunft;
    const kontext: TelegramLaufKontext = {
        nutzerId: teil.nutzerId === undefined ? 'alice' : teil.nutzerId,
        anonym: teil.anonym ?? false,
        persoenlich: false,
        ...(lauf === 'fehlt'
            ? {}
            : {
                  eigenerLauf: async () => {
                      zaehler.eigenerLauf++;
                      if (lauf === 'wirft') throw new Error('Server weiss es nicht');
                      return lauf;
                  },
              }),
        schluessel: async (alias: string) => {
            zaehler.schluessel++;
            if (!herkunft || alias !== 'telegram-bot') return null;
            return {
                art: 'apiKey' as const,
                alias,
                herkunft,
                fingerabdruck: 'ab12',
                fetch: async (url: string, init?: TelegramSchluesselAnfrage) => {
                    const aufruf = { url, init };
                    aufrufe.push(aufruf);
                    const a = teil.antwort?.(aufruf, aufrufe.length) ?? { status: 200, json: { ok: true, result: { message_id: 1 } } };
                    if (a === 'wirft') throw Object.assign(new Error('schluessel_fehler'), { name: 'SchluesselFehler', code: 'netz' });
                    return new Response(JSON.stringify(a.json), { status: a.status, headers: { 'content-type': 'application/json' } });
                },
            };
        },
    };
    return { kontext, zaehler, aufrufe };
}

/**
 * Ein Lauf-Kontext, dessen `schluessel.fetch` den Server (0.15.0) nachbildet: setzt das Token fuer `{{key:telegram-bot}}`
 * URL-kodiert ein, ruft die Bot-API-Attrappe, deckelt den Rumpf (5 MB, mit `antwort: 'bytes'` bis `maxBytes`), ersetzt
 * das Token im Rumpf und liefert die Bytes als Rumpf mit Marke `x-slopdogs-antwort: bytes`. Fehler tragen wie beim Server
 * nur feste Texte. `alt`: ein Server vor 0.15.0 (kennt `antwort` nicht, liefert Text ohne Marke). `wirft`: der Download
 * scheitert mit einem Netzfehler. `halt`: der Download wartet darauf (gleichzeitige Abrufe).
 */
export function serverKontext(
    api: FakeBotApi,
    token: string,
    teil: { alt?: boolean; wirft?: boolean; halt?: Promise<void> } = {},
): FakeKontext {
    const zaehler = { schluessel: 0, eigenerLauf: 0 };
    const aufrufe: SchluesselAufruf[] = [];
    const name = 'schluessel.fetch (telegram-bot)';
    const ersatz = Buffer.from('[redacted:key]');
    const ohneToken = (b: Buffer): Buffer => {
        const teile: Buffer[] = [];
        let ab = 0;
        for (let i = b.indexOf(token); i >= 0; i = b.indexOf(token, ab)) {
            teile.push(b.subarray(ab, i), ersatz);
            ab = i + token.length;
        }
        teile.push(b.subarray(ab));
        return Buffer.concat(teile);
    };
    const kontext: TelegramLaufKontext = {
        nutzerId: 'alice',
        anonym: false,
        persoenlich: false,
        eigenerLauf: async () => {
            zaehler.eigenerLauf++;
            return null;
        },
        schluessel: async (alias: string) => {
            zaehler.schluessel++;
            if (alias !== 'telegram-bot') return null;
            return {
                art: 'apiKey' as const,
                alias,
                herkunft: 'eigener' as const,
                fingerabdruck: 'ab12',
                fetch: async (url: string, init?: TelegramSchluesselAnfrage) => {
                    aufrufe.push({ url, init });
                    if (url.split('{{key:telegram-bot}}').length !== 2) throw new Error(`${name}: use exactly the placeholder`);
                    const roh = !teil.alt && init?.antwort === 'bytes';
                    const max = roh ? (init?.maxBytes ?? 5 * 1024 * 1024) : 5 * 1024 * 1024;
                    if (roh && teil.wirft) throw new Error(`${name} failed: network_error`);
                    if (roh && teil.halt) await teil.halt;
                    let antwort: Response;
                    try {
                        antwort = await api.fetch(url.replace('{{key:telegram-bot}}', encodeURIComponent(token)), {
                            method: init?.method ?? 'GET',
                            headers: init?.headers,
                            body: init?.body,
                            redirect: 'error',
                            signal: init?.signal,
                        });
                    } catch {
                        throw new Error(`${name} failed: network_error`);
                    }
                    const bytes = Buffer.from(await antwort.arrayBuffer());
                    if (bytes.byteLength > max) throw new Error(`${name} failed: response_too_large`);
                    const sauber = ohneToken(bytes);
                    return roh
                        ? new Response(sauber, { status: antwort.status, headers: { 'x-slopdogs-antwort': 'bytes' } })
                        : new Response(sauber.toString('utf8'), { status: antwort.status, headers: antwort.headers });
                },
            };
        },
    };
    return { kontext, zaehler, aufrufe };
}
