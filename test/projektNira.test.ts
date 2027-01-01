/**
 * Unit-Test (0.13.0 Projekt-Dog, Nira-Pruefung 19.12.): die Laeufe N4 und N5 aus Niras Beleg, umgedreht — sie halten das
 * sichere Verhalten fest. Echt sind ProjektDienst, PluginProjektStore, ProjektRollen, ProjektRegeln und
 * ProjektUebergaenge; ersetzt sind die Kennel-Welt (Kopf, ACL, Bestaetigungen) und der Lauf-Kontext (weg, kopfVersion),
 * den sonst KennelRunHandler setzt. Ob der Aufrufer den Kennel in der Hand hat (P1), rechnet der Dienst aus der ACL der
 * Ersatz-Welt; die Herkunft der Dogs im Kennel zaehlt fuer Projekte nicht (der Lauf-Kontext kennt sie nicht mehr).
 * - N4 (F3): verworfene Eingaenge verbrauchen das Knoten-Budget nicht — nach mehr als 2000 Einwuerfen mit Sichtung legt
 *   der Besitzer weiter an; die 200 offenen Eingaenge bleiben gedeckelt. Die frueheren Runden legt der Test direkt in die
 *   Ablage (statt 2000 echter Laeufe), die letzte Runde laeuft echt ueber den Dienst.
 * - N5 (F5): der Projekt-Besitzer bekommt ueber den Kennel, den ein Editor gebunden hat, hoechstens die Rolle des
 *   Binders — unter P3 keine Worker-Op mit Mindestrolle besitzer; ueber seine eigene Bindung bleibt er besitzer.
 * - Freigaben statt Dog-Herkunft (19.12.): Editor und Besitzer schreiben ueber einen Kennel mit fremden Dogs und ohne
 *   Besitz-Bestaetigung; ein Leser am Kennel nur als Besucher (Einstellung + Freigabe am Kennel).
 */

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import type { IProjektLauf, ProjektLaufErgebnis } from '../packages/dogs-projekt/dist/Projekt/typen';
import type { IProjektStore } from '../packages/dogs-projekt/dist/Projekt/ablage/IProjektStore';
import { Geburten, RamSpeicher, kennelKopf, projektAblage, projektTabellen } from './support/projektWelt';
import { MAX_KNOTEN_JE_PROJEKT } from '../packages/dogs-projekt/dist/Projekt/ablage/IProjektStore';
import { ProjektDienst, type ProjektKennelVerzeichnis } from '../packages/dogs-projekt/dist/Projekt/kern/ProjektDienst';
import type { PluginKennelKopf } from '../packages/dogs-projekt/dist/Projekt/host';
import { MAX_OFFENE_EINGAENGE_JE_PROJEKT } from '../packages/dogs-projekt/dist/Projekt/kern/ProjektUebergaenge';
import type { ProjektLaufUmgebung } from '../packages/dogs-projekt/dist/Projekt/host';
import type { ProjektWeg } from '../packages/dogs-projekt/dist/Projekt/kern/projektTypen';

interface KennelFeld {
    readonly ownerId: string;
    readonly editors?: readonly string[];
    readonly visibility?: 'public' | 'private';
    /** besucherSchreibenVon am Kopf (Besucher-Schreiben bestaetigt). */
    readonly besucherVon?: string | null;
    /** besitzBestaetigtVon am Kopf leer (sonst der Besitzer). */
    readonly unbestaetigt?: boolean;
}

/** Nachgebaute Kennel-Welt: Kopf mit ACL, Geburt aus der Ablage, Kennels in der Hand. */
class Welt extends Geburten implements ProjektKennelVerzeichnis {
    private readonly kennels = new Map<string, KennelFeld>();

    /** Wie KennelController.create: Kennel anlegen und neuen Geburtsstempel setzen. */
    async anlegen(id: string, feld: KennelFeld): Promise<void> {
        await this.neueGeburt(id);
        this.kennels.set(id, feld);
    }

