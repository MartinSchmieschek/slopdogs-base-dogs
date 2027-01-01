/**
 * =========================================================================
 *  PLUGIN `hue` — Lampenstand, Licht-Ebenen und die Seite dazu
 * =========================================================================
 *
 * Haengt als `static plugin` an `HuePlaygroundRetriever`. Ohne `HUE_BRIDGE_HOST` und `HUE_BRIDGE_USER` oder ohne Plugin-Speicher gibt es
 * nichts davon: keine Routen, keinen Takt. Gedacht fuer einen Server im Heimnetz: jeder angemeldete Nutzer dort darf das Licht steuern.
 *
 *   GET  /api/hue            die Seite (dazu /skript und /stil)
 *   GET  /api/hue/stand      Lampen, wie der Takt sie kennt, und die Zeit des Takts
 *   GET  /api/hue/wohnung    Raeume, Lampenplaetze, Moebel, Ebenen und die Nummer des Stands
 *   PUT  /api/hue/wohnung    speichern; mit einer alten Nummer 409
 *   POST /api/hue/lauf       { an }      Ebenen starten oder anhalten
 *   POST /api/hue/aus                    alle Lampen aus, Ebenen halten an
 *   POST /api/hue/schalten   { id, on }  nur Steckdosen
 *   POST /api/hue/bewegung   { ebene }   wie Bewegung am Melder dieser Ebene, zum Ausprobieren
 *
 * Alle Routen brauchen die Browser-Sitzung (oder den lokalen Modus); fremde Seiten weist der Server ab.
 */

import { NodeHueBridge, type IHueBridge } from './bridge';
import { seitenRouten } from './seite';
import { HueTakt, type SpeicherErgebnis, type TaktOptionen } from './takt';
import {
    HUE_PLUGIN_VERSION,
    type HueDogPlugin,
    type HuePluginAnfrage,
    type HuePluginAntwort,
    type HuePluginHost,
    type HuePluginInstanz,
    type HuePluginRoute,
} from './typen';

export const HUE_PLUGIN_NAME = 'hue';

const fehler = (status: number, error: string): HuePluginAntwort => ({ status, json: { error } });
const feld = (anfrage: HuePluginAnfrage, name: string): unknown => (anfrage.body as Record<string, unknown> | null)?.[name];

function gespeichert(e: SpeicherErgebnis): HuePluginAntwort {
    if (e.ok) return { status: 200, json: { nr: e.nr } };
    if (e.grund === 'veraltet') return fehler(409, e.grund);
    return fehler(e.grund === 'zu_gross' ? 413 : 400, e.grund);
}

export function hueRouten(takt: HueTakt): HuePluginRoute[] {
    const route = (
        methode: HuePluginRoute['methode'],
        pfad: string,
        behandle: (anfrage: HuePluginAnfrage) => Promise<HuePluginAntwort>,
    ): HuePluginRoute => ({ methode, pfad, anmeldung: 'pflicht', nurSitzung: true, behandle });
    return [
        ...seitenRouten(),
        route('GET', '/stand', async () => ({ status: 200, json: await takt.stand() })),
        route('GET', '/wohnung', async () => ({ status: 200, json: await takt.lies() })),
        route('PUT', '/wohnung', async (a) => gespeichert(await takt.speichere(a.body))),
        route('POST', '/lauf', async (a) => {
            const an = feld(a, 'an');
            return typeof an === 'boolean' ? gespeichert(await takt.laufen(an)) : fehler(400, 'form');
        }),
        route('POST', '/aus', async () => gespeichert(await takt.allesAus())),
        route('POST', '/bewegung', async (a) => {
            const id = feld(a, 'ebene');
            if (typeof id !== 'string') return fehler(400, 'form');
            return (await takt.probiere(id)) ? { status: 200, json: { ok: true } } : fehler(409, 'laeuft_nicht');
        }),
        route('POST', '/schalten', async (a) => {
            const id = feld(a, 'id');
            const on = feld(a, 'on');
            if (typeof id !== 'string' || typeof on !== 'boolean') return fehler(400, 'form');
            const e = await takt.schalte(id, on);
            return e === 'ok' ? { status: 200, json: { ok: true } } : fehler(e === 'unbekannt' ? 404 : 409, e);
        }),
    ];
}

export interface HuePluginInstanzMitTakt extends HuePluginInstanz {
    readonly takt: HueTakt;
}

/** Baut die Instanz ueber einer Bridge (Tests: ein Nachbau). */
export function erzeugeHuePlugin(host: HuePluginHost, bridge: IHueBridge, optionen: TaktOptionen = {}): HuePluginInstanzMitTakt | null {
    const speicher = host.speicherGlobal?.();
    if (!speicher) return null;
    const takt = new HueTakt(bridge, speicher, { jetzt: () => host.now(), log: (stufe, text) => host.log(stufe, text), ...optionen });
    return {
        takt,
        routen: hueRouten(takt),
        start: async () => takt.start(),
        schliesse: () => takt.schliesse(),
    };
}

function ausUmgebung(host: HuePluginHost): HuePluginInstanz {
    const adresse = process.env.HUE_BRIDGE_HOST?.trim();
    const user = process.env.HUE_BRIDGE_USER?.trim();
    if (!adresse || !user) return {};
    const pause = Number.parseInt(process.env.HUE_INTER_COMMAND_DELAY_MS ?? '', 10);
    const instanz = erzeugeHuePlugin(host, new NodeHueBridge(adresse, user), pause >= 50 ? { pause } : {});
    if (!instanz) host.log('warn', '[hue] Licht-Seite aus: der Server gibt dem Plugin keinen Speicher');
    return instanz ?? {};
}

/** `static plugin` an `HuePlaygroundRetriever`. */
export const HUE_PLUGIN: HueDogPlugin = Object.freeze({
    version: HUE_PLUGIN_VERSION as 1,
    name: HUE_PLUGIN_NAME,
    erzeuge: ausUmgebung,
});
