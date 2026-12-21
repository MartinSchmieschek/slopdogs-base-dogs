/**
 * =========================================================================
 *  PLUGIN-ZUGANG — was die Dogs im Lauf vom Host des Plugins brauchen
 * =========================================================================
 *
 * Der Server ruft `erzeuge(host)` einmal beim Start; Dog-Instanzen entstehen je Lauf und kennen den Host nicht. Wie
 * dogs-drive (`setzeOeffentlicheBasis`) merkt sich das Plugin deshalb beim Erzeugen einen Zugang auf Modulebene: den
 * Plugin-Speicher, die Basis-Adresse, die Uhr und das Sende-Limit. Ohne erzeugtes Plugin (oder ohne Speicher am Host,
 * aelterer Server) antworten die Dogs `nicht_verfuegbar`.
 */

import { TelegramHookVerzeichnis, TelegramNutzerAblage } from './ablage';
import { Ratenlimit } from './ratenlimit';
import type { TelegramPluginHost } from './typen';

/** Sende-Limit der Dogs je Nutzer: so viele Nachrichten (je Chat eine) ... */
export const TELEGRAM_SENDE_LIMIT = 20;
/** ... in diesem Fenster. */
export const TELEGRAM_SENDE_FENSTER_MS = 10 * 60_000;
/** Datei-Abrufe der Dogs (TelegramDatei) je Nutzer: so viele im selben Fenster. */
export const TELEGRAM_DATEI_LIMIT = 30;

let aktiv: TelegramPluginZugang | null = null;

export class TelegramPluginZugang {
    /** Ratenlimit der Dogs (TelegramNachricht), je Nutzer. */
    readonly sendeLimit: Ratenlimit;
    /** Ratenlimit der Datei-Abrufe (TelegramDatei), je Nutzer. */
    readonly dateiLimit: Ratenlimit;

    constructor(private readonly host: TelegramPluginHost) {
        this.sendeLimit = new Ratenlimit(TELEGRAM_SENDE_LIMIT, TELEGRAM_SENDE_FENSTER_MS, () => host.now());
        this.dateiLimit = new Ratenlimit(TELEGRAM_DATEI_LIMIT, TELEGRAM_SENDE_FENSTER_MS, () => host.now());
    }

    /** Der Zugang des zuletzt erzeugten Plugins; null ohne Plugin. */
    static aktiv(): TelegramPluginZugang | null {
        return aktiv;
    }

    /** Setzt (oder mit null: loescht) den Zugang fuer die Dogs. */
    static setze(zugang: TelegramPluginZugang | null): void {
        aktiv = zugang;
    }

    /** Hat der Host den Plugin-Speicher (core 0.3.9)? */
    get verfuegbar(): boolean {
        return typeof this.host.speicher === 'function' && typeof this.host.speicherGlobal === 'function';
    }

    basis(): string {
        return this.host.basis();
    }

    now(): number {
        return this.host.now();
    }

    log(stufe: 'info' | 'warn', text: string): void {
        this.host.log(stufe, text);
    }

    /** Das fetch des Hosts, an den Host gebunden (der Server darf `this` darin nutzen). */
    readonly fetch: typeof fetch = ((url: string | URL | Request, init?: RequestInit) => this.host.fetch(url, init)) as typeof fetch;

    /** Die Ablage eines Nutzers; null ohne Speicher oder fuer eine Nutzer-ID, die der Host ablehnt. */
    ablage(nutzerId: string): TelegramNutzerAblage | null {
        if (!this.verfuegbar) return null;
        try {
            return new TelegramNutzerAblage(this.host.speicher!(nutzerId), () => this.host.now());
        } catch {
            return null;
        }
    }

    verzeichnis(): TelegramHookVerzeichnis | null {
        if (!this.verfuegbar) return null;
        return new TelegramHookVerzeichnis(this.host.speicherGlobal!());
    }

    /** Der Klartext des eigenen Bot-Tokens (nur fuer Routen); null ohne Schluessel oder bei aelterem Server. */
    async token(nutzerId: string, alias: string): Promise<string | null> {
        if (typeof this.host.schluessel !== 'function') return null;
        try {
            const wert = await this.host.schluessel(nutzerId, alias);
            return typeof wert === 'string' && wert ? wert : null;
        } catch {
            return null;
        }
    }
}
