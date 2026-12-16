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

/** Wie `IPluginHost`, nur was die Shell nutzt. `shellKennel` ist neu (Server mit Feld `shellFaehigkeiten`); fehlt es, gilt jeder Kennel als nicht angemeldet. */
export interface ShellPluginHost {
    shellKennel?(kennelId: string, nutzerId: string | null): Promise<ShellKennelInfo | null>;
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
    readonly anmeldung: 'frei';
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
