/**
 * Unit-Test (0.13.0 Projekt-Dog, Nira-Pruefung 19.12.): Bindungen gegen Wettlauf und Lesefehler — echte ProjektDienst,
 * PluginProjektStore, ProjektRollen und ProjektLauscherLauf auf einem Speicher im RAM; die Kennel-Welt ist ersetzt.
 *
 * - N1 umgedreht (F2): neu binden nur fuer tote Bindungen — eine lebende Besitzer-Bindung bleibt (konflikt), die Rolle
 *   Dritter bleibt; eine tote laesst sich neu binden.
 * - N2 umgedreht (F1): bindet der Besitzer des fremden Projekts zwischen Beurteilung und Loeschen neu, bleibt seine
 *   Bindung und Binden des Dritten endet mit konflikt; ohne Wettlauf faellt die tote Bindung, das Ereignis dort nennt
 *   niemanden (`von` leer). loeseWenn loescht nur die beurteilte Zeile.
 * - Lesefehler (F1): wirft die Kennel-Welt, bricht Binden ab und loescht nichts; die echte ProjektKennelWelt unterscheidet
 *   „fehlt“ (getVersionHead null) von einem Lesefehler (getById scheitert an einem eben gefundenen Kopf → wirft).
 * - Lauscher (F6): ein Lauscher-Kennel mit Editoren laeuft nicht (grund `editoren`), auch nicht ueber `pruefe`.
 * - Projektliste: `tot` zaehlt einen geloeschten Kennel (KennelKopf, ohne Kennel-Lesen); scheitert der Blick in KennelKopf,
 *   zaehlt nur der Geburtsstempel und die Liste kommt trotzdem.
 */

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import type { ProjektVerwaltungsErgebnis } from '../packages/dogs-projekt/dist/Projekt/typen';
import type { IProjektStore } from '../packages/dogs-projekt/dist/Projekt/ablage/IProjektStore';
import { Geburten, RamSpeicher, kennelKopf, projektAblage } from './support/projektWelt';
import { ProjektDienst, type ProjektKennelVerzeichnis } from '../packages/dogs-projekt/dist/Projekt/kern/ProjektDienst';
import { ProjektLauscherLauf } from '../packages/dogs-projekt/dist/Projekt/kern/ProjektLauscherLauf';
import type { PluginKennelKopf } from '../packages/dogs-projekt/dist/Projekt/host';
import { ProjektRollen } from '../packages/dogs-projekt/dist/Projekt/kern/ProjektRollen';

/** Ein Kennel der Ersatz-Welt: Besitzer und Editoren (privat, nicht eingefroren, vom Besitzer bestaetigt). */
interface Kennel {
    readonly ownerId: string;
    readonly editors: readonly string[];
}

/** Der Server konnte einen Kennel nicht lesen. */
class ProjektKennelLesefehler extends Error {}

/** Die ersetzte Kennel-Welt: Kopf aus der Map, Geburt aus der echten Ablage; Haken fuer Wettlauf und Lesefehler. */
class Welt extends Geburten implements ProjektKennelVerzeichnis {
    readonly kennels = new Map<string, Kennel>();
    /** Laeuft einmal beim naechsten Lesen der Geburt (Wettlauf zwischen Beurteilung und Loeschen). */
    geburtHaken: (() => Promise<void>) | null = null;
    /** Kennel → so viele Lesungen gelingen noch, danach wirft `kopf` (Lesefehler). */
    readonly kaputtNach = new Map<string, number>();

    async kopf(id: string): Promise<PluginKennelKopf | null> {
        const rest = this.kaputtNach.get(id);
        if (rest !== undefined) {
            if (rest <= 0) throw new ProjektKennelLesefehler();
            this.kaputtNach.set(id, rest - 1);
        }
        const k = this.kennels.get(id);
        return k ? kennelKopf(id, k) : null;
    }

