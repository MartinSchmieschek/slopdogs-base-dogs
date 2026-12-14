/* eslint-disable @typescript-eslint/no-explicit-any -- Dog-Klassen und Attrappen werden strukturell angesprochen */
/**
 * Schluessel je Nutzer: die sieben Dogs mit API-Schluessel (eBird, CoinGecko, YouTube, OpenRouteService zweimal,
 * NASA APOD, Windy) holen ihn je Lauf ueber den Lauf-Kontext (`static anmeldung`, core >= 0.3.6) und rufen nur
 * `schluessel.fetch` mit dem Platzhalter `{{key:<alias>}}`. Die Attrappe zeichnet jeden Aufruf auf, kein Netz.
 *
 * core 0.3.0 (dieses Repo) ruft `setLaufKontext` nie; die Tests setzen den Kontext in einer Unterklasse.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BirdRetriever, BirdQueryPact } from '@martinschmieschek/slopdogs-dogs-birds';
import { CoinGeckoRetriever, CoinGeckoQueryPact } from '@martinschmieschek/slopdogs-dogs-crypto';
import { FoodPornRetriever, RandomRecipesRetriever } from '@martinschmieschek/slopdogs-dogs-demo';
import {
    BloodhoundRouteRetriever,
    BloodhoundIsochroneRetriever,
    BloodhoundRouteQueryPact,
    BloodhoundIsochronePact,
} from '@martinschmieschek/slopdogs-dogs-geo';
import { NasaApodRetriever, NasaApodQueryPact } from '@martinschmieschek/slopdogs-dogs-images';
import { WebcamRetriever, WebcamQueryPact } from '@martinschmieschek/slopdogs-dogs-webcams';
import { KennelRun, QueryRetriever, BodyRetriever } from '@martinschmieschek/slopdogs-core/runtime';
import { MemoryCacheHandler, supplier, type DogClass } from './support/openMeteoKit';

interface Aufruf {
    url: string;
    init?: { method?: string; headers?: Readonly<Record<string, string>>; body?: string; signal?: AbortSignal };
}

function kontextMit(alias: string, fingerabdruck: string, antwort: (url: string) => unknown, aufrufe: Aufruf[]) {
    return {
        nutzerId: 'u1',
        anonym: false,
        schluessel: async (a: string) =>
            a === alias
                ? {
                      art: 'apiKey' as const,
                      alias: a,
                      herkunft: 'eigener' as const,
                      fingerabdruck,
                      fetch: async (url: string, init?: Aufruf['init']) => {
                          aufrufe.push({ url, init });
                          return new Response(JSON.stringify(antwort(url)), {
                              status: 200,
                              headers: { 'content-type': 'application/json' },
                          });
                      },
                  }
                : null,
    };
}

const OHNE_SCHLUESSEL = { nutzerId: 'u1', anonym: false, schluessel: async () => null };
const ALTER_CORE = { nutzerId: 'u1', anonym: false };

function mitKontext(Dog: DogClass, kontext: unknown): DogClass {
    return class extends (Dog as any) {
        constructor() {
            super();
            (this as any).setLaufKontext(kontext);
        }
    } as unknown as DogClass;
}

/** Laesst den Dog in einem Kennel laufen; liefert Ergebnis oder die Fehlermeldung (core legt sie am Dog als `__error` ab). */
async function lauf<R = any>(
    Dog: DogClass,
    kontext: unknown,
    pact: unknown,
    query: Record<string, unknown>,
    cache?: MemoryCacheHandler,
): Promise<{ result?: R; fehler?: string }> {
    const D = mitKontext(Dog, kontext);
    const map = new Map<string, DogClass>();
    for (const C of [QueryRetriever, BodyRetriever, D, supplier(pact, query as Record<string, string>)] as DogClass[])
        map.set(new C().name, C);
    const name = new D().name;
    const season = await new KennelRun(
        { id: `test-${name}`, dogIds: [`base:${name}`, 'base:TestQuery'] },
        map,
        undefined,
        {},
        undefined,
        [],
        cache?.asHandler(),
    ).run();
    const ran = season.exhausted.find((x) => x.name === name) as unknown as { collected?: R; __error?: string } | undefined;
    if (ran?.collected) return { result: ran.collected };
    return { fehler: String(ran?.__error ?? 'kein Ergebnis und kein Fehler') };
}

interface Fall {
    name: string;
    Dog: DogClass;
    alias: string;
    domains: string[];
    pact: unknown;
    query: Record<string, unknown>;
    antwort: (url: string) => unknown;
    /** Wo steht der Platzhalter: in einer Kopfzeile oder in der URL. */
    platzhalterIn: 'kopfzeile' | 'url';
}

