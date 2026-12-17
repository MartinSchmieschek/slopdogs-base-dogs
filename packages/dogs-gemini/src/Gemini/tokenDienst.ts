/**
 * =========================================================================
 *  TOKEN-DIENST — POST /api/gemini/token (angemeldet) und /api/gemini/token/besucher (anonym)
 * =========================================================================
 *
 * Reihenfolge: ohne Nutzer 401 → aelterer Server ohne `host.schluessel` 503 → Ratenlimit 429 (der Versuch kostet 1 Einheit,
 * auch ohne Key) → ohne Key 409 → Gewicht des Tokens nachbuchen, sonst 429 → Google. Vom Client wird nichts uebernommen
 * ausser der Kennel-ID (`{ kennel }`, feste Form, Kennel-Shell): Modell, Zeiten und Nutzungen sind fest.
 *
 * Kennel-Shell (Nira 6): mit `kennel` liest der Dienst auch `konto`, `erlaubnis` (beide nur in der Form `^[A-Za-z0-9_-]{16,64}$`) und
 * `ohneKarte` (nur `true`). Eine Konto-Marke prueft der Server gegen den echten Nutzer der Sitzung (`host.shellStartPruefen`) vor allem
 * anderen, auch vor dem Ratenlimit: passt sie nicht, `409 konto_gewechselt` (ein alter Tab eines anderen Kontos zahlt nie aus dessen
 * Kontingent). `ohneKarte` prueft er nach dem Ratenlimit (frisch: Erlaubnis-Schluessel, eigen und sicher): nicht mehr gedeckt, kein Host
 * oder ein Fehler, `409 karte_noetig`; die Shell zeigt dann die Karte. Mit `kennel` zieht
 * zuerst der eigene Key des Besuchers; hat er keinen, entscheidet der Server (`host.schluesselFuerKennel`), ob der freigegebene
 * Key des Kennel-Besitzers gilt — nie der Client. Der Besitzer-Key hat engere Ratenlimits (je Besucher und Kennel, je Kennel)
 * und das Tageslimit des Keys im Key-Store; sonst 409 `kein_key`.
 *
 * Laufzeit je Weg (B1, `konstanten.ts`): 30 Minuten nur fuer den eigenen Key ohne `kennel` oder im eigenen, sicheren Kennel
 * (`host.kennelEigenSicher` liefert `true`); 10 Minuten fuer den Besitzer-Key und fuer den eigenen Key im fremden oder nicht
 * sicheren Kennel, und wenn der Host die Frage nicht beantworten kann. Die Tageslimits zaehlen Einheiten zu 5 Minuten
 * (`geminiTokenGewicht`), die Minutenlimits Anfragen — das Tagesbudget in Minuten steigt mit der laengeren Laufzeit nicht.
 *
 * Was der Server dazu tut (core `PluginRoute`): Sitzungs-Route `anmeldung: 'pflicht'`, `nurSitzung` — ohne Nutzer 401,
 * fremde Origins 403 (Same-Origin-Schutz), `cache-control: no-store`. Das Plugin prueft den Nutzer trotzdem selbst.
 * Besucher-Route `frei`: nur fuer anonyme Besucher, nur mit `{ kennel }`, nur der Besitzer-Key.
 *
 * Der Key verlaesst den Server nie: er steht nur im Kopf der Anfrage an Google, in keiner Antwort, keinem Log und
 * keinem Speicher. Das Token geht nur in der Antwort an den, der es angefragt hat. Das Log kennt nur feste Codes.
 */

import {
    GEMINI_ALIAS,
    GEMINI_KENNEL_ID_RX,
    GEMINI_KEY_PFAD,
    GEMINI_MODELL,
    GEMINI_TOKEN_LEBENSDAUER_KURZ_MS,
    GEMINI_TOKEN_LEBENSDAUER_MS,
    GEMINI_TOKEN_PFAD,
} from './konstanten';
import { GeminiRatenlimit, geminiTokenGewicht, type GeminiRatenlimitBeleg } from './ratenlimit';
import { GeminiTokenPraeger, type GeminiPraegeFehler } from './tokenPraeger';
import type { GeminiPluginAnfrage, GeminiPluginAntwort, GeminiPluginHost, GeminiStartPruefung, GeminiStartUrteil } from './typen';

