/**
 * =========================================================================
 *  TELEGRAM NACHRICHT — sendet ueber den eigenen Bot an die eigenen, gebundenen Chats
 * =========================================================================
 *
 * Reihenfolge (jede Stufe antwortet `gesendet: false` mit `grund` und `hinweis`, nie eine Ausnahme):
 *   1. eigener Lauf (Kontext, angemeldet, `eigenerLauf()` des Servers, Plugin da) — vor Schluessel und Speicher;
 *   2. Eingabe: Text Pflicht, Link nur auf diesen Server;
 *   3. gebundene Chats (Einrichtungsseite);
 *   4. der eigene Schluessel `telegram-bot` (nie einer des Kennel-Besitzers);
 *   5. Sende-Limit je Nutzer (je Chat eine Marke);
 *   6. sendMessage je Chat ueber `schluessel.fetch` — das Token sieht der Dog nie.
 *
 * Traegt das Plugin `telegram` (`static plugin`): Einrichtungsseite, Webhook, Speicher.
 */

import { Dog, IHuntingSeason, type IHuntingDog } from '@martinschmieschek/slopdogs-core';
import { TelegramLaufPruefung, TELEGRAM_EINRICHTEN_PFAD, type TelegramEigenerLauf, type TelegramLaufGrund } from './eigenerLauf';
import { TelegramNachrichtInhalt } from './nachricht';
import { TelegramNachrichtPact } from './pacts';
import { TELEGRAM_PLUGIN } from './plugin';
import { TELEGRAM_ALIAS, TELEGRAM_KEY_PFAD } from './routen';
import type { TelegramApiKeyAnmeldung, TelegramDogPlugin, TelegramLaufKontext, TelegramSchluessel } from './typen';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DogClass = new (...args: any[]) => IHuntingDog<unknown>;

/** Frist je sendMessage. */
const SENDE_FRIST_MS = 10_000;

export type TelegramNachrichtGrund =
    TelegramLaufGrund | 'text_fehlt' | 'link_fremd' | 'kein_chat' | 'kein_schluessel' | 'ratenlimit' | 'telegram_fehler';

export type TelegramNachrichtErgebnis =
    | { gesendet: true; an: number; fehler?: number }
    | { gesendet: false; grund: TelegramNachrichtGrund; hinweis: string; bestaetigenPfad?: string };

const HINWEISE: Record<Exclude<TelegramNachrichtGrund, TelegramLaufGrund>, string> = {
    text_fehlt: 'Kein Text: der Eltern-Dog muss { text } liefern.',
    link_fremd: 'Der Link zeigt nicht auf diesen SlopDogs-Server (nur https-Adressen mit gleichem Origin, ohne Zugangsdaten).',
    kein_chat: `Noch kein Chat verbunden — auf ${TELEGRAM_EINRICHTEN_PFAD} einen Chat binden.`,
    kein_schluessel: `Kein eigenes Bot-Token: unter ${TELEGRAM_KEY_PFAD} den Key „Telegram-Bot“ anlegen und auf ${TELEGRAM_EINRICHTEN_PFAD} einrichten.`,
    ratenlimit: 'Zu viele Telegram-Nachrichten in kurzer Zeit — höchstens 20 je 10 Minuten (je Chat eine).',
    telegram_fehler: 'Telegram hat keine der Nachrichten angenommen.',
};

export class TelegramNachricht extends Dog<TelegramNachrichtErgebnis> {
    /** API-Key als Baustein (core 0.3.9 mit Titel, Beschreibung, Bezug und Einrichtungsseite). */
    static readonly anmeldung: readonly TelegramApiKeyAnmeldung[] = [
        {
            art: 'apiKey',
            alias: TELEGRAM_ALIAS,
            domains: ['api.telegram.org'],
            wozu: 'Nachrichten ueber deinen eigenen Telegram-Bot an deine gebundenen Chats senden',
            titel: 'Telegram-Bot',
            beschreibung:
                'Das Token deines eigenen Bots von @BotFather. SlopDogs sendet damit nur an Chats, die du auf der Einrichtungsseite gebunden hast, und nimmt nur von ihnen Nachrichten an.',
            bezugUrl: 'https://t.me/BotFather',
            einrichtenPfad: TELEGRAM_EINRICHTEN_PFAD,
        },
    ];

    /** Plugin `telegram` (core 0.3.9): Einrichtungsseite, Webhook, Plugin-Speicher. */
    static readonly plugin: TelegramDogPlugin = TELEGRAM_PLUGIN;

    /** Jeder Lauf sendet; nie aus einem Cache. */
    static readonly cacheClass = 'live';

    static readonly mcpGuidance: string =
        "TelegramNachricht sends a plain-text message through the runner's OWN Telegram bot to the chats the runner bound on " +
        `the setup page ${TELEGRAM_EINRICHTEN_PFAD}. Wire a parent that fulfils TelegramNachrichtInput (pact TelegramNachrichtPact): ` +
        '{ text (required, max 4096 chars, no formatting), link? (only an https URL on THIS SlopDogs server, same origin — anything else is ' +
        'rejected with grund "link_fremd"), knopf? (button label, max 64, default "Öffnen") }. It only acts in the runner\'s own run ' +
        '(logged in, own and confirmed kennel, no dogs from other hands). Result { gesendet: true, an, fehler? } or ' +
        '{ gesendet: false, grund, hinweis, bestaetigenPfad? } — grund: kein_kontext, anonym, fremder_kennel, fremde_dogs, nicht_bestaetigt ' +
        '(bestaetigenPfad: confirm the kennel in its settings or MCP update_kennel { besitzBestaetigen: true }), nicht_verfuegbar, ' +
        'text_fehlt, link_fremd, kein_chat (bind a chat on /api/telegram/einrichten), kein_schluessel (the runner needs his own key ' +
        `"telegram-bot" under ${TELEGRAM_KEY_PFAD}; an owner key shared with visitors is never used), ratenlimit (20 messages per 10 min, ` +
        'each chat counts), telegram_fehler. Every run sends again (cacheClass live): do not put it into a page that reloads often. ' +
        'Never place the bot token anywhere: the server inserts it.';