const OBS = {
    speciesCode: 'eurrob1',
    comName: 'European Robin',
    sciName: 'Erithacus rubecula',
    howMany: 2,
    locName: 'Park',
    obsDt: '2026-12-01',
    lat: 51,
    lng: 8,
};
const ORS_ROUTE = {
    features: [
        {
            geometry: {
                coordinates: [
                    [8, 51],
                    [8.1, 51.1],
                ],
            },
            properties: { segments: [{ steps: [{ way_points: [0, 1], distance: 1000, duration: 600, instruction: 'Go' }] }] },
        },
    ],
};
const ORS_ISO = {
    features: [
        {
            geometry: {
                coordinates: [
                    [
                        [8, 51],
                        [8.1, 51.1],
                        [8, 51],
                    ],
                ],
            },
            properties: { value: 300, center: [8, 51] },
        },
    ],
};

const FAELLE: Fall[] = [
    {
        name: 'BirdRetriever',
        Dog: BirdRetriever as unknown as DogClass,
        alias: 'ebird',
        domains: ['api.ebird.org'],
        pact: BirdQueryPact,
        query: { lat: '51.7', lng: '8.7' },
        antwort: () => [OBS],
        platzhalterIn: 'kopfzeile',
    },
    {
        name: 'CoinGeckoRetriever',
        Dog: CoinGeckoRetriever as unknown as DogClass,
        alias: 'coingecko',
        domains: ['api.coingecko.com'],
        pact: CoinGeckoQueryPact,
        query: {},
        antwort: () => ({ bitcoin: { usd: 1 } }),
        platzhalterIn: 'kopfzeile',
    },
    {
        name: 'BloodhoundRouteRetriever',
        Dog: BloodhoundRouteRetriever as unknown as DogClass,
        alias: 'ors',
        domains: ['api.openrouteservice.org'],
        pact: BloodhoundRouteQueryPact,
        query: { start: { lat: '51.7', lng: '8.7' }, end: { lat: '51.8', lng: '8.8' } },
        antwort: () => ORS_ROUTE,
        platzhalterIn: 'kopfzeile',
    },
    {
        name: 'BloodhoundIsochroneRetriever',
        Dog: BloodhoundIsochroneRetriever as unknown as DogClass,
        alias: 'ors',
        domains: ['api.openrouteservice.org'],
        pact: BloodhoundIsochronePact,
        query: { lat: '51.7', lng: '8.7', range: '300' },
        antwort: () => ORS_ISO,
        platzhalterIn: 'kopfzeile',
    },
    {
        name: 'NasaApodRetriever',
        Dog: NasaApodRetriever as unknown as DogClass,
        alias: 'nasa',
        domains: ['api.nasa.gov'],
        pact: NasaApodQueryPact,
        query: {},
        antwort: () => ({ date: '2026-12-14', title: 'Nebula', explanation: 'x', media_type: 'image', url: 'https://apod.nasa.gov/x.jpg' }),
        platzhalterIn: 'url',
    },
    {
        name: 'WebcamRetriever',
        Dog: WebcamRetriever as unknown as DogClass,
        alias: 'windy',
        domains: ['api.windy.com'],
        pact: WebcamQueryPact,
        query: { lat: '51.7', lng: '8.7' },
        antwort: () => ({ webcams: [{ id: 1, title: 'Cam', location: { latitude: 51, longitude: 8, city: 'X', country: 'DE' } }] }),
        platzhalterIn: 'kopfzeile',
    },
];

function alleWerte(a: Aufruf): string[] {
    return [a.url, ...Object.values(a.init?.headers ?? {}), a.init?.body ?? ''];
}

