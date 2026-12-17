/**
 * =========================================================================
 *  RATENLIMIT — gleitende Fenster je Nutzer, im Speicher dieser Plugin-Instanz
 * =========================================================================
 *
 * Zaehlt je Schluessel in zwei gleitenden Fenstern: das Minutenfenster zaehlt ANFRAGEN (Burst-Schutz), das Tagesfenster
 * (24 Stunden) summiert EINHEITEN — jede Buchung traegt ein Gewicht (ein Token `geminiTokenGewicht(Lebensdauer)`, ein blosser
 * Versuch 1). Kein Zaehler ueberlebt einen Neustart; das reicht, um den Key eines Nutzers nicht in einer Schleife zu verheizen.
 * Die Uhr kommt vom Host.
 *
 * Eine Buchung ist ein Beleg (`buche`, `zaehle`); `nachbuchen` erhoeht sein Gewicht, `gibZurueck` nimmt ihn ganz heraus. Belege
 * sind Objekte, nicht Zeitpunkte: bei stehender Uhr fallen mehrere Buchungen auf dieselbe Millisekunde, und jede behaelt ihr
 * eigenes Gewicht.
 */

import { GEMINI_RATENLIMIT_PRO_MINUTE, GEMINI_RATENLIMIT_PRO_TAG, GEMINI_TOKEN_EINHEIT_MS } from './konstanten';

const MINUTE_MS = 60_000;
const TAG_MS = 24 * 60 * MINUTE_MS;
/** Ab so vielen gemerkten Nutzern werden leere und abgelaufene Eintraege ausgekehrt. */
const KEHREN_AB = 1000;

export interface GeminiRatenlimitGrenzen {
    /** Anfragen je Minute. */
    readonly proMinute: number;
    /** Einheiten je 24 Stunden (`Infinity`: kein Tagesfenster). */
    readonly proTag: number;
}

/** Eine Buchung: wann, und wie viele Einheiten sie im Tagesfenster wiegt. */
export interface GeminiRatenlimitBeleg {
    readonly zeitpunkt: number;
    readonly gewicht: number;
}

/** Welches Fenster abgelehnt hat: das Minutenfenster (Anfragen) oder das Tagesfenster (Einheiten). */
export type GeminiRatenlimitFenster = 'minute' | 'tag';

/** Eine Ablehnung: Wartezeit in Sekunden und das Fenster, das voll ist. */
export interface GeminiRatenlimitAblehnung {
    readonly erlaubt: false;
    readonly wartenSekunden: number;
    readonly fenster: GeminiRatenlimitFenster;
}

/** Ergebnis einer Pruefung: Platz oder abgelehnt mit Wartezeit in Sekunden. */
export type GeminiRatenlimitErgebnis = { readonly erlaubt: true } | GeminiRatenlimitAblehnung;

/** Ergebnis von `zaehle`: bei Platz mit dem Beleg der Buchung (fuer `nachbuchen` und `gibZurueck`). */
export type GeminiRatenlimitBuchung = { readonly erlaubt: true; readonly beleg: GeminiRatenlimitBeleg } | GeminiRatenlimitAblehnung;

/** Gewicht eines Tokens im Tagesfenster: `ceil(Lebensdauer / Einheit)` (30 min = 6, 10 min = 2), mindestens 1. */
export function geminiTokenGewicht(lebensdauerMs: number): number {
    return Math.max(1, Math.ceil(lebensdauerMs / GEMINI_TOKEN_EINHEIT_MS));
}

/** Intern veraenderlich (`nachbuchen`), nach aussen nur lesbar. */
interface Eintrag {
    readonly zeitpunkt: number;
    gewicht: number;
}

export class GeminiRatenlimit {
    /** Je Schluessel die Buchungen der letzten 24 Stunden, aufsteigend nach Zeitpunkt. */
    private readonly versuche = new Map<string, Eintrag[]>();
    /** Gekehrt wird hoechstens einmal je Minute, damit volle Tabellen nicht jeden Aufruf bremsen. */
    private naechstesKehren = 0;

    constructor(
        private readonly jetzt: () => number,
        private readonly grenzen: GeminiRatenlimitGrenzen = { proMinute: GEMINI_RATENLIMIT_PRO_MINUTE, proTag: GEMINI_RATENLIMIT_PRO_TAG },
    ) {}

    /** Bucht eine Anfrage mit diesem Gewicht, wenn beide Fenster Platz haben; sonst nicht. */
    zaehle(schluessel: string, gewicht = 1): GeminiRatenlimitBuchung {
        const t = this.jetzt();
        if (this.versuche.size >= KEHREN_AB && t >= this.naechstesKehren) this.kehre(t);
        const ergebnis = this.pruefe(schluessel, gewicht);
        return ergebnis.erlaubt ? { erlaubt: true, beleg: this.buche(schluessel, gewicht) } : ergebnis;
    }

    /** Wie `zaehle`, ohne zu buchen: ist Platz fuer eine Anfrage mit diesem Gewicht? (Zwei Eimer erst pruefen, dann gemeinsam buchen.) */
    pruefe(schluessel: string, gewicht = 1): GeminiRatenlimitErgebnis {
        const t = this.jetzt();
        const liste = this.frische(schluessel, t);
        const tag = this.platzImTag(liste, gewicht, t);
        if (!tag.erlaubt) return tag;
        const inMinute = liste.filter((e) => e.zeitpunkt > t - MINUTE_MS);
        if (inMinute.length >= this.grenzen.proMinute) {
            return abgelehnt(inMinute[inMinute.length - this.grenzen.proMinute].zeitpunkt + MINUTE_MS - t, 'minute');
        }
        return { erlaubt: true };
    }

