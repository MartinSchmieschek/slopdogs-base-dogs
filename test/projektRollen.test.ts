/**
 * Unit-Test (0.13.0 Projekt-Dog, Phase 3): Rollen je Aufruf (ProjektRollen) mit einer nachgebauten Kennel-Welt, ohne DB.
 * - zwei und mehr Kennels an einem Projekt mit verschiedenen Arten; oeffentlicher `lesen`-Kennel, privater `voll`-Kennel;
 * - tote Bindung: Kennel geloescht, neu angelegt (anderer Stempel), Binder ohne canMutate, Kennel ohne Besitzer;
 *   eingefroren bleibt lebendig;
 * - ein Editor bindet seinen Kennel: dort hoechstens das, was er im Projekt ist; entzogenes Editor-Recht wirkt sofort;
 * - keine Selbststuetzung; besitzer ueber eine Bindung nur am eigenen, selbst gebundenen Kennel; an einem fremden Kennel
 *   (auch selbst gebunden) und ueber die Bindung eines Editors gilt auch fuer ihn min(ACL, Rolle des Binders) (Nira F5).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ProjektZugangArt, ProjektZugangZeile } from '../packages/dogs-projekt/dist/Projekt/ablage/IProjektStore';
import type { PluginKennelKopf } from '../packages/dogs-projekt/dist/Projekt/host';
import { kennelKopf } from './support/projektWelt';
import { ProjektRollen, type ProjektKennelAuskunft } from '../packages/dogs-projekt/dist/Projekt/kern/ProjektRollen';

const BESITZER = 'o';
const EDITOR = 'e';
const LESER = 'l';
const FREMD = 's';
const LESER_B = 'lb';

interface KennelFeld {
    ownerId?: string | null;
    editors?: string[];
    viewers?: string[];
    runners?: string[];
    visibility?: 'public' | 'run-only' | 'private';
    frozen?: boolean;
}

/** Nachgebaute Kennel-Welt: Koepfe und Geburtsstempel, zaehlt die Abfragen. */
class Welt implements ProjektKennelAuskunft {
    readonly koepfe = new Map<string, PluginKennelKopf>();
    readonly geburten = new Map<string, string>();
    kopfAbfragen = 0;

    kennel(id: string, f: KennelFeld): this {
        this.koepfe.set(id, kennelKopf(id, { ...f, ownerId: f.ownerId === undefined ? BESITZER : f.ownerId }));
        if (!this.geburten.has(id)) this.geburten.set(id, `g-${id}`);
        return this;
    }

    async kopf(lineageId: string): Promise<PluginKennelKopf | null> {
        this.kopfAbfragen++;
        return this.koepfe.get(lineageId) ?? null;
    }

    async geburt(lineageId: string): Promise<string | null> {
        return this.geburten.get(lineageId) ?? null;
    }
}

function zugang(kennelId: string, art: ProjektZugangArt, gebundenVon = BESITZER): ProjektZugangZeile {
    return {
        pid: 'p1',
        kennelId,
        art,
        geburt: `g-${kennelId}`,
        gebundenVon,
        gebundenAls: gebundenVon === BESITZER ? 'besitzer' : 'editor',
        arten: null,
        gemeldetBis: 0,
        sperreBis: 0,
        fehlerFolge: 0,
        angelegtAm: 1,
    };
}

/** A: privat, voll, E Editor, L Leser. P: oeffentlich, lesen. Beide vom Besitzer gebunden. */
function grundWelt(): Welt {
    return new Welt()
        .kennel('A', { editors: [EDITOR], viewers: [LESER] })
        .kennel('P', { visibility: 'public' })
        .kennel('B', { ownerId: EDITOR, viewers: [LESER_B] });
}

const A = zugang('A', 'voll');
const P = zugang('P', 'lesen');
const B = zugang('B', 'voll', EDITOR);

