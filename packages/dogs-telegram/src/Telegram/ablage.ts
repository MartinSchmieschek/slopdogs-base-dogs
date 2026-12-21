/**
 * =========================================================================
 *  ABLAGE — was das Plugin `telegram` im Plugin-Speicher des Servers haelt
 * =========================================================================
 *
 * Je Nutzer (`user:<id>:plugin:telegram:`, Dog-Code kommt nicht dran):
 *   hook                 → { hookId, seit }
 *   bot                  → { name, benutzer }        (aus getMe, nur Anzeige und Link)
 *   chat:<chatId>        → { id, titel, art, seit }  (hoechstens 5; Titel ist fremder Text, nur Anzeige)
 *   bindung              → { codeHash, ablauf }      (nur der Hash des Codes)
 *   eingang:<updateId>   → ein Eingang               (15 Stellen mit Nullen, damit die Liste numerisch sortiert;
 *                                                     nach 7 Tagen abgelaufen: unsichtbar, beim naechsten Einlegen geloescht)
 * Global (`plugin:telegram:`):
 *   hook:<hookId>        → { nutzerId, secretHash }  (nur der Hash des Secrets)
 *
 * Keine Lesen-Aendern-Schreiben-Listen: jeder Chat und jeder Eingang hat seinen eigenen Schluessel.
 */

import type { TelegramPluginSpeicher } from './typen';

/** Hoechstens so viele gebundene Chats je Nutzer. */
export const TELEGRAM_MAX_CHATS = 5;
/** Hoechstens so viele offene Eingaenge je Nutzer; darueber wird verworfen. */
export const TELEGRAM_MAX_EINGAENGE = 200;
/** So lange bleibt ein Eingang; danach ist er unsichtbar und wird beim naechsten Einlegen geloescht. */
export const TELEGRAM_EINGANG_GUELTIG_MS = 7 * 24 * 60 * 60_000;
/** Chat-Titel und Absender-Namen werden auf so viele Zeichen gekappt. */
export const TELEGRAM_NAME_MAX = 64;

const HOOK_ID_RX = /^[A-Za-z0-9_-]{32}$/;
const HEX_SHA256_RX = /^[0-9a-f]{64}$/;
const CHAT_ID_RX = /^-?[0-9]{1,16}$/;
const UPDATE_ID_STELLEN = 15;

/** Kappt einen Text auf `max` Zeichen (nach Codepoints, kein halbes Surrogat-Paar). */
export function kappe(text: string, max: number): string {
    const zeichen = Array.from(text);
    return zeichen.length <= max ? text : zeichen.slice(0, max).join('');
}

/** Die ID eines Telegram-Chats: ganze Zahl (Gruppen negativ), sicher als JS-Zahl. */
export class TelegramChatId {
    private constructor(readonly wert: number) {}

    /** Aus einer Zahl der Bot-API oder einem Pfad-Parameter; null fuer alles andere. */
    static aus(roh: unknown): TelegramChatId | null {
        const text = typeof roh === 'number' ? String(roh) : typeof roh === 'string' ? roh : '';
        if (!CHAT_ID_RX.test(text)) return null;
        const wert = Number(text);
        return Number.isSafeInteger(wert) ? new TelegramChatId(wert) : null;
    }

    get schluessel(): string {
        return `chat:${this.wert}`;
    }

    /** Als JSON-Zahl (fuer den selbst gebauten Rumpf von sendMessage). */
    get json(): string {
        return String(this.wert);
    }
}

/** Die Update-ID der Bot-API: nicht negativ, hoechstens 15 Stellen. */
export class TelegramUpdateId {
    private constructor(readonly wert: number) {}

    static aus(roh: unknown): TelegramUpdateId | null {
        if (typeof roh !== 'number' || !Number.isSafeInteger(roh) || roh < 0) return null;
        return String(roh).length <= UPDATE_ID_STELLEN ? new TelegramUpdateId(roh) : null;
    }

    /** Aus einem Speicher-Schluessel `eingang:<15 Stellen>`. */
    static ausSchluessel(schluessel: string): TelegramUpdateId | null {
        const m = /^eingang:([0-9]{15})$/.exec(schluessel);
        return m ? TelegramUpdateId.aus(Number(m[1])) : null;
    }

    get schluessel(): string {
        return `eingang:${String(this.wert).padStart(UPDATE_ID_STELLEN, '0')}`;
    }
}