    /** Bucht eine Anfrage mit diesem Gewicht, ohne zu pruefen (nach einem `pruefe` mit Platz); gibt den Beleg zurueck. */
    buche(schluessel: string, gewicht = 1): GeminiRatenlimitBeleg {
        const t = this.jetzt();
        const liste = this.frische(schluessel, t);
        const eintrag: Eintrag = { zeitpunkt: t, gewicht };
        liste.push(eintrag);
        this.versuche.set(schluessel, liste);
        return eintrag;
    }

    /**
     * Erhoeht das Gewicht einer gebuchten Anfrage um `plus` Einheiten, wenn das Tagesfenster sie noch fasst (das Minutenfenster
     * nicht: es bleibt dieselbe Anfrage). Synchron — Pruefen und Buchen ohne `await` dazwischen (N8). Abgelehnt bleibt der Beleg
     * unveraendert gebucht; die Wartezeit gilt darum fuer einen neuen Anlauf, der sein Gewicht und `plus` noch einmal braucht.
     * `plus <= 0` gibt Einheiten zurueck (nie unter 1) und ist immer erlaubt. Fehlt der Beleg (das Konto wurde inzwischen
     * vergessen), wird nichts gebucht und abgelehnt: fuer ein geloeschtes Konto gibt es kein Token.
     */
    nachbuchen(schluessel: string, beleg: GeminiRatenlimitBeleg, plus: number): GeminiRatenlimitErgebnis {
        const t = this.jetzt();
        const liste = this.frische(schluessel, t);
        const eintrag = liste.find((e) => e === beleg);
        if (!eintrag) return abgelehnt(MINUTE_MS, 'minute');
        if (plus <= 0) {
            eintrag.gewicht = Math.max(1, eintrag.gewicht + plus);
            return { erlaubt: true };
        }
        if (!this.platzImTag(liste, plus, t).erlaubt) return this.platzImTag(liste, eintrag.gewicht + plus, t);
        eintrag.gewicht += plus;
        return { erlaubt: true };
    }

    /** Nimmt eine Buchung (Beleg von `buche`/`zaehle`) mit ihrem ganzen Gewicht wieder heraus: sie hat nichts gekostet. */
    gibZurueck(schluessel: string, beleg: GeminiRatenlimitBeleg): void {
        const liste = this.versuche.get(schluessel);
        if (!liste) return;
        const i = liste.findIndex((e) => e === beleg);
        if (i >= 0) liste.splice(i, 1);
        if (liste.length === 0) this.versuche.delete(schluessel);
    }

    /** Konto geloescht: alles zu diesem Nutzer vergessen. */
    vergiss(schluessel: string): void {
        this.versuche.delete(schluessel);
    }

    /** Alle Schluessel mit diesem Praefix vergessen (zusammengesetzte Schluessel wie `<nutzer>|<kennel>`). */
    vergissPraefix(praefix: string): void {
        for (const schluessel of [...this.versuche.keys()]) if (schluessel.startsWith(praefix)) this.versuche.delete(schluessel);
    }

    /** Wie viele Schluessel gerade gemerkt sind (fuer Tests). */
    get groesse(): number {
        return this.versuche.size;
    }

    /**
     * Fasst das Tagesfenster noch `gewicht` Einheiten? Sonst die Wartezeit: die aeltesten Buchungen fallen nacheinander aus dem
     * Fenster; gewartet wird, bis genug Einheiten frei sind. Ist `gewicht` groesser als das ganze Fenster, einen Tag.
     */
    private platzImTag(liste: readonly Eintrag[], gewicht: number, t: number): GeminiRatenlimitErgebnis {
        let ueber = summe(liste) + gewicht - this.grenzen.proTag;
        if (ueber <= 0) return { erlaubt: true };
        for (const e of liste) {
            ueber -= e.gewicht;
            if (ueber <= 0) return abgelehnt(e.zeitpunkt + TAG_MS - t, 'tag');
        }
        return abgelehnt(TAG_MS, 'tag');
    }

    /** Die Buchungen im laengsten Fenster (24 Stunden, ohne Tagesfenster nur die Minute); aeltere fallen weg (dieselben Eintraege, eine neue Liste). */
    private frische(schluessel: string, t: number): Eintrag[] {
        const fenster = Number.isFinite(this.grenzen.proTag) ? TAG_MS : MINUTE_MS;
        return (this.versuche.get(schluessel) ?? []).filter((e) => e.zeitpunkt > t - fenster);
    }

    private kehre(t: number): void {
        this.naechstesKehren = t + MINUTE_MS;
        for (const schluessel of [...this.versuche.keys()]) {
            const liste = this.frische(schluessel, t);
            if (liste.length === 0) this.versuche.delete(schluessel);
            else this.versuche.set(schluessel, liste);
        }
    }
}

function summe(liste: readonly Eintrag[]): number {
    let s = 0;
    for (const e of liste) s += e.gewicht;
    return s;
}

function abgelehnt(wartenMs: number, fenster: GeminiRatenlimitFenster): GeminiRatenlimitAblehnung {
    return { erlaubt: false, wartenSekunden: Math.max(1, Math.ceil(wartenMs / 1000)), fenster };
}
