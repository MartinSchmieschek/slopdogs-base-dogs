/**
 * =========================================================================
 *  DOGS-PROJEKT — ein Projekt, an das Kennels gebunden sind
 * =========================================================================
 *
 *   - ProjektDog: der Base-Dog. Im Lauf eines gebundenen Kennels liest und schreibt er das Projekt (Knoten, Ereignisse);
 *     das Paket baut nur Anfrage und Text, alle Rechte rechnet der Server. Traegt `static plugin` (Plugin `projekt`).
 *   - ProjektBeispiel: feste Beispielseite, Lead des System-Kennels `projekt-beispiel` (bringt das Plugin mit).
 *   - Plugin `projekt`: Routen `/api/projekt` fuer Anlegen, Einstellen, Binden und Loeschen (nur Browser-Sitzung) und Werkzeuge
 *     fuer die KI des Nutzers (auflisten, anlegen, umbenennen, binden, loesen; ohne Einstellungen und Loeschen); Worker mit
 *     eigenem MCP-Zugang `/api/projekt/worker`, die Arbeit holen und liefern (jedes MCP-Programm, jedes Modell).
 */

export * from './Projekt/typen';
export * from './Projekt/anfrage';
export * from './Projekt/pacts';
export * from './Projekt/ansicht/text';
export * from './Projekt/plugin/routen';
export * from './Projekt/plugin/werkzeuge';
export * from './Projekt/plugin/workerText';
export * from './Projekt/plugin/workerMcp';
export * from './Projekt/plugin/plugin';
export * from './Projekt/ProjektDog';
export * from './Projekt/ProjektBeispiel';