/** Form der Konto-Marke und des Erlaubnis-Schluessels der Kennel-Shell (wie SHELL_ERLAUBNIS_RX in dogs-shell). */
const SHELL_MARKE_RX = /^[A-Za-z0-9_-]{16,64}$/;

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
    readonly beleg: GeminiRatenlimitBeleg;
}

/** Der Key fuer ein Token und wie lange das Token gilt. */
interface KeyWahl {
    readonly key: string | null;
    readonly lebensdauerMs: number;
    /** Nur auf dem Besitzer-Weg: die Buchungen in den Besitzer-Eimern. */
    readonly besitzer?: readonly BesitzerBuchung[];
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

    /** Die Felder der Kennel-Shell, jedes nur in fester Form (sonst fehlt es). */
    private static pruefungAus(body: unknown): GeminiStartPruefung {
        const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
        const form = (wert: unknown): string | undefined => (typeof wert === 'string' && SHELL_MARKE_RX.test(wert) ? wert : undefined);
        const konto = form(b.konto);
        const erlaubnis = form(b.erlaubnis);
        return {
            ...(konto ? { konto } : {}),
            ...(erlaubnis ? { erlaubnis } : {}),
            ohneKarte: b.ohneKarte === true,
            faehigkeit: 'token:gemini',
        };
    }

    /**
     * Das Urteil des Servers fuer die Kennel-Shell. Ohne Host-Methode oder bei einem Fehler: ein Start ohne Karte gilt nie
     * (`karte_noetig`), eine reine Marken-Pruefung entfaellt (`ok`) — fail-safe fuer die Zustimmung, kein Abbau wegen eines Aussetzers.
     */
    private async startUrteil(kennel: string, nutzerId: string | null, pruefung: GeminiStartPruefung): Promise<GeminiStartUrteil> {
        const sonst: GeminiStartUrteil = pruefung.ohneKarte ? 'karte_noetig' : 'ok';
        if (typeof this.host.shellStartPruefen !== 'function') return sonst;
        try {
            const urteil = await this.host.shellStartPruefen(kennel, nutzerId, pruefung);
            return urteil === 'ok' || urteil === 'konto_gewechselt' ? urteil : 'karte_noetig';
        } catch {
            this.host.log('warn', '[gemini] token: shell_pruefung_unlesbar');
            return sonst;
        }
    }

    /**
     * Ratenlimit fuer den Besitzer-Key: je Besucher und Kennel, und je Kennel. N8: Pruefen und Buchen ohne `await` dazwischen
     * (gleichzeitige Anfragen sehen sich), darum wird VOR dem Abruf des Keys vorgebucht; ein Abruf, der keinen Besitzer-Key
     * ergibt, gibt die Buchung zurueck (`gibFrei`). Der Besitzer-Weg ist immer kurz: gebucht wird gleich mit dem Gewicht der kurzen
     * Laufzeit. Entweder die Abweisung oder die Buchungen.
     */
    private besitzerReserviere(nutzerId: string, kennel: string): GeminiPluginAntwort | BesitzerBuchung[] {
        const gewicht = geminiTokenGewicht(GEMINI_TOKEN_LEBENSDAUER_KURZ_MS);
        const eimer = this.eimer(nutzerId, kennel);
        for (const [limit, schluessel] of eimer) {
            const platz = limit.pruefe(schluessel, gewicht);
            if (!platz.erlaubt) return zuViel(platz);
        }
        return eimer.map(([limit, schluessel]) => ({ limit, schluessel, beleg: limit.buche(schluessel, gewicht) }));
    }

    private static gibFrei(buchungen: readonly BesitzerBuchung[]): void {
        for (const b of buchungen) b.limit.gibZurueck(b.schluessel, b.beleg);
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
        // Der Besucher-Eimer ist je `<nutzer>|<kennel>` geschluesselt: alle Eintraege dieses Nutzers.
        this.besitzerLimits?.besucher.vergissPraefix(`${nutzerId}|`);
    }