/** Eine hookId aus dem Pfad: 24 Zufallsbytes base64url. */
export function istHookId(roh: unknown): roh is string {
    return typeof roh === 'string' && HOOK_ID_RX.test(roh);
}

export interface TelegramChatEintrag {
    readonly id: number;
    readonly titel: string;
    readonly art: string;
    readonly seit: number;
}

export interface TelegramBotInfo {
    readonly name: string;
    readonly benutzer: string;
}

export interface TelegramHookEintrag {
    readonly hookId: string;
    readonly seit: number;
}

export interface TelegramBindung {
    readonly codeHash: string;
    readonly ablauf: number;
}

/** Ein Eingang, wie ihn TelegramEingang liefert. Alle Texte sind fremde Eingaben. */
export interface TelegramEingangEintrag {
    readonly updateId: number;
    readonly chatId: number;
    readonly von: { readonly id: number | null; readonly name: string };
    readonly art: 'text' | 'knopf' | 'datei' | 'sprache' | 'foto' | 'sonstiges';
    readonly text?: string;
    readonly daten?: string;
    readonly datei?: {
        readonly typ: string;
        readonly fileId: string;
        readonly groesse?: number;
        readonly mime?: string;
        /** Dateiname des Absenders (Dokument, Audio, Video); fremder Text. */
        readonly name?: string;
    };
    readonly ts: number;
}

function alsObjekt(wert: unknown): Record<string, unknown> | null {
    return wert && typeof wert === 'object' && !Array.isArray(wert) ? (wert as Record<string, unknown>) : null;
}

/** Die Ablage eines Nutzers. */
export class TelegramNutzerAblage {
    constructor(
        private readonly speicher: TelegramPluginSpeicher,
        private readonly jetzt: () => number,
    ) {}

    async hook(): Promise<TelegramHookEintrag | null> {
        const o = alsObjekt(await this.speicher.get('hook'));
        return o && istHookId(o.hookId) && typeof o.seit === 'number' ? { hookId: o.hookId, seit: o.seit } : null;
    }

    async setzeHook(hook: TelegramHookEintrag): Promise<void> {
        await this.speicher.set('hook', hook);
    }

    async bot(): Promise<TelegramBotInfo | null> {
        const o = alsObjekt(await this.speicher.get('bot'));
        return o && typeof o.name === 'string' && typeof o.benutzer === 'string' ? { name: o.name, benutzer: o.benutzer } : null;
    }

    async setzeBot(bot: TelegramBotInfo): Promise<void> {
        await this.speicher.set('bot', bot);
    }

    async chatIds(): Promise<TelegramChatId[]> {
        const schluessel = await this.speicher.liste('chat:', TELEGRAM_MAX_CHATS + 1);
        return schluessel.map((s) => TelegramChatId.aus(s.slice('chat:'.length))).filter((c): c is TelegramChatId => c !== null);
    }

    async chats(): Promise<TelegramChatEintrag[]> {
        const ids = await this.chatIds();
        const eintraege = await Promise.all(ids.map((id) => this.chat(id)));
        return eintraege.filter((c): c is TelegramChatEintrag => c !== null);
    }

    /** Nur ein Eintrag, dessen Felder stimmen und dessen `id` zum Schluessel passt; alles andere gilt als nicht da. */
    async chat(id: TelegramChatId): Promise<TelegramChatEintrag | null> {
        const o = alsObjekt(await this.speicher.get(id.schluessel));
        if (!o || o.id !== id.wert) return null;
        if (typeof o.titel !== 'string' || typeof o.art !== 'string' || !Number.isFinite(o.seit)) return null;
        return { id: id.wert, titel: o.titel, art: o.art, seit: o.seit as number };
    }

    async istGebunden(id: TelegramChatId): Promise<boolean> {
        return (await this.chat(id)) !== null;
    }

    async bindeChat(eintrag: TelegramChatEintrag): Promise<void> {
        const id = TelegramChatId.aus(eintrag.id);
        if (!id) return;
        await this.speicher.set(id.schluessel, {
            id: eintrag.id,
            titel: kappe(eintrag.titel, TELEGRAM_NAME_MAX),
            art: kappe(eintrag.art, 16),
            seit: eintrag.seit,
        });
    }

    async entferneChat(id: TelegramChatId): Promise<boolean> {
        return this.speicher.delete(id.schluessel);
    }

