/**
 * Unit-Test (0.13.0 Projekt-Dog, Phase 3): die Tore eines Projekt-Laufs (ProjektRegeln) und die Einstellung
 * (ProjektEinstellungen), ohne DB. Matrix: Rolle × P1/P2/P3 × eingefroren × tote Bindung (Rolle keine) × anfrageBody ×
 * weg (fehlend = Lauf ohne Optionen, `sitzung` nie P1, Super-User nie P1) × Bindungsart × Einstellung. Besucher (P3)
 * nie freigeben/abnehmen/zurueckweisen/zuruecksetzen; `vonArt` folgt nur aus dem Weg und ist nur Vermerk: Agent (mcp,
 * bearer) und Seite (shell) entscheiden mit derselben Rolle gegen dieselbe Einstellung, voll und gemini schreiben gleich.
 * Wer die Dogs im Kennel geschrieben hat, zaehlt nicht: P1 braucht nur `inDerHand` (canMutate am Kennel), P2 nur die
 * Einstellung `einwerfen`, P3 die Besucher-Freigabe am Kennel.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProjektRegeln, type ProjektTorKontext } from '../packages/dogs-projekt/dist/Projekt/kern/ProjektRegeln';
import { ProjektEinstellungen } from '../packages/dogs-projekt/dist/Projekt/kern/ProjektEinstellungen';
import {
    PROJEKT_EINSTELLUNG_STANDARD,
    PROJEKT_OPS,
    ProjektRang,
    type ProjektEinstellung,
    type ProjektOp,
    type ProjektRolleOderKeine,
    type ProjektWeg,
} from '../packages/dogs-projekt/dist/Projekt/kern/projektTypen';

const OPS = PROJEKT_OPS as readonly ProjektOp[];
const ROLLEN: readonly ProjektRolleOderKeine[] = ['keine', 'anonym', 'leser', 'editor', 'besitzer'];
const WEGE: readonly ProjektWeg[] = ['mcp', 'bearer', 'sitzung', 'anonym', 'shell', 'lauscher'];

/** Ein Lauf, der unter P1 alles darf: Besitzer per MCP auf einem Kennel, den er aendern darf (voll). */
function kontext(teil: Partial<ProjektTorKontext> = {}): ProjektTorKontext {
    return {
        art: 'voll',
        weg: 'mcp',
        anfrageBody: true,
        nutzerId: 'u1',
        superUser: false,
        eingefroren: false,
        kopfVersion: true,
        inDerHand: true,
        besucherAmKennelBestaetigt: false,
        rolle: 'besitzer',
        darfLesen: true,
        einstellung: PROJEKT_EINSTELLUNG_STANDARD,
        ...teil,
    };
}

function einstellung(teil: Partial<ProjektEinstellung>): ProjektEinstellung {
    return { ...PROJEKT_EINSTELLUNG_STANDARD, ...teil };
}

/** Ein Besucher-Lauf (P3): angemeldeter Leser per MCP ohne Aenderungsrecht am Kennel, Besucher am Kennel bestaetigt. */
function besucher(teil: Partial<ProjektTorKontext> = {}): ProjektTorKontext {
    return kontext({
        nutzerId: 'gast',
        rolle: 'leser',
        inDerHand: false,
        besucherAmKennelBestaetigt: true,
        einstellung: einstellung({ besucher: true, schreiben: 'leser', worker: 'leser', einwerfen: 'leser' }),
        ...teil,
    });
}

function erwarteFehler(op: unknown, ctx: ProjektTorKontext, fehler: string, grund?: string): void {
    const r = ProjektRegeln.pruefeSchreiben(op, ctx);
    assert.equal(r.ok, false, `${String(op)} haette abgelehnt werden muessen`);
    if (r.ok) return;
    assert.equal(r.fehler, fehler, `${String(op)}: ${r.fehler}/${r.grund}`);
    if (grund !== undefined) assert.equal(r.grund, grund);
}

function erwarteOk(op: ProjektOp, ctx: ProjektTorKontext, regel: 'P1' | 'P2' | 'P3', vonArt: string): void {
    const r = ProjektRegeln.pruefeSchreiben(op, ctx);
    assert.ok(r.ok, `${op}: ${r.ok ? '' : `${r.fehler}/${r.grund}`}`);
    if (!r.ok) return;
    assert.equal(r.regel, regel);
    assert.equal(r.vonArt, vonArt);
}

