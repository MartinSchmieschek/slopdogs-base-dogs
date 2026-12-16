/**
 * =========================================================================
 *  ROUTEN — Einrichtung und Webhook des eigenen Telegram-Bots, unter /api/telegram
 * =========================================================================
 *
 *   GET    /einrichten            Einrichtungsseite (HTML; Skript und Stil ueber die naechsten zwei Routen)
 *   GET    /einrichten/skript     JavaScript der Seite
 *   GET    /einrichten/stil       CSS der Seite
 *   GET    /status                Schluessel da? Bot, Webhook, Chats, offene Bindung
 *   POST   /webhook               setWebhook mit neuer hookId und neuem Secret
 *   POST   /code                  neuer Bindungscode (10 min, einmal)
 *   DELETE /chat/:chatId          Chat entfernen
 *   POST   /trennen               deleteWebhook, Zuordnung und Speicher des Nutzers leeren
 *   POST   /hook/:hookId          der Webhook, den Telegram aufruft (frei, roher Koerper; siehe empfang.ts)
 *
 * Alle ausser dem Webhook verlangen Anmeldung (Same-Origin-Schutz macht der Server). Das Token des Nutzers kommt nur
 * ueber `host.schluessel` und geht nur in die URL der Bot-API: nie in eine Antwort, ein Log oder den Speicher.
 */

import { TelegramChatId } from './ablage';
import { TelegramApiFehler, TelegramBotApi } from './botApi';
import { TELEGRAM_EINRICHTEN_HTML, TELEGRAM_EINRICHTEN_SKRIPT, TELEGRAM_EINRICHTEN_STIL } from './einrichtungsSeite';
import { TelegramEmpfang } from './empfang';
import { Geheimnis } from './geheimnis';
import { Ratenlimit } from './ratenlimit';
import {
    TELEGRAM_SPEICHER_LISTE_MAX,
    type TelegramPluginAnfrage,
    type TelegramPluginAntwort,
    type TelegramPluginRoute,
    type TelegramPluginSeite,
} from './typen';
import type { TelegramPluginZugang } from './zugang';

/** Der Alias des Bot-Tokens im Key-Store (vom Server fuer dieses Paket reserviert). */
export const TELEGRAM_ALIAS = 'telegram-bot';
/** Wo die Key-Liste des Kontos liegt. */
export const TELEGRAM_KEY_PFAD = '/account?tab=keys';
/** Wie lange ein Bindungscode gilt. */
export const TELEGRAM_CODE_GUELTIG_MS = 10 * 60_000;
/** Routen-Limit je Nutzer fuer /webhook und /code: so viele Aufrufe je Minute. */
export const TELEGRAM_ROUTEN_LIMIT = 10;

const NO_STORE = { 'cache-control': 'no-store' } as const;

function antwort(status: number, json: unknown, kopf: Record<string, string> = {}): TelegramPluginAntwort {
    return { status, json, kopf: { ...NO_STORE, ...kopf } };
}

function seite(art: TelegramPluginSeite['art'], inhalt: string): TelegramPluginAntwort {
    return { status: 200, json: null, kopf: NO_STORE, seite: { art, inhalt } };
}

function fehler(status: number, code: string, kopf: Record<string, string> = {}): TelegramPluginAntwort {
    return antwort(status, { fehler: code }, kopf);
}

/** Fehler der Bot-API als Antwort mit festem Code; nie der Text des Fehlers. */
function apiFehler(err: unknown): TelegramPluginAntwort {
    if (err instanceof TelegramApiFehler) return fehler(err.code === 'schluessel_ungueltig' ? 409 : 502, err.code);
    return fehler(502, 'telegram_nicht_erreichbar');
}

/** Die Routen und ihr Zustand (Ratenlimits, Drossel des Empfangs) — je Plugin-Instanz. */
export class TelegramRouten {
    readonly empfang: TelegramEmpfang;
    private readonly limit: Ratenlimit;

    constructor(private readonly zugang: TelegramPluginZugang) {
        this.empfang = new TelegramEmpfang(zugang);
        this.limit = new Ratenlimit(TELEGRAM_ROUTEN_LIMIT, 60_000, () => zugang.now());
    }

