/**
 * Unit-Test (0.13.0 Projekt-Dog, Phase 3): Uebergaenge (ProjektUebergaenge) und Ansichten (ProjektAnsichten) gegen
 * die echte Ablage im RAM (IProjektStore).
 * - jede Zeile der Uebergangstabelle (SPEC 5), Frage → Antwort → Aufgabe pruefung (Rueckfall), pruefen bereit bei offener
 *   Frage abgelehnt, freigeben → uebernehmen → fertig (versionen) → abnahme → abnehmen → erledigt, zurueckweisen;
 * - alter ver → konflikt mit aktuell {knoten, ver, status}, nichts geschrieben; Aenderung nach Freigabe → pruefung;
 *   eigene Worker-Fragen ohne Rueckfall; uebernehmen mit freigabeVer != ver abgelehnt; fertig nur der Halter;
 * - Herkunft aus dem Aufrufer, nie aus der Anfrage; Nummern im Rueckgabewert = Nummern der Ablage;
 * - Ansichten in den Formen aus dogs-projekt typen.ts (Zaehler, Pfad, Ausschnitt, Fortsetzung);
 * - Bau an ver gebunden: Inhalt in in_arbeit/abnahme gesperrt, fertig erledigt/abnehmen nur bei freigabeVer == ver;
 * - Grenzen: Tiefe 50, 200 offene Eingaenge, 2000 Knoten ohne Verworfenes, Reserve 50 nur fuer die Pflicht-Ops (Nira
 *   F3); tiefe Zweige und Zyklen in den Ansichten ohne Rekursion;
 * - Seite (vonArt seite, weg shell) wie Agent: Kinder unter in_arbeit/abnahme gleich erlaubt, Inhalt gleich gesperrt;
 * - Detail ohne Nutzer-ID des Halters (`genommen`, `vonDir`).
 */

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import type { IProjektStore } from '../packages/dogs-projekt/dist/Projekt/ablage/IProjektStore';
import { RamSpeicher, projektAblage, projektTabellen } from './support/projektWelt';
import type { ProjektKnotenZeile } from '../packages/dogs-projekt/dist/Projekt/ablage/IProjektStore';
import { KNOTEN_RESERVE_PFLICHT, MAX_KNOTEN_JE_PROJEKT } from '../packages/dogs-projekt/dist/Projekt/ablage/IProjektStore';
import {
    MAX_OFFENE_EINGAENGE_JE_PROJEKT,
    MAX_TIEFE_KNOTEN,
    ProjektUebergaenge,
    type ProjektAufrufer,
} from '../packages/dogs-projekt/dist/Projekt/kern/ProjektUebergaenge';
import { ProjektAnsichten } from '../packages/dogs-projekt/dist/Projekt/kern/ProjektAnsichten';
import type {
    ProjektDetailDaten,
    ProjektErgebnis,
    ProjektListeDaten,
    ProjektSchreibDaten,
    ProjektVerlaufDaten,
} from '../packages/dogs-projekt/dist/Projekt/kern/projektTypen';

let uhr = 1_000_000;
const speicher = new RamSpeicher();
let store: IProjektStore;

before(() => {
    store = projektAblage(speicher, () => uhr);
});

const MENSCH: ProjektAufrufer = { nutzerId: 'u1', vonArt: 'agent' };
const WORKER: ProjektAufrufer = { nutzerId: 'w1', vonArt: 'agent' };
const ANDERER: ProjektAufrufer = { nutzerId: 'x1', vonArt: 'agent' };
const EINGANG: ProjektAufrufer = { nutzerId: null, vonArt: 'eingang' };
/** Der Besitzer ueber die Seite (weg shell → vonArt seite). */
const SEITE: ProjektAufrufer = { nutzerId: 'u1', vonArt: 'seite' };

let laufend = 0;
async function neuesProjekt(): Promise<string> {
    const pid = `u${String(++laufend).padStart(11, '0')}`;
    assert.equal(await store.anlegen({ pid, titel: `Projekt ${laufend}`, besitzerId: 'u1', einstellung: '{}' }), 'angelegt');
    return pid;
}

/** Eine Op ausfuehren; die Uhr laeuft je Aufruf weiter (Reihenfolge in `wartet` eindeutig). */
async function op(wer: ProjektAufrufer, pid: string, anfrage: Record<string, unknown>): Promise<ProjektErgebnis<ProjektSchreibDaten>> {
    uhr += 1000;
    return new ProjektUebergaenge(wer, () => uhr).fuehreAus(store, pid, anfrage);
}

async function ok(wer: ProjektAufrufer, pid: string, anfrage: Record<string, unknown>): Promise<ProjektSchreibDaten> {
    const r = await op(wer, pid, anfrage);
    assert.ok(r.ok, `${String(anfrage.op)}: ${r.ok ? '' : `${r.fehler}/${r.grund ?? ''}`}`);
    return r.daten;
}

async function nein(
    wer: ProjektAufrufer,
    pid: string,
    anfrage: Record<string, unknown>,
    fehler: string,
    grund?: string,
): Promise<Extract<ProjektErgebnis<ProjektSchreibDaten>, { ok: false }>> {
    const r = await op(wer, pid, anfrage);
    assert.equal(r.ok, false, `${String(anfrage.op)} haette abgelehnt werden muessen`);
    if (r.ok) throw new Error('unerreichbar');
    assert.equal(r.fehler, fehler, `${String(anfrage.op)}: ${r.fehler}/${r.grund ?? ''}`);
    if (grund !== undefined) assert.equal(r.grund, grund);
    return r;
}

async function knoten(pid: string, nr: number): Promise<ProjektKnotenZeile> {
    const [k] = await store.knoten(pid, [nr], true);
    assert.ok(k, `K${nr} fehlt`);
    return k;
}

async function ereignisArten(pid: string): Promise<string[]> {
    return (await store.ereignisseAb(pid, 0, 1000)).map((e) => `${e.knotenNr}:${e.art}`);
}

/** Eine Aufgabe bis `bereit`: anlegen, vorlegen, pruefen bereit. */
async function bereiteAufgabe(pid: string, eltern?: number): Promise<number> {
    const a = await ok(MENSCH, pid, {
        op: 'anlegen',
        art: 'aufgabe',
        titel: 'Aufgabe',
        text: 'Was zu tun ist',
        ...(eltern ? { eltern } : {}),
    });
    await ok(MENSCH, pid, { op: 'vorlegen', knoten: a.knoten, ver: 1 });
    await ok(WORKER, pid, { op: 'pruefen', knoten: a.knoten, ver: 1, ergebnis: 'bereit' });
    return a.knoten;
}

// ------------------------------------------------------------------ Anlegen, Einwerfen, Pruefen der Anfrage

test('anlegen je Art: Status, wartetAuf, Ereignis angelegt; Nummern im Wert = Nummern der Ablage', async () => {
    const pid = await neuesProjekt();
    const erwartet = {
        aufgabe: ['entwurf', ''],
        frage: ['offen', 'mensch'],
        bereich: ['offen', ''],
        entscheidung: ['offen', ''],
    } as const;
    for (const [art, [status, wartetAuf]] of Object.entries(erwartet)) {
        const d = await ok(MENSCH, pid, { op: 'anlegen', art, titel: `  ${art}  `, kurz: 'k', text: 't' });
        assert.deepEqual(Object.keys(d).sort(), ['ansicht', 'ereignis', 'knoten', 'op', 'status', 'ver', 'wartetAuf']);
        assert.equal(d.ansicht, 'schreiben');
        assert.equal(d.status, status);
        assert.equal(d.wartetAuf, wartetAuf);
        assert.equal(d.ver, 1);
        const k = await knoten(pid, d.knoten);
        assert.equal(k.titel, art);
        assert.equal(k.vonArt, 'agent');
        assert.equal(k.von, 'u1');
    }
    // Direkt gegen die Ablage: die gerechneten Nummern sind die vergebenen.
    const v = new ProjektUebergaenge(WORKER).vorbereite({ op: 'anlegen', art: 'frage', titel: 'Q' });
    assert.ok(v.ok);
    if (!v.ok) return;
    const r = await store.aendere(pid, v.plane);
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.deepEqual(r.knotenNrs, [r.wert.knoten]);
    assert.equal(r.ereignisNrs[0], r.wert.ereignis);
});

test('Anfrage wird geprueft: ungueltig ohne die DB zu beruehren', async () => {
    const pid = await neuesProjekt();
    const vorher = await store.kopf(pid);
    await nein(MENSCH, pid, { op: 'anlegen', art: 'eingang', titel: 'x' }, 'ungueltig', 'art');
    await nein(MENSCH, pid, { op: 'anlegen', art: 'aufgabe', titel: '   ' }, 'ungueltig', 'titel');
    await nein(MENSCH, pid, { op: 'anlegen', art: 'aufgabe' }, 'ungueltig', 'titel');
    await nein(MENSCH, pid, { op: 'anlegen', art: 'aufgabe', titel: 'x', eltern: 'abc' }, 'ungueltig', 'eltern');
    await nein(MENSCH, pid, { op: 'aendern', knoten: 1.5, ver: 1, titel: 'x' }, 'ungueltig', 'knoten');
    await nein(MENSCH, pid, { op: 'aendern', knoten: 1, ver: 1 }, 'ungueltig', 'inhalt');
    await nein(MENSCH, pid, { op: 'antworten', knoten: 1, ver: 1, text: ' ' }, 'ungueltig', 'text');
    await nein(MENSCH, pid, { op: 'pruefen', knoten: 1, ver: 1, ergebnis: 'erledigt' }, 'ungueltig', 'ergebnis');
    const elf = Array.from({ length: 11 }, (_, i) => ({ titel: `F${i}` }));
    await nein(WORKER, pid, { op: 'pruefen', knoten: 1, ver: 1, ergebnis: 'fragen', fragen: elf }, 'ungueltig', 'fragen');
    await nein(
        WORKER,
        pid,
        { op: 'pruefen', knoten: 1, ver: 1, ergebnis: 'fragen', fragen: [{ kurz: 'ohne titel' }] },
        'ungueltig',
        'fragen',
    );
    await nein(
        WORKER,
        pid,
        { op: 'fertig', knoten: 1, ver: 1, ergebnis: 'erledigt', versionen: [{ lineageId: 'k' }] },
        'ungueltig',
        'versionen',
    );
    await nein(MENSCH, pid, { op: 'loeschen', knoten: 1 }, 'ungueltig', 'op');
    await nein(MENSCH, pid, { op: 'eingang_uebernehmen', knoten: 1, ver: 1, als: 'bereich' }, 'ungueltig', 'als');
    assert.deepEqual(await store.kopf(pid), vorher);
});

