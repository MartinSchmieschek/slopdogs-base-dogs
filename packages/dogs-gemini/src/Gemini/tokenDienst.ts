/**
 * =========================================================================
 *  TOKEN-DIENST — POST /api/gemini/token fuer den angemeldeten Nutzer
 * =========================================================================
 *
 * Reihenfolge: ohne Nutzer 401 → aelterer Server ohne `host.schluessel` 503 → Ratenlimit 429 → ohne eigenen Key 409
 * → Google. Vom Client wird nichts uebernommen ausser der Kennel-ID (`{ kennel }`, feste Form, Kennel-Shell): Modell, Zeiten und
 * Nutzungen sind fest. Mit `kennel` zieht zuerst der eigene Key des Besuchers; hat er keinen, entscheidet der Server (`host.schluesselFuerKennel`),
 * ob der freigegebene Key des Kennel-Besitzers gilt — nie der Client. Der Besitzer-Key hat engere Ratenlimits (je Besucher und Kennel,
 * je Kennel) und das Tageslimit des Keys im Key-Store; sonst 409 `kein_key`.
 *
 * Was der Server dazu tut (core `PluginRoute`, `anmeldung: 'pflicht'`): ohne Nutzer 401, fremde Origins 403
 * (Same-Origin-Schutz), `cache-control: no-store`. Das Plugin prueft den Nutzer trotzdem selbst.
 *
 * Der Key verlaesst den Server nie: er steht nur im Kopf der Anfrage an Google, in keiner Antwort, keinem Log und
 * keinem Speicher. Das Token geht nur in der Antwort an den Nutzer, dem der Key gehoert. Das Log kennt nur feste Codes.
 */

import { GEMINI_ALIAS, GEMINI_KENNEL_ID_RX, GEMINI_KEY_PFAD, GEMINI_MODELL, GEMINI_TOKEN_PFAD } from './konstanten';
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

interface BesitzerBuchung {
    readonly limit: GeminiRatenlimit;
    readonly schluessel: string;
    readonly zeitpunkt: number;
}

export class GeminiTokenDienst {
    constructor(
        private readonly host: GeminiPluginHost,
        readonly ratenlimit: GeminiRatenlimit,
        private readonly praeger: GeminiTokenPraeger,
        /** Fuer den Besitzer-Key: je Besucher und Kennel, und je Kennel. Ohne: kein Besitzer-Key. */
        private readonly besitzerLimits?: { readonly besucher: GeminiRatenlimit; readonly kennel: GeminiRatenlimit },
    ) {}

    /** Die Route; wirft nie. */
    async behandle(anfrage: GeminiPluginAnfrage, besucherRoute = false): Promise<GeminiPluginAntwort> {
        try {
            return await this.praegeFuer(anfrage, besucherRoute);
        } catch {
            // Kein Fehlertext ins Log: er koennte aus einem Aufruf mit dem Key stammen.
            this.host.log('warn', '[gemini] token: interner_fehler');
            return antwort(500, { fehler: 'interner_fehler' });
        }
    }

    /** Die Kennel-ID aus dem Body, nur in der festen Form; sonst null (der Body wird sonst nie gelesen). */
    private static kennelAus(body: unknown): string | null {
        const wert = body && typeof body === 'object' ? (body as { kennel?: unknown }).kennel : undefined;
        return typeof wert === 'string' && GEMINI_KENNEL_ID_RX.test(wert) ? wert : null;
    }

    /**
     * Ratenlimit fuer den Besitzer-Key: je Besucher und Kennel, und je Kennel. N8: Pruefen und Buchen ohne `await` dazwischen
     * (gleichzeitige Anfragen sehen sich), darum wird VOR dem Abruf des Keys vorgebucht; ein Abruf, der keinen Besitzer-Key
     * ergibt, gibt die Buchung zurueck (`gibFrei`). Entweder die Abweisung oder die Buchungen.
     */
    private besitzerReserviere(nutzerId: string, kennel: string): GeminiPluginAntwort | BesitzerBuchung[] {
        const eimer = this.eimer(nutzerId, kennel);
        for (const [limit, schluessel] of eimer) {
            const platz = limit.pruefe(schluessel);
            if (!platz.erlaubt) return antwort(429, { fehler: 'ratenlimit' }, { 'retry-after': String(platz.wartenSekunden) });
        }
        return eimer.map(([limit, schluessel]) => ({ limit, schluessel, zeitpunkt: limit.buche(schluessel) }));
    }

