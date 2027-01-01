// ProjektEinstellungen — die Einstellung eines Projekts (`ProjektKopf.einstellung`, JSON): lesen, aendern, und was sie
// fuer die Rechte bedeutet (Mindestrolle je Operation, Binden). Lesen ist nachsichtig (fehlende oder kaputte Felder →
// Standard, Unbekanntes faellt weg), Aendern ist streng (ein ungueltiger Wert → `ungueltig`, nichts geaendert).
// Fest und nicht einstellbar: `zuruecksetzen` nur der Besitzer.

import {
    PROJEKT_EINSTELLUNG_STANDARD,
    ProjektRang,
    type ProjektEinstellung,
    type ProjektOp,
    type ProjektRolle,
    type ProjektRolleOderKeine,
} from './projektTypen';

type Feld = keyof ProjektEinstellung;

/** Erlaubte Werte je Feld; `true`/`false` fuer die Schalter. */
const WERTE: Readonly<Record<Feld, readonly (string | boolean)[]>> = {
    einwerfen: ['anonym', 'leser', 'editor', 'besitzer'],
    schreiben: ['leser', 'editor', 'besitzer'],
    freigeben: ['editor', 'besitzer'],
    worker: ['leser', 'editor', 'besitzer'],
    abnahme: ['editor', 'besitzer'],
    binden: ['editor', 'besitzer'],
    besucher: [true, false],
    lauscherSchreiben: [true, false],
};

const FELDER = Object.keys(WERTE) as Feld[];

/** Welches Feld die Mindestrolle einer Operation traegt; `zuruecksetzen` steht fest auf besitzer. */
const FELD_JE_OP: Readonly<Record<ProjektOp, Feld | null>> = {
    einwerfen: 'einwerfen',
    anlegen: 'schreiben',
    aendern: 'schreiben',
    vorlegen: 'schreiben',
    antworten: 'schreiben',
    verwerfen: 'schreiben',
    erledigen: 'schreiben',
    eingang_uebernehmen: 'schreiben',
    freigeben: 'freigeben',
    pruefen: 'worker',
    uebernehmen: 'worker',
    fertig: 'worker',
    abnehmen: 'abnahme',
    zurueckweisen: 'abnahme',
    zuruecksetzen: null,
};

export type ProjektEinstellungAenderung =
    | { readonly ok: true; readonly einstellung: ProjektEinstellungen }
    | { readonly ok: false; readonly fehler: 'ungueltig'; readonly text: string };

export class ProjektEinstellungen {
    private constructor(readonly werte: ProjektEinstellung) {}

    static standard(): ProjektEinstellungen {
        return new ProjektEinstellungen({ ...PROJEKT_EINSTELLUNG_STANDARD });
    }

    /** Aus dem gespeicherten JSON: Standard ergaenzen, Unbekanntes und ungueltige Werte verwerfen (die gab es nie, s. `aendere`). */
    static ausJson(json: string | null | undefined): ProjektEinstellungen {
        let roh: unknown = null;
        try {
            roh = typeof json === 'string' && json.length > 0 ? JSON.parse(json) : null;
        } catch {
            roh = null;
        }
        return ProjektEinstellungen.aus(roh);
    }

    /** Aus einem Objekt, nachsichtig wie `ausJson`. */
    static aus(roh: unknown): ProjektEinstellungen {
        const werte: Record<string, unknown> = { ...PROJEKT_EINSTELLUNG_STANDARD };
        if (istObjekt(roh)) {
            for (const feld of FELDER) {
                if (ProjektEinstellungen.gueltig(feld, roh[feld])) werte[feld] = roh[feld];
            }
        }
        return new ProjektEinstellungen(werte as unknown as ProjektEinstellung);
    }

    /** Teil-Aenderung: unbekannte Felder fallen weg, ein ungueltiger Wert lehnt die ganze Aenderung ab. */
    aendere(teil: unknown): ProjektEinstellungAenderung {
        if (!istObjekt(teil)) return { ok: false, fehler: 'ungueltig', text: 'einstellung must be an object' };
        const werte: Record<string, unknown> = { ...this.werte };
        for (const feld of FELDER) {
            if (!Object.hasOwn(teil, feld)) continue;
            const wert = teil[feld];
            if (!ProjektEinstellungen.gueltig(feld, wert)) {
                const erlaubt = WERTE[feld].map((w) => JSON.stringify(w)).join(', ');
                return { ok: false, fehler: 'ungueltig', text: `einstellung.${feld} must be one of ${erlaubt}` };
            }
            werte[feld] = wert;
        }
        return { ok: true, einstellung: new ProjektEinstellungen(werte as unknown as ProjektEinstellung) };
    }

    /** Die Mindestrolle fuer eine Operation laut Einstellung. */
    mindestRolle(op: ProjektOp): ProjektRolle {
        const feld = FELD_JE_OP[op];
        return feld === null ? 'besitzer' : (this.werte[feld] as ProjektRolle);
    }

    /** Darf jemand mit dieser Projektrolle Bindungen anlegen, entfernen, neu binden? (Dazu kommt canMutate am Kennel.) */
    darfBinden(projektRolle: ProjektRolleOderKeine): boolean {
        return ProjektRang.mindestens(projektRolle, this.werte.binden);
    }

    json(): string {
        return JSON.stringify(this.werte);
    }

    private static gueltig(feld: Feld, wert: unknown): boolean {
        return (typeof wert === 'string' || typeof wert === 'boolean') && WERTE[feld].includes(wert);
    }
}

function istObjekt(wert: unknown): wert is Record<string, unknown> {
    return typeof wert === 'object' && wert !== null && !Array.isArray(wert);
}
