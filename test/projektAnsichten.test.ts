/**
 * Unit-Test (0.13.0 Projekt-Dog, lokaler Durchlauf 19.12.): Ansichten je Rolle, gebaute Versionen, `wartet` mit Kurzfassung
 * und Fortsetzung, ProjektDog-Pflicht beim Binden und der Lauscher-Zustand in der Sicht — echte PluginProjektStore,
 * ProjektUebergaenge, ProjektAnsichten und ProjektDienst auf einem Speicher im RAM; die Kennel-Welt ist ersetzt.
 *
 * - Leck: anonym und leser sehen Eingaenge nie (Titel, Kurz, Text; ueberblick/wartet/knoten nur als Zahl, detail/knoten/
 *   verlauf eines Eingangs = nicht_gefunden, kein Eingangs-Ereignis und kein Projekt-Ereignis im Verlauf); editor und
 *   besitzer sehen alles. Der Dienst reicht die Rolle des Laufs durch (anonym ueber eine oeffentliche lesen-Bindung).
 * - versionen aus `fertig`: im Detail der Aufgabe und in `wartet` bei `abnahme`, nur ab editor; kaputtes JSON → keine.
 * - wartet: `kurz` je Zeile, `n` (hoechstens 50), Fortsetzung {vor, am} ohne Verlust und ohne Doppel, auch mit vielen
 *   ausgeblendeten Eingaengen dazwischen; `vor` ohne `am` → ungueltig.
 * - Binden: ohne base:ProjektDog → ungueltig (ausser Lauscher).
 * - Sicht: Lauscher-Zustand aus der Pruefung (laeuft, grund, unbekannt bei Fehler), gesperrt nur nach Fehlschlaegen, letzter Lauf.
 */

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import type { ProjektVerwaltungsErgebnis } from '../packages/dogs-projekt/dist/Projekt/typen';
import type { IProjektStore } from '../packages/dogs-projekt/dist/Projekt/ablage/IProjektStore';
import { Geburten, RamSpeicher, kennelKopf, projektAblage, projektTabellen } from './support/projektWelt';
import type { ProjektLaufUmgebung } from '../packages/dogs-projekt/dist/Projekt/host';
import { ProjektAnsichten } from '../packages/dogs-projekt/dist/Projekt/kern/ProjektAnsichten';
import { ProjektDienst, type ProjektKennelVerzeichnis } from '../packages/dogs-projekt/dist/Projekt/kern/ProjektDienst';
import type { ProjektMelderPruefung } from '../packages/dogs-projekt/dist/Projekt/kern/ProjektMelder';
import type { PluginKennelKopf } from '../packages/dogs-projekt/dist/Projekt/host';
import { ProjektUebergaenge, type ProjektAufrufer } from '../packages/dogs-projekt/dist/Projekt/kern/ProjektUebergaenge';
import type {
    ProjektDaten,
    ProjektDetailDaten,
    ProjektErgebnis,
    ProjektListeDaten,
    ProjektRolleOderKeine,
    ProjektSchreibDaten,
    ProjektVerlaufDaten,
} from '../packages/dogs-projekt/dist/Projekt/kern/projektTypen';

let uhr = 2_000_000;
const speicher = new RamSpeicher();
let store: IProjektStore;

before(() => {
    store = projektAblage(speicher, () => uhr);
});

const MENSCH: ProjektAufrufer = { nutzerId: 'u1', vonArt: 'agent' };
const WORKER: ProjektAufrufer = { nutzerId: 'w1', vonArt: 'agent' };
const EINGANG: ProjektAufrufer = { nutzerId: null, vonArt: 'eingang' };
/** Steht in Titel, Kurz und Text jedes Eingangs — darf in keiner Ansicht fuer anonym/leser auftauchen. */
const GEHEIM = 'GEHEIM-EINGANG';
const ROLLEN_ZU: readonly ProjektRolleOderKeine[] = ['anonym', 'leser'];
const ROLLEN_OFFEN: readonly ProjektRolleOderKeine[] = ['editor', 'besitzer'];