// ------------------------------------------------------------------ P1 und Rolle

test('P1: Rolle × Op nach Standard-Einstellung, mcp und bearer → vonArt agent', () => {
    const std = ProjektEinstellungen.standard();
    for (const weg of ['mcp', 'bearer'] as const) {
        for (const rolle of ROLLEN) {
            for (const op of OPS) {
                const ctx = kontext({ weg, rolle });
                if (ProjektRang.mindestens(rolle, std.mindestRolle(op))) erwarteOk(op, ctx, 'P1', 'agent');
                else erwarteFehler(op, ctx, 'keine_rechte', `rolle_${std.mindestRolle(op)}`);
            }
        }
    }
});

test('Standard: einwerfen leser, schreiben editor, freigeben/worker/abnahme/zuruecksetzen besitzer', () => {
    const std = ProjektEinstellungen.standard();
    assert.equal(std.mindestRolle('einwerfen'), 'leser');
    for (const op of ['anlegen', 'aendern', 'vorlegen', 'antworten', 'verwerfen', 'erledigen', 'eingang_uebernehmen'] as const) {
        assert.equal(std.mindestRolle(op), 'editor', op);
    }
    for (const op of ['freigeben', 'pruefen', 'uebernehmen', 'fertig', 'abnehmen', 'zurueckweisen', 'zuruecksetzen'] as const) {
        assert.equal(std.mindestRolle(op), 'besitzer', op);
    }
});

test('Lauf ohne Optionen (weg fehlt) oder ohne Anfrage-Body schreibt nicht — fuer jede Op und Bindungsart', () => {
    for (const op of OPS) {
        for (const art of ['voll', 'eingang', 'gemini', 'lauscher', 'lesen'] as const) {
            erwarteFehler(op, kontext({ art, weg: null }), 'kein_anfrage_body');
            erwarteFehler(op, kontext({ art, anfrageBody: false }), 'kein_anfrage_body');
        }
    }
});

test('eingefroren lehnt jede Op ab, auch Eingang und Besucher', () => {
    for (const op of OPS) erwarteFehler(op, kontext({ eingefroren: true }), 'eingefroren');
    erwarteFehler('einwerfen', kontext({ art: 'eingang', nutzerId: null, rolle: 'anonym', eingefroren: true }), 'eingefroren');
    erwarteFehler('antworten', besucher({ eingefroren: true }), 'eingefroren');
});

test('ohne Kopfversion: lauf_nicht_eigen / keine_kopfversion (P1, P2, P3)', () => {
    erwarteFehler('anlegen', kontext({ kopfVersion: false }), 'lauf_nicht_eigen', 'keine_kopfversion');
    erwarteFehler('einwerfen', kontext({ art: 'eingang', kopfVersion: false }), 'lauf_nicht_eigen', 'keine_kopfversion');
    erwarteFehler('antworten', besucher({ kopfVersion: false }), 'lauf_nicht_eigen', 'keine_kopfversion');
});

test('weg sitzung und anonym: nie P1, auch nicht fuer den Besitzer mit eigenen Dogs', () => {
    erwarteFehler('anlegen', kontext({ weg: 'sitzung' }), 'lauf_nicht_eigen', 'weg_sitzung');
    erwarteFehler('anlegen', kontext({ weg: 'anonym', nutzerId: null, rolle: 'anonym' }), 'lauf_nicht_eigen', 'anonym');
    // Besucher-Regel gilt auch nicht ueber die Sitzung.
    erwarteFehler('antworten', besucher({ weg: 'sitzung' }), 'lauf_nicht_eigen', 'weg_sitzung');
});

test('Super-User nie P1 — auch mit eigenen Dogs und Rolle besitzer', () => {
    for (const op of OPS.filter((o) => o !== 'einwerfen')) {
        erwarteFehler(op, kontext({ superUser: true }), 'lauf_nicht_eigen', 'super_user');
    }
    // Rechnet er unter P3, dann nur als Besucher (und mit der Rolle, die er ohne Sonderweg hat).
    erwarteOk('antworten', besucher({ superUser: true }), 'P3', 'agent');
    erwarteFehler('freigeben', besucher({ superUser: true, rolle: 'besitzer' }), 'lauf_nicht_eigen');
});

