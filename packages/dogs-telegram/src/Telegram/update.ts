/**
 * =========================================================================
 *  UPDATE — ein Update der Bot-API, gelesen und gekappt
 * =========================================================================
 *
 * Nur `message` und `callback_query` zaehlen (alles andere, auch `edited_message`, faellt weg). Alles darin ist fremde
 * Eingabe: Texte werden gekappt, Dateien, Fotos und Sprachnachrichten nur als Meta-Daten mit `file_id` uebernommen —
 * ihr Inhalt wird hier nie geladen (das tut erst TelegramDatei, auf Anfrage im eigenen Lauf).
 */

import { kappe, TELEGRAM_NAME_MAX, TelegramChatId, TelegramUpdateId, type TelegramEingangEintrag } from './ablage';

/** Text und Bildunterschrift werden auf so viele Zeichen gekappt (wie die Bot-API). */
export const TELEGRAM_TEXT_MAX = 4096;
/** callback_query.data hat bei Telegram hoechstens 64 Bytes. */
const DATEN_MAX = 64;
const FILE_ID_MAX = 200;
const MIME_MAX = 100;
const DATEINAME_MAX = 128;

/** `/start <code>` oder `/start@botname <code>`. */
const START_RX = /^\/start(?:@[A-Za-z0-9_]{1,64})?(?:\s+(\S{1,128}))?\s*$/;

type Objekt = Record<string, unknown>;

function objekt(wert: unknown): Objekt | null {
    return wert && typeof wert === 'object' && !Array.isArray(wert) ? (wert as Objekt) : null;
}

function text(wert: unknown, max: number): string | undefined {
    return typeof wert === 'string' && wert ? kappe(wert, max) : undefined;
}

/** Ein Chat aus einem Update, mit Titel nur zur Anzeige. */
export interface TelegramUpdateChat {
    readonly id: TelegramChatId;
    readonly titel: string;
    readonly art: string;
}

export class TelegramUpdate {
    private constructor(
        readonly updateId: TelegramUpdateId,
        readonly chat: TelegramUpdateChat,
        private readonly nachricht: Objekt,
        private readonly rueckfrage: Objekt | null,
    ) {}

    /** Liest ein Update; null fuer alles, was nicht `message` oder `callback_query` mit gueltigem Chat ist. */
    static lies(roh: unknown): TelegramUpdate | null {
        const u = objekt(roh);
        const updateId = TelegramUpdateId.aus(u?.update_id);
        if (!u || !updateId) return null;
        const rueckfrage = objekt(u.callback_query);
        const nachricht = rueckfrage ? objekt(rueckfrage.message) : objekt(u.message);
        if (!nachricht) return null;
        if (rueckfrage && typeof rueckfrage.id !== 'string') return null;
        const chat = TelegramUpdate.chatAus(objekt(nachricht.chat));
        return chat ? new TelegramUpdate(updateId, chat, nachricht, rueckfrage) : null;
    }

    private static chatAus(chat: Objekt | null): TelegramUpdateChat | null {
        const id = TelegramChatId.aus(chat?.id);
        if (!chat || !id) return null;
        const person = [chat.first_name, chat.last_name].filter((t) => typeof t === 'string' && t).join(' ');
        const titel =
            text(chat.title, TELEGRAM_NAME_MAX) ?? text(person, TELEGRAM_NAME_MAX) ?? text(chat.username, TELEGRAM_NAME_MAX) ?? '';
        return { id, titel, art: typeof chat.type === 'string' ? kappe(chat.type, 16) : 'unbekannt' };
    }

    /** Die ID der Rueckfrage (Knopf); null bei einer Nachricht. */
    get rueckfrageId(): string | null {
        return this.rueckfrage ? (this.rueckfrage.id as string) : null;
    }