test('anlegen unter einem Elternknoten: der muss existieren, ein Eingang hat keine Kinder', async () => {
    const pid = await neuesProjekt();
    await nein(MENSCH, pid, { op: 'anlegen', art: 'frage', titel: 'x', eltern: 99 }, 'nicht_gefunden', 'eltern');
    const e = await ok(EINGANG, pid, { op: 'einwerfen', titel: 'Feedback' });
    await nein(MENSCH, pid, { op: 'anlegen', art: 'frage', titel: 'x', eltern: e.knoten }, 'ungueltig', 'eltern_eingang');
    const b = await ok(MENSCH, pid, { op: 'anlegen', art: 'bereich', titel: 'Bereich' });
    const f = await ok(MENSCH, pid, { op: 'anlegen', art: 'frage', titel: 'Frage', eltern: b.knoten });
    assert.equal((await knoten(pid, f.knoten)).elternNr, b.knoten);
});

test('einwerfen: Eingang oberste Ebene, neu, wartet mensch; Herkunft aus dem Aufrufer, nie aus der Anfrage', async () => {
    const pid = await neuesProjekt();
    const d = await ok(EINGANG, pid, {
        op: 'einwerfen',
        titel: 'Bug',
        kurz: 'kaputt',
        text: 'lang',
        eltern: 5,
        art: 'aufgabe',
        vonArt: 'nutzer',
        von: 'u1',
    });
    assert.deepEqual({ status: d.status, wartetAuf: d.wartetAuf, ver: d.ver }, { status: 'neu', wartetAuf: 'mensch', ver: 1 });
    const k = await knoten(pid, d.knoten);
    assert.deepEqual(
        { elternNr: k.elternNr, art: k.art, vonArt: k.vonArt, von: k.von, text: k.text },
        { elternNr: null, art: 'eingang', vonArt: 'eingang', von: '', text: 'lang' },
    );
    const [e] = await store.ereignisse(pid, { grenze: 1 });
    assert.deepEqual(
        { art: e.art, vonArt: e.vonArt, von: e.von, wartetAuf: e.wartetAuf },
        { art: 'eingang', vonArt: 'eingang', von: '', wartetAuf: 'mensch' },
    );
    // Auch beim Aendern zaehlt nur der Aufrufer.
    const a = await ok(MENSCH, pid, { op: 'anlegen', art: 'aufgabe', titel: 'A' });
    await ok({ nutzerId: 'g1', vonArt: 'seite' }, pid, { op: 'aendern', knoten: a.knoten, ver: 1, text: 'neu', vonArt: 'nutzer' });
    const [g] = await store.ereignisse(pid, { grenze: 1 });
    assert.deepEqual({ art: g.art, vonArt: g.vonArt, von: g.von }, { art: 'geaendert', vonArt: 'seite', von: 'g1' });
});

// ------------------------------------------------------------------ Der Weg einer Aufgabe

test('Frage → Antwort → Aufgabe pruefung; pruefen bereit bei offener Frage abgelehnt; eigene Worker-Fragen ohne Rueckfall', async () => {
    const pid = await neuesProjekt();
    const a = await ok(MENSCH, pid, { op: 'anlegen', art: 'aufgabe', titel: 'Bauen' });
    const v = await ok(MENSCH, pid, { op: 'vorlegen', knoten: a.knoten, ver: 1 });
    assert.deepEqual([v.status, v.wartetAuf, v.ver], ['pruefung', 'worker', 1]);

    // Worker legt zwei Fragen an: Aufgabe rueckfrage, KEIN Rueckfall durch die eigenen Fragen.
    const p = await ok(WORKER, pid, {
        op: 'pruefen',
        knoten: a.knoten,
        ver: 1,
        ergebnis: 'fragen',
        befund: 'unklar',
        fragen: [{ titel: 'Welche Farbe?' }, { titel: 'Wie gross?', kurz: 'in cm', text: 'genau' }],
    });
    assert.deepEqual([p.status, p.wartetAuf], ['rueckfrage', 'mensch']);
    assert.equal(p.angelegt?.length, 2);
    const [q1, q2] = p.angelegt!;
    assert.equal((await knoten(pid, a.knoten)).status, 'rueckfrage');
    for (const q of [q1, q2]) {
        const k = await knoten(pid, q);
        assert.deepEqual(
            [k.art, k.status, k.wartetAuf, k.elternNr, k.vonArt, k.von],
            ['frage', 'offen', 'mensch', a.knoten, 'agent', 'w1'],
        );
    }
    assert.equal((await ereignisArten(pid)).filter((x) => x.endsWith(':rueckfall')).length, 0);

    // Eine Antwort: Frage beantwortet, Aufgabe faellt auf pruefung (wartet worker).
    const ant = await ok(MENSCH, pid, { op: 'antworten', knoten: q1, ver: 1, text: 'Blau, wie besprochen' });
    assert.deepEqual([ant.status, ant.wartetAuf], ['beantwortet', '']);
    let aufgabe = await knoten(pid, a.knoten);
    assert.deepEqual([aufgabe.status, aufgabe.wartetAuf, aufgabe.ver], ['pruefung', 'worker', 1]);
    const letzte = await store.ereignisse(pid, { grenze: 2, mitText: true });
    assert.deepEqual(
        letzte.map((e) => [e.knotenNr, e.art, e.statusNach, e.wartetAuf]),
        [
            [a.knoten, 'rueckfall', 'pruefung', 'worker'],
            [q1, 'beantwortet', 'beantwortet', ''],
        ],
    );
    assert.equal(letzte[1].text, 'Blau, wie besprochen');
    assert.equal(letzte[1].kurz, 'Blau, wie besprochen');

    // pruefen bereit mit offener Frage q2 → konflikt offene_fragen, nichts geschrieben.
    const vorher = await store.kopf(pid);
    const r = await nein(WORKER, pid, { op: 'pruefen', knoten: a.knoten, ver: 1, ergebnis: 'bereit' }, 'konflikt', 'offene_fragen');
    assert.deepEqual(r.aktuell, { knoten: a.knoten, ver: 1, status: 'pruefung' });
    assert.equal((await store.kopf(pid))?.ereignisNr, vorher?.ereignisNr);

    // pruefen fragen ohne neue Frage, aber mit offener q2: erlaubt → rueckfrage.
    await ok(WORKER, pid, { op: 'pruefen', knoten: a.knoten, ver: 1, ergebnis: 'fragen' });
    // q2 verworfen → Rueckfall auf pruefung; jetzt ohne offene Fragen: pruefen fragen ohne Fragen ist ungueltig.
    await ok(MENSCH, pid, { op: 'verwerfen', knoten: q2, ver: 1 });
    aufgabe = await knoten(pid, a.knoten);
    assert.equal(aufgabe.status, 'pruefung');
    await nein(WORKER, pid, { op: 'pruefen', knoten: a.knoten, ver: 1, ergebnis: 'fragen' }, 'ungueltig', 'keine_fragen');
    const b = await ok(WORKER, pid, { op: 'pruefen', knoten: a.knoten, ver: 1, ergebnis: 'bereit', befund: 'passt' });
    assert.deepEqual([b.status, b.wartetAuf], ['bereit', 'mensch']);
    assert.equal((await knoten(pid, a.knoten)).geprueftVer, 1);
});

test('freigeben → uebernehmen → fertig (versionen im Ereignis) → abnahme → abnehmen → erledigt', async () => {
    const pid = await neuesProjekt();
    const nr = await bereiteAufgabe(pid);
    const f = await ok(MENSCH, pid, { op: 'freigeben', knoten: nr, ver: 1 });
    assert.deepEqual([f.status, f.wartetAuf], ['freigegeben', 'worker']);
    let k = await knoten(pid, nr);
    assert.deepEqual([k.freigabeVer, k.freigabeVon], [1, 'u1']);

    const u = await ok(WORKER, pid, { op: 'uebernehmen', knoten: nr, ver: 1 });
    assert.deepEqual([u.status, u.wartetAuf], ['in_arbeit', '']);
    k = await knoten(pid, nr);
    assert.equal(k.nimmtVon, 'w1');
    assert.equal(k.nimmtSeit, uhr);

    // Nur der Halter meldet fertig.
    await nein(MENSCH, pid, { op: 'fertig', knoten: nr, ver: 1, ergebnis: 'erledigt' }, 'keine_rechte', 'nicht_halter');
    await nein(EINGANG, pid, { op: 'fertig', knoten: nr, ver: 1, ergebnis: 'erledigt' }, 'keine_rechte', 'nicht_halter');
    await nein(ANDERER, pid, { op: 'fertig', knoten: nr, ver: 1, ergebnis: 'gescheitert' }, 'keine_rechte', 'nicht_halter');
    const versionen = [
        { lineageId: 'kennel-a', versionId: 'v-123' },
        { lineageId: 'kennel-b', versionId: 'v-456' },
    ];
    const fertig = await ok(WORKER, pid, { op: 'fertig', knoten: nr, ver: 1, ergebnis: 'erledigt', befund: 'gebaut auf Zweig', versionen });
    assert.deepEqual([fertig.status, fertig.wartetAuf], ['abnahme', 'mensch']);
    k = await knoten(pid, nr);
    assert.deepEqual([k.nimmtVon, k.nimmtSeit], [null, null]);
    const [gebaut] = await store.ereignisse(pid, { grenze: 1, mitText: true });
    assert.equal(gebaut.art, 'gebaut');
    assert.deepEqual(JSON.parse(gebaut.versionen!), versionen);
    assert.equal(gebaut.text, 'gebaut auf Zweig');
    assert.equal(gebaut.wartetAuf, 'mensch');

    const ab = await ok(MENSCH, pid, { op: 'abnehmen', knoten: nr, ver: 1, kurz: 'sieht gut aus' });
    assert.deepEqual([ab.status, ab.wartetAuf], ['erledigt', '']);
    const [abgenommen] = await store.ereignisse(pid, { grenze: 1 });
    assert.deepEqual([abgenommen.art, abgenommen.kurz], ['abgenommen', 'sieht gut aus']);
    // Erledigt ist erledigt: kein Inhalt aendern, nicht verwerfen.
    await nein(MENSCH, pid, { op: 'aendern', knoten: nr, ver: 1, text: 'x' }, 'konflikt', 'status');
    await nein(MENSCH, pid, { op: 'verwerfen', knoten: nr, ver: 1 }, 'konflikt', 'status');
});

