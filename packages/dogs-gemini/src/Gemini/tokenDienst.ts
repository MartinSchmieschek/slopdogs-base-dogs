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
 * Besitzer im eigenen, sicheren Kennel (eigener Key, `host.kennelEigenSicher` liefert `true`): nicht das Nutzer-Limit, nur das
 * Minutenfenster `GEMINI_EIGEN_SICHER_LIMIT` und seine Notbremse (`notbremse.ts`, von ihm eingestellt) — er traegt sein eigenes
 * Google-Kontingent. Minutenfenster und Notbremse zaehlen jede angemeldete Anfrage mit `kennel`, BEVOR der Server nach Key und Kennel
 * gefragt wird (das drosselt die Abfragen fuer alle); wer danach nicht Besitzer mit eigenem Key im sicheren Kennel ist, nimmt den
 * bisherigen Weg mit unveraenderten Limits. Jede 429-Antwort sagt in `bremse`, wer gebremst hat (`slopdogs_minute`, `slopdogs_tag`,
 * `notbremse`, `besitzer_limit`, `google`), und, wo bekannt, `wartenSekunden` (gleich `retry-after`); `fehler` bleibt wie bisher
 * (`ratenlimit`, `besucher_limit_erreicht`, `gemini_kontingent`). Die Notbremse nennt dazu ihre `grenze` und, wenn sie nur per Knopf
 * entriegelt, keine Wartezeit.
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
    GEMINI_EIGEN_SICHER_LIMIT,
    GEMINI_KENNEL_ID_RX,
    GEMINI_KEY_PFAD,
    GEMINI_MODELL,
    GEMINI_NOTBREMSE_EINSTELLEN_PFAD,
    GEMINI_NOTBREMSE_ENTRIEGELN_PFAD,
    GEMINI_TOKEN_LEBENSDAUER_KURZ_MS,
    GEMINI_TOKEN_LEBENSDAUER_MS,
    GEMINI_TOKEN_PFAD,
} from './konstanten';
import { GeminiNotbremse, type GeminiNotbremseSperre } from './notbremse';
import { GeminiRatenlimit, geminiTokenGewicht, type GeminiRatenlimitAblehnung, type GeminiRatenlimitBeleg } from './ratenlimit';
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

/**
 * Wer gebremst hat — Feld `bremse` jeder 429-Antwort: das Minuten- oder Tagesfenster von SlopDogs je Nutzer bzw. Quelle, die vom Nutzer
 * eingestellte Notbremse, ein Limit auf dem Key des Kennel-Besitzers (seine Eimer je Besucher und Kennel, je Kennel, und sein Tageslimit
 * fuer Besucher) oder Google selbst.
 */