for (const f of FAELLE) {
    const platzhalter = `{{key:${f.alias}}}`;

    test(`${f.name}: static anmeldung traegt genau den Schluessel ${f.alias}`, () => {
        const an = (f.Dog as any).anmeldung;
        assert.equal(an.length, 1);
        assert.equal(an[0].art, 'apiKey');
        assert.equal(an[0].alias, f.alias);
        assert.deepEqual([...an[0].domains], f.domains);
        assert.ok(an[0].wozu.length > 0);
    });

    test(`${f.name}: der Konstruktor wirft ohne jede Env nicht`, () => {
        const gesichert = { ...process.env };
        for (const k of ['EBIRD_API_KEY', 'COINGECKO_API_KEY', 'YOUTUBE_API_KEY', 'ORS_API_KEYS', 'NASA_API_KEY', 'WINDY_API_KEY'])
            delete process.env[k];
        try {
            assert.doesNotThrow(() => new f.Dog());
        } finally {
            Object.assign(process.env, gesichert);
        }
    });

    test(`${f.name}: mit Schluessel nur https auf erlaubte Domains, nur der Platzhalter`, async () => {
        const aufrufe: Aufruf[] = [];
        const { result, fehler } = await lauf(f.Dog, kontextMit(f.alias, 'fp1', f.antwort, aufrufe), f.pact, f.query);
        assert.equal(fehler, undefined);
        assert.ok(result, 'Ergebnis fehlt');
        assert.ok(aufrufe.length >= 1);
        for (const a of aufrufe) {
            const u = new URL(a.url);
            assert.equal(u.protocol, 'https:');
            assert.ok(f.domains.includes(u.hostname), `Host ${u.hostname} nicht deklariert`);
            const mitPlatzhalter = alleWerte(a).filter((w) => w.includes(platzhalter));
            assert.ok(mitPlatzhalter.length >= 1, 'Platzhalter fehlt');
            if (f.platzhalterIn === 'url') assert.ok(a.url.includes(platzhalter), 'Platzhalter nicht roh in der URL');
            else assert.ok(Object.values(a.init?.headers ?? {}).includes(platzhalter), 'Platzhalter nicht als Kopfzeilen-Wert');
            const rest = alleWerte(a).join('\n').split(platzhalter).join('');
            assert.ok(!/DEMO_KEY/.test(rest), 'DEMO_KEY in der Anfrage');
            assert.ok(!/\{\{key:/.test(rest), 'fremder Platzhalter in der Anfrage');
        }
    });

    test(`${f.name}: ohne Schluessel klare Meldung, kein Netzaufruf, kein Cache-Eintrag`, async () => {
        const cache = new MemoryCacheHandler();
        const { fehler, result } = await lauf(f.Dog, OHNE_SCHLUESSEL, f.pact, f.query, cache);
        assert.equal(result, undefined);
        assert.ok(fehler?.includes(`schluessel_fehlt:${f.alias}`), fehler);
        assert.ok(fehler?.includes('Keys & connections'), fehler);
        assert.ok(fehler?.includes('set_key'), fehler);
        assert.equal(cache.store.size, 0);
    });

    test(`${f.name}: alter core (Kontext ohne schluessel) und gar kein Kontext melden core < 0.3.6`, async () => {
        for (const kontext of [ALTER_CORE, undefined]) {
            const { fehler } = await lauf(f.Dog, kontext, f.pact, f.query);
            assert.ok(fehler?.includes('core < 0.3.6'), fehler);
        }
    });
}

test('Ohne Schluessel gibt es nie einen Netzaufruf (Attrappe nicht gerufen)', async () => {
    const aufrufe: Aufruf[] = [];
    // Kontext kennt nur einen anderen Alias: schluessel(alias) liefert null, die Attrappe bleibt still.
    for (const f of FAELLE) {
        const { fehler } = await lauf(f.Dog, kontextMit('anderer', 'fp', f.antwort, aufrufe), f.pact, f.query);
        assert.ok(fehler?.includes(`schluessel_fehlt:${f.alias}`), fehler);
    }
    assert.equal(aufrufe.length, 0);
});

test('Webcams: der Cache-Schluessel traegt den Fingerabdruck (zwei Schluessel, zwei Eintraege)', async () => {
    const f = FAELLE.find((x) => x.name === 'WebcamRetriever')!;
    const aufrufe: Aufruf[] = [];
    const cache = new MemoryCacheHandler();
    await lauf(f.Dog, kontextMit('windy', 'fpA', f.antwort, aufrufe), f.pact, f.query, cache);
    await lauf(f.Dog, kontextMit('windy', 'fpB', f.antwort, aufrufe), f.pact, f.query, cache);
    assert.equal(aufrufe.length, 2);
    assert.equal(cache.store.size, 2);
    const keys = [...cache.store.keys()];
    assert.ok(keys.some((k) => k.includes('fpA')));
    assert.ok(keys.some((k) => k.includes('fpB')));
    assert.ok(keys.every((k) => !k.includes('{{key:')));
    // derselbe Fingerabdruck: Cache-Treffer
    await lauf(f.Dog, kontextMit('windy', 'fpA', f.antwort, aufrufe), f.pact, f.query, cache);
    assert.equal(aufrufe.length, 2);
});

test('Birds: die Antwort haengt nicht am Schluessel (zwei Fingerabdruecke teilen den Cache)', async () => {
    const f = FAELLE.find((x) => x.name === 'BirdRetriever')!;
    const aufrufe: Aufruf[] = [];
    const cache = new MemoryCacheHandler();
    await lauf(f.Dog, kontextMit('ebird', 'fpA', f.antwort, aufrufe), f.pact, f.query, cache);
    const nachErstem = aufrufe.length;
    assert.ok(nachErstem >= 1);
    await lauf(f.Dog, kontextMit('ebird', 'fpB', f.antwort, aufrufe), f.pact, f.query, cache);
    assert.equal(aufrufe.length, nachErstem);
    assert.ok([...cache.store.keys()].every((k) => !k.includes('fpA') && !k.includes('fpB')));
});

test('NASA: der Platzhalter steht roh in der URL, kein DEMO_KEY, Datum und hd bleiben kodiert', async () => {
    const f = FAELLE.find((x) => x.name === 'NasaApodRetriever')!;
    const aufrufe: Aufruf[] = [];
    await lauf(f.Dog, kontextMit('nasa', 'fp1', f.antwort, aufrufe), f.pact, { date: '2026-12-01', hd: true }, undefined);
    assert.equal(aufrufe.length, 1);
    assert.ok(aufrufe[0].url.includes('api_key={{key:nasa}}'), aufrufe[0].url);
    assert.ok(!aufrufe[0].url.includes('%7B%7B'));
    assert.ok(!aufrufe[0].url.includes('DEMO_KEY'));
    assert.ok(aufrufe[0].url.includes('date=2026-12-01'));
});

test('FoodPornRetriever: Rezeptname mit & und Leerzeichen landet kodiert in q', async () => {
    const aufrufe: Aufruf[] = [];
    const kontext = kontextMit('youtube', 'fp1', () => ({ items: [{ id: 'v1' }] }), aufrufe);
    const Dog = mitKontext(FoodPornRetriever as unknown as DogClass, kontext) as any;
    const rezept = new RandomRecipesRetriever();
    Object.defineProperty(rezept, 'collected', { value: { name: 'Mac & Cheese=best' }, configurable: true });
    const season = { exhausted: [rezept] } as any;
    const dog = new Dog();
    const result = await dog.request(season);
    assert.deepEqual(result, { items: [{ id: 'v1' }] });
    assert.equal(aufrufe.length, 1);
    const u = new URL(aufrufe[0].url.replace('{{key:youtube}}', 'X'));
    assert.equal(u.hostname, 'youtube.googleapis.com');
    assert.equal(u.searchParams.get('q'), 'Mac & Cheese=best fast');
    assert.ok(aufrufe[0].url.includes('q=Mac%20%26%20Cheese%3Dbest%20fast'), aufrufe[0].url);
    assert.ok(aufrufe[0].url.endsWith('&key={{key:youtube}}'));
    assert.ok(!aufrufe[0].url.includes('DEMO_KEY'));

    const OhneSchluessel = mitKontext(FoodPornRetriever as unknown as DogClass, OHNE_SCHLUESSEL) as any;
    await assert.rejects(() => new OhneSchluessel().request(season), /schluessel_fehlt:youtube.*Keys & connections.*set_key/s);
    await assert.rejects(() => new (FoodPornRetriever as any)().request(season), /core < 0\.3\.6/);
    assert.equal(aufrufe.length, 1);
});

test('ORS: das Profil aus der Query kann den Pfad nicht wechseln (nur bekannte Profile, kodiert)', async () => {
    for (const name of ['BloodhoundRouteRetriever', 'BloodhoundIsochroneRetriever']) {
        const f = FAELLE.find((x) => x.name === name)!;
        const aufrufe: Aufruf[] = [];
        const boese = '../../geocode/search?text=x&api_key={{key:ors}}#';
        const r = await lauf(f.Dog, kontextMit('ors', 'fp1', f.antwort, aufrufe), f.pact, { ...f.query, profile: boese }, undefined);
        assert.equal(aufrufe.length, 0, `${name}: gerufen trotz fremdem Profil`);
        assert.match(String(r.fehler), /unbekanntes_profil/);
        const gut: Aufruf[] = [];
        await lauf(f.Dog, kontextMit('ors', 'fp1', f.antwort, gut), f.pact, { ...f.query, profile: 'cycling-road' }, undefined);
        assert.equal(gut.length, 1);
        assert.ok(gut[0].url.includes('/cycling-road'), gut[0].url);
    }
});
