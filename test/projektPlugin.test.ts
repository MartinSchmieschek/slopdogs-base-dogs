/**
 * dogs-projekt 0.1.0, Plugin `projekt`: alle Routen nur Sitzung und mit Anmeldung, nur Aufrufe an `host.projekte`,
 * Statuscodes je Fehler, Pruefung und Kappung der Body-Felder, 404 ohne `host.projekte`. Host und Verwaltung sind Attrappen.
 */

import { test } from 'node:test';
import { Script } from 'node:vm';
import assert from 'node:assert/strict';
import {
    PROJEKT_PLUGIN,
    ProjektDog,
    erzeugeProjektPlugin,
    type IPluginProjekte,
    type ProjektPluginAnfrage,
    type ProjektPluginRoute,
    type ProjektSicht,
    type ProjektVerwaltungsErgebnis,
} from '@martinschmieschek/slopdogs-dogs-projekt';
import { projektPluginTeile, type ProjektPluginUmfeld } from '../packages/dogs-projekt/dist/Projekt/plugin/plugin';

const SICHT: ProjektSicht = {
    pid: 'abc123def456',
    titel: 'P',
    besitzer: true,
    rolle: 'besitzer',
    einstellung: {
        einwerfen: 'leser',
        schreiben: 'editor',
        freigeben: 'besitzer',
        worker: 'besitzer',
        abnahme: 'besitzer',
        binden: 'editor',
        besucher: false,
        lauscherSchreiben: false,
    },
    bindungen: [],
};

interface Aufruf {
    methode: string;
    args: unknown[];
}

/** Eine Verwaltung, die jeden Aufruf merkt und `antwort` zurueckgibt. */
function verwaltung(antwort: () => ProjektVerwaltungsErgebnis<unknown>): { projekte: IPluginProjekte; aufrufe: Aufruf[] } {
    const aufrufe: Aufruf[] = [];
    const rufe =
        (methode: string) =>
        async (...args: unknown[]) => {
            aufrufe.push({ methode, args });
            return antwort();
        };
    const projekte = Object.fromEntries(
        ['liste', 'anlegen', 'sicht', 'aendern', 'binden', 'neuBinden', 'loesen', 'loeschen'].map((m) => [m, rufe(m)]),
    ) as unknown as IPluginProjekte;
    return { projekte, aufrufe };
}

function aufbau(antwort: () => ProjektVerwaltungsErgebnis<unknown> = () => ({ ok: true, daten: SICHT })) {
    const v = verwaltung(antwort);
    const host: ProjektPluginUmfeld = { log: () => {}, projekte: v.projekte };
    // Der Worker-Zugang hat keine Anmeldung und eigene Tests (projektWorker.test.ts).
    const routen = projektPluginTeile(host).routen!.filter((r) => r.pfad !== '/worker' && !r.pfad.startsWith('/verwaltung'));
    return { ...v, host, routen };
}

function route(routen: readonly ProjektPluginRoute[], methode: string, pfad: string): ProjektPluginRoute {
    const r = routen.find((x) => x.methode === methode && x.pfad === pfad);
    assert.ok(r, `Route ${methode} ${pfad} fehlt`);
    return r;
}

function anfrage(teil: { params?: Record<string, string>; body?: unknown; nutzerId?: string | null } = {}): ProjektPluginAnfrage {
    return {
        params: teil.params ?? {},
        query: {},
        body: teil.body,
        nutzerId: teil.nutzerId === undefined ? 'alice' : teil.nutzerId,
        roh: null,
        kopf: () => undefined,
        signal: new AbortController().signal,
    };
}

test('Plugin: Name, Version, am Dog, genau die Routen aus der Spezifikation, alle pflicht + nurSitzung', () => {
    assert.equal(PROJEKT_PLUGIN.name, 'projekt');
    assert.equal(PROJEKT_PLUGIN.version, 1);
    assert.equal(ProjektDog.plugin, PROJEKT_PLUGIN);
    const { routen } = aufbau();
    const liste = routen.map((r) => `${r.methode} ${r.pfad}`).sort();
    assert.deepEqual(liste, [
        'DELETE /:pid',
        'DELETE /:pid/bindungen/:kennel',
        'DELETE /:pid/worker/:wid',
        'DELETE /pool/:wid',
        'GET ',
        'GET /:pid',
        'GET /:pid/worker',
        'GET /pool',
        'POST ',
        'POST /:pid/bindungen',
        'POST /:pid/bindungen/:kennel/neu',
        'POST /pool',
        'POST /pool/:wid/schluessel',
        'PUT /:pid',
        'PUT /:pid/worker/:wid',
        'PUT /pool/:wid',
    ]);
    for (const r of routen) {
        assert.equal(r.anmeldung, 'pflicht', r.pfad);
        assert.equal(r.nurSitzung, true, r.pfad);
    }
    const inst = erzeugeProjektPlugin({ log: () => {} });
    assert.deepEqual(inst.systemKennel?.dogIds, ['base:ProjektBeispiel']);
    assert.equal(inst.systemKennel?.id, 'projekt-beispiel');
    assert.equal((inst as Record<string, unknown>).ablage, undefined);
});

