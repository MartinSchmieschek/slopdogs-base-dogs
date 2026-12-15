/**
 * =========================================================================
 *  DRIVE TYPES — Dateien, Fehler, Grenzen
 * =========================================================================
 */

/**
 * Was der Drive-Client fuer einen Aufruf bekommt: eine `fetch`-artige Funktion, die den Zugang selbst einsetzt
 * (im Server die Google-Verbindung des Nutzers). Der Client kennt kein Token und setzt keine Authorization.
 */
export type DriveFetch = (url: string, init?: DriveAnfrage) => Promise<Response>;

/** Ein RequestInit ohne Umleitungs-Wahl: die Verbindung folgt keiner Umleitung. */
export type DriveAnfrage = Omit<RequestInit, 'redirect'>;

/**
 * Ein schlichtes `fetch` ohne Zugang (im Server das globale `fetch`) fuer den oeffentlichen Download einer freigegebenen
 * Datei. Der Client setzt selbst `redirect: 'manual'` und `credentials: 'omit'`.
 */
export type OeffentlichFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Eine Datei im Ordner „SlopDogs“, so wie Lister und Leser sie sehen. */
export interface DriveDatei {
    /** Die Drive-Datei-ID — nie die oeffentliche ID (`?datei=`). */
    id: string;
    name: string;
    mimeType: string;
    /** Bytes; null, wenn Drive keine Groesse kennt. */
    groesse: number | null;
    /** ISO-Zeit der letzten Aenderung. */
    geaendert: string | null;
    erstellt: string | null;
    /** MD5 des Inhalts (Drive), fuer ETag und Vergleich. */
    md5: string | null;
    /** Drive-Version der Datei: steigt mit jeder Aenderung. */
    version: string | null;
    /**
     * Die oeffentliche Adresse (`…/k/datei?datei=<id>`), wenn der Server die Datei freigegeben hat. Die ID kommt aus einer
     * appProperty, die nur der Server setzt; die Adresse wird immer neu aus ihr gebaut (0.4.0), auch wenn dort noch die
     * alte Form `…/f/<id>` steht. Die Wahrheit ist die Freigabe-Tabelle des Servers; das hier ist die Anzeige.
     */
    oeffentlich: string | null;
}

/** Was hochgeladen wird: Name, Typ, optional die Datei, deren Inhalt ersetzt wird. */
export interface DriveHochladen {
    name: string;
    mimeType: string;
    /** Ersetzen statt neu anlegen: die Drive-ID einer Datei aus dem Ordner (sie bleibt, wo sie liegt). */
    ersetzeId?: string;
    /**
     * 0.4.0 (Teil 5): neu anlegen im Kennel-Ordner `SlopDogs/<kennel>` statt im Ordner „SlopDogs“ (angelegt, wenn er fehlt).
     * Ob der Nutzer dort ablegen darf (nur der Kennel-Besitzer), prueft der Aufrufer.
     */
    kennel?: string;
}

export type DriveFehlerCode =
    | 'ungueltig'
    | 'nicht_gefunden'
    | 'zu_gross'
    | 'verbindung_ungueltig'
    | 'keine_rechte'
    | 'speicher_voll'
    | 'drive_ausgelastet'
    | 'bereich_ungueltig'
    | 'drive_fehler'
    /** Oeffentlicher Download: Google liefert die Datei nicht ohne Anmeldung (nicht oder nicht mehr freigegeben, fehlt). */
    | 'nicht_oeffentlich'
    /** Oeffentlicher Download: statt der Datei kam etwas anderes (HTML-Seite, falsche Laenge, falscher Bereich). */
    | 'keine_datei'
    /** Oeffentlicher Download: keine Antwort (Netz, Frist bis zu den Kopfzeilen) — kein Hinweis auf die Freigabe. */
    | 'oeffentlich_nicht_erreichbar';

/** Ein Fehler des Drive-Clients: `code` ist stabil, `message` fuer Menschen — nie mit Token oder Rumpf von Google. */
export class DriveFehler extends Error {
    constructor(
        readonly code: DriveFehlerCode,
        message: string,
        /** HTTP-Status, den ein Server dafuer zeigen sollte. */
        readonly status = 502,
    ) {
        super(message);
        this.name = 'DriveFehler';
    }
}

/** Obergrenze je Datei (Upload und Auslieferung); ein Besitzer kann sie fuer sein Drive senken (`IPluginHost.dateiGrenzen`). */
export const DRIVE_MAX_BYTES = 25 * 1024 * 1024;
