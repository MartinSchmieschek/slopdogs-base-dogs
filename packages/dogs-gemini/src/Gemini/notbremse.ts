/**
 * =========================================================================
 *  NOTBREMSE — Tages-Eimer je Nutzer, vom Nutzer selbst eingestellt und entriegelt
 * =========================================================================
 *
 * Wozu: der Besitzer mit eigenem Key im eigenen, sicheren Kennel hat kein Nutzer-Limit (er zahlt bei Google). Startet seine eigene Seite
 * durch einen Fehler immer wieder, haelt ihn sonst nur das Minutenfenster (12) — bis zu 17.280 Tokens am Tag. Die Notbremse zaehlt nur
 * diesen Heim-Weg, in Einheiten (1 Einheit = 5 Minuten Token-Laufzeit; jede Anfrage dort 1 Einheit, mit dem langen Token 6 insgesamt);
 * fremde und nicht sichere Kennels zaehlen im Nutzer-Limit und beruehren sie nie.
 * Ist sie voll, bleibt sie zu, bis sie entriegelt wird: von selbst nach `entriegelnNachMinuten` (0 = nur per Knopf) oder per Knopf
 * — von selbst hoechstens einmal je 24 Stunden: zieht sie innerhalb von 24 Stunden nach einem Selbst-Entriegeln erneut, bleibt sie zu bis
 * zum Knopf (eine Schleife bekommt so hoechstens zweimal die Grenze). Knopf und Speichern loesen die Sperre, vergessen das Selbst-Entriegeln
 * aber nicht: binnen derselben 24 Stunden loest sie danach wieder nur der Knopf.
 * — nur auf der Kontoseite (Keys & connections), nie von einer Kennel-Seite oder der Shell aus. Entriegeln leert den Eimer.
 *
 * Einstellungen: im Plugin-Speicher des Nutzers (`host.speicher`, dauerhaft), 60 s im Prozess gemerkt. Ohne Speicher (aelterer Server)
 * gilt der Standard und Speichern antwortet 503. Die Zaehler bleiben im Speicher des Prozesses (ein Neustart entriegelt).
 *
 * Routen (unter `/api/gemini`): GET /notbremse (Stand), PUT /notbremse (Einstellungen), POST /notbremse/entriegeln. Die schreibenden
 * nur mit Sitzung (`nurSitzung`) und nur vom eigenen Origin: `Origin` gleich der eigenen Herkunft UND `sec-fetch-site: same-origin`,
 * sonst 403 — in allen Modi, strenger als der Same-Origin-Schutz des Servers (der laesst Anfragen ohne beide Koepfe durch). Eine
 * Kennel-Seite (Sandbox, Origin null) kommt so nie durch, und die Shell ruft die Route nicht; entriegeln kann nur der Nutzer selbst auf
 * der Kontoseite, nur seinen eigenen Eimer. Ausnahmen: im lokalen Modus (ohne Anmeldung) kann jeder Prozess im LAN die Koepfe selbst
 * setzen — "nur die Kontoseite" gilt dort nicht; und unter `ng serve` (Dev-UI auf eigenem Port, der Proxy schreibt `Host` um) passt die
 * Herkunft nicht: dort ueber den Server-Port testen.
 */

import {
    GEMINI_NOTBREMSE,
    GEMINI_NOTBREMSE_EINSTELLEN_PFAD,
    GEMINI_NOTBREMSE_ENTRIEGELN_PFAD,
    GEMINI_NOTBREMSE_ROUTE,
    GEMINI_TOKEN_EINHEIT_MS,
} from './konstanten';
import type { GeminiPluginAnfrage, GeminiPluginAntwort, GeminiPluginHost, GeminiPluginRoute, GeminiPluginWerkzeug } from './typen';

const MINUTE_MS = 60_000;
const TAG_MS = 24 * 60 * MINUTE_MS;
/** So lange gilt eine gelesene Einstellung im Prozess (danach frisch aus dem Speicher). */
const EINSTELLUNG_MERKEN_MS = MINUTE_MS;
const SPEICHER_SCHLUESSEL = 'notbremse';
/** Ab so vielen gemerkten Nutzern werden leere Eimer ausgekehrt (hoechstens einmal je Minute). */
const KEHREN_AB = 1000;
const NO_STORE = { 'cache-control': 'no-store' } as const;

