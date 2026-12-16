/* eslint-disable @typescript-eslint/no-explicit-any -- Dog-Klassen und Attrappen werden strukturell angesprochen */
/**
 * dogs-gemini 0.1.0, Base-Dog `GeminiStatus`: Key-Eintrag `gemini` (Katalog-Felder in den Grenzen von core 0.3.9),
 * Plugin an der Klasse, und im Lauf bereit nur bei eigenem Lauf mit eigenem Schluessel. Er ruft nie fetch — weder das
 * `fetch` des Schluessels noch das globale. core 0.3.0 (dieses Repo) setzt keinen Lauf-Kontext; die Tests setzen ihn
 * in einer Unterklasse bzw. rufen `leseGeminiStatus` direkt.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
    GEMINI_PLUGIN,
    GEMINI_PLUGIN_NAME,
    GEMINI_TOKEN_PFAD,
    GeminiStatus,
    leseGeminiStatus,
    type GeminiLaufKontext,
    type GeminiLuecke,
    type GeminiStatusErgebnis,
} from '@martinschmieschek/slopdogs-dogs-gemini';
import { KennelRun, QueryRetriever, BodyRetriever } from '@martinschmieschek/slopdogs-core/runtime';

type DogClass = new (...args: any[]) => any;

let globaleAufrufe = 0;
const echtesFetch = globalThis.fetch;

beforeEach(() => {
    globaleAufrufe = 0;
    globalThis.fetch = (async () => {
        globaleAufrufe++;
        throw new Error('GeminiStatus darf kein Netz rufen');
    }) as typeof fetch;
});

afterEach(() => {
    globalThis.fetch = echtesFetch;
    assert.equal(globaleAufrufe, 0, 'globales fetch gerufen');
});

interface Attrappe {
    kontext: GeminiLaufKontext;
    schluesselFetch: number;
    gefragt: string[];
}

/** Ein Lauf-Kontext: angemeldet, eigener Lauf, Schluessel nach Wahl; jedes fetch des Schluessels wird gezaehlt. */
function kontext(
    opts: {
        anonym?: boolean;
        luecke?: GeminiLuecke | null | 'fehlt' | 'wirft';
        schluessel?: 'eigener' | 'besitzer' | null | 'fehlt' | 'wirft';
    } = {},
): Attrappe {
    const a: Attrappe = { kontext: undefined as unknown as GeminiLaufKontext, schluesselFetch: 0, gefragt: [] };
    const luecke = opts.luecke === undefined ? null : opts.luecke;
    const herkunft = opts.schluessel === undefined ? 'eigener' : opts.schluessel;
    const k: any = { nutzerId: opts.anonym ? null : 'alice', anonym: !!opts.anonym, persoenlich: false };
    if (luecke !== 'fehlt')
        k.eigenerLauf = async () => {
            if (luecke === 'wirft') throw new Error('kaputt');
            return luecke;
        };
    if (herkunft !== 'fehlt')
        k.schluessel = async (alias: string) => {
            a.gefragt.push(alias);
            if (herkunft === 'wirft') throw new Error('kaputt');
            if (herkunft === null) return null;
            return {
                art: 'apiKey',
                alias,
                herkunft,
                fingerabdruck: 'abcd',
                fetch: async () => {
                    a.schluesselFetch++;
                    throw new Error('GeminiStatus darf den Schluessel nicht benutzen');
                },
            };
        };
    a.kontext = k;
    return a;
}

function pruefeNichtBereit(e: GeminiStatusErgebnis, grund: string): void {
    assert.equal(e.bereit, false);
    assert.equal(e.grund, grund);
    assert.equal(e.tokenPfad, '/api/gemini/token');
    assert.ok(e.hinweis.length > 10, 'ohne Hinweis');
}

