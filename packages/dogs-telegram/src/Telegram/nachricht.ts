/**
 * =========================================================================
 *  NACHRICHT — Text, Link und Knopf pruefen und den Rumpf fuer sendMessage bauen
 * =========================================================================
 *
 * Der Rumpf geht ueber `schluessel.fetch`, das `{{key:telegram-bot}}` serverseitig ersetzt. Ein Elterntext mit diesem
 * Platzhalter darf das Token nie in einen Chat schmuggeln: der Rumpf wird von Hand gebaut, und in jedem String-Wert
 * werden `{` und `}` als `{`/`}` geschrieben — Telegram bekommt denselben Text, der Server sieht nie `{{key:`.
 * Kein `parse_mode`: der Text geht unformatiert durch.
 */

import { kappe, type TelegramChatId } from './ablage';
import { TELEGRAM_TEXT_MAX } from './update';

export const TELEGRAM_KNOPF_MAX = 64;
export const TELEGRAM_KNOPF_STANDARD = 'Öffnen';

/** Ein JSON-String-Wert ohne geschweifte Klammern (als Unicode-Escape). */
function jsonString(wert: string): string {
    return JSON.stringify(wert).replace(/[{}]/g, (c) => (c === '{' ? '\\u007b' : '\\u007d'));
}

export type TelegramNachrichtFehler = 'text_fehlt' | 'link_fremd';

export class TelegramNachrichtInhalt {
    private constructor(
        readonly text: string,
        readonly knopf: { readonly text: string; readonly url: string } | null,
    ) {}

    /** Prueft die Eingabe eines Eltern-Dogs gegen die Basis des Servers. */
    static aus(eingabe: unknown, basis: string): TelegramNachrichtInhalt | TelegramNachrichtFehler {
        const e = (eingabe && typeof eingabe === 'object' ? eingabe : {}) as Record<string, unknown>;
        const text = typeof e.text === 'string' ? kappe(e.text.trim(), TELEGRAM_TEXT_MAX) : '';
        if (!text) return 'text_fehlt';
        if (e.link === undefined || e.link === null || e.link === '') return new TelegramNachrichtInhalt(text, null);
        const url = TelegramNachrichtInhalt.eigenerLink(e.link, basis);
        if (!url) return 'link_fremd';
        const knopfRoh = typeof e.knopf === 'string' ? kappe(e.knopf.trim(), TELEGRAM_KNOPF_MAX) : '';
        return new TelegramNachrichtInhalt(text, { text: knopfRoh || TELEGRAM_KNOPF_STANDARD, url });
    }

    /**
     * Ein Link nur auf diesen Server: gleicher Origin wie die Basis, ohne Zugangsdaten, https (http nur, wenn die Basis
     * selbst http ist). Liefert die normalisierte Adresse; null fuer alles andere (auch relative Pfade).
     */
    static eigenerLink(roh: unknown, basis: string): string | null {
        if (typeof roh !== 'string') return null;
        let url: URL;
        let heim: URL;
        try {
            url = new URL(roh);
            heim = new URL(basis);
        } catch {
            return null;
        }
        const protokollOk = url.protocol === 'https:' || (url.protocol === 'http:' && heim.protocol === 'http:');
        if (!protokollOk || url.username || url.password || url.origin !== heim.origin) return null;
        return url.href;
    }

    /** Der Rumpf fuer sendMessage an diesen Chat, ohne eine einzige geschweifte Klammer in einem Wert. */
    rumpf(chat: TelegramChatId): string {
        const teile = [`"chat_id":${chat.json}`, `"text":${jsonString(this.text)}`];
        if (this.knopf) {
            teile.push(
                `"reply_markup":{"inline_keyboard":[[{"text":${jsonString(this.knopf.text)},"url":${jsonString(this.knopf.url)}}]]}`,
            );
        }
        return `{${teile.join(',')}}`;
    }
}
