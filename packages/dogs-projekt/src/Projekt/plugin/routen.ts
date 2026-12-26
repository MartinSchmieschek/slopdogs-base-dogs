/**
 * =========================================================================
 *  ROUTEN `/api/projekt` — Verwaltung eines Projekts (nur Browser-Sitzung)
 * =========================================================================
 *
 * Die Routen pruefen nur Form und Laengen und rufen `host.projekte`; jede Rolle, jedes Recht am Kennel und jede Grenze
 * rechnet der Server dahinter. Die `pid` im Pfad identifiziert nur. Fehler als `{ fehler, text }`:
 * nicht_gefunden 404, keine_rechte 403, konflikt/zu_viele 409, sonst 400. Ohne `host.projekte` (aelterer Server) 404
 * `{ fehler: 'nicht_verfuegbar' }`. Dieselbe Verwaltung fuer KIs, ohne Einstellungen und Loeschen: `werkzeuge.ts`.
 */

import type {
    IPluginProjekte,
    ProjektPluginAnfrage,
    ProjektPluginAntwort,
    ProjektPluginHost,
    ProjektPluginRoute,
    ProjektVerwaltungsErgebnis,
} from '../typen';
import { aenderungAus, bindungAus, kennelAus, titelAus } from './eingabe';

const STATUS_JE_FEHLER: Readonly<Record<string, number>> = {
    nicht_gefunden: 404,
    keine_rechte: 403,
    konflikt: 409,
    zu_viele: 409,
};

export class ProjektRouten {
    constructor(private readonly host: ProjektPluginHost) {}

    liste(): ProjektPluginRoute[] {
        const route = (
            methode: ProjektPluginRoute['methode'],
            pfad: string,
            behandle: (projekte: IPluginProjekte, nutzerId: string, anfrage: ProjektPluginAnfrage) => Promise<ProjektPluginAntwort>,
        ): ProjektPluginRoute => ({
            methode,
            pfad,
            anmeldung: 'pflicht',
            nurSitzung: true,
            behandle: async (anfrage) => {
                const projekte = this.host.projekte;
                if (!projekte) return antwort(404, { fehler: 'nicht_verfuegbar', text: 'Projects are not available on this server.' });
                if (!anfrage.nutzerId) return antwort(401, { fehler: 'anmeldung_noetig', text: 'Sign in first.' });
                return behandle(projekte, anfrage.nutzerId, anfrage);
            },
        });
        return [
            route('GET', '', async (p, nutzer) => ergebnis(await p.liste(nutzer))),
            route('POST', '', async (p, nutzer, a) => {
                const titel = titelAus(a.body);
                return titel.ok ? ergebnis(await p.anlegen(nutzer, { titel: titel.wert })) : titel.antwort;
            }),
            route('GET', '/:pid', async (p, nutzer, a) => ergebnis(await p.sicht(nutzer, pid(a)))),
            route('PUT', '/:pid', async (p, nutzer, a) => {
                const e = aenderungAus(a.body);
                return e.ok ? ergebnis(await p.aendern(nutzer, pid(a), e.wert)) : e.antwort;
            }),
            route('POST', '/:pid/bindungen', async (p, nutzer, a) => {
                const e = bindungAus(a.body);
                return e.ok ? ergebnis(await p.binden(nutzer, pid(a), e.wert)) : e.antwort;
            }),
            route('POST', '/:pid/bindungen/:kennel/neu', async (p, nutzer, a) => {
                const kennel = kennelAus(a.params.kennel);
                return kennel.ok ? ergebnis(await p.neuBinden(nutzer, pid(a), kennel.wert)) : kennel.antwort;
            }),
            route('DELETE', '/:pid/bindungen/:kennel', async (p, nutzer, a) => {
                const kennel = kennelAus(a.params.kennel);
                return kennel.ok ? ergebnis(await p.loesen(nutzer, pid(a), kennel.wert)) : kennel.antwort;
            }),
            route('DELETE', '/:pid', async (p, nutzer, a) => {
                const titel = titelAus(a.body);
                return titel.ok ? ergebnis(await p.loeschen(nutzer, pid(a), titel.wert)) : titel.antwort;
            }),
        ];
    }
}

function antwort(status: number, json: unknown): ProjektPluginAntwort {
    return { status, json };
}

/** Die Antwort des Servers: Daten mit 200 oder `{ fehler, text }` mit dem Status des Fehlers. */
function ergebnis<T>(e: ProjektVerwaltungsErgebnis<T>): ProjektPluginAntwort {
    return e.ok ? antwort(200, e.daten) : antwort(STATUS_JE_FEHLER[e.fehler] ?? 400, { fehler: e.fehler, text: e.text });
}

function pid(a: ProjektPluginAnfrage): string {
    return String(a.params.pid ?? '');
}
