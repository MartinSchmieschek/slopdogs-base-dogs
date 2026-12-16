/**
 * =========================================================================
 *  RATENLIMIT — gleitende Fenster je Nutzer, im Speicher dieser Plugin-Instanz
 * =========================================================================
 *
 * Zaehlt Versuche je Nutzer in zwei gleitenden Fenstern (eine Minute, 24 Stunden). Kein Zaehler ueberlebt einen
 * Neustart; das reicht, um den Key eines Nutzers nicht in einer Schleife zu verheizen. Die Uhr kommt vom Host.
 */

import { GEMINI_RATENLIMIT_PRO_MINUTE, GEMINI_RATENLIMIT_PRO_TAG } from './konstanten';

const MINUTE_MS = 60_000;
const TAG_MS = 24 * 60 * MINUTE_MS;
/** Ab so vielen gemerkten Nutzern werden leere und abgelaufene Eintraege ausgekehrt. */
const KEHREN_AB = 1000;

export interface GeminiRatenlimitGrenzen {
    readonly proMinute: number;
    readonly proTag: number;
}

/** Ergebnis eines Versuchs: erlaubt (und gezaehlt) oder abgelehnt mit Wartezeit in Sekunden. */
export type GeminiRatenlimitErgebnis = { readonly erlaubt: true } | { readonly erlaubt: false; readonly wartenSekunden: number };

export class GeminiRatenlimit {
    /** Je Nutzer die Zeitpunkte seiner Versuche der letzten 24 Stunden, aufsteigend. */
    private readonly versuche = new Map<string, number[]>();
    /** Gekehrt wird hoechstens einmal je Minute, damit volle Tabellen nicht jeden Aufruf bremsen. */
    private naechstesKehren = 0;

    constructor(
        private readonly jetzt: () => number,
        private readonly grenzen: GeminiRatenlimitGrenzen = { proMinute: GEMINI_RATENLIMIT_PRO_MINUTE, proTag: GEMINI_RATENLIMIT_PRO_TAG },
    ) {}

    /** Zaehlt einen Versuch, wenn beide Fenster Platz haben; sonst nicht. */
    zaehle(nutzerId: string): GeminiRatenlimitErgebnis {
        const t = this.jetzt();
        if (this.versuche.size >= KEHREN_AB && t >= this.naechstesKehren) this.kehre(t);
        const liste = this.frische(nutzerId, t);
        const inMinute = liste.filter((z) => z > t - MINUTE_MS);
        if (liste.length >= this.grenzen.proTag) return abgelehnt(liste[liste.length - this.grenzen.proTag] + TAG_MS - t);
        if (inMinute.length >= this.grenzen.proMinute) return abgelehnt(inMinute[inMinute.length - this.grenzen.proMinute] + MINUTE_MS - t);
        liste.push(t);
        this.versuche.set(nutzerId, liste);
        return { erlaubt: true };
    }

    /** Konto geloescht: alles zu diesem Nutzer vergessen. */
    vergiss(nutzerId: string): void {
        this.versuche.delete(nutzerId);
    }

    /** Wie viele Nutzer gerade gemerkt sind (fuer Tests). */
    get groesse(): number {
        return this.versuche.size;
    }

    /** Die Versuche der letzten 24 Stunden; aeltere fallen weg. */
    private frische(nutzerId: string, t: number): number[] {
        return (this.versuche.get(nutzerId) ?? []).filter((z) => z > t - TAG_MS);
    }

    private kehre(t: number): void {
        this.naechstesKehren = t + MINUTE_MS;
        for (const nutzerId of [...this.versuche.keys()]) {
            const liste = this.frische(nutzerId, t);
            if (liste.length === 0) this.versuche.delete(nutzerId);
            else this.versuche.set(nutzerId, liste);
        }
    }
}

function abgelehnt(wartenMs: number): GeminiRatenlimitErgebnis {
    return { erlaubt: false, wartenSekunden: Math.max(1, Math.ceil(wartenMs / 1000)) };
}
