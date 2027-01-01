/**
 * Was das Plugin `projekt` vom Server braucht, strukturell nachgebildet (dieses Repo baut gegen core 0.3.0):
 *   - ein eigener Speicher mit Transaktionen,
 *   - Auskunft ueber Kennels und ihre Rechte, und Laeufe als Besitzer (Recht `kennels`, das die Config des Servers vergibt),
 *   - was der Server ueber einen Lauf weiss, der ein Projekt will.
 * Nichts davon weiss, was ein Projekt ist.
 */
import type { IProjektLauf, ProjektLuecke } from './typen';
import type { ProjektWeg } from './kern/vertrag';

// ---------------------------------------------------------------- Speicher

/** Viele Schluessel auf einmal; was es nicht gibt, fehlt in der Antwort. */
export interface IPluginSpeicherLeser {
    viele(schluessel: readonly string[]): Promise<ReadonlyMap<string, unknown>>;
}

/** Der Speicher waehrend einer Transaktion. Gilt nur, solange sie laeuft. */
export interface IPluginSpeicherTx extends IPluginSpeicherLeser {
    set(schluessel: string, wert: unknown): Promise<void>;
    delete(schluessel: string): Promise<boolean>;
    loeschePraefix(praefix: string): Promise<number>;
    /** Eine weitere Sperre bis zum Ende; nur aufsteigend (Zeichenfolge), sonst Fehler. */
    sperre(name: string): Promise<void>;
}

/** Schluessel `[A-Za-z0-9][A-Za-z0-9:._-]{0,199}`, Wert hoechstens 64 KB JSON. */
export interface IPluginTransaktionsSpeicher extends IPluginSpeicherLeser {
    get(schluessel: string): Promise<unknown>;
    set(schluessel: string, wert: unknown): Promise<void>;
    delete(schluessel: string): Promise<boolean>;
    liste(praefix: string, grenze?: number): Promise<string[]>;
    /** Alles oder nichts unter diesen Sperren; wer dieselbe Sperre will, wartet. */
    transaktion<T>(sperren: readonly string[], lauf: (tx: IPluginSpeicherTx) => Promise<T>): Promise<T>;
}

// ---------------------------------------------------------------- Kennels

/** Was ein Nutzer (oder anonym) an einem Kennel darf. Super-User haben hier keine Sonderrechte. */
export interface PluginKennelRecht {
    /** Besitzer oder Editor. */
    readonly mitarbeit: boolean;
    readonly lesen: boolean;
    readonly ausfuehren: boolean;
    readonly aendern: boolean;
    /** Wie `aendern`, als waere der Kennel nicht eingefroren. */
    readonly aendernOhneSperre: boolean;
}

/** Die Kopfversion eines Kennels; alle Rechte gelten fuer genau diesen gelesenen Stand. */
export interface PluginKennelKopf {
    readonly lineageId: string;
    readonly name: string | null;
    /** null = ohne Besitzer, gehoert dem System. */
    readonly besitzerId: string | null;
    readonly eingefroren: boolean;
    /** Privat und mit niemandem geteilt. */
    readonly nurBesitzer: boolean;
    readonly dogIds?: readonly string[];
    readonly besucherSchreibenVon: string | null;
    recht(nutzerId: string | null): PluginKennelRecht;
}

export type PluginEigenlaufPruefung = { readonly ok: true } | { readonly ok: false; readonly grund: string };
export type PluginEigenlaufErgebnis =
    { readonly ok: true } | { readonly ok: false; readonly grund: string; readonly erneutNachMs?: number };

export interface IPluginKennels {
    /** null = es gibt den Kennel sicher nicht; ein Lesefehler wirft. */
    kopf(kennelId: string): Promise<PluginKennelKopf | null>;
    /** Der Geburtsstempel: neu bei jeder Neuanlage derselben ID. */
    geburt(lineageId: string): Promise<string | null>;
    geburten(lineageIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
    /** Stempel lesen, fuer Altbestand vorher anlegen. */
    geburtSichern(lineageId: string): Promise<string>;
    /** Lineages, die der Nutzer besitzt oder editiert. */
    inHand(nutzerId: string): Promise<readonly string[]>;
    vorhanden(lineageIds: readonly string[]): Promise<ReadonlySet<string>>;
    /** Gemerkte Ergebnisse dieses Kennels verwerfen. */
    vergissErgebnisse(lineageId: string): Promise<void>;
    /** Darf der Kennel ohne Zutun seines Besitzers als dieser laufen? */
    pruefeEigenlauf(kennelId: string, besitzerId: string): Promise<PluginEigenlaufPruefung>;
    /** Laeuft als Besitzer, nach derselben Pruefung am selben Stand. `vorgabe` kommt beim Lauf als `projektVorgabe` an. Wirft nie. */
    laufeAlsBesitzer(
        kennelId: string,
        besitzerId: string,
        lauf: { readonly body: unknown; readonly vorgabe: string; readonly signal: AbortSignal },
    ): Promise<PluginEigenlaufErgebnis>;
}

/** Projekte aus einer frueheren Ablage des Servers, nur zum Vorlesen (ablage/ProjektUmzug.ts). */
export interface ProjektAltbestand {
    liste(): Promise<readonly string[]>;
    /** Kopf, Knoten, Ereignisse und Bindungen; null = es gibt das Projekt nicht mehr. */
    lies(pid: string): Promise<unknown>;
}

// ---------------------------------------------------------------- Lauf

/** Was der Server ueber einen Lauf weiss; nie aus Body oder Query. */
export interface ProjektLaufUmgebung {
    readonly kennelId: string;
    readonly versionId: string;
    /** Der Ausfuehrende; null = anonym. */
    readonly nutzerId: string | null;
    readonly superUser: boolean;
    readonly weg: ProjektWeg | null;
    /** Kam der Body vom Aufrufer? */
    readonly anfrageBody: boolean;
    /** Nur ein Lauf ueber `laufeAlsBesitzer`: die `vorgabe` von dort. */
    readonly projektVorgabe: string | null;
    readonly shellKennel: string | null;
    readonly kopfVersion: boolean;
    readonly laufEnde: AbortSignal;
}

/** Das Projekt fuer genau einen Lauf. */
export interface IProjektLaufAnbieter {
    projekt(anfrage?: unknown): Promise<IProjektLauf | null>;
    luecke?(anfrage?: unknown): Promise<ProjektLuecke | null>;
}