test('Projekt-Besitzer ueber einen Kennel, den er nicht aendern darf (Rolle besitzer, Leser am Kennel), besteht P1 nicht', () => {
    for (const weg of ['mcp', 'bearer', 'shell'] as const) {
        erwarteFehler('anlegen', kontext({ weg, inDerHand: false }), 'lauf_nicht_eigen', 'nicht_in_der_hand');
        erwarteFehler('freigeben', kontext({ weg, inDerHand: false }), 'lauf_nicht_eigen', 'nicht_in_der_hand');
    }
    erwarteFehler('anlegen', kontext({ art: 'lauscher', weg: 'lauscher', inDerHand: false }), 'lauf_nicht_eigen', 'nicht_in_der_hand');
    // Ohne Aenderungsrecht bleibt nur P3 — und nur mit der Besucher-Freigabe.
    const offen = einstellung({ besucher: true, schreiben: 'leser' });
    erwarteFehler('anlegen', kontext({ inDerHand: false, einstellung: offen }), 'lauf_nicht_eigen', 'nicht_in_der_hand');
    erwarteOk('anlegen', kontext({ inDerHand: false, einstellung: offen, besucherAmKennelBestaetigt: true }), 'P3', 'agent');
});

test('Wer die Dogs geschrieben hat, zaehlt nicht: Editor oder Besitzer am Kennel schreibt unter P1 auf jedem P1-Weg', () => {
    // Der Kontext kennt keine Dog-Herkunft mehr: ein Kennel mit fremdem Dog ist fuer die Tore derselbe wie einer ohne.
    for (const rolle of ['editor', 'besitzer'] as const) {
        erwarteOk('anlegen', kontext({ rolle, weg: 'mcp' }), 'P1', 'agent');
        erwarteOk('anlegen', kontext({ rolle, weg: 'bearer' }), 'P1', 'agent');
        erwarteOk('anlegen', kontext({ rolle, weg: 'shell' }), 'P1', 'seite');
    }
    erwarteOk(
        'anlegen',
        kontext({ art: 'lauscher', weg: 'lauscher', einstellung: einstellung({ lauscherSchreiben: true }) }),
        'P1',
        'lauscher',
    );
    // Die Rolle bleibt Tor 3: ein Projekt-Leser schreibt auch mit Aenderungsrecht am Kennel nicht.
    erwarteFehler('anlegen', kontext({ rolle: 'leser' }), 'keine_rechte', 'rolle_editor');
});

test('tote Bindung / Kennel ohne Besitzer (Rolle keine): kein Schreiben, kein Lesen', () => {
    for (const op of OPS) erwarteFehler(op, kontext({ rolle: 'keine', darfLesen: false }), 'keine_rechte');
    assert.equal(ProjektRegeln.pruefeLesen(kontext({ rolle: 'keine', darfLesen: false })).ok, false);
});

// ------------------------------------------------------------------ Bindungsart

test('Bindungsart lesen schreibt nie, auf keinem Weg', () => {
    for (const weg of WEGE) {
        for (const op of OPS) {
            const r = ProjektRegeln.pruefeSchreiben(op, kontext({ art: 'lesen', weg }));
            assert.equal(r.ok, false, `${weg} ${op}`);
        }
    }
    erwarteFehler('anlegen', kontext({ art: 'lesen' }), 'keine_rechte', 'bindung_lesen');
});

test('Bindungsart eingang: nur einwerfen, immer P2 mit vonArt eingang — auch der Besitzer per Bearer', () => {
    erwarteOk('einwerfen', kontext({ art: 'eingang', weg: 'bearer' }), 'P2', 'eingang');
    erwarteOk('einwerfen', kontext({ art: 'eingang', weg: 'sitzung', nutzerId: 'leser1', rolle: 'leser' }), 'P2', 'eingang');
    for (const op of OPS.filter((o) => o !== 'einwerfen')) erwarteFehler(op, kontext({ art: 'eingang' }), 'keine_rechte');
    // P2 fragt nicht nach dem Aenderungsrecht am Kennel: nur die Einstellung `einwerfen` gegen die Rolle entscheidet.
    erwarteOk('einwerfen', kontext({ art: 'eingang', inDerHand: false, nutzerId: 'leser1', rolle: 'leser' }), 'P2', 'eingang');
    // Ueber die Shell wie ueber jeden anderen Weg nur P2 (vonArt eingang); der Lauscher schreibt nie in einen Eingang.
    erwarteOk('einwerfen', kontext({ art: 'eingang', weg: 'shell' }), 'P2', 'eingang');
    erwarteFehler('anlegen', kontext({ art: 'eingang', weg: 'shell' }), 'keine_rechte', 'bindung_eingang');
    erwarteFehler('einwerfen', kontext({ art: 'eingang', weg: 'lauscher' }), 'keine_rechte', 'weg_lauscher');
});

