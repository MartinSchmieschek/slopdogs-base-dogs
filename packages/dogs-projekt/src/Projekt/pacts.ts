/**
 * =========================================================================
 *  PROJEKT PACTS
 * =========================================================================
 */

import { createPact } from '@martinschmieschek/slopdogs-core';

/**
 * Die Anfrage an den Projekt-Dog, wenn sie nicht ueber den Body des Laufs kommt: ein Dog, der den Pact erfuellt, liefert
 * `{ op, ... }` (Schreiben) oder `{ ansicht, ... }` (Lesen). Der Normalfall ist der Body des Laufs (`BodyRetriever`).
 */
export interface ProjektAnfrageEingabe {
    /** Die Operation (siehe Beschreibung des Dogs); ohne `op` ist es eine Ansicht. */
    op?: string;
    ansicht?: string;
    [feld: string]: unknown;
}

export const ProjektAnfragePact = createPact<ProjektAnfrageEingabe>('ProjektAnfrageProvider', { fromSourceType: 'ProjektAnfrageEingabe' });
