/**
 * =========================================================================
 *  BOT-API — die drei Aufrufe der Einrichtung (getMe, setWebhook, deleteWebhook)
 * =========================================================================
 *
 * Nur fuer Routen des Plugins: das Token kommt aus `host.schluessel` und steht in der URL der Bot-API. Deshalb verlaesst
 * kein Fehlertext und keine URL diese Klasse — Fehler sind `TelegramApiFehler` mit festem Code, nie mit Text des
 * Anbieters oder der Laufzeit (ein `fetch failed` kann die URL tragen). Keine Umleitung, Frist 10 s.
 */

import { kappe, TELEGRAM_NAME_MAX, type TelegramBotInfo } from './ablage';

export const TELEGRAM_API_BASIS = 'https://api.telegram.org';
/** Frist je Aufruf der Bot-API. */
export const TELEGRAM_API_FRIST_MS = 10_000;

/** Form eines Bot-Tokens von @BotFather; alles andere geht nicht in eine URL. */
const TOKEN_RX = /^[0-9]{1,20}:[A-Za-z0-9_-]{20,100}$/;
const BENUTZER_RX = /^[A-Za-z0-9_]{3,64}$/;

export type TelegramApiFehlerCode = 'telegram_abgelehnt' | 'telegram_nicht_erreichbar' | 'schluessel_ungueltig';

export class TelegramApiFehler extends Error {
    constructor(readonly code: TelegramApiFehlerCode) {
        super(code);
        this.name = 'TelegramApiFehler';
    }
}

export class TelegramBotApi {
    private constructor(
        private readonly token: string,
        private readonly abruf: typeof fetch,
    ) {}

    /** Wirft `schluessel_ungueltig`, wenn der Wert nicht wie ein Bot-Token aussieht. */
    static mit(token: string, abruf: typeof fetch): TelegramBotApi {
        if (!TOKEN_RX.test(token)) throw new TelegramApiFehler('schluessel_ungueltig');
        return new TelegramBotApi(token, abruf);
    }

    async getMe(): Promise<TelegramBotInfo> {
        const ergebnis = (await this.rufe('getMe', {})) as Record<string, unknown> | null;
        const benutzer = typeof ergebnis?.username === 'string' && BENUTZER_RX.test(ergebnis.username) ? ergebnis.username : '';
        const name = typeof ergebnis?.first_name === 'string' ? kappe(ergebnis.first_name, TELEGRAM_NAME_MAX) : '';
        return { name, benutzer };
    }

    async setWebhook(url: string, secret: string): Promise<void> {
        await this.rufe('setWebhook', {
            url,
            secret_token: secret,
            allowed_updates: ['message', 'callback_query'],
            drop_pending_updates: true,
        });
    }

    async deleteWebhook(): Promise<void> {
        await this.rufe('deleteWebhook', { drop_pending_updates: true });
    }

    /** Ein POST an die Bot-API; liefert `result` oder wirft mit festem Code. */
    private async rufe(methode: string, koerper: Record<string, unknown>): Promise<unknown> {
        let antwort: Response;
        try {
            antwort = await this.abruf(`${TELEGRAM_API_BASIS}/bot${this.token}/${methode}`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(koerper),
                redirect: 'error',
                signal: AbortSignal.timeout(TELEGRAM_API_FRIST_MS),
            });
        } catch {
            throw new TelegramApiFehler('telegram_nicht_erreichbar');
        }
        let daten: unknown;
        try {
            daten = await antwort.json();
        } catch {
            throw new TelegramApiFehler(antwort.ok ? 'telegram_nicht_erreichbar' : 'telegram_abgelehnt');
        }
        const o = daten as { ok?: unknown; result?: unknown } | null;
        if (!antwort.ok || o?.ok !== true) throw new TelegramApiFehler('telegram_abgelehnt');
        return o.result;
    }
}