    private kontext?: TelegramLaufKontext;

    /** core 0.3.4 ruft das je Lauf (ILaufKontextEmpfaenger). */
    setLaufKontext(kontext: TelegramLaufKontext): void {
        this.kontext = kontext;
    }

    get name(): string {
        return TelegramNachricht.name;
    }
    get description(): string {
        return (
            "Sends a plain-text message (optional button linking to this SlopDogs server) through the runner's own Telegram bot " +
            'to the chats he bound on /api/telegram/einrichten. Input from a parent via TelegramNachrichtInput { text, link?, knopf? }. ' +
            "Acts only in the runner's own confirmed kennel; otherwise answers gesendet:false with grund and hinweis (kein_kontext, anonym, " +
            'fremder_kennel, fremde_dogs, nicht_bestaetigt, nicht_verfuegbar, text_fehlt, link_fremd, kein_chat, kein_schluessel, ratenlimit, ' +
            'telegram_fehler) instead of failing.'
        );
    }
    get icon(): string | undefined {
        return '✈️';
    }
    get required(): DogClass[] {
        return [TelegramNachrichtPact];
    }
    get optional(): DogClass[] {
        return [];
    }

    protected yieldCollectorFactory = async (season: IHuntingSeason): Promise<TelegramNachrichtErgebnis> => {
        const eltern = season.exhausted.find((d) => this.matchesParent(TelegramNachrichtPact, d));
        return new TelegramVersand(this.kontext).sende(eltern?.collected);
    };
}

/** Der Sendevorgang ohne Dog-Huelle (auch fuer Tests). Wirft nie. */
export class TelegramVersand {
    constructor(private readonly kontext: TelegramLaufKontext | undefined) {}

    async sende(eingabe: unknown): Promise<TelegramNachrichtErgebnis> {
        try {
            return await this.versuche(eingabe);
        } catch {
            return TelegramVersand.nicht('telegram_fehler');
        }
    }

    private async versuche(eingabe: unknown): Promise<TelegramNachrichtErgebnis> {
        const lauf = await TelegramLaufPruefung.pruefe(this.kontext);
        if (!lauf.ok)
            return {
                gesendet: false,
                grund: lauf.grund,
                hinweis: lauf.hinweis,
                ...(lauf.bestaetigenPfad ? { bestaetigenPfad: lauf.bestaetigenPfad } : {}),
            };
        const inhalt = TelegramNachrichtInhalt.aus(eingabe, lauf.zugang.basis());
        if (typeof inhalt === 'string') return TelegramVersand.nicht(inhalt);
        const chats = await lauf.ablage.chatIds();
        if (chats.length === 0) return TelegramVersand.nicht('kein_chat');
        const schluessel = await TelegramVersand.eigenerSchluessel(lauf);
        if (!schluessel) return TelegramVersand.nicht('kein_schluessel');
        if (!lauf.zugang.sendeLimit.nimm(lauf.nutzerId, chats.length)) return TelegramVersand.nicht('ratenlimit');
        let an = 0;
        for (const chat of chats) if (await TelegramVersand.sendeAn(schluessel, inhalt.rumpf(chat))) an++;
        const fehler = chats.length - an;
        if (an === 0) return TelegramVersand.nicht('telegram_fehler');
        return { gesendet: true, an, ...(fehler > 0 ? { fehler } : {}) };
    }

    /** Nur der eigene Schluessel des Ausfuehrenden; ein freigegebener des Kennel-Besitzers zaehlt nicht. */
    private static async eigenerSchluessel(lauf: TelegramEigenerLauf): Promise<TelegramSchluessel | null> {
        if (typeof lauf.kontext.schluessel !== 'function') return null;
        try {
            const s = await lauf.kontext.schluessel(TELEGRAM_ALIAS);
            return s && s.herkunft === 'eigener' ? s : null;
        } catch {
            return null;
        }
    }

    private static async sendeAn(schluessel: TelegramSchluessel, rumpf: string): Promise<boolean> {
        try {
            const antwort = await schluessel.fetch(`https://api.telegram.org/bot{{key:${TELEGRAM_ALIAS}}}/sendMessage`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: rumpf,
                signal: AbortSignal.timeout(SENDE_FRIST_MS),
            });
            if (!antwort.ok) return false;
            const daten = (await antwort.json().catch(() => null)) as { ok?: unknown } | null;
            return daten?.ok === true;
        } catch {
            return false;
        }
    }

    private static nicht(grund: Exclude<TelegramNachrichtGrund, TelegramLaufGrund>): TelegramNachrichtErgebnis {
        return { gesendet: false, grund, hinweis: HINWEISE[grund] };
    }
}