test('Plugin: ohne host.projekte jede Route 404 nicht_verfuegbar', async () => {
    const routen = erzeugeProjektPlugin({ log: () => {} }).routen!.filter((r) => r.pfad !== '/worker' && !r.pfad.startsWith('/verwaltung'));
    for (const r of routen) {
        const a = await r.behandle(anfrage({ params: { pid: 'x', kennel: 'k' }, body: { titel: 't', kennel: 'k', art: 'voll' } }));
        assert.equal(a.status, 404, r.pfad);
        assert.equal((a.json as { fehler: string }).fehler, 'nicht_verfuegbar');
    }
});

test('Plugin: ohne Nutzer 401, ohne Aufruf an die Verwaltung', async () => {
    const { routen, aufrufe } = aufbau();
    for (const r of routen) assert.equal((await r.behandle(anfrage({ nutzerId: null, params: { pid: 'x', kennel: 'k' } }))).status, 401);
    assert.equal(aufrufe.length, 0);
});

test('Plugin: Aufrufe gehen mit Nutzer und Pfad-pid an die Verwaltung, Antwort 200 mit den Daten', async () => {
    const { routen, aufrufe } = aufbau();
    const pid = { pid: 'abc123def456' };
    assert.equal((await route(routen, 'GET', '').behandle(anfrage())).status, 200);
    assert.equal((await route(routen, 'POST', '').behandle(anfrage({ body: { titel: '  Neu  ', pid: 'fremd' } }))).status, 200);
    await route(routen, 'GET', '/:pid').behandle(anfrage({ params: pid }));
    await route(routen, 'PUT', '/:pid').behandle(
        anfrage({ params: pid, body: { titel: 'T', einstellung: { binden: 'besitzer' }, besitzerId: 'x' } }),
    );
    await route(routen, 'POST', '/:pid/bindungen').behandle(
        anfrage({ params: pid, body: { kennel: ' k1 ', art: 'lauscher', arten: ['gebaut'], x: 1 } }),
    );
    await route(routen, 'POST', '/:pid/bindungen/:kennel/neu').behandle(anfrage({ params: { ...pid, kennel: 'k1' } }));
    await route(routen, 'DELETE', '/:pid/bindungen/:kennel').behandle(anfrage({ params: { ...pid, kennel: 'k1' } }));
    await route(routen, 'DELETE', '/:pid').behandle(anfrage({ params: pid, body: { titel: 'P' } }));
    assert.deepEqual(aufrufe, [
        { methode: 'liste', args: ['alice'] },
        { methode: 'anlegen', args: ['alice', { titel: 'Neu' }] },
        { methode: 'sicht', args: ['alice', 'abc123def456'] },
        { methode: 'aendern', args: ['alice', 'abc123def456', { titel: 'T', einstellung: { binden: 'besitzer' } }] },
        { methode: 'binden', args: ['alice', 'abc123def456', { kennel: 'k1', art: 'lauscher', arten: ['gebaut'] }] },
        { methode: 'neuBinden', args: ['alice', 'abc123def456', 'k1'] },
        { methode: 'loesen', args: ['alice', 'abc123def456', 'k1'] },
        { methode: 'loeschen', args: ['alice', 'abc123def456', 'P'] },
    ]);
});

test('Plugin: Statuscodes je Fehler', async () => {
    const erwartet: [string, number][] = [
        ['nicht_gefunden', 404],
        ['keine_rechte', 403],
        ['konflikt', 409],
        ['zu_viele', 409],
        ['ungueltig', 400],
        ['eingefroren', 400],
    ];
    for (const [fehler, status] of erwartet) {
        const { routen } = aufbau(() => ({ ok: false, fehler: fehler as never, text: `Text ${fehler}` }));
        const a = await route(routen, 'GET', '/:pid').behandle(anfrage({ params: { pid: 'x' } }));
        assert.equal(a.status, status, fehler);
        assert.deepEqual(a.json, { fehler, text: `Text ${fehler}` });
    }
});