    async bindung(): Promise<TelegramBindung | null> {
        const o = alsObjekt(await this.speicher.get('bindung'));
        return o && typeof o.codeHash === 'string' && HEX_SHA256_RX.test(o.codeHash) && Number.isFinite(o.ablauf)
            ? { codeHash: o.codeHash, ablauf: o.ablauf as number }
            : null;
    }

    async setzeBindung(bindung: TelegramBindung): Promise<void> {
        await this.speicher.set('bindung', bindung);
    }

    /** Loest die Bindung ein: von gleichzeitigen Aufrufen bekommt genau einer true. */
    async loeseBindungEin(): Promise<boolean> {
        return this.speicher.delete('bindung');
    }

    /**
     * Loescht abgelaufene (und unlesbare) Eingaenge und liefert, wie viele offen bleiben. Prueft jeden Eintrag: die
     * Reihenfolge der Update-IDs ist nicht die des Alters (Telegram beginnt nach einer Woche Ruhe zufaellig neu).
     */
    async raeumeEingangAuf(): Promise<number> {
        const ids = await this.eingangIds();
        const eintraege = await Promise.all(ids.map(async (id) => ({ id, o: alsObjekt(await this.speicher.get(id.schluessel)) })));
        let offen = 0;
        for (const { id, o } of eintraege) {
            if (this.gilt(id, o)) offen++;
            else await this.speicher.delete(id.schluessel);
        }
        return offen;
    }

    async legeEingang(eintrag: TelegramEingangEintrag): Promise<void> {
        const id = TelegramUpdateId.aus(eintrag.updateId);
        if (id) await this.speicher.set(id.schluessel, eintrag);
    }

    /** Die Update-IDs der offenen Eingaenge, aufsteigend. */
    async eingangIds(): Promise<TelegramUpdateId[]> {
        const schluessel = await this.speicher.liste('eingang:', TELEGRAM_MAX_EINGAENGE + 1);
        return schluessel.map((s) => TelegramUpdateId.ausSchluessel(s)).filter((u): u is TelegramUpdateId => u !== null);
    }

    /** Ein offener Eingang; null, wenn es ihn nicht gibt oder er abgelaufen ist. */
    async eingang(id: TelegramUpdateId): Promise<TelegramEingangEintrag | null> {
        const o = alsObjekt(await this.speicher.get(id.schluessel));
        return this.gilt(id, o) ? (o as unknown as TelegramEingangEintrag) : null;
    }

    private gilt(id: TelegramUpdateId, o: Record<string, unknown> | null): boolean {
        return !!o && o.updateId === id.wert && typeof o.ts === 'number' && this.jetzt() - o.ts < TELEGRAM_EINGANG_GUELTIG_MS;
    }

    /** Der offene Eingang, der genau diese fileId traegt; null, wenn sie in keinem (mehr) steht. */
    async eingangMitDatei(fileId: string): Promise<TelegramEingangEintrag | null> {
        const eintraege = await Promise.all((await this.eingangIds()).map((id) => this.eingang(id)));
        return eintraege.find((e) => e?.datei?.fileId === fileId) ?? null;
    }

    async entferneEingang(id: TelegramUpdateId): Promise<boolean> {
        return this.speicher.delete(id.schluessel);
    }

    async leere(): Promise<number> {
        return this.speicher.leere();
    }
}

/** Die globale Zuordnung hookId → Nutzer. */
export class TelegramHookVerzeichnis {
    constructor(private readonly speicher: TelegramPluginSpeicher) {}

    async finde(hookId: string): Promise<{ nutzerId: string; secretHash: string } | null> {
        if (!istHookId(hookId)) return null;
        const o = alsObjekt(await this.speicher.get(`hook:${hookId}`));
        return o && typeof o.nutzerId === 'string' && typeof o.secretHash === 'string'
            ? { nutzerId: o.nutzerId, secretHash: o.secretHash }
            : null;
    }

    async trage(hookId: string, nutzerId: string, secretHash: string): Promise<void> {
        await this.speicher.set(`hook:${hookId}`, { nutzerId, secretHash });
    }

    async entferne(hookId: string): Promise<void> {
        if (istHookId(hookId)) await this.speicher.delete(`hook:${hookId}`);
    }

    /** Die eingetragenen hookIds (hoechstens `grenze`, fuer die Drossel beim Start). */
    async hookIds(grenze: number): Promise<string[]> {
        return (await this.speicher.liste('hook:', grenze)).map((s) => s.slice('hook:'.length)).filter(istHookId);
    }
}
