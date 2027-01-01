/**
 * Was der Server dem Projekt-Plugin gibt, im Speicher nachgebaut:
 *   - `RamSpeicher`: der Plugin-Speicher mit seinen Grenzen, Sperren und Transaktionen (alles oder nichts),
 *   - `kennelKopf`: Kopf und Rechte eines Kennels nach den Regeln des Servers (ohne Maintainer und gepflegte Kennels),
 *   - `Geburten`: die Geburtsstempel der Kennels, die beim Server liegen,
 *   - `projektTabellen`: Zeilen direkt anlegen oder verbiegen, was das Plugin nie tut.
 */
import type {
    IProjektStore,
    ProjektEreignisZeile,
    ProjektKnotenZeile,
    ProjektKopfZeile,
} from '../../packages/dogs-projekt/dist/Projekt/ablage/IProjektStore';
import { PluginProjektStore, type ProjektAbzug } from '../../packages/dogs-projekt/dist/Projekt/ablage/PluginProjektStore';
import type { IPluginSpeicherTx, IPluginTransaktionsSpeicher, PluginKennelKopf } from '../../packages/dogs-projekt/dist/Projekt/host';

const SCHLUESSEL_RX = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/;
const WERT_MAX = 64 * 1024;
const LISTE_MAX = 500;

export class RamSpeicher implements IPluginTransaktionsSpeicher {
    private readonly werte = new Map<string, string>();
    private readonly schlangen = new Map<string, Promise<void>>();

    private static geprueft(schluessel: string, wert: unknown): string {
        RamSpeicher.pruefe(schluessel);
        const json = JSON.stringify(wert);
        if (json === undefined || Buffer.byteLength(json, 'utf8') > WERT_MAX) throw new Error(`RamSpeicher: Wert von ${schluessel}`);
        return json;
    }

    private static pruefe(schluessel: string): void {
        if (!SCHLUESSEL_RX.test(schluessel)) throw new Error(`RamSpeicher: Schluessel ${schluessel}`);
    }

    async get(schluessel: string): Promise<unknown> {
        return (await this.viele([schluessel])).get(schluessel) ?? null;
    }

    async viele(schluessel: readonly string[]): Promise<ReadonlyMap<string, unknown>> {
        await Promise.resolve();
        const gefunden = new Map<string, unknown>();
        for (const s of schluessel) {
            RamSpeicher.pruefe(s);
            const json = this.werte.get(s);
            if (json !== undefined) gefunden.set(s, JSON.parse(json));
        }
        return gefunden;
    }

    async set(schluessel: string, wert: unknown): Promise<void> {
        this.werte.set(schluessel, RamSpeicher.geprueft(schluessel, wert));
    }

    async delete(schluessel: string): Promise<boolean> {
        RamSpeicher.pruefe(schluessel);
        return this.werte.delete(schluessel);
    }

    async liste(praefix: string, grenze = LISTE_MAX): Promise<string[]> {
        return [...this.werte.keys()]
            .filter((k) => k.startsWith(praefix))
            .sort()
            .slice(0, Math.min(grenze, LISTE_MAX));
    }

    async transaktion<T>(sperren: readonly string[], lauf: (tx: IPluginSpeicherTx) => Promise<T>): Promise<T> {
        if (sperren.length === 0) throw new Error('RamSpeicher: Transaktion ohne Sperre');
        const frei: (() => void)[] = [];
        const neu = new Map<string, string | null>();
        let letzte: string | null = null;
        const sperre = async (name: string): Promise<void> => {
            RamSpeicher.pruefe(name);
            if (letzte !== null && name <= letzte) throw new Error('RamSpeicher: Sperren nur aufsteigend');
            letzte = name;
            const vorher = this.schlangen.get(name);
            let los!: () => void;
            const meine = new Promise<void>((fertig) => (los = fertig));
            this.schlangen.set(name, meine);
            frei.push(() => {
                if (this.schlangen.get(name) === meine) this.schlangen.delete(name);
                los();
            });
            await vorher;
        };
        const json = (s: string): string | null | undefined => (neu.has(s) ? neu.get(s) : this.werte.get(s));
        try {
            for (const name of [...new Set(sperren)].sort()) await sperre(name);
            const ergebnis = await lauf({
                sperre,
                viele: async (schluessel) => {
                    await Promise.resolve();
                    const gefunden = new Map<string, unknown>();
                    for (const s of schluessel) {
                        RamSpeicher.pruefe(s);
                        const wert = json(s);
                        if (wert !== null && wert !== undefined) gefunden.set(s, JSON.parse(wert));
                    }
                    return gefunden;
                },
                set: async (s, wert) => void neu.set(s, RamSpeicher.geprueft(s, wert)),
                delete: async (s) => {
                    RamSpeicher.pruefe(s);
                    const da = typeof json(s) === 'string';
                    neu.set(s, null);
                    return da;
                },
                loeschePraefix: async (praefix) => {
                    RamSpeicher.pruefe(praefix);
                    const weg = [...new Set([...this.werte.keys(), ...neu.keys()])].filter(
                        (k) => k.startsWith(praefix) && typeof json(k) === 'string',
                    );
                    for (const k of weg) neu.set(k, null);
                    return weg.length;
                },
            });
            for (const [s, wert] of neu) {
                if (wert === null) this.werte.delete(s);
                else this.werte.set(s, wert);
            }
            return ergebnis;
        } finally {
            for (const los of frei) los();
        }
    }
}

