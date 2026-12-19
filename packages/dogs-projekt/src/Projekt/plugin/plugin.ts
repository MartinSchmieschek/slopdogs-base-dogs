/**
 * =========================================================================
 *  PLUGIN `projekt` — was dogs-projekt dem Server mitbringt
 * =========================================================================
 *
 * Haengt als `static plugin` an `ProjektDog`: der Server registriert es nur, wenn dieser Dog in den Base-Dogs der
 * geladenen Config steht.
 *
 *   - routen: unter /api/projekt (Liste, Anlegen, Sicht, Einstellen, Binden, Neu binden, Loesen, Loeschen) — alle
 *     `anmeldung: 'pflicht'` und nur Browser-Sitzung; sie rufen nur `host.projekte`, den Rest rechnet der Server
 * Keine Werkzeuge, kein System-Kennel, kein Speicher, keine Ablage.
 */

import { PROJEKT_PLUGIN_VERSION, type ProjektDogPlugin, type ProjektPluginHost, type ProjektPluginInstanz } from '../typen';
import { ProjektRouten } from './routen';

/** Name des Plugins: `/api/projekt`, `funktionen.projekt` in `/api/health`. */
export const PROJEKT_PLUGIN_NAME = 'projekt';

/** Baut die Instanz. */
export function erzeugeProjektPlugin(host: ProjektPluginHost): ProjektPluginInstanz {
    return { routen: new ProjektRouten(host).liste() };
}

/** `static plugin` an `ProjektDog`. */
export const PROJEKT_PLUGIN: ProjektDogPlugin = Object.freeze({
    version: PROJEKT_PLUGIN_VERSION as 1,
    name: PROJEKT_PLUGIN_NAME,
    erzeuge: (host: ProjektPluginHost): ProjektPluginInstanz => erzeugeProjektPlugin(host),
});