    /**
     * Kommt das Update aus einem privaten Chat, und hat es dessen Gegenueber selbst geschickt (`from.id` = Chat)? Nur dann
     * bindet `/start` und nur dann wird es angenommen: in Gruppen, Supergruppen und Kanaelen schriebe jedes Mitglied mit.
     */
    get ausPrivatchat(): boolean {
        const von = objekt(this.rueckfrage ? this.rueckfrage.from : this.nachricht.from);
        return this.chat.art === 'private' && von?.id === this.chat.id.wert;
    }

    /** Ist das ein `/start`-Befehl? Dann der Code dahinter (oder '' ohne Code); sonst null. */
    get startCode(): string | null {
        if (this.rueckfrage || typeof this.nachricht.text !== 'string') return null;
        const m = START_RX.exec(this.nachricht.text.trim());
        return m ? (m[1] ?? '') : null;
    }

    /** Der Eingang, wie er im Speicher liegt. */
    eintrag(ts: number): TelegramEingangEintrag {
        const von = objekt(this.rueckfrage ? this.rueckfrage.from : this.nachricht.from);
        const vonName = [von?.first_name, von?.last_name].filter((t) => typeof t === 'string' && t).join(' ');
        const basis = {
            updateId: this.updateId.wert,
            chatId: this.chat.id.wert,
            von: {
                id: typeof von?.id === 'number' && Number.isSafeInteger(von.id) ? von.id : null,
                name: text(vonName, TELEGRAM_NAME_MAX) ?? text(von?.username, TELEGRAM_NAME_MAX) ?? '',
            },
            ts,
        };
        if (this.rueckfrage) return { ...basis, art: 'knopf', ...TelegramUpdate.optional('daten', text(this.rueckfrage.data, DATEN_MAX)) };
        const inhalt = text(this.nachricht.text, TELEGRAM_TEXT_MAX) ?? text(this.nachricht.caption, TELEGRAM_TEXT_MAX);
        const datei = this.datei();
        return {
            ...basis,
            art: datei ? datei.art : inhalt !== undefined ? 'text' : 'sonstiges',
            ...TelegramUpdate.optional('text', inhalt),
            ...(datei ? { datei: datei.meta } : {}),
        };
    }

    /** Datei, Foto oder Sprachnachricht als Meta-Daten; der Inhalt bleibt bei Telegram. */
    private datei(): { art: 'datei' | 'sprache' | 'foto'; meta: NonNullable<TelegramEingangEintrag['datei']> } | null {
        const n = this.nachricht;
        const fotos = Array.isArray(n.photo) ? n.photo.map(objekt).filter((f): f is Objekt => f !== null) : [];
        const kandidaten: Array<[string, 'datei' | 'sprache' | 'foto', Objekt | null]> = [
            ['voice', 'sprache', objekt(n.voice)],
            ['video_note', 'sprache', objekt(n.video_note)],
            ['audio', 'datei', objekt(n.audio)],
            ['document', 'datei', objekt(n.document)],
            ['video', 'datei', objekt(n.video)],
            ['photo', 'foto', fotos.length ? fotos[fotos.length - 1] : null],
        ];
        for (const [typ, art, d] of kandidaten) {
            const fileId = text(d?.file_id, FILE_ID_MAX);
            if (!d || !fileId) continue;
            const groesse = typeof d.file_size === 'number' && Number.isSafeInteger(d.file_size) ? d.file_size : undefined;
            const mime = text(d.mime_type, MIME_MAX);
            const name = text(d.file_name, DATEINAME_MAX);
            return {
                art,
                meta: {
                    typ,
                    fileId,
                    ...(groesse !== undefined ? { groesse } : {}),
                    ...(mime !== undefined ? { mime } : {}),
                    ...(name !== undefined ? { name } : {}),
                },
            };
        }
        return null;
    }

    private static optional<K extends string>(name: K, wert: string | undefined): Partial<Record<K, string>> {
        return wert === undefined ? {} : ({ [name]: wert } as Record<K, string>);
    }
}
