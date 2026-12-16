/**
 * =========================================================================
 *  PLUGIN `telegram` — was dogs-telegram dem Server mitbringt (core 0.3.9)
 * =========================================================================
 *
 * Haengt als `static plugin` an `TelegramNachricht`: der Server registriert es nur, wenn dieser Dog in den Base-Dogs
 * der geladenen Config steht.
 *
 *   - routen:  unter /api/telegram (Einrichtungsseite, Status, Webhook setzen, Bindungscode, Chats, Trennen, Webhook-Eingang)
 *   - Zugang:  beim Erzeugen merkt sich das Paket Speicher, Basis und Uhr des Hosts fuer die Dogs (TelegramPluginZugang)
 *   - start():        die eingetragenen hookIds als bekannt merken (Drossel des Webhooks)
 *   - vergissNutzer(): Konto geloescht — Zuordnung und Speicher des Nutzers weg
 * Keine Werkzeuge, kein System-Kennel, keine Mini-App.
 */

import { TelegramRouten } from './routen';
import { TELEGRAM_PLUGIN_VERSION, type TelegramDogPlugin, type TelegramPluginHost, type TelegramPluginInstanz } from './typen';
import { TelegramPluginZugang } from './zugang';

/** Name des Plugins: `/api/telegram`, `funktionen.telegram` in `/api/health`. */
export const TELEGRAM_PLUGIN_NAME = 'telegram';

/** Die Instanz samt Zugang und Routen-Objekt (fuer Tests); der Server sieht nur die Felder aus `TelegramPluginInstanz`. */
export interface TelegramPluginInstanzMitTeilen extends TelegramPluginInstanz {
    readonly zugang: TelegramPluginZugang;
    readonly routenObjekt: TelegramRouten;
}

/** Baut die Instanz und setzt den Zugang der Dogs auf diesen Host. */
export function erzeugeTelegramPlugin(host: TelegramPluginHost): TelegramPluginInstanzMitTeilen {
    const zugang = new TelegramPluginZugang(host);
    TelegramPluginZugang.setze(zugang);
    const routenObjekt = new TelegramRouten(zugang);
    return {
        zugang,
        routenObjekt,
        routen: routenObjekt.liste(),
        async start() {
            await routenObjekt.start();
        },
        async vergissNutzer(nutzerId: string) {
            await routenObjekt.vergiss(nutzerId);
        },
    };
}

/** `static plugin` an `TelegramNachricht`. */
export const TELEGRAM_PLUGIN: TelegramDogPlugin = Object.freeze({
    version: TELEGRAM_PLUGIN_VERSION as 1,
    name: TELEGRAM_PLUGIN_NAME,
    erzeuge: (host: TelegramPluginHost): TelegramPluginInstanz => erzeugeTelegramPlugin(host),
});
