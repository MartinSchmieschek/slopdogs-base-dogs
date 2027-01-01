// Typen und Konstanten des Projektkerns. Teil 1 ist der Vertrag mit dem Lauf, Teil 2 sind die Datenformen der Ansichten
// (../typen.ts macht daraus Text), Teil 3 ist die Ordnung der Rollen, die alle Klassen teilen.
import type { ProjektFehler, ProjektRolle } from '../typen';

export { PROJEKT_EINSTELLUNG_STANDARD, PROJEKT_EREIGNIS_ARTEN, PROJEKT_LAUSCHER_FILTER, PROJEKT_OPS } from './vertrag';
export type { ProjektWeg } from './vertrag';
export type { ProjektBindungsArt, ProjektEinstellung, ProjektFehler, ProjektRolle } from '../typen';

// ---------------------------------------------------------------------------------------------------------------
//  Teil 2: Datenformen
// ---------------------------------------------------------------------------------------------------------------

/** Eine Schreiboperation (ein Wert aus PROJEKT_OPS). */
export type ProjektOp =
    | 'anlegen'
    | 'aendern'
    | 'vorlegen'
    | 'antworten'
    | 'verwerfen'
    | 'erledigen'
    | 'einwerfen'
    | 'eingang_uebernehmen'
    | 'freigeben'
    | 'pruefen'
    | 'uebernehmen'
    | 'fertig'
    | 'abnehmen'
    | 'zurueckweisen'
    | 'zuruecksetzen';

export type ProjektKnotenArt = 'bereich' | 'aufgabe' | 'frage' | 'entscheidung' | 'eingang';
/** Auf wen ein Knoten wartet; '' = auf niemanden. */
export type ProjektWartetAuf = 'mensch' | 'worker' | '';
/** Herkunft eines Knotens oder Ereignisses — setzt nur der Server, aus dem Weg (nie aus dem Body). */
export type ProjektVonArt = 'agent' | 'seite' | 'eingang' | 'lauscher' | 'nutzer';

/** Zaehler je Zweig, aus der schlanken Sicht gerechnet (nichts gespeichert). Nur im `ueberblick`. */
export interface ProjektZaehler {
    readonly wartetMensch: number;
    readonly wartetWorker: number;
    readonly offen: number;
    readonly inArbeit: number;
    readonly erledigt: number;
}

export interface ProjektPfadStueck {
    readonly nr: number;
    readonly titel: string;
}

/** Ein gebauter Stand aus `fertig` (Ereignis `gebaut`, Feld `versionen`). */
export interface ProjektVersionVerweis {
    readonly lineageId: string;
    readonly versionId: string;
}

/**
 * Eine Zeile einer Liste: `zaehler` nur im Ueberblick, `pfad` nur in `wartet` und `detail`. Nur in `wartet`: `kurz` und
 * `geaendert` (ms, mit `nr` der Cursor der Fortsetzung). `versionen` (die zuletzt gebauten Staende einer Aufgabe) nur ab
 * Rolle editor: im Detail einer Aufgabe und in `wartet` bei Aufgaben in `abnahme`.
 */
export interface ProjektZeile {
    readonly nr: number;
    readonly art: ProjektKnotenArt;
    readonly status: string;
    readonly wartetAuf: ProjektWartetAuf;
    readonly titel: string;
    readonly ver: number;
    readonly zaehler?: ProjektZaehler;
    readonly pfad?: readonly ProjektPfadStueck[];
    readonly kurz?: string;
    readonly geaendert?: number;
    readonly versionen?: readonly ProjektVersionVerweis[];
    /** Mindeststufe des Workers (1 leicht, 2 mittel, 3 stark) und noetige Faehigkeiten; fehlt = jeder. */
    readonly stufe?: number;
    readonly braucht?: readonly string[];
}

/** Fortsetzung von `wartet`: die naechste Seite beginnt nach dieser Zeile (geaendertAm `am`, Knoten `vor`). */
export interface ProjektWartetFortsetzung {
    readonly vor: number;
    readonly am: number;
}

/** Ein Ereignis fuer das Paket — ohne `von` (Nutzer-ID) und ohne Langtext. */
export interface ProjektEreignisDaten {
    readonly nr: number;
    readonly knoten: number;
    readonly art: string;
    readonly vonArt: string;
    readonly am: number;
    readonly statusNach: string | null;
    readonly kurz: string;
    /** Von einem Worker, nicht von einem Menschen (auch nicht von dessen KI). */
    readonly worker?: true;
    /** Nur Worker: mit welchem Modell. */
    readonly modell?: string;
}

/**
 * `verborgeneEingaenge` nur, wenn die Rolle (anonym, leser) Eingaenge nicht sieht und welche ausgelassen wurden: nur die
 * Zahl, nie Titel oder Text. `fortsetzung` nur in `wartet`, wenn es nach der letzten Zeile weitergeht.
 */
