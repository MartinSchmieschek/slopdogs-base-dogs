/**
 * =========================================================================
 *  PLUGIN `shell` — die Shell-Seite des Kennel-Prototyps (Routen unter /api/shell)
 * =========================================================================
 *
 * Haengt als `static plugin` an `KennelShell`: der Server registriert es nur, wenn dieser Dog in den Base-Dogs der
 * geladenen Config steht. Kein Speicher, keine Werkzeuge, kein Schluessel. Die Anmeldung der Faehigkeiten je Kennel
 * (`shellFaehigkeiten`) liest der Server und reicht sie ueber `host.shellKennel` herein.
 */

import { ShellRouten } from './routen';
import { SHELL_PLUGIN_VERSION, type ShellDogPlugin, type ShellPluginHost, type ShellPluginInstanz } from './typen';

export const SHELL_PLUGIN_NAME = 'shell';

export const SHELL_PLUGIN: ShellDogPlugin = Object.freeze({
    version: SHELL_PLUGIN_VERSION as 1,
    name: SHELL_PLUGIN_NAME,
    erzeuge: (host: ShellPluginHost): ShellPluginInstanz => ({ routen: new ShellRouten(host).liste() }),
});
