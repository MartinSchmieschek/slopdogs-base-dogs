/**
 * =========================================================================
 *  RATENLIMIT — Token-Eimer je Schluessel, im Speicher des Prozesses
 * =========================================================================
 *
 * Ein Eimer fasst `kapazitaet` Marken und fuellt sich in `fensterMs` einmal ganz wieder auf. Die Uhr kommt vom Host
 * (`now()`), damit Tests sie stellen koennen. Gehoert zur Plugin-Instanz: jedes `erzeuge` beginnt mit leeren Eimern.
 */

interface Eimer {
    marken: number;
    stand: number;
}

/**
 * Ab so vielen Eimern werden volle (ungenutzte) Eimer weggeraeumt; bleiben es so viele, faellt der aelteste weg. So
 * bleibt der Speicher auch bei einer Flut mit immer neuen Schluesseln (Webhook-Drossel) begrenzt.
 */
const AUFRAEUMEN_AB = 1000;

export class Ratenlimit {
    private readonly eimer = new Map<string, Eimer>();

    constructor(
        private readonly kapazitaet: number,
        private readonly fensterMs: number,
        private readonly jetzt: () => number,
    ) {}

    /** Nimmt `anzahl` Marken, wenn genug da sind; sonst nichts (alles oder nichts). */
    nimm(schluessel: string, anzahl = 1): boolean {
        const e = this.aufgefuellt(schluessel);
        if (anzahl > e.marken) return false;
        e.marken -= anzahl;
        return true;
    }

    /** Sekunden, bis wieder eine Marke da ist (fuer `retry-after`). */
    wartenSekunden(schluessel: string): number {
        const e = this.aufgefuellt(schluessel);
        if (e.marken >= 1) return 0;
        return Math.max(1, Math.ceil(((1 - e.marken) * this.fensterMs) / this.kapazitaet / 1000));
    }

    private aufgefuellt(schluessel: string): Eimer {
        const jetzt = this.jetzt();
        let e = this.eimer.get(schluessel);
        if (!e) {
            if (this.eimer.size >= AUFRAEUMEN_AB) this.raeumeAuf(jetzt);
            e = { marken: this.kapazitaet, stand: jetzt };
            this.eimer.set(schluessel, e);
            return e;
        }
        const vergangen = Math.max(0, jetzt - e.stand);
        e.marken = Math.min(this.kapazitaet, e.marken + (vergangen * this.kapazitaet) / this.fensterMs);
        e.stand = jetzt;
        return e;
    }

    private raeumeAuf(jetzt: number): void {
        for (const [k, e] of this.eimer) if (jetzt - e.stand >= this.fensterMs) this.eimer.delete(k);
        if (this.eimer.size >= AUFRAEUMEN_AB) this.eimer.delete(this.eimer.keys().next().value!);
    }
}
