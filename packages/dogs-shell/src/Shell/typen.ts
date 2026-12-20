import type { ShellKennelInfo } from './shellSeite';

/**
 * =========================================================================
 *  TYPEN — Plugin-Schnittstelle aus core 0.3.9, strukturell nachgebildet (wie dogs-telegram)
 * =========================================================================
 *
 * Dieses Repo baut gegen core 0.3.0. Neu gegenueber core 0.3.9: `PluginSeite.kennelInhalt` — die Seite traegt Kennel-HTML in einem
 * sandboxed Rahmen (srcdoc); der Server setzt dann nur `frame-ancestors 'none'`. Aeltere Server kennen das Feld nicht und liefern die
 * strenge Seiten-CSP: die Seite laedt, der Rahmen bleibt leer.
 */

/** Wie `DOG_PLUGIN_VERSION` in core. */
export const SHELL_PLUGIN_VERSION = 1;

/**
 * Protokoll zwischen Server und Shell-Plugin an `POST /intern/seite/:kennelId` (Body `{ srcdoc, marke, protokoll }`, Antwort
 * `json: { protokoll }`). Nur bei Gleichstand gibt es die Shell; sonst liefert der Server den Kennel roh mit Sandbox.
 * 2 = Bindung per Marke mit `shell:geladen`, Links per `<base target=_top>`, Konto-Marke und `eigenSicher` in der Auskunft.
 */
export const SHELL_PROTOKOLL = 2;

/**
 * Was ein Start ohne Karte (oder eine Token-Anfrage) dem Server zeigt: die Konto-Marke und den Erlaubnis-Schluessel der Seite (beide nur
 * in der Form von SHELL_ERLAUBNIS_RX, sonst fehlen sie), ob ohne Karte gestartet wird und welche Faehigkeit.
 */
export interface ShellStartPruefung {
    readonly konto?: string;
    readonly erlaubnis?: string;
    readonly ohneKarte: boolean;
    readonly faehigkeit: string;
}

/**
 * Das Urteil des Servers: `ok`; `konto_gewechselt` = die Konto-Marke passt nicht zur Sitzung (anderes Konto, abgemeldet, abgelaufen);
 * `karte_noetig` = ohne Karte nicht mehr gedeckt (Erlaubnis-Schluessel veraltet: Besitzer, Faehigkeiten, Editoren, Besucher; Gemini mit
 * eigenem Key nicht mehr eigen und sicher).
 */
export type ShellStartUrteil = 'ok' | 'konto_gewechselt' | 'karte_noetig';

/**
 * Was die Seite die Shell an einem Ziel-Kennel laufen laesst (`kennel_lauf`, Route `POST /api/shell/lauf`): das Ziel aus `laufZiele`,
 * dazu hoechstens eine flache Query (Strings) und ein JSON-Body. Fehlt `body`, gibt es keinen (der Server rechnet `anfrageBody` daraus).
 */
export interface ShellLaufAnfrage {
    readonly ziel: string;
    readonly query?: Readonly<Record<string, string>>;
    readonly body?: unknown;
}

/** Antwort des Hosts auf einen Lauf: Status und JSON (das Lead-Ergebnis des Ziels oder ein Fehlerobjekt), unveraendert an die Seite. */
export interface ShellLaufErgebnis {
    readonly status: number;
    readonly json: unknown;
}

/** Wie `IPluginHost`, nur was die Shell nutzt. `shellKennel` ist neu (Server mit Feld `shellFaehigkeiten`); fehlt es, gilt jeder Kennel als nicht angemeldet. */
export interface ShellPluginHost {
    shellKennel?(kennelId: string, nutzerId: string | null): Promise<ShellKennelInfo | null>;
    /** Frisch gerechnet (nie aus einem Merk-Speicher). Fehlt (aelterer Server) oder wirft: ein Start ohne Karte gilt als `karte_noetig`. */
    shellStartPruefen?(kennelId: string, nutzerId: string | null, pruefung: ShellStartPruefung): Promise<ShellStartUrteil>;
    /**
     * Laesst den Ziel-Kennel `anfrage.ziel` mit der Sitzung von `nutzerId` laufen, im Auftrag des Shell-Kennels `kennelId` (Weg `shell`).
     * Nur Server mit der Projekt-Stufe (core 0.3.10, slopdogs-server 0.13.0). Der Server prueft alles selbst: `kennel_lauf` in den
     * Faehigkeiten des Shell-Kennels, `ziel` in dessen `shellLaufZiele`, eigene, bestaetigte Hand des Nutzers am Shell-Kennel, Zugriff
     * auf das Ziel, Lauf-Grenzen; die Antwort ist das Lead-Ergebnis des Ziels (gekappt). Fehlt die Methode, antwortet `/lauf` mit 404.
     */
    shellLauf?(kennelId: string, nutzerId: string, anfrage: ShellLaufAnfrage): Promise<ShellLaufErgebnis>;
}

/** Wie `PluginAnfrage`, nur die genutzten Felder. */
export interface ShellPluginAnfrage {
    readonly params: Readonly<Record<string, string>>;
    readonly body: unknown;
    readonly nutzerId: string | null;
}

/**
 * Eine Seite des Plugins. `kennelInhalt: true` => die Seite traegt Kennel-HTML in einem sandboxed Rahmen; der Server setzt dann nur
 * `frame-ancestors 'none'` statt der strengen Seiten-CSP (der Rahmen erbt sie, und Kennel-Code muss so laufen wie unter /k/).
 */
export interface ShellPluginSeite {
    readonly art: 'html' | 'javascript' | 'css';
    readonly inhalt: string;
    readonly kennelInhalt?: boolean;
}

/** Wie `PluginAntwort` (mit `seite`). */
export interface ShellPluginAntwort {
    readonly status: number;
    readonly json: unknown;
    readonly kopf?: Readonly<Record<string, string>>;
    readonly seite?: ShellPluginSeite;
}

/** Wie `PluginRoute`. */
export interface ShellPluginRoute {
    readonly methode: 'GET' | 'POST';
    readonly pfad: string;
    readonly anmeldung: 'pflicht' | 'frei';
    /** core 0.3.9: nur die Browser-Sitzung, kein Bearer-/Personal-Token (der Server antwortet sonst 403); Same-Origin-Schutz. */
    readonly nurSitzung?: boolean;
    behandle(anfrage: ShellPluginAnfrage): Promise<ShellPluginAntwort>;
}

/** Wie `IPluginInstanz`. */
export interface ShellPluginInstanz {
    readonly routen: readonly ShellPluginRoute[];
}

/** Wie `IDogPlugin`. */
export interface ShellDogPlugin {
    readonly version: 1;
    readonly name: string;
    erzeuge(host: ShellPluginHost): ShellPluginInstanz;
}
