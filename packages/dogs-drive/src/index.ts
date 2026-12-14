/**
 * =========================================================================
 *  DOGS-DRIVE — Dateien im eigenen Google Drive (Ordner „SlopDogs“)
 * =========================================================================
 *
 * Zwei Teile, eine Quelle:
 *   - DriveClient: Drive v3 ueber eine `fetch`-artige Verbindung, ohne Token. Der Server nutzt ihn fuer `/f/`,
 *     den Upload-Weg, die API und die MCP-Werkzeuge (schreibend), der Dog nur lesend.
 *   - DriveDateienRetriever: der Base-Dog, im Kennel-Lauf nur lesend.
 */

export * from './Drive/driveTypes';
export * from './Drive/laufKontext';
export * from './Drive/DriveClient';
export * from './Drive/dateiDienst';
export * from './Drive/DriveDateienRetriever';
export * from './Drive/pacts';
export * from './Drive/driveQuery';
export * from './Drive/interfaces/driveDateienTypes';
