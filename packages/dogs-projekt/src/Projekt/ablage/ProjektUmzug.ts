// Der einmalige Umzug: Projekte, die vor 0.5.0 in Tabellen des Servers lagen, kommen in den Speicher des Plugins. Der Server
// liest sie nur vor (`host.altbestand`), die Tabellen bleiben unberuehrt.
//
// Jedes Projekt zieht genau einmal um: danach steht `umzug:<pid>` im Speicher, und erst wenn alle umgezogen sind, `umzug`. Ohne
// diese Marken kaeme ein hier geloeschtes Projekt beim naechsten Start aus den alten Tabellen zurueck. Scheitert ein Projekt,
// fehlt es bis zum naechsten Start (Warnung im Log), die anderen sind da.
import type { IPluginTransaktionsSpeicher, ProjektAltbestand } from '../host';
import type { IProjektStore } from './IProjektStore';
import type { PluginProjektStore, ProjektAbzug } from './PluginProjektStore';

const FERTIG = 'umzug';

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
        const marke = `${FERTIG}:${pid}`;
        if (await this.speicher.get(marke)) return;
        const abzug = (await altbestand.lies(pid)) as ProjektAbzug | null;
        if (abzug) await this.store.uebernehme(abzug);
        await this.speicher.set(marke, true);
    }
}
