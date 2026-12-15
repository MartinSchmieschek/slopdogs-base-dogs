/**
 * =========================================================================
 *  PLUGIN-TYPEN — die Plugin-Schnittstelle aus core 0.3.7 (`dogPlugin.ts`), strukturell nachgebildet
 * =========================================================================
 *
 * Dieses Repo baut gegen core 0.3.0; die Typen stehen deshalb hier als Kopie, Feld fuer Feld wie in core (gleiche
 * Namen, gleiche Signaturen, gleiche `readonly`). Der Server typecheckt `DriveDateienRetriever.plugin` gegen
 * `IDogPlugin` aus core 0.3.8 (0.4.0: ohne Kurzweg, mit `dateiGrenzen` am Host). Namen mit Praefix `Drive`, damit sie neben den core-Typen nicht verwechselt werden.
 */

import type { DriveVerbindung } from '../laufKontext';

/** Wie `DOG_PLUGIN_VERSION` in core. */
export const DRIVE_PLUGIN_VERSION = 1;

/** Wie `IDogPlugin`. */
export interface DriveDogPlugin {
    readonly version: 1;
    readonly name: string;
    erzeuge(host: DrivePluginHost): DrivePluginInstanz;
}

/** Wie `PluginFreigabeZeile`. */
export interface DrivePluginFreigabeZeile {
    publicId: string;
    ownerId: string;
    driveFileId: string;
    name: string;
    mimeType: string;
    size: number;
    etag: string | null;
    driveOeffentlich: boolean;
    kontoMail: string | null;
    createdAt: Date;
}

/** Wie `PluginFreigabeDaten`. */
export interface DrivePluginFreigabeDaten {
    name: string;
    mimeType: string;
    size: number;
    etag: string | null;
}

/** Wie `IPluginFreigaben` (die Tabelle DateiFreigabe des Servers). */
export interface DrivePluginFreigaben {
    finde(publicId: string): Promise<DrivePluginFreigabeZeile | null>;
    vonBesitzer(ownerId: string, driveFileIds?: readonly string[]): Promise<Map<string, DrivePluginFreigabeZeile>>;
    freigeben(
        ownerId: string,
        driveFileId: string,
        daten: DrivePluginFreigabeDaten & { driveOeffentlich?: boolean; kontoMail?: string | null },
    ): Promise<DrivePluginFreigabeZeile>;
    aktualisiere(ownerId: string, driveFileId: string, daten: DrivePluginFreigabeDaten): Promise<void>;
    entziehe(ownerId: string, driveFileId: string): Promise<string | null>;
    vermerkeDriveOeffentlich(ownerId: string, driveFileId: string): Promise<boolean>;
    hatZeile(ownerId: string, driveFileId: string): Promise<boolean>;
    ohneOeffentlich(limit: number): Promise<DrivePluginFreigabeZeile[]>;
    vergissNutzer(ownerId: string): Promise<number>;
    vergiss(publicId: string): Promise<void>;
}

/** Wie `PluginVerbindungsStatus`. */
export interface DrivePluginVerbindungsStatus {
    readonly kontoMail: string | null;
    readonly verbundenSeit: string | null;
    readonly laeuftVoraussichtlichAb: string | null;
    readonly hinweisFaellig: boolean;
    readonly ungueltig: boolean;
}

/** Wie `PluginVerbindungsFehler`: erkannt an `name === 'VerbindungsFehler'`. */
export interface DrivePluginVerbindungsFehler extends Error {
    readonly name: 'VerbindungsFehler';
    readonly code: string;
    readonly status?: number;
}