test('aclRolle: Besitzer/Editor → editor, Leser → leser, oeffentlich anonym → anonym, run-only → anonym ohne Lesen', () => {
    const w = grundWelt()
        .kennel('R', { visibility: 'run-only' })
        .kennel('Q', { runners: [FREMD] });
    const a = w.koepfe.get('A')!;
    assert.deepEqual(ProjektRollen.aclRolle(BESITZER, a), { rolle: 'editor', darfLesen: true });
    assert.deepEqual(ProjektRollen.aclRolle(EDITOR, a), { rolle: 'editor', darfLesen: true });
    assert.deepEqual(ProjektRollen.aclRolle(LESER, a), { rolle: 'leser', darfLesen: true });
    assert.deepEqual(ProjektRollen.aclRolle(FREMD, a), { rolle: 'keine', darfLesen: false });
    assert.deepEqual(ProjektRollen.aclRolle(null, a), { rolle: 'keine', darfLesen: false });
    const p = w.koepfe.get('P')!;
    assert.deepEqual(ProjektRollen.aclRolle(null, p), { rolle: 'anonym', darfLesen: true });
    assert.deepEqual(ProjektRollen.aclRolle(FREMD, p), { rolle: 'leser', darfLesen: true });
    const r = w.koepfe.get('R')!;
    assert.deepEqual(ProjektRollen.aclRolle(null, r), { rolle: 'anonym', darfLesen: false });
    assert.deepEqual(ProjektRollen.aclRolle(FREMD, r), { rolle: 'anonym', darfLesen: false });
    const q = w.koepfe.get('Q')!;
    assert.deepEqual(ProjektRollen.aclRolle(FREMD, q), { rolle: 'anonym', darfLesen: false });
});

test('zwei Kennels an einem Projekt: privat voll und oeffentlich lesen', async () => {
    const rollen = new ProjektRollen(grundWelt(), BESITZER, [A, P]);
    // Projektrollen
    assert.equal(await rollen.projektRolle(BESITZER), 'besitzer');
    assert.equal(await rollen.projektRolle(EDITOR), 'editor');
    assert.equal(await rollen.projektRolle(LESER), 'leser');
    assert.equal(await rollen.projektRolle(FREMD), 'leser'); // ueber den oeffentlichen lesen-Kennel, hoechstens leser
    assert.equal(await rollen.projektRolle(null), 'keine');
    // Rollen im Lauf
    assert.deepEqual(await rollen.rolleUeber(A, BESITZER), { rolle: 'besitzer', darfLesen: true });
    assert.deepEqual(await rollen.rolleUeber(A, EDITOR), { rolle: 'editor', darfLesen: true });
    assert.deepEqual(await rollen.rolleUeber(A, LESER), { rolle: 'leser', darfLesen: true });
    assert.deepEqual(await rollen.rolleUeber(A, FREMD), { rolle: 'keine', darfLesen: false });
    assert.deepEqual(await rollen.rolleUeber(A, null), { rolle: 'keine', darfLesen: false });
    assert.deepEqual(await rollen.rolleUeber(P, null), { rolle: 'anonym', darfLesen: true });
    assert.deepEqual(await rollen.rolleUeber(P, LESER), { rolle: 'leser', darfLesen: true });
    assert.deepEqual(await rollen.rolleUeber(P, FREMD), { rolle: 'leser', darfLesen: true });
    // Der Editor von A ist auf P nur Leser (aclRolle am Kennel P).
    assert.deepEqual(await rollen.rolleUeber(P, EDITOR), { rolle: 'leser', darfLesen: true });
    assert.deepEqual(await rollen.rolleUeber(P, BESITZER), { rolle: 'besitzer', darfLesen: true });
});

test('lesen-Bindung gibt dem Editor des Kennels hoechstens leser als Projektrolle', async () => {
    const w = new Welt().kennel('P', { visibility: 'public', editors: [EDITOR] });
    const rollen = new ProjektRollen(w, BESITZER, [P]);
    assert.equal(await rollen.projektRolle(EDITOR), 'leser');
});

test('Eingang auf run-only-Kennel: anonym darf einwerfen-Rolle, aber nicht lesen; zaehlt nicht als Projektrolle', async () => {
    const w = grundWelt().kennel('R', { visibility: 'run-only' });
    const R = zugang('R', 'eingang');
    const rollen = new ProjektRollen(w, BESITZER, [R]);
    assert.deepEqual(await rollen.rolleUeber(R, null), { rolle: 'anonym', darfLesen: false });
    assert.deepEqual(await rollen.rolleUeber(R, FREMD), { rolle: 'anonym', darfLesen: false });
    assert.equal(await rollen.projektRolle(FREMD), 'keine');
});

