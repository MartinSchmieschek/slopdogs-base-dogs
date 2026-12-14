/**
 * =========================================================================
 *  DRIVE DATEIEN TYPES — was der Drive-Dog liefert
 * =========================================================================
 */

import type { DriveDatei } from '../driveTypes';

/** Keine Verbindung in diesem Lauf — eine Antwort, kein Fehler. */
export interface DriveNichtVerbunden {
    verbunden: false;
    /** anonym, nicht_verbunden (auch: fremder Kennel, Recht fehlt), verbindung_ungueltig (abgelaufen/widerrufen), kein_kontext. */
    grund: 'anonym' | 'nicht_verbunden' | 'verbindung_ungueltig' | 'kein_kontext';
    hinweis: string;
    /** Relativ zum Dienst, im Browser angemeldet oeffnen. */
    verbindenPfad: string;
}

/** Mit Verbindung: Liste, oder eine Datei (mit Text), oder ein Fehler von Drive. */
export interface DriveVerbunden {
    verbunden: true;
    ordner: string;
    dateien?: DriveDatei[];
    naechsteSeite?: string | null;
    datei?: DriveDatei;
    text?: string;
    fehler?: { code: string; meldung: string };
}

export type DriveDateienErgebnis = DriveVerbunden | DriveNichtVerbunden;
