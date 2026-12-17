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
    /**
     * Kennel-Shell (B1): ist dieser Kennel fuer diesen Nutzer "eigen und sicher"? Dieselbe Regel wie
     * `DogRunPolicy.verbindungsLueckeGrund` (wie beim Drive-Dog): der Besucher ist angemeldet und der Besitzer, Kennel und alle
     * eigenen (Nicht-Base-)Dogs sind bestaetigt und stammen aus seiner Hand — keine fremden Haende. Nur dann bekommt ein Token aus
     * seinem eigenen Key die lange Laufzeit. Der Server haengt die Methode nur am Host des Plugins `gemini` an; fehlt sie (aelterer
     * Server), wirft sie oder liefert sie nicht `true`, gilt die kurze Laufzeit.
     */
    kennelEigenSicher?(kennelId: string, nutzerId: string): Promise<boolean>;
    /**
     * Kennel-Shell (Nira 6, B-neu-2/C-neu-1): passt die Konto-Marke der Shell-Seite zur Sitzung (`nutzerId` ist der echte Nutzer der
     * Sitzung, auch auf der Besucher-Route), und deckt der Server einen Start ohne Karte noch (Erlaubnis-Schluessel, eigen und sicher)?
     * Dieselbe Methode wie am Host des Plugins `shell`. Fehlt sie (aelterer Server) oder wirft sie: ohne Karte gilt nie, die Marke wird
     * nicht geprueft.
     */
    shellStartPruefen?(kennelId: string, nutzerId: string | null, pruefung: GeminiStartPruefung): Promise<GeminiStartUrteil>;
    /** core 0.3.9: der Speicher dieses Plugins fuer diesen Nutzer (hier: die Einstellungen der Notbremse). Fehlt bei aelteren Servern. */
    speicher?(nutzerId: string): GeminiPluginSpeicher;
}

/** Wie `IPluginSpeicher` (nur `get` und `set`). */
export interface GeminiPluginSpeicher {
    get(schluessel: string): Promise<unknown>;
    set(schluessel: string, wert: unknown): Promise<void>;
}

/** Wie `ShellStartPruefung` in dogs-shell: Marke und Schluessel nur in ihrer Form, sonst fehlen sie. */
export interface GeminiStartPruefung {
    readonly konto?: string;
    readonly erlaubnis?: string;
    readonly ohneKarte: boolean;
    readonly faehigkeit: 'token:gemini';
}

/** Wie `ShellStartUrteil` in dogs-shell. */
export type GeminiStartUrteil = 'ok' | 'konto_gewechselt' | 'karte_noetig';

/**
 * Wie `PluginAnfrage` (nur die Teile, die das Plugin liest — vom Body nur `kennel` und die Felder der Kennel-Shell `konto`, `erlaubnis`,
 * `ohneKarte`, jedes in fester Form; nie Modell, Zeiten oder Nutzungen).
 */
export interface GeminiPluginAnfrage {
    readonly nutzerId: string | null;
    readonly body?: unknown;
    /** Quelle der Anfrage (vom Server bestimmt) — nur als Schluessel der Drossel fuer anonyme Besucher. */
    readonly quelle?: string;
    readonly signal: AbortSignal;
    /** Ein Kopf der Anfrage (Notbremse: `origin`, `sec-fetch-site`, `host`). Fehlt nur in alten Tests. */
    kopf?(name: string): string | undefined;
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

/** Wie `PluginWerkzeugErgebnis`. */
export type GeminiWerkzeugErgebnis = { readonly ok: true; readonly daten: unknown } | { readonly ok: false; readonly fehler: string };

/** Wie `PluginWerkzeug` (MCP). */
export interface GeminiPluginWerkzeug {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Readonly<Record<string, unknown>>;
    behandle(args: Readonly<Record<string, unknown>>, aufrufer: { readonly nutzerId: string | null }): Promise<GeminiWerkzeugErgebnis>;
}

/** Wie `IPluginInstanz`. */
export interface GeminiPluginInstanz {
    readonly werkzeuge?: readonly GeminiPluginWerkzeug[];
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