/** Wie `IPluginHost`. */
export interface DrivePluginHost {
    basis(): string;
    readonly verbindenPfad: string;
    verbindung(nutzerId: string, art: 'google', rechte: readonly string[]): Promise<DriveVerbindung>;
    verbindungsStatus(nutzerId: string, art: 'google'): Promise<DrivePluginVerbindungsStatus | null>;
    readonly freigaben: DrivePluginFreigaben;
    readonly fetch: typeof fetch;
    log(stufe: 'info' | 'warn', text: string): void;
    now(): number;
    /** core 0.3.8: die Datei-Grenzen, die ein Nutzer eingestellt hat (hoechstens die des Servers); fehlt bei aelteren Servern. */
    dateiGrenzen?(nutzerId: string): Promise<DrivePluginDateiGrenzen>;
    /** core 0.3.8 (Teil 5): ist dieser Nutzer Besitzer des Kennels? Fuer das Ablegen in den Kennel-Ordner. */
    istKennelBesitzer?(nutzerId: string, kennelId: string): Promise<boolean>;
}

/** Wie `PluginDateiGrenzen` (core 0.3.8). */
export interface DrivePluginDateiGrenzen {
    readonly maxDateiBytes: number;
}

/** Wie `PluginAnfrage`. */
export interface DrivePluginAnfrage {
    readonly params: Readonly<Record<string, string>>;
    readonly query: Readonly<Record<string, string>>;
    readonly body: unknown;
    readonly nutzerId: string | null;
    readonly roh: AsyncIterable<Uint8Array> | null;
    kopf(name: string): string | undefined;
    readonly signal: AbortSignal;
}

/** Wie `PluginAntwort`. */
export interface DrivePluginAntwort {
    readonly status: number;
    readonly json: unknown;
    readonly kopf?: Readonly<Record<string, string>>;
}

/** Wie `PluginRoute`. */
export interface DrivePluginRoute {
    readonly methode: 'GET' | 'POST' | 'PUT' | 'DELETE';
    readonly pfad: string;
    readonly anmeldung: 'pflicht' | 'frei';
    readonly roh?: boolean;
    behandle(anfrage: DrivePluginAnfrage): Promise<DrivePluginAntwort>;
}

/** Wie `PluginWerkzeugErgebnis`. */
export type DrivePluginWerkzeugErgebnis = { readonly ok: true; readonly daten: unknown } | { readonly ok: false; readonly fehler: string };

/** Wie `PluginWerkzeug`. */
export interface DrivePluginWerkzeug {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Readonly<Record<string, unknown>>;
    behandle(args: Readonly<Record<string, unknown>>, aufrufer: { readonly nutzerId: string | null }): Promise<DrivePluginWerkzeugErgebnis>;
}

/** Wie `PluginSystemKennel`. */
export interface DrivePluginSystemKennel {
    readonly id: string;
    readonly name: string;
    readonly beschreibung: string;
    readonly dogIds: readonly string[];
}

/** Wie `AblageDatei`. */
export interface DriveAblageDatei {
    readonly name: string;
    readonly mimeType: string;
    readonly inhalt: Uint8Array;
}

/** Wie `AblageErgebnis`. */
export interface DriveAblageErgebnis {
    readonly name: string;
    readonly groesse: number;
    readonly ueberschrieben: boolean;
}

/** Wie `PluginAblage`. */
export interface DrivePluginAblage {
    readonly art: 'google';
    readonly rechte: readonly string[];
    /** `ziel.nutzerId`: wessen Drive — freigegebene Dateien dieses Nutzers werden nie ueberschrieben; ohne `ziel` nichts. */
    schreibe(
        verbindung: DriveVerbindung,
        kennelId: string,
        datei: DriveAblageDatei,
        ziel?: { readonly nutzerId: string },
    ): Promise<DriveAblageErgebnis>;
}

/** Wie `IPluginInstanz`. */
export interface DrivePluginInstanz {
    readonly werkzeuge?: readonly DrivePluginWerkzeug[];
    readonly routen?: readonly DrivePluginRoute[];
    readonly systemKennel?: DrivePluginSystemKennel;
    readonly ablage?: DrivePluginAblage;
    start?(): Promise<void>;
    vergissNutzer?(nutzerId: string): Promise<void>;
}
