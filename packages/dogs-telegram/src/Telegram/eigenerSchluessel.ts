/**
 * Der eigene Schluessel `telegram-bot` eines Laufs — nur intern (TelegramNachricht, TelegramDatei), nicht ueber den
 * Paket-Einstieg (index.ts) exportiert: wer das Paket einbindet, holt sich darueber keinen Schluessel-Zugriff.
 */

import type { TelegramEigenerLauf } from './eigenerLauf';
import { TELEGRAM_ALIAS } from './routen';
import type { TelegramSchluessel } from './typen';

/** Nur der eigene Schluessel des Ausfuehrenden; ein freigegebener des Kennel-Besitzers zaehlt nicht. */
export async function eigenerTelegramSchluessel(lauf: TelegramEigenerLauf): Promise<TelegramSchluessel | null> {
    if (typeof lauf.kontext.schluessel !== 'function') return null;
    try {
        const s = await lauf.kontext.schluessel(TELEGRAM_ALIAS);
        return s && s.herkunft === 'eigener' ? s : null;
    } catch {
        return null;
    }
}
