/**
 * =========================================================================
 *  EMPFANG — der Webhook, den Telegram aufruft (POST /api/telegram/hook/:hookId)
 * =========================================================================
 *
 * Ablauf (immer schnell eine Antwort, nie eine Ausnahme nach aussen, nie den Koerper loggen):
 *   0. Drossel vor jedem Speicherzugriff (im Speicher des Prozesses), darueber 429 {} mit retry-after:
 *      - je hookId hoechstens 60 Anfragen je Minute;
 *      - je Quelle (IP) hoechstens 20 Abweisungen je Minute — aber nur fuer hookIds, die der Prozess nicht kennt. Die Bots
 *        aller Nutzer kommen von denselben wenigen Telegram-Adressen, und Abweisungen von dort kann jeder erzeugen (eigener
 *        Bot mit erfundener Webhook-URL, ein toter Hook nach dem Trennen). Bekannt ist eine hookId, die beim Start im
 *        Verzeichnis steht, die der Prozess eingerichtet hat oder die einmal die Secret-Pruefung bestanden hat — eine
 *        Zustellung, die sich ausweisen kann, stoppt so keine fremde Abweisung.
 *   1. hookId pruefen, Zuordnung global lesen, Secret aus `x-telegram-bot-api-secret-token` hashen und zeitkonstant
 *      vergleichen. Unbekannte hookId und falsches Secret: dieselbe Antwort 401 {}; der Koerper wird dann nicht gelesen.
 *   2. Koerper lesen, hart gekappt bei 64 KB (darueber: 200 {} und verwerfen); kaputtes JSON: 200 {}.
 *   3. Nur private Chats, in denen das Gegenueber selbst schreibt (`from.id` = Chat); Gruppen, Supergruppen und Kanaele
 *      werden still verworfen — auch fuer `/start`.
 *   4. `/start <code>`: Bindung pruefen (Hash, Ablauf), genau einmal einloesen. Ein falscher oder abgelaufener Code
 *      aendert nichts: Fremde koennen den offenen Code weder verbrauchen noch verwerfen (96 Bit, 10 min).
 *   5. Nur gebundene Chats weiter, alles andere still verwerfen.
 *   6. Abgelaufene Eingaenge (7 Tage) loeschen, dann je Update ein eigener Eintrag `eingang:<updateId>`, hoechstens 200
 *      offene je Nutzer.
 */

import { istHookId, TELEGRAM_MAX_CHATS, TELEGRAM_MAX_EINGAENGE, type TelegramNutzerAblage } from './ablage';
import { Geheimnis } from './geheimnis';
import { Ratenlimit } from './ratenlimit';
import { TelegramUpdate } from './update';
import type { TelegramPluginAnfrage, TelegramPluginAntwort } from './typen';
import type { TelegramPluginZugang } from './zugang';

/** Groesster Koerper eines Updates; darueber wird verworfen. */
export const TELEGRAM_HOOK_KOERPER_MAX = 64 * 1024;
/** Drossel: so viele Anfragen je hookId und Minute ... */
export const TELEGRAM_HOOK_LIMIT_JE_HOOK = 60;
/** ... und so viele abgewiesene Anfragen je Quelle (IP) und Minute (nur fuer unbekannte hookIds). */
export const TELEGRAM_HOOK_ABWEISUNGEN_JE_QUELLE = 20;
const DROSSEL_FENSTER_MS = 60_000;
/** Hoechstens so viele bekannte hookIds im Speicher; darueber faellt die aelteste weg. */
const BEKANNT_MAX = 10_000;
export const TELEGRAM_SECRET_KOPF = 'x-telegram-bot-api-secret-token';

const NO_STORE = { 'cache-control': 'no-store' } as const;
const STILL: TelegramPluginAntwort = { status: 200, json: {}, kopf: NO_STORE };
const ABGEWIESEN: TelegramPluginAntwort = { status: 401, json: {}, kopf: NO_STORE };

function gedrosselt(sekunden: number): TelegramPluginAntwort {
    return { status: 429, json: {}, kopf: { ...NO_STORE, 'retry-after': String(sekunden) } };
}

/** Eine Webhook-Antwortmethode: Telegram fuehrt sie aus, ohne dass das Plugin das Token braucht. */
function methode(json: Record<string, unknown>): TelegramPluginAntwort {
    return { status: 200, json, kopf: NO_STORE };
}

export class TelegramEmpfang {
    private readonly jeHook: Ratenlimit;
    private readonly abweisungenJeQuelle: Ratenlimit;
    /** hookIds, die sich ausweisen koennen (Verzeichnis beim Start, eingerichtet, Secret bestanden); sie sperrt keine Quelle. */
    private readonly bekannt = new Set<string>();

    constructor(private readonly zugang: TelegramPluginZugang) {
        this.jeHook = new Ratenlimit(TELEGRAM_HOOK_LIMIT_JE_HOOK, DROSSEL_FENSTER_MS, () => zugang.now());
        this.abweisungenJeQuelle = new Ratenlimit(TELEGRAM_HOOK_ABWEISUNGEN_JE_QUELLE, DROSSEL_FENSTER_MS, () => zugang.now());
    }

