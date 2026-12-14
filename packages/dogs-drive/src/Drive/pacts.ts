/**
 * =========================================================================
 *  DRIVE PACTS
 * =========================================================================
 */

import { createPact } from '@martinschmieschek/slopdogs-core';

/** Abfrage an den Drive-Dog. Ohne Feld: die Liste der Dateien im Ordner „SlopDogs“. */
export interface DriveDateienQuery {
    /** Drive-Datei-ID aus der Liste: Metadaten dieser Datei statt der Liste. */
    datei?: string;
    /** `text`: zusaetzlich den Inhalt lesen (nur Textdateien bis 1 MB). */
    inhalt?: string;
    /** Seiten-Token der Liste (`naechsteSeite` aus der vorigen Antwort). */
    seite?: string;
}

export const DriveDateienQueryPact = createPact<DriveDateienQuery>('DriveDateienQueryProvider', { fromSourceType: 'DriveDateienQuery' });