export interface GeminiNotbremseEinstellung {
    /** Einheiten je 24 Stunden (`GEMINI_NOTBREMSE.grenzeMin` bis `grenzeMax`); null = aus (nur das Minutenfenster bleibt). */
    readonly grenze: number | null;
    /** Nach so vielen Minuten entriegelt sie sich selbst (bis `entriegelnMaxMinuten`); 0 = nur per Knopf. */
    readonly entriegelnNachMinuten: number;
}

export const GEMINI_NOTBREMSE_STANDARD: GeminiNotbremseEinstellung = Object.freeze({
    grenze: GEMINI_NOTBREMSE.grenzeStandard,
    entriegelnNachMinuten: GEMINI_NOTBREMSE.entriegelnStandardMinuten,
});

/** Beleg einer Buchung (fuer `nachbuchen`); null, wenn nichts gebucht wurde (Notbremse aus). */
export type GeminiNotbremseBeleg = object | null;

/** Gesperrt: die Grenze, und wann sie sich selbst entriegelt (null: nur per Knopf). */
export interface GeminiNotbremseSperre {
    readonly erlaubt: false;
    readonly grenze: number;
    readonly wartenSekunden: number | null;
}

export type GeminiNotbremseErgebnis = { readonly erlaubt: true; readonly beleg: GeminiNotbremseBeleg } | GeminiNotbremseSperre;

/** Was GET /notbremse und das Werkzeug zeigen. */
export interface GeminiNotbremseStand {
    readonly einstellung: GeminiNotbremseEinstellung;
    /** Einheiten in den letzten 24 Stunden. */
    readonly verbraucht: number;
    readonly gesperrt: boolean;
    /** RFC 3339; null, wenn nicht gesperrt. */
    readonly gesperrtSeit: string | null;
    /** Wann sie sich selbst entriegelt (RFC 3339); null: nicht gesperrt oder nur per Knopf. */
    readonly entriegeltUm: string | null;
    /** Gesperrt, und nur der Knopf loest sie, weil sie binnen 24 Stunden nach einem Selbst-Entriegeln erneut gezogen hat. */
    readonly erneutGezogen: boolean;
}

interface Eintrag {
    readonly zeitpunkt: number;
    gewicht: number;
}

interface Eimer {
    eintraege: Eintrag[];
    gesperrtSeit: number | null;
    /** Wann sie sich zuletzt selbst entriegelt hat (B1: hoechstens einmal je 24 Stunden). */
    selbstEntriegelt: number | null;
    /** Diese Sperre loest nur der Knopf (erneut gezogen binnen 24 Stunden nach dem Selbst-Entriegeln). */
    nurKnopf: boolean;
}

const NEUER_EIMER = (): Eimer => ({ eintraege: [], gesperrtSeit: null, selbstEntriegelt: null, nurKnopf: false });

/** Prueft eine Eingabe (PUT, oder der gespeicherte Wert): ganze Zahlen in ihren Grenzen, `grenze` darf null sein. */
export function pruefeNotbremseEinstellung(roh: unknown): GeminiNotbremseEinstellung | { readonly fehler: string } {
    const b = roh && typeof roh === 'object' ? (roh as Record<string, unknown>) : null;
    if (!b) return { fehler: 'einstellung_fehlt' };
    const g = b.grenze;
    const ganz = (w: unknown, min: number, max: number): w is number =>
        typeof w === 'number' && Number.isInteger(w) && w >= min && w <= max;
    if (g !== null && !ganz(g, GEMINI_NOTBREMSE.grenzeMin, GEMINI_NOTBREMSE.grenzeMax)) return { fehler: 'grenze_ungueltig' };
    const m = b.entriegelnNachMinuten;
    if (!ganz(m, 0, GEMINI_NOTBREMSE.entriegelnMaxMinuten)) return { fehler: 'entriegeln_ungueltig' };
    return { grenze: g, entriegelnNachMinuten: m };
}