test('tote Bindung: Kennel geloescht, neu angelegt, Binder ohne Recht, ohne Besitzer', async () => {
    const geloescht = grundWelt();
    geloescht.koepfe.delete('A');
    let rollen = new ProjektRollen(geloescht, BESITZER, [A, P]);
    assert.deepEqual(await rollen.lebt(A), { lebt: false, grund: 'kennel_fehlt' });
    assert.equal((await rollen.rolleUeber(A, BESITZER)).rolle, 'keine');
    assert.equal(await rollen.projektRolle(EDITOR), 'leser'); // nur noch ueber P

    const neu = grundWelt();
    neu.geburten.set('A', 'g-anders'); // dieselbe ID, von jemand anderem neu angelegt
    neu.kennel('A', { ownerId: FREMD, editors: [EDITOR] });
    rollen = new ProjektRollen(neu, BESITZER, [A]);
    assert.deepEqual(await rollen.lebt(A), { lebt: false, grund: 'neu_angelegt' });
    assert.equal((await rollen.rolleUeber(A, EDITOR)).rolle, 'keine');
    assert.equal(await rollen.projektRolle(EDITOR), 'keine');

    const fehlenderStempel = grundWelt();
    fehlenderStempel.geburten.delete('A');
    rollen = new ProjektRollen(fehlenderStempel, BESITZER, [A]);
    assert.deepEqual(await rollen.lebt(A), { lebt: false, grund: 'neu_angelegt' });

    const abgegeben = grundWelt().kennel('A', { ownerId: FREMD, editors: [EDITOR] }); // Besitz uebertragen, Besitzer kein Editor
    rollen = new ProjektRollen(abgegeben, BESITZER, [A]);
    assert.deepEqual(await rollen.lebt(A), { lebt: false, grund: 'binder_ohne_recht' });
    assert.equal((await rollen.rolleUeber(A, EDITOR)).rolle, 'keine');

    const ohneBesitzer = grundWelt().kennel('A', { ownerId: null, editors: [EDITOR] });
    rollen = new ProjektRollen(ohneBesitzer, BESITZER, [A]);
    assert.deepEqual(await rollen.lebt(A), { lebt: false, grund: 'binder_ohne_recht' });
});

test('eingefroren: die Bindung lebt weiter (Lesen bleibt, Schreiben lehnt ProjektRegeln ab)', async () => {
    const w = grundWelt().kennel('A', { editors: [EDITOR], viewers: [LESER], frozen: true });
    const rollen = new ProjektRollen(w, BESITZER, [A]);
    const stand = await rollen.lebt(A);
    assert.equal(stand.lebt, true);
    assert.deepEqual(await rollen.rolleUeber(A, EDITOR), { rolle: 'editor', darfLesen: true });
    assert.equal(await rollen.projektRolle(EDITOR), 'editor');
});

test('ein Editor bindet seinen Kennel: dessen Leser hoechstens leser, er selbst hoechstens editor', async () => {
    const rollen = new ProjektRollen(grundWelt(), BESITZER, [A, B]);
    assert.equal((await rollen.lebt(B)).lebt, true);
    assert.deepEqual(await rollen.rolleUeber(B, EDITOR), { rolle: 'editor', darfLesen: true });
    assert.deepEqual(await rollen.rolleUeber(B, LESER_B), { rolle: 'leser', darfLesen: true });
    // Bindungen anderer Binder geben keine Projektrolle.
    assert.equal(await rollen.projektRolle(LESER_B), 'keine');
    // Der Projekt-Besitzer liest B nicht → keine Rolle ueber B.
    assert.deepEqual(await rollen.rolleUeber(B, BESITZER), { rolle: 'keine', darfLesen: false });
});

test('Projekt-Besitzer ueber einen fremden Kennel, den er selbst gebunden hat → editor (ACL), nie besitzer', async () => {
    // F gehoert FREMD, der Projekt-Besitzer ist dort Editor (sonst haette er ihn nicht binden koennen) und hat ihn gebunden.
    const w = grundWelt().kennel('F', { ownerId: FREMD, editors: [BESITZER] });
    const F = zugang('F', 'voll');
    const rollen = new ProjektRollen(w, BESITZER, [A, F]);
    assert.deepEqual(await rollen.rolleUeber(F, BESITZER), { rolle: 'editor', darfLesen: true });
    assert.equal(await rollen.projektRolle(BESITZER), 'besitzer');
    // Liest er F nicht mehr, ist die Bindung tot (Binder ohne Recht) → keine.
    const ohne = new ProjektRollen(grundWelt().kennel('F', { ownerId: FREMD }), BESITZER, [A, F]);
    assert.deepEqual(await ohne.rolleUeber(F, BESITZER), { rolle: 'keine', darfLesen: false });
});