    async kopf(id: string): Promise<PluginKennelKopf | null> {
        const k = this.kennels.get(id);
        return k ? kennelKopf(id, { ...k, besucherSchreibenVon: k.besucherVon }) : null;
    }

    async inHand(nutzerId: string): Promise<readonly string[]> {
        return [...this.kennels.entries()].filter(([, k]) => k.ownerId === nutzerId || k.editors?.includes(nutzerId)).map(([id]) => id);
    }
}

const speicher = new RamSpeicher();
let store: IProjektStore;
let dienst: ProjektDienst;
const welt = new Welt();

before(() => {
    store = projektAblage(speicher);
    dienst = new ProjektDienst({ store, kennels: welt });
});

async function projekt(besitzer: string, titel: string): Promise<string> {
    const r = await dienst.anlegen(besitzer, { titel });
    assert.ok(r.ok, JSON.stringify(r));
    return r.daten.pid;
}

async function binden(nutzer: string, pid: string, kennel: string, art: 'voll' | 'eingang'): Promise<void> {
    const r = await dienst.binden(nutzer, pid, { kennel, art });
    assert.ok(r.ok, `${nutzer} bindet ${kennel}: ${JSON.stringify(r)}`);
}

async function einstellen(besitzer: string, pid: string, einstellung: Record<string, unknown>): Promise<void> {
    const r = await dienst.aendern(besitzer, pid, { einstellung });
    assert.ok(r.ok, JSON.stringify(r));
}

/** Ein Lauf wie aus KennelRunHandler: Standard = eigener Lauf (P1) auf der Kopfversion mit Body. */
async function lauf(
    kennelId: string,
    nutzerId: string | null,
    weg: ProjektWeg,
    extra: Partial<ProjektLaufUmgebung> = {},
): Promise<IProjektLauf> {
    const ctx: ProjektLaufUmgebung = {
        kennelId,
        versionId: kennelId,
        nutzerId,
        superUser: false,
        weg,
        anfrageBody: true,
        projektVorgabe: null,
        shellKennel: null,
        kopfVersion: true,
        laufEnde: new AbortController().signal,
        ...extra,
    };
    const p = await dienst.laufAnbieter(ctx).projekt({ dog: 'ProjektDog', klasse: null });
    assert.ok(p, `kein Projekt fuer ${kennelId}`);
    return p;
}

function daten(r: ProjektLaufErgebnis): { knoten: number; status: string } {
    assert.ok(r.ok, JSON.stringify(r));
    return r.daten as { knoten: number; status: string };
}

function fehler(r: ProjektLaufErgebnis, f: string, grund: string): void {
    assert.equal(r.ok, false, JSON.stringify(r));
    if (r.ok) return;
    assert.deepEqual([r.fehler, r.grund], [f, grund]);
}

/** Fruehere Runden aus Einwurf und Sichtung, direkt in der Ablage: `anzahl` verworfene Eingaenge. */
async function saeeVerworfeneEingaenge(pid: string, anzahl: number): Promise<void> {
    const kopf = (await store.kopf(pid))!;
    const jetzt = BigInt(Date.now());
    for (let ab = 0; ab < anzahl; ab += 500) {
        await projektTabellen(speicher).projektKnoten.createMany({
            data: Array.from({ length: Math.min(500, anzahl - ab) }, (_, i) => ({
                pid,
                nr: kopf.knotenNr + 1 + ab + i,
                elternNr: null,
                art: 'eingang',
                titel: `spam ${ab + i}`,
                kurz: '',
                text: '',
                status: 'verworfen',
                wartetAuf: '',
                vonArt: 'eingang',
                von: '',
                angelegtAm: jetzt,
                geaendertAm: jetzt,
            })),
        });
    }
    await projektTabellen(speicher).projektKopf.update({ where: { pid }, data: { knotenNr: kopf.knotenNr + anzahl } });
}

