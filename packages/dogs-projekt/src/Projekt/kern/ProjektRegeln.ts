// ProjektRegeln — die Tore eines Projekt-Laufs als reine Entscheidung (SPEC 4): Tor 1 Laufregel (P1 eigener Lauf, P2
// Eingang, P3 Besucher), Tor 2 Bindungsart, Tor 3 Rolle gegen die Einstellung. Tor 4 (der Uebergang mit bedingtem
// Schreiben) ist ProjektUebergaenge. Alles kommt aus dem Kontext, den der Dienst aus dem Lauf baut; kein Body-Feld
// fliesst ein — auch die Herkunft `vonArt` folgt nur aus `weg` bzw. der Regel.
//
// Die Herkunft ist nur ein Vermerk, kein Recht: ob ein Agent (mcp/bearer) oder die Seite (shell) schreibt, entscheidet
// dieselbe Rolle gegen dieselbe Einstellung. Leser geben nie frei und nehmen nie ab (die Einstellung kennt dort nur
// editor|besitzer).
//
// Vor fremdem Code schuetzen nur die erteilten Freigaben: Rolle (Minimum ueber die Bindung), Bindung, Einstellung je
// Aktion und die Shell-Ziele (`shellLaufZiele`). Wer die Dogs im gebundenen Kennel geschrieben hat, zaehlt fuer das
// Schreiben ins Projekt nicht (keine Pruefung „eigene, bestaetigte Hand“): P1 verlangt nur, dass der Aufrufer den Kennel
// aendern darf (`inDerHand`), P2 nur die Einstellung `einwerfen`, P3 die Besucher-Freigabe des Kennel-Besitzers. Pflicht
// bleiben der Body des Aufrufers und die Kopfversion; eingefroren sperrt. Der Lauscher prueft die eigene Hand des
// Lauscher-Kennel-Besitzers weiter selbst (ProjektLauscherLauf), ebenso der Shell-Lauf am Shell-Kennel (ShellKennelLauf).

import { ProjektEinstellungen } from './ProjektEinstellungen';
import {
    PROJEKT_OPS,
    ProjektRang,
    type ProjektBindungsArt,
    type ProjektEinstellung,
    type ProjektFehler,
    type ProjektOp,
    type ProjektRolleOderKeine,
    type ProjektVonArt,
    type ProjektWeg,
} from './projektTypen';

/** Was die Tore ueber den Lauf wissen muessen — vom Dienst gesetzt, nie aus der Anfrage. */
export interface ProjektTorKontext {
    /** Art der Bindung des laufenden Kennels. */
    readonly art: ProjektBindungsArt;
    /** Weg des Laufs (Lauf-Option); null = Aufrufer ohne Optionen (Snapshot, Swagger, Build). */
    readonly weg: ProjektWeg | null;
    readonly anfrageBody: boolean;
    readonly nutzerId: string | null;
    readonly superUser: boolean;
    /** Der gebundene Kennel ist eingefroren. */
    readonly eingefroren: boolean;
    /** Der Lauf laeuft auf der Kopfversion (kein `?version=`, keine Versions-GUID, kein Zweig). */
    readonly kopfVersion: boolean;
    /** Der Aufrufer darf den gebundenen Kennel aendern (canMutate am Kopf, ohne Super-User-Sonderweg) — P1. */
    readonly inDerHand: boolean;
    /** besucherSchreibenVon == ownerId am Kopf. */
    readonly besucherAmKennelBestaetigt: boolean;
    /** Rolle des Aufrufers ueber diese Bindung (ProjektRollen.rolleUeber). */
    readonly rolle: ProjektRolleOderKeine;
    /** canRead am Kennel (run-only liest nicht). */
    readonly darfLesen: boolean;
    readonly einstellung: ProjektEinstellung;
}

export type ProjektRegel = 'P1' | 'P2' | 'P3';

export type ProjektTorAblehnung = { readonly ok: false; readonly fehler: ProjektFehler; readonly grund?: string };
export type ProjektLesenEntscheid = { readonly ok: true } | ProjektTorAblehnung;
export type ProjektSchreibEntscheid =
    { readonly ok: true; readonly regel: ProjektRegel; readonly vonArt: ProjektVonArt } | ProjektTorAblehnung;

/** Wege, auf denen ein eigener Lauf (P1) schreiben kann; `sitzung` (Cookie) und `anonym` nie. */
const P1_WEGE: ReadonlySet<ProjektWeg> = new Set(['mcp', 'bearer', 'shell', 'lauscher']);
/** Wege fuer Besucher (P3): nur mit eigenem Login als Agent. */
const P3_WEGE: ReadonlySet<ProjektWeg> = new Set(['mcp', 'bearer']);
/** Was Besucher nie duerfen. */
const NICHT_FUER_BESUCHER: ReadonlySet<ProjektOp> = new Set(['freigeben', 'abnehmen', 'zurueckweisen', 'zuruecksetzen']);
/** Herkunft aus dem Weg (P1, P3) — nur Vermerk im Verlauf, kein Kriterium fuer Rechte. */
const VON_ART_JE_WEG: Readonly<Partial<Record<ProjektWeg, ProjektVonArt>>> = {
    mcp: 'agent',
    bearer: 'agent',
    shell: 'seite',
    lauscher: 'lauscher',
};

export class ProjektRegeln {
    /** Ist `op` eine Schreiboperation des Vertrags? */
    static istOp(op: unknown): op is ProjektOp {
        return typeof op === 'string' && PROJEKT_OPS.includes(op);
    }

