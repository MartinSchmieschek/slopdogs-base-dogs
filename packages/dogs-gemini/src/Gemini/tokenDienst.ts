/**
 * =========================================================================
 *  TOKEN-DIENST — POST /api/gemini/token fuer den angemeldeten Nutzer
 * =========================================================================
 *
 * Reihenfolge: ohne Nutzer 401 → aelterer Server ohne `host.schluessel` 503 → Ratenlimit 429 → ohne eigenen Key 409
 * → Google. Vom Client wird nichts uebernommen (der Body wird nicht gelesen): Modell, Zeiten und Nutzungen sind fest.
 *
 * Was der Server dazu tut (core `PluginRoute`, `anmeldung: 'pflicht'`): ohne Nutzer 401, fremde Origins 403
 * (Same-Origin-Schutz), `cache-control: no-store`. Das Plugin prueft den Nutzer trotzdem selbst.
 *
 * Der Key verlaesst den Server nie: er steht nur im Kopf der Anfrage an Google, in keiner Antwort, keinem Log und
 * keinem Speicher. Das Token geht nur in der Antwort an den Nutzer, dem der Key gehoert. Das Log kennt nur feste Codes.
 */

import { GEMINI_ALIAS, GEMINI_KEY_PFAD, GEMINI_MODELL } from './konstanten';
import { GeminiRatenlimit } from './ratenlimit';
import { GeminiTokenPraeger, type GeminiPraegeFehler } from './tokenPraeger';
import type { GeminiPluginAnfrage, GeminiPluginAntwort, GeminiPluginHost } from './typen';

const NO_STORE = { 'cache-control': 'no-store' } as const;

/** HTTP-Status an den Client je Fehler beim Praegen. */
const STATUS_FUER: Record<GeminiPraegeFehler, number> = {
    gemini_abgelehnt: 502,
    gemini_kontingent: 429,
    gemini_nicht_erreichbar: 502,
    gemini_antwort_ungueltig: 502,
};

/** Was der Client bei Erfolg bekommt — und nichts sonst. */
export interface GeminiTokenAntwort {
    readonly token: string;
    /** RFC 3339 (UTC): bis dahin gilt das Token. */
    readonly ablauf: string;
    readonly modell: typeof GEMINI_MODELL;
}

export class GeminiTokenDienst {
    constructor(
        private readonly host: GeminiPluginHost,
        readonly ratenlimit: GeminiRatenlimit,
        private readonly praeger: GeminiTokenPraeger,
    ) {}

    /** Die Route; wirft nie. */
    async behandle(anfrage: GeminiPluginAnfrage): Promise<GeminiPluginAntwort> {
        try {
            return await this.praegeFuer(anfrage);
        } catch {
            // Kein Fehlertext ins Log: er koennte aus einem Aufruf mit dem Key stammen.
            this.host.log('warn', '[gemini] token: interner_fehler');
            return antwort(500, { fehler: 'interner_fehler' });
        }
    }

    /** Konto geloescht. */
    vergissNutzer(nutzerId: string): void {
        this.ratenlimit.vergiss(nutzerId);
    }

    private async praegeFuer(anfrage: GeminiPluginAnfrage): Promise<GeminiPluginAntwort> {
        const nutzerId = anfrage.nutzerId;
        if (!nutzerId) return antwort(401, { fehler: 'anmeldung_noetig' });
        if (typeof this.host.schluessel !== 'function') return antwort(503, { fehler: 'nicht_verfuegbar' });

        const platz = this.ratenlimit.zaehle(nutzerId);
        if (!platz.erlaubt) return antwort(429, { fehler: 'ratenlimit' }, { 'retry-after': String(platz.wartenSekunden) });

        let key: string | null;
        try {
            key = await this.host.schluessel(nutzerId, GEMINI_ALIAS);
        } catch {
            this.host.log('warn', '[gemini] token: schluessel_unlesbar');
            return antwort(503, { fehler: 'nicht_verfuegbar' });
        }
        if (!key) {
            return antwort(409, {
                fehler: 'kein_schluessel',
                hinweis: `Hinterlege deinen Gemini-API-Key unter dem Alias „${GEMINI_ALIAS}“ in der Key-Liste der Kontoseite.`,
                keyPfad: GEMINI_KEY_PFAD,
            });
        }

        const praegung = await this.praeger.praege(key, anfrage.signal);
        if (!praegung.ok) {
            const status = praegung.googleStatus;
            this.host.log('warn', `[gemini] token: ${praegung.fehler}${status === undefined ? '' : ` (${status})`}`);
            const json: Record<string, unknown> = { fehler: praegung.fehler };
            if (praegung.fehler === 'gemini_abgelehnt' && status !== undefined) json.status = status;
            return antwort(STATUS_FUER[praegung.fehler], json);
        }
        const ergebnis: GeminiTokenAntwort = { token: praegung.token, ablauf: praegung.ablauf, modell: GEMINI_MODELL };
        return antwort(200, ergebnis);
    }
}

function antwort(status: number, json: unknown, kopf: Record<string, string> = {}): GeminiPluginAntwort {
    return { status, json, kopf: { ...NO_STORE, ...kopf } };
}