test('P2 anonym: nur wenn einwerfen auf anonym steht; run-only (darfLesen false) darf einwerfen', () => {
    const anonym = { art: 'eingang' as const, weg: 'anonym' as const, nutzerId: null, rolle: 'anonym' as const, darfLesen: false };
    erwarteFehler('einwerfen', kontext(anonym), 'keine_rechte', 'rolle_leser');
    erwarteOk('einwerfen', kontext({ ...anonym, einstellung: einstellung({ einwerfen: 'anonym' }) }), 'P2', 'eingang');
    // Auch ohne jedes Recht am Kennel (anonym hat nie eines): einwerfen = anonym reicht.
    erwarteOk('einwerfen', kontext({ ...anonym, inDerHand: false, einstellung: einstellung({ einwerfen: 'anonym' }) }), 'P2', 'eingang');
    erwarteFehler('einwerfen', kontext({ ...anonym, rolle: 'keine', einstellung: einstellung({ einwerfen: 'anonym' }) }), 'keine_rechte');
});

test('voll und gemini (Alt-Name) schreiben gleich ueber mcp, bearer und shell; Herkunft agent bzw. seite', () => {
    for (const art of ['voll', 'gemini'] as const) {
        erwarteOk('anlegen', kontext({ art, weg: 'mcp' }), 'P1', 'agent');
        erwarteOk('anlegen', kontext({ art, weg: 'bearer' }), 'P1', 'agent');
        erwarteOk('anlegen', kontext({ art, weg: 'shell' }), 'P1', 'seite');
        // Sitzung (Cookie auf /k/) und der Lauscher-Weg bleiben zu.
        erwarteFehler('anlegen', kontext({ art, weg: 'sitzung' }), 'lauf_nicht_eigen', 'weg_sitzung');
        erwarteFehler('anlegen', kontext({ art, weg: 'lauscher' }), 'keine_rechte', 'weg_lauscher');
    }
    erwarteFehler('anlegen', kontext({ art: 'lauscher', weg: 'shell' }), 'keine_rechte', 'bindung_lauscher');
    erwarteFehler('anlegen', kontext({ art: 'lesen', weg: 'shell' }), 'keine_rechte', 'bindung_lesen');
});

test('Agent und Seite gleich: jede Op × Rolle × Einstellung × voll/gemini — derselbe Entscheid, nur vonArt anders', () => {
    const einstellungen = [
        PROJEKT_EINSTELLUNG_STANDARD,
        einstellung({ freigeben: 'editor', worker: 'editor', abnahme: 'editor' }),
        einstellung({ schreiben: 'leser', worker: 'leser' }),
    ];
    for (const e of einstellungen) {
        for (const rolle of ROLLEN) {
            for (const op of OPS) {
                const bezug = ProjektRegeln.pruefeSchreiben(op, kontext({ art: 'voll', weg: 'mcp', rolle, einstellung: e }));
                for (const art of ['voll', 'gemini'] as const) {
                    for (const weg of ['mcp', 'bearer', 'shell'] as const) {
                        const r = ProjektRegeln.pruefeSchreiben(op, kontext({ art, weg, rolle, einstellung: e }));
                        const wo = `${op} ${rolle} ${art} ${weg} ${JSON.stringify(e)}`;
                        assert.equal(r.ok, bezug.ok, wo);
                        if (r.ok && bezug.ok) {
                            assert.equal(r.regel, bezug.regel, wo);
                            assert.equal(r.vonArt, weg === 'shell' ? 'seite' : 'agent', wo);
                        } else if (!r.ok && !bezug.ok) {
                            assert.deepEqual({ fehler: r.fehler, grund: r.grund }, { fehler: bezug.fehler, grund: bezug.grund }, wo);
                        }
                    }
                }
            }
        }
    }
});

