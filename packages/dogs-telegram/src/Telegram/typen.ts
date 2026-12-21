/**
 * =========================================================================
 *  TYPEN — Plugin-Schnittstelle und Lauf-Kontext aus core 0.3.9, strukturell nachgebildet
 * =========================================================================
 *
 * Dieses Repo baut gegen core 0.3.0; die Typen stehen deshalb hier als Kopie (gleiche Namen der Felder, gleiche
 * Signaturen), mit Praefix `Telegram`, damit sie neben den core-Typen nicht verwechselt werden. Vom Host nur, was das
 * Plugin nutzt: der `IPluginHost` des Servers bleibt zuweisbar. Fehlt eine optionale Methode (aelterer Server), antworten
 * Routen und Dogs mit `nicht_verfuegbar`.
 */

/** Wie `DOG_PLUGIN_VERSION` in core. */
export const TELEGRAM_PLUGIN_VERSION = 1;

/** Wie `PLUGIN_SPEICHER_SCHLUESSEL_RX` (core 0.3.9). */
export const TELEGRAM_SPEICHER_SCHLUESSEL_RX = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/;
/** Wie `PLUGIN_SPEICHER_WERT_MAX` (core 0.3.9). */
export const TELEGRAM_SPEICHER_WERT_MAX = 64 * 1024;
/** Wie `PLUGIN_SPEICHER_LISTE_MAX` (core 0.3.9). */
export const TELEGRAM_SPEICHER_LISTE_MAX = 500;

/** Wie `IPluginSpeicher` (core 0.3.9). */
export interface TelegramPluginSpeicher {
    get(schluessel: string): Promise<unknown>;
    set(schluessel: string, wert: unknown): Promise<void>;
    /** true, wenn es den Schluessel gab — von gleichzeitigen Aufrufen bekommt genau einer true. */
    delete(schluessel: string): Promise<boolean>;
    liste(praefix: string, grenze?: number): Promise<string[]>;
    leere(): Promise<number>;
}

/** Wie `IPluginHost` (core 0.3.9), nur die Teile, die dieses Plugin nutzt. */
export interface TelegramPluginHost {
    basis(): string;
    readonly fetch: typeof fetch;
    log(stufe: 'info' | 'warn', text: string): void;
    now(): number;
    speicher?(nutzerId: string): TelegramPluginSpeicher;
    speicherGlobal?(): TelegramPluginSpeicher;
    schluessel?(nutzerId: string, alias?: string): Promise<string | null>;
}

/** Wie `PluginAnfrage`. */
export interface TelegramPluginAnfrage {
    readonly params: Readonly<Record<string, string>>;
    readonly query: Readonly<Record<string, string>>;
    readonly body: unknown;
    readonly nutzerId: string | null;
    readonly roh: AsyncIterable<Uint8Array> | null;
    kopf(name: string): string | undefined;
    readonly signal: AbortSignal;
    /** core 0.3.9: Quelle der Anfrage (Client-Adresse, vom Server bestimmt) — nur als Schluessel der Drossel. */
    readonly quelle?: string;
}

/** Wie `PluginSeite` (core 0.3.9). */
export interface TelegramPluginSeite {
    readonly art: 'html' | 'javascript' | 'css';
    readonly inhalt: string;
}

/** Wie `PluginAntwort` (mit `seite`, core 0.3.9). */
export interface TelegramPluginAntwort {
    readonly status: number;
    readonly json: unknown;
    readonly kopf?: Readonly<Record<string, string>>;
    readonly seite?: TelegramPluginSeite;
}

/** Wie `PluginRoute`. */
export interface TelegramPluginRoute {
    readonly methode: 'GET' | 'POST' | 'PUT' | 'DELETE';
    readonly pfad: string;
    readonly anmeldung: 'pflicht' | 'frei';
    /** core 0.3.9: nur die Browser-Sitzung, kein Bearer-/Personal-Token (der Server antwortet sonst 403). */
    readonly nurSitzung?: boolean;
    readonly roh?: boolean;
    behandle(anfrage: TelegramPluginAnfrage): Promise<TelegramPluginAntwort>;
}

/** Wie `IPluginInstanz` (nur Routen und vergissNutzer). */
export interface TelegramPluginInstanz {
    readonly routen?: readonly TelegramPluginRoute[];
    start?(): Promise<void>;
    vergissNutzer?(nutzerId: string): Promise<void>;
}

/** Wie `IDogPlugin`. */
export interface TelegramDogPlugin {
    readonly version: 1;
    readonly name: string;
    erzeuge(host: TelegramPluginHost): TelegramPluginInstanz;
}

/** Wie `ApiKeyAnmeldung` (core 0.3.9). */
export interface TelegramApiKeyAnmeldung {
    readonly art: 'apiKey';
    readonly alias: string;
    readonly domains: readonly string[];
    readonly wozu: string;
    readonly titel?: string;
    readonly beschreibung?: string;
    readonly hinweis?: string;
    readonly bezugUrl?: string;
    readonly einrichtenPfad?: string;
}

/** Wie `SchluesselAnfrage` (core 0.3.6), dazu die Rumpf-Art des Servers (SlopDogs-Server 0.15.0). */
export interface TelegramSchluesselAnfrage {
    readonly method?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
    readonly signal?: AbortSignal;
    /** `bytes`: der Rumpf der Response sind die Bytes selbst (`arrayBuffer()`), Marke `x-slopdogs-antwort: bytes`. */
    readonly antwort?: 'text' | 'bytes';
    /** Mit `antwort: 'bytes'`: groesster Rumpf in Bytes (1..8 MB, Standard 5 MB). */
    readonly maxBytes?: number;
}

/** Kopfzeile, mit der der Server einen Rumpf aus rohen Bytes markiert (Wert `bytes`, SlopDogs-Server 0.15.0). */
export const TELEGRAM_ANTWORT_KOPF = 'x-slopdogs-antwort';

/** Wie `ISchluessel` (core 0.3.6): nie der Klartext, nur `fetch` mit Platzhalter. */
export interface TelegramSchluessel {
    readonly art: 'apiKey';
    readonly alias: string;
    readonly herkunft: 'eigener' | 'besitzer';
    readonly fingerabdruck: string;
    fetch(url: string, init?: TelegramSchluesselAnfrage): Promise<Response>;
}

/** Wie `VerbindungsLueckeGrund` (core 0.3.8). */
export type TelegramLueckeGrund =
    | 'anonym'
    | 'nicht_verbunden'
    | 'verbindung_ungueltig'
    | 'rechte_fehlen'
    | 'nicht_bestaetigt'
    | 'fremde_dogs'
    | 'fremder_kennel'
    | 'schreiben_aus'
    | 'nicht_verfuegbar';

/** Wie `VerbindungsLuecke` (core 0.3.8). */
export interface TelegramLuecke {
    readonly grund: TelegramLueckeGrund;
    readonly bestaetigenPfad?: string;
}

/** Wie `IBaseDogLaufKontext` (core 0.3.9), nur die Teile, die die Telegram-Dogs nutzen. */
export interface TelegramLaufKontext {
    readonly nutzerId: string | null;
    readonly anonym: boolean;
    readonly persoenlich?: boolean;
    schluessel?(alias: string): Promise<TelegramSchluessel | null>;
    /** core 0.3.9: null = eigener Lauf (Kennel in eigener Hand, bestaetigt, keine fremden Dogs); sonst der Grund. */
    eigenerLauf?(): Promise<TelegramLuecke | null>;
}
