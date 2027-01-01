// Feste Werte des Projektkerns: Wege eines Laufs, Operationen, Ereignis-Arten, Standard-Einstellung.
import type { ProjektEinstellung } from '../typen';

/** Auf welchem Weg ein Lauf angestossen wurde (vom Server je Eingang gesetzt, nie aus dem Body). */
export type ProjektWeg = 'mcp' | 'bearer' | 'sitzung' | 'anonym' | 'shell' | 'lauscher';

/** Alle `op`-Namen im Body eines Projekt-Laufs (ohne `op` = Ansicht). */
export const PROJEKT_OPS: readonly string[] = Object.freeze([
    'anlegen',
    'aendern',
    'vorlegen',
    'antworten',
    'verwerfen',
    'erledigen',
    'einwerfen',
    'eingang_uebernehmen',
    'freigeben',
    'pruefen',
    'uebernehmen',
    'fertig',
    'abnehmen',
    'zurueckweisen',
    'zuruecksetzen',
]);

/** Die festen Ereignis-Arten (auch fuer den Lauscher-Filter). */
export const PROJEKT_EREIGNIS_ARTEN: readonly string[] = Object.freeze([
    'angelegt',
    'geaendert',
    'beantwortet',
    'vorgelegt',
    'geprueft_bereit',
    'geprueft_fragen',
    'freigegeben',
    'uebernommen',
    'gebaut',
    'gescheitert',
    'rueckfall',
    'verworfen',
    'eingang',
    'erledigt',
    'abgenommen',
    'zurueckgewiesen',
    'einstellung',
    'bindung',
]);

/** Filterwerte des Lauschers: die Ereignis-Arten und zusaetzlich `wartet_mensch` (abgeleitet: Ereignis mit `wartetAuf = mensch`). */
export const PROJEKT_LAUSCHER_FILTER: readonly string[] = Object.freeze([...PROJEKT_EREIGNIS_ARTEN, 'wartet_mensch']);

/** Die Standard-Einstellung eines neuen Projekts. */
export const PROJEKT_EINSTELLUNG_STANDARD: ProjektEinstellung = Object.freeze({
    einwerfen: 'leser',
    schreiben: 'editor',
    freigeben: 'besitzer',
    worker: 'besitzer',
    abnahme: 'besitzer',
    binden: 'editor',
    besucher: false,
    lauscherSchreiben: false,
});