test('N4 umgedreht: verworfene Eingaenge zaehlen nicht — nach mehr als 2000 Einwuerfen mit Sichtung legt der Besitzer an', async () => {
    const O = 'o-eingang';
    const pid = await projekt(O, 'N4');
    await welt.anlegen('n4-in', { ownerId: O, visibility: 'public' });
    await welt.anlegen('n4-voll', { ownerId: O });
    await binden(O, pid, 'n4-in', 'eingang');
    await binden(O, pid, 'n4-voll', 'voll');
    await einstellen(O, pid, { einwerfen: 'anonym' });
    const anonym = await lauf('n4-in', null, 'anonym');
    const besitzer = await lauf('n4-voll', O, 'mcp');

    // Zehn fruehere Runden zu je 199 Einwuerfen, alle gesichtet und verworfen; die letzte Runde laeuft echt und ueberschreitet
    // die 2000 vergebenen Nummern.
    await saeeVerworfeneEingaenge(pid, 1990);
    const neu: number[] = [];
    for (let i = 0; i < 20; i++) neu.push(daten(await anonym.handle({ op: 'einwerfen', titel: `spam ${i}` })).knoten);
    for (const nr of neu) assert.equal(daten(await besitzer.handle({ op: 'verwerfen', knoten: nr, ver: 1 })).status, 'verworfen');
    const kopf = (await store.kopf(pid))!;
    assert.ok(kopf.knotenNr > MAX_KNOTEN_JE_PROJEKT, `knotenNr ${kopf.knotenNr}`);

    // Der Besitzer arbeitet weiter, und Eingaenge kommen weiter an.
    const eigenes = daten(await besitzer.handle({ op: 'anlegen', art: 'aufgabe', titel: 'echte Arbeit' }));
    assert.equal(eigenes.status, 'entwurf');
    daten(await anonym.handle({ op: 'einwerfen', titel: 'echtes Feedback' }));

    // Die 200 offenen Eingaenge bleiben gedeckelt.
    const offen = await projektTabellen(speicher).projektKnoten.count({ where: { pid, art: 'eingang', status: 'neu' } });
    for (let i = offen; i < MAX_OFFENE_EINGAENGE_JE_PROJEKT; i++) daten(await anonym.handle({ op: 'einwerfen', titel: `voll ${i}` }));
    fehler(await anonym.handle({ op: 'einwerfen', titel: 'einer zu viel' }), 'ungueltig', 'zu_viele_eingaenge');
});

test('N5 umgedreht: Projekt-Besitzer ueber den Kennel eines Editors unter P3 hoechstens Rolle des Binders — keine Worker-Op', async () => {
    const P = 'p5-besitzer';
    const E = 'e5-editor';
    const pid = await projekt(P, 'N5');
    await welt.anlegen('n5-k1', { ownerId: P, editors: [E] });
    await welt.anlegen('n5-ke', { ownerId: E, besucherVon: E, visibility: 'public' });
    await binden(P, pid, 'n5-k1', 'voll');
    await binden(E, pid, 'n5-ke', 'voll');
    await einstellen(P, pid, { besucher: true });

    // E arbeitet in seinem Kennel unter P1: Aufgabe anlegen und vorlegen; pruefen darf er nicht (worker = besitzer).
    const e = await lauf('n5-ke', E, 'mcp');
    const a = daten(await e.handle({ op: 'anlegen', art: 'aufgabe', titel: 'T' }));
    daten(await e.handle({ op: 'vorlegen', knoten: a.knoten, ver: 1 }));
    fehler(await e.handle({ op: 'pruefen', knoten: a.knoten, ver: 1, ergebnis: 'bereit' }), 'keine_rechte', 'rolle_besitzer');

    // Der Projekt-Besitzer ruft E's Kennel (nicht in seiner Hand: kein Aenderungsrecht an E's Kennel → P3).
    const p = await lauf('n5-ke', P, 'mcp');
    assert.equal(p.rolle, 'leser'); // min(ACL: oeffentlich → leser, Binder E: editor)
    fehler(await p.handle({ op: 'pruefen', knoten: a.knoten, ver: 1, ergebnis: 'bereit' }), 'keine_rechte', 'rolle_besitzer');
    const k = (await store.knoten(pid, [a.knoten], false))[0];
    assert.equal(k.status, 'pruefung');

    // Ueber seine eigene Bindung bleibt er besitzer und prueft selbst.
    const eigen = await lauf('n5-k1', P, 'mcp');
    assert.equal(eigen.rolle, 'besitzer');
    assert.equal(daten(await eigen.handle({ op: 'pruefen', knoten: a.knoten, ver: 1, ergebnis: 'bereit' })).status, 'bereit');
    // Die Verwaltung haengt nicht an der Bindung: der Besitzer aendert die Einstellung weiter.
    await einstellen(P, pid, { besucher: false });
});

