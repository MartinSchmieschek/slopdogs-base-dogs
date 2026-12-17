/**
 * =========================================================================
 *  TOKEN-PRAEGER — ein Ephemeral Token fuer die Gemini Live API aus einem Key
 * =========================================================================
 *
 * Eine Anfrage, genau nach der Doku (Live API „Ephemeral tokens“, API-Referenz `auth_tokens.create`):
 *
 *   POST https://generativelanguage.googleapis.com/v1beta/auth_tokens
 *   x-goog-api-key: <Key>            content-type: application/json
 *   { "uses": 1, "expireTime": <jetzt + Lebensdauer>, "newSessionExpireTime": <jetzt + 1 min>,
 *     "bidiGenerateContentSetup": { "model": "models/gemini-4-live" }, "fieldMask": "model" }
 *
 * Die Lebensdauer waehlt der Token-Dienst je Weg (B1): 30 Minuten fuer den eigenen Key im eigenen, sicheren Kennel oder ohne
 * Kennel, sonst 10 Minuten (`GEMINI_TOKEN_LEBENSDAUER_KURZ_MS`). Wiederverbinden mit demselben Token geht bis `expireTime`; eine
 * neue Sitzung muss binnen einer Minute beginnen, `uses` bleibt 1.
 *
 * `fieldMask` sperrt nur das Modell: laut Referenz ueberschreiben bei nicht leerer Maske genau die genannten Felder aus
 * `bidiGenerateContentSetup` das Setup der Verbindung; ohne Maske gaelte allein das Setup des Tokens. So bestimmt die
 * Seite Systemanweisung, Sprache, Werkzeuge und Transkription, das Modell bleibt fest.
 *
 * Das Token steht in der Antwort unter `name`. Fest sind Modell, Sitzungsstart, Nutzungen; die Lebensdauer kommt nur vom Dienst,
 * nie vom Client. Ohne Umleitungen, mit
 * Frist. Der Key steht nur im Kopf der Anfrage, nie in der URL. Von einer Fehlerantwort liest der Praeger nichts
 * (sie koennte den Key spiegeln) — nur den Status; zurueck kommen feste Codes.
 */

import {
    GEMINI_ANFRAGE_TIMEOUT_MS,
    GEMINI_ANTWORT_MAX_ZEICHEN,
    GEMINI_MODELL_PFAD,
    GEMINI_SITZUNGSSTART_MS,
    GEMINI_TOKEN_LEBENSDAUER_MS,
    GEMINI_TOKEN_MAX_ZEICHEN,
    GEMINI_TOKEN_FELDMASKE,
    GEMINI_TOKEN_NUTZUNGEN,
    GEMINI_TOKEN_URL,
} from './konstanten';

/** Feste Fehler-Codes des Praegens; nie Text von Google. */
export type GeminiPraegeFehler = 'gemini_abgelehnt' | 'gemini_kontingent' | 'gemini_nicht_erreichbar' | 'gemini_antwort_ungueltig';

/** Ergebnis: das Token mit dem Ablauf, den der Praeger gesendet hat, oder ein fester Code (mit HTTP-Status von Google). */
export type GeminiPraegung =
    | { readonly ok: true; readonly token: string; readonly ablauf: string }
    | { readonly ok: false; readonly fehler: GeminiPraegeFehler; readonly googleStatus?: number };

/** Der Body an `auth_tokens` — ungewickelt auf oberster Ebene. */
export interface GeminiTokenAnfrage {
    readonly uses: number;
    readonly expireTime: string;
    readonly newSessionExpireTime: string;
    readonly bidiGenerateContentSetup: { readonly model: string };
    readonly fieldMask: string;
}

export class GeminiTokenPraeger {
    constructor(
        /** Wie `fetch`; der Host bleibt Empfaenger des Aufrufs (kein losgeloestes `host.fetch`). */
        private readonly abrufen: (url: string, init: RequestInit) => Promise<Response>,
        private readonly jetzt: () => number,
        private readonly timeoutMs: number = GEMINI_ANFRAGE_TIMEOUT_MS,
    ) {}

    /** Der Body fuer einen Zeitpunkt und eine Lebensdauer (RFC 3339, UTC). */
    static anfrage(jetztMs: number, lebensdauerMs: number = GEMINI_TOKEN_LEBENSDAUER_MS): GeminiTokenAnfrage {
        return {
            uses: GEMINI_TOKEN_NUTZUNGEN,
            expireTime: new Date(jetztMs + lebensdauerMs).toISOString(),
            newSessionExpireTime: new Date(jetztMs + GEMINI_SITZUNGSSTART_MS).toISOString(),
            bidiGenerateContentSetup: { model: GEMINI_MODELL_PFAD },
            fieldMask: GEMINI_TOKEN_FELDMASKE,
        };
    }

