/**
 * =========================================================================
 *  EIGENER LAUF — darf ein Dog in diesem Lauf im Namen des Ausfuehrenden handeln?
 * =========================================================================
 *
 * Beide Telegram-Dogs handeln mit dem Plugin im Namen dessen, der den Kennel ausfuehrt (senden, Eingaenge lesen).
 * Das geht nur in einem eigenen Lauf (core 0.3.9 `eigenerLauf`): angemeldet, Kennel in seiner Hand, Kennel und eigene
 * Dogs bestaetigt, keine Dogs aus fremder Hand. Diese Pruefung kommt vor Schluessel und Speicher; fehlt die Methode
 * (aelterer Server) oder das Plugin, tut der Dog nichts.
 */

import type { TelegramNutzerAblage } from './ablage';
import type { TelegramLaufKontext } from './typen';
import { TelegramPluginZugang } from './zugang';

/** Gruende, aus denen ein Lauf nicht als eigener gilt. */
export type TelegramLaufGrund = 'kein_kontext' | 'anonym' | 'fremder_kennel' | 'fremde_dogs' | 'nicht_bestaetigt' | 'nicht_verfuegbar';

const SERVER_GRUENDE: ReadonlySet<string> = new Set(['anonym', 'fremder_kennel', 'fremde_dogs', 'nicht_bestaetigt', 'nicht_verfuegbar']);
const PFAD_RX = /^\/[A-Za-z0-9._~/?=&-]{0,200}$/;

export const TELEGRAM_EINRICHTEN_PFAD = '/api/telegram/einrichten';

export const TELEGRAM_LAUF_HINWEISE: Record<TelegramLaufGrund, string> = {
    kein_kontext: 'Dieser Server gibt Base-Dogs keinen Lauf-Kontext (core vor 0.3.4).',
    anonym: 'Nicht angemeldet: Telegram gibt es nur im eigenen Lauf des angemeldeten Nutzers.',
    fremder_kennel: 'Dieser Kennel gehört nicht dir: Telegram-Dogs handeln nur in eigenen Kennels.',
    fremde_dogs:
        'Dieser Kennel enthält Dogs, die nicht aus deiner Hand stammen (anderer Besitzer, Editoren, unbestätigt). Telegram-Dogs handeln nur, wenn alle Dogs im Kennel von dir sind.',
    nicht_bestaetigt:
        'Telegram-Dogs handeln in diesem Kennel erst, wenn du ihn (und deine Dogs darin) als eigene bestätigst: in den Kennel-Einstellungen oder per MCP update_kennel { besitzBestaetigen: true }.',
    nicht_verfuegbar:
        'Telegram ist auf diesem Server gerade nicht verfügbar (Plugin oder Plugin-Speicher fehlt, oder der Server gibt keine Auskunft zum Lauf).',
};

/** Ein eigener Lauf: Nutzer, Kontext, Plugin-Zugang und Ablage. */
export interface TelegramEigenerLauf {
    readonly ok: true;
    readonly nutzerId: string;
    readonly kontext: TelegramLaufKontext;
    readonly zugang: TelegramPluginZugang;
    readonly ablage: TelegramNutzerAblage;
}

/** Kein eigener Lauf: der Grund (und bei `nicht_bestaetigt` der Pfad zum Bestaetigen). */
export interface TelegramLaufLuecke {
    readonly ok: false;
    readonly grund: TelegramLaufGrund;
    readonly hinweis: string;
    readonly bestaetigenPfad?: string;
}

export class TelegramLaufPruefung {
    static async pruefe(kontext: TelegramLaufKontext | undefined): Promise<TelegramEigenerLauf | TelegramLaufLuecke> {
        if (!kontext) return TelegramLaufPruefung.luecke('kein_kontext');
        if (kontext.anonym || !kontext.nutzerId) return TelegramLaufPruefung.luecke('anonym');
        const serverLuecke = await TelegramLaufPruefung.frageServer(kontext);
        if (serverLuecke) return serverLuecke;
        const zugang = TelegramPluginZugang.aktiv();
        const ablage = zugang?.ablage(kontext.nutzerId) ?? null;
        if (!zugang || !ablage) return TelegramLaufPruefung.luecke('nicht_verfuegbar');
        return { ok: true, nutzerId: kontext.nutzerId, kontext, zugang, ablage };
    }

    static luecke(grund: TelegramLaufGrund, bestaetigenPfad?: string): TelegramLaufLuecke {
        return {
            ok: false,
            grund,
            hinweis: TELEGRAM_LAUF_HINWEISE[grund],
            ...(grund === 'nicht_bestaetigt' && bestaetigenPfad ? { bestaetigenPfad } : {}),
        };
    }

    /** `eigenerLauf()` des Servers; fehlt die Methode, wirft sie oder nennt sie einen unbekannten Grund: nicht_verfuegbar. */
    private static async frageServer(kontext: TelegramLaufKontext): Promise<TelegramLaufLuecke | null> {
        if (typeof kontext.eigenerLauf !== 'function') return TelegramLaufPruefung.luecke('nicht_verfuegbar');
        let antwort: unknown;
        try {
            antwort = await kontext.eigenerLauf();
        } catch {
            return TelegramLaufPruefung.luecke('nicht_verfuegbar');
        }
        if (antwort === null) return null;
        const grund = (antwort as { grund?: unknown } | undefined)?.grund;
        if (typeof grund !== 'string' || !SERVER_GRUENDE.has(grund)) return TelegramLaufPruefung.luecke('nicht_verfuegbar');
        const pfad = (antwort as { bestaetigenPfad?: unknown }).bestaetigenPfad;
        const sauber = typeof pfad === 'string' && PFAD_RX.test(pfad) && !pfad.includes('//') ? pfad : undefined;
        return TelegramLaufPruefung.luecke(grund as TelegramLaufGrund, sauber);
    }
}