let laufend = 0;
async function neuesProjekt(besitzer = 'u1'): Promise<string> {
    const pid = `a${String(++laufend).padStart(11, '0')}`;
    assert.equal(await store.anlegen({ pid, titel: `Projekt ${laufend}`, besitzerId: besitzer, einstellung: '{}' }), 'angelegt');
    return pid;
}

/** Eine Op ausfuehren; die Uhr laeuft je Aufruf weiter (Reihenfolge in `wartet` eindeutig). */
async function ok(wer: ProjektAufrufer, pid: string, anfrage: Record<string, unknown>): Promise<ProjektSchreibDaten> {
    uhr += 1000;
    const r = await new ProjektUebergaenge(wer, () => uhr).fuehreAus(store, pid, anfrage);
    assert.ok(r.ok, `${String(anfrage.op)}: ${r.ok ? '' : `${r.fehler}/${r.grund ?? ''}`}`);
    return r.daten;
}

function einwurf(i: number | string = ''): Record<string, unknown> {
    return { op: 'einwerfen', titel: `${GEHEIM} Titel ${i}`, kurz: `${GEHEIM} kurz`, text: `${GEHEIM} Langtext` };
}

async function ansichten(pid: string, rolle: ProjektRolleOderKeine, betrachter: string | null = null): Promise<ProjektAnsichten> {
    return new ProjektAnsichten(store, (await store.kopf(pid))!, betrachter, rolle);
}

function daten<T extends ProjektDaten>(r: ProjektErgebnis<ProjektDaten>, was: string): T {
    if (!r.ok) assert.fail(`${was}: ${r.fehler}/${r.grund ?? ''}`);
    return r.daten as T;
}

/** Eine Aufgabe bis `abnahme`, mit Versionen aus `fertig`. */
async function gebauteAufgabe(pid: string, titel: string, versionen: unknown): Promise<number> {
    const a = await ok(MENSCH, pid, { op: 'anlegen', art: 'aufgabe', titel, text: 'Was zu tun ist' });
    await ok(MENSCH, pid, { op: 'vorlegen', knoten: a.knoten, ver: 1 });
    await ok(WORKER, pid, { op: 'pruefen', knoten: a.knoten, ver: 1, ergebnis: 'bereit' });
    await ok(MENSCH, pid, { op: 'freigeben', knoten: a.knoten, ver: 1 });
    await ok(WORKER, pid, { op: 'uebernehmen', knoten: a.knoten, ver: 1 });
    await ok(WORKER, pid, { op: 'fertig', knoten: a.knoten, ver: 1, ergebnis: 'erledigt', versionen });
    return a.knoten;
}

// ------------------------------------------------------------------ Leck: Eingaenge je Rolle