    override async geburt(id: string): Promise<string | null> {
        const haken = this.geburtHaken;
        if (haken) {
            this.geburtHaken = null;
            await haken();
        }
        return super.geburt(id);
    }

    async inHand(nutzerId: string): Promise<readonly string[]> {
        return [...this.kennels].filter(([, k]) => k.ownerId === nutzerId || k.editors.includes(nutzerId)).map(([id]) => id);
    }

    /** Index-Tabelle gestoert: `vorhanden` wirft. */
    vorhandenKaputt = false;

    /** Wie KennelKopf: welche Lineages es gibt — ohne den Kopf zu lesen (auch ein „unlesbarer“ Kennel ist vorhanden). */
    async vorhanden(ids: readonly string[]): Promise<ReadonlySet<string>> {
        if (this.vorhandenKaputt) throw new Error('KennelKopf gestoert');
        return new Set(ids.filter((id) => this.kennels.has(id)));
    }

    /** Wie KennelController.create: neuer Geburtsstempel, dann der Kennel. */
    async anlegen(id: string, k: Kennel): Promise<void> {
        await this.neueGeburt(id);
        this.kennels.set(id, k);
    }
}

const speicher = new RamSpeicher();
let store: IProjektStore;
let welt: Welt;
let dienst: ProjektDienst;
let laufend = 0;

before(() => {
    store = projektAblage(speicher);
    welt = new Welt();
    dienst = new ProjektDienst({ store, kennels: welt });
});

/** Eine eindeutige ID je Test (Kennels und Nutzer teilen sich die Datenbank). */
function id(name: string): string {
    return `${name}-${++laufend}`;
}

function daten<T>(r: ProjektVerwaltungsErgebnis<T>, was: string): T {
    if (!r.ok) assert.fail(`${was}: ${r.fehler} ${r.text}`);
    return r.daten;
}

async function projekt(besitzer: string, titel: string): Promise<string> {
    return daten(await dienst.anlegen(besitzer, { titel }), `anlegen ${titel}`).pid;
}

async function rolleVon(pid: string, nutzer: string): Promise<string> {
    const kopf = (await store.kopf(pid))!;
    return new ProjektRollen(welt, kopf.besitzerId, await store.zugaenge(pid)).projektRolle(nutzer);
}

/** Ein Lauscher-Lauf auf der Ersatz-Welt; der Server laesst nur Kennels ohne Editoren als ihren Besitzer laufen. */
function lauscher(): ProjektLauscherLauf {
    return new ProjektLauscherLauf({
        store,
        kennels: {
            kopf: (k) => welt.kopf(k),
            geburt: (k) => welt.geburt(k),
            pruefeEigenlauf: async (k) => (welt.kennels.get(k)?.editors.length ? { ok: false, grund: 'editoren' } : { ok: true }),
            laufeAlsBesitzer: async () => ({ ok: true }),
        },
    });
}

