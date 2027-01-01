/**
 * =========================================================================
 *  PLUGIN `projekt` — was dogs-projekt dem Server mitbringt
 * =========================================================================
 *
 * Haengt als `static plugin` an `ProjektDog`: der Server registriert es nur, wenn dieser Dog in den Base-Dogs der
 * geladenen Config steht.
 *
 *   - routen: unter /api/projekt (Liste, Anlegen, Sicht, Einstellen, Binden, Neu binden, Loesen, Loeschen) — alle
 *     `anmeldung: 'pflicht'` und nur Browser-Sitzung; gerechnet wird im Kern (`../kern/ProjektDienst`). Dazu die
 *     Die Seite dazu: `/api/projekt/verwaltung` (`verwaltungSeite.ts`).
 *     Worker: der Besitzer traegt sie ein, sie holen und liefern ueber ihren eigenen MCP-Zugang `/api/projekt/worker`
 *     (`workerMcp.ts`, Schluessel des Workers statt Anmeldung)
 *   - systemKennel: `projekt-beispiel` (Lead `ProjektBeispiel`), eine feste Beispielseite; fehlt der Dog in der Config, legt
 *     der Server ihn nicht an
 *   - werkzeuge (MCP, Actions): projekt_liste, projekt_anlegen, projekt_umbenennen, projekt_binden, projekt_loesen
 *   - projektLauf: das Projekt eines Kennel-Laufs (`kontext.projekt()` im ProjektDog)
 * Alle Daten liegen im eigenen Speicher des Plugins (`../ablage`). Vom Server kommen nur Speicher, Kennel-Rechte und Laeufe
 * (`../host`).
 */

import { ProjektKern } from '../kern/ProjektKern';
import {
    PROJEKT_PLUGIN_VERSION,
    type IPluginProjekte,
    type ProjektDogPlugin,
    type ProjektPluginHost,
    type ProjektPluginInstanz,
    type ProjektPluginSystemKennel,
} from '../typen';
import { ProjektRouten } from './routen';
import { projektWerkzeuge } from './werkzeuge';
import { verwaltungSeiten } from './verwaltungSeite';
import { ProjektWorkerMcp } from './workerMcp';

/** Name des Plugins: `/api/projekt`, `funktionen.projekt` in `/api/health`. */
export const PROJEKT_PLUGIN_NAME = 'projekt';

/** Der Beispiel-Kennel: der Server legt ihn beim Start ohne Besitzer an, wenn er fehlt. */
export const PROJEKT_BEISPIEL_KENNEL: ProjektPluginSystemKennel = Object.freeze({
    id: 'projekt-beispiel',
    name: 'Example project',
    beschreibung:
        'What a project looks like: open questions, a dropped attempt, work waiting for acceptance, and how to start your own. Fixed sample data.',
    dogIds: Object.freeze(['base:ProjektBeispiel']),
});

/** Was Routen, Werkzeuge und Worker-Zugang brauchen: den Host und die Verwaltung; ohne sie antworten sie `nicht_verfuegbar`. */
export type ProjektPluginUmfeld = Pick<ProjektPluginHost, 'log' | 'basis' | 'now'> & { readonly projekte?: IPluginProjekte };

/** Baut die Instanz. */
export function erzeugeProjektPlugin(host: ProjektPluginHost): ProjektPluginInstanz {
    const kern = ProjektKern.ausHost(host);
    if (!kern) host.log('warn', '[projekte] Projekt-Dog aus: der Server gibt dem Plugin keinen Speicher oder keine Kennel-Auskunft');
    const teile = projektPluginTeile({
        log: (stufe, text) => host.log(stufe, text),
        basis: () => host.basis?.() ?? '',
        now: () => host.now?.() ?? Date.now(),
        ...(kern ? { projekte: kern.dienst } : {}),
    });
    if (!kern) return teile;
    return {
        ...teile,
        projektLauf: (umgebung) => kern.dienst.laufAnbieter(umgebung),
        start: () => kern.start(),
        schliesse: () => kern.schliesse(),
    };
}

/** Routen, Werkzeuge und System-Kennel ueber einer Verwaltung. */
export function projektPluginTeile(umfeld: ProjektPluginUmfeld): ProjektPluginInstanz {
    return {
        // Der Worker-Zugang zuerst: `/worker` darf nie als `/:pid` gelten.
        routen: [...new ProjektWorkerMcp(umfeld).routen(), ...verwaltungSeiten(), ...new ProjektRouten(umfeld).liste()],
        werkzeuge: projektWerkzeuge(umfeld),
        systemKennel: PROJEKT_BEISPIEL_KENNEL,
    };
}

/** `static plugin` an `ProjektDog`. */
export const PROJEKT_PLUGIN: ProjektDogPlugin = Object.freeze({
    version: PROJEKT_PLUGIN_VERSION as 1,
    name: PROJEKT_PLUGIN_NAME,
    erzeuge: (host: ProjektPluginHost): ProjektPluginInstanz => erzeugeProjektPlugin(host),
});