    async behandle(anfrage: TelegramPluginAnfrage): Promise<TelegramPluginAntwort> {
        try {
            const zuViele = this.drossel(anfrage);
            if (zuViele) return zuViele;
            const nutzerId = await this.pruefeHerkunft(anfrage);
            if (!nutzerId) {
                if (anfrage.quelle) this.abweisungenJeQuelle.nimm(anfrage.quelle);
                return ABGEWIESEN;
            }
            this.kenne(anfrage.params.hookId);
            const ablage = this.zugang.ablage(nutzerId);
            if (!ablage) return STILL;
            const roh = await TelegramEmpfang.leseKoerper(anfrage);
            if (roh === null) return STILL;
            const update = TelegramUpdate.lies(TelegramEmpfang.json(roh));
            if (!update) return STILL;
            return await this.verarbeite(ablage, update);
        } catch {
            this.zugang.log('warn', '[telegram] Eingang gescheitert');
            return STILL;
        }
    }

    /** Eine hookId kann sich ausweisen (Start, Einrichten, bestandene Pruefung). */
    kenne(hookId: string | undefined): void {
        if (!istHookId(hookId) || this.bekannt.has(hookId)) return;
        if (this.bekannt.size >= BEKANNT_MAX) this.bekannt.delete(this.bekannt.values().next().value!);
        this.bekannt.add(hookId);
    }

    /** Die hookId ist ersetzt oder getrennt. */
    vergiss(hookId: string): void {
        this.bekannt.delete(hookId);
    }

    /**
     * Vor jedem Speicherzugriff: zu viele Anfragen an diese hookId, oder — nur fuer eine unbekannte hookId — zu viele
     * Abweisungen aus dieser Quelle → 429.
     */
    private drossel(anfrage: TelegramPluginAnfrage): TelegramPluginAntwort | null {
        const hookId = anfrage.params.hookId;
        if (anfrage.quelle && !(istHookId(hookId) && this.bekannt.has(hookId))) {
            const warten = this.abweisungenJeQuelle.wartenSekunden(anfrage.quelle);
            if (warten > 0) return gedrosselt(warten);
        }
        // Eine hookId falscher Form liest nichts aus dem Speicher (TelegramHookVerzeichnis.finde) und bekommt keinen Eimer.
        if (!istHookId(hookId) || this.jeHook.nimm(hookId)) return null;
        return gedrosselt(this.jeHook.wartenSekunden(hookId));
    }

    /** Der Nutzer hinter hookId und Secret; null, wenn eins nicht passt (gleiche Arbeit in beiden Faellen). */
    private async pruefeHerkunft(anfrage: TelegramPluginAnfrage): Promise<string | null> {
        const verzeichnis = this.zugang.verzeichnis();
        const zuordnung = verzeichnis ? await verzeichnis.finde(String(anfrage.params.hookId ?? '')) : null;
        const secret = anfrage.kopf(TELEGRAM_SECRET_KOPF) ?? '';
        const passt = Geheimnis.passt(secret, zuordnung?.secretHash);
        return passt && zuordnung && secret ? zuordnung.nutzerId : null;
    }

    /** Der Koerper als Text; null, wenn er fehlt oder groesser als die Grenze ist. */
    private static async leseKoerper(anfrage: TelegramPluginAnfrage): Promise<string | null> {
        const laenge = Number(anfrage.kopf('content-length') ?? NaN);
        if (!anfrage.roh || (Number.isFinite(laenge) && laenge > TELEGRAM_HOOK_KOERPER_MAX)) return null;
        const teile: Uint8Array[] = [];
        let summe = 0;
        for await (const teil of anfrage.roh) {
            summe += teil.byteLength;
            if (summe > TELEGRAM_HOOK_KOERPER_MAX) return null;
            teile.push(teil);
        }
        return Buffer.concat(teile).toString('utf8');
    }

    private static json(text: string): unknown {
        try {
            return JSON.parse(text);
        } catch {
            return null;
        }
    }

    private async verarbeite(ablage: TelegramNutzerAblage, update: TelegramUpdate): Promise<TelegramPluginAntwort> {
        if (!update.ausPrivatchat) return STILL;
        const code = update.startCode;
        if (code !== null) return this.binde(ablage, update, code);
        if (!(await ablage.istGebunden(update.chat.id))) return STILL;
        if ((await ablage.raeumeEingangAuf()) >= TELEGRAM_MAX_EINGAENGE) return STILL;
        await ablage.legeEingang(update.eintrag(this.zugang.now()));
        const rueckfrage = update.rueckfrageId;
        return rueckfrage ? methode({ method: 'answerCallbackQuery', callback_query_id: rueckfrage }) : STILL;
    }

    /** `/start <code>`: bindet den Chat genau einmal, sonst still — ohne etwas am offenen Code zu aendern. */
    private async binde(ablage: TelegramNutzerAblage, update: TelegramUpdate, code: string): Promise<TelegramPluginAntwort> {
        const bindung = await ablage.bindung();
        if (!bindung || !code || bindung.ablauf <= this.zugang.now()) return STILL;
        if (!Geheimnis.passt(code, bindung.codeHash)) return STILL;
        const chatId = update.chat.id;
        const voll = (await ablage.chatIds()).length >= TELEGRAM_MAX_CHATS && !(await ablage.istGebunden(chatId));
        if (voll) {
            return methode({
                method: 'sendMessage',
                chat_id: chatId.wert,
                text: `Es sind schon ${TELEGRAM_MAX_CHATS} Chats verbunden. Entferne erst einen auf der Einrichtungsseite.`,
            });
        }
        // Genau einmal: von gleichzeitigen Einloesungen bekommt nur eine true.
        if (!(await ablage.loeseBindungEin())) return STILL;
        await ablage.bindeChat({ id: chatId.wert, titel: update.chat.titel, art: update.chat.art, seit: this.zugang.now() });
        return methode({ method: 'sendMessage', chat_id: chatId.wert, text: 'Verbunden mit SlopDogs.' });
    }
}