/** Kommt die Anfrage vom eigenen Origin (per Klick auf einer eigenen Seite)? Beide Koepfe muessen passen. */
export function geminiGleicheHerkunft(anfrage: GeminiPluginAnfrage, basis: string): boolean {
    if (typeof anfrage.kopf !== 'function') return false;
    const site = anfrage.kopf('sec-fetch-site')?.trim().toLowerCase();
    const origin = anfrage.kopf('origin')?.trim();
    if (site !== 'same-origin' || !origin || origin.toLowerCase() === 'null') return false;
    let herkunft: string;
    try {
        const u = new URL(origin);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
        herkunft = u.origin;
    } catch {
        return false;
    }
    const eigen = new Set<string>();
    try {
        eigen.add(new URL(basis).origin);
    } catch {
        // keine Basis: nur der Host-Kopf
    }
    const host = anfrage.kopf('host')?.trim().toLowerCase();
    if (host) {
        eigen.add(`https://${host}`);
        eigen.add(`http://${host}`);
    }
    return eigen.has(herkunft);
}

export class GeminiNotbremse {
    private readonly eimer = new Map<string, Eimer>();
    private readonly einstellungen = new Map<string, { einstellung: GeminiNotbremseEinstellung; bis: number }>();
    /** Je Nutzer ein Zaehler fuer Speichervorgaenge: ein Lesen, das vor einem Speichern begann, ueberschreibt dessen Wert nie. */
    private readonly gespeichert = new Map<string, number>();
    private naechstesKehren = 0;

    constructor(private readonly host: Pick<GeminiPluginHost, 'now' | 'log' | 'speicher'>) {}

    /** Kann der Server Einstellungen dauerhaft speichern? */
    get speicherbar(): boolean {
        return typeof this.host.speicher === 'function';
    }

    /** Die Einstellung dieses Nutzers; ohne Speicher, ohne Eintrag oder bei einem Fehler der Standard (die Bremse bleibt an). */
    async einstellung(nutzerId: string): Promise<GeminiNotbremseEinstellung> {
        const t = this.host.now();
        const gemerkt = this.einstellungen.get(nutzerId);
        if (gemerkt && gemerkt.bis > t) return gemerkt.einstellung;
        const stand = this.gespeichert.get(nutzerId) ?? 0;
        // Ein Lese- oder Formfehler lockert nie: dann gilt die zuletzt gelesene Einstellung weiter, nur ohne sie der Standard.
        let einstellung = gemerkt?.einstellung ?? GEMINI_NOTBREMSE_STANDARD;
        if (typeof this.host.speicher === 'function') {
            try {
                const wert = await this.host.speicher(nutzerId).get(SPEICHER_SCHLUESSEL);
                if (wert === undefined) einstellung = GEMINI_NOTBREMSE_STANDARD;
                else {
                    const geprueft = pruefeNotbremseEinstellung(wert);
                    if ('fehler' in geprueft) this.host.log('warn', '[gemini] notbremse: einstellung_ungueltig');
                    else einstellung = geprueft;
                }
            } catch {
                this.host.log('warn', '[gemini] notbremse: einstellung_unlesbar');
            }
        }
        // Wurde inzwischen gespeichert, gilt das Gespeicherte (es steht schon im Cache).
        const neuer = this.einstellungen.get(nutzerId);
        if ((this.gespeichert.get(nutzerId) ?? 0) !== stand && neuer) return neuer.einstellung;
        this.einstellungen.set(nutzerId, { einstellung, bis: t + EINSTELLUNG_MERKEN_MS });
        if (this.eimer.size + this.einstellungen.size >= KEHREN_AB && t >= this.naechstesKehren) this.kehre(t);
        return einstellung;
    }

    /** Speichert (wirft ohne Speicher oder bei einem Fehler). Eine Sperre faellt; die naechste Anfrage misst neu. */
    async speichere(nutzerId: string, einstellung: GeminiNotbremseEinstellung): Promise<void> {
        if (typeof this.host.speicher !== 'function') throw new Error('kein_speicher');
        await this.host.speicher(nutzerId).set(SPEICHER_SCHLUESSEL, {
            grenze: einstellung.grenze,
            entriegelnNachMinuten: einstellung.entriegelnNachMinuten,
            geaendert: new Date(this.host.now()).toISOString(),
        });
        this.gespeichert.set(nutzerId, (this.gespeichert.get(nutzerId) ?? 0) + 1);
        this.einstellungen.set(nutzerId, { einstellung, bis: this.host.now() + EINSTELLUNG_MERKEN_MS });
        // Speichern ist eine Handlung des Nutzers wie der Knopf: die Sperre faellt (ohne zu leeren); das Selbst-Entriegeln bleibt gemerkt.
        const b = this.eimer.get(nutzerId);
        if (b) {
            b.gesperrtSeit = null;
            b.nurKnopf = false;
        }
    }

