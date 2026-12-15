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
    /**
     * `kennel` (0.4.0, Teil 5): nur der Ordner dieses Kennels im Drive des Kennel-Besitzers (`SlopDogs/<kennel>`), auch fuer
     * Editoren und gemischte Kennels. Ohne: das eigene Drive des Ausfuehrenden; fehlt es, ersatzweise der Kennel-Ordner.
     */
    bereich?: string;
}

export const DriveDateienQueryPact = createPact<DriveDateienQuery>('DriveDateienQueryProvider', { fromSourceType: 'DriveDateienQuery' });

/**
 * Was `DriveAblageRetriever` ablegt (Teil 7.9): Name, Typ und Inhalt — Text (utf8, Standard) oder Base64. Ein Dog, der
 * den Pact erfuellt, darf statt dessen auch eine Datei liefern (`{ art: 'datei', name, mimeType, inhalt | bytes }`).
 */
export interface DriveAblageEingabe {
    /** Dateiname im Kennel-Ordner; eine Ablage gleichen Namens dort wird ueberschrieben. */
    name: string;
    /** Typ, z. B. `text/csv`, `application/json`, `image/png`. */
    mimeType: string;
    /** Der Inhalt als Text (utf8) oder als Base64 (`kodierung: 'base64'`). */
    inhalt: string;
    kodierung?: 'utf8' | 'base64';
}

export const DriveAblagePact = createPact<DriveAblageEingabe>('DriveAblageInput', { fromSourceType: 'DriveAblageEingabe' });
