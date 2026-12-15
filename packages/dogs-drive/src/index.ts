/**
 * =========================================================================
 *  DOGS-DRIVE — Dateien im eigenen Google Drive (Ordner „SlopDogs“)
 * =========================================================================
 *
 * Teile, eine Quelle:
 *   - DriveClient: Drive v3 ueber eine `fetch`-artige Verbindung, ohne Token; dazu der oeffentliche Weg ohne Verbindung.
 *   - DriveDateienRetriever: der Base-Dog, im Kennel-Lauf nur lesend. Traegt `static plugin` (Plugin `dateien`, 0.3.0):
 *     MCP-Werkzeuge, REST `/api/dateien`, Kurzweg `/f/`, System-Kennel `datei`, Kennel-Ablage.
 *   - DriveDateiAusgabeRetriever: liefert eine Datei aus (`?datei=<publicId>` oder `?link=<Drive-Link>`).
 *   - DriveAblageRetriever: legt eine Datei aus einem Kennel-Lauf in `SlopDogs/<kennel>` ab.
 */

export * from './Drive/driveTypes';
export * from './Drive/laufKontext';
export * from './Drive/DriveClient';
export * from './Drive/dateiDienst';
export * from './Drive/DriveDateienRetriever';
export * from './Drive/pacts';
export * from './Drive/driveQuery';
export * from './Drive/interfaces/driveDateienTypes';
export * from './Drive/dateiAusgabe';
export * from './Drive/driveLink';
export * from './Drive/DriveDateiAusgabeRetriever';
export * from './Drive/DriveAblageRetriever';
export * from './Drive/plugin/pluginTypen';
export * from './Drive/plugin/hochladeTokens';
export * from './Drive/plugin/dateienDienst';
export * from './Drive/plugin/werkzeuge';
export * from './Drive/plugin/routen';
export * from './Drive/plugin/plugin';
