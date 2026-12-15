/**
 * =========================================================================
 *  DATEI-DIENST — was der Server von diesem Paket braucht, ohne es zu importieren
 * =========================================================================
 *
 * Der Server baut die Dateifunktion (/api/dateien, /k/datei, MCP `dateien_*`) nur, wenn die App-Config diesen Base-Dog
 * laedt. Er importiert dogs-drive deshalb nie selbst, sondern findet den Dienst an der Dog-Klasse:
 * `DriveDateienRetriever.dateiDienst`. Fehlt der Dog in der Config, wird das Paket gar nicht geladen.
 * Typen darf der Server per `import type` nehmen (sie fallen beim Uebersetzen weg).
 */

import { DriveClient } from './DriveClient';
import { DRIVE_MAX_BYTES, DriveFehler } from './driveTypes';

export interface DriveDateiDienst {
    /** Steigt, wenn sich die Form aendert; der Server prueft sie. */
    readonly version: 1;
    readonly DriveClient: typeof DriveClient;
    readonly DriveFehler: typeof DriveFehler;
    /** Obergrenze je Datei (Upload und Auslieferung). */
    readonly maxBytes: number;
}

export const DRIVE_DATEI_DIENST: DriveDateiDienst = Object.freeze({
    version: 1 as const,
    DriveClient,
    DriveFehler,
    maxBytes: DRIVE_MAX_BYTES,
});