test('Leck: anonym und leser sehen keinen Eingang (nur die Zahl), editor und besitzer alles', async () => {
    const pid = await neuesProjekt();
    const bereich = await ok(MENSCH, pid, { op: 'anlegen', art: 'bereich', titel: 'Bau' });
    await ok(MENSCH, pid, { op: 'anlegen', art: 'frage', titel: 'Offene Frage', kurz: 'sichtbar', eltern: bereich.knoten });
    const e1 = await ok(EINGANG, pid, einwurf(1));
    await ok(EINGANG, pid, einwurf(2));
    // Ein Projekt-Ereignis (Knoten 0) — Verwaltung, nicht fuer anonym/leser.
    assert.ok(
        await store.aendereKopf(
            pid,
            { titel: 'Projekt umbenannt' },
            { art: 'einstellung', vonArt: 'nutzer', von: 'u1', kurz: 'Changed title' },
        ),
    );

    const anfragen: Record<string, unknown>[] = [
        {},
        { ansicht: 'wartet', auf: 'mensch' },
        { ansicht: 'knoten' },
        { ansicht: 'knoten', tiefe: 5 },
        { ansicht: 'verlauf', n: 50 },
    ];
    for (const rolle of ROLLEN_ZU) {
        const a = await ansichten(pid, rolle);
        for (const anfrage of anfragen) {
            const d = daten(await a.zeige(anfrage), `${rolle} ${JSON.stringify(anfrage)}`);
            assert.ok(!JSON.stringify(d).includes(GEHEIM), `${rolle} ${JSON.stringify(anfrage)}: ${JSON.stringify(d)}`);
        }
        const ue = daten<ProjektListeDaten>(await a.zeige({}), 'ueberblick');
        assert.deepEqual([ue.zeilen.map((z) => z.nr), ue.verborgeneEingaenge, ue.weitere], [[bereich.knoten], 2, 0]);
        const wm = daten<ProjektListeDaten>(await a.zeige({ ansicht: 'wartet', auf: 'mensch' }), 'wartet');
        assert.deepEqual([wm.zeilen.map((z) => z.titel), wm.verborgeneEingaenge, wm.weitere], [['Offene Frage'], 2, 0]);
        for (const anfrage of [
            { ansicht: 'detail', knoten: e1.knoten },
            { ansicht: 'knoten', knoten: e1.knoten },
            { ansicht: 'verlauf', knoten: e1.knoten },
        ]) {
            const r = await a.zeige(anfrage);
            assert.deepEqual(r.ok ? 'ok' : [r.fehler, r.grund], ['nicht_gefunden', 'knoten'], `${rolle} ${anfrage.ansicht}`);
        }
        const v = daten<ProjektVerlaufDaten>(await a.zeige({ ansicht: 'verlauf', n: 50 }), 'verlauf');
        assert.ok(v.ereignisse.length > 0);
        assert.ok(
            v.ereignisse.every((e) => e.knoten !== 0 && e.art !== 'eingang'),
            `${rolle}: ${JSON.stringify(v.ereignisse)}`,
        );
    }
    for (const rolle of ROLLEN_OFFEN) {
        const a = await ansichten(pid, rolle);
        const ue = daten<ProjektListeDaten>(await a.zeige({}), 'ueberblick');
        assert.equal(ue.zeilen.length, 3);
        assert.ok(!('verborgeneEingaenge' in ue), 'volle Sicht ohne Zaehler');
        const d = daten<ProjektDetailDaten>(await a.zeige({ ansicht: 'detail', knoten: e1.knoten }), 'detail');
        assert.ok(d.text.includes(GEHEIM) && d.knoten.kurz.includes(GEHEIM));
        const v = daten<ProjektVerlaufDaten>(await a.zeige({ ansicht: 'verlauf', n: 50 }), 'verlauf');
        assert.ok(v.ereignisse.some((e) => e.knoten === 0) && v.ereignisse.some((e) => e.art === 'eingang'));
        assert.ok(JSON.stringify(daten(await a.zeige({ ansicht: 'wartet', auf: 'mensch' }), 'wartet')).includes(GEHEIM));
    }
});