test('GeminiStatus: Klasse traegt Plugin, Key-Eintrag gemini (Katalog in den Grenzen von core 0.3.9), live, ohne Eltern', () => {
    const C = GeminiStatus as unknown as {
        plugin: unknown;
        cacheClass: string;
        mcpGuidance: string;
        anmeldung: Array<Record<string, unknown>>;
    };
    assert.equal(C.plugin, GEMINI_PLUGIN);
    assert.equal(C.cacheClass, 'live');
    assert.equal(C.anmeldung.length, 1);
    const e = C.anmeldung[0];
    assert.equal(e.art, 'apiKey');
    assert.equal(e.alias, 'gemini');
    assert.match(String(e.alias), /^[a-z0-9_-]{1,32}$/);
    assert.deepEqual(e.domains, ['generativelanguage.googleapis.com']);
    assert.equal(e.titel, 'Google Gemini');
    assert.equal(e.bezugUrl, 'https://aistudio.google.com/app/apikey');
    assert.match(String(e.hinweis), /Königreich/);
    assert.ok(String(e.wozu).length > 0 && String(e.wozu).length <= 500, 'wozu zu lang');
    assert.ok(String(e.titel).length <= 80, 'titel zu lang');
    assert.ok(String(e.beschreibung).length <= 500, 'beschreibung zu lang');
    assert.ok(String(e.hinweis).length <= 300, 'hinweis zu lang');
    assert.ok(String(e.bezugUrl).length <= 300, 'bezugUrl zu lang');
    const dog = new GeminiStatus();
    assert.equal(dog.name, 'GeminiStatus');
    assert.deepEqual(dog.required, []);
    assert.deepEqual(dog.optional, []);
    assert.equal(typeof dog.setLaufKontext, 'function');
    assert.ok(dog.description.length > 0 && dog.icon);
    assert.match(C.mcpGuidance, /stage 1/);
    assert.match(C.mcpGuidance, /POST \/api\/gemini\/token/);
    assert.match(C.mcpGuidance, /own origin/);
    assert.match(C.mcpGuidance, /stage 2/);
    assert.equal(GEMINI_TOKEN_PFAD, `/api/${GEMINI_PLUGIN_NAME}/token`);
});

test('leseGeminiStatus: ohne Kontext kein_kontext', async () => {
    pruefeNichtBereit(await leseGeminiStatus(undefined), 'kein_kontext');
});

test('leseGeminiStatus: anonym → anonym, kein Schluessel gefragt', async () => {
    const a = kontext({ anonym: true });
    pruefeNichtBereit(await leseGeminiStatus(a.kontext), 'anonym');
    assert.deepEqual(a.gefragt, []);
});

for (const grund of ['fremder_kennel', 'fremde_dogs', 'nicht_bestaetigt', 'nicht_verfuegbar', 'anonym'] as const) {
    test(`leseGeminiStatus: eigenerLauf meldet ${grund} → nicht bereit, kein Schluessel gefragt`, async () => {
        const a = kontext({ luecke: { grund } });
        pruefeNichtBereit(await leseGeminiStatus(a.kontext), grund);
        assert.deepEqual(a.gefragt, []);
    });
}

test('leseGeminiStatus: nicht_bestaetigt traegt bestaetigenPfad, andere Gruende nicht', async () => {
    const mit = await leseGeminiStatus(
        kontext({ luecke: { grund: 'nicht_bestaetigt', bestaetigenPfad: '/kennels/k1/einstellungen' } }).kontext,
    );
    assert.equal(mit.bestaetigenPfad, '/kennels/k1/einstellungen');
    const ohne = await leseGeminiStatus(kontext({ luecke: { grund: 'fremder_kennel', bestaetigenPfad: '/x' } }).kontext);
    assert.equal(ohne.bestaetigenPfad, undefined);
});

test('leseGeminiStatus: unerwarteter Grund aus eigenerLauf → nicht_verfuegbar', async () => {
    pruefeNichtBereit(await leseGeminiStatus(kontext({ luecke: { grund: 'rechte_fehlen' } }).kontext), 'nicht_verfuegbar');
    pruefeNichtBereit(await leseGeminiStatus(kontext({ luecke: { grund: 'schreiben_aus' } }).kontext), 'nicht_verfuegbar');
});

