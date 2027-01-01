// Der einmalige Umzug: Projekte, die vor 0.5.0 in Tabellen des Servers lagen, kommen in den Speicher des Plugins. Der Server
// liest sie nur vor (`host.altbestand`), die Tabellen bleiben unberuehrt.
//
// Jedes Projekt zieht genau einmal um: danach steht `umzug:<pid>` im Speicher, und erst wenn alle umgezogen sind, `umzug`. Ohne
// diese Marken kaeme ein hier geloeschtes Projekt beim naechsten Start aus den alten Tabellen zurueck. Scheitert ein Projekt,
// fehlt es bis zum naechsten Start (Warnung im Log), die anderen sind da.
//
// Zwei Prozesse zugleich: wer ein Projekt umzieht, reserviert es vorher (`umzug:<pid>`); der andere wartet, bis es fertig
// ist oder die Frist um ist. Gelesen wird erst nach der Reservierung — sonst ueberschriebe der langsamere, was im schnelleren
// schon geaendert oder geloescht ist.
import { randomUUID } from 'node:crypto';
import type { IPluginTransaktionsSpeicher, ProjektAltbestand } from '../host';
import type { IProjektStore } from './IProjektStore';
import type { PluginProjektStore, ProjektAbzug } from './PluginProjektStore';

const FERTIG = 'umzug';
/** So lange darf zwischen zwei Schreibvorgaengen vergehen, ehe ein anderer Prozess uebernimmt. */
const FRIST_MS = 30_000;
const NACHSEHEN_MS = 250;

/** Felder, die es in den Tabellen noch nicht gab. */
const KNOTEN_NEU = { stufe: null, braucht: null, fuer: null, variante: false };
const EREIGNIS_NEU = { modell: null };

export class ProjektUmzug {
    private lauf: Promise<void> | null = null;

    constructor(
        private readonly speicher: IPluginTransaktionsSpeicher,
        private readonly store: PluginProjektStore,
        private readonly altbestand: ProjektAltbestand | undefined,
        private readonly log: (stufe: 'info' | 'warn', text: string) => void,
    ) {}

    /** Wartet, bis der Umzug durch ist; der erste Aufruf stoesst ihn an. Nach einem Lesefehler versucht es der naechste Aufruf neu. */
    bereit(): Promise<void> {
        this.lauf ??= this.ziehe().catch((err: unknown) => {
            this.lauf = null;
            throw err;
        });
        return this.lauf;
    }

    /** Dieselbe Ablage, deren Zugriffe auf den Umzug warten. `lesend` braucht einen Kopf und kommt darum immer danach. */
    hinterUmzug(): IProjektStore {
        return new Proxy(this.store as IProjektStore, {
            get: (ziel, name) => {
                const wert: unknown = Reflect.get(ziel, name);
                if (typeof wert !== 'function') return wert;
                const methode = wert as (...args: unknown[]) => unknown;
                if (name === 'lesend') return methode.bind(ziel);
                return async (...args: unknown[]) => {
                    await this.bereit();
                    return methode.apply(ziel, args);
                };
            },
        });
    }

    private async ziehe(): Promise<void> {
        if (!this.altbestand || (await this.speicher.get(FERTIG))) return;
        const pids = await this.altbestand.liste();
        const gescheitert: string[] = [];
        for (const pid of pids) {
            try {
                await this.eines(pid, this.altbestand);
            } catch (err) {
                gescheitert.push(pid);
                this.log('warn', `[projekte] Umzug von ${pid} gescheitert (${err instanceof Error ? err.name : typeof err})`);
            }
        }
        if (gescheitert.length === 0) await this.speicher.set(FERTIG, true);
        this.log('info', `[projekte] Umzug: ${pids.length - gescheitert.length} von ${pids.length} Projekten im Speicher des Plugins`);
    }

    private async eines(pid: string, altbestand: ProjektAltbestand): Promise<void> {
        const ich = randomUUID();
        for (;;) {
            const stand = await this.store.reserviere(pid, ich, FRIST_MS);
            if (stand === 'fertig') return;
            if (stand === 'meins') {
                try {
                    const alt = ProjektUmzug.ergaenzt((await altbestand.lies(pid)) as ProjektAbzug | null);
                    if (await this.store.uebernehme(pid, alt, ich, FRIST_MS)) return;
                } catch (err) {
                    await this.store.gibFrei(pid, ich);
                    throw err;
                }
            }
            await new Promise((weiter) => setTimeout(weiter, NACHSEHEN_MS));
        }
    }

    private static ergaenzt(alt: ProjektAbzug | null): ProjektAbzug | null {
        if (!alt) return null;
        ProjektUmzug.pruefeNummern(alt.knoten, alt.kopf.knotenNr);
        ProjektUmzug.pruefeNummern(alt.ereignisse, alt.kopf.ereignisNr);
        return {
            ...alt,
            knoten: alt.knoten.map((k) => ({ ...KNOTEN_NEU, ...k })),
            ereignisse: alt.ereignisse.map((e) => ({ ...EREIGNIS_NEU, ...e })),
        };
    }

    /** Die Ablage rechnet mit 1..n ohne Luecke; was nicht passt, verschwaende still. Lieber zieht das Projekt nicht um. */
    private static pruefeNummern(zeilen: readonly { readonly nr: number }[], bis: number): void {
        const nummern = new Set(zeilen.map((z) => z.nr));
        const luecke = nummern.size !== bis || Array.from({ length: bis }, (_, i) => i + 1).some((nr) => !nummern.has(nr));
        if (luecke) throw new RangeError('Nummern nicht lueckenlos');
    }
}