test('zurueckweisen: abnahme → rueckfrage (wartet mensch) mit Kind-Frage; sichtbar in wartet mensch; Aenderung danach → pruefung', async () => {
    const pid = await neuesProjekt();
    const nr = await bereiteAufgabe(pid);
    await ok(MENSCH, pid, { op: 'freigeben', knoten: nr, ver: 1 });
    await ok(WORKER, pid, { op: 'uebernehmen', knoten: nr, ver: 1 });
    await ok(WORKER, pid, { op: 'fertig', knoten: nr, ver: 1, ergebnis: 'erledigt' });
    const z = await ok(MENSCH, pid, { op: 'zurueckweisen', knoten: nr, ver: 1, kurz: 'falsche Farbe', text: 'bitte blau' });
    assert.deepEqual([z.status, z.wartetAuf], ['rueckfrage', 'mensch']);
    assert.equal(z.angelegt?.length, 1);
    const [angelegt, e] = await store.ereignisse(pid, { grenze: 2, mitText: true });
    assert.deepEqual([e.knotenNr, e.art, e.kurz, e.text], [nr, 'zurueckgewiesen', 'falsche Farbe', 'bitte blau']);
    assert.deepEqual([angelegt.knotenNr, angelegt.art], [z.angelegt![0], 'angelegt']);
    const frage = await knoten(pid, z.angelegt![0]);
    assert.deepEqual(
        [frage.art, frage.elternNr, frage.titel, frage.kurz, frage.text, frage.status, frage.wartetAuf],
        ['frage', nr, 'Zurueckgewiesen: Aufgabe', 'falsche Farbe', 'bitte blau', 'offen', 'mensch'],
    );
    // Die Aufgabe bleibt ueber ihre Frage in `wartet mensch` sichtbar (Aufgaben in rueckfrage tragen dort ihre Fragen).
    const wartet = await new ProjektAnsichten(store, { pid, titel: 'P' }).wartet('mensch');
    assert.ok(
        wartet.zeilen.some((zeile) => zeile.nr === frage.nr && zeile.pfad?.some((p) => p.nr === nr)),
        'Frage mit Pfad zur Aufgabe in wartet mensch',
    );
    const d = await ok(MENSCH, pid, { op: 'aendern', knoten: nr, ver: 1, text: 'Farbe: blau' });
    assert.deepEqual([d.status, d.wartetAuf, d.ver], ['pruefung', 'worker', 2]);
});

test('alter ver → konflikt mit aktuell {knoten, ver, status}, nichts geschrieben', async () => {
    const pid = await neuesProjekt();
    const a = await ok(MENSCH, pid, { op: 'anlegen', art: 'aufgabe', titel: 'A', text: 'eins' });
    await ok(MENSCH, pid, { op: 'aendern', knoten: a.knoten, ver: 1, text: 'zwei' });
    const vorher = await store.kopf(pid);
    const r = await nein(MENSCH, pid, { op: 'aendern', knoten: a.knoten, ver: 1, text: 'drei' }, 'konflikt', 'ver');
    assert.deepEqual(r.aktuell, { knoten: a.knoten, ver: 2, status: 'entwurf' });
    assert.deepEqual(Object.keys(r.aktuell!).sort(), ['knoten', 'status', 'ver']);
    const k = await knoten(pid, a.knoten);
    assert.deepEqual([k.text, k.ver], ['zwei', 2]);
    const nachher = await store.kopf(pid);
    assert.deepEqual([nachher?.ereignisNr, nachher?.knotenNr], [vorher?.ereignisNr, vorher?.knotenNr]);
    // Falscher Status (ver stimmt): auch konflikt mit aktuell.
    const s = await nein(MENSCH, pid, { op: 'freigeben', knoten: a.knoten, ver: 2 }, 'konflikt', 'status');
    assert.deepEqual(s.aktuell, { knoten: a.knoten, ver: 2, status: 'entwurf' });
    // Fehlender Knoten.
    await nein(MENSCH, pid, { op: 'vorlegen', knoten: 999, ver: 1 }, 'nicht_gefunden', 'knoten');
    // Falsche Art.
    const fr = await ok(MENSCH, pid, { op: 'anlegen', art: 'frage', titel: 'Q' });
    await nein(MENSCH, pid, { op: 'vorlegen', knoten: fr.knoten, ver: 1 }, 'ungueltig', 'art_frage');
});

test('Konflikt der Ablage selbst (bedingtes Update trifft nicht) → konflikt, aktuell nur drei Felder', () => {
    const zeile = {
        pid: 'p',
        nr: 7,
        elternNr: null,
        art: 'aufgabe',
        titel: 't',
        kurz: '',
        status: 'bereit',
        wartetAuf: 'mensch',
        ver: 3,
        geprueftVer: 3,
        freigabeVer: null,
        freigabeVon: null,
        nimmtVon: 'geheim',
        nimmtSeit: null,
        stufe: 3,
        braucht: null,
        fuer: null,
        variante: false,
        vonArt: 'agent',
        von: 'u-geheim',
        angelegtAm: 1,
        geaendertAm: 2,
    };
    const r = ProjektUebergaenge.ergebnis({ ok: false, fehler: 'konflikt', konflikt: true, nr: 7, aktuell: zeile });
    assert.deepEqual(r, { ok: false, fehler: 'konflikt', aktuell: { knoten: 7, ver: 3, status: 'bereit' } });
    assert.deepEqual(ProjektUebergaenge.ergebnis({ ok: false, fehler: 'nicht_gefunden' }), { ok: false, fehler: 'kein_projekt' });
});

test('Aenderung nach Freigabe → Rueckfall auf pruefung, Freigabe verfaellt; Kind angelegt ebenso', async () => {
    const pid = await neuesProjekt();
    const nr = await bereiteAufgabe(pid);
    await ok(MENSCH, pid, { op: 'freigeben', knoten: nr, ver: 1 });
    const d = await ok(MENSCH, pid, { op: 'aendern', knoten: nr, ver: 1, titel: 'Neuer Titel' });
    assert.deepEqual([d.status, d.wartetAuf, d.ver], ['pruefung', 'worker', 2]);
    const k = await knoten(pid, nr);
    assert.deepEqual([k.titel, k.freigabeVer, k.freigabeVon], ['Neuer Titel', null, null]);
    const letzte = await store.ereignisse(pid, { grenze: 2 });
    assert.deepEqual(
        letzte.map((e) => [e.art, e.statusNach, e.wartetAuf, e.knotenVer]),
        [
            ['rueckfall', 'pruefung', 'worker', 2],
            ['geaendert', null, 'worker', 2],
        ],
    );
    assert.equal(d.ereignis, letzte[1].nr);

    // Wieder bereit und freigegeben, dann ein Kind darunter (ueber einen Bereich): Rueckfall der naechsten Aufgabe.
    await ok(WORKER, pid, { op: 'pruefen', knoten: nr, ver: 2, ergebnis: 'bereit' });
    await ok(MENSCH, pid, { op: 'freigeben', knoten: nr, ver: 2 });
    const bereich = await ok(MENSCH, pid, { op: 'anlegen', art: 'bereich', titel: 'Teil', eltern: nr });
    assert.equal((await knoten(pid, nr)).status, 'pruefung');
    await ok(WORKER, pid, { op: 'pruefen', knoten: nr, ver: 2, ergebnis: 'bereit' });
    await ok(MENSCH, pid, { op: 'anlegen', art: 'entscheidung', titel: 'Tief', eltern: bereich.knoten });
    assert.equal((await knoten(pid, nr)).status, 'pruefung');
});

test('Rueckfall gilt nur der naechsten Aufgaben-Vorfahrin; in_arbeit bleibt in_arbeit', async () => {
    const pid = await neuesProjekt();
    const oben = await bereiteAufgabe(pid);
    const unten = await bereiteAufgabe(pid, oben);
    assert.equal((await knoten(pid, oben)).status, 'pruefung'); // das Anlegen von `unten` war eine Aenderung im Zweig
    await ok(WORKER, pid, { op: 'pruefen', knoten: oben, ver: 1, ergebnis: 'bereit' });
    // Kind unter `unten`: nur `unten` faellt zurueck, `oben` bleibt bereit.
    await ok(MENSCH, pid, { op: 'anlegen', art: 'frage', titel: 'Q', eltern: unten });
    assert.equal((await knoten(pid, unten)).status, 'pruefung');
    assert.equal((await knoten(pid, oben)).status, 'bereit');
    // aendern einer Unteraufgabe: sie selbst und die naechste Vorfahrin.
    await ok(WORKER, pid, { op: 'pruefen', knoten: unten, ver: 1, ergebnis: 'fragen' });
    await ok(MENSCH, pid, { op: 'aendern', knoten: unten, ver: 1, kurz: 'praeziser' });
    assert.equal((await knoten(pid, unten)).status, 'pruefung');
    assert.equal((await knoten(pid, oben)).status, 'pruefung');

    // in_arbeit: Kinder erlaubt, die Aufgabe bleibt in_arbeit, und es geht nicht weiter hinauf.
    const pid2 = await neuesProjekt();
    const o2 = await bereiteAufgabe(pid2);
    const u2 = await bereiteAufgabe(pid2, o2);
    await ok(WORKER, pid2, { op: 'pruefen', knoten: o2, ver: 1, ergebnis: 'bereit' });
    await ok(MENSCH, pid2, { op: 'freigeben', knoten: u2, ver: 1 });
    await ok(WORKER, pid2, { op: 'uebernehmen', knoten: u2, ver: 1 });
    await ok(MENSCH, pid2, { op: 'anlegen', art: 'frage', titel: 'Q', eltern: u2 });
    assert.equal((await knoten(pid2, u2)).status, 'in_arbeit');
    assert.equal((await knoten(pid2, o2)).status, 'bereit');
});

