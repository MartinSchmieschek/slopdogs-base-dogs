/**
 * Das Plugin `projekt` als Ganzes auf einem nachgebauten Host: Speicher und Kennel-Auskunft vom Server, sonst nichts.
 * - ohne Speicher oder ohne das Recht `kennels` gibt es keine Projekte, aber auch keinen Absturz;
 * - der Umzug aus den frueheren Tabellen: jede Zeile kommt an, jedes Projekt genau einmal, ein hier geloeschtes kommt nicht zurueck,
 *   ein gescheitertes versucht der naechste Start, und niemand sieht vorher eine leere Liste.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROJEKT_PLUGIN, type ProjektPluginHost, type ProjektPluginInstanz } from '@martinschmieschek/slopdogs-dogs-projekt';
import { PluginProjektStore } from '../packages/dogs-projekt/dist/Projekt/ablage/PluginProjektStore';
import type { IPluginKennels, ProjektAltbestand, ProjektLaufUmgebung } from '../packages/dogs-projekt/dist/Projekt/host';
import { Geburten, RamSpeicher, kennelKopf } from './support/projektWelt';

const O = 'nutzer-o';

class Kennels extends Geburten implements IPluginKennels {
    readonly da = new Map<string, string>();

    async kopf(id: string) {
        const ownerId = this.da.get(id);
        return ownerId ? kennelKopf(id, { ownerId, dogIds: ['base:ProjektDog'] }) : null;
    }
    async inHand(nutzerId: string) {
        return [...this.da].filter(([, o]) => o === nutzerId).map(([id]) => id);
    }
    async vorhanden(ids: readonly string[]) {
        return new Set(ids.filter((id) => this.da.has(id)));
    }
    async vergissErgebnisse() {}
    async pruefeEigenlauf() {
        return { ok: true as const };
    }
    async laufeAlsBesitzer() {
        return { ok: true as const };
    }
}

/** Zeilen, wie die Tabellen sie hatten: ohne die Felder der Worker. */
function alt(pid: string, titel: string) {
    const knoten = (nr: number, elternNr: number | null, text: string) => ({
        pid,
        nr,
        elternNr,
        art: 'aufgabe',
        titel: `K${nr}`,
        kurz: 'kurz',
        text,
        status: nr === 3 ? 'verworfen' : 'geplant',
        wartetAuf: nr === 3 ? '' : 'mensch',
        ver: nr,
        geprueftVer: null,
        freigabeVer: null,
        freigabeVon: null,
        nimmtVon: null,
        nimmtSeit: null,
        vonArt: 'agent',
        von: O,
        angelegtAm: 1000 + nr,
        geaendertAm: 2000 + nr,
    });
    const ereignis = (nr: number, knotenNr: number) => ({
        pid,
        nr,
        knotenNr,
        art: knotenNr ? 'angelegt' : 'bindung',
        vonArt: 'nutzer',
        von: O,
        am: 3000 + nr,
        statusVon: null,
        statusNach: null,
        knotenVer: 1,
        kurz: `e${nr}`,
        text: nr === 2 ? 'B'.repeat(20_000) : null,
        versionen: nr === 3 ? '[{"lineageId":"a","versionId":"b"}]' : null,
        wartetAuf: '',
    });
    return {
        kopf: { pid, titel, besitzerId: O, einstellung: '{}', knotenNr: 3, ereignisNr: 4, angelegtAm: 1, geaendertAm: 9 },
        knoten: [knoten(1, null, 'Ziel'), knoten(2, 1, 'ü'.repeat(20_000)), knoten(3, 1, '')],
        ereignisse: [ereignis(1, 1), ereignis(2, 2), ereignis(3, 3), ereignis(4, 0)],
        zugaenge: [
            {
                pid,
                kennelId: `k-${pid}`,
                art: 'voll',
                geburt: 'g1',
                gebundenVon: O,
                gebundenAls: 'besitzer',
                arten: null,
                gemeldetBis: 0,
                sperreBis: 0,
                fehlerFolge: 0,
                letzterLaufAm: null,
                angelegtAm: 5,
            },
        ],
    };
}

class Tabellen implements ProjektAltbestand {
    readonly kaputt = new Set<string>();
    gelesen = 0;
    constructor(private readonly projekte: ReturnType<typeof alt>[]) {}

    async liste() {
        return this.projekte.map((p) => p.kopf.pid);
    }
    async lies(pid: string) {
        this.gelesen++;
        await new Promise((r) => setTimeout(r, 2));
        if (this.kaputt.has(pid)) throw new Error('Zeile unlesbar');
        return this.projekte.find((p) => p.kopf.pid === pid) ?? null;
    }
}

function starte(teile: Partial<ProjektPluginHost>): { instanz: ProjektPluginInstanz; log: string[] } {
    const log: string[] = [];
    return { instanz: PROJEKT_PLUGIN.erzeuge({ log: (_stufe, text) => log.push(text), ...teile }), log };
}

