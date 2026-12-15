/**
 * =========================================================================
 *  DRIVE DATEIEN TYPES — was der Drive-Dog liefert
 * =========================================================================
 */

import type { DriveDatei } from '../driveTypes';

/**
 * Warum es in diesem Lauf keine Verbindung gibt (0.4.0):
 *   - `anonym`: nicht angemeldet.
 *   - `nicht_verbunden`: der Ausfuehrende hat keine Google-Verbindung (nur dann `verbindenPfad`).
 *   - `verbindung_ungueltig`: abgelaufen oder widerrufen — neu verbinden (`verbindenPfad`).
 *   - `rechte_fehlen`: verbunden, aber ohne `drive.file` — neu verbinden (`verbindenPfad`).
 *   - `nicht_bestaetigt`: eigener Kennel, aber Kennel oder eigene Dogs nicht als eigene bestaetigt (`bestaetigenPfad`).
 *   - `fremde_dogs`: der Kennel enthaelt Dogs, die nicht aus deiner Hand stammen — kein Verbinden hilft.
 *   - `fremder_kennel`: der Kennel gehoert jemand anderem — Drive-Dateien gibt es nur in eigenen Kennels.
 *   - `nicht_verfuegbar`: der Server bietet Google-Verbindungen gerade nicht an.
 *   - `kein_kontext`: der Server gibt Base-Dogs keinen Lauf-Kontext (core vor 0.3.4).
 * Ein aelterer Server nennt keinen Grund: dann `nicht_verbunden` mit dem alten, allgemeinen Hinweis.
 */
export type DriveNichtVerbundenGrund =
    | 'anonym'
    | 'nicht_verbunden'
    | 'verbindung_ungueltig'
    | 'rechte_fehlen'
    | 'nicht_bestaetigt'
    | 'fremde_dogs'
    | 'fremder_kennel'
    | 'nicht_verfuegbar'
    | 'kein_kontext';

/** Keine Verbindung in diesem Lauf — eine Antwort, kein Fehler. */
export interface DriveNichtVerbunden {
    verbunden: false;
    grund: DriveNichtVerbundenGrund;
    hinweis: string;
    /** Relativ zum Dienst, im Browser angemeldet oeffnen — nur, wenn Verbinden hilft (nicht_verbunden, verbindung_ungueltig, rechte_fehlen). */
    verbindenPfad?: string;
    /** Relativ zum Dienst: die Kennel-Einstellungen, in denen der Besitzer bestaetigt — nur bei `nicht_bestaetigt`. */
    bestaetigenPfad?: string;
}

/** Mit Verbindung: Liste, oder eine Datei (mit Text), oder ein Fehler von Drive. */
export interface DriveVerbunden {
    verbunden: true;
    ordner: string;
    /**
     * 0.4.0 (Teil 5): `drive` = das eigene Drive des Ausfuehrenden (ganzer Ordner „SlopDogs“); `kennel` = nur der Ordner
     * dieses Kennels im Drive des Kennel-Besitzers, nur lesend (auch fuer Editoren).
     */
    bereich: 'drive' | 'kennel';
    dateien?: DriveDatei[];
    naechsteSeite?: string | null;
    datei?: DriveDatei;
    text?: string;
    fehler?: { code: string; meldung: string };
}

export type DriveDateienErgebnis = DriveVerbunden | DriveNichtVerbunden;