    /** Ein gueltiges Token: Text, 1..2048 Zeichen, keine Steuerzeichen. */
    static istToken(wert: unknown): wert is string {
        return typeof wert === 'string' && wert.length > 0 && wert.length <= GEMINI_TOKEN_MAX_ZEICHEN && !/\p{Cc}/u.test(wert);
    }

    /**
     * Praegt ein Token mit diesem Key und dieser Lebensdauer (`ablauf` der Antwort spiegelt sie). Wirft nie; bricht ab, wenn
     * `abbruch` feuert oder die Frist ablaeuft.
     */
    async praege(key: string, abbruch?: AbortSignal, lebensdauerMs: number = GEMINI_TOKEN_LEBENSDAUER_MS): Promise<GeminiPraegung> {
        const anfrage = GeminiTokenPraeger.anfrage(this.jetzt(), lebensdauerMs);
        const frist = new Frist(this.timeoutMs, abbruch);
        try {
            let antwort: Response;
            try {
                antwort = await this.abrufen(GEMINI_TOKEN_URL, {
                    method: 'POST',
                    headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
                    body: JSON.stringify(anfrage),
                    redirect: 'error',
                    signal: frist.signal,
                });
            } catch {
                return { ok: false, fehler: 'gemini_nicht_erreichbar' };
            }
            if (!antwort.ok) {
                verwirf(antwort);
                return { ok: false, fehler: fehlerFuerStatus(antwort.status), googleStatus: antwort.status };
            }
            const token = await leseToken(antwort);
            if (token === 'nicht_erreichbar') return { ok: false, fehler: 'gemini_nicht_erreichbar' };
            if (token === null) return { ok: false, fehler: 'gemini_antwort_ungueltig' };
            return { ok: true, token, ablauf: anfrage.expireTime };
        } finally {
            frist.raeume();
        }
    }
}

/** 429 = Kontingent; 5xx = Google nicht verfuegbar; jeder andere Status (400 Key, 403 Region/Tarif, 404 …) = abgelehnt. */
function fehlerFuerStatus(status: number): GeminiPraegeFehler {
    if (status === 429) return 'gemini_kontingent';
    if (status >= 500) return 'gemini_nicht_erreichbar';
    return 'gemini_abgelehnt';
}

/** `name` aus der Antwort; null, wenn sie keine gueltige Form hat; `nicht_erreichbar`, wenn das Lesen abbricht. */
async function leseToken(antwort: Response): Promise<string | null | 'nicht_erreichbar'> {
    const laenge = Number(antwort.headers.get('content-length') ?? NaN);
    if (Number.isFinite(laenge) && laenge > GEMINI_ANTWORT_MAX_ZEICHEN) {
        verwirf(antwort);
        return null;
    }
    let text: string;
    try {
        text = await antwort.text();
    } catch {
        return 'nicht_erreichbar';
    }
    if (text.length > GEMINI_ANTWORT_MAX_ZEICHEN) return null;
    let daten: unknown;
    try {
        daten = JSON.parse(text);
    } catch {
        return null;
    }
    const name = daten && typeof daten === 'object' ? (daten as { name?: unknown }).name : undefined;
    return GeminiTokenPraeger.istToken(name) ? name : null;
}

/** Den Body einer Antwort ungelesen freigeben. */
function verwirf(antwort: Response): void {
    try {
        void antwort.body?.cancel().catch(() => undefined);
    } catch {
        // Freigeben ist best effort.
    }
}

/** Ein Signal, das nach `ms` oder mit dem Abbruch des Aufrufers feuert (Node 18: ohne `AbortSignal.any`). */
class Frist {
    private readonly steuerung = new AbortController();
    private readonly uhr: ReturnType<typeof setTimeout>;
    private readonly weiter = (): void => this.steuerung.abort();

    constructor(
        ms: number,
        private readonly abbruch?: AbortSignal,
    ) {
        this.uhr = setTimeout(this.weiter, ms);
        if (abbruch?.aborted) this.weiter();
        else abbruch?.addEventListener('abort', this.weiter, { once: true });
    }

    get signal(): AbortSignal {
        return this.steuerung.signal;
    }

    raeume(): void {
        clearTimeout(this.uhr);
        this.abbruch?.removeEventListener('abort', this.weiter);
    }
}