async function rufe(instanz: ProjektPluginInstanz, methode: string, pfad: string, pid = '', body: unknown = {}) {
    const route = instanz.routen!.find((r) => r.methode === methode && r.pfad === pfad)!;
    return route.behandle({
        params: { pid },
        query: {},
        body,
        nutzerId: O,
        roh: null,
        kopf: () => undefined,
        signal: new AbortController().signal,
    });
}

const titel = async (instanz: ProjektPluginInstanz): Promise<string[]> =>
    ((await rufe(instanz, 'GET', '')).json as { titel: string }[]).map((p) => p.titel).sort();

const umgebung = (kennelId: string): ProjektLaufUmgebung => ({
    kennelId,
    versionId: kennelId,
    nutzerId: O,
    superUser: false,
    weg: 'mcp',
    anfrageBody: true,
    projektVorgabe: null,
    shellKennel: null,
    kopfVersion: true,
    laufEnde: new AbortController().signal,
});

test('ohne Speicher oder ohne das Recht kennels: keine Projekte, aber System-Kennel und klare Antwort', async () => {
    const speicher = new RamSpeicher();
    for (const teile of [{}, { transaktionsSpeicher: () => speicher }, { kennels: new Kennels() }]) {
        const { instanz, log } = starte(teile);
        assert.equal(instanz.projektLauf, undefined);
        assert.equal((await rufe(instanz, 'GET', '')).status, 404);
        assert.ok(instanz.systemKennel);
        assert.equal(log.length, 1);
    }
});

test('anlegen, binden, im Lauf schreiben — und nach einem Neustart ist alles da', async () => {
    const speicher = new RamSpeicher();
    const kennels = new Kennels();
    kennels.da.set('mein', O);
    const erste = starte({ transaktionsSpeicher: () => speicher, kennels }).instanz;
    await erste.start!();
    const { pid } = (await rufe(erste, 'POST', '', '', { titel: 'Board' })).json as { pid: string };
    assert.equal((await rufe(erste, 'POST', '/:pid/bindungen', pid, { kennel: 'mein', art: 'voll' })).status, 200);
    const lauf = await erste.projektLauf!(umgebung('mein')).projekt();
    assert.equal(lauf?.projekt, pid);
    const neu = await lauf!.handle({ op: 'anlegen', art: 'frage', titel: 'Wie lang?' });
    assert.ok(neu.ok, JSON.stringify(neu));
    await erste.schliesse!();

    const zweite = starte({ transaktionsSpeicher: () => speicher, kennels }).instanz;
    assert.deepEqual(await titel(zweite), ['Board']);
    assert.equal((await zweite.projektLauf!(umgebung('mein')).projekt())?.projekt, pid);
    await zweite.schliesse!();
});

test('Umzug: jede Zeile kommt an, die neuen Felder sind gesetzt', async () => {
    const speicher = new RamSpeicher();
    const quelle = alt('aaaaaaaaaaaa', 'Alt');
    const { instanz } = starte({ transaktionsSpeicher: () => speicher, kennels: new Kennels(), altbestand: new Tabellen([quelle]) });
    // Ohne start(): schon die erste Anfrage wartet auf den Umzug.
    assert.deepEqual(await titel(instanz), ['Alt']);
    const store = new PluginProjektStore(speicher);
    const pid = quelle.kopf.pid;
    assert.deepEqual(await store.kopf(pid), quelle.kopf);
    assert.deepEqual(
        await store.knoten(pid, [1, 2, 3], true),
        quelle.knoten.map((k) => ({ ...k, stufe: null, braucht: null, fuer: null, variante: false })),
    );
    const ereignisse = await store.ereignisse(pid, { grenze: 50, mitText: true });
    assert.deepEqual(
        [...ereignisse].reverse(),
        quelle.ereignisse.map((e) => ({ ...e, modell: null })),
    );
    assert.deepEqual(await store.zugaenge(pid), quelle.zugaenge);
    assert.deepEqual(await store.zugaengeVonKennel('k-aaaaaaaaaaaa'), quelle.zugaenge);
});

test('Umzug: genau einmal — Geloeschtes kommt nicht zurueck, Gescheitertes versucht der naechste Start', async () => {
    const speicher = new RamSpeicher();
    const tabellen = new Tabellen([alt('aaaaaaaaaaaa', 'Eins'), alt('bbbbbbbbbbbb', 'Zwei'), alt('cccccccccccc', 'Drei')]);
    tabellen.kaputt.add('bbbbbbbbbbbb');
    const neustart = () => starte({ transaktionsSpeicher: () => speicher, kennels: new Kennels(), altbestand: tabellen });

    const erste = neustart();
    // Zwei Anfragen zugleich: ein Umzug.
    assert.deepEqual(await Promise.all([titel(erste.instanz), titel(erste.instanz)]), [
        ['Drei', 'Eins'],
        ['Drei', 'Eins'],
    ]);
    assert.equal(tabellen.gelesen, 3);
    assert.ok(erste.log.some((t) => t.includes('bbbbbbbbbbbb') && !t.includes('unlesbar')));
    assert.equal((await rufe(erste.instanz, 'DELETE', '/:pid', 'aaaaaaaaaaaa', { titel: 'Eins' })).status, 200);

    tabellen.kaputt.clear();
    assert.deepEqual(await titel(neustart().instanz), ['Drei', 'Zwei']);
    const gelesen = tabellen.gelesen;
    assert.deepEqual(await titel(neustart().instanz), ['Drei', 'Zwei']);
    assert.equal(tabellen.gelesen, gelesen, 'nach dem Umzug liest niemand mehr die Tabellen');
});