test('Bindungsart lauscher schreibt nur mit weg lauscher und lauscherSchreiben', () => {
    erwarteFehler('anlegen', kontext({ art: 'lauscher', weg: 'lauscher' }), 'keine_rechte', 'lauscher_schreiben_aus');
    const an = einstellung({ lauscherSchreiben: true });
    erwarteOk('anlegen', kontext({ art: 'lauscher', weg: 'lauscher', einstellung: an }), 'P1', 'lauscher');
    erwarteFehler('anlegen', kontext({ art: 'lauscher', weg: 'mcp', einstellung: an }), 'keine_rechte', 'bindung_lauscher');
    erwarteFehler('anlegen', kontext({ art: 'voll', weg: 'lauscher', einstellung: an }), 'keine_rechte', 'weg_lauscher');
});

// ------------------------------------------------------------------ Einstellung

test('Einstellung worker/abnahme/freigeben editor: ein Editor erledigt eine Aufgabe komplett', () => {
    const e = einstellung({ freigeben: 'editor', worker: 'editor', abnahme: 'editor' });
    const editor = kontext({ nutzerId: 'ed', rolle: 'editor', einstellung: e });
    for (const op of ['anlegen', 'vorlegen', 'pruefen', 'freigeben', 'uebernehmen', 'fertig', 'abnehmen', 'zurueckweisen'] as const) {
        erwarteOk(op, editor, 'P1', 'agent');
    }
    erwarteFehler('zuruecksetzen', editor, 'keine_rechte', 'rolle_besitzer');
    // Standard: der Editor darf weder pruefen noch freigeben noch abnehmen.
    const std = kontext({ nutzerId: 'ed', rolle: 'editor' });
    for (const op of ['pruefen', 'uebernehmen', 'fertig', 'freigeben', 'abnehmen', 'zurueckweisen'] as const) {
        erwarteFehler(op, std, 'keine_rechte', 'rolle_besitzer');
    }
});

test('Einstellung worker leser: ein Leser (P1 nur mit eigenen Dogs) prueft; schreiben leser: Leser legt an', () => {
    const e = einstellung({ worker: 'leser', schreiben: 'leser' });
    erwarteOk('pruefen', kontext({ rolle: 'leser', einstellung: e }), 'P1', 'agent');
    erwarteOk('anlegen', kontext({ rolle: 'leser', einstellung: e }), 'P1', 'agent');
    erwarteFehler('pruefen', kontext({ rolle: 'anonym', einstellung: e }), 'keine_rechte');
});

test('Entscheidungen ueber die Shell nach Rolle und Einstellung wie ueber MCP — keine eigene Gemini-Einstellung', () => {
    const shell = { art: 'voll' as const, weg: 'shell' as const };
    // Der Besitzer entscheidet ueber die Seite alles, was ihm die Einstellung erlaubt (Standard: alles).
    for (const op of ['freigeben', 'verwerfen', 'abnehmen', 'zurueckweisen', 'zuruecksetzen'] as const) {
        erwarteOk(op, kontext(shell), 'P1', 'seite');
    }
    // Editor: freigeben nur mit freigeben=editor, abnehmen/zurueckweisen nur mit abnahme=editor, zuruecksetzen nie.
    const editor = { ...shell, nutzerId: 'ed', rolle: 'editor' as const };
    erwarteFehler('freigeben', kontext(editor), 'keine_rechte', 'rolle_besitzer');
    erwarteOk('freigeben', kontext({ ...editor, einstellung: einstellung({ freigeben: 'editor' }) }), 'P1', 'seite');
    erwarteOk('verwerfen', kontext(editor), 'P1', 'seite');
    erwarteFehler('abnehmen', kontext(editor), 'keine_rechte', 'rolle_besitzer');
    const abnahme = einstellung({ abnahme: 'editor' });
    erwarteOk('abnehmen', kontext({ ...editor, einstellung: abnahme }), 'P1', 'seite');
    erwarteOk('zurueckweisen', kontext({ ...editor, einstellung: abnahme }), 'P1', 'seite');
    erwarteFehler('zuruecksetzen', kontext({ ...editor, einstellung: abnahme }), 'keine_rechte', 'rolle_besitzer');
});