    liste(): TelegramPluginRoute[] {
        return [
            {
                methode: 'GET',
                pfad: '/einrichten',
                anmeldung: 'pflicht',
                nurSitzung: true,
                behandle: async () => seite('html', TELEGRAM_EINRICHTEN_HTML),
            },
            {
                methode: 'GET',
                pfad: '/einrichten/skript',
                anmeldung: 'pflicht',
                nurSitzung: true,
                behandle: async () => seite('javascript', TELEGRAM_EINRICHTEN_SKRIPT),
            },
            {
                methode: 'GET',
                pfad: '/einrichten/stil',
                anmeldung: 'pflicht',
                nurSitzung: true,
                behandle: async () => seite('css', TELEGRAM_EINRICHTEN_STIL),
            },
            {
                methode: 'GET',
                pfad: '/status',
                anmeldung: 'pflicht',
                nurSitzung: true,
                behandle: (a) => this.mitNutzer(a, (u) => this.status(u)),
            },
            {
                methode: 'POST',
                pfad: '/webhook',
                anmeldung: 'pflicht',
                nurSitzung: true,
                behandle: (a) => this.mitNutzer(a, (u) => this.webhook(u), 'webhook'),
            },
            {
                methode: 'POST',
                pfad: '/code',
                anmeldung: 'pflicht',
                nurSitzung: true,
                behandle: (a) => this.mitNutzer(a, (u) => this.code(u), 'code'),
            },
            {
                methode: 'DELETE',
                pfad: '/chat/:chatId',
                anmeldung: 'pflicht',
                nurSitzung: true,
                behandle: (a) => this.mitNutzer(a, (u) => this.entferneChat(u, a.params.chatId)),
            },
            {
                methode: 'POST',
                pfad: '/trennen',
                anmeldung: 'pflicht',
                nurSitzung: true,
                behandle: (a) => this.mitNutzer(a, (u) => this.trenne(u)),
            },
            { methode: 'POST', pfad: '/hook/:hookId', anmeldung: 'frei', roh: true, behandle: (a) => this.empfang.behandle(a) },
        ];
    }

    /** Angemeldet, Speicher da, optional Ratenlimit; jede Ausnahme wird zu einer festen Antwort ohne Text. */
    private async mitNutzer(
        anfrage: TelegramPluginAnfrage,
        tu: (nutzerId: string) => Promise<TelegramPluginAntwort>,
        limitiert?: string,
    ): Promise<TelegramPluginAntwort> {
        const nutzerId = anfrage.nutzerId;
        if (!nutzerId) return fehler(401, 'anmeldung_noetig');
        if (!this.zugang.verfuegbar) return fehler(503, 'nicht_verfuegbar');
        if (limitiert) {
            const schluessel = `${limitiert}:${nutzerId}`;
            if (!this.limit.nimm(schluessel))
                return fehler(429, 'ratenlimit', { 'retry-after': String(this.limit.wartenSekunden(schluessel)) });
        }
        try {
            return await tu(nutzerId);
        } catch {
            this.zugang.log('warn', '[telegram] Route gescheitert');
            return fehler(500, 'interner_fehler');
        }
    }

    private ablage(nutzerId: string) {
        const ablage = this.zugang.ablage(nutzerId);
        if (!ablage) throw new Error('kein Speicher');
        return ablage;
    }

    private async status(nutzerId: string): Promise<TelegramPluginAntwort> {
        const ablage = this.ablage(nutzerId);
        const token = await this.zugang.token(nutzerId, TELEGRAM_ALIAS);
        let bot = null;
        let botFehler: string | undefined;
        if (token) {
            try {
                bot = await TelegramBotApi.mit(token, this.zugang.fetch).getMe();
                await ablage.setzeBot(bot);
            } catch (err) {
                botFehler = err instanceof TelegramApiFehler ? err.code : 'telegram_nicht_erreichbar';
            }
        }
        const bindung = await ablage.bindung();
        const offen = bindung && bindung.ablauf > this.zugang.now() ? { ablauf: bindung.ablauf } : null;
        return antwort(200, {
            schluessel: token !== null,
            bot,
            ...(botFehler ? { botFehler } : {}),
            webhook: (await ablage.hook()) !== null,
            chats: await ablage.chats(),
            bindung: offen,
            keyPfad: TELEGRAM_KEY_PFAD,
        });
    }

