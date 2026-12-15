/**
 * =========================================================================
 *  HOCHLADE-TOKENS — Einmal-Adressen fuer den Upload-Weg (PUT /api/dateien/hochladen/<token>)
 * =========================================================================
 *
 * Umgezogen aus dem Server (services/dateien/HochladeTokens.ts, Teil 3.7) ins Plugin (Teil 7.8).
 *
 * Ein Token ist 10 Minuten gueltig, an Nutzer, Zielname und optional die zu ersetzende Datei gebunden und nur einmal
 * nutzbar. Gespeichert wird nur sein SHA-256 — im RAM: ein Neustart laesst alle offenen Tokens verfallen. Die Menge
 * ist gedeckelt (je Nutzer und gesamt), damit niemand den Speicher mit Tokens fuellt.
 */

import { createHash, randomBytes } from 'node:crypto';

export interface HochladeZiel {
    userId: string;
    name: string;
    ersetzeId: string | null;
    freigeben: boolean;
    /** Teil 5: neu anlegen im Kennel-Ordner dieses Kennels (geprueft beim Ausgeben: nur der Besitzer); null = „SlopDogs“. */
    kennel?: string | null;
}

interface Eintrag extends HochladeZiel {
    ablaufMs: number;
}

export type EinloeseErgebnis = { ok: true; ziel: HochladeZiel } | { ok: false; grund: 'upload_token_ungueltig' | 'fremder_nutzer' };

export class HochladeTokens {
    static readonly GUELTIG_MS = 10 * 60_000;
    static readonly MAX_JE_NUTZER = 20;
    static readonly MAX_GESAMT = 5_000;
    private static readonly TOKEN_RX = /^[A-Za-z0-9_-]{43}$/;

    private readonly eintraege = new Map<string, Eintrag>();

    constructor(private readonly now: () => number = Date.now) {}

    /** Ein neues Token; null, wenn der Nutzer (oder der Dienst) schon zu viele offene hat. */
    ausgeben(ziel: HochladeZiel): { token: string; ablaufMs: number } | null {
        this.raeumeAuf();
        let offen = 0;
        for (const e of this.eintraege.values()) if (e.userId === ziel.userId) offen++;
        if (offen >= HochladeTokens.MAX_JE_NUTZER || this.eintraege.size >= HochladeTokens.MAX_GESAMT) return null;
        const token = randomBytes(32).toString('base64url');
        const ablaufMs = this.now() + HochladeTokens.GUELTIG_MS;
        this.eintraege.set(HochladeTokens.hash(token), { ...ziel, ablaufMs });
        return { token, ablaufMs };
    }

    /**
     * Einloesen: das Token gilt danach nicht mehr — auch wenn es abgelaufen war oder ein anderer angemeldeter Nutzer es
     * vorlegt (fail-closed). `angemeldet` = der Nutzer der Anfrage (Session/Bearer), null ohne Anmeldung: dann ist das
     * Token selbst die Berechtigung (wie eine vorsignierte Adresse, z. B. fuer curl aus einem MCP-Agenten).
     */
    einloesen(token: string, angemeldet: string | null): EinloeseErgebnis {
        if (!HochladeTokens.TOKEN_RX.test(token)) return { ok: false, grund: 'upload_token_ungueltig' };
        const schluessel = HochladeTokens.hash(token);
        const eintrag = this.eintraege.get(schluessel);
        this.eintraege.delete(schluessel);
        if (!eintrag || eintrag.ablaufMs <= this.now()) return { ok: false, grund: 'upload_token_ungueltig' };
        if (angemeldet !== null && angemeldet !== eintrag.userId) return { ok: false, grund: 'fremder_nutzer' };
        return {
            ok: true,
            ziel: {
                userId: eintrag.userId,
                name: eintrag.name,
                ersetzeId: eintrag.ersetzeId,
                freigeben: eintrag.freigeben,
                kennel: eintrag.kennel ?? null,
            },
        };
    }

    /** Wem das Token gehoert, ohne es zu verbrauchen (fuer die Upload-Plaetze vor dem Einloesen); null = unbekannt/abgelaufen. */
    besitzerVon(token: string): string | null {
        if (!HochladeTokens.TOKEN_RX.test(token)) return null;
        const eintrag = this.eintraege.get(HochladeTokens.hash(token));
        return eintrag && eintrag.ablaufMs > this.now() ? eintrag.userId : null;
    }

    /** Konto geloescht: offene Tokens des Nutzers verfallen. */
    vergissNutzer(userId: string): void {
        for (const [k, e] of this.eintraege) if (e.userId === userId) this.eintraege.delete(k);
    }

    get anzahl(): number {
        return this.eintraege.size;
    }

    private raeumeAuf(): void {
        const jetzt = this.now();
        for (const [k, e] of this.eintraege) if (e.ablaufMs <= jetzt) this.eintraege.delete(k);
    }

    private static hash(token: string): string {
        return createHash('sha256').update(token).digest('base64url');
    }
}