test('Leck: ein uebernommener Eingang ist ein Knoten des Projekts — sichtbar; der Eingang selbst nicht', async () => {
    const pid = await neuesProjekt();
    const e = await ok(EINGANG, pid, { op: 'einwerfen', titel: 'Tuer zu schmal', text: `${GEHEIM} Langtext` });
    const neu = await ok(MENSCH, pid, { op: 'eingang_uebernehmen', knoten: e.knoten, ver: 1, als: 'frage' });
    const a = await ansichten(pid, 'leser');
    const d = daten<ProjektDetailDaten>(await a.zeige({ ansicht: 'detail', knoten: neu.knoten }), 'detail');
    assert.equal(d.knoten.art, 'frage');
    assert.equal((await a.zeige({ ansicht: 'detail', knoten: e.knoten })).ok, false);
    // Umbenannt: das Uebernahme-Ereignis traegt den alten Eingangs-Titel — anonym/leser sehen nur den Verweis.
    await ok(MENSCH, pid, { op: 'aendern', knoten: neu.knoten, ver: 1, titel: 'Neuer Titel' });
    for (const rolle of ['anonym', 'leser'] as const) {
        const r = await ansichten(pid, rolle);
        for (const q of [
            { ansicht: 'detail', knoten: neu.knoten },
            { ansicht: 'verlauf', n: 50 },
            { ansicht: 'verlauf', knoten: neu.knoten },
        ] as const) {
            const json = JSON.stringify(await r.zeige(q));
            assert.ok(!json.includes('Tuer zu schmal'), `${rolle} ${q.ansicht}: ${json}`);
        }
        const v = daten<ProjektVerlaufDaten>(await r.zeige({ ansicht: 'verlauf', knoten: neu.knoten }), 'verlauf');
        assert.ok(v.ereignisse.some((x) => x.kurz === `aus Eingang K${e.knoten}`));
    }
    const voll = JSON.stringify(await (await ansichten(pid, 'editor')).zeige({ ansicht: 'verlauf', knoten: neu.knoten }));
    assert.ok(voll.includes(`aus Eingang K${e.knoten}: Tuer zu schmal`));
});

test('Leck: verlauf fuer leser ueber mehr Knoten als ein Store-Stueck (500) — neueste zuerst, ohne Eingaenge', async () => {
    const pid = await neuesProjekt();
    let letzte = 0;
    for (let i = 0; i < 520; i++) letzte = (await ok(MENSCH, pid, { op: 'anlegen', art: 'frage', titel: `F${i}` })).knoten;
    await ok(EINGANG, pid, einwurf('spaet'));
    const v = daten<ProjektVerlaufDaten>(await (await ansichten(pid, 'leser')).zeige({ ansicht: 'verlauf', n: 50 }), 'verlauf');
    assert.equal(v.ereignisse.length, 50);
    assert.equal(v.ereignisse[0].knoten, letzte);
    const nrs = v.ereignisse.map((e) => e.nr);
    assert.deepEqual(
        nrs,
        [...nrs].sort((x, y) => y - x),
    );
    assert.ok(!JSON.stringify(v).includes(GEHEIM));
    assert.ok(v.fortsetzung !== undefined && v.fortsetzung !== null);
});

// ------------------------------------------------------------------ Versionen

test('versionen aus fertig: Detail und wartet (abnahme) ab editor; anonym/leser nie; kaputtes JSON → keine', async () => {
    const pid = await neuesProjekt();
    const versionen = [
        { lineageId: 'kennel-a', versionId: 'e5f3accc-1111-2222-3333-444455556666' },
        { lineageId: 'kennel-b', versionId: 'v2' },
    ];
    const nr = await gebauteAufgabe(pid, 'Fundament', versionen);
    const ohne = await gebauteAufgabe(pid, 'Ohne Versionen', []);
    for (const rolle of ROLLEN_OFFEN) {
        const a = await ansichten(pid, rolle);
        const d = daten<ProjektDetailDaten>(await a.zeige({ ansicht: 'detail', knoten: nr }), 'detail');
        assert.deepEqual(d.knoten.versionen, versionen);
        const wm = daten<ProjektListeDaten>(await a.zeige({ ansicht: 'wartet', auf: 'mensch' }), 'wartet');
        assert.deepEqual(wm.zeilen.find((z) => z.nr === nr)?.versionen, versionen);
        assert.ok(!('versionen' in wm.zeilen.find((z) => z.nr === ohne)!), 'ohne Versionen kein Feld');
    }
    for (const rolle of ROLLEN_ZU) {
        const a = await ansichten(pid, rolle);
        for (const anfrage of [
            { ansicht: 'detail', knoten: nr },
            { ansicht: 'wartet', auf: 'mensch' },
        ]) {
            assert.ok(!JSON.stringify(daten(await a.zeige(anfrage), rolle)).includes('kennel-a'), `${rolle} ${anfrage.ansicht}`);
        }
    }
    // Ein kaputtes JSON in der Ablage: keine Versionen, kein Fehler.
    await projektTabellen(speicher).projektEreignis.updateMany({
        where: { pid, knotenNr: nr, art: 'gebaut' },
        data: { versionen: '{kaputt' },
    });
    const d = daten<ProjektDetailDaten>(await (await ansichten(pid, 'besitzer')).zeige({ ansicht: 'detail', knoten: nr }), 'detail');
    assert.ok(!('versionen' in d.knoten));
});