test('N1 umgedreht: neu binden einer lebenden Bindung → konflikt, Binder und Rolle Dritter bleiben; tote Bindung → neu gebunden', async () => {
    const P = id('p'),
        E = id('e'),
        X = id('x');
    const pid = await projekt(P, 'N1');
    const k1 = id('n1-k1'),
        k2 = id('n1-k2'),
        kl = id('n1-kl');
    await welt.anlegen(k1, { ownerId: P, editors: [E] });
    await welt.anlegen(k2, { ownerId: P, editors: [E, X] });
    await welt.anlegen(kl, { ownerId: P, editors: [] });
    daten(await dienst.binden(P, pid, { kennel: k1, art: 'voll' }), 'k1');
    daten(await dienst.binden(P, pid, { kennel: k2, art: 'gemini' }), 'k2');
    daten(await dienst.binden(P, pid, { kennel: kl, art: 'lauscher' }), 'kl');
    assert.equal(await rolleVon(pid, X), 'editor', 'X ist vorher Editor ueber k2');
    const l = lauscher();
    assert.deepEqual(await l.pruefe((await store.zugang(pid, kl))!), { ok: true, ausfuehrender: P });

    const stand = (await store.kopf(pid))!.ereignisNr;
    const r = await dienst.neuBinden(E, pid, k2);
    assert.equal(r.ok, false);
    assert.ok(!r.ok && r.fehler === 'konflikt' && r.text === 'This binding is alive.', JSON.stringify(r));
    assert.equal((await store.zugang(pid, k2))!.gebundenVon, P, 'Binder gewechselt');
    assert.equal(await rolleVon(pid, X), 'editor', 'X hat seine Rolle verloren');
    assert.equal((await store.kopf(pid))!.ereignisNr, stand, 'abgelehnt, aber ein Ereignis geschrieben');
    // Auch der Projekt-Besitzer bindet eine lebende Bindung nicht neu.
    const rp = await dienst.neuBinden(P, pid, kl);
    assert.ok(!rp.ok && rp.fehler === 'konflikt', JSON.stringify(rp));
    assert.deepEqual(await l.pruefe((await store.zugang(pid, kl))!), { ok: true, ausfuehrender: P }, 'Lauscher steht');

    // Tot (Kennel neu angelegt): neu binden geht, die Bindung lebt danach.
    await welt.anlegen(k1, { ownerId: P, editors: [E] });
    const vorher = await new ProjektRollen(welt, P, await store.zugaenge(pid)).lebt((await store.zugang(pid, k1))!);
    assert.ok(!vorher.lebt && vorher.grund === 'neu_angelegt', JSON.stringify(vorher));
    const neu = daten(await dienst.neuBinden(P, pid, k1), 'tote Bindung neu binden');
    assert.ok(neu.bindungen.find((b) => b.kennel === k1)?.lebt, JSON.stringify(neu.bindungen));
});

test('F6: Lauscher-Kennel mit Editor → kein Lauf (editoren), auch wenn der Besitzer selbst gebunden hat', async () => {
    const P = id('p'),
        E = id('e');
    const pid = await projekt(P, 'Lauscher mit Editor');
    const kl = id('f6-kl');
    await welt.anlegen(kl, { ownerId: P, editors: [E] });
    daten(await dienst.binden(P, pid, { kennel: kl, art: 'lauscher' }), 'kl');
    const pruefung = await lauscher().pruefe((await store.zugang(pid, kl))!);
    assert.deepEqual(pruefung, { ok: false, grund: 'editoren' });
});

test('N2 umgedreht: Wettlauf — der fremde Besitzer bindet zwischen Beurteilung und Loeschen neu → seine Bindung bleibt, Binden → konflikt', async () => {
    const O = id('o'),
        Q = id('q'),
        E = id('e');
    const px = await projekt(Q, 'PX');
    const pe = await projekt(E, 'PE');
    const k = id('n2-k');
    await welt.anlegen(k, { ownerId: O, editors: [Q, E] });
    daten(await dienst.binden(Q, px, { kennel: k, art: 'voll' }), 'Q bindet');
    // Neu angelegt (gleicher Besitzer): die Bindung in PX ist tot.
    await welt.anlegen(k, { ownerId: O, editors: [Q, E] });
    const alt = (await store.zugang(px, k))!;
    const stand = (await store.kopf(px))!.ereignisNr;

    const q: { ergebnis?: ProjektVerwaltungsErgebnis<unknown> } = {};
    welt.geburtHaken = async () => {
        q.ergebnis = await dienst.neuBinden(Q, px, k);
    };
    const r = await dienst.binden(E, pe, { kennel: k, art: 'voll' });
    assert.ok(q.ergebnis?.ok, `Q bindet neu: ${JSON.stringify(q.ergebnis)}`);
    assert.ok(!r.ok && r.fehler === 'konflikt', `E bindet: ${JSON.stringify(r)}`);
    const inPx = await store.zugang(px, k);
    assert.ok(inPx && inPx.gebundenVon === Q && inPx.geburt !== alt.geburt, `Bindung in PX: ${JSON.stringify(inPx)}`);
    assert.equal(await store.zugang(pe, k), null, 'E hat gebunden');
    const verlauf = await store.ereignisse(px, { grenze: 10 });
    assert.ok(!verlauf.some((e) => e.kurz.startsWith('Dead binding removed')), 'Ereignis „Dead binding removed“ ohne Loeschen');
    assert.equal((await store.kopf(px))!.ereignisNr, stand + 1, 'nur das Ereignis des Neu-Bindens');
});