    private static gibFrei(buchungen: readonly BesitzerBuchung[]): void {
        for (const b of buchungen) b.limit.gibZurueck(b.schluessel, b.zeitpunkt);
    }

    private eimer(nutzerId: string, kennel: string): [GeminiRatenlimit, string][] {
        const l = this.besitzerLimits;
        return l
            ? [
                  [l.besucher, `${nutzerId}|${kennel}`],
                  [l.kennel, kennel],
              ]
            : [];
    }

    /** Konto geloescht. */
    vergissNutzer(nutzerId: string): void {
        this.ratenlimit.vergiss(nutzerId);
        this.besitzerLimits?.besucher.vergiss(nutzerId);
    }

    private async praegeFuer(anfrage: GeminiPluginAnfrage, besucherRoute: boolean): Promise<GeminiPluginAntwort> {
        const kennel = GeminiTokenDienst.kennelAus(anfrage.body);
        // Die Besucher-Route (ohne Anmeldung) kennt nur den Besitzer-Key eines Kennels: nie einen eigenen Key, nie ohne Kennel.
        const nutzerId = besucherRoute ? null : anfrage.nutzerId;
        if (besucherRoute && kennel === null) return antwort(400, { fehler: 'kennel_fehlt' });
        // Wer angemeldet ist, nimmt die Sitzungs-Route: dort zieht sein eigener Key zuerst. Die Besucher-Route ist fuer
        // Besucher ohne Sitzung, nie ein Umweg an dessen eigenem Key vorbei.
        if (besucherRoute && anfrage.nutzerId) return antwort(409, { fehler: 'nutze_token_route', keyPfad: GEMINI_TOKEN_PFAD });
        if (!besucherRoute && !nutzerId) return antwort(401, { fehler: 'anmeldung_noetig' });
        if (typeof this.host.schluessel !== 'function') return antwort(503, { fehler: 'nicht_verfuegbar' });

        // Ratenlimit: je angemeldeter Nutzer; ohne Anmeldung je Quelle der Anfrage (Adresse, vom Server bestimmt).
        const limitSchluessel = nutzerId ?? `anonym:${anfrage.quelle ?? 'unbekannt'}`;
        const platz = this.ratenlimit.zaehle(limitSchluessel);
        if (!platz.erlaubt) return antwort(429, { fehler: 'ratenlimit' }, { 'retry-after': String(platz.wartenSekunden) });

        // Kennel-Shell: mit `kennel` im Body entscheidet der Server, wessen Key zieht — der eigene des Besuchers zuerst, sonst der
        // Besucher-Key des Besitzers (freigegeben, mit Tageslimit des Keys); nie der Client.
        let key: string | null = null;
        try {
            if (kennel !== null) {
                if (typeof this.host.schluesselFuerKennel !== 'function') return antwort(503, { fehler: 'nicht_verfuegbar' });
                if (nutzerId) key = await this.host.schluessel(nutzerId, GEMINI_ALIAS);
                if (!key) {
                    const reserviert = this.besitzerReserviere(limitSchluessel, kennel);
                    if (!Array.isArray(reserviert)) return reserviert;
                    let behalten = false;
                    try {
                        const gefunden = await this.host.schluesselFuerKennel(kennel, nutzerId);
                        if (gefunden && 'grund' in gefunden) {
                            if (gefunden.grund === 'besucher_limit_erreicht') return antwort(429, { fehler: 'besucher_limit_erreicht' });
                        } else {
                            key = gefunden?.wert ?? null;
                            // Die Buchung bleibt nur, wenn der Besitzer-Key wirklich gezogen hat (kein Kennel ohne token:gemini, kein Limit-Treffer).
                            behalten = key !== null;
                        }
                    } finally {
                        if (!behalten) GeminiTokenDienst.gibFrei(reserviert);
                    }
                }
            } else key = await this.host.schluessel(nutzerId as string, GEMINI_ALIAS);
        } catch {
            this.host.log('warn', '[gemini] token: schluessel_unlesbar');
            return antwort(503, { fehler: 'nicht_verfuegbar' });
        }
        if (!key) {
            return antwort(409, {
                fehler: kennel !== null ? 'kein_key' : 'kein_schluessel',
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
