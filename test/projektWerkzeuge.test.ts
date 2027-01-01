/**
 * dogs-projekt 0.3.0, Werkzeuge des Plugins `projekt`: genau fuenf (kein Loeschen, keine Einstellung), nur mit Nutzer, die Nutzer-ID
 * kommt vom Aufrufer und nie aus den Argumenten, Pruefung der Form vor jedem Aufruf, keine Nutzer-IDs in den Antworten.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type IPluginProjekte, type ProjektPluginWerkzeugErgebnis } from '@martinschmieschek/slopdogs-dogs-projekt';
import { projektPluginTeile } from '../packages/dogs-projekt/dist/Projekt/plugin/plugin';

const SICHT = {
    pid: 'abc123def456',
    titel: 'P',
    besitzer: true,
    rolle: 'besitzer',
    einstellung: { binden: 'editor' },
    bindungen: [
        {
            kennel: 'k1',
            kennelName: 'K',
            art: 'voll',
            arten: null,
            gebundenVon: 'geheim-id',
            gebundenAls: 'besitzer',
            lebt: false,
            grund: 'kennel_fehlt',
        },
    ],
};

function aufbau(antwort: unknown = { ok: true, daten: SICHT }) {
    const aufrufe: unknown[][] = [];
    const projekte = Object.fromEntries(
        ['liste', 'anlegen', 'sicht', 'aendern', 'binden', 'neuBinden', 'loesen', 'loeschen'].map((m) => [
            m,
            async (...args: unknown[]) => {
                aufrufe.push([m, ...args]);
                return antwort;
            },
        ]),
    ) as unknown as IPluginProjekte;
    const werkzeuge = projektPluginTeile({ log: () => {}, projekte }).werkzeuge!;
    const rufe = (name: string, args: Record<string, unknown>, nutzerId: string | null = 'alice'): Promise<ProjektPluginWerkzeugErgebnis> =>
        werkzeuge.find((w) => w.name === name)!.behandle(args, { nutzerId });
    return { aufrufe, werkzeuge, rufe };
}

const GUELTIG: Record<string, Record<string, unknown>> = {
    projekt_liste: {},
    projekt_anlegen: { titel: 'T' },
    projekt_umbenennen: { pid: 'p1', titel: 'T' },
    projekt_binden: { pid: 'p1', kennel: 'k1' },
    projekt_loesen: { pid: 'p1', kennel: 'k1' },
};

test('genau fuenf Werkzeuge, keins loescht oder stellt ein', () => {
    const { werkzeuge } = aufbau();
    assert.deepEqual(
        werkzeuge.map((w) => w.name),
        Object.keys(GUELTIG),
    );
    for (const w of werkzeuge) {
        assert.equal(w.inputSchema.additionalProperties, false, w.name);
        assert.ok(!('einstellung' in (w.inputSchema.properties as object)), w.name);
    }
});

test('ohne Nutzer oder ohne host.projekte: Fehler, kein Aufruf', async () => {
    const { rufe, aufrufe } = aufbau();
    const ohne = projektPluginTeile({ log: () => {} }).werkzeuge!;
    for (const [name, args] of Object.entries(GUELTIG)) {
        const r = await rufe(name, args, null);
        assert.ok(!r.ok && r.fehler.startsWith('no_identity: '), name);
        const n = await ohne.find((w) => w.name === name)!.behandle(args, { nutzerId: 'alice' });
        assert.ok(!n.ok && n.fehler.startsWith('nicht_verfuegbar: '), name);
    }
    assert.deepEqual(aufrufe, []);
});

test('Aufrufe mit dem Nutzer des Aufrufers; fremde Felder wirken nicht', async () => {
    const { rufe, aufrufe } = aufbau();
    const mehr = { nutzerId: 'bob', einstellung: { schreiben: 'leser' }, loeschen: true };
    await rufe('projekt_liste', { pid: ' p1 ', ...mehr });
    await rufe('projekt_anlegen', { titel: ' Garten ', ...mehr });
    await rufe('projekt_umbenennen', { pid: 'p1', titel: 'Neu', ...mehr });
    await rufe('projekt_binden', { pid: 'p1', kennel: 'k1', ...mehr });
    await rufe('projekt_binden', { pid: 'p1', kennel: 'k1', art: 'lesen', nurEigenerPrivater: false });
    await rufe('projekt_binden', { pid: 'p1', kennel: 'k1', erneuern: true });
    await rufe('projekt_loesen', { pid: 'p1', kennel: 'k1', ...mehr });
    assert.deepEqual(aufrufe, [
        ['sicht', 'alice', 'p1'],
        ['anlegen', 'alice', { titel: 'Garten' }],
        ['aendern', 'alice', 'p1', { titel: 'Neu' }],
        ['binden', 'alice', 'p1', { kennel: 'k1', art: 'voll', nurEigenerPrivater: true }],
        ['binden', 'alice', 'p1', { kennel: 'k1', art: 'lesen', nurEigenerPrivater: true }],
        ['neuBinden', 'alice', 'p1', 'k1', { nurEigenerPrivater: true }],
        ['loesen', 'alice', 'p1', 'k1'],
    ]);
});

test('falsche Form: ungueltig, kein Aufruf', async () => {
    const { rufe, aufrufe } = aufbau();
    const faelle: [string, Record<string, unknown>][] = [
        ['projekt_liste', { pid: 7 }],
        ['projekt_anlegen', { titel: '  ' }],
        ['projekt_anlegen', { titel: 'x'.repeat(121) }],
        ['projekt_umbenennen', { pid: 'p1' }],
        ['projekt_umbenennen', { titel: 'T' }],
        ['projekt_binden', { pid: 'p1', kennel: 'k1', art: 'alles' }],
        ['projekt_binden', { pid: 'p1', erneuern: true }],
        ['projekt_loesen', { pid: 'x'.repeat(65), kennel: 'k1' }],
    ];
    for (const [name, args] of faelle) {
        const r = await rufe(name, args);
        assert.ok(!r.ok && r.fehler.startsWith('ungueltig: '), `${name} ${JSON.stringify(args)}`);
    }
    assert.deepEqual(aufrufe, []);
});

test('Antworten ohne Nutzer-IDs und Einstellungen; Fehler des Servers als code: text', async () => {
    const r = await aufbau().rufe('projekt_binden', { pid: 'p1', kennel: 'k1' });
    assert.ok(r.ok);
    assert.doesNotMatch(JSON.stringify(r), /geheim-id|gebunden|einstellung/);
    assert.match(JSON.stringify(r), /"lebt":false,"grund":"kennel_fehlt"/);
    const nein = await aufbau({ ok: false, fehler: 'keine_rechte', text: 'No.' }).rufe('projekt_loesen', { pid: 'p1', kennel: 'k1' });
    assert.deepEqual(nein, { ok: false, fehler: 'keine_rechte: No.' });
});