// ---------------------------------------------------------------- Kennels

export interface TestKennel {
    readonly ownerId: string | null;
    readonly editors?: readonly string[];
    readonly viewers?: readonly string[];
    readonly runners?: readonly string[];
    readonly visibility?: string;
    readonly frozen?: boolean;
    readonly besucherSchreibenVon?: string | null;
    readonly dogIds?: readonly string[];
}

export function kennelKopf(id: string, k: TestKennel): PluginKennelKopf {
    const { ownerId, editors = [], viewers = [], runners = [], visibility = 'private', frozen = false } = k;
    return {
        lineageId: id,
        name: id,
        besitzerId: ownerId,
        eingefroren: frozen,
        nurBesitzer: visibility === 'private' && editors.length + viewers.length + runners.length === 0,
        besucherSchreibenVon: k.besucherSchreibenVon ?? null,
        ...(k.dogIds ? { dogIds: k.dogIds } : {}),
        recht: (nutzerId) => {
            const mitarbeit = nutzerId !== null && (ownerId === nutzerId || editors.includes(nutzerId));
            const lesen = visibility === 'public' || (nutzerId !== null && (mitarbeit || viewers.includes(nutzerId) || ownerId === null));
            return {
                mitarbeit,
                lesen,
                ausfuehren: lesen || visibility === 'run-only' || (nutzerId !== null && runners.includes(nutzerId)),
                aendern: mitarbeit && ownerId !== null && !frozen,
                aendernOhneSperre: mitarbeit && ownerId !== null,
            };
        },
    };
}

/** Die Geburtsstempel der Kennels, wie der Server sie fuehrt. */
export class Geburten {
    private readonly stempel = new Map<string, string>();
    private nr = 0;

    async neueGeburt(id: string): Promise<string> {
        const neu = `g${++this.nr}`;
        this.stempel.set(id, neu);
        return neu;
    }

    async geburt(id: string): Promise<string | null> {
        return this.stempel.get(id) ?? null;
    }

    async geburten(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
        return new Map(ids.flatMap((id) => (this.stempel.has(id) ? [[id, this.stempel.get(id)!] as const] : [])));
    }

    async geburtSichern(id: string): Promise<string> {
        return this.stempel.get(id) ?? this.neueGeburt(id);
    }
}

// ---------------------------------------------------------------- Ablage

export function projektAblage(speicher: RamSpeicher, uhr?: () => number): IProjektStore {
    return new PluginProjektStore(speicher, uhr);
}

type Zeile = Record<string, unknown>;
type Wo = Zeile & { pid: string };

const ohneBigint = (z: Zeile): Zeile => Object.fromEntries(Object.entries(z).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : v]));

const KNOTEN_STANDARD = {
    ver: 1,
    geprueftVer: null,
    freigabeVer: null,
    freigabeVon: null,
    nimmtVon: null,
    nimmtSeit: null,
    stufe: null,
    braucht: null,
    fuer: null,
    variante: false,
};
const EREIGNIS_STANDARD = {
    statusVon: null,
    statusNach: null,
    knotenVer: 0,
    text: null,
    versionen: null,
    modell: null,
    wartetAuf: '',
};

class PluginTabellen {
    private readonly store: PluginProjektStore;

    constructor(private readonly speicher: RamSpeicher) {
        this.store = new PluginProjektStore(speicher);
    }

    private async lies(pid: string): Promise<ProjektAbzug | null> {
        const kopf = await this.store.kopf(pid);
        if (!kopf) return null;
        const ereignisse: ProjektEreignisZeile[] = [];
        for (let vorNr = kopf.ereignisNr + 1; vorNr > 1;) {
            const seite = await this.store.ereignisse(pid, { grenze: 1000, mitText: true, vorNr });
            if (seite.length === 0) break;
            ereignisse.push(...seite);
            vorNr = seite[seite.length - 1].nr;
        }
        const nrs = Array.from({ length: kopf.knotenNr }, (_, i) => i + 1);
        return { kopf, knoten: await this.store.knoten(pid, nrs, true), ereignisse, zugaenge: await this.store.zugaenge(pid) };
    }