test('Freigaben statt Dog-Herkunft: Editor und Besitzer schreiben ueber einen Kennel mit fremden Dogs, ein Leser nur als Besucher', async () => {
    const O = 'o6-besitzer';
    const E = 'e6-editor';
    const L = 'l6-leser';
    const pid = await projekt(O, 'N6');
    // Oeffentlich (L liest), E editiert, die Besitz-Bestaetigung fehlt; die Dogs im Kennel stammen von einem Dritten.
    await welt.anlegen('n6-k', { ownerId: O, editors: [E], visibility: 'public', unbestaetigt: true });
    await binden(O, pid, 'n6-k', 'voll');

    // Editor (Rolle editor ueber die Bindung) und Besitzer schreiben unter P1 — fremde Dogs und fehlende Bestaetigung zaehlen nicht.
    const e = await lauf('n6-k', E, 'mcp');
    assert.equal(e.rolle, 'editor');
    const a = daten(await e.handle({ op: 'anlegen', art: 'aufgabe', titel: 'vom Editor' }));
    const o = await lauf('n6-k', O, 'bearer');
    daten(await o.handle({ op: 'anlegen', art: 'frage', titel: 'vom Besitzer' }));
    const verlauf = await store.ereignisse(pid, { grenze: 5 });
    assert.ok(
        verlauf.some((z) => z.von === E && z.vonArt === 'agent'),
        JSON.stringify(verlauf),
    );

    // Der Leser am Kennel hat ihn nicht in der Hand: ohne Besucher-Freigabe kein Schreiben, auch mit schreiben = leser.
    await einstellen(O, pid, { schreiben: 'leser' });
    const l = await lauf('n6-k', L, 'mcp');
    assert.equal(l.rolle, 'leser');
    fehler(await l.handle({ op: 'antworten', knoten: a.knoten, ver: 1, text: 'x' }), 'lauf_nicht_eigen', 'nicht_in_der_hand');
    await einstellen(O, pid, { besucher: true });
    fehler(await l.handle({ op: 'anlegen', art: 'frage', titel: 'ohne Freigabe am Kennel' }), 'lauf_nicht_eigen', 'nicht_in_der_hand');

    // Mit der Freigabe des Kennel-Besitzers schreibt er als Besucher (P3), auch ueber den Kennel mit fremden Dogs.
    await welt.anlegen('n6-kb', { ownerId: O, editors: [E], visibility: 'public', unbestaetigt: true, besucherVon: O });
    await binden(O, pid, 'n6-kb', 'voll');
    const lb = await lauf('n6-kb', L, 'mcp');
    daten(await lb.handle({ op: 'anlegen', art: 'frage', titel: 'als Besucher' }));
    // Ueber die Shell gibt es fuer ihn kein P3.
    const ls = await lauf('n6-kb', L, 'shell');
    fehler(await ls.handle({ op: 'anlegen', art: 'frage', titel: 'per Seite' }), 'lauf_nicht_eigen', 'nicht_in_der_hand');
});