    /** Bucht `gewicht` Einheiten, wenn die Bremse offen ist und sie fasst; sonst zieht sie (synchron, N8). */
    zaehle(nutzerId: string, einstellung: GeminiNotbremseEinstellung, gewicht = 1): GeminiNotbremseErgebnis {
        if (einstellung.grenze === null) return { erlaubt: true, beleg: null };
        const t = this.host.now();
        if (this.eimer.size + this.einstellungen.size >= KEHREN_AB && t >= this.naechstesKehren) this.kehre(t);
        const b = this.frisch(nutzerId, einstellung, t);
        if (b.gesperrtSeit !== null) return this.sperre(b, einstellung, t);
        if (summe(b.eintraege) + gewicht > einstellung.grenze) return this.ziehe(b, einstellung, t);
        const eintrag: Eintrag = { zeitpunkt: t, gewicht };
        b.eintraege.push(eintrag);
        return { erlaubt: true, beleg: eintrag };
    }

    /**
     * Erhoeht das Gewicht einer Buchung um `plus` (das Token kommt), wenn die Bremse es fasst; sonst zieht sie. `plus <= 0` gibt
     * zurueck (nie unter 1). Ist der Beleg weg (inzwischen entriegelt), wird das ganze Gewicht neu gebucht.
     */
    nachbuchen(
        nutzerId: string,
        einstellung: GeminiNotbremseEinstellung,
        beleg: GeminiNotbremseBeleg,
        plus: number,
    ): GeminiNotbremseErgebnis {
        if (beleg === null || einstellung.grenze === null) return { erlaubt: true, beleg };
        const t = this.host.now();
        const b = this.frisch(nutzerId, einstellung, t);
        const eintrag = b.eintraege.find((e) => e === beleg);
        if (!eintrag) return plus <= 0 ? { erlaubt: true, beleg } : this.zaehle(nutzerId, einstellung, 1 + plus);
        if (plus <= 0) {
            eintrag.gewicht = Math.max(1, eintrag.gewicht + plus);
            return { erlaubt: true, beleg };
        }
        if (b.gesperrtSeit !== null) return this.sperre(b, einstellung, t);
        if (summe(b.eintraege) + plus > einstellung.grenze) return this.ziehe(b, einstellung, t);
        eintrag.gewicht += plus;
        return { erlaubt: true, beleg };
    }

    /** Entriegelt und leert den Eimer dieses Nutzers (das letzte Selbst-Entriegeln bleibt gemerkt); true, wenn sie gezogen war. */
    entriegle(nutzerId: string): boolean {
        const b = this.eimer.get(nutzerId);
        const war = b?.gesperrtSeit != null;
        if (b && b.selbstEntriegelt !== null && this.host.now() - b.selbstEntriegelt < TAG_MS) {
            this.eimer.set(nutzerId, { ...NEUER_EIMER(), selbstEntriegelt: b.selbstEntriegelt });
        } else this.eimer.delete(nutzerId);
        if (war) this.host.log('info', '[gemini] notbremse: entriegelt');
        return war;
    }

    stand(nutzerId: string, einstellung: GeminiNotbremseEinstellung): GeminiNotbremseStand {
        const t = this.host.now();
        const b = this.eimer.has(nutzerId) ? this.frisch(nutzerId, einstellung, t) : NEUER_EIMER();
        const seit = b.gesperrtSeit;
        const auto = seit !== null && einstellung.entriegelnNachMinuten > 0 && !b.nurKnopf;
        return {
            einstellung,
            verbraucht: summe(b.eintraege),
            gesperrt: seit !== null,
            gesperrtSeit: seit === null ? null : new Date(seit).toISOString(),
            entriegeltUm: auto ? new Date(seit + einstellung.entriegelnNachMinuten * MINUTE_MS).toISOString() : null,
            erneutGezogen: seit !== null && b.nurKnopf,
        };
    }

    /** Konto geloescht. */
    vergiss(nutzerId: string): void {
        this.eimer.delete(nutzerId);
        this.einstellungen.delete(nutzerId);
        this.gespeichert.delete(nutzerId);
    }

    /** Wie viele Nutzer gerade einen Eimer haben (fuer Tests). */
    get groesse(): number {
        return this.eimer.size;
    }