test('F1: tote fremde Bindung ohne Wettlauf faellt — Ereignis dort ohne Ausloesenden; loeseWenn trifft nur die beurteilte Zeile', async () => {
    const O = id('o'),
        Q = id('q'),
        E = id('e');
    const px = await projekt(Q, 'PX tot');
    const pe = await projekt(E, 'PE');
    const k = id('f1-k');
    await welt.anlegen(k, { ownerId: O, editors: [Q, E] });
    daten(await dienst.binden(Q, px, { kennel: k, art: 'voll' }), 'Q bindet');
    const zeile = (await store.zugang(px, k))!;

    // loeseWenn direkt: andere Geburt oder anderer Binder → nichts geloescht, kein Ereignis.
    const stand = (await store.kopf(px))!.ereignisNr;
    const ereignis = { art: 'bindung', vonArt: 'nutzer', von: '', kurz: 'probe' };
    assert.equal(await store.loeseWenn(px, k, { art: zeile.art, geburt: 'anders', gebundenVon: zeile.gebundenVon }, ereignis), false);
    assert.equal(await store.loeseWenn(px, k, { art: zeile.art, geburt: zeile.geburt, gebundenVon: E }, ereignis), false);
    assert.equal(await store.loeseWenn(px, k, { art: 'lesen', geburt: zeile.geburt, gebundenVon: zeile.gebundenVon }, ereignis), false);
    assert.ok(await store.zugang(px, k), 'Zeile weg');
    assert.equal((await store.kopf(px))!.ereignisNr, stand, 'Ereignis ohne Loeschen');

    // Q verliert das Recht: tot (binder_ohne_recht) → E bindet, die Zeile in PX faellt.
    welt.kennels.set(k, { ownerId: O, editors: [E] });
    daten(await dienst.binden(E, pe, { kennel: k, art: 'voll' }), 'E bindet');
    assert.equal(await store.zugang(px, k), null, 'tote Bindung in PX steht noch');
    const [e] = await store.ereignisse(px, { grenze: 1 });
    assert.ok(e.art === 'bindung' && e.kurz === 'Dead binding removed (voll)', `${e.art} ${e.kurz}`);
    assert.equal(e.von, '', 'der Ausloesende steht im fremden Projekt');
});

test('F1: Lesefehler beim Beurteilen → Binden bricht ab, die fremde Bindung bleibt', async () => {
    const O = id('o'),
        Q = id('q'),
        E = id('e');
    const px = await projekt(Q, 'PX lesefehler');
    const pe = await projekt(E, 'PE');
    const k = id('lf-k');
    await welt.anlegen(k, { ownerId: O, editors: [Q, E] });
    daten(await dienst.binden(Q, px, { kennel: k, art: 'voll' }), 'Q bindet');
    const vorher = await store.zugang(px, k);
    const stand = (await store.kopf(px))!.ereignisNr;
    // Die erste Lesung (kennelZumBinden) gelingt; erst die Beurteilung der fremden Bindung scheitert.
    welt.kaputtNach.set(k, 1);
    await assert.rejects(dienst.binden(E, pe, { kennel: k, art: 'voll' }), ProjektKennelLesefehler);
    welt.kaputtNach.delete(k);
    assert.deepEqual(await store.zugang(px, k), vorher, 'fremde Bindung veraendert');
    assert.equal((await store.kopf(px))!.ereignisNr, stand, 'Ereignis im fremden Projekt');
    assert.equal(await store.zugang(pe, k), null);
});