// ------------------------------------------------------------------ Ergebnis des Baus

test('detail einer gebauten Aufgabe: ganzer Befund unter dem Text, mit Fortsetzung; nur ab editor, nur letzter Bau, nicht in Arbeit', async () => {
    const pid = await neuesProjekt();
    const nr = await gebauteAufgabe(pid, 'Fundament', []);
    const befund = `Anfang ${'x'.repeat(5000)} Schluss`;
    await projektTabellen(speicher).projektEreignis.updateMany({ where: { pid, knotenNr: nr, art: 'gebaut' }, data: { text: befund } });
    const lies = async (rolle: ProjektRolleOderKeine): Promise<string> => {
        const a = await ansichten(pid, rolle);
        let text = '';
        for (let ab: number | null = 0, i = 0; ab !== null && i < 5; i++) {
            const d: ProjektDetailDaten = daten<ProjektDetailDaten>(
                await a.zeige({ ansicht: 'detail', knoten: nr, ...(ab ? { ab } : {}) }),
                'detail',
            );
            text += d.text;
            ab = d.fortsetzung;
        }
        return text;
    };
    for (const rolle of ROLLEN_OFFEN) assert.ok((await lies(rolle)).endsWith(`Ergebnis:\n${befund}`), String(rolle));
    for (const rolle of ROLLEN_ZU) assert.ok(!(await lies(rolle)).includes('Ergebnis:'), String(rolle));
    await projektTabellen(speicher).projektKnoten.updateMany({ where: { pid, nr }, data: { status: 'in_arbeit' } });
    assert.ok(!(await lies('besitzer')).includes('Ergebnis:'), 'in Arbeit');
});

// ------------------------------------------------------------------ wartet: kurz, n, Fortsetzung

test('wartet: kurz je Zeile, n (hoechstens 50), Fortsetzung {vor, am} ohne Verlust und Doppel; vor ohne am → ungueltig', async () => {
    const pid = await neuesProjekt();
    const fragen: number[] = [];
    for (let i = 0; i < 12; i++)
        fragen.push((await ok(MENSCH, pid, { op: 'anlegen', art: 'frage', titel: `F${i}`, kurz: `kurz ${i}` })).knoten);
    // Zwei Knoten mit derselben Zeit (eine Aenderung) genau an der Seitengrenze (Zeile 5 und 6): keiner geht verloren.
    await projektTabellen(speicher).projektKnoten.updateMany({
        where: { pid, nr: { in: [fragen[6], fragen[7]] } },
        data: { geaendertAm: BigInt(uhr - 4500) },
    });
    const a = await ansichten(pid, 'besitzer');
    const erste = daten<ProjektListeDaten>(await a.zeige({ ansicht: 'wartet', n: 5 }), 'wartet n=5');
    assert.equal(erste.zeilen.length, 5);
    assert.equal(erste.weitere, 7);
    assert.equal(erste.zeilen[0].kurz, 'kurz 11');
    assert.equal(typeof erste.zeilen[0].geaendert, 'number');
    const gesehen = erste.zeilen.map((z) => z.nr);
    let fort = erste.fortsetzung;
    for (let seite = 0; fort && seite < 10; seite++) {
        const d = daten<ProjektListeDaten>(await a.zeige({ ansicht: 'wartet', n: 5, vor: fort.vor, am: fort.am }), `Seite ${seite}`);
        gesehen.push(...d.zeilen.map((z) => z.nr));
        fort = d.fortsetzung;
        if (!fort) assert.equal(d.weitere, 0);
    }
    assert.deepEqual(
        [...gesehen].sort((x, y) => x - y),
        fragen,
        'alle genau einmal',
    );
    assert.equal(new Set(gesehen).size, gesehen.length);

    const alle = daten<ProjektListeDaten>(await a.zeige({ ansicht: 'wartet', n: 500 }), 'n=500');
    assert.deepEqual([alle.zeilen.length, alle.weitere, 'fortsetzung' in alle], [12, 0, false]);
    for (const [anfrage, grund] of [
        [{ ansicht: 'wartet', vor: 3 }, 'am'],
        [{ ansicht: 'wartet', am: 5 }, 'vor'],
    ] as const) {
        const r = await a.zeige(anfrage);
        assert.deepEqual(r.ok ? 'ok' : [r.fehler, r.grund], ['ungueltig', grund]);
    }
});

