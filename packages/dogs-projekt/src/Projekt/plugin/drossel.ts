/** Hoechstens `grenze` Aufrufe je Minute und Schluessel, im Speicher des Prozesses. */
export class Drossel {
    private fenster = 0;
    private zaehler = new Map<string, number>();

    constructor(
        private readonly grenze: number,
        private readonly jetzt: () => number,
    ) {}

    nimm(schluessel: string): boolean {
        const fenster = Math.floor(this.jetzt() / 60_000);
        // Jede Minute von vorn: so waechst die Liste auch bei immer neuen Schluesseln nicht ueber eine Minute hinaus.
        if (fenster !== this.fenster) {
            this.fenster = fenster;
            this.zaehler = new Map();
        }
        const n = (this.zaehler.get(schluessel) ?? 0) + 1;
        this.zaehler.set(schluessel, n);
        return n <= this.grenze;
    }
}