test('Nira F5: Projekt-Besitzer ueber die Bindung eines Editors → min(ACL, Rolle des Binders), nie besitzer', async () => {
    // B gehoert dem Editor und ist von ihm gebunden; der Projekt-Besitzer liest B.
    let w = grundWelt().kennel('B', { ownerId: EDITOR, viewers: [LESER_B, BESITZER] });
    let rollen = new ProjektRollen(w, BESITZER, [A, B]);
    assert.deepEqual(await rollen.rolleUeber(B, BESITZER), { rolle: 'leser', darfLesen: true });
    // Ist er an B Editor: hoechstens die Rolle des Binders (editor).
    w = grundWelt().kennel('B', { ownerId: EDITOR, editors: [BESITZER] });
    rollen = new ProjektRollen(w, BESITZER, [A, B]);
    assert.deepEqual(await rollen.rolleUeber(B, BESITZER), { rolle: 'editor', darfLesen: true });
    // Oeffentlich: leser; die Projektrolle (Verwaltung, Plugin-Routen) bleibt besitzer.
    w = grundWelt().kennel('B', { ownerId: EDITOR, visibility: 'public' });
    rollen = new ProjektRollen(w, BESITZER, [A, B]);
    assert.deepEqual(await rollen.rolleUeber(B, BESITZER), { rolle: 'leser', darfLesen: true });
    assert.equal(await rollen.projektRolle(BESITZER), 'besitzer');
    // Verliert der Editor seine Projektrolle, bekommt auch der Besitzer ueber B nichts mehr.
    w = grundWelt().kennel('A', {}).kennel('B', { ownerId: EDITOR, visibility: 'public' });
    rollen = new ProjektRollen(w, BESITZER, [A, B]);
    assert.deepEqual(await rollen.rolleUeber(B, BESITZER), { rolle: 'keine', darfLesen: false });
});

test('Editor-Recht im Projekt entzogen: seine Bindungen geben nur noch, was er jetzt hat', async () => {
    // Vorher: E ist Editor in A → ueber B bekommen seine Leser leser.
    const vorher = new ProjektRollen(grundWelt(), BESITZER, [A, P, B]);
    assert.equal((await vorher.rolleUeber(B, EDITOR)).rolle, 'editor');

    // E aus den Editoren von A entfernt: Projektrolle nur noch leser (ueber den oeffentlichen P).
    const nachher = grundWelt().kennel('A', { viewers: [LESER] });
    let rollen = new ProjektRollen(nachher, BESITZER, [A, P, B]);
    assert.equal(await rollen.projektRolle(EDITOR), 'leser');
    assert.deepEqual(await rollen.rolleUeber(B, EDITOR), { rolle: 'leser', darfLesen: true });
    assert.deepEqual(await rollen.rolleUeber(B, LESER_B), { rolle: 'leser', darfLesen: true });

    // Ohne P hat E gar keine Projektrolle mehr: B gibt niemandem etwas (B lebt aber, E hat ihn in der Hand).
    rollen = new ProjektRollen(nachher, BESITZER, [A, B]);
    assert.equal((await rollen.lebt(B)).lebt, true);
    assert.equal(await rollen.projektRolle(EDITOR), 'keine');
    assert.deepEqual(await rollen.rolleUeber(B, EDITOR), { rolle: 'keine', darfLesen: false });
    assert.deepEqual(await rollen.rolleUeber(B, LESER_B), { rolle: 'keine', darfLesen: false });
});

test('keine Selbststuetzung: E bindet B, seine einzige Rolle kam aus A — A faellt weg, ueber B nichts mehr', async () => {
    const w = grundWelt();
    let rollen = new ProjektRollen(w, BESITZER, [A, B]);
    assert.equal(await rollen.projektRolle(EDITOR), 'editor');
    w.koepfe.delete('A');
    rollen = new ProjektRollen(w, BESITZER, [A, B]);
    assert.equal(await rollen.projektRolle(EDITOR), 'keine');
    assert.equal((await rollen.rolleUeber(B, EDITOR)).rolle, 'keine');
    assert.equal((await rollen.rolleUeber(B, LESER_B)).rolle, 'keine');
});

test('Memo nur in der Instanz: je Kennel ein Kopf-Abruf, eine neue Instanz fragt neu', async () => {
    const w = grundWelt();
    const rollen = new ProjektRollen(w, BESITZER, [A, P, B]);
    await rollen.rolleUeber(B, LESER_B);
    await rollen.rolleUeber(B, EDITOR);
    await rollen.projektRolle(LESER);
    await rollen.rolleUeber(A, LESER);
    assert.equal(w.kopfAbfragen, 3);
    await new ProjektRollen(w, BESITZER, [A]).rolleUeber(A, LESER);
    assert.equal(w.kopfAbfragen, 4);
});