test('wartet anonym: viele Eingaenge dazwischen machen keine Seite leer; weitere = Rest ohne Eingaenge', async () => {
    const pid = await neuesProjekt();
    const fragen: number[] = [];
    for (let i = 0; i < 4; i++) fragen.push((await ok(MENSCH, pid, { op: 'anlegen', art: 'frage', titel: `F${i}` })).knoten);
    for (let i = 0; i < 40; i++) await ok(EINGANG, pid, einwurf(i));
    fragen.push((await ok(MENSCH, pid, { op: 'anlegen', art: 'frage', titel: 'F-neu' })).knoten);
    const a = await ansichten(pid, 'anonym');
    const erste = daten<ProjektListeDaten>(await a.zeige({ ansicht: 'wartet', n: 2 }), 'wartet');
    assert.deepEqual([erste.zeilen.map((z) => z.titel), erste.weitere, erste.verborgeneEingaenge], [['F-neu', 'F3'], 3, 40]);
    const zweite = daten<ProjektListeDaten>(
        await a.zeige({ ansicht: 'wartet', n: 2, vor: erste.fortsetzung!.vor, am: erste.fortsetzung!.am }),
        'zweite Seite',
    );
    assert.deepEqual([zweite.zeilen.map((z) => z.titel), zweite.weitere], [['F2', 'F1'], 1]);
    assert.ok(!JSON.stringify([erste, zweite]).includes(GEHEIM));
});

// ------------------------------------------------------------------ Dienst: Rolle im Lauf, Binden, Lauscher-Zustand

/** Eine Kennel-Welt aus einer Map: oeffentlich oder privat, mit Dogs; Geburt aus der Ablage. */
class Welt extends Geburten implements ProjektKennelVerzeichnis {
    readonly kennels = new Map<string, { ownerId: string; visibility: string; dogIds?: string[] }>();

    async kopf(id: string): Promise<PluginKennelKopf | null> {
        const k = this.kennels.get(id);
        return k ? kennelKopf(id, k) : null;
    }

    async inHand(nutzerId: string): Promise<readonly string[]> {
        return [...this.kennels].filter(([, k]) => k.ownerId === nutzerId).map(([id]) => id);
    }

    async anlegen(id: string, k: { ownerId: string; visibility: string; dogIds?: string[] }): Promise<void> {
        await this.neueGeburt(id);
        this.kennels.set(id, k);
    }
}

function verwaltung<T>(r: ProjektVerwaltungsErgebnis<T>, was: string): T {
    if (!r.ok) assert.fail(`${was}: ${r.fehler} ${r.text}`);
    return r.daten;
}