/** Den Stand verfaelschen (gibt es ueber die Ops nicht mehr): `ver` der Aufgabe hochsetzen, freigabeVer bleibt. */
async function verAbweichen(pid: string, nr: number): Promise<void> {
    const r = await store.aendere(pid, async (leser) => {
        const [k] = await leser.knoten([nr]);
        return { wert: null, knoten: [{ nr, erwartet: { status: k.status, ver: k.ver }, setze: { ver: k.ver + 1 } }] };
    });
    assert.ok(r.ok);
}

test('in_arbeit: Inhalt gesperrt, auch fuer den Halter; Kinder erlaubt; zuruecksetzen je nach freigabeVer', async () => {
    const pid = await neuesProjekt();
    const nr = await bereiteAufgabe(pid);
    await ok(MENSCH, pid, { op: 'freigeben', knoten: nr, ver: 1 });
    await ok(WORKER, pid, { op: 'uebernehmen', knoten: nr, ver: 1 });
    const vorher = await store.kopf(pid);
    for (const feld of [{ titel: 'Anderer Titel' }, { kurz: 'anders' }, { text: 'Notiz des Workers' }]) {
        const g = await nein(WORKER, pid, { op: 'aendern', knoten: nr, ver: 1, ...feld }, 'konflikt', 'gesperrt');
        assert.deepEqual(g.aktuell, { knoten: nr, ver: 1, status: 'in_arbeit' });
    }
    await nein(MENSCH, pid, { op: 'aendern', knoten: nr, ver: 1, text: 'x' }, 'konflikt', 'gesperrt');
    const nachher = await store.kopf(pid);
    assert.deepEqual([nachher?.ereignisNr, nachher?.knotenNr], [vorher?.ereignisNr, vorher?.knotenNr]);
    let k = await knoten(pid, nr);
    assert.deepEqual([k.titel, k.text, k.ver, k.status], ['Aufgabe', 'Was zu tun ist', 1, 'in_arbeit']);
    await nein(MENSCH, pid, { op: 'verwerfen', knoten: nr, ver: 1 }, 'konflikt', 'status');
    // Kinder darunter bleiben erlaubt (Notiz, Teilaufgabe), die Aufgabe bleibt in_arbeit, ver und Freigabe bleiben.
    await ok(WORKER, pid, { op: 'anlegen', art: 'bereich', titel: 'Notiz', eltern: nr });
    await ok(WORKER, pid, { op: 'anlegen', art: 'aufgabe', titel: 'Teil', eltern: nr });
    k = await knoten(pid, nr);
    assert.deepEqual([k.status, k.ver, k.freigabeVer], ['in_arbeit', 1, 1]);

    // zuruecksetzen ohne Abweichung → freigegeben (freigabeVer == ver), Halter frei.
    const z = await ok(MENSCH, pid, { op: 'zuruecksetzen', knoten: nr });
    assert.deepEqual([z.status, z.wartetAuf], ['freigegeben', 'worker']);
    k = await knoten(pid, nr);
    assert.deepEqual([k.nimmtVon, k.nimmtSeit, k.freigabeVer], [null, null, 1]);
    const [rf] = await store.ereignisse(pid, { grenze: 1 });
    assert.deepEqual([rf.art, rf.statusVon, rf.statusNach], ['rueckfall', 'in_arbeit', 'freigegeben']);

    // Abweichung erzwungen (ver 2, freigabeVer 1): zuruecksetzen → pruefung, die Freigabe verfaellt.
    await ok(WORKER, pid, { op: 'uebernehmen', knoten: nr, ver: 1 });
    await verAbweichen(pid, nr);
    const z2 = await ok(MENSCH, pid, { op: 'zuruecksetzen', knoten: nr });
    assert.deepEqual([z2.status, z2.wartetAuf], ['pruefung', 'worker']);
    k = await knoten(pid, nr);
    assert.deepEqual([k.freigabeVer, k.nimmtVon], [null, null]);
    await nein(MENSCH, pid, { op: 'zuruecksetzen', knoten: nr }, 'konflikt', 'status');
});

test('uebernehmen nur bei freigabeVer == ver; anonym nie', async () => {
    const pid = await neuesProjekt();
    const nr = await bereiteAufgabe(pid);
    await ok(MENSCH, pid, { op: 'freigeben', knoten: nr, ver: 1 });
    await nein(EINGANG, pid, { op: 'uebernehmen', knoten: nr, ver: 1 }, 'keine_rechte', 'anonym');
    // Den Stand verfaelschen (gibt es ueber die Ops nicht): freigabeVer zeigt auf eine alte Version.
    const r = await store.aendere(pid, async (leser) => {
        const [k] = await leser.knoten([nr]);
        return { wert: null, knoten: [{ nr, erwartet: { status: k.status, ver: k.ver }, setze: { freigabeVer: 0 } }] };
    });
    assert.ok(r.ok);
    const ab = await nein(WORKER, pid, { op: 'uebernehmen', knoten: nr, ver: 1 }, 'konflikt', 'freigabe_veraltet');
    assert.deepEqual(ab.aktuell, { knoten: nr, ver: 1, status: 'freigegeben' });
    assert.equal((await knoten(pid, nr)).status, 'freigegeben');
});

test('fertig fragen / gescheitert: Fragen als Kinder, rueckfrage, kein Rueckfall, Halter frei', async () => {
    const pid = await neuesProjekt();
    const nr = await bereiteAufgabe(pid);
    await ok(MENSCH, pid, { op: 'freigeben', knoten: nr, ver: 1 });
    await ok(WORKER, pid, { op: 'uebernehmen', knoten: nr, ver: 1 });
    await nein(WORKER, pid, { op: 'fertig', knoten: nr, ver: 1, ergebnis: 'fragen' }, 'ungueltig', 'keine_fragen');
    const g = await ok(WORKER, pid, { op: 'fertig', knoten: nr, ver: 1, ergebnis: 'gescheitert', befund: 'Build bricht ab: Typfehler' });
    assert.deepEqual([g.status, g.wartetAuf], ['rueckfrage', 'mensch']);
    assert.equal(g.angelegt?.length, 1);
    const frage = await knoten(pid, g.angelegt![0]);
    assert.deepEqual(
        [frage.art, frage.titel, frage.text, frage.status],
        ['frage', 'Gescheitert: Aufgabe', 'Build bricht ab: Typfehler', 'offen'],
    );
    assert.equal((await knoten(pid, nr)).nimmtVon, null);
    const arten = await ereignisArten(pid);
    assert.deepEqual(arten.slice(-2), [`${nr}:gescheitert`, `${frage.nr}:angelegt`]);
    assert.equal(arten.filter((a) => a.endsWith(':rueckfall')).length, 0);
});

test('verwerfen je Art; erledigen Bereich/Entscheidung; Frage nur offen', async () => {
    const pid = await neuesProjekt();
    const b = await ok(MENSCH, pid, { op: 'anlegen', art: 'bereich', titel: 'B' });
    const e = await ok(MENSCH, pid, { op: 'anlegen', art: 'entscheidung', titel: 'E' });
    const f = await ok(MENSCH, pid, { op: 'anlegen', art: 'frage', titel: 'F' });
    const a = await ok(MENSCH, pid, { op: 'anlegen', art: 'aufgabe', titel: 'A' });
    assert.deepEqual((await ok(MENSCH, pid, { op: 'erledigen', knoten: b.knoten, ver: 1 })).status, 'erledigt');
    assert.deepEqual((await ok(MENSCH, pid, { op: 'verwerfen', knoten: e.knoten, ver: 1 })).status, 'verworfen');
    await nein(MENSCH, pid, { op: 'erledigen', knoten: a.knoten, ver: 1 }, 'ungueltig', 'art_aufgabe');
    await nein(MENSCH, pid, { op: 'erledigen', knoten: b.knoten, ver: 1 }, 'konflikt', 'status');
    await ok(MENSCH, pid, { op: 'antworten', knoten: f.knoten, ver: 1, text: 'ja' });
    await nein(MENSCH, pid, { op: 'verwerfen', knoten: f.knoten, ver: 1 }, 'konflikt', 'status');
    await nein(MENSCH, pid, { op: 'antworten', knoten: f.knoten, ver: 1, text: 'nochmal' }, 'konflikt', 'status');
    const v = await ok(MENSCH, pid, { op: 'verwerfen', knoten: a.knoten, ver: 1 });
    assert.deepEqual([v.status, v.wartetAuf], ['verworfen', '']);
});

test('eingang_uebernehmen: neuer Knoten aus dem Eingang, Eingang uebernommen, Rueckfall der Eltern-Aufgabe', async () => {
    const pid = await neuesProjekt();
    const nr = await bereiteAufgabe(pid);
    const e = await ok(EINGANG, pid, { op: 'einwerfen', titel: 'Knopf fehlt', kurz: 'unten rechts', text: 'Langer Bericht' });
    const u = await ok(MENSCH, pid, { op: 'eingang_uebernehmen', knoten: e.knoten, ver: 1, als: 'frage', eltern: nr });
    assert.notEqual(u.knoten, e.knoten);
    assert.deepEqual([u.status, u.wartetAuf], ['offen', 'mensch']);
    const neu = await knoten(pid, u.knoten);
    assert.deepEqual(
        [neu.art, neu.titel, neu.kurz, neu.text, neu.elternNr, neu.vonArt, neu.von],
        ['frage', 'Knopf fehlt', 'unten rechts', 'Langer Bericht', nr, 'agent', 'u1'],
    );
    const ein = await knoten(pid, e.knoten);
    assert.deepEqual([ein.status, ein.wartetAuf], ['uebernommen', '']);
    assert.equal((await knoten(pid, nr)).status, 'pruefung');
    await nein(MENSCH, pid, { op: 'eingang_uebernehmen', knoten: e.knoten, ver: 1, als: 'aufgabe' }, 'konflikt', 'status');
    await nein(MENSCH, pid, { op: 'eingang_uebernehmen', knoten: nr, ver: 1, als: 'aufgabe' }, 'ungueltig', 'art_aufgabe');
    // Als Aufgabe auf oberster Ebene.
    const e2 = await ok(EINGANG, pid, { op: 'einwerfen', titel: 'Idee' });
    const u2 = await ok(MENSCH, pid, { op: 'eingang_uebernehmen', knoten: e2.knoten, ver: 1, als: 'aufgabe' });
    assert.deepEqual([u2.status, u2.wartetAuf, (await knoten(pid, u2.knoten)).elternNr], ['entwurf', '', null]);
});

