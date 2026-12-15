/**
 * =========================================================================
 *  DRIVE QUERY — Pruefung der Abfrage mit klaren Fehlern
 * =========================================================================
 */

import type { DriveDateienQuery } from './pacts';

/** Ungueltige Abfrage — der Text sagt, welcher Parameter was erwartet. */
export class DriveQueryError extends Error {
    constructor(message: string) {
        super(`DriveDateienRetriever: ${message}`);
        this.name = 'DriveQueryError';
    }
}

export interface DriveParams {
    datei: string | null;
    inhalt: 'text' | null;
    seite: string | null;
    /** `kennel`: nur der Kennel-Ordner; null: das eigene Drive (ersatzweise der Kennel-Ordner). */
    bereich: 'kennel' | null;
}

const ID_RX = /^[A-Za-z0-9_-]{10,200}$/;
const SEITE_RX = /^[\x21-\x7e]{1,2048}$/;

const leer = (raw: unknown): boolean => raw === undefined || raw === null || String(raw).trim() === '';

/**
 * Nur Lesen: `datei`, `inhalt=text`, `seite`. Alles, was nach Schreiben aussieht (aktion, loeschen, freigeben …),
 * kennt der Dog nicht — es gibt dafuer kein Feld.
 */
export function parseDriveQuery(query: Partial<DriveDateienQuery>): DriveParams {
    const datei = leer(query.datei) ? null : String(query.datei).trim();
    if (datei !== null && !ID_RX.test(datei))
        throw new DriveQueryError(`datei must be a Drive file id from the list (got ${JSON.stringify(datei.slice(0, 80))})`);
    const inhaltRoh = leer(query.inhalt) ? null : String(query.inhalt).trim().toLowerCase();
    if (inhaltRoh !== null && inhaltRoh !== 'text')
        throw new DriveQueryError(`inhalt must be "text" (got ${JSON.stringify(inhaltRoh.slice(0, 40))})`);
    if (inhaltRoh !== null && datei === null) throw new DriveQueryError('inhalt=text needs datei=<driveId>');
    const seite = leer(query.seite) ? null : String(query.seite).trim();
    if (seite !== null && !SEITE_RX.test(seite)) throw new DriveQueryError('seite must be the naechsteSeite token of a previous answer');
    const bereichRoh = leer(query.bereich) ? null : String(query.bereich).trim().toLowerCase();
    if (bereichRoh !== null && bereichRoh !== 'kennel')
        throw new DriveQueryError(`bereich must be "kennel" (got ${JSON.stringify(bereichRoh.slice(0, 40))})`);
    return { datei, inhalt: inhaltRoh === 'text' ? 'text' : null, seite, bereich: bereichRoh === 'kennel' ? 'kennel' : null };
}
