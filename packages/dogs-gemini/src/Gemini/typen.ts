/**
 * =========================================================================
 *  TYPEN — Plugin- und Lauf-Vertrag aus core 0.3.9, strukturell nachgebildet
 * =========================================================================
 *
 * Dieses Repo baut gegen core 0.3.0; die Typen stehen deshalb hier als Kopie, nur die Felder, die dieses Paket braucht
 * (gleiche Namen, gleiche Signaturen, gleiche `readonly`). Jeder Typ ist eine Teilmenge des core-Typs: der Server
 * typecheckt `GeminiStatus.plugin` gegen `IDogPlugin` und `GeminiStatus.anmeldung` gegen `readonly Anmeldung[]` aus
 * core 0.3.9. Namen mit Praefix `Gemini`, damit sie neben den core-Typen nicht verwechselt werden.
 */

/** Wie `DOG_PLUGIN_VERSION` in core. */
export const GEMINI_PLUGIN_VERSION = 1;

/** Wie `IDogPlugin`. */
export interface GeminiDogPlugin {
    readonly version: 1;
    readonly name: string;
    erzeuge(host: GeminiPluginHost): GeminiPluginInstanz;
}

/** Wie `IPluginHost` (nur die Teile, die das Plugin `gemini` nutzt). */
export interface GeminiPluginHost {
    basis(): string;
    /** `fetch` nach aussen ohne Cookies (in Tests ersetzbar). */
    readonly fetch: typeof fetch;
    log(stufe: 'info' | 'warn', text: string): void;
    now(): number;
    /**
     * core 0.3.9: der Klartext des eigenen Schluessels dieses Nutzers unter einem Alias, den ein Base-Dog dieses Pakets in
     * `static anmeldung` deklariert. Nur serverseitig; gehoert in keine Antwort, kein Log und keinen Speicher. Fehlt bei
     * aelteren Servern.
     */
    schluessel?(nutzerId: string, alias?: string): Promise<string | null>;
    /**
     * Kennel-Shell: der Key fuer ein Token in einem Kennel — der eigene des Besuchers, sonst der freigegebene des Kennel-Besitzers
     * (Key-Store: Nutzung besucher, Kennel bestaetigt), serverseitig entschieden und gezaehlt. Fehlt bei aelteren Servern.
     */
    schluesselFuerKennel?(
        kennelId: string,
        nutzerId: string | null,
    ): Promise<
        { wert: string; herkunft: 'eigener' | 'besitzer'; besitzerId?: string } | { grund: 'kein_key' | 'besucher_limit_erreicht' } | null
    >;
}

/** Wie `PluginAnfrage` (nur die Teile, die das Plugin liest — vom Body nur das Feld `kennel`, nie Modell, Zeiten oder Nutzungen). */
export interface GeminiPluginAnfrage {
    readonly nutzerId: string | null;
    readonly body?: unknown;
    /** Quelle der Anfrage (vom Server bestimmt) — nur als Schluessel der Drossel fuer anonyme Besucher. */
    readonly quelle?: string;
    readonly signal: AbortSignal;
}

/** Wie `PluginAntwort`. */
export interface GeminiPluginAntwort {
    readonly status: number;
    readonly json: unknown;
    readonly kopf?: Readonly<Record<string, string>>;
}

/** Wie `PluginRoute`. */
export interface GeminiPluginRoute {
    readonly methode: 'GET' | 'POST' | 'PUT' | 'DELETE';
    readonly pfad: string;
    readonly anmeldung: 'pflicht' | 'frei';
    /** core 0.3.9: nur die Browser-Sitzung, kein Bearer-/Personal-Token (der Server antwortet sonst 403). */
    readonly nurSitzung?: boolean;
    behandle(anfrage: GeminiPluginAnfrage): Promise<GeminiPluginAntwort>;
}

/** Wie `IPluginInstanz`. */
export interface GeminiPluginInstanz {
    readonly routen?: readonly GeminiPluginRoute[];
    vergissNutzer?(nutzerId: string): Promise<void>;
}

/** Wie `ApiKeyAnmeldung` in core 0.3.9 (mit den Katalog-Feldern fuer die Key-Liste der Kontoseite). */
export interface GeminiApiKeyAnmeldung {
    readonly art: 'apiKey';
    readonly alias: string;
    readonly domains: readonly string[];
    readonly wozu: string;
    readonly titel?: string;
    readonly beschreibung?: string;
    readonly hinweis?: string;
    readonly bezugUrl?: string;
}

/** Wie `SchluesselHerkunft`. */
export type GeminiSchluesselHerkunft = 'eigener' | 'besitzer';

/** Wie `ISchluessel` — ohne `fetch`: der Status-Dog fragt nur, ob es den Schluessel gibt, und ruft nie das Netz. */
export interface GeminiSchluessel {
    readonly art: 'apiKey';
    readonly alias: string;
    readonly herkunft: GeminiSchluesselHerkunft;
}

/** Wie `VerbindungsLueckeGrund`. */
export type GeminiLueckeGrund =
    | 'anonym'
    | 'nicht_verbunden'
    | 'verbindung_ungueltig'
    | 'rechte_fehlen'
    | 'nicht_bestaetigt'
    | 'fremde_dogs'
    | 'fremder_kennel'
    | 'schreiben_aus'
    | 'nicht_verfuegbar';

/** Wie `VerbindungsLuecke`. */
export interface GeminiLuecke {
    readonly grund: GeminiLueckeGrund;
    readonly bestaetigenPfad?: string;
}

/** Wie `IBaseDogLaufKontext` (nur die Teile, die `GeminiStatus` braucht). */
export interface GeminiLaufKontext {
    readonly nutzerId: string | null;
    readonly anonym: boolean;
    readonly persoenlich: boolean;
    /** core 0.3.9: null = eigener Lauf des Ausfuehrenden; sonst der Grund. Fehlt bei aelteren Servern. */
    eigenerLauf?(): Promise<GeminiLuecke | null>;
    /** core 0.3.6: der Schluessel unter diesem Alias (eigener oder freigegebener des Besitzers); null ohne. */
    schluessel?(alias: string): Promise<GeminiSchluessel | null>;
}