test('jede Zeile der Uebergangstabelle: falscher Ausgangsstatus wird abgelehnt', async () => {
    const pid = await neuesProjekt();
    const a = await ok(MENSCH, pid, { op: 'anlegen', art: 'aufgabe', titel: 'A' }); // entwurf
    for (const anfrage of [
        { op: 'pruefen', ergebnis: 'bereit' },
        { op: 'freigeben' },
        { op: 'uebernehmen' },
        { op: 'abnehmen' },
        { op: 'zurueckweisen' },
    ]) {
        await nein(WORKER, pid, { ...anfrage, knoten: a.knoten, ver: 1 }, 'konflikt', 'status');
    }
    await nein(WORKER, pid, { op: 'fertig', knoten: a.knoten, ver: 1, ergebnis: 'erledigt' }, 'konflikt', 'status');
    await nein(MENSCH, pid, { op: 'zuruecksetzen', knoten: a.knoten }, 'konflikt', 'status');
});

test('fertig fragen: Fragen als Kinder, rueckfrage, Halter frei, kein Rueckfall', async () => {
    const pid = await neuesProjekt();
    const nr = await bereiteAufgabe(pid);
    await ok(MENSCH, pid, { op: 'freigeben', knoten: nr, ver: 1 });
    await ok(WORKER, pid, { op: 'uebernehmen', knoten: nr, ver: 1 });
    const vorher = (await store.kopf(pid))!.ereignisNr;
    const f = await ok(WORKER, pid, {
        op: 'fertig',
        knoten: nr,
        ver: 1,
        ergebnis: 'fragen',
        befund: 'zwei Punkte offen',
        fragen: [{ titel: 'A?' }, { titel: 'B?' }],
    });
    assert.deepEqual([f.status, f.wartetAuf, f.angelegt?.length], ['rueckfrage', 'mensch', 2]);
    const k = await knoten(pid, nr);
    assert.deepEqual([k.status, k.nimmtVon, k.nimmtSeit], ['rueckfrage', null, null]);
    const neu = (await store.ereignisseAb(pid, vorher, 100)).map((e) => `${e.knotenNr}:${e.art}`);
    assert.deepEqual(neu, [`${nr}:geprueft_fragen`, `${f.angelegt![0]}:angelegt`, `${f.angelegt![1]}:angelegt`]);
});

test('fertig erledigt und abnehmen nur bei freigabeVer == ver (zweite Sperre); normaler Ablauf laesst ver stehen', async () => {
    const pid = await neuesProjekt();
    const nr = await bereiteAufgabe(pid);
    await ok(MENSCH, pid, { op: 'freigeben', knoten: nr, ver: 1 });
    await ok(WORKER, pid, { op: 'uebernehmen', knoten: nr, ver: 1 });
    assert.deepEqual([(await knoten(pid, nr)).ver, (await knoten(pid, nr)).freigabeVer], [1, 1]);
    await verAbweichen(pid, nr);
    // Mit der aktuellen ver (2): nicht `ver`, sondern die Freigabe ist veraltet.
    const f = await nein(WORKER, pid, { op: 'fertig', knoten: nr, ver: 2, ergebnis: 'erledigt' }, 'konflikt', 'freigabe_veraltet');
    assert.deepEqual(f.aktuell, { knoten: nr, ver: 2, status: 'in_arbeit' });
    assert.equal((await knoten(pid, nr)).status, 'in_arbeit');
    // fertig fragen bleibt moeglich (geht zurueck zum Menschen, baut nichts ab).
    await ok(WORKER, pid, { op: 'fertig', knoten: nr, ver: 2, ergebnis: 'fragen', fragen: [{ titel: 'Welche Version?' }] });

    // abnehmen: Abweichung in abnahme erzwungen → konflikt, Aufgabe bleibt in abnahme.
    const pid2 = await neuesProjekt();
    const nr2 = await bereiteAufgabe(pid2);
    await ok(MENSCH, pid2, { op: 'freigeben', knoten: nr2, ver: 1 });
    await ok(WORKER, pid2, { op: 'uebernehmen', knoten: nr2, ver: 1 });
    await ok(WORKER, pid2, { op: 'fertig', knoten: nr2, ver: 1, ergebnis: 'erledigt' });
    assert.deepEqual([(await knoten(pid2, nr2)).ver, (await knoten(pid2, nr2)).freigabeVer], [1, 1]);
    await verAbweichen(pid2, nr2);
    const a = await nein(MENSCH, pid2, { op: 'abnehmen', knoten: nr2, ver: 2 }, 'konflikt', 'freigabe_veraltet');
    assert.deepEqual(a.aktuell, { knoten: nr2, ver: 2, status: 'abnahme' });
    assert.equal((await knoten(pid2, nr2)).status, 'abnahme');
    // Zurueckweisen geht trotzdem (fuehrt zurueck in den Kreislauf).
    await ok(MENSCH, pid2, { op: 'zurueckweisen', knoten: nr2, ver: 2, kurz: 'nicht die freigegebene Fassung' });
});

test('Rueckfall aus abnahme: Kind angelegt → pruefung; Inhalt der Aufgabe in abnahme gesperrt', async () => {
    const pid = await neuesProjekt();
    const nr = await bereiteAufgabe(pid);
    await ok(MENSCH, pid, { op: 'freigeben', knoten: nr, ver: 1 });
    await ok(WORKER, pid, { op: 'uebernehmen', knoten: nr, ver: 1 });
    await ok(WORKER, pid, { op: 'fertig', knoten: nr, ver: 1, ergebnis: 'erledigt' });
    await ok(MENSCH, pid, { op: 'anlegen', art: 'frage', titel: 'Noch was', eltern: nr });
    let k = await knoten(pid, nr);
    assert.deepEqual([k.status, k.wartetAuf, k.ver], ['pruefung', 'worker', 1]);

    const pid2 = await neuesProjekt();
    const nr2 = await bereiteAufgabe(pid2);
    await ok(MENSCH, pid2, { op: 'freigeben', knoten: nr2, ver: 1 });
    await ok(WORKER, pid2, { op: 'uebernehmen', knoten: nr2, ver: 1 });
    await ok(WORKER, pid2, { op: 'fertig', knoten: nr2, ver: 1, ergebnis: 'erledigt' });
    const g = await nein(MENSCH, pid2, { op: 'aendern', knoten: nr2, ver: 1, text: 'anders' }, 'konflikt', 'gesperrt');
    assert.deepEqual(g.aktuell, { knoten: nr2, ver: 1, status: 'abnahme' });
    k = await knoten(pid2, nr2);
    assert.deepEqual([k.status, k.wartetAuf, k.ver, k.text], ['abnahme', 'mensch', 1, 'Was zu tun ist']);
    // Der freigegebene Stand wird abgenommen.
    assert.equal((await ok(MENSCH, pid2, { op: 'abnehmen', knoten: nr2, ver: 1 })).status, 'erledigt');
});

test('verwerfen: Eingang in neu ja; schon verworfene Aufgabe → konflikt', async () => {
    const pid = await neuesProjekt();
    const e = await ok(EINGANG, pid, { op: 'einwerfen', titel: 'Spam' });
    const v = await ok(MENSCH, pid, { op: 'verwerfen', knoten: e.knoten, ver: 1 });
    assert.deepEqual([v.status, v.wartetAuf], ['verworfen', '']);
    const a = await ok(MENSCH, pid, { op: 'anlegen', art: 'aufgabe', titel: 'A' });
    await ok(MENSCH, pid, { op: 'verwerfen', knoten: a.knoten, ver: 1 });
    const r = await nein(MENSCH, pid, { op: 'verwerfen', knoten: a.knoten, ver: 1 }, 'konflikt', 'status');
    assert.deepEqual(r.aktuell, { knoten: a.knoten, ver: 1, status: 'verworfen' });
});

// ------------------------------------------------------------------ Ansichten

function liste(r: ProjektErgebnis<unknown>): ProjektListeDaten {
    assert.ok(r.ok, r.ok ? '' : `${r.fehler}/${r.grund ?? ''}`);
    return (r as { daten: ProjektListeDaten }).daten;
}