test('Leser gibt nie frei und nimmt nie ab — auf keinem Weg; die Einstellung laesst dort nur editor|besitzer zu', () => {
    const offen = einstellung({ freigeben: 'editor', abnahme: 'editor', schreiben: 'leser', worker: 'leser' });
    for (const weg of ['mcp', 'bearer', 'shell'] as const) {
        for (const art of ['voll', 'gemini'] as const) {
            const leser = kontext({ art, weg, nutzerId: 'le', rolle: 'leser', einstellung: offen });
            for (const op of ['freigeben', 'abnehmen', 'zurueckweisen'] as const) erwarteFehler(op, leser, 'keine_rechte', 'rolle_editor');
            erwarteFehler('zuruecksetzen', leser, 'keine_rechte', 'rolle_besitzer');
            // Schreiben und Worker-Ops nach Einstellung, auch ueber die Seite.
            erwarteOk('anlegen', leser, 'P1', weg === 'shell' ? 'seite' : 'agent');
            erwarteOk('pruefen', leser, 'P1', weg === 'shell' ? 'seite' : 'agent');
        }
    }
    const std = ProjektEinstellungen.standard();
    for (const falsch of [{ freigeben: 'leser' }, { abnahme: 'leser' }, { freigeben: 'anonym' }]) {
        assert.equal(std.aendere(falsch).ok, false, JSON.stringify(falsch));
    }
});

test('binden-Recht: editor (Standard) oder nur besitzer', () => {
    const std = ProjektEinstellungen.standard();
    assert.equal(std.darfBinden('besitzer'), true);
    assert.equal(std.darfBinden('editor'), true);
    assert.equal(std.darfBinden('leser'), false);
    assert.equal(std.darfBinden('anonym'), false);
    assert.equal(std.darfBinden('keine'), false);
    const nurBesitzer = ProjektEinstellungen.aus({ binden: 'besitzer' });
    assert.equal(nurBesitzer.darfBinden('editor'), false);
    assert.equal(nurBesitzer.darfBinden('besitzer'), true);
});

test('Einstellung lesen: Standard ergaenzt, Unbekanntes und Ungueltiges verworfen, kaputtes JSON = Standard', () => {
    const e = ProjektEinstellungen.ausJson(JSON.stringify({ worker: 'editor', binden: 'leser', besucher: 'ja', fremd: 1 }));
    assert.deepEqual(e.werte, { ...PROJEKT_EINSTELLUNG_STANDARD, worker: 'editor' });
    assert.equal('fremd' in e.werte, false);
    // Alte Einstellung mit dem entfallenen Feld freigebenGemini: lesbar, das Feld faellt weg, der Rest bleibt.
    const alt = ProjektEinstellungen.ausJson(JSON.stringify({ freigeben: 'editor', freigebenGemini: true }));
    assert.deepEqual(alt.werte, { ...PROJEKT_EINSTELLUNG_STANDARD, freigeben: 'editor' });
    assert.equal(JSON.parse(alt.json()).freigebenGemini, undefined);
    assert.deepEqual(ProjektEinstellungen.ausJson('{kaputt').werte, PROJEKT_EINSTELLUNG_STANDARD);
    assert.deepEqual(ProjektEinstellungen.ausJson(null).werte, PROJEKT_EINSTELLUNG_STANDARD);
    assert.deepEqual(ProjektEinstellungen.ausJson('[1,2]').werte, PROJEKT_EINSTELLUNG_STANDARD);
});

test('Einstellung aendern: Teil-Aenderung, Unbekanntes faellt weg, ein ungueltiger Wert lehnt alles ab', () => {
    const std = ProjektEinstellungen.standard();
    const r = std.aendere({ abnahme: 'editor', besucher: true, unbekannt: 'x', freigebenGemini: true });
    assert.ok(r.ok);
    if (r.ok) {
        assert.deepEqual(r.einstellung.werte, { ...PROJEKT_EINSTELLUNG_STANDARD, abnahme: 'editor', besucher: true });
        assert.deepEqual(JSON.parse(r.einstellung.json()), r.einstellung.werte);
    }
    for (const falsch of [{ abnahme: 'leser' }, { freigeben: 'anonym' }, { besucher: 'true' }, { worker: 'anonym' }, { binden: null }]) {
        const f = std.aendere({ abnahme: 'editor', ...falsch });
        assert.equal(f.ok, false, JSON.stringify(falsch));
        if (!f.ok) assert.equal(f.fehler, 'ungueltig');
    }
    assert.equal(std.aendere('x').ok, false);
    // Das Original bleibt unveraendert.
    assert.deepEqual(std.werte, PROJEKT_EINSTELLUNG_STANDARD);
});

// ------------------------------------------------------------------ P3 Besucher