    private async praegeFuer(anfrage: GeminiPluginAnfrage, besucherRoute: boolean): Promise<GeminiPluginAntwort> {
        const kennel = GeminiTokenDienst.kennelAus(anfrage.body);
        // Die Besucher-Route (ohne Anmeldung) kennt nur den Besitzer-Key eines Kennels: nie einen eigenen Key, nie ohne Kennel.
        const nutzerId = besucherRoute ? null : anfrage.nutzerId;
        if (besucherRoute && kennel === null) return antwort(400, { fehler: 'kennel_fehlt' });
        // Kennel-Shell: die Konto-Marke gegen den echten Nutzer der Sitzung (auch auf der Besucher-Route), vor dem Ratenlimit.
        const pruefung = kennel !== null ? GeminiTokenDienst.pruefungAus(anfrage.body) : null;
        if (kennel !== null && pruefung?.konto !== undefined) {
            const urteil = await this.startUrteil(kennel, anfrage.nutzerId, { ...pruefung, ohneKarte: false });
            if (urteil === 'konto_gewechselt') return antwort(409, { fehler: urteil });
        }
        // Wer angemeldet ist, nimmt die Sitzungs-Route: dort zieht sein eigener Key zuerst. Die Besucher-Route ist fuer
        // Besucher ohne Sitzung, nie ein Umweg an dessen eigenem Key vorbei.
        if (besucherRoute && anfrage.nutzerId) return antwort(409, { fehler: 'nutze_token_route', keyPfad: GEMINI_TOKEN_PFAD });
        if (!besucherRoute && !nutzerId) return antwort(401, { fehler: 'anmeldung_noetig' });
        if (typeof this.host.schluessel !== 'function') return antwort(503, { fehler: 'nicht_verfuegbar' });

        // Ratenlimit: je angemeldeter Nutzer; ohne Anmeldung je Quelle der Anfrage (Adresse, vom Server bestimmt). Der Versuch
        // kostet 1 Einheit (auch ohne Key); das Gewicht des Tokens wird nachgebucht, sobald Key und Laufzeit feststehen.
        const limitSchluessel = nutzerId ?? `anonym:${anfrage.quelle ?? 'unbekannt'}`;
        const versuch = this.ratenlimit.zaehle(limitSchluessel);
        if (!versuch.erlaubt) return zuViel(versuch);
        // Start ohne Karte: deckt der Server ihn noch (frisch gerechnet)? Sonst zeigt die Shell die Karte.
        if (kennel !== null && pruefung?.ohneKarte) {
            const urteil = await this.startUrteil(kennel, anfrage.nutzerId, pruefung);
            if (urteil !== 'ok') return antwort(409, { fehler: urteil });
        }

        let wahl: KeyWahl | GeminiPluginAntwort;
        try {
            wahl = await this.waehleKey(kennel, nutzerId, limitSchluessel);
        } catch {
            this.host.log('warn', '[gemini] token: schluessel_unlesbar');
            return antwort(503, { fehler: 'nicht_verfuegbar' });
        }
        if (!('lebensdauerMs' in wahl)) return wahl;
        const { key, lebensdauerMs, besitzer } = wahl;
        if (!key) {
            return antwort(409, {
                fehler: kennel !== null ? 'kein_key' : 'kein_schluessel',
                hinweis: `Hinterlege deinen Gemini-API-Key unter dem Alias „${GEMINI_ALIAS}“ in der Key-Liste der Kontoseite.`,
                keyPfad: GEMINI_KEY_PFAD,
            });
        }

        // Das ganze Gewicht des Tokens (30 min = 6, 10 min = 2) im Tagesfenster; synchron gepruefte und gebuchte Nachbuchung (N8).
        // Reicht der Platz nicht, bleibt der Versuch gebucht, die Besitzer-Eimer werden frei (es gibt kein Token).
        const plus = geminiTokenGewicht(lebensdauerMs) - 1;
        const nach = this.ratenlimit.nachbuchen(limitSchluessel, versuch.beleg, plus);
        if (!nach.erlaubt) {
            if (besitzer) GeminiTokenDienst.gibFrei(besitzer);
            return zuViel(nach);
        }

        const praegung = await this.praeger.praege(key, anfrage.signal, lebensdauerMs);
        if (!praegung.ok) {
            // Kein Token, keine Token-Minuten: das Gewicht faellt auf den Versuch (1 Einheit) zurueck. Die Besitzer-Eimer behalten ihre
            // Buchung bewusst (konservativ: ein Fehlversuch mit dem Key des Besitzers kostet dort das volle Gewicht).
            this.ratenlimit.nachbuchen(limitSchluessel, versuch.beleg, -plus);
            const status = praegung.googleStatus;
            this.host.log('warn', `[gemini] token: ${praegung.fehler}${status === undefined ? '' : ` (${status})`}`);
            const json: Record<string, unknown> = { fehler: praegung.fehler };
            if (praegung.fehler === 'gemini_abgelehnt' && status !== undefined) json.status = status;
            return antwort(STATUS_FUER[praegung.fehler], json);
        }
        const ergebnis: GeminiTokenAntwort = { token: praegung.token, ablauf: praegung.ablauf, modell: GEMINI_MODELL };
        return antwort(200, ergebnis);
    }