export interface ProjektListeDaten {
    readonly ansicht: 'ueberblick' | 'wartet' | 'knoten';
    readonly titel: string;
    readonly auf?: 'mensch' | 'worker';
    readonly knoten: number | null;
    readonly zeilen: readonly ProjektZeile[];
    readonly weitere: number;
    readonly verborgeneEingaenge?: number;
    readonly fortsetzung?: ProjektWartetFortsetzung;
}

export interface ProjektDetailDaten {
    readonly ansicht: 'detail';
    readonly knoten: ProjektZeile & {
        readonly kurz: string;
        readonly freigabeVer: number | null;
        readonly geprueftVer: number | null;
        /** Ein Worker haelt die Aufgabe (`in_arbeit`) — wer, verraet die Ansicht nicht. */
        readonly genommen: boolean;
        /** Der Lesende ist selbst der Halter. */
        /** Name des zugewiesenen Workers; nur ab editor, nie fuer Worker. */
        readonly fuer?: string;
        readonly vonDir: boolean;
    };
    readonly text: string;
    readonly textAb: number;
    readonly textGesamt: number;
    readonly fortsetzung: number | null;
    readonly ereignisse: readonly ProjektEreignisDaten[];
    readonly fragen: readonly ProjektZeile[];
}

export interface ProjektVerlaufDaten {
    readonly ansicht: 'verlauf';
    readonly knoten: number | null;
    readonly ereignisse: readonly ProjektEreignisDaten[];
    readonly fortsetzung: number | null;
}

/** Die Varianten eines Vergleichs nebeneinander, nur ab editor. */
export interface ProjektVergleichDaten {
    readonly ansicht: 'vergleich';
    readonly titel: string;
    readonly knoten: ProjektZeile;
    readonly varianten: readonly (ProjektZeile & {
        /** Name des Workers; '' = er ist nicht mehr eingetragen. */
        readonly worker: string;
        readonly modell: string;
        /** Vom Uebernehmen bis zum Ergebnis, ms. */
        readonly dauer: number | null;
        readonly ergebnis: string;
        readonly befunde: readonly { readonly modell: string; readonly text: string }[];
    })[];
}

/** Die Worker des Projekts, nur ab editor. */
export interface ProjektWorkerDaten {
    readonly ansicht: 'worker';
    readonly titel: string;
    readonly worker: readonly {
        readonly name: string;
        readonly modell: string;
        readonly stufe: number;
        readonly kann: readonly string[];
        readonly rollen: readonly string[];
        readonly gesehenAm: number | null;
        readonly haelt: readonly number[];
    }[];
}

export interface ProjektSchreibDaten {
    readonly ansicht: 'schreiben';
    readonly op: string;
    readonly knoten: number;
    readonly ver: number;
    readonly status: string;
    readonly wartetAuf: ProjektWartetAuf;
    readonly ereignis: number;
    readonly angelegt?: readonly number[];
}

export type ProjektDaten =
    ProjektListeDaten | ProjektDetailDaten | ProjektVerlaufDaten | ProjektVergleichDaten | ProjektWorkerDaten | ProjektSchreibDaten;

/** `aktuell` bei `konflikt`: nur diese drei Felder, nie die ganze Zeile (die traegt Nutzer-IDs). */
export interface ProjektKonfliktAktuell {
    readonly knoten: number;
    readonly ver: number;
    readonly status: string;
}

/** Ergebnis eines Dienst-Schritts: Daten oder ein Fehler mit Grund (und bei `konflikt` dem Stand des Knotens). */
export type ProjektErgebnis<T> =
    | { readonly ok: true; readonly daten: T }
    | { readonly ok: false; readonly fehler: ProjektFehler; readonly grund?: string; readonly aktuell?: ProjektKonfliktAktuell };

// ---------------------------------------------------------------------------------------------------------------
//  Teil 3: Ordnung der Rollen
// ---------------------------------------------------------------------------------------------------------------

/** Eine Rolle oder keine. */
export type ProjektRolleOderKeine = ProjektRolle | 'keine';

/** Die Ordnung keine < anonym < leser < editor < besitzer — eine Stelle fuer alle Vergleiche. */
export class ProjektRang {
    private static readonly RANG: Readonly<Record<ProjektRolleOderKeine, number>> = {
        keine: 0,
        anonym: 1,
        leser: 2,
        editor: 3,
        besitzer: 4,
    };

    /** Hat `rolle` mindestens den Rang von `mindestens`? */
    static mindestens(rolle: ProjektRolleOderKeine, mindestens: ProjektRolleOderKeine): boolean {
        return ProjektRang.RANG[rolle] >= ProjektRang.RANG[mindestens];
    }

    static min(a: ProjektRolleOderKeine, b: ProjektRolleOderKeine): ProjektRolleOderKeine {
        return ProjektRang.RANG[a] <= ProjektRang.RANG[b] ? a : b;
    }

    static max(a: ProjektRolleOderKeine, b: ProjektRolleOderKeine): ProjektRolleOderKeine {
        return ProjektRang.RANG[a] >= ProjektRang.RANG[b] ? a : b;
    }
}