test('P3 Besucher: angemeldeter Leser per MCP/Bearer schreibt nach Einstellung, vonArt agent', () => {
    for (const op of ['anlegen', 'aendern', 'antworten', 'vorlegen', 'pruefen', 'uebernehmen', 'fertig', 'einwerfen'] as const) {
        erwarteOk(op, besucher(), 'P3', 'agent');
        erwarteOk(op, besucher({ weg: 'bearer' }), 'P3', 'agent');
    }
});

test('P3 Besucher nie freigeben, abnehmen, zurueckweisen, zuruecksetzen — auch mit hoher Rolle', () => {
    const offen = einstellung({ besucher: true, freigeben: 'editor', abnahme: 'editor', worker: 'leser', schreiben: 'leser' });
    for (const rolle of ['leser', 'editor', 'besitzer'] as const) {
        for (const op of ['freigeben', 'abnehmen', 'zurueckweisen', 'zuruecksetzen'] as const) {
            erwarteFehler(op, besucher({ rolle, einstellung: offen }), 'lauf_nicht_eigen', 'nicht_fuer_besucher');
        }
    }
});

test('P3 braucht: Einstellung besucher, Bestaetigung am Kennel, Login, weg mcp/bearer', () => {
    erwarteFehler(
        'antworten',
        besucher({ einstellung: einstellung({ besucher: false, schreiben: 'leser' }) }),
        'lauf_nicht_eigen',
        'nicht_in_der_hand',
    );
    erwarteFehler('antworten', besucher({ besucherAmKennelBestaetigt: false }), 'lauf_nicht_eigen', 'nicht_in_der_hand');
    erwarteFehler('antworten', besucher({ nutzerId: null, rolle: 'anonym' }), 'lauf_nicht_eigen', 'anonym');
    erwarteFehler('antworten', besucher({ weg: 'shell' }), 'lauf_nicht_eigen');
    erwarteFehler('antworten', besucher({ weg: 'shell', art: 'gemini' }), 'lauf_nicht_eigen');
    erwarteFehler('antworten', besucher({ weg: 'lauscher', art: 'lauscher' }), 'lauf_nicht_eigen');
    // Und die Rolle bleibt Tor 3: schreiben auf editor → der Leser-Besucher darf nicht.
    erwarteFehler('antworten', besucher({ einstellung: einstellung({ besucher: true }) }), 'keine_rechte', 'rolle_editor');
});

// ------------------------------------------------------------------ Lesen

test('Lesen: voll/lesen/gemini ja, eingang nein, lauscher nur im Lauscher-Lauf; run-only liest nicht', () => {
    for (const art of ['voll', 'lesen', 'gemini'] as const) {
        for (const weg of [...WEGE, null])
            assert.ok(ProjektRegeln.pruefeLesen(kontext({ art, weg, anfrageBody: false })).ok, `${art} ${weg}`);
    }
    assert.equal(ProjektRegeln.pruefeLesen(kontext({ art: 'eingang' })).ok, false);
    assert.equal(ProjektRegeln.pruefeLesen(kontext({ art: 'lauscher', weg: 'mcp' })).ok, false);
    assert.equal(ProjektRegeln.pruefeLesen(kontext({ art: 'lauscher', weg: null })).ok, false);
    assert.ok(ProjektRegeln.pruefeLesen(kontext({ art: 'lauscher', weg: 'lauscher' })).ok);
    assert.ok(ProjektRegeln.pruefeLesen(kontext({ art: 'lesen', nutzerId: null, rolle: 'anonym', darfLesen: true })).ok);
    assert.equal(ProjektRegeln.pruefeLesen(kontext({ art: 'lesen', nutzerId: null, rolle: 'anonym', darfLesen: false })).ok, false);
});

// ------------------------------------------------------------------ Herkunft und Unbekanntes

test('vonArt nur aus dem Weg: fremde Felder am Kontext aendern nichts', () => {
    const mitBody = { ...kontext({ weg: 'bearer' }), vonArt: 'nutzer', regel: 'P2', body: { vonArt: 'eingang' } } as ProjektTorKontext;
    erwarteOk('anlegen', mitBody, 'P1', 'agent');
    const shell = { ...kontext({ art: 'gemini', weg: 'shell' }), vonArt: 'agent' } as ProjektTorKontext;
    erwarteOk('anlegen', shell, 'P1', 'seite');
});

test('unbekannte Op → ungueltig, nie ein Wurf', () => {
    for (const op of ['unbekannt', '', null, undefined, 42, 'einstellung', 'loeschen']) erwarteFehler(op, kontext(), 'ungueltig', 'op');
});
