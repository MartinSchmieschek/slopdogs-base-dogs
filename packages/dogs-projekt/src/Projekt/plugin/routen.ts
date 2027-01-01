/**
 * =========================================================================
 *  ROUTEN `/api/projekt` — Verwaltung eines Projekts (nur Browser-Sitzung)
 * =========================================================================
 *
 * Die Routen pruefen nur Form und Laengen und rufen `host.projekte`; jede Rolle, jedes Recht am Kennel und jede Grenze
 * rechnet der Server dahinter. Die `pid` im Pfad identifiziert nur. Fehler als `{ fehler, text }`:
 * nicht_gefunden 404, keine_rechte 403, konflikt/zu_viele 409, sonst 400. Ohne `host.projekte` (aelterer Server) 404
 * `{ fehler: 'nicht_verfuegbar' }`. Worker gehoeren zum Konto (`/pool…`), ein Projekt waehlt daraus (`/:pid/worker…`); ihr Schluessel
 * steht nur in der Antwort, die ihn erzeugt, mit fertigen Zeilen zum Verbinden. Dieselbe Verwaltung fuer KIs, ohne Einstellungen und Loeschen: `werkzeuge.ts`.
 */

import type { ProjektPluginUmfeld } from './plugin';
import type {
    IPluginProjekte,
    IPluginProjektWorker,
    ProjektPluginAnfrage,
    ProjektPluginAntwort,
    ProjektPluginRoute,
    ProjektVerwaltungsErgebnis,
    ProjektWorkerErgebnis,
} from '../typen';
import { aenderungAus, bindungAus, kennelAus, titelAus } from './eingabe';
import { WORKER_MODELLE, workerEinrichtung } from './workerText';

const STATUS_JE_FEHLER: Readonly<Record<string, number>> = {
    nicht_gefunden: 404,
    keine_rechte: 403,
    konflikt: 409,
    zu_viele: 409,
};

export class ProjektRouten {
    constructor(private readonly host: ProjektPluginUmfeld) {}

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
        const workerRoute = (
            methode: ProjektPluginRoute['methode'],
            pfad: string,
            behandle: (
                worker: IPluginProjektWorker,
                nutzerId: string,
                anfrage: ProjektPluginAnfrage,
            ) => Promise<ProjektWorkerErgebnis<unknown>>,
        ): ProjektPluginRoute =>
            route(methode, pfad, async (p, nutzer, a) =>
                p.worker
                    ? ergebnis(await behandle(p.worker, nutzer, a))
                    : antwort(404, { fehler: 'nicht_verfuegbar', text: 'Workers are not available on this server.' }),
            );
        // Die Adresse, unter der die Seite gerade offen ist: im lokalen Modus (LAN) kennt der Server seine eigene nicht.
        const mitEinrichtung = (
            a: ProjektPluginAnfrage,
            e: ProjektWorkerErgebnis<{ schluessel: string }>,
        ): ProjektWorkerErgebnis<unknown> => {
            const basis = /^https?:\/\/[A-Za-z0-9.:[\]-]+$/.exec(a.kopf('origin') ?? '')?.[0] ?? this.host.basis?.() ?? '';
            return e.ok ? { ok: true, daten: { ...e.daten, einrichtung: workerEinrichtung(basis, e.daten.schluessel) } } : e;
        };
        return [
            // `/pool` vor `/:pid`.
            workerRoute('GET', '/pool', async (w, nutzer) => {
                const e = await w.pool(nutzer);
                return e.ok ? { ok: true, daten: { ...e.daten, modelle: WORKER_MODELLE } } : e;
            }),
            workerRoute('POST', '/pool', async (w, nutzer, a) => mitEinrichtung(a, await w.eintragen(nutzer, a.body))),
            workerRoute('PUT', '/pool/:wid', (w, nutzer, a) => w.aendern(nutzer, wid(a), a.body)),
            workerRoute('POST', '/pool/:wid/schluessel', async (w, nutzer, a) =>
                mitEinrichtung(a, await w.neuerSchluessel(nutzer, wid(a))),
            ),
            workerRoute('DELETE', '/pool/:wid', (w, nutzer, a) => w.entfernen(nutzer, wid(a))),
            workerRoute('GET', '/:pid/worker', (w, nutzer, a) => w.liste(nutzer, pid(a))),
            workerRoute('PUT', '/:pid/worker/:wid', (w, nutzer, a) => w.zuordnen(nutzer, pid(a), wid(a))),
            workerRoute('DELETE', '/:pid/worker/:wid', (w, nutzer, a) => w.herausnehmen(nutzer, pid(a), wid(a))),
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
function ergebnis<T>(e: ProjektVerwaltungsErgebnis<T> | ProjektWorkerErgebnis<T>): ProjektPluginAntwort {
    return e.ok ? antwort(200, e.daten) : antwort(STATUS_JE_FEHLER[e.fehler] ?? 400, { fehler: e.fehler, text: e.text });
}

function pid(a: ProjektPluginAnfrage): string {
    return String(a.params.pid ?? '');
}

function wid(a: ProjektPluginAnfrage): string {
    return String(a.params.wid ?? '');
}
