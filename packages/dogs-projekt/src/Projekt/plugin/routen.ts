/**
 * =========================================================================
 *  ROUTEN `/api/projekt` — Verwaltung eines Projekts (nur Browser-Sitzung)
 * =========================================================================
 *
 * Die Routen pruefen nur Form und Laengen und rufen `host.projekte`; jede Rolle, jedes Recht am Kennel und jede Grenze
 * rechnet der Server dahinter. Die `pid` im Pfad identifiziert nur. Fehler als `{ fehler, text }`:
 * nicht_gefunden 404, keine_rechte 403, konflikt/zu_viele 409, sonst 400. Ohne `host.projekte` (aelterer Server) 404
 * `{ fehler: 'nicht_verfuegbar' }`. Kein Speicher, keine Werkzeuge, kein System-Kennel, keine Ablage.
 */

import type {
    IPluginProjekte,
    ProjektBindungsArt,
    ProjektPluginAnfrage,
    ProjektPluginAntwort,
    ProjektPluginHost,
    ProjektPluginRoute,
    ProjektVerwaltungsErgebnis,
} from '../typen';

const GRENZE_TITEL = 120;
const GRENZE_KENNEL = 200;
const GRENZE_ARTEN = 30;
const GRENZE_ART_NAME = 40;
const BINDUNGSARTEN: readonly string[] = ['voll', 'lesen', 'eingang', 'gemini', 'lauscher'];

const STATUS_JE_FEHLER: Readonly<Record<string, number>> = {
    nicht_gefunden: 404,
    keine_rechte: 403,
    konflikt: 409,
    zu_viele: 409,
};

type Eingabe<T> = { readonly ok: true; readonly wert: T } | { readonly ok: false; readonly antwort: ProjektPluginAntwort };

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

function ungueltig(text: string): { ok: false; antwort: ProjektPluginAntwort } {
    return { ok: false, antwort: antwort(400, { fehler: 'ungueltig', text }) };
}

/** Die Antwort des Servers: Daten mit 200 oder `{ fehler, text }` mit dem Status des Fehlers. */
function ergebnis<T>(e: ProjektVerwaltungsErgebnis<T>): ProjektPluginAntwort {
    return e.ok ? antwort(200, e.daten) : antwort(STATUS_JE_FEHLER[e.fehler] ?? 400, { fehler: e.fehler, text: e.text });
}

function pid(a: ProjektPluginAnfrage): string {
    return String(a.params.pid ?? '');
}

function objekt(body: unknown): Record<string, unknown> {
    return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

/** Ein nicht leerer Titel bis 120 Zeichen (getrimmt). */
function titelAus(body: unknown): Eingabe<string> {
    const titel = objekt(body).titel;
    if (typeof titel !== 'string' || !titel.trim()) return ungueltig('A title is required.');
    if (titel.trim().length > GRENZE_TITEL) return ungueltig(`The title may have at most ${GRENZE_TITEL} characters.`);
    return { ok: true, wert: titel.trim() };
}

function kennelAus(wert: unknown): Eingabe<string> {
    if (typeof wert !== 'string' || !wert.trim() || wert.length > GRENZE_KENNEL) return ungueltig('A kennel is required.');
    return { ok: true, wert: wert.trim() };
}

/** `{ titel?, einstellung? }`: mindestens eins; die Werte der Einstellung prueft der Server. */
function aenderungAus(body: unknown): Eingabe<{ titel?: string; einstellung?: Readonly<Record<string, unknown>> }> {
    const b = objekt(body);
    const aus: { titel?: string; einstellung?: Readonly<Record<string, unknown>> } = {};
    if (b.titel !== undefined) {
        const titel = titelAus(b);
        if (!titel.ok) return titel;
        aus.titel = titel.wert;
    }
    if (b.einstellung !== undefined) {
        if (typeof b.einstellung !== 'object' || b.einstellung === null || Array.isArray(b.einstellung))
            return ungueltig('The settings must be an object.');
        aus.einstellung = b.einstellung as Record<string, unknown>;
    }
    return aus.titel === undefined && aus.einstellung === undefined ? ungueltig('Nothing to change.') : { ok: true, wert: aus };
}

/** `{ kennel, art, arten? }`: `arten` nur eine kurze Liste von Namen (die Namen prueft der Server) oder null. */
function bindungAus(body: unknown): Eingabe<{ kennel: string; art: ProjektBindungsArt; arten?: readonly string[] | null }> {
    const b = objekt(body);
    const kennel = kennelAus(b.kennel);
    if (!kennel.ok) return kennel;
    if (typeof b.art !== 'string' || !BINDUNGSARTEN.includes(b.art))
        return ungueltig(`The kind must be one of ${BINDUNGSARTEN.join(', ')}.`);
    const art = b.art as ProjektBindungsArt;
    if (b.arten === undefined || b.arten === null)
        return { ok: true, wert: { kennel: kennel.wert, art, ...(b.arten === null ? { arten: null } : {}) } };
    if (
        !Array.isArray(b.arten) ||
        b.arten.length > GRENZE_ARTEN ||
        b.arten.some((x) => typeof x !== 'string' || !x || x.length > GRENZE_ART_NAME)
    ) {
        return ungueltig('The event kinds must be a short list of names.');
    }
    return { ok: true, wert: { kennel: kennel.wert, art, arten: b.arten as string[] } };
}