function laufKontext(kennelId: string, nutzerId: string | null): ProjektLaufUmgebung {
    return {
        kennelId,
        versionId: kennelId,
        nutzerId,
        superUser: false,
        weg: nutzerId === null ? 'anonym' : 'mcp',
        anfrageBody: false,
        projektVorgabe: null,
        shellKennel: null,
        // Zaehlen fuer Projekte nicht mehr (P1 rechnet der Dienst aus der ACL des Kennels); nur der Typ verlangt sie noch.
        kopfVersion: true,
        laufEnde: new AbortController().signal,
    };
}

const MIT_DOG = ['base:ProjektDog', 'base:BodyRetriever'];

test('Dienst: anonym ueber eine oeffentliche lesen-Bindung sieht keinen Eingang; der Besitzer ueber voll schon', async () => {
    const welt = new Welt();
    const dienst = new ProjektDienst({ store, kennels: welt });
    const O = 'd-o1';
    const pid = verwaltung(await dienst.anlegen(O, { titel: 'Rolle im Lauf' }), 'anlegen').pid;
    await welt.anlegen('d-voll', { ownerId: O, visibility: 'private', dogIds: MIT_DOG });
    await welt.anlegen('d-lesen', { ownerId: O, visibility: 'public', dogIds: MIT_DOG });
    verwaltung(await dienst.binden(O, pid, { kennel: 'd-voll', art: 'voll' }), 'voll');
    verwaltung(await dienst.binden(O, pid, { kennel: 'd-lesen', art: 'lesen' }), 'lesen');
    const e = await ok(EINGANG, pid, einwurf('lauf'));

    const anonym = (await dienst.laufAnbieter(laufKontext('d-lesen', null)).projekt({ dog: 'ProjektDog', klasse: null }))!;
    assert.equal(anonym.rolle, 'anonym');
    for (const anfrage of [
        { ansicht: 'detail', knoten: e.knoten },
        { ansicht: 'verlauf' },
        { ansicht: 'wartet', auf: 'mensch' },
        { ansicht: 'knoten' },
        {},
    ]) {
        const r = await anonym.handle(anfrage);
        assert.ok(!JSON.stringify(r).includes(GEHEIM), `anonym ${JSON.stringify(anfrage)}: ${JSON.stringify(r)}`);
    }
    const detail = await anonym.handle({ ansicht: 'detail', knoten: e.knoten });
    assert.deepEqual(detail.ok ? 'ok' : detail.fehler, 'nicht_gefunden');

    const besitzer = (await dienst.laufAnbieter(laufKontext('d-voll', O)).projekt({ dog: 'ProjektDog', klasse: null }))!;
    assert.equal(besitzer.rolle, 'besitzer');
    const voll = await besitzer.handle({ ansicht: 'detail', knoten: e.knoten });
    assert.ok(voll.ok && JSON.stringify(voll).includes(GEHEIM));
});

test('Binden: ohne base:ProjektDog → ungueltig mit Hinweis; Lauscher ohne ProjektDog geht; Reihenfolge egal', async () => {
    const welt = new Welt();
    const dienst = new ProjektDienst({ store, kennels: welt });
    const O = 'd-o2';
    const pid = verwaltung(await dienst.anlegen(O, { titel: 'ProjektDog Pflicht' }), 'anlegen').pid;
    await welt.anlegen('b-ohne', { ownerId: O, visibility: 'private', dogIds: ['base:BodyRetriever'] });
    for (const art of ['voll', 'lesen', 'eingang', 'gemini'] as const) {
        const r = await dienst.binden(O, pid, { kennel: 'b-ohne', art });
        assert.ok(
            !r.ok && r.fehler === 'ungueltig' && r.text.startsWith('Add base:ProjektDog to this kennel first'),
            `${art}: ${JSON.stringify(r)}`,
        );
    }
    assert.equal((await store.zugaenge(pid)).length, 0, 'nichts gebunden');
    verwaltung(await dienst.binden(O, pid, { kennel: 'b-ohne', art: 'lauscher' }), 'Lauscher ohne ProjektDog');
    await welt.anlegen('b-seite', { ownerId: O, visibility: 'private', dogIds: ['eigene-seite', 'base:ProjektDog'] });
    verwaltung(await dienst.binden(O, pid, { kennel: 'b-seite', art: 'lesen' }), 'Seite als Lead, ProjektDog dahinter');
});