    /** Lesen (Ansichten): Bindungsart voll/gemini/lesen, lauscher nur im Lauscher-Lauf; Rolle >= anonym mit Lesen. */
    static pruefeLesen(ctx: ProjektTorKontext): ProjektLesenEntscheid {
        const artLiest =
            ctx.art === 'voll' || ctx.art === 'lesen' || ctx.art === 'gemini' || (ctx.art === 'lauscher' && ctx.weg === 'lauscher');
        if (!artLiest) return { ok: false, fehler: 'keine_rechte', grund: `bindung_${ctx.art}` };
        if (!ProjektRang.mindestens(ctx.rolle, 'anonym') || !ctx.darfLesen) return { ok: false, fehler: 'keine_rechte', grund: 'lesen' };
        return { ok: true };
    }

    /** Schreiben: Tor 1 bis 3 in dieser Reihenfolge; das erste, das ablehnt, entscheidet. */
    static pruefeSchreiben(op: unknown, ctx: ProjektTorKontext): ProjektSchreibEntscheid {
        if (!ProjektRegeln.istOp(op)) return { ok: false, fehler: 'ungueltig', grund: 'op' };

        const lauf = ProjektRegeln.laufregel(op, ctx);
        if (!lauf.ok) return lauf;

        const art = ProjektRegeln.bindungsart(op, lauf.regel, ctx);
        if (!art.ok) return art;

        const rolle = ProjektRegeln.rolle(op, ctx);
        if (!rolle.ok) return rolle;

        return lauf;
    }

    /** Tor 1: die Laufregel am gebundenen Kennel. */
    private static laufregel(op: ProjektOp, ctx: ProjektTorKontext): ProjektSchreibEntscheid {
        if (ctx.anfrageBody !== true || ctx.weg === null) return { ok: false, fehler: 'kein_anfrage_body' };
        if (ctx.eingefroren) return { ok: false, fehler: 'eingefroren' };
        if (!ctx.kopfVersion) return { ok: false, fehler: 'lauf_nicht_eigen', grund: 'keine_kopfversion' };
        const weg = ctx.weg;
        const angemeldet = ctx.nutzerId !== null;

        // Eine Eingangs-Bindung schreibt nur unter P2 — auch der Besitzer per Bearer, damit `vonArt` immer `eingang` ist. Wer
        // einwerfen darf, entscheidet allein die Einstellung `einwerfen` gegen die Rolle (Tor 3).
        if (ctx.art === 'eingang') {
            if (op !== 'einwerfen') return { ok: false, fehler: 'keine_rechte', grund: 'bindung_eingang' };
            return { ok: true, regel: 'P2', vonArt: 'eingang' };
        }

        if (angemeldet && !ctx.superUser && P1_WEGE.has(weg) && ctx.inDerHand) {
            return { ok: true, regel: 'P1', vonArt: VON_ART_JE_WEG[weg]! };
        }

        const besucher =
            angemeldet &&
            P3_WEGE.has(weg) &&
            ctx.einstellung.besucher === true &&
            ctx.besucherAmKennelBestaetigt &&
            !NICHT_FUER_BESUCHER.has(op);
        if (besucher) return { ok: true, regel: 'P3', vonArt: VON_ART_JE_WEG[weg]! };

        return { ok: false, fehler: 'lauf_nicht_eigen', grund: ProjektRegeln.lueckeGrund(op, ctx) };
    }

    /** Warum keine Regel traf — der erste Grund, den der Aufrufer beheben kann. */
    private static lueckeGrund(op: ProjektOp, ctx: ProjektTorKontext): string {
        if (ctx.nutzerId === null) return 'anonym';
        if (ctx.superUser) return 'super_user';
        if (!P1_WEGE.has(ctx.weg!)) return `weg_${ctx.weg}`;
        // P3 haette gegriffen, nur die Operation ist Besuchern verboten.
        const besucherSonst = ctx.einstellung.besucher && P3_WEGE.has(ctx.weg!) && ctx.besucherAmKennelBestaetigt;
        if (besucherSonst && NICHT_FUER_BESUCHER.has(op)) return 'nicht_fuer_besucher';
        return 'nicht_in_der_hand';
    }

    /**
     * Tor 2: was die Bindungsart schreiben darf. `voll` und `gemini` (Alt-Name, wirkt wie voll) schreiben gleich, auf jedem
     * Weg, den Tor 1 durchlaesst (mcp, bearer, shell); der Lauscher-Weg nur ueber eine Lauscher-Bindung.
     */
    private static bindungsart(op: ProjektOp, regel: ProjektRegel, ctx: ProjektTorKontext): ProjektTorAblehnung | { readonly ok: true } {
        const nein = (grund: string): ProjektTorAblehnung => ({ ok: false, fehler: 'keine_rechte', grund });
        const weg = ctx.weg;
        if (ctx.art === 'lesen') return nein('bindung_lesen');
        if (weg === 'lauscher' && ctx.art !== 'lauscher') return nein('weg_lauscher');
        if (ctx.art === 'eingang') return op === 'einwerfen' && regel === 'P2' ? { ok: true } : nein('bindung_eingang');
        if (ctx.art === 'lauscher') {
            if (weg !== 'lauscher') return nein('bindung_lauscher');
            if (!ctx.einstellung.lauscherSchreiben) return nein('lauscher_schreiben_aus');
        }
        return { ok: true };
    }

    /** Tor 3: Rolle >= Mindestrolle der Operation laut Einstellung — gleich auf jedem Weg, gleich fuer Agent und Seite. */
    private static rolle(op: ProjektOp, ctx: ProjektTorKontext): ProjektTorAblehnung | { readonly ok: true } {
        const einstellung = ProjektEinstellungen.aus(ctx.einstellung);
        const mindest = einstellung.mindestRolle(op);
        if (!ProjektRang.mindestens(ctx.rolle, mindest)) return { ok: false, fehler: 'keine_rechte', grund: `rolle_${mindest}` };
        return { ok: true };
    }
}