    /** Der Eimer der letzten 24 Stunden; ist die Frist zum Entriegeln um (und darf sie es von selbst), ist er entriegelt und leer. */
    private frisch(nutzerId: string, einstellung: GeminiNotbremseEinstellung, t: number): Eimer {
        let b = this.eimer.get(nutzerId);
        if (!b) {
            b = NEUER_EIMER();
            this.eimer.set(nutzerId, b);
        }
        const nach = einstellung.entriegelnNachMinuten;
        if (b.gesperrtSeit !== null && !b.nurKnopf && nach > 0 && t >= b.gesperrtSeit + nach * MINUTE_MS) {
            b.selbstEntriegelt = b.gesperrtSeit + nach * MINUTE_MS;
            b.eintraege = [];
            b.gesperrtSeit = null;
            this.host.log('info', '[gemini] notbremse: selbst_entriegelt');
        }
        b.eintraege = b.eintraege.filter((e) => e.zeitpunkt > t - TAG_MS);
        return b;
    }

    private ziehe(b: Eimer, einstellung: GeminiNotbremseEinstellung, t: number): GeminiNotbremseSperre {
        b.gesperrtSeit = t;
        // B1: binnen 24 Stunden nach einem Selbst-Entriegeln erneut gezogen — jetzt loest sie nur der Knopf.
        b.nurKnopf = b.selbstEntriegelt !== null && t - b.selbstEntriegelt < TAG_MS;
        this.host.log('warn', b.nurKnopf ? '[gemini] notbremse: erneut_gezogen' : '[gemini] notbremse: gezogen');
        return this.sperre(b, einstellung, t);
    }

    private sperre(b: Eimer, einstellung: GeminiNotbremseEinstellung, t: number): GeminiNotbremseSperre {
        const nach = einstellung.entriegelnNachMinuten;
        const seit = b.gesperrtSeit ?? t;
        return {
            erlaubt: false,
            grenze: einstellung.grenze ?? 0,
            wartenSekunden: nach > 0 && !b.nurKnopf ? Math.max(1, Math.ceil((seit + nach * MINUTE_MS - t) / 1000)) : null,
        };
    }

    private kehre(t: number): void {
        this.naechstesKehren = t + MINUTE_MS;
        for (const [nutzer, b] of [...this.eimer]) {
            const merken = b.selbstEntriegelt !== null && t - b.selbstEntriegelt < TAG_MS;
            if (b.gesperrtSeit === null && !merken && !b.eintraege.some((e) => e.zeitpunkt > t - TAG_MS)) this.eimer.delete(nutzer);
        }
        for (const [nutzer, g] of [...this.einstellungen]) if (g.bis <= t) this.einstellungen.delete(nutzer);
        for (const nutzer of [...this.gespeichert.keys()]) if (!this.einstellungen.has(nutzer)) this.gespeichert.delete(nutzer);
    }
}

function summe(liste: readonly Eintrag[]): number {
    let s = 0;
    for (const e of liste) s += e.gewicht;
    return s;
}

function antwort(status: number, json: unknown): GeminiPluginAntwort {
    return { status, json, kopf: { ...NO_STORE } };
}

/** Wie die Notbremse wirkt, fuer Werkzeug und Kontoseite (Englisch, wie die Werkzeuge). */
export const GEMINI_NOTBREMSE_ERKLAERUNG =
    `Emergency brake of SlopDogs for Gemini tokens, per signed-in user. It counts units: 1 unit = ${GEMINI_TOKEN_EINHEIT_MS / MINUTE_MS} ` +
    'minutes of token lifetime. It counts only your own confirmed kennels with your own key: every token request there costs 1 unit, ' +
    `a 30-minute token 6 in all (requests in other kennels count in the per-user limit, never here), so a limit of N units allows about N/6 conversation starts before it engages (default ${GEMINI_NOTBREMSE.grenzeStandard} ` +
    `≈ ${Math.floor(GEMINI_NOTBREMSE.grenzeStandard / 6)}); after an automatic release the count starts again once, so a loop gets at most twice the limit. Allowed ${GEMINI_NOTBREMSE.grenzeMin} to ${GEMINI_NOTBREMSE.grenzeMax}, or off ` +
    '(null): then only the minute window of 12 requests holds a loop of your own page, and Google bills every token. When it trips, ' +
    "token requests get 429 with bremse 'notbremse' until it is released: by itself after entriegelnNachMinuten (at most once in 24 " +
    'hours: if it engages again within 24 hours of releasing itself, only the button releases it; default ' +
    `${GEMINI_NOTBREMSE.entriegelnStandardMinuten}, 0 to ${GEMINI_NOTBREMSE.entriegelnMaxMinuten}; 0 = only by button) or by the button ` +
    `on the account page (${GEMINI_NOTBREMSE_EINSTELLEN_PFAD}, Keys & connections) — never from a kennel page. Releasing empties the bucket.`;