test('Ansichten: Ueberblick mit Zaehlern, wartet mit Pfad, Teilbaum, Detail mit Ausschnitt, Verlauf mit Fortsetzung', async () => {
    const pid = await neuesProjekt();
    const bereich = await ok(MENSCH, pid, { op: 'anlegen', art: 'bereich', titel: 'Oberflaeche' });
    const aufgabe = await ok(MENSCH, pid, {
        op: 'anlegen',
        art: 'aufgabe',
        titel: 'Knopf',
        eltern: bereich.knoten,
        text: 'x'.repeat(7000),
    });
    await ok(MENSCH, pid, { op: 'vorlegen', knoten: aufgabe.knoten, ver: 1 });
    const p = await ok(WORKER, pid, {
        op: 'pruefen',
        knoten: aufgabe.knoten,
        ver: 1,
        ergebnis: 'fragen',
        fragen: [{ titel: 'Farbe?' }, { titel: 'Groesse?' }],
    });
    const [q1] = p.angelegt!;
    await ok(MENSCH, pid, { op: 'antworten', knoten: q1, ver: 1, text: 'blau' }); // Aufgabe → pruefung
    const eingang = await ok(EINGANG, pid, { op: 'einwerfen', titel: 'Feedback' });
    const kopf = (await store.kopf(pid))!;
    const ansichten = new ProjektAnsichten(store, kopf);

    // ueberblick: oberste Ebene, Zaehler je Zweig (aus der schlanken Sicht).
    const ue = liste(await ansichten.zeige({}));
    assert.deepEqual(Object.keys(ue).sort(), ['ansicht', 'knoten', 'titel', 'weitere', 'zeilen']);
    assert.equal(ue.ansicht, 'ueberblick');
    assert.equal(ue.titel, kopf.titel);
    assert.deepEqual(
        ue.zeilen.map((z) => [z.nr, z.art, z.status]),
        [
            [bereich.knoten, 'bereich', 'offen'],
            [eingang.knoten, 'eingang', 'neu'],
        ],
    );
    assert.deepEqual(Object.keys(ue.zeilen[0]).sort(), ['art', 'nr', 'status', 'titel', 'ver', 'wartetAuf', 'zaehler']);
    // Zweig Oberflaeche: Bereich offen, Aufgabe pruefung (worker), q1 beantwortet, q2 offen (mensch).
    assert.deepEqual(ue.zeilen[0].zaehler, { wartetMensch: 1, wartetWorker: 1, offen: 3, inArbeit: 0, erledigt: 1 });
    assert.deepEqual(ue.zeilen[1].zaehler, { wartetMensch: 1, wartetWorker: 0, offen: 1, inArbeit: 0, erledigt: 0 });
    assert.equal(ue.weitere, 0);

    // wartet mensch: neueste zuerst, mit Pfad.
    const wm = liste(await ansichten.zeige({ ansicht: 'wartet', auf: 'mensch' }));
    assert.equal(wm.auf, 'mensch');
    assert.deepEqual(
        wm.zeilen.map((z) => z.titel),
        ['Feedback', 'Groesse?'],
    );
    assert.deepEqual(wm.zeilen[1].pfad, [
        { nr: bereich.knoten, titel: 'Oberflaeche' },
        { nr: aufgabe.knoten, titel: 'Knopf' },
    ]);
    assert.deepEqual(wm.zeilen[0].pfad, []);
    const ww = liste(await ansichten.zeige({ ansicht: 'wartet', auf: 'worker' }));
    assert.deepEqual(
        ww.zeilen.map((z) => [z.nr, z.status]),
        [[aufgabe.knoten, 'pruefung']],
    );

    // Eine Aufgabe in rueckfrage fehlt in `wartet mensch` (ihre Fragen tragen den Pfad).
    await ok(WORKER, pid, { op: 'pruefen', knoten: aufgabe.knoten, ver: 1, ergebnis: 'fragen' });
    const wm2 = liste(await ansichten.zeige({ ansicht: 'wartet', auf: 'mensch' }));
    assert.ok(!wm2.zeilen.some((z) => z.nr === aufgabe.knoten));

    // knoten: Teilbaum, Standard tiefe 1.
    const tb = liste(await ansichten.zeige({ ansicht: 'knoten', knoten: bereich.knoten }));
    assert.deepEqual(
        tb.zeilen.map((z) => z.nr),
        [aufgabe.knoten],
    );
    assert.equal(tb.knoten, bereich.knoten);
    const tb2 = liste(await ansichten.zeige({ ansicht: 'knoten', knoten: bereich.knoten, tiefe: 2 }));
    assert.deepEqual(
        tb2.zeilen.map((z) => z.nr),
        [aufgabe.knoten, ...p.angelegt!],
    );
    assert.deepEqual(
        liste(await ansichten.zeige({ ansicht: 'knoten' })).zeilen.map((z) => z.nr),
        [bereich.knoten, eingang.knoten],
    );
    const fehlt = await ansichten.zeige({ ansicht: 'knoten', knoten: 99 });
    assert.deepEqual(fehlt, { ok: false, fehler: 'nicht_gefunden', grund: 'knoten' });

    // detail: Ausschnitt 3000 ab `ab`, Fortsetzung, Ereignisse (neueste zuerst), offene Kind-Fragen, Pfad.
    const dr = await ansichten.zeige({ ansicht: 'detail', knoten: aufgabe.knoten });
    assert.ok(dr.ok);
    const d = (dr as { daten: ProjektDetailDaten }).daten;
    assert.deepEqual(Object.keys(d).sort(), ['ansicht', 'ereignisse', 'fortsetzung', 'fragen', 'knoten', 'text', 'textAb', 'textGesamt']);
    assert.deepEqual(Object.keys(d.knoten).sort(), [
        'art',
        'freigabeVer',
        'genommen',
        'geprueftVer',
        'kurz',
        'nr',
        'pfad',
        'status',
        'titel',
        'ver',
        'vonDir',
        'wartetAuf',
    ]);
    assert.deepEqual([d.text.length, d.textAb, d.textGesamt, d.fortsetzung], [3000, 0, 7000, 3000]);
    assert.deepEqual(d.knoten.pfad, [{ nr: bereich.knoten, titel: 'Oberflaeche' }]);
    assert.deepEqual(
        d.fragen.map((f) => f.titel),
        ['Groesse?'],
    );
    assert.deepEqual(
        d.ereignisse.map((e) => e.art),
        ['geprueft_fragen', 'rueckfall', 'geprueft_fragen', 'vorgelegt', 'angelegt'],
    );
    assert.deepEqual(Object.keys(d.ereignisse[0]).sort(), ['am', 'art', 'knoten', 'kurz', 'nr', 'statusNach', 'vonArt']);
    const d2 = ((await ansichten.zeige({ ansicht: 'detail', knoten: aufgabe.knoten, ab: 6000 })) as { daten: ProjektDetailDaten }).daten;
    assert.deepEqual([d2.text.length, d2.textAb, d2.fortsetzung], [1000, 6000, null]);
    assert.deepEqual(await ansichten.zeige({ ansicht: 'detail' }), { ok: false, fehler: 'ungueltig', grund: 'knoten' });

    // verlauf: absteigend, n, Fortsetzung = kleinste gelieferte Nr; mit knoten nur der Zweig.
    const v1 = ((await ansichten.zeige({ ansicht: 'verlauf', n: 3 })) as { daten: ProjektVerlaufDaten }).daten;
    assert.deepEqual(Object.keys(v1).sort(), ['ansicht', 'ereignisse', 'fortsetzung', 'knoten']);
    const alle = (await store.ereignisseAb(pid, 0, 1000)).map((e) => e.nr).reverse();
    assert.deepEqual(
        v1.ereignisse.map((e) => e.nr),
        alle.slice(0, 3),
    );
    assert.equal(v1.fortsetzung, alle[2]);
    const v2 = ((await ansichten.zeige({ ansicht: 'verlauf', n: 50, vor: v1.fortsetzung })) as { daten: ProjektVerlaufDaten }).daten;
    assert.deepEqual(
        v2.ereignisse.map((e) => e.nr),
        alle.slice(3),
    );
    assert.equal(v2.fortsetzung, null);
    const vz = ((await ansichten.zeige({ ansicht: 'verlauf', knoten: bereich.knoten, n: 50 })) as { daten: ProjektVerlaufDaten }).daten;
    assert.equal(vz.knoten, bereich.knoten);
    assert.ok(vz.ereignisse.length > 0);
    assert.ok(vz.ereignisse.every((e) => [bereich.knoten, aufgabe.knoten, ...p.angelegt!].includes(e.knoten)));

    // Ungueltiges
    assert.deepEqual(await ansichten.zeige({ ansicht: 'alles' }), { ok: false, fehler: 'ungueltig', grund: 'ansicht' });
    assert.deepEqual(await ansichten.zeige({ ansicht: 'wartet', auf: 'niemand' }), { ok: false, fehler: 'ungueltig', grund: 'auf' });
    assert.deepEqual(await ansichten.zeige({ op: 'anlegen' }), { ok: false, fehler: 'ungueltig', grund: 'op' });
});

test('Ansichten: Listen hoechstens 30 Zeilen, `weitere` zaehlt den Rest; verlauf hoechstens 50', async () => {
    const pid = await neuesProjekt();
    for (let i = 0; i < 33; i++) await ok(EINGANG, pid, { op: 'einwerfen', titel: `E${i}` });
    const ansichten = new ProjektAnsichten(store, (await store.kopf(pid))!);
    const ue = liste(await ansichten.zeige({ ansicht: 'ueberblick' }));
    assert.deepEqual([ue.zeilen.length, ue.weitere], [30, 3]);
    const wm = liste(await ansichten.zeige({ ansicht: 'wartet' }));
    assert.deepEqual([wm.zeilen.length, wm.weitere, wm.zeilen[0].titel], [30, 3, 'E32']);
    for (let i = 0; i < 20; i++) await ok(EINGANG, pid, { op: 'einwerfen', titel: `F${i}` });
    const v = ((await ansichten.zeige({ ansicht: 'verlauf', n: 500 })) as { daten: ProjektVerlaufDaten }).daten;
    assert.equal(v.ereignisse.length, 50);
    assert.notEqual(v.fortsetzung, null);
});

/** Eine Kette von Bereichen direkt einspielen: K(ab) oben, jeder weitere unter dem vorigen. Liefert die Nummern. */
async function saeeKette(pid: string, laenge: number, eltern: number | null = null): Promise<number[]> {
    const kopf = (await store.kopf(pid))!;
    const nrs = Array.from({ length: laenge }, (_, i) => kopf.knotenNr + 1 + i);
    await projektTabellen(speicher).projektKnoten.createMany({
        data: nrs.map((nr, i) => ({
            pid,
            nr,
            elternNr: i === 0 ? eltern : nrs[i - 1],
            art: 'bereich',
            titel: `T${nr}`,
            kurz: '',
            text: '',
            status: 'offen',
            wartetAuf: '',
            vonArt: 'agent',
            von: 'u1',
            angelegtAm: BigInt(uhr),
            geaendertAm: BigInt(uhr),
        })),
    });
    await projektTabellen(speicher).projektKopf.update({ where: { pid }, data: { knotenNr: kopf.knotenNr + laenge } });
    return nrs;
}