test('leseGeminiStatus: ohne eigenerLauf (core < 0.3.9) oder wenn er wirft → nicht_verfuegbar', async () => {
    const ohne = kontext({ luecke: 'fehlt' });
    pruefeNichtBereit(await leseGeminiStatus(ohne.kontext), 'nicht_verfuegbar');
    assert.deepEqual(ohne.gefragt, []);
    pruefeNichtBereit(await leseGeminiStatus(kontext({ luecke: 'wirft' }).kontext), 'nicht_verfuegbar');
});

test('leseGeminiStatus: kein Schluessel → kein_schluessel mit Weg zur Key-Liste', async () => {
    const a = kontext({ schluessel: null });
    const e = await leseGeminiStatus(a.kontext);
    pruefeNichtBereit(e, 'kein_schluessel');
    assert.match(e.hinweis, /\/account\?tab=keys/);
    assert.deepEqual(a.gefragt, ['gemini']);
});

test('leseGeminiStatus: Schluessel des Besitzers zaehlt nicht → kein_schluessel', async () => {
    const a = kontext({ schluessel: 'besitzer' });
    pruefeNichtBereit(await leseGeminiStatus(a.kontext), 'kein_schluessel');
    assert.equal(a.schluesselFetch, 0);
});

test('leseGeminiStatus: ohne schluessel-Methode oder wenn sie wirft → nicht_verfuegbar', async () => {
    pruefeNichtBereit(await leseGeminiStatus(kontext({ schluessel: 'fehlt' }).kontext), 'nicht_verfuegbar');
    pruefeNichtBereit(await leseGeminiStatus(kontext({ schluessel: 'wirft' }).kontext), 'nicht_verfuegbar');
});

test('leseGeminiStatus: eigener Lauf + eigener Schluessel → bereit, ohne fetch', async () => {
    const a = kontext();
    const e = await leseGeminiStatus(a.kontext);
    assert.equal(e.bereit, true);
    assert.equal(e.grund, undefined);
    assert.equal(e.tokenPfad, '/api/gemini/token');
    assert.match(e.hinweis, /POST \/api\/gemini\/token/);
    assert.deepEqual(a.gefragt, ['gemini']);
    assert.equal(a.schluesselFetch, 0);
});

/** Ein Kennel-Lauf mit nur GeminiStatus; liefert das Ergebnis des Dogs. */
async function lauf(kontextFuerLauf?: GeminiLaufKontext): Promise<GeminiStatusErgebnis> {
    const D: DogClass = kontextFuerLauf
        ? (class extends (GeminiStatus as any) {
              constructor() {
                  super();
                  (this as any).setLaufKontext(kontextFuerLauf);
              }
          } as unknown as DogClass)
        : (GeminiStatus as unknown as DogClass);
    const map = new Map<string, DogClass>();
    for (const C of [QueryRetriever, BodyRetriever, D] as DogClass[]) map.set(new C().name, C);
    const season = await new KennelRun({ id: 'test-gemini-status', dogIds: ['base:GeminiStatus'] }, map as any).run();
    const ran = season.exhausted.find((x: any) => x.name === 'GeminiStatus') as unknown as
        { collected?: GeminiStatusErgebnis; __error?: string } | undefined;
    assert.ok(ran?.collected, `kein Ergebnis: ${String(ran?.__error)}`);
    return ran.collected;
}

test('Kennel-Lauf: core 0.3.0 setzt keinen Kontext → kein_kontext, wirft nicht', async () => {
    pruefeNichtBereit(await lauf(), 'kein_kontext');
});

test('Kennel-Lauf: mit eigenem Lauf und eigenem Schluessel bereit; anonym nicht', async () => {
    const a = kontext();
    assert.equal((await lauf(a.kontext)).bereit, true);
    assert.equal(a.schluesselFetch, 0);
    pruefeNichtBereit(await lauf(kontext({ anonym: true }).kontext), 'anonym');
});