export type GeminiBremse = 'slopdogs_minute' | 'slopdogs_tag' | 'notbremse' | 'besitzer_limit' | 'google';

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
        /** Je angemeldetem Nutzer mit `kennel`: Minutenfenster vor den Fragen an den Server (im eigenen, sicheren Kennel mit der Notbremse das ganze Limit). */
        private readonly eigenSicherLimit: GeminiRatenlimit = new GeminiRatenlimit(() => host.now(), GEMINI_EIGEN_SICHER_LIMIT),
        /** Die Notbremse je Nutzer (Tag, eingestellt vom Nutzer); dieselbe Instanz traegt ihre Routen. */
        readonly notbremse: GeminiNotbremse = new GeminiNotbremse(host),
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
            if (!platz.erlaubt) return zuViel(platz, 'besitzer_limit');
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
        this.eigenSicherLimit.vergiss(nutzerId);
        this.notbremse.vergiss(nutzerId);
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

        // Ratenlimit: je angemeldeter Nutzer; ohne Anmeldung je Quelle der Anfrage (Adresse, vom Server bestimmt).
        const limitSchluessel = nutzerId ?? `anonym:${anfrage.quelle ?? 'unbekannt'}`;
        // Angemeldet mit Kennel: erst das Minutenfenster (Lastschutz fuer die Fragen an den Server), dann eigener Key und Kennel vom
        // Server. Nur der Besitzer mit eigenem Key im eigenen, sicheren Kennel (Heim-Weg) zaehlt in seiner Notbremse und hat damit sein
        // ganzes Limit; alle anderen gehen den bisherigen Weg ins Nutzer-Limit — ein fremder Kennel beruehrt die Notbremse nie (C1).
        let eigenerKey: string | null = null;
        if (kennel !== null && nutzerId !== null) {
            // Voll: das Fenster meldet sich selbst (`slopdogs_minute`), auch wenn das Nutzer-Limit dahinter voll ist.
            const vorab = this.eigenSicherLimit.zaehle(nutzerId);
            if (!vorab.erlaubt) return zuViel(vorab);
            try {
                // Ein leerer Key gilt als keiner (wie vorher): dann zieht ersatzweise der Besitzer-Key.
                eigenerKey = (await this.host.schluessel(nutzerId, GEMINI_ALIAS)) || null;
            } catch {
                this.host.log('warn', '[gemini] token: schluessel_unlesbar');
                return antwort(503, { fehler: 'nicht_verfuegbar' });
            }
            if (eigenerKey !== null && (await this.istEigenSicher(kennel, nutzerId))) {
                // Notbremse: 1 Einheit je Anfrage auf dem Heim-Weg, das Gewicht des Tokens kommt unten dazu.
                const einstellung = await this.notbremse.einstellung(nutzerId);
                const bremse = this.notbremse.zaehle(nutzerId, einstellung);
                if (!bremse.erlaubt) return notbremseZieht(bremse);
                const karte = await this.karteNoetig(kennel, anfrage.nutzerId, pruefung);
                if (karte) return karte;
                // Notbremse: das ganze Gewicht des langen Tokens (synchron nachgebucht, N8); ohne Token faellt es auf 1 zurueck.
                const plus = geminiTokenGewicht(GEMINI_TOKEN_LEBENSDAUER_MS) - 1;
                const nach = this.notbremse.nachbuchen(nutzerId, einstellung, bremse.beleg, plus);
                if (!nach.erlaubt) return notbremseZieht(nach);
                return this.praegeAntwort(eigenerKey, anfrage.signal, GEMINI_TOKEN_LEBENSDAUER_MS, () => {
                    this.notbremse.nachbuchen(nutzerId, einstellung, bremse.beleg, -plus);
                });
            }
        }

        // Der Versuch kostet 1 Einheit (auch ohne Key); das Gewicht des Tokens wird nachgebucht, sobald Key und Laufzeit feststehen.
        const versuch = this.ratenlimit.zaehle(limitSchluessel);
        if (!versuch.erlaubt) return zuViel(versuch);
        const karte = await this.karteNoetig(kennel, anfrage.nutzerId, pruefung);
        if (karte) return karte;

        let wahl: KeyWahl | GeminiPluginAntwort;
        try {
            wahl = await this.waehleKey(kennel, nutzerId, limitSchluessel, eigenerKey);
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
        // Kein Token, keine Token-Minuten: das Gewicht faellt auf den Versuch (1 Einheit) zurueck. Die Besitzer-Eimer behalten ihre
        // Buchung bewusst (konservativ: ein Fehlversuch mit dem Key des Besitzers kostet dort das volle Gewicht).
        return this.praegeAntwort(key, anfrage.signal, lebensdauerMs, () =>
            this.ratenlimit.nachbuchen(limitSchluessel, versuch.beleg, -plus),
        );
    }

    /** Start ohne Karte: deckt der Server ihn noch (frisch gerechnet)? Sonst `409 karte_noetig`, und die Shell zeigt die Karte. */
    private async karteNoetig(
        kennel: string | null,
        nutzerId: string | null,
        pruefung: GeminiStartPruefung | null,
    ): Promise<GeminiPluginAntwort | null> {
        if (kennel === null || !pruefung?.ohneKarte) return null;
        const urteil = await this.startUrteil(kennel, nutzerId, pruefung);
        return urteil === 'ok' ? null : antwort(409, { fehler: urteil });
    }

    /** Praegt bei Google und baut die Antwort; `beiFehler` laeuft, wenn es kein Token gibt. */
    private async praegeAntwort(
        key: string,
        signal: AbortSignal,
        lebensdauerMs: number,
        beiFehler?: () => void,
    ): Promise<GeminiPluginAntwort> {
        const praegung = await this.praeger.praege(key, signal, lebensdauerMs);
        if (praegung.ok) {
            const ergebnis: GeminiTokenAntwort = { token: praegung.token, ablauf: praegung.ablauf, modell: GEMINI_MODELL };
            return antwort(200, ergebnis);
        }
        beiFehler?.();
        const status = praegung.googleStatus;
        this.host.log('warn', `[gemini] token: ${praegung.fehler}${status === undefined ? '' : ` (${status})`}`);
        const json: Record<string, unknown> = { fehler: praegung.fehler };
        if (praegung.fehler === 'gemini_abgelehnt' && status !== undefined) json.status = status;
        if (praegung.fehler === 'gemini_kontingent') json.bremse = 'google' satisfies GeminiBremse;
        return antwort(STATUS_FUER[praegung.fehler], json);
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
        eigenerKey: string | null,
    ): Promise<KeyWahl | GeminiPluginAntwort> {
        if (kennel === null) {
            return {
                key: (await this.host.schluessel?.(nutzerId as string, GEMINI_ALIAS)) ?? null,
                lebensdauerMs: GEMINI_TOKEN_LEBENSDAUER_MS,
            };
        }
        if (typeof this.host.schluesselFuerKennel !== 'function') return antwort(503, { fehler: 'nicht_verfuegbar' });
        // Der eigene Key steht schon fest (vor dem Ratenlimit gefragt); hier nie im eigenen, sicheren Kennel, also kurz.
        if (eigenerKey !== null) return { key: eigenerKey, lebensdauerMs: GEMINI_TOKEN_LEBENSDAUER_KURZ_MS };
        const reserviert = this.besitzerReserviere(limitSchluessel, kennel);
        if (!Array.isArray(reserviert)) return reserviert;
        let behalten = false;
        try {
            const gefunden = await this.host.schluesselFuerKennel(kennel, nutzerId);
            if (gefunden && 'grund' in gefunden) {
                if (gefunden.grund === 'besucher_limit_erreicht') {
                    return antwort(429, { fehler: 'besucher_limit_erreicht', bremse: 'besitzer_limit' satisfies GeminiBremse });
                }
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

    /**
     * Eigen und sicher (lange Laufzeit, eigener Eimer statt Nutzer-Limit) nur, wenn der Host den Kennel ausdruecklich `true` meldet; fehlt die Methode,
     * wirft sie oder liefert sie etwas anderes: nein (fail-safe).
     */
    private async istEigenSicher(kennel: string, nutzerId: string): Promise<boolean> {
        if (typeof this.host.kennelEigenSicher !== 'function') return false;
        try {
            return (await this.host.kennelEigenSicher(kennel, nutzerId)) === true;
        } catch {
            // Kein Fehlertext ins Log; die Antwort bleibt ein Token, nur kurz und mit dem Nutzer-Limit.
            this.host.log('warn', '[gemini] token: eigen_sicher_unlesbar');
            return false;
        }
    }
}

function antwort(status: number, json: unknown, kopf: Record<string, string> = {}): GeminiPluginAntwort {
    return { status, json, kopf: { ...NO_STORE, ...kopf } };
}

/** 429 `ratenlimit` mit der Wartezeit eines abgelehnten Eimers; `bremse` nach dessen Fenster, sofern nicht vorgegeben. */
function zuViel(
    platz: GeminiRatenlimitAblehnung,
    bremse: GeminiBremse = platz.fenster === 'tag' ? 'slopdogs_tag' : 'slopdogs_minute',
): GeminiPluginAntwort {
    return antwort(
        429,
        { fehler: 'ratenlimit', bremse, wartenSekunden: platz.wartenSekunden },
        { 'retry-after': String(platz.wartenSekunden) },
    );
}

/**
 * 429 der Notbremse (nur auf dem Heim-Weg, also an den eigenen, sicheren Kennel): wer (`notbremse`), ihre Grenze, wann sie sich selbst
 * entriegelt (ohne Wartezeit: nur per Knopf), und wo man sie loest.
 */
function notbremseZieht(sperre: GeminiNotbremseSperre): GeminiPluginAntwort {
    const w = sperre.wartenSekunden;
    return antwort(
        429,
        {
            fehler: 'ratenlimit',
            bremse: 'notbremse' satisfies GeminiBremse,
            grenze: sperre.grenze,
            ...(w !== null ? { wartenSekunden: w } : {}),
            entriegelnPfad: GEMINI_NOTBREMSE_ENTRIEGELN_PFAD,
            einstellenPfad: GEMINI_NOTBREMSE_EINSTELLEN_PFAD,
        },
        w !== null ? { 'retry-after': String(w) } : {},
    );
}