test('Tiefe: unter einem Knoten der Tiefe 50 wird nichts angelegt (zu_tief), unter 49 schon; auch eingang_uebernehmen', async () => {
    assert.equal(MAX_TIEFE_KNOTEN, 50);
    const pid = await neuesProjekt();
    const kette = await saeeKette(pid, MAX_TIEFE_KNOTEN); // Tiefen 1..50
    const vorher = await store.kopf(pid);
    await nein(MENSCH, pid, { op: 'anlegen', art: 'frage', titel: 'zu tief', eltern: kette[49] }, 'ungueltig', 'zu_tief');
    const e = await ok(EINGANG, pid, { op: 'einwerfen', titel: 'Hinweis' });
    await nein(
        MENSCH,
        pid,
        { op: 'eingang_uebernehmen', knoten: e.knoten, ver: 1, als: 'frage', eltern: kette[49] },
        'ungueltig',
        'zu_tief',
    );
    assert.equal((await store.kopf(pid))!.knotenNr, vorher!.knotenNr + 1); // nur der Eingang
    // Tiefe 49: der neue Knoten landet auf Tiefe 50.
    const neu = await ok(MENSCH, pid, { op: 'anlegen', art: 'frage', titel: 'gerade noch', eltern: kette[48] });
    assert.equal((await knoten(pid, neu.knoten)).elternNr, kette[48]);
    await nein(MENSCH, pid, { op: 'anlegen', art: 'bereich', titel: 'darunter', eltern: neu.knoten }, 'ungueltig', 'zu_tief');
    await ok(MENSCH, pid, { op: 'eingang_uebernehmen', knoten: e.knoten, ver: 1, als: 'frage', eltern: kette[48] });
    // Oberste Ebene (Tiefe 1) als Eltern: selbstverstaendlich.
    await ok(MENSCH, pid, { op: 'anlegen', art: 'frage', titel: 'flach', eltern: kette[0] });
});

test('Eingaenge: hoechstens 200 offene je Projekt; uebernommene und verworfene zaehlen nicht', async () => {
    assert.equal(MAX_OFFENE_EINGAENGE_JE_PROJEKT, 200);
    const pid = await neuesProjekt();
    const kopf = (await store.kopf(pid))!;
    await projektTabellen(speicher).projektKnoten.createMany({
        data: Array.from({ length: MAX_OFFENE_EINGAENGE_JE_PROJEKT - 1 }, (_, i) => ({
            pid,
            nr: kopf.knotenNr + 1 + i,
            elternNr: null,
            art: 'eingang',
            titel: `E${i}`,
            kurz: '',
            text: '',
            status: 'neu',
            wartetAuf: 'mensch',
            vonArt: 'eingang',
            von: '',
            angelegtAm: BigInt(uhr),
            geaendertAm: BigInt(uhr),
        })),
    });
    await projektTabellen(speicher).projektKopf.update({
        where: { pid },
        data: { knotenNr: kopf.knotenNr + MAX_OFFENE_EINGAENGE_JE_PROJEKT - 1 },
    });
    const letzter = await ok(EINGANG, pid, { op: 'einwerfen', titel: 'der 200.' });
    const vorher = await store.kopf(pid);
    await nein(EINGANG, pid, { op: 'einwerfen', titel: 'der 201.' }, 'ungueltig', 'zu_viele_eingaenge');
    const nachher = await store.kopf(pid);
    assert.deepEqual([nachher?.knotenNr, nachher?.ereignisNr], [vorher?.knotenNr, vorher?.ereignisNr]);
    // Einen verwerfen, einen uebernehmen: wieder Platz fuer zwei.
    await ok(MENSCH, pid, { op: 'verwerfen', knoten: letzter.knoten, ver: 1 });
    await ok(MENSCH, pid, { op: 'eingang_uebernehmen', knoten: kopf.knotenNr + 1, ver: 1, als: 'frage' });
    await ok(EINGANG, pid, { op: 'einwerfen', titel: 'wieder' });
    await ok(EINGANG, pid, { op: 'einwerfen', titel: 'und noch einer' });
    await nein(EINGANG, pid, { op: 'einwerfen', titel: 'zu viel' }, 'ungueltig', 'zu_viele_eingaenge');
});

/** `anzahl` Bereiche auf oberster Ebene direkt in die Ablage (statt echter Laeufe); liefert ihre Nummern. */
async function saeeFlach(pid: string, anzahl: number, status = 'offen'): Promise<number[]> {
    const kopf = (await store.kopf(pid))!;
    const nrs = Array.from({ length: anzahl }, (_, i) => kopf.knotenNr + 1 + i);
    for (let i = 0; i < nrs.length; i += 500) {
        await projektTabellen(speicher).projektKnoten.createMany({
            data: nrs.slice(i, i + 500).map((nr) => ({
                pid,
                nr,
                elternNr: null,
                art: 'bereich',
                titel: `B${nr}`,
                kurz: '',
                text: '',
                status,
                wartetAuf: '',
                vonArt: 'agent',
                von: 'u1',
                angelegtAm: BigInt(uhr),
                geaendertAm: BigInt(uhr),
            })),
        });
    }
    await projektTabellen(speicher).projektKopf.update({ where: { pid }, data: { knotenNr: kopf.knotenNr + anzahl } });
    return nrs;
}

/** Knoten, die fuer die Grenze zaehlen (alle ausser verworfen). */
async function lebende(pid: string): Promise<number> {
    return projektTabellen(speicher).projektKnoten.count({ where: { pid, status: { not: 'verworfen' } } });
}

/** Eine Aufgabe bis freigegeben, in_arbeit (Halter WORKER) oder abnahme. */
async function aufgabeIn(pid: string, ziel: 'freigegeben' | 'in_arbeit' | 'abnahme', eltern?: number): Promise<number> {
    const nr = await bereiteAufgabe(pid, eltern);
    await ok(MENSCH, pid, { op: 'freigeben', knoten: nr, ver: 1 });
    if (ziel === 'freigegeben') return nr;
    await ok(WORKER, pid, { op: 'uebernehmen', knoten: nr, ver: 1 });
    if (ziel === 'in_arbeit') return nr;
    await ok(WORKER, pid, { op: 'fertig', knoten: nr, ver: 1, ergebnis: 'erledigt' });
    return nr;
}

/** Eine Aufgabe in pruefung (angelegt und vorgelegt). */
async function aufgabeInPruefung(pid: string, eltern?: number): Promise<number> {
    const a = await ok(MENSCH, pid, { op: 'anlegen', art: 'aufgabe', titel: 'Pruefen', ...(eltern ? { eltern } : {}) });
    await ok(MENSCH, pid, { op: 'vorlegen', knoten: a.knoten, ver: 1 });
    return a.knoten;
}

test('Knoten je Projekt: hoechstens MAX_KNOTEN_JE_PROJEKT nicht verworfene; Verworfenes zaehlt nicht, Nummern laufen weiter', async () => {
    assert.equal(MAX_KNOTEN_JE_PROJEKT, 2000);
    const pid = await neuesProjekt();
    // Der Zaehler des Kopfes ist keine Anzahl mehr: 5000 vergebene Nummern ohne Zeilen hindern nichts.
    await projektTabellen(speicher).projektKopf.update({ where: { pid }, data: { knotenNr: 5000 } });
    const [erster] = await saeeFlach(pid, MAX_KNOTEN_JE_PROJEKT - 1);
    const d = await ok(MENSCH, pid, { op: 'anlegen', art: 'bereich', titel: 'der 2000.' });
    assert.equal(d.knoten, 5000 + MAX_KNOTEN_JE_PROJEKT);
    await nein(MENSCH, pid, { op: 'anlegen', art: 'bereich', titel: 'der 2001.' }, 'ungueltig', 'zu_viele_knoten');
    await nein(EINGANG, pid, { op: 'einwerfen', titel: 'Hinweis' }, 'ungueltig', 'zu_viele_knoten');
    // Aendern ohne neue Knoten geht weiter.
    await ok(MENSCH, pid, { op: 'aendern', knoten: erster, ver: 1, kurz: 'noch moeglich' });
    // Verwerfen gibt Platz frei — genau fuer einen.
    await ok(MENSCH, pid, { op: 'verwerfen', knoten: erster, ver: 2 });
    const e = await ok(EINGANG, pid, { op: 'einwerfen', titel: 'wieder Platz' });
    assert.equal(e.knoten, 5000 + MAX_KNOTEN_JE_PROJEKT + 1);
    await nein(MENSCH, pid, { op: 'anlegen', art: 'bereich', titel: 'zu viel' }, 'ungueltig', 'zu_viele_knoten');
    // Der verworfene Eingang zaehlt auch nicht.
    await ok(MENSCH, pid, { op: 'verwerfen', knoten: e.knoten, ver: 1 });
    await ok(MENSCH, pid, { op: 'anlegen', art: 'bereich', titel: 'wieder der 2000.' });
    assert.equal(await lebende(pid), MAX_KNOTEN_JE_PROJEKT);
});

test('Nira F3: an der Grenze nutzen nur die Pflicht-Ops die Reserve (zurueckweisen, fertig, pruefen fragen)', async () => {
    assert.equal(KNOTEN_RESERVE_PFLICHT, 50);
    const pid = await neuesProjekt();
    const abnahme = await aufgabeIn(pid, 'abnahme');
    const gescheitert = await aufgabeIn(pid, 'in_arbeit');
    const fragt = await aufgabeIn(pid, 'in_arbeit');
    const pruefung = await aufgabeInPruefung(pid);
    const pruefung2 = await aufgabeInPruefung(pid);
    const eingang = await ok(EINGANG, pid, { op: 'einwerfen', titel: 'Hinweis' });
    await saeeFlach(pid, MAX_KNOTEN_JE_PROJEKT - (await lebende(pid)));
    assert.equal(await lebende(pid), MAX_KNOTEN_JE_PROJEKT);

    // Alles, was keine Pflicht ist, scheitert an der Grenze.
    await nein(MENSCH, pid, { op: 'anlegen', art: 'aufgabe', titel: 'neu' }, 'ungueltig', 'zu_viele_knoten');
    await nein(EINGANG, pid, { op: 'einwerfen', titel: 'noch einer' }, 'ungueltig', 'zu_viele_knoten');
    await nein(MENSCH, pid, { op: 'eingang_uebernehmen', knoten: eingang.knoten, ver: 1, als: 'frage' }, 'ungueltig', 'zu_viele_knoten');
    assert.equal((await knoten(pid, eingang.knoten)).status, 'neu');

    // Die Pflicht-Ops gehen in die Reserve.
    const z = await ok(MENSCH, pid, { op: 'zurueckweisen', knoten: abnahme, ver: 1, kurz: 'nein' });
    assert.equal(z.status, 'rueckfrage');
    const g = await ok(WORKER, pid, { op: 'fertig', knoten: gescheitert, ver: 1, ergebnis: 'gescheitert', befund: 'bricht' });
    assert.equal(g.status, 'rueckfrage');
    await ok(WORKER, pid, { op: 'fertig', knoten: fragt, ver: 1, ergebnis: 'fragen', fragen: [{ titel: 'Welche Farbe?' }] });
    await ok(WORKER, pid, { op: 'pruefen', knoten: pruefung, ver: 1, ergebnis: 'fragen', fragen: [{ titel: 'Wozu?' }] });
    assert.equal(await lebende(pid), MAX_KNOTEN_JE_PROJEKT + 4);

    // Reserve aufgebraucht: dann auch die Pflicht-Ops nicht, nichts geschrieben.
    const frei = await saeeFlach(pid, MAX_KNOTEN_JE_PROJEKT + KNOTEN_RESERVE_PFLICHT - (await lebende(pid)));
    await nein(
        WORKER,
        pid,
        { op: 'pruefen', knoten: pruefung2, ver: 1, ergebnis: 'fragen', fragen: [{ titel: 'Q' }] },
        'ungueltig',
        'zu_viele_knoten',
    );
    assert.equal((await knoten(pid, pruefung2)).status, 'pruefung');
    // Der Besitzer raeumt auf: ein verworfener Knoten gibt der Pflicht-Op wieder Platz, anlegen bleibt zu.
    await ok(MENSCH, pid, { op: 'verwerfen', knoten: frei[0], ver: 1 });
    await ok(WORKER, pid, { op: 'pruefen', knoten: pruefung2, ver: 1, ergebnis: 'fragen', fragen: [{ titel: 'Q' }] });
    await nein(MENSCH, pid, { op: 'anlegen', art: 'bereich', titel: 'neu' }, 'ungueltig', 'zu_viele_knoten');
});