/** Die Routen und das Werkzeug der Notbremse. */
export function geminiNotbremseRouten(notbremse: GeminiNotbremse, host: Pick<GeminiPluginHost, 'basis' | 'log'>): GeminiPluginRoute[] {
    const stand = async (nutzerId: string): Promise<GeminiPluginAntwort> =>
        antwort(200, { ...notbremse.stand(nutzerId, await notbremse.einstellung(nutzerId)), speicherbar: notbremse.speicherbar });
    const nurEigene = (anfrage: GeminiPluginAnfrage): GeminiPluginAntwort | null => {
        if (!anfrage.nutzerId) return antwort(401, { fehler: 'anmeldung_noetig' });
        return geminiGleicheHerkunft(anfrage, host.basis()) ? null : antwort(403, { fehler: 'herkunft_abgelehnt' });
    };
    return [
        {
            methode: 'GET',
            pfad: GEMINI_NOTBREMSE_ROUTE,
            anmeldung: 'pflicht',
            behandle: async (anfrage) => (anfrage.nutzerId ? stand(anfrage.nutzerId) : antwort(401, { fehler: 'anmeldung_noetig' })),
        },
        {
            methode: 'PUT',
            pfad: GEMINI_NOTBREMSE_ROUTE,
            anmeldung: 'pflicht',
            nurSitzung: true,
            behandle: async (anfrage) => {
                const nein = nurEigene(anfrage);
                if (nein) return nein;
                const nutzerId = anfrage.nutzerId as string;
                const einstellung = pruefeNotbremseEinstellung(anfrage.body);
                if ('fehler' in einstellung) return antwort(400, einstellung);
                if (!notbremse.speicherbar) return antwort(503, { fehler: 'nicht_verfuegbar' });
                try {
                    await notbremse.speichere(nutzerId, einstellung);
                } catch {
                    host.log('warn', '[gemini] notbremse: nicht_gespeichert');
                    return antwort(503, { fehler: 'nicht_gespeichert' });
                }
                return stand(nutzerId);
            },
        },
        {
            methode: 'POST',
            pfad: `${GEMINI_NOTBREMSE_ROUTE}/entriegeln`,
            anmeldung: 'pflicht',
            nurSitzung: true,
            behandle: async (anfrage) => {
                const nein = nurEigene(anfrage);
                if (nein) return nein;
                const nutzerId = anfrage.nutzerId as string;
                const war = notbremse.entriegle(nutzerId);
                return antwort(200, { entriegelt: war, ...notbremse.stand(nutzerId, await notbremse.einstellung(nutzerId)) });
            },
        },
    ];
}

/** MCP: nur lesen. Einstellen und Entriegeln gehen nur per Klick auf der Kontoseite. */
export function geminiNotbremseWerkzeug(notbremse: GeminiNotbremse): GeminiPluginWerkzeug {
    return {
        name: 'gemini_notbremse',
        description:
            'Read your Gemini emergency brake (SlopDogs): limit in units per 24 hours, auto release, units used, whether it is engaged and ' +
            'until when. Read only — set it and release it on the account page (' +
            GEMINI_NOTBREMSE_EINSTELLEN_PFAD +
            '). ' +
            GEMINI_NOTBREMSE_ERKLAERUNG,
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        behandle: async (_args, aufrufer) => {
            if (!aufrufer.nutzerId) return { ok: false, fehler: 'anmeldung_noetig' };
            const einstellung = await notbremse.einstellung(aufrufer.nutzerId);
            return {
                ok: true,
                daten: {
                    ...notbremse.stand(aufrufer.nutzerId, einstellung),
                    einstellenPfad: GEMINI_NOTBREMSE_EINSTELLEN_PFAD,
                    entriegelnPfad: GEMINI_NOTBREMSE_ENTRIEGELN_PFAD,
                    erklaerung: GEMINI_NOTBREMSE_ERKLAERUNG,
                },
            };
        },
    };
}