test('Sicht: Lauscher-Zustand aus der Pruefung, gesperrt nur nach Fehlschlaegen, letzter Lauf und Merker', async () => {
    const welt = new Welt();
    const pruefungen = new Map<string, ProjektMelderPruefung | Error>();
    const dienst = new ProjektDienst({
        store,
        kennels: welt,
        uhr: () => uhr,
        lauscherPruefe: async (z) => {
            const p = pruefungen.get(z.kennelId) ?? { ok: true, ausfuehrender: 'x' };
            if (p instanceof Error) throw p;
            return p;
        },
    });
    const O = 'd-o3';
    const pid = verwaltung(await dienst.anlegen(O, { titel: 'Lauscher-Zustand' }), 'anlegen').pid;
    for (const k of ['l-gut', 'l-editoren', 'l-kaputt', 'l-gesperrt']) {
        await welt.anlegen(k, { ownerId: O, visibility: 'private', dogIds: ['eigener-dog'] });
        verwaltung(await dienst.binden(O, pid, { kennel: k, art: 'lauscher' }), k);
    }
    await welt.anlegen('l-voll', { ownerId: O, visibility: 'private', dogIds: MIT_DOG });
    verwaltung(await dienst.binden(O, pid, { kennel: 'l-voll', art: 'voll' }), 'voll');
    pruefungen.set('l-editoren', { ok: false, grund: 'editoren' });
    pruefungen.set('l-kaputt', new Error('Lesefehler'));
    // l-gut: gelungener Lauf (Mindestabstand-Sperre laeuft) — laeuft trotzdem; l-gesperrt: Rueckfall nach Fehlschlag.
    const bis = (await store.kopf(pid))!.ereignisNr;
    await store.gemeldet(pid, 'l-gut', bis, uhr + 60_000, uhr);
    await store.fehlgeschlagen(pid, 'l-gesperrt', uhr + 300_000, undefined, uhr - 5);

    const sicht = verwaltung(await dienst.sicht(O, pid), 'sicht');
    const je = Object.fromEntries(sicht.bindungen.map((b) => [b.kennel, b.lauscher]));
    assert.deepEqual(je['l-gut'], {
        laeuft: true,
        grund: null,
        gemeldetBis: bis,
        sperreBis: uhr + 60_000,
        fehlerFolge: 0,
        letzterLauf: uhr,
    });
    assert.deepEqual([je['l-editoren']?.laeuft, je['l-editoren']?.grund, je['l-editoren']?.letzterLauf], [false, 'editoren', null]);
    assert.deepEqual([je['l-kaputt']?.laeuft, je['l-kaputt']?.grund], [false, 'unbekannt']);
    assert.deepEqual(
        [
            je['l-gesperrt']?.laeuft,
            je['l-gesperrt']?.grund,
            je['l-gesperrt']?.sperreBis,
            je['l-gesperrt']?.fehlerFolge,
            je['l-gesperrt']?.letzterLauf,
        ],
        [false, 'gesperrt', uhr + 300_000, 1, uhr - 5],
    );
    assert.ok(!('lauscher' in sicht.bindungen.find((b) => b.kennel === 'l-voll')!), 'nur Lauscher-Bindungen');

    // Ohne Pruefung (Dienst ohne Melder): unbekannt, nie „laeuft“.
    const ohne = new ProjektDienst({ store, kennels: welt });
    const s2 = verwaltung(await ohne.sicht(O, pid), 'sicht ohne Pruefung');
    assert.ok(
        s2.bindungen.filter((b) => b.art === 'lauscher').every((b) => b.lauscher?.laeuft === false && b.lauscher.grund === 'unbekannt'),
    );
});