test('Seite wie Agent: Kinder unter in_arbeit/abnahme fuer beide gleich (mit Rueckfall), Inhalt der Aufgabe fuer beide gesperrt', async () => {
    type Schritt = { ok: true; status: string; wartetAuf: string } | { ok: false; fehler: string; grund?: string };
    const lauf = async (wer: ProjektAufrufer) => {
        const pid = await neuesProjekt();
        const arbeit = await aufgabeIn(pid, 'in_arbeit');
        const bereich = await ok(MENSCH, pid, { op: 'anlegen', art: 'bereich', titel: 'Teil', eltern: arbeit });
        const unter = await aufgabeInPruefung(pid, bereich.knoten);
        const frage = await ok(MENSCH, pid, { op: 'anlegen', art: 'frage', titel: 'Agent', eltern: bereich.knoten });
        const e = await ok(EINGANG, pid, { op: 'einwerfen', titel: 'Hinweis' });
        const abnahme = await aufgabeIn(pid, 'abnahme');
        const frei = await aufgabeIn(pid, 'freigegeben');
        const schritte: Schritt[] = [];
        let zuletzt: number | null = null;
        const schritt = async (anfrage: Record<string, unknown>): Promise<void> => {
            const r = await op(wer, pid, anfrage);
            schritte.push(
                r.ok ? { ok: true, status: r.daten.status, wartetAuf: r.daten.wartetAuf } : { ok: false, fehler: r.fehler, grund: r.grund },
            );
            if (r.ok && r.daten.angelegt?.length) zuletzt = r.daten.angelegt[r.daten.angelegt.length - 1];
            else if (r.ok && anfrage.op === 'anlegen') zuletzt = r.daten.knoten;
        };
        await schritt({ op: 'anlegen', art: 'frage', titel: 'Tu das', eltern: arbeit });
        await schritt({ op: 'anlegen', art: 'frage', titel: 'Tu das', eltern: bereich.knoten });
        await schritt({ op: 'anlegen', art: 'bereich', titel: 'Tu das', eltern: unter });
        await schritt({ op: 'eingang_uebernehmen', knoten: e.knoten, ver: 1, als: 'aufgabe', eltern: bereich.knoten });
        await schritt({ op: 'aendern', knoten: bereich.knoten, ver: 1, titel: 'Neu' });
        await schritt({ op: 'antworten', knoten: frage.knoten, ver: 1, text: 'Tu das' });
        await schritt({ op: 'pruefen', knoten: unter, ver: 1, ergebnis: 'fragen', fragen: [{ titel: 'Q' }] });
        // Die Aufgabe selbst bleibt fuer jeden gesperrt (auch fuer den Besitzer): gebaut wird die freigegebene Version.
        await schritt({ op: 'aendern', knoten: arbeit, ver: 1, text: 'anders' });
        // Unter abnahme und freigegeben anlegen: Rueckfall der Aufgabe auf pruefung, wie bei jedem anderen.
        await schritt({ op: 'anlegen', art: 'frage', titel: 'x', eltern: abnahme });
        await schritt({ op: 'anlegen', art: 'frage', titel: 'Noch offen?', eltern: frei });
        const staende = await Promise.all(
            [arbeit, bereich.knoten, unter, abnahme, frei, e.knoten].map(async (nr) => (await knoten(pid, nr)).status),
        );
        const herkunft = zuletzt === null ? null : (await knoten(pid, zuletzt)).vonArt;
        return { schritte, staende, herkunft };
    };
    const agent = await lauf(MENSCH);
    const seite = await lauf(SEITE);
    assert.deepEqual(seite.schritte, agent.schritte);
    assert.deepEqual(seite.staende, agent.staende);
    assert.deepEqual(
        seite.schritte.map((s) => (s.ok ? 'ok' : `${s.fehler}/${s.grund}`)),
        ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'konflikt/gesperrt', 'ok', 'ok'],
    );
    // in_arbeit bleibt stehen (kein Rueckfall ueber eine gebaute Aufgabe), abnahme und freigegeben fallen auf pruefung.
    assert.deepEqual(seite.staende, ['in_arbeit', 'offen', 'rueckfrage', 'pruefung', 'pruefung', 'uebernommen']);
    assert.equal(agent.herkunft, 'agent');
    assert.equal(seite.herkunft, 'seite');
});

test('Ansichten: tiefer Zweig ohne Rekursion (Teilbaum, Zaehler, Verlauf ueber mehr als 500 Knoten), Zyklus endet', async () => {
    const pid = await neuesProjekt();
    const kette = await saeeKette(pid, 1800);
    // Je Knoten ein Ereignis, dazu eines am Projekt selbst (gehoert nicht zum Zweig).
    await projektTabellen(speicher).projektEreignis.createMany({
        data: [
            ...kette.map((nr) => ({ pid, nr, knotenNr: nr, art: 'angelegt', vonArt: 'agent', von: 'u1', am: BigInt(uhr), kurz: `E${nr}` })),
            { pid, nr: kette.length + 1, knotenNr: 0, art: 'einstellung', vonArt: 'nutzer', von: 'u1', am: BigInt(uhr), kurz: 'x' },
        ],
    });
    await projektTabellen(speicher).projektKopf.update({ where: { pid }, data: { ereignisNr: kette.length + 1 } });
    const ansichten = new ProjektAnsichten(store, (await store.kopf(pid))!);

    const ue = liste(await ansichten.zeige({ ansicht: 'ueberblick' }));
    assert.equal(ue.zeilen[0].zaehler?.offen, 1800);
    const tb = liste(await ansichten.zeige({ ansicht: 'knoten', knoten: kette[0], tiefe: 10 }));
    assert.deepEqual(
        tb.zeilen.map((z) => z.nr),
        kette.slice(1, 11),
    );
    // Verlauf des ganzen Zweigs, Seite fuer Seite: alle 1800, absteigend, ohne das Projekt-Ereignis.
    const gesehen: number[] = [];
    let vor: number | undefined;
    for (let seiten = 0; seiten < 100; seiten++) {
        const v = (
            (await ansichten.zeige({ ansicht: 'verlauf', knoten: kette[0], n: 50, ...(vor ? { vor } : {}) })) as {
                daten: ProjektVerlaufDaten;
            }
        ).daten;
        gesehen.push(...v.ereignisse.map((e) => e.nr));
        if (v.fortsetzung === null) break;
        vor = v.fortsetzung;
    }
    assert.deepEqual(gesehen, [...kette].reverse());

    // Ein Zyklus (darf es nicht geben, die Ablage prueft es nicht): Ansichten enden trotzdem.
    const pid2 = await neuesProjekt();
    const [a, b] = await saeeKette(pid2, 2);
    await projektTabellen(speicher).projektKnoten.update({ where: { pid_nr: { pid: pid2, nr: a } }, data: { elternNr: b } });
    const zyklus = new ProjektAnsichten(store, (await store.kopf(pid2))!);
    const vz = await zyklus.zeige({ ansicht: 'verlauf', knoten: a });
    assert.ok(vz.ok);
    const tz = liste(await zyklus.zeige({ ansicht: 'knoten', knoten: a, tiefe: 10 }));
    assert.deepEqual(
        tz.zeilen.map((z) => z.nr),
        [b],
    );
});

test('Detail: keine Nutzer-ID des Halters — nur genommen und vonDir fuer den Betrachter', async () => {
    const pid = await neuesProjekt();
    const halter: ProjektAufrufer = { nutzerId: 'halter-geheim-42', vonArt: 'agent' };
    const nr = await bereiteAufgabe(pid);
    const kopf = (await store.kopf(pid))!;
    const detail = async (betrachter?: string | null): Promise<ProjektDetailDaten> => {
        const r = await new ProjektAnsichten(store, kopf, betrachter).zeige({ ansicht: 'detail', knoten: nr });
        assert.ok(r.ok);
        return (r as { daten: ProjektDetailDaten }).daten;
    };
    let d = await detail('halter-geheim-42');
    assert.deepEqual([d.knoten.genommen, d.knoten.vonDir], [false, false]);

    await ok(MENSCH, pid, { op: 'freigeben', knoten: nr, ver: 1 });
    await ok(halter, pid, { op: 'uebernehmen', knoten: nr, ver: 1 });
    d = await detail('halter-geheim-42');
    assert.deepEqual([d.knoten.genommen, d.knoten.vonDir], [true, true]);
    for (const anderer of ['u1', null, undefined, '']) {
        d = await detail(anderer);
        assert.deepEqual([d.knoten.genommen, d.knoten.vonDir], [true, false], String(anderer));
        assert.ok(!JSON.stringify(d).includes('halter-geheim-42'));
    }
    assert.ok(!('nimmtVon' in d.knoten));
});