test('Plugin: Body-Pruefung (Titel, Kennel, Art, arten, Aenderung) ohne Aufruf an die Verwaltung', async () => {
    const { routen, aufrufe } = aufbau();
    const ungueltig = async (r: ProjektPluginRoute, a: ProjektPluginAnfrage) => {
        const antwort = await r.behandle(a);
        assert.equal(antwort.status, 400);
        assert.equal((antwort.json as { fehler: string }).fehler, 'ungueltig');
    };
    const pid = { pid: 'x' };
    const anlegen = route(routen, 'POST', '');
    await ungueltig(anlegen, anfrage({ body: {} }));
    await ungueltig(anlegen, anfrage({ body: { titel: '   ' } }));
    await ungueltig(anlegen, anfrage({ body: { titel: 'x'.repeat(121) } }));
    await ungueltig(anlegen, anfrage({ body: { titel: 5 } }));
    await ungueltig(anlegen, anfrage({ body: null }));
    const aendern = route(routen, 'PUT', '/:pid');
    await ungueltig(aendern, anfrage({ params: pid, body: {} }));
    await ungueltig(aendern, anfrage({ params: pid, body: { einstellung: [] } }));
    await ungueltig(aendern, anfrage({ params: pid, body: { einstellung: 'x' } }));
    const binden = route(routen, 'POST', '/:pid/bindungen');
    await ungueltig(binden, anfrage({ params: pid, body: { art: 'voll' } }));
    await ungueltig(binden, anfrage({ params: pid, body: { kennel: 'k', art: 'chef' } }));
    await ungueltig(binden, anfrage({ params: pid, body: { kennel: 'k', art: 'voll', arten: 'gebaut' } }));
    await ungueltig(binden, anfrage({ params: pid, body: { kennel: 'k', art: 'lauscher', arten: Array(31).fill('a') } }));
    await ungueltig(binden, anfrage({ params: pid, body: { kennel: 'k', art: 'lauscher', arten: [7] } }));
    await ungueltig(route(routen, 'DELETE', '/:pid'), anfrage({ params: pid, body: {} }));
    await ungueltig(route(routen, 'DELETE', '/:pid/bindungen/:kennel'), anfrage({ params: pid }));
    assert.equal(aufrufe.length, 0);
});

test('Plugin: arten null bleibt null, ohne arten fehlt das Feld', async () => {
    const { routen, aufrufe } = aufbau();
    const binden = route(routen, 'POST', '/:pid/bindungen');
    await binden.behandle(anfrage({ params: { pid: 'p' }, body: { kennel: 'k', art: 'lauscher', arten: null } }));
    await binden.behandle(anfrage({ params: { pid: 'p' }, body: { kennel: 'k', art: 'voll' } }));
    assert.deepEqual(aufrufe[0].args[2], { kennel: 'k', art: 'lauscher', arten: null });
    assert.deepEqual(aufrufe[1].args[2], { kennel: 'k', art: 'voll' });
});

test('Verwaltungsseite: drei feste Routen vor `/:pid`, nichts inline (CSP), das Skript ist gueltig und baut nie HTML aus Text', async () => {
    const routen = erzeugeProjektPlugin({ log: () => {} }).routen!;
    const seiten = routen.filter((r) => r.pfad.startsWith('/verwaltung'));
    assert.deepEqual(
        seiten.map((r) => r.pfad),
        ['/verwaltung', '/verwaltung/stil', '/verwaltung/skript'],
    );
    assert.ok(routen.indexOf(seiten[0]) < routen.findIndex((r) => r.methode === 'GET' && r.pfad === '/:pid'));
    // Die Form, die der Server verlangt (PluginRegistry.ROUTEN_PFAD_RX); was nicht passt, faellt dort still weg.
    for (const r of routen) assert.match(r.pfad, /^(?:\/(?:[a-z0-9][a-z0-9-]{0,63}|:[A-Za-z][A-Za-z0-9]{0,31}))*$/);
    const [html, css, js] = await Promise.all(seiten.map(async (r) => (await r.behandle({} as never)).seite!));
    assert.deepEqual([html.art, css.art, js.art], ['html', 'css', 'javascript']);
    assert.doesNotMatch(html.inhalt, /<style|style=|<script>|\son\w+=/);
    for (const m of html.inhalt.matchAll(/(?:src|href)="(\/api\/projekt[^"]+)"/g))
        assert.ok(
            seiten.some((r) => `/api/projekt${r.pfad}` === m[1]),
            m[1],
        );
    assert.doesNotThrow(() => new Script(js.inhalt));
    assert.doesNotMatch(js.inhalt, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
    for (const s of [html, css, js]) assert.ok(s.inhalt.length < 64_000);
});