test('Umzug: fehlt eine Nummer, zieht das Projekt nicht um (mit Warnung), statt Eintraege still zu verlieren', async () => {
    const speicher = new RamSpeicher();
    const ganz = alt('aaaaaaaaaaaa', 'Ganz');
    const ohneKnoten = alt('bbbbbbbbbbbb', 'Knoten fehlt');
    const ohneEreignis = alt('cccccccccccc', 'Ereignis fehlt');
    const tabellen = new Tabellen([
        ganz,
        { ...ohneKnoten, knoten: ohneKnoten.knoten.filter((k) => k.nr !== 2) },
        { ...ohneEreignis, ereignisse: ohneEreignis.ereignisse.slice(1) },
    ]);
    const { instanz, log } = starte({ transaktionsSpeicher: () => speicher, kennels: new Kennels(), altbestand: tabellen });
    assert.deepEqual(await titel(instanz), ['Ganz']);
    for (const pid of ['bbbbbbbbbbbb', 'cccccccccccc']) assert.ok(log.some((t) => t.includes(pid)));
});

test('Umzug: zwei Prozesse zugleich — was der schnellere schon geaendert oder geloescht hat, bleibt so', async () => {
    const speicher = new RamSpeicher();
    const tabellen = (bremse: number) => {
        const t = new Tabellen([alt('aaaaaaaaaaaa', 'Eins'), alt('bbbbbbbbbbbb', 'Zwei'), alt('cccccccccccc', 'Drei')]);
        const lies = t.lies.bind(t);
        t.lies = async (pid) => {
            const gelesen = await lies(pid);
            await new Promise((r) => setTimeout(r, bremse));
            return gelesen;
        };
        return t;
    };
    const prozess = (bremse: number) =>
        starte({ transaktionsSpeicher: () => speicher, kennels: new Kennels(), altbestand: tabellen(bremse) }).instanz;
    const [schnell, langsam] = [prozess(0), prozess(60)];
    const aendern = async () => {
        assert.equal((await rufe(schnell, 'PUT', '/:pid', 'aaaaaaaaaaaa', { titel: 'Umbenannt' })).status, 200);
        assert.equal((await rufe(schnell, 'DELETE', '/:pid', 'bbbbbbbbbbbb', { titel: 'Zwei' })).status, 200);
    };
    await Promise.all([titel(langsam), aendern()]);
    assert.deepEqual(await titel(schnell), ['Drei', 'Umbenannt']);
    assert.deepEqual(await titel(langsam), ['Drei', 'Umbenannt']);
});

test('Umzug: Abbruch gleich nach dem Uebernehmen — das Projekt gilt als umgezogen, geloescht bleibt geloescht', async () => {
    const speicher = new RamSpeicher();
    const tabellen = new Tabellen([alt('aaaaaaaaaaaa', 'Eins'), alt('bbbbbbbbbbbb', 'Zwei')]);
    // Der Prozess stirbt, ehe der ganze Umzug als fertig gilt.
    tabellen.kaputt.add('bbbbbbbbbbbb');
    const starten = () => starte({ transaktionsSpeicher: () => speicher, kennels: new Kennels(), altbestand: tabellen }).instanz;
    assert.deepEqual(await titel(starten()), ['Eins']);
    assert.equal(await speicher.get('umzug:aaaaaaaaaaaa'), true);
    assert.equal((await speicher.get('umzug:bbbbbbbbbbbb')) ?? null, null, 'der naechste Start muss nicht warten');
});

test('Umzug: wer seine Reservierung verloren hat, schreibt nichts mehr', async () => {
    const speicher = new RamSpeicher();
    let uhr = 1000;
    const store = new PluginProjektStore(speicher, () => uhr);
    const pid = 'aaaaaaaaaaaa';
    const abzug = () => alt(pid, 'Alt') as never;
    assert.equal(await store.reserviere(pid, 'a', 100), 'meins');
    assert.equal(await store.reserviere(pid, 'b', 100), 'besetzt');
    uhr += 100;
    assert.equal(await store.reserviere(pid, 'b', 100), 'meins');
    assert.equal(await store.uebernehme(pid, abzug(), 'a', 100), false);
    await store.gibFrei(pid, 'a');
    assert.equal(await store.kopf(pid), null);
    assert.equal(await store.uebernehme(pid, abzug(), 'b', 100), true);
    assert.equal(await store.loesche(pid), true);
    assert.equal(await store.uebernehme(pid, abzug(), 'b', 100), false);
    assert.equal(await store.reserviere(pid, 'c', 100), 'fertig');
    assert.equal(await store.kopf(pid), null);
});