    private async aendere(pid: string, wie: (p: ProjektAbzug) => Partial<ProjektAbzug>): Promise<void> {
        const alt = await this.lies(pid);
        if (!alt) throw new Error(`Projekt ${pid} fehlt`);
        await this.speicher.delete(`p:${pid}:kopf`);
        await this.speicher.delete(`umzug:${pid}`);
        await this.store.reserviere(pid, 'test', 60_000);
        if (!(await this.store.uebernehme(pid, { ...alt, ...wie(alt) }, 'test', 60_000))) throw new Error('uebernehmen');
    }

    private static passt(z: object, wo: Wo): boolean {
        return Object.entries(wo).every(([feld, soll]) => {
            if (feld === 'pid') return true;
            const ist = (z as Zeile)[feld];
            return soll !== null && typeof soll === 'object' ? ist !== (soll as { not: unknown }).not : ist === soll;
        });
    }

    private static setze<T extends object>(zeilen: readonly T[], where: Wo, data: Zeile): T[] {
        return zeilen.map((z) => (PluginTabellen.passt(z, where) ? { ...z, ...ohneBigint(data) } : z));
    }

    readonly projektKopf = {
        update: ({ where, data }: { where: { pid: string }; data: Partial<ProjektKopfZeile> }) =>
            this.aendere(where.pid, (p) => ({ kopf: { ...p.kopf, ...data } })),
        count: async ({ where }: { where: Wo }) => Number((await this.store.kopf(where.pid)) !== null),
    };

    readonly projektKnoten = {
        createMany: async ({ data }: { data: (Zeile & { pid: string; nr: number })[] }) => {
            if (data.length === 0) return;
            await this.aendere(data[0].pid, (p) => ({
                kopf: { ...p.kopf, knotenNr: Math.max(p.kopf.knotenNr, ...data.map((d) => d.nr)) },
                knoten: [...p.knoten, ...data.map((d) => ({ ...KNOTEN_STANDARD, ...ohneBigint(d) }) as unknown as ProjektKnotenZeile)],
            }));
        },
        update: ({ where, data }: { where: { pid_nr: { pid: string; nr: number } }; data: Zeile }) =>
            this.projektKnoten.updateMany({ where: where.pid_nr, data }),
        updateMany: ({ where, data }: { where: Wo; data: Zeile }) =>
            this.aendere(where.pid, (p) => ({ knoten: PluginTabellen.setze(p.knoten, where, data) })),
        findMany: async ({ where }: { where: Wo }) =>
            ((await this.lies(where.pid))?.knoten ?? []).filter((k) => PluginTabellen.passt(k, where)),
        count: async ({ where }: { where: Wo }) => (await this.projektKnoten.findMany({ where })).length,
    };

    readonly projektEreignis = {
        createMany: async ({ data }: { data: (Zeile & { pid: string; nr: number })[] }) =>
            this.aendere(data[0].pid, (p) => ({
                kopf: { ...p.kopf, ereignisNr: Math.max(p.kopf.ereignisNr, ...data.map((d) => d.nr)) },
                ereignisse: [
                    ...p.ereignisse,
                    ...data.map((d) => ({ ...EREIGNIS_STANDARD, ...ohneBigint(d) }) as unknown as ProjektEreignisZeile),
                ],
            })),
        updateMany: ({ where, data }: { where: Wo; data: Zeile }) =>
            this.aendere(where.pid, (p) => ({ ereignisse: PluginTabellen.setze(p.ereignisse, where, data) })),
        count: async ({ where }: { where: Wo }) => (await this.lies(where.pid))?.ereignisse.length ?? 0,
    };

    readonly projektZugang = { count: async ({ where }: { where: Wo }) => (await this.store.zugaenge(where.pid)).length };

    /** Die Worker, wie sie gespeichert sind (mit Hash). */
    readonly projektWorker = {
        findMany: async ({ where }: { where: Wo }) => [
            ...(await this.speicher.viele(await this.speicher.liste(`p:${where.pid}:w:`))).values(),
        ],
    };
}

/** Die Zeilen der Projekte zum direkten Anfassen. */
export function projektTabellen(speicher: RamSpeicher): PluginTabellen {
    return new PluginTabellen(speicher);
}