test('F1: Lesefehler beim Loesen → der Projekt-Besitzer entfernt trotzdem, ein Editor nicht', async () => {
    const O = id('o'),
        E = id('e');
    const pid = await projekt(O, 'Loesen lesefehler');
    const k1 = id('ll-k1'),
        k2 = id('ll-k2');
    await welt.anlegen(k1, { ownerId: O, editors: [E] });
    await welt.anlegen(k2, { ownerId: O, editors: [E] });
    daten(await dienst.binden(O, pid, { kennel: k1, art: 'voll' }), 'O bindet k1');
    daten(await dienst.binden(O, pid, { kennel: k2, art: 'lesen' }), 'O bindet k2');
    // Ein Editor (Rolle ueber k1) entfernt k2 bei einem Lesefehler nicht: Abbruch, die Bindung bleibt.
    welt.kaputtNach.set(k2, 0);
    await assert.rejects(dienst.loesen(E, pid, k2), ProjektKennelLesefehler);
    assert.notEqual(await store.zugang(pid, k2), null, 'Editor hat trotz Lesefehler entfernt');
    // Der Besitzer entfernt; die Sicht danach darf am selben Lesefehler scheitern, die Bindung ist trotzdem weg.
    await dienst.loesen(O, pid, k2).catch((err: unknown) => assert.ok(err instanceof ProjektKennelLesefehler));
    welt.kaputtNach.delete(k2);
    assert.equal(await store.zugang(pid, k2), null, 'Besitzer konnte nicht entfernen');
});

test('Projektliste nur aus den Projekt-Tabellen: geloeschter, unlesbarer und gesunder Kennel (tot=1); Sicht je Bindung lebt/tot/unbekannt', async () => {
    const O = id('o'),
        E = id('e');
    const p1 = await projekt(O, 'Liste mit Bindungen');
    const p2 = await projekt(O, 'Liste ohne Bindung');
    const gesund = id('li-gesund'),
        weg = id('li-weg'),
        kaputt = id('li-kaputt');
    await welt.anlegen(gesund, { ownerId: O, editors: [E] });
    await welt.anlegen(weg, { ownerId: O, editors: [] });
    await welt.anlegen(kaputt, { ownerId: O, editors: [] });
    daten(await dienst.binden(O, p1, { kennel: gesund, art: 'voll' }), 'gesund');
    daten(await dienst.binden(O, p1, { kennel: weg, art: 'lesen' }), 'weg');
    daten(await dienst.binden(O, p1, { kennel: kaputt, art: 'gemini' }), 'kaputt');
    welt.kennels.delete(weg);

    // Waehrend der Liste ist JEDER Kennel unlesbar: die Liste liest keinen Kennel, sie kommt trotzdem vollstaendig.
    for (const k of [gesund, weg, kaputt]) welt.kaputtNach.set(k, 0);
    try {
        const liste = daten(await dienst.liste(O), 'Liste des Besitzers');
        const e1 = liste.find((e) => e.pid === p1);
        const e2 = liste.find((e) => e.pid === p2);
        // Der geloeschte Kennel zaehlt als tot (KennelKopf), der unlesbare nicht — die Liste liest ihn ja nicht.
        assert.deepEqual(e1 && { rolle: e1.rolle, bindungen: e1.bindungen, tot: e1.tot }, { rolle: 'besitzer', bindungen: 3, tot: 1 });
        assert.deepEqual(e2 && { rolle: e2.rolle, bindungen: e2.bindungen, tot: e2.tot }, { rolle: 'besitzer', bindungen: 0, tot: 0 });
        // KennelKopf gestoert: nur dieser Teil von `tot` faellt weg, die Liste kommt.
        welt.vorhandenKaputt = true;
        try {
            const ohneIndex = daten(await dienst.liste(O), 'Liste ohne KennelKopf').find((e) => e.pid === p1);
            assert.deepEqual(ohneIndex && { bindungen: ohneIndex.bindungen, tot: ohneIndex.tot }, { bindungen: 3, tot: 0 });
        } finally {
            welt.vorhandenKaputt = false;
        }
        // Der Editor findet das Projekt ueber den gesunden Kennel (Index-Tabellen, kein Lesen).
        const listeE = daten(await dienst.liste(E), 'Liste des Editors');
        assert.deepEqual(
            listeE.map((e) => [e.pid, e.rolle]),
            [[p1, 'editor']],
        );
    } finally {
        welt.kaputtNach.delete(gesund);
        welt.kaputtNach.delete(weg);
    }

    // Sicht: nur `kaputt` bleibt unlesbar → genau diese Bindung `unbekannt`, die geloeschte tot, die gesunde lebt.
    const sicht = daten(await dienst.sicht(O, p1), 'Sicht');
    const zustand = Object.fromEntries(sicht.bindungen.map((b) => [b.kennel, [b.lebt, b.grund]]));
    assert.deepEqual(zustand, { [gesund]: [true, null], [weg]: [false, 'kennel_fehlt'], [kaputt]: [false, 'unbekannt'] });
    welt.kaputtNach.delete(kaputt);
    // Unbekannt ist nicht tot: die Bindung bleibt, nichts geloescht.
    assert.notEqual(await store.zugang(p1, kaputt), null);
});