    /** Neue hookId und neues Secret; erst nach `ok` von Telegram wird die alte Zuordnung ersetzt. */
    private async webhook(nutzerId: string): Promise<TelegramPluginAntwort> {
        const token = await this.zugang.token(nutzerId, TELEGRAM_ALIAS);
        if (!token) return fehler(409, 'kein_schluessel');
        const ablage = this.ablage(nutzerId);
        const verzeichnis = this.zugang.verzeichnis();
        if (!verzeichnis) return fehler(503, 'nicht_verfuegbar');
        const hookId = Geheimnis.zufall(24);
        const secret = Geheimnis.zufall(32);
        let api: TelegramBotApi;
        try {
            api = TelegramBotApi.mit(token, this.zugang.fetch);
            await api.setWebhook(`${this.zugang.basis()}/api/telegram/hook/${hookId}`, secret);
        } catch (err) {
            const code = err instanceof TelegramApiFehler ? err.code : 'telegram_nicht_erreichbar';
            this.zugang.log('warn', `[telegram] setWebhook gescheitert (${code})`);
            return apiFehler(err);
        }
        const alt = await ablage.hook();
        const echt = alt ? (await verzeichnis.finde(alt.hookId))?.nutzerId === nutzerId : false;
        if (alt && echt) {
            await verzeichnis.entferne(alt.hookId);
            this.empfang.vergiss(alt.hookId);
        }
        // Ohne eigene Zuordnung ist der Bereich neu: was dort vor der ersten Einrichtung lag, stammt nicht vom Plugin.
        if (!echt) await ablage.leere();
        await verzeichnis.trage(hookId, nutzerId, Geheimnis.hash(secret));
        this.empfang.kenne(hookId);
        await ablage.setzeHook({ hookId, seit: this.zugang.now() });
        try {
            await ablage.setzeBot(await api.getMe());
        } catch {
            // Botname ist nur Anzeige und Link — fehlt er, geht es ohne.
        }
        return antwort(200, { ok: true, webhook: true });
    }

    /** Neuer Bindungscode: gespeichert wird nur sein Hash; der Code selbst geht nur an den eigenen Nutzer. */
    private async code(nutzerId: string): Promise<TelegramPluginAntwort> {
        const ablage = this.ablage(nutzerId);
        if (!(await ablage.hook())) return fehler(409, 'kein_webhook');
        const code = Geheimnis.zufall(12);
        const ablauf = this.zugang.now() + TELEGRAM_CODE_GUELTIG_MS;
        await ablage.setzeBindung({ codeHash: Geheimnis.hash(code), ablauf });
        const bot = await ablage.bot();
        return antwort(200, {
            code,
            ablauf,
            befehl: `/start ${code}`,
            ...(bot?.benutzer ? { link: `https://t.me/${bot.benutzer}?start=${code}` } : {}),
        });
    }

    private async entferneChat(nutzerId: string, roh: string | undefined): Promise<TelegramPluginAntwort> {
        const id = TelegramChatId.aus(roh);
        if (!id) return fehler(400, 'chat_ungueltig');
        const entfernt = await this.ablage(nutzerId).entferneChat(id);
        return antwort(200, { ok: true, entfernt });
    }

    /** deleteWebhook (Fehler egal), Zuordnung weg, Speicher des Nutzers leer. */
    private async trenne(nutzerId: string): Promise<TelegramPluginAntwort> {
        const token = await this.zugang.token(nutzerId, TELEGRAM_ALIAS);
        if (token) {
            try {
                await TelegramBotApi.mit(token, this.zugang.fetch).deleteWebhook();
            } catch {
                // Trennen gelingt auch, wenn Telegram nicht antwortet: ohne Zuordnung weist der Webhook alles ab.
            }
        }
        await this.vergiss(nutzerId);
        return antwort(200, { ok: true });
    }

    /** Beim Start: die eingetragenen hookIds sind bekannt — eine gesperrte Telegram-Adresse stoppt ihre Zustellung nicht. */
    async start(): Promise<void> {
        const verzeichnis = this.zugang.verzeichnis();
        if (!verzeichnis) return;
        for (const hookId of await verzeichnis.hookIds(TELEGRAM_SPEICHER_LISTE_MAX)) this.empfang.kenne(hookId);
    }

    /** Zuordnung und Speicher des Nutzers loeschen (Trennen, Konto geloescht). */
    async vergiss(nutzerId: string): Promise<void> {
        const ablage = this.zugang.ablage(nutzerId);
        if (!ablage) return;
        const hook = await ablage.hook();
        if (hook) {
            await this.zugang.verzeichnis()?.entferne(hook.hookId);
            this.empfang.vergiss(hook.hookId);
        }
        await ablage.leere();
    }
}