    /**
     * Wessen Key zieht, und wie lange das Token gilt. Kennel-Shell: mit `kennel` im Body entscheidet der Server — der eigene Key
     * des Besuchers zuerst (lang nur im eigenen, sicheren Kennel), sonst der Besucher-Key des Besitzers (freigegeben, mit
     * Tageslimit des Keys, immer kurz); nie der Client. Ohne `kennel` der eigene Key, lang. Wirft, wenn der Host den Key nicht
     * lesen kann; sonst die Wahl oder eine fertige Abweisung.
     */
    private async waehleKey(
        kennel: string | null,
        nutzerId: string | null,
        limitSchluessel: string,
    ): Promise<KeyWahl | GeminiPluginAntwort> {
        if (kennel === null) {
            return {
                key: (await this.host.schluessel?.(nutzerId as string, GEMINI_ALIAS)) ?? null,
                lebensdauerMs: GEMINI_TOKEN_LEBENSDAUER_MS,
            };
        }
        if (typeof this.host.schluesselFuerKennel !== 'function') return antwort(503, { fehler: 'nicht_verfuegbar' });
        if (nutzerId) {
            const eigener = await this.host.schluessel?.(nutzerId, GEMINI_ALIAS);
            if (eigener) return { key: eigener, lebensdauerMs: await this.lebensdauerEigenerKey(kennel, nutzerId) };
        }
        const reserviert = this.besitzerReserviere(limitSchluessel, kennel);
        if (!Array.isArray(reserviert)) return reserviert;
        let behalten = false;
        try {
            const gefunden = await this.host.schluesselFuerKennel(kennel, nutzerId);
            if (gefunden && 'grund' in gefunden) {
                if (gefunden.grund === 'besucher_limit_erreicht') return antwort(429, { fehler: 'besucher_limit_erreicht' });
                return { key: null, lebensdauerMs: GEMINI_TOKEN_LEBENSDAUER_KURZ_MS };
            }
            const key = gefunden?.wert ?? null;
            // Die Buchung bleibt nur, wenn der Besitzer-Key wirklich gezogen hat (kein Kennel ohne token:gemini, kein Limit-Treffer).
            behalten = key !== null;
            return { key, lebensdauerMs: GEMINI_TOKEN_LEBENSDAUER_KURZ_MS, besitzer: reserviert };
        } finally {
            if (!behalten) GeminiTokenDienst.gibFrei(reserviert);
        }
    }

    /** Eigener Key im Kennel: lang nur, wenn der Host den Kennel ausdruecklich `true` als eigen und sicher meldet; sonst kurz (fail-safe). */
    private async lebensdauerEigenerKey(kennel: string, nutzerId: string): Promise<number> {
        if (typeof this.host.kennelEigenSicher !== 'function') return GEMINI_TOKEN_LEBENSDAUER_KURZ_MS;
        try {
            return (await this.host.kennelEigenSicher(kennel, nutzerId)) === true
                ? GEMINI_TOKEN_LEBENSDAUER_MS
                : GEMINI_TOKEN_LEBENSDAUER_KURZ_MS;
        } catch {
            // Kein Fehlertext ins Log; die Antwort bleibt ein Token, nur kurz.
            this.host.log('warn', '[gemini] token: eigen_sicher_unlesbar');
            return GEMINI_TOKEN_LEBENSDAUER_KURZ_MS;
        }
    }
}

function antwort(status: number, json: unknown, kopf: Record<string, string> = {}): GeminiPluginAntwort {
    return { status, json, kopf: { ...NO_STORE, ...kopf } };
}

/** 429 `ratenlimit` mit der Wartezeit eines abgelehnten Eimers. */
function zuViel(platz: { readonly wartenSekunden: number }): GeminiPluginAntwort {
    return antwort(429, { fehler: 'ratenlimit' }, { 'retry-after': String(platz.wartenSekunden) });
}