test('F1: Lesefehler im Lauf und im Lauscher → Abbruch (wirft), nie „tot“; die Bindungen bleiben', async () => {
    const P = id('p');
    const pid = await projekt(P, 'Lesefehler Lauf');
    const kv = id('lf-voll'),
        kl = id('lf-lauscher');
    await welt.anlegen(kv, { ownerId: P, editors: [] });
    await welt.anlegen(kl, { ownerId: P, editors: [] });
    daten(await dienst.binden(P, pid, { kennel: kv, art: 'voll' }), 'kv');
    daten(await dienst.binden(P, pid, { kennel: kl, art: 'lauscher' }), 'kl');
    const ctx = {
        kennelId: kv,
        versionId: kv,
        nutzerId: P,
        superUser: false,
        weg: 'mcp',
        anfrageBody: true,
        projektVorgabe: null,
        shellKennel: null,
        // Zaehlen fuer Projekte nicht mehr (P1 rechnet der Dienst aus der ACL des Kennels); nur der Typ verlangt sie noch.
        kopfVersion: true,
        laufEnde: new AbortController().signal,
    } as unknown as Parameters<ProjektDienst['laufAnbieter']>[0];
    const zugangL = (await store.zugang(pid, kl))!;
    welt.kaputtNach.set(kv, 0);
    welt.kaputtNach.set(kl, 0);
    try {
        await assert.rejects(dienst.laufAnbieter(ctx).projekt({ dog: 'ProjektDog', klasse: null } as never), ProjektKennelLesefehler);
        await assert.rejects(dienst.laufAnbieter(ctx).luecke({ dog: 'ProjektDog', klasse: null } as never), ProjektKennelLesefehler);
        await assert.rejects(lauscher().pruefe(zugangL), ProjektKennelLesefehler);
    } finally {
        welt.kaputtNach.delete(kv);
        welt.kaputtNach.delete(kl);
    }
    assert.equal((await store.zugaenge(pid)).length, 2, 'eine Bindung ist weg');
    const lauf = await dienst.laufAnbieter(ctx).projekt({ dog: 'ProjektDog', klasse: null } as never);
    assert.equal(lauf?.projekt, pid, 'nach dem Lesefehler wieder da');
});
