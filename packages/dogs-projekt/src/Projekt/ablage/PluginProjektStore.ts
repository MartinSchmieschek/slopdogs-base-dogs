// PluginProjektStore — die Ablage der Projekte im eigenen Speicher des Plugins `projekt` (IPluginSpeicher mit `viele` und
// `transaktion`). Kennt keine Datenbank: nur Schluessel und JSON-Werte.
//
// Grundidee: Knoten und Ereignisse tragen lueckenlose Nummern, also laesst sich jeder Schluessel ausrechnen. Gelesen wird nur
// ueber feste Schluessel, nie ueber eine Suche. Je 16 Knoten bzw. Ereignisse liegen ohne Langtext in einem Block (die Grenze
// von 64 KB je Wert haelt auch im schlimmsten Fall), Langtexte in eigenen Schluesseln zu hoechstens 10.000 Zeichen.
//
//   p:<pid>:kopf          Kopf, dazu Zaehler (lebende Knoten, Ereignisse am Projekt selbst)
//   p:<pid>:k:<block>     Knoten ohne Langtext      p:<pid>:kt:<nr>:<teil>   ihr Langtext
//   p:<pid>:e:<block>     Ereignisse ohne Langtext  p:<pid>:et:<nr>:<teil>   ihr Langtext   p:<pid>:ev:<nr>  Versionen
//   p:<pid>:i:<nr>:<seite> Verzeichnis: welche Ereignisse (Nummer, Art) ein Knoten hat
//   p:<pid>:zug           Bindungen                 p:<pid>:st               was die Worker in der Hand haben
//   p:<pid>:wl            IDs der Worker, die hier arbeiten
//   w:<wid>               ein Worker mit seinen Projekten; er gehoert seinem Besitzer, nicht einem Projekt
//   g:<wid>               wann er sich zuletzt gemeldet hat
//   z:<kennel>  b:<besitzer>  wb:<besitzer>  l:<0-f>  h:<hash>
//   umzug  umzug:<pid>    was aus den frueheren Tabellen uebernommen ist (ProjektUmzug)
//                         Verzeichnisse: Bindungen je Kennel, Projekte und Worker je Besitzer, Projekte mit Lauscher, Worker je Schluessel
//
// Gleichzeitigkeit: jede Aenderung eines Projekts sperrt zuerst `a:<pid>`; wer ein Verzeichnis aendert, sperrt es danach.
// Die Sperren werden nur aufsteigend genommen (a < k < n < s; `n` = Projekte und Worker eines Besitzers) — das prueft der Speicher, ein Deadlock ist so ausgeschlossen.
import { createHash } from 'node:crypto';
import type { IPluginSpeicherLeser, IPluginSpeicherTx, IPluginTransaktionsSpeicher } from '../host';
import {
    EXKLUSIVE_ZUGANG_ARTEN,
    KNOTEN_RESERVE_PFLICHT,
    MAX_BINDUNGEN_JE_PROJEKT,
    MAX_KNOTEN_JE_PROJEKT,
    MAX_LAUSCHER_JE_PROJEKT,
    type IProjektStore,
    type ProjektAbbruch,
    type ProjektAenderung,
    type ProjektAendernErgebnis,
    type ProjektBindeErgebnis,
    type ProjektEreignisAbfrage,
    type ProjektEreignisNeu,
    type ProjektEreignisZeile,
    type ProjektKnotenFelder,
    type ProjektKnotenNeu,
    type ProjektKnotenSchlank,
    type ProjektKnotenZeile,
    type ProjektKopfNeu,
    type ProjektKopfZeile,
    type ProjektLauscherFaellig,
    type ProjektNrVerweis,
    type ProjektPoolWorker,
    type ProjektStueckZeile,
    type ProjektTxLeser,
    type ProjektWorkerNeu,
    type ProjektWorkerZeile,
    type ProjektZugangArt,
    type ProjektZugangNeu,
    type ProjektZugangZeile,
    type ProjektZuordnung,
} from './IProjektStore';

/** Ein Projekt, wie es aus einer anderen Ablage kommt: Knoten und Ereignisse mit Langtext. */
export interface ProjektAbzug {
    readonly kopf: ProjektKopfZeile;
    readonly knoten: readonly ProjektKnotenZeile[];
    readonly ereignisse: readonly ProjektEreignisZeile[];
    readonly zugaenge: readonly ProjektZugangZeile[];
}

type KopfEreignis = Omit<ProjektEreignisNeu, 'knotenNr'>;
type Kopf = ProjektKopfZeile & { readonly lebende: number; readonly projektEreignisse: number };
/** `teile` = Stuecke des Langtexts, `ereignisse` = Anzahl im Verzeichnis. */
type Knoten = Omit<ProjektKnotenZeile, 'pid' | 'text'> & { readonly teile: number; readonly ereignisse: number };
/** `teile` null = kein Langtext gespeichert; `mitVersionen` = eigener Schluessel. */
type Ereignis = Omit<ProjektEreignisZeile, 'pid' | 'text' | 'versionen'> & {
    readonly teile: number | null;
    readonly mitVersionen: boolean;
};
type Zugang = Omit<ProjektZugangZeile, 'pid'>;
type Worker = Omit<ProjektPoolWorker, 'gesehenAm'> & { readonly schluesselHash: string };
/** true = das Projekt ist uebernommen; sonst wer es gerade uebernimmt, und bis wann. */
type Umzugsmarke = true | { readonly ich: string; readonly bis: number };
type KennelEintrag = { readonly pid: string; readonly art: ProjektZugangArt };

const BLOCK = 16;
const TEXT_TEIL = 10_000;
const VERZEICHNIS_SEITE = 500;
/** Ab so vielen Knoten liest `ereignisse` die Bloecke rueckwaerts statt ueber die Verzeichnisse der Knoten. */
const VERZEICHNIS_BIS_KNOTEN = 200;
/** So viele Ereignis-Bloecke auf einmal beim Rueckwaertslesen; verdoppelt sich je Runde. */
const RUECKWAERTS_START = 4;
const MAX_TIEFE = 200;
/** So viele Werte schreibt `uebernehme` je Transaktion. */
const UMZUG_STAPEL = 100;
const LAUSCHER_FAECHER = [...'0123456789abcdef'];

/** Ohne diese Felder. */
function ohne<T extends object, K extends keyof T>(wert: T, ...felder: readonly K[]): Omit<T, K> {
    const rest: Partial<T> = { ...wert };
    for (const feld of felder) delete rest[feld];
    return rest as Omit<T, K>;
}

/** Traegt ein Ergebnis aus der Transaktion heraus und rollt sie dabei zurueck. */
class Rueckroll<E> {
    constructor(readonly ergebnis: E) {}
}

/** Die Schluessel des Speichers. */
class Schluessel {
    static kopf = (pid: string): string => `${Schluessel.projekt(pid)}kopf`;
    static knoten = (pid: string, nr: number): string => `${Schluessel.projekt(pid)}k:${Schluessel.block(nr)}`;
    static knotenText = (pid: string, nr: number, teil: number): string => `${Schluessel.projekt(pid)}kt:${nr}:${teil}`;
    static ereignis = (pid: string, nr: number): string => `${Schluessel.projekt(pid)}e:${Schluessel.block(nr)}`;
    static ereignisText = (pid: string, nr: number, teil: number): string => `${Schluessel.projekt(pid)}et:${nr}:${teil}`;
    static ereignisVersionen = (pid: string, nr: number): string => `${Schluessel.projekt(pid)}ev:${nr}`;
    static verzeichnis = (pid: string, nr: number, seite: number): string => `${Schluessel.projekt(pid)}i:${nr}:${seite}`;
    static zugaenge = (pid: string): string => `${Schluessel.projekt(pid)}zug`;
    static stuecke = (pid: string): string => `${Schluessel.projekt(pid)}st`;
    static workerListe = (pid: string): string => `${Schluessel.projekt(pid)}wl`;
    static projekt = (pid: string): string => `p:${Schluessel.teil(pid)}:`;
    static kennel = (kennelId: string): string => `z:${Schluessel.teil(kennelId)}`;
    static besitzer = (besitzerId: string): string => `b:${Schluessel.teil(besitzerId)}`;
    static lauscher = (pid: string): string => `l:${createHash('sha256').update(pid).digest('hex')[0]}`;
    static schluesselHash = (hash: string): string => `h:${Schluessel.teil(hash)}`;
    static worker = (wid: string): string => `w:${Schluessel.teil(wid)}`;
    static pool = (besitzerId: string): string => `wb:${Schluessel.teil(besitzerId)}`;
    static gesehen = (wid: string): string => `g:${Schluessel.teil(wid)}`;

    static umzug = (pid: string): string => `umzug:${Schluessel.teil(pid)}`;

    static sperreProjekt = (pid: string): string => `a:${Schluessel.teil(pid)}`;
    static sperreKennel = (kennelId: string): string => `k:${Schluessel.teil(kennelId)}`;
    static sperreBesitzer = (besitzerId: string): string => `n:${Schluessel.teil(besitzerId)}`;
    static sperreLauscher = (pid: string): string => `s:${Schluessel.lauscher(pid)}`;

    static block(nr: number): number {
        return Math.floor((nr - 1) / BLOCK);
    }

    /** Eine fremde Kennung als Teil eines Schluessels; was nicht hineinpasst, als Hash (beginnt mit `h..`, roh nie). */
    private static teil(wert: string): string {
        if (/^[A-Za-z0-9._-]{1,80}$/.test(wert) && !wert.startsWith('h..')) return wert;
        return `h..${createHash('sha256').update(wert).digest('hex')}`;
    }
}

/**
 * Lesen mit Merker und gesammeltes Schreiben. Ohne `tx` nur Lesen. Was gelesen wurde, gilt fuer die Dauer der Arbeit; unter der
 * Projektsperre kann es niemand aendern. Werte im Merker werden nie veraendert, nur ersetzt.
 */
class Arbeit {
    private readonly merker = new Map<string, unknown>();
    private readonly offen = new Map<string, unknown>();

    constructor(
        private readonly quelle: IPluginSpeicherLeser,
        private readonly tx: IPluginSpeicherTx | null = null,
    ) {}

    async lade(schluessel: readonly string[]): Promise<void> {
        const fehlend = [...new Set(schluessel)].filter((s) => !this.merker.has(s));
        if (fehlend.length === 0) return;
        const werte = await this.quelle.viele(fehlend);
        for (const s of fehlend) this.merker.set(s, werte.get(s));
    }

    /** Nur nach `lade`. */
    wert<T>(schluessel: string): T | undefined {
        return this.merker.get(schluessel) as T | undefined;
    }

    async hole<T>(schluessel: string): Promise<T | undefined> {
        await this.lade([schluessel]);
        return this.wert<T>(schluessel);
    }

    setze(schluessel: string, wert: unknown): void {
        this.merker.set(schluessel, wert);
        this.offen.set(schluessel, wert);
    }

    entferne(schluessel: string): void {
        this.setze(schluessel, undefined);
    }

    async schreibe(): Promise<void> {
        if (!this.tx) throw new Error('Projekt-Ablage: Schreiben ohne Transaktion');
        for (const [schluessel, wert] of this.offen) {
            if (wert === undefined) await this.tx.delete(schluessel);
            else await this.tx.set(schluessel, wert);
        }
        this.offen.clear();
    }
}

/** Knoten und Ereignisse eines Projekts lesen und schreiben, auf einer Arbeit. */
class ProjektBestand {
    constructor(
        private readonly arbeit: Arbeit,
        private readonly pid: string,
        /** Zuletzt vergebene Nummern: alles darueber gibt es nicht. */
        private readonly kopf: () => Pick<Kopf, 'knotenNr' | 'ereignisNr'>,
    ) {}

    // ---- Knoten

    async alle(): Promise<Knoten[]> {
        const letzter = this.kopf().knotenNr;
        const schluessel: string[] = [];
        for (let nr = 1; nr <= letzter; nr += BLOCK) schluessel.push(Schluessel.knoten(this.pid, nr));
        await this.arbeit.lade(schluessel);
        return schluessel.flatMap((s) => this.arbeit.wert<readonly Knoten[]>(s) ?? []);
    }

    async knoten(nrs: readonly number[]): Promise<Knoten[]> {
        const gesucht = [...new Set(nrs)].filter((nr) => Number.isSafeInteger(nr) && nr > 0).sort((a, b) => a - b);
        await this.arbeit.lade(gesucht.map((nr) => Schluessel.knoten(this.pid, nr)));
        return gesucht.flatMap((nr) => {
            const k = (this.arbeit.wert<readonly Knoten[]>(Schluessel.knoten(this.pid, nr)) ?? []).find((x) => x.nr === nr);
            return k ? [k] : [];
        });
    }

    async mitText(knoten: readonly Knoten[]): Promise<ProjektKnotenZeile[]> {
        const texte = await this.texte(knoten, (nr, teil) => Schluessel.knotenText(this.pid, nr, teil));
        return knoten.map((k) => ({ ...this.zeile(k), text: texte.get(k.nr) ?? '' }));
    }

    zeile(k: Knoten): ProjektKnotenZeile {
        return { pid: this.pid, ...ohne(k, 'teile', 'ereignisse') };
    }

    async setzeKnoten(k: Knoten, text?: string): Promise<void> {
        const schluessel = Schluessel.knoten(this.pid, k.nr);
        const block = (await this.arbeit.hole<readonly Knoten[]>(schluessel)) ?? [];
        let neu = k;
        if (text !== undefined) {
            const teile = ProjektBestand.zerlege(text);
            teile.forEach((t, i) => this.arbeit.setze(Schluessel.knotenText(this.pid, k.nr, i), t));
            for (let i = teile.length; i < k.teile; i++) this.arbeit.entferne(Schluessel.knotenText(this.pid, k.nr, i));
            neu = { ...k, teile: teile.length };
        }
        const ohne = block.filter((x) => x.nr !== k.nr);
        this.arbeit.setze(
            schluessel,
            [...ohne, neu].sort((a, b) => a.nr - b.nr),
        );
    }

    // ---- Ereignisse

    /** Absteigend nach Nummer, hoechstens `grenze`. */
    async ereignisse(abfrage: ProjektEreignisAbfrage, grenze: number): Promise<Ereignis[]> {
        const bis = Math.min(abfrage.vorNr !== undefined ? abfrage.vorNr - 1 : Infinity, this.kopf().ereignisNr);
        const nrs = abfrage.knotenNrs ? new Set(abfrage.knotenNrs) : null;
        if (nrs && nrs.size <= VERZEICHNIS_BIS_KNOTEN) {
            const je = await this.verzeichnisse([...nrs]);
            const treffer = [...je.values()]
                .flat()
                .filter(([nr, art]) => nr <= bis && (abfrage.art === undefined || art === abfrage.art))
                .map(([nr]) => nr)
                .sort((a, b) => b - a)
                .slice(0, grenze);
            return this.ereignisseNr(treffer);
        }
        const passt = (e: Ereignis): boolean =>
            e.nr <= bis && (!nrs || nrs.has(e.knotenNr)) && (abfrage.art === undefined || e.art === abfrage.art);
        const gefunden: Ereignis[] = [];
        let block = bis >= 1 ? Schluessel.block(bis) : -1;
        for (let breite = RUECKWAERTS_START; block >= 0 && gefunden.length < grenze; breite *= 2) {
            const schluessel: string[] = [];
            for (; block >= 0 && schluessel.length < breite; block--) schluessel.push(Schluessel.ereignis(this.pid, block * BLOCK + 1));
            await this.arbeit.lade(schluessel);
            for (const s of schluessel) gefunden.push(...[...(this.arbeit.wert<readonly Ereignis[]>(s) ?? [])].reverse().filter(passt));
        }
        return gefunden.slice(0, grenze);
    }

    /** Aufsteigend ab der Nummer nach `abNr`. */
    async ereignisseAb(abNr: number, grenze: number): Promise<Ereignis[]> {
        const ab = Math.max(1, abNr + 1);
        const nrs: number[] = [];
        for (let nr = ab; nr <= this.kopf().ereignisNr && nrs.length < grenze; nr++) nrs.push(nr);
        return this.ereignisseNr(nrs);
    }

    async ereignisseJe(knotenNrs: readonly number[], arten: readonly string[]): Promise<Map<number, ProjektEreignisZeile[]>> {
        const verzeichnisse = await this.verzeichnisse(knotenNrs);
        const treffer = [...verzeichnisse.values()].flat().filter(([, art]) => arten.includes(art));
        const zeilen = await this.ereignisZeilen(await this.ereignisseNr(treffer.map(([nr]) => nr).sort((a, b) => b - a)), false);
        const je = new Map<number, ProjektEreignisZeile[]>();
        for (const z of zeilen) je.set(z.knotenNr, [...(je.get(z.knotenNr) ?? []), z]);
        return je;
    }

    async ereignisZeilen(ereignisse: readonly Ereignis[], mitText: boolean): Promise<ProjektEreignisZeile[]> {
        await this.arbeit.lade(ereignisse.filter((e) => e.mitVersionen).map((e) => Schluessel.ereignisVersionen(this.pid, e.nr)));
        const texte = mitText ? await this.texte(ereignisse, (nr, teil) => Schluessel.ereignisText(this.pid, nr, teil)) : null;
        return ereignisse.map((e) => {
            const { teile, mitVersionen, ...rest } = e;
            return {
                pid: this.pid,
                ...rest,
                versionen: mitVersionen ? (this.arbeit.wert<string>(Schluessel.ereignisVersionen(this.pid, e.nr)) ?? null) : null,
                ...(texte ? { text: teile === null ? null : (texte.get(e.nr) ?? '') } : {}),
            };
        });
    }

    /** Haengt ein Ereignis an. Der Kopf (Zaehler) ist Sache des Aufrufers; fuer Knoten 0 zaehlt `projektEreignisse` dort. */
    async neuesEreignis(nr: number, knotenNr: number, e: KopfEreignis, jetzt: number, stelleAmProjekt: number): Promise<void> {
        const teile = e.text === undefined || e.text === null ? null : ProjektBestand.zerlege(e.text);
        teile?.forEach((t, i) => this.arbeit.setze(Schluessel.ereignisText(this.pid, nr, i), t));
        if (e.versionen) this.arbeit.setze(Schluessel.ereignisVersionen(this.pid, nr), e.versionen);
        const ereignis: Ereignis = {
            nr,
            knotenNr,
            art: e.art,
            vonArt: e.vonArt,
            von: e.von,
            am: e.am ?? jetzt,
            statusVon: e.statusVon ?? null,
            statusNach: e.statusNach ?? null,
            knotenVer: e.knotenVer ?? 0,
            kurz: e.kurz,
            modell: e.modell ?? null,
            wartetAuf: e.wartetAuf ?? '',
            teile: teile === null ? null : teile.length,
            mitVersionen: !!e.versionen,
        };
        const schluessel = Schluessel.ereignis(this.pid, nr);
        this.arbeit.setze(schluessel, [...((await this.arbeit.hole<readonly Ereignis[]>(schluessel)) ?? []), ereignis]);

        let stelle = stelleAmProjekt;
        if (knotenNr !== 0) {
            const [k] = await this.knoten([knotenNr]);
            if (!k) throw new Error(`Ereignis an Knoten ${knotenNr}, den es nicht gibt`);
            stelle = k.ereignisse;
            await this.setzeKnoten({ ...k, ereignisse: stelle + 1 });
        }
        const seite = Schluessel.verzeichnis(this.pid, knotenNr, Math.floor(stelle / VERZEICHNIS_SEITE));
        this.arbeit.setze(seite, [...((await this.arbeit.hole<readonly [number, string][]>(seite)) ?? []), [nr, e.art]]);
    }

    private async ereignisseNr(nrs: readonly number[]): Promise<Ereignis[]> {
        await this.arbeit.lade(nrs.map((nr) => Schluessel.ereignis(this.pid, nr)));
        return nrs.flatMap((nr) => {
            const block = this.arbeit.wert<readonly Ereignis[]>(Schluessel.ereignis(this.pid, nr)) ?? [];
            const e = block.find((x) => x.nr === nr);
            return e ? [e] : [];
        });
    }

    /** [Nummer, Art] aller Ereignisse je Knoten. */
    private async verzeichnisse(knotenNrs: readonly number[]): Promise<Map<number, readonly [number, string][]>> {
        const anzahl = new Map((await this.knoten(knotenNrs)).map((k) => [k.nr, k.ereignisse]));
        if (knotenNrs.includes(0)) anzahl.set(0, (await this.arbeit.hole<Kopf>(Schluessel.kopf(this.pid)))?.projektEreignisse ?? 0);
        const seiten = new Map(
            [...anzahl].map(([nr, n]) => [
                nr,
                Array.from({ length: Math.ceil(n / VERZEICHNIS_SEITE) }, (_, s) => Schluessel.verzeichnis(this.pid, nr, s)),
            ]),
        );
        await this.arbeit.lade([...seiten.values()].flat());
        return new Map([...seiten].map(([nr, s]) => [nr, s.flatMap((x) => this.arbeit.wert<[number, string][]>(x) ?? [])]));
    }

    private async texte(
        zeilen: readonly { readonly nr: number; readonly teile: number | null }[],
        schluessel: (nr: number, teil: number) => string,
    ): Promise<Map<number, string>> {
        const je = new Map(zeilen.map((z) => [z.nr, Array.from({ length: z.teile ?? 0 }, (_, i) => schluessel(z.nr, i))]));
        await this.arbeit.lade([...je.values()].flat());
        return new Map([...je].map(([nr, s]) => [nr, s.map((x) => this.arbeit.wert<string>(x) ?? '').join('')]));
    }

    /** Alle Werte eines uebernommenen Projekts ausser Kopf und Bindungen. */
    static ausAbzug(abzug: ProjektAbzug): Map<string, unknown> {
        const pid = abzug.kopf.pid;
        const werte = new Map<string, unknown>();
        const inBlock = (schluessel: string, wert: unknown): void => {
            werte.set(schluessel, [...((werte.get(schluessel) as unknown[] | undefined) ?? []), wert]);
        };
        const text = (wert: string, schluessel: (teil: number) => string): number => {
            const teile = ProjektBestand.zerlege(wert);
            teile.forEach((t, i) => werte.set(schluessel(i), t));
            return teile.length;
        };
        const stelle = new Map<number, number>();
        for (const e of [...abzug.ereignisse].sort((a, b) => a.nr - b.nr)) {
            const { text: langtext, versionen } = e;
            const teile = langtext == null ? null : text(langtext, (i) => Schluessel.ereignisText(pid, e.nr, i));
            if (versionen) werte.set(Schluessel.ereignisVersionen(pid, e.nr), versionen);
            inBlock(Schluessel.ereignis(pid, e.nr), {
                ...ohne(e, 'pid', 'text', 'versionen'),
                teile,
                mitVersionen: !!versionen,
            } satisfies Ereignis);
            const n = stelle.get(e.knotenNr) ?? 0;
            stelle.set(e.knotenNr, n + 1);
            inBlock(Schluessel.verzeichnis(pid, e.knotenNr, Math.floor(n / VERZEICHNIS_SEITE)), [e.nr, e.art]);
        }
        for (const k of [...abzug.knoten].sort((a, b) => a.nr - b.nr)) {
            const teile = text(k.text ?? '', (i) => Schluessel.knotenText(pid, k.nr, i));
            inBlock(Schluessel.knoten(pid, k.nr), { ...ohne(k, 'pid', 'text'), teile, ereignisse: stelle.get(k.nr) ?? 0 } satisfies Knoten);
        }
        return werte;
    }

    private static zerlege(text: string): string[] {
        const teile: string[] = [];
        for (let i = 0; i < text.length; i += TEXT_TEIL) teile.push(text.slice(i, i + TEXT_TEIL));
        return teile;
    }
}

/** Ein Projekt unter seiner Sperre. */
class ProjektArbeit {
    readonly bestand: ProjektBestand;

    private constructor(
        readonly tx: IPluginSpeicherTx,
        readonly arbeit: Arbeit,
        private stand: Kopf,
        readonly jetzt: number,
    ) {
        this.bestand = new ProjektBestand(arbeit, stand.pid, () => this.stand);
    }

    static async oeffne(tx: IPluginSpeicherTx, pid: string, jetzt: number): Promise<ProjektArbeit | null> {
        const arbeit = new Arbeit(tx, tx);
        const kopf = await arbeit.hole<Kopf>(Schluessel.kopf(pid));
        return kopf ? new ProjektArbeit(tx, arbeit, kopf, jetzt) : null;
    }

    get kopf(): Kopf {
        return this.stand;
    }

    setzeKopf(felder: Partial<Kopf>): void {
        this.stand = { ...this.stand, ...felder };
        this.arbeit.setze(Schluessel.kopf(this.stand.pid), this.stand);
    }

    /** Ein Ereignis an einem Knoten (0 = am Projekt selbst); vergibt die naechste Nummer. */
    async ereignis(e: KopfEreignis, knotenNr = 0): Promise<number> {
        const nr = this.stand.ereignisNr + 1;
        const amProjekt = this.stand.projektEreignisse;
        this.setzeKopf({ ereignisNr: nr, ...(knotenNr === 0 ? { projektEreignisse: amProjekt + 1 } : {}) });
        await this.bestand.neuesEreignis(nr, knotenNr, e, this.jetzt, amProjekt);
        return nr;
    }

    async zugaenge(): Promise<readonly Zugang[]> {
        return (await this.arbeit.hole<readonly Zugang[]>(Schluessel.zugaenge(this.stand.pid))) ?? [];
    }

    setzeZugaenge(zugaenge: readonly Zugang[]): void {
        this.arbeit.setze(Schluessel.zugaenge(this.stand.pid), zugaenge);
    }
}

export class PluginProjektStore implements IProjektStore {
    readonly name = 'plugin';

    /** @param uhr ms seit Epoche — ersetzbar fuer Tests. */
    constructor(
        private readonly speicher: IPluginTransaktionsSpeicher,
        private readonly uhr: () => number = () => Date.now(),
    ) {}

    // ------------------------------------------------------------------ Kopf

    async kopf(pid: string): Promise<ProjektKopfZeile | null> {
        return (await this.koepfe([pid]))[0] ?? null;
    }

    async koepfeVonBesitzer(besitzerId: string): Promise<ProjektKopfZeile[]> {
        return this.koepfe(await this.pidsVon(besitzerId));
    }

    async koepfe(pids: readonly string[]): Promise<ProjektKopfZeile[]> {
        const werte = await this.speicher.viele([...new Set(pids)].map(Schluessel.kopf));
        return ([...werte.values()] as Kopf[]).map(PluginProjektStore.kopfZeile).sort((a, b) => a.angelegtAm - b.angelegtAm);
    }

    async anlegen(neu: ProjektKopfNeu): Promise<'angelegt' | 'vorhanden'> {
        const jetzt = this.uhr();
        return this.speicher.transaktion([Schluessel.sperreProjekt(neu.pid), Schluessel.sperreBesitzer(neu.besitzerId)], async (tx) => {
            const arbeit = new Arbeit(tx, tx);
            if (await arbeit.hole(Schluessel.kopf(neu.pid))) return 'vorhanden';
            const kopf: Kopf = {
                pid: neu.pid,
                titel: neu.titel,
                besitzerId: neu.besitzerId,
                einstellung: neu.einstellung,
                knotenNr: 0,
                ereignisNr: 0,
                angelegtAm: jetzt,
                geaendertAm: jetzt,
                lebende: 0,
                projektEreignisse: 0,
            };
            arbeit.setze(Schluessel.kopf(neu.pid), kopf);
            const eigene = Schluessel.besitzer(neu.besitzerId);
            arbeit.setze(eigene, [...((await arbeit.hole<readonly string[]>(eigene)) ?? []), neu.pid]);
            await arbeit.schreibe();
            return 'angelegt';
        });
    }

    async aendereKopf(
        pid: string,
        felder: { readonly titel?: string; readonly einstellung?: string },
        ereignis: KopfEreignis,
    ): Promise<boolean> {
        return this.amProjekt(pid, false, async (p) => {
            p.setzeKopf({
                ...(felder.titel !== undefined ? { titel: felder.titel } : {}),
                ...(felder.einstellung !== undefined ? { einstellung: felder.einstellung } : {}),
            });
            await p.ereignis(ereignis);
            return true;
        });
    }

    async zaehleVonBesitzer(besitzerId: string): Promise<number> {
        return (await this.pidsVon(besitzerId)).length;
    }

    // ------------------------------------------------------------------ Knoten und Ereignisse lesen

    async schlank(pid: string): Promise<ProjektKnotenSchlank[]> {
        const bestand = await this.bestand(pid);
        return ((await bestand?.alle()) ?? []).map((k) => ({
            nr: k.nr,
            elternNr: k.elternNr,
            art: k.art,
            status: k.status,
            wartetAuf: k.wartetAuf,
            titel: k.titel,
            fuer: k.fuer,
            variante: k.variante,
        }));
    }

    async knoten(pid: string, nrs: readonly number[], mitText: boolean): Promise<ProjektKnotenZeile[]> {
        const bestand = new ProjektBestand(new Arbeit(this.speicher), pid, PluginProjektStore.ohneKopf);
        const knoten = await bestand.knoten(nrs);
        return mitText ? bestand.mitText(knoten) : knoten.map((k) => bestand.zeile(k));
    }

    async wartet(pid: string, auf: string, grenze: number, vorGeaendertAm?: number, vorNr?: number): Promise<ProjektKnotenZeile[]> {
        const bestand = await this.bestand(pid);
        if (!bestand) return [];
        const davor = (k: Knoten): boolean =>
            vorGeaendertAm === undefined ||
            k.geaendertAm < vorGeaendertAm ||
            (vorNr !== undefined && k.geaendertAm === vorGeaendertAm && k.nr < vorNr);
        return (await bestand.alle())
            .filter((k) => k.wartetAuf === auf && !(k.art === 'aufgabe' && k.status === 'rueckfrage') && davor(k))
            .sort((a, b) => b.geaendertAm - a.geaendertAm || b.nr - a.nr)
            .slice(0, PluginProjektStore.grenze(grenze))
            .map((k) => bestand.zeile(k));
    }

    lesend(kopf: ProjektKopfZeile): ProjektTxLeser {
        // Gelesen wird bis zu den Nummern, die der Aufrufer kennt.
        const arbeit = new Arbeit(this.speicher);
        return PluginProjektStore.leser(arbeit, new ProjektBestand(arbeit, kopf.pid, () => kopf), kopf);
    }

    async ereignisse(pid: string, abfrage: ProjektEreignisAbfrage): Promise<ProjektEreignisZeile[]> {
        if (abfrage.knotenNrs?.length === 0) return [];
        const bestand = await this.bestand(pid);
        if (!bestand) return [];
        const gefunden = await bestand.ereignisse(abfrage, PluginProjektStore.grenze(abfrage.grenze));
        return bestand.ereignisZeilen(gefunden, abfrage.mitText === true);
    }

    async ereignisseAb(pid: string, abNr: number, grenze: number): Promise<ProjektEreignisZeile[]> {
        const bestand = await this.bestand(pid);
        if (!bestand) return [];
        return bestand.ereignisZeilen(await bestand.ereignisseAb(abNr, PluginProjektStore.grenze(grenze)), false);
    }

    // ------------------------------------------------------------------ Schreiben in einer Transaktion

    async aendere<T>(
        pid: string,
        plane: (leser: ProjektTxLeser) => Promise<ProjektAenderung<T> | ProjektAbbruch>,
    ): Promise<ProjektAendernErgebnis<T>> {
        return this.amProjekt<ProjektAendernErgebnis<T>>(pid, { ok: false, fehler: 'nicht_gefunden' }, async (p) => {
            const plan = await plane(PluginProjektStore.leser(p.arbeit, p.bestand, PluginProjektStore.kopfZeile(p.kopf)));
            if ('abbruch' in plan) {
                throw new Rueckroll({ ok: false, fehler: plan.fehler, abbruch: true, grund: plan.grund, aktuell: plan.aktuell } as const);
            }
            let lebende = p.kopf.lebende;
            for (const u of plan.knoten ?? []) {
                const [alt] = await p.bestand.knoten([u.nr]);
                if (!alt || alt.status !== u.erwartet.status || alt.ver !== u.erwartet.ver) {
                    const aktuell = alt ? p.bestand.zeile(alt) : null;
                    throw new Rueckroll({ ok: false, fehler: 'konflikt', konflikt: true, nr: u.nr, aktuell } as const);
                }
                const neu = PluginProjektStore.geaendert(alt, u.setze, p.jetzt);
                lebende += Number(neu.status !== 'verworfen') - Number(alt.status !== 'verworfen');
                await p.bestand.setzeKnoten(neu, u.setze.text);
            }

            // Gezaehlt unter der Sperre und nach den Updates dieser Aenderung: Verworfenes zaehlt nicht, die Pflicht-Ops
            // (plan.reserve) duerfen bis in die Reserve.
            const neue = plan.neu ?? [];
            const hoechstens = MAX_KNOTEN_JE_PROJEKT + (plan.reserve === true ? KNOTEN_RESERVE_PFLICHT : 0);
            if (neue.length > 0 && lebende + neue.length > hoechstens) {
                throw new Rueckroll({ ok: false, fehler: 'ungueltig', abbruch: true, grund: 'zu_viele_knoten' } as const);
            }
            if (plan.stuecke) await PluginProjektStore.stueckeAendern(p, plan.stuecke);

            const knotenNrs = neue.map((_, i) => p.kopf.knotenNr + 1 + i);
            const nr = (v: ProjektNrVerweis): number => PluginProjektStore.aufloesen(v, knotenNrs);
            for (const [i, k] of neue.entries()) {
                await p.bestand.setzeKnoten(PluginProjektStore.neuerKnoten(knotenNrs[i], k, nr, p.jetzt), k.text);
                if (k.status !== 'verworfen') lebende++;
            }
            p.setzeKopf({ knotenNr: p.kopf.knotenNr + neue.length, lebende });
            const ereignisNrs: number[] = [];
            for (const e of plan.ereignisse ?? []) ereignisNrs.push(await p.ereignis(e, nr(e.knotenNr)));
            return { ok: true, wert: plan.wert, knotenNrs, ereignisNrs };
        });
    }

    // ------------------------------------------------------------------ Bindungen

    async zugaenge(pid: string): Promise<ProjektZugangZeile[]> {
        return PluginProjektStore.zugangZeilen(pid, (await this.speicher.get(Schluessel.zugaenge(pid))) as Zugang[] | undefined);
    }

    async zugaengeVonKennel(kennelId: string): Promise<ProjektZugangZeile[]> {
        const eintraege = ((await this.speicher.get(Schluessel.kennel(kennelId))) as KennelEintrag[] | undefined) ?? [];
        const werte = await this.speicher.viele(eintraege.map((e) => Schluessel.zugaenge(e.pid)));
        return eintraege
            .flatMap((e) => PluginProjektStore.zugangZeilen(e.pid, werte.get(Schluessel.zugaenge(e.pid)) as Zugang[] | undefined))
            .filter((z) => z.kennelId === kennelId)
            .sort((a, b) => a.angelegtAm - b.angelegtAm);
    }

    async zugang(pid: string, kennelId: string): Promise<ProjektZugangZeile | null> {
        return (await this.zugaenge(pid)).find((z) => z.kennelId === kennelId) ?? null;
    }

    async binde(zeile: ProjektZugangNeu, ereignis?: KopfEreignis): Promise<ProjektBindeErgebnis> {
        return this.amProjekt<ProjektBindeErgebnis>(zeile.pid, 'nicht_gefunden', async (p) => {
            const zugaenge = await p.zugaenge();
            if (zugaenge.some((z) => z.kennelId === zeile.kennelId)) throw new Rueckroll('vorhanden');
            const lauscher = zeile.art === 'lauscher';
            await p.tx.sperre(Schluessel.sperreKennel(zeile.kennelId));
            const schluessel = Schluessel.kennel(zeile.kennelId);
            const amKennel = (await p.arbeit.hole<readonly KennelEintrag[]>(schluessel)) ?? [];
            if (!lauscher && amKennel.some((e) => EXKLUSIVE_ZUGANG_ARTEN.includes(e.art))) throw new Rueckroll('vergeben');
            const gleiche = zugaenge.filter((z) => (z.art === 'lauscher') === lauscher).length;
            if (gleiche >= (lauscher ? MAX_LAUSCHER_JE_PROJEKT : MAX_BINDUNGEN_JE_PROJEKT)) throw new Rueckroll('zu_viele');
            p.setzeZugaenge([
                ...zugaenge,
                {
                    kennelId: zeile.kennelId,
                    art: zeile.art,
                    geburt: zeile.geburt,
                    gebundenVon: zeile.gebundenVon,
                    gebundenAls: zeile.gebundenAls,
                    arten: zeile.arten ?? null,
                    gemeldetBis: 0,
                    sperreBis: 0,
                    fehlerFolge: 0,
                    letzterLaufAm: null,
                    angelegtAm: p.jetzt,
                },
            ]);
            p.arbeit.setze(schluessel, [...amKennel, { pid: zeile.pid, art: zeile.art }]);
            if (lauscher) await PluginProjektStore.lauscherVerzeichnis(p, true);
            if (ereignis) await p.ereignis(ereignis);
            return 'angelegt';
        });
    }

    async bindeNeu(
        pid: string,
        kennelId: string,
        neu: { readonly geburt: string; readonly gebundenVon: string; readonly gebundenAls: string },
        ereignis?: KopfEreignis,
    ): Promise<boolean> {
        return this.amProjekt(pid, false, async (p) => {
            const zugaenge = await p.zugaenge();
            if (!zugaenge.some((z) => z.kennelId === kennelId)) throw new Rueckroll(false);
            const { geburt, gebundenVon, gebundenAls } = neu;
            p.setzeZugaenge(zugaenge.map((z) => (z.kennelId === kennelId ? { ...z, geburt, gebundenVon, gebundenAls } : z)));
            if (ereignis) await p.ereignis(ereignis);
            return true;
        });
    }

    async loese(pid: string, kennelId: string, ereignis?: KopfEreignis): Promise<boolean> {
        return this.zugangEntfernen(pid, kennelId, () => true, ereignis);
    }

    async loeseWenn(
        pid: string,
        kennelId: string,
        erwartet: { readonly art: ProjektZugangArt; readonly geburt: string; readonly gebundenVon: string },
        ereignis?: KopfEreignis,
    ): Promise<boolean> {
        const wie = (z: Zugang): boolean =>
            z.art === erwartet.art && z.geburt === erwartet.geburt && z.gebundenVon === erwartet.gebundenVon;
        return this.zugangEntfernen(pid, kennelId, wie, ereignis);
    }

    // ------------------------------------------------------------------ Lauscher-Merker

    async lauscherFaellig(): Promise<ProjektLauscherFaellig[]> {
        const faecher = await this.speicher.viele(LAUSCHER_FAECHER.map((f) => `l:${f}`));
        const pids = ([...faecher.values()] as string[][]).flat();
        const werte = await this.speicher.viele(pids.flatMap((pid) => [Schluessel.kopf(pid), Schluessel.zugaenge(pid)]));
        return pids.flatMap((pid) => {
            const kopf = werte.get(Schluessel.kopf(pid)) as Kopf | undefined;
            if (!kopf) return [];
            return PluginProjektStore.zugangZeilen(pid, werte.get(Schluessel.zugaenge(pid)) as Zugang[] | undefined)
                .filter((z) => z.art === 'lauscher' && z.gemeldetBis < kopf.ereignisNr)
                .map((z) => ({ ...z, ereignisNr: kopf.ereignisNr }));
        });
    }

    async beanspruche(pid: string, kennelId: string, bisNr: number, jetzt: number, sperreMs: number): Promise<boolean> {
        return this.lauscherAendern(pid, kennelId, (z) =>
            z.gemeldetBis < bisNr && z.sperreBis < jetzt ? { ...z, sperreBis: jetzt + sperreMs } : null,
        );
    }

    async gemeldet(pid: string, kennelId: string, bisNr: number, sperreBis: number, laufAm?: number): Promise<void> {
        await this.lauscherAendern(pid, kennelId, (z) =>
            z.gemeldetBis <= bisNr
                ? { ...z, gemeldetBis: bisNr, sperreBis, fehlerFolge: 0, letzterLaufAm: laufAm ?? z.letzterLaufAm }
                : null,
        );
    }

    async fehlgeschlagen(pid: string, kennelId: string, sperreBis: number, ueberspringenBis?: number, laufAm?: number): Promise<void> {
        await this.lauscherAendern(pid, kennelId, (z) => ({
            ...z,
            sperreBis,
            letzterLaufAm: laufAm ?? z.letzterLaufAm,
            ...(ueberspringenBis === undefined ? { fehlerFolge: z.fehlerFolge + 1 } : { fehlerFolge: 0, gemeldetBis: ueberspringenBis }),
        }));
    }

    // ------------------------------------------------------------------ Loeschen

    async loesche(pid: string): Promise<boolean> {
        return this.amProjekt(pid, false, async (p) => {
            const zugaenge = await p.zugaenge();
            const sperren = zugaenge.map((z) => Schluessel.sperreKennel(z.kennelId)).sort(PluginProjektStore.vergleiche);
            for (const s of sperren) await p.tx.sperre(s);
            for (const z of zugaenge)
                await PluginProjektStore.ausListe<KennelEintrag>(p.arbeit, Schluessel.kennel(z.kennelId), (e) => e.pid === pid);
            await p.tx.sperre(Schluessel.sperreBesitzer(p.kopf.besitzerId));
            await PluginProjektStore.ausListe<string>(p.arbeit, Schluessel.besitzer(p.kopf.besitzerId), (x) => x === pid);
            if (zugaenge.some((z) => z.art === 'lauscher')) await PluginProjektStore.lauscherVerzeichnis(p, false);
            for (const wid of (await p.arbeit.hole<readonly string[]>(Schluessel.workerListe(pid))) ?? []) {
                await PluginProjektStore.projektAmWorker(p, wid, false);
            }
            p.arbeit.entferne(Schluessel.kopf(pid));
            await p.arbeit.schreibe();
            await p.tx.loeschePraefix(Schluessel.projekt(pid));
            return true;
        });
    }

    // ------------------------------------------------------------------ Uebernehmen

    /**
     * Ein Projekt zum Uebernehmen reservieren. `ich` = Kennung dieses Versuchs; sie gilt `fristMs`, jedes Schreiben in `uebernehme`
     * verlaengert sie. 'fertig' = schon uebernommen (auch, wenn es inzwischen geloescht ist).
     */
    async reserviere(pid: string, ich: string, fristMs: number): Promise<'meins' | 'besetzt' | 'fertig'> {
        return this.speicher.transaktion([Schluessel.sperreProjekt(pid)], async (tx) => {
            const marke = (await tx.viele([Schluessel.umzug(pid)])).get(Schluessel.umzug(pid)) as Umzugsmarke | undefined;
            if (marke === true) return 'fertig';
            if (marke && marke.bis > this.uhr()) return 'besetzt';
            await tx.set(Schluessel.umzug(pid), { ich, bis: this.uhr() + fristMs } satisfies Umzugsmarke);
            return 'meins';
        });
    }

    /** Die Reservierung zurueckgeben: der naechste Versuch darf sofort. */
    async gibFrei(pid: string, ich: string): Promise<void> {
        await this.speicher.transaktion([Schluessel.sperreProjekt(pid)], async (tx) => {
            if (await PluginProjektStore.reserviertVon(tx, pid, ich)) await tx.delete(Schluessel.umzug(pid));
        });
    }

    /**
     * Ein reserviertes Projekt aus einer anderen Ablage uebernehmen; null = dort gibt es keins. Knoten und Ereignisse zuerst,
     * stapelweise: ohne Kopf sieht sie niemand. Dann Kopf, Bindungen, Verzeichnisse und die Marke in einer Transaktion: erst damit
     * gibt es das Projekt hier, und nie ohne die Marke. Jede Transaktion prueft die Reservierung; false = ein anderer hat sie.
     */
    async uebernehme(pid: string, abzug: ProjektAbzug | null, ich: string, fristMs: number): Promise<boolean> {
        const werte = abzug ? [...ProjektBestand.ausAbzug(abzug)] : [];
        for (let i = 0; i < werte.length; i += UMZUG_STAPEL) {
            const noch = await this.speicher.transaktion([Schluessel.sperreProjekt(pid)], async (tx) => {
                if (!(await PluginProjektStore.reserviertVon(tx, pid, ich))) return false;
                for (const [schluessel, wert] of werte.slice(i, i + UMZUG_STAPEL)) await tx.set(schluessel, wert);
                await tx.set(Schluessel.umzug(pid), { ich, bis: this.uhr() + fristMs } satisfies Umzugsmarke);
                return true;
            });
            if (!noch) return false;
        }
        return this.speicher.transaktion([Schluessel.sperreProjekt(pid)], async (tx) => {
            if (!(await PluginProjektStore.reserviertVon(tx, pid, ich))) return false;
            const arbeit = new Arbeit(tx, tx);
            arbeit.setze(Schluessel.umzug(pid), true satisfies Umzugsmarke);
            if (!abzug) {
                await arbeit.schreibe();
                return true;
            }
            const { kopf, zugaenge } = abzug;
            const dazu = async <T>(schluessel: string, eintrag: T, gleich: (x: T) => boolean): Promise<void> => {
                const liste = (await arbeit.hole<readonly T[]>(schluessel)) ?? [];
                arbeit.setze(schluessel, [...liste.filter((x) => !gleich(x)), eintrag]);
            };
            const kennels = [...zugaenge].sort((a, b) =>
                PluginProjektStore.vergleiche(Schluessel.sperreKennel(a.kennelId), Schluessel.sperreKennel(b.kennelId)),
            );
            for (const z of kennels) {
                await tx.sperre(Schluessel.sperreKennel(z.kennelId));
                await dazu<KennelEintrag>(Schluessel.kennel(z.kennelId), { pid, art: z.art }, (x) => x.pid === pid);
            }
            await tx.sperre(Schluessel.sperreBesitzer(kopf.besitzerId));
            await dazu<string>(Schluessel.besitzer(kopf.besitzerId), pid, (x) => x === pid);
            if (zugaenge.some((z) => z.art === 'lauscher')) {
                await tx.sperre(Schluessel.sperreLauscher(pid));
                await dazu<string>(Schluessel.lauscher(pid), pid, (x) => x === pid);
            }
            arbeit.setze(
                Schluessel.zugaenge(pid),
                zugaenge.map((z) => ohne(z, 'pid')),
            );
            arbeit.setze(Schluessel.kopf(pid), {
                ...kopf,
                lebende: abzug.knoten.filter((k) => k.status !== 'verworfen').length,
                projektEreignisse: abzug.ereignisse.filter((e) => e.knotenNr === 0).length,
            } satisfies Kopf);
            await arbeit.schreibe();
            return true;
        });
    }

    // ------------------------------------------------------------------ Worker

    async workerVon(pid: string): Promise<ProjektWorkerZeile[]> {
        return PluginProjektStore.alleWorker(new Arbeit(this.speicher), pid);
    }

    async poolVon(besitzerId: string): Promise<ProjektPoolWorker[]> {
        const arbeit = new Arbeit(this.speicher);
        return PluginProjektStore.ausPool(arbeit, (await arbeit.hole<readonly string[]>(Schluessel.pool(besitzerId))) ?? []);
    }

    async workerZuSchluessel(schluesselHash: string): Promise<ProjektPoolWorker | null> {
        const arbeit = new Arbeit(this.speicher);
        const wid = await arbeit.hole<string>(Schluessel.schluesselHash(schluesselHash));
        return wid ? PluginProjektStore.einer(arbeit, wid, schluesselHash) : null;
    }

    async stueckeVon(pid: string): Promise<ProjektStueckZeile[]> {
        return PluginProjektStore.stuecke(new Arbeit(this.speicher), pid);
    }

    async workerAnlegen(neu: ProjektWorkerNeu, hoechstens: number): Promise<'angelegt' | 'zu_viele'> {
        return this.amPool(neu.angelegtVon, async (arbeit) => {
            const liste = (await arbeit.hole<readonly string[]>(Schluessel.pool(neu.angelegtVon))) ?? [];
            if (liste.length >= hoechstens) return 'zu_viele';
            arbeit.setze(Schluessel.worker(neu.wid), { ...neu, angelegtAm: this.uhr(), projekte: [] } satisfies Worker);
            arbeit.setze(Schluessel.pool(neu.angelegtVon), [...liste, neu.wid]);
            arbeit.setze(Schluessel.schluesselHash(neu.schluesselHash), neu.wid);
            return 'angelegt';
        });
    }

    async workerAendern(
        besitzerId: string,
        wid: string,
        felder: Parameters<IProjektStore['workerAendern']>[2],
    ): Promise<ProjektPoolWorker | null> {
        return this.amPool(besitzerId, async (arbeit) => {
            const alt = await arbeit.hole<Worker>(Schluessel.worker(wid));
            if (alt?.angelegtVon !== besitzerId) return null;
            const neu: Worker = {
                ...alt,
                name: felder.name ?? alt.name,
                rollen: felder.rollen ?? alt.rollen,
                einweisung: felder.einweisung ?? alt.einweisung,
                modell: felder.modell ?? alt.modell,
                stufe: felder.stufe ?? alt.stufe,
                kann: felder.kann ?? alt.kann,
                gleichzeitig: felder.gleichzeitig ?? alt.gleichzeitig,
                schluesselHash: felder.schluesselHash ?? alt.schluesselHash,
            };
            arbeit.setze(Schluessel.worker(wid), neu);
            if (neu.schluesselHash !== alt.schluesselHash) {
                arbeit.entferne(Schluessel.schluesselHash(alt.schluesselHash));
                arbeit.setze(Schluessel.schluesselHash(neu.schluesselHash), wid);
            }
            return PluginProjektStore.einer(arbeit, wid);
        });
    }

    async workerEntfernen(besitzerId: string, wid: string): Promise<ProjektPoolWorker | null> {
        return this.amPool(besitzerId, async (arbeit) => {
            const alt = await arbeit.hole<Worker>(Schluessel.worker(wid));
            if (alt?.angelegtVon !== besitzerId) return null;
            const war = await PluginProjektStore.einer(arbeit, wid);
            arbeit.entferne(Schluessel.schluesselHash(alt.schluesselHash));
            arbeit.entferne(Schluessel.worker(wid));
            arbeit.entferne(Schluessel.gesehen(wid));
            await PluginProjektStore.ausListe<string>(arbeit, Schluessel.pool(besitzerId), (x) => x === wid);
            return war;
        });
    }

    async workerZuordnen(
        pid: string,
        wid: string,
        hoechstens: { readonly worker: number; readonly projekte: number },
        ereignis: KopfEreignis,
    ): Promise<ProjektZuordnung> {
        return this.amProjekt<ProjektZuordnung>(pid, 'nicht_gefunden', async (p) => {
            await p.tx.sperre(Schluessel.sperreBesitzer(p.kopf.besitzerId));
            const worker = await p.arbeit.hole<Worker>(Schluessel.worker(wid));
            if (worker?.angelegtVon !== p.kopf.besitzerId) throw new Rueckroll('nicht_gefunden');
            // Nur die, die es noch gibt: ein Abbruch beim Entfernen kann einen Verweis stehen lassen.
            const liste = (await PluginProjektStore.alleWorker(p.arbeit, pid)).map((w) => w.wid);
            if (liste.includes(wid)) throw new Rueckroll('vorhanden');
            if (liste.length >= hoechstens.worker) throw new Rueckroll('zu_viele');
            if (worker.projekte.length >= hoechstens.projekte) throw new Rueckroll('zu_viele_projekte');
            p.arbeit.setze(Schluessel.workerListe(pid), [...liste, wid]);
            await PluginProjektStore.projektAmWorker(p, wid, true);
            await p.ereignis(ereignis);
            return 'zugeordnet';
        });
    }

    async workerHerausnehmen(pid: string, wid: string, ereignis: KopfEreignis): Promise<boolean> {
        return this.amProjekt(pid, false, async (p) => {
            const liste = (await p.arbeit.hole<readonly string[]>(Schluessel.workerListe(pid))) ?? [];
            if (!liste.includes(wid)) throw new Rueckroll(false);
            await p.tx.sperre(Schluessel.sperreBesitzer(p.kopf.besitzerId));
            await PluginProjektStore.projektAmWorker(p, wid, false);
            await PluginProjektStore.ausListe<string>(p.arbeit, Schluessel.workerListe(pid), (x) => x === wid);
            await p.ereignis(ereignis);
            return true;
        });
    }

    async workerGesehen(wid: string, jetzt: number): Promise<void> {
        // Ohne Sperre: ein Zeitstempel in einem eigenen Schluessel, der letzte gewinnt.
        if (await this.speicher.get(Schluessel.worker(wid))) await this.speicher.set(Schluessel.gesehen(wid), jetzt);
    }

    // ------------------------------------------------------------------ intern

    /** Eine Aenderung an einem Projekt: Sperre, lesen, `lauf`, alles schreiben. Kein Kopf → `fehlt`. Rueckroll → nichts geschrieben. */
    private async amProjekt<T>(pid: string, fehlt: T, lauf: (p: ProjektArbeit) => Promise<T>, beruehrt = true): Promise<T> {
        const jetzt = this.uhr();
        try {
            return await this.speicher.transaktion([Schluessel.sperreProjekt(pid)], async (tx) => {
                const p = await ProjektArbeit.oeffne(tx, pid, jetzt);
                if (!p) return fehlt;
                if (beruehrt) p.setzeKopf({ geaendertAm: jetzt });
                const ergebnis = await lauf(p);
                await p.arbeit.schreibe();
                return ergebnis;
            });
        } catch (e) {
            if (e instanceof Rueckroll) return e.ergebnis as T;
            throw e;
        }
    }

    /** Eine Aenderung am Pool eines Besitzers, unter derselben Sperre wie die Liste seiner Projekte. */
    private amPool<T>(besitzerId: string, lauf: (arbeit: Arbeit) => Promise<T>): Promise<T> {
        return this.speicher.transaktion([Schluessel.sperreBesitzer(besitzerId)], async (tx) => {
            const arbeit = new Arbeit(tx, tx);
            const ergebnis = await lauf(arbeit);
            await arbeit.schreibe();
            return ergebnis;
        });
    }

    private async zugangEntfernen(
        pid: string,
        kennelId: string,
        passt: (z: Zugang) => boolean,
        ereignis: KopfEreignis | undefined,
    ): Promise<boolean> {
        return this.amProjekt(pid, false, async (p) => {
            const zugaenge = await p.zugaenge();
            const weg = zugaenge.find((z) => z.kennelId === kennelId);
            if (!weg || !passt(weg)) throw new Rueckroll(false);
            const rest = zugaenge.filter((z) => z !== weg);
            p.setzeZugaenge(rest);
            await p.tx.sperre(Schluessel.sperreKennel(kennelId));
            await PluginProjektStore.ausListe<KennelEintrag>(p.arbeit, Schluessel.kennel(kennelId), (e) => e.pid === pid);
            if (weg.art === 'lauscher' && !rest.some((z) => z.art === 'lauscher')) await PluginProjektStore.lauscherVerzeichnis(p, false);
            if (ereignis) await p.ereignis(ereignis);
            return true;
        });
    }

    /** Merker eines Lauschers bedingt aendern; `geaendertAm` des Projekts bleibt. false = kein Lauscher oder Bedingung nicht erfuellt. */
    private async lauscherAendern(pid: string, kennelId: string, aendere: (z: Zugang) => Zugang | null): Promise<boolean> {
        return this.amProjekt(
            pid,
            false,
            async (p) => {
                const zugaenge = await p.zugaenge();
                const alt = zugaenge.find((z) => z.kennelId === kennelId && z.art === 'lauscher');
                const neu = alt ? aendere(alt) : null;
                if (!neu) return false;
                p.setzeZugaenge(zugaenge.map((z) => (z === alt ? neu : z)));
                return true;
            },
            false,
        );
    }

    private async pidsVon(besitzerId: string): Promise<readonly string[]> {
        return ((await this.speicher.get(Schluessel.besitzer(besitzerId))) as string[] | undefined) ?? [];
    }

    private async bestand(pid: string): Promise<ProjektBestand | null> {
        const arbeit = new Arbeit(this.speicher);
        const kopf = await arbeit.hole<Kopf>(Schluessel.kopf(pid));
        return kopf ? new ProjektBestand(arbeit, pid, () => kopf) : null;
    }

    private static ohneKopf(): never {
        throw new Error('Projekt-Ablage: dieser Zugriff braucht den Kopf');
    }

    /** Traegt das Projekt in das Verzeichnis der Projekte mit Lauscher ein oder aus. Letzte Sperre der Reihe. */
    private static async lauscherVerzeichnis(p: ProjektArbeit, eintragen: boolean): Promise<void> {
        const pid = p.kopf.pid;
        await p.tx.sperre(Schluessel.sperreLauscher(pid));
        await PluginProjektStore.ausListe<string>(p.arbeit, Schluessel.lauscher(pid), (x) => x === pid);
        if (eintragen) {
            const liste = (await p.arbeit.hole<readonly string[]>(Schluessel.lauscher(pid))) ?? [];
            p.arbeit.setze(Schluessel.lauscher(pid), [...liste, pid]);
        }
    }

    private static async ausListe<T>(arbeit: Arbeit, schluessel: string, weg: (x: T) => boolean): Promise<void> {
        const rest = ((await arbeit.hole<readonly T[]>(schluessel)) ?? []).filter((x) => !weg(x));
        if (rest.length > 0) arbeit.setze(schluessel, rest);
        else arbeit.entferne(schluessel);
    }

    /** Das Projekt beim Worker ein- oder austragen; nur unter der Sperre des Besitzers. */
    private static async projektAmWorker(p: ProjektArbeit, wid: string, dabei: boolean): Promise<void> {
        const worker = await p.arbeit.hole<Worker>(Schluessel.worker(wid));
        if (!worker) return;
        const andere = worker.projekte.filter((pid) => pid !== p.kopf.pid);
        p.arbeit.setze(Schluessel.worker(wid), { ...worker, projekte: dabei ? [...andere, p.kopf.pid] : andere } satisfies Worker);
    }

    private static async reserviertVon(tx: IPluginSpeicherTx, pid: string, ich: string): Promise<boolean> {
        const marke = (await tx.viele([Schluessel.umzug(pid)])).get(Schluessel.umzug(pid)) as Umzugsmarke | undefined;
        return typeof marke === 'object' && marke.ich === ich;
    }

    private static async stuecke(arbeit: Arbeit, pid: string): Promise<ProjektStueckZeile[]> {
        return [...((await arbeit.hole<readonly ProjektStueckZeile[]>(Schluessel.stuecke(pid))) ?? [])];
    }

    private static async stueckeAendern(p: ProjektArbeit, aenderung: NonNullable<ProjektAenderung<unknown>['stuecke']>): Promise<void> {
        const gleich = (a: { wid: string; nr: number }, b: { wid: string; nr: number }): boolean => a.wid === b.wid && a.nr === b.nr;
        let stuecke = await PluginProjektStore.stuecke(p.arbeit, p.kopf.pid);
        stuecke = stuecke.filter((s) => !aenderung.loese?.some((l) => gleich(l, s)));
        const setze = aenderung.setze;
        if (setze) stuecke = [...stuecke.filter((s) => !gleich(s, setze)), setze];
        p.arbeit.setze(Schluessel.stuecke(p.kopf.pid), stuecke);
    }

    private static async alleWorker(arbeit: Arbeit, pid: string): Promise<ProjektWorkerZeile[]> {
        const worker = await PluginProjektStore.ausPool(arbeit, (await arbeit.hole<readonly string[]>(Schluessel.workerListe(pid))) ?? []);
        return worker.map((w) => ({ pid, ...ohne(w, 'projekte') }));
    }

    /** Der Worker, wenn er in diesem Projekt arbeitet. */
    private static async einWorker(arbeit: Arbeit, pid: string, wid: string, hash?: string): Promise<ProjektWorkerZeile | null> {
        if (!(await arbeit.hole<readonly string[]>(Schluessel.workerListe(pid)))?.includes(wid)) return null;
        const w = await PluginProjektStore.einer(arbeit, wid, hash);
        return w && { pid, ...ohne(w, 'projekte') };
    }

    private static async ausPool(arbeit: Arbeit, wids: readonly string[]): Promise<ProjektPoolWorker[]> {
        await arbeit.lade(wids.flatMap((wid) => [Schluessel.worker(wid), Schluessel.gesehen(wid)]));
        const worker = await Promise.all(wids.map((wid) => PluginProjektStore.einer(arbeit, wid)));
        return worker
            .filter((w): w is ProjektPoolWorker => w !== null)
            .sort((a, b) => a.angelegtAm - b.angelegtAm || PluginProjektStore.vergleiche(a.wid, b.wid));
    }

    private static async einer(arbeit: Arbeit, wid: string, hash?: string): Promise<ProjektPoolWorker | null> {
        await arbeit.lade([Schluessel.worker(wid), Schluessel.gesehen(wid)]);
        const w = arbeit.wert<Worker>(Schluessel.worker(wid));
        if (!w || (hash !== undefined && w.schluesselHash !== hash)) return null;
        return { ...ohne(w, 'schluesselHash'), gesehenAm: arbeit.wert<number>(Schluessel.gesehen(wid)) ?? null };
    }

    private static leser(arbeit: Arbeit, bestand: ProjektBestand, kopf: ProjektKopfZeile): ProjektTxLeser {
        const wo = async (passt: (k: Knoten) => boolean): Promise<Knoten[]> => (await bestand.alle()).filter(passt);
        const zeilen = (knoten: readonly Knoten[]): ProjektKnotenZeile[] => knoten.map((k) => bestand.zeile(k));
        const aelteste = (knoten: Knoten[]): Knoten[] => knoten.sort((a, b) => a.geaendertAm - b.geaendertAm || a.nr - b.nr);
        return {
            kopf,
            knoten: async (nrs, mitText = false) => {
                const knoten = await bestand.knoten(nrs);
                return mitText ? bestand.mitText(knoten) : zeilen(knoten);
            },
            kinder: async (elternNr) => zeilen(await wo((k) => k.elternNr === elternNr)),
            offeneKindFragen: async (elternNr) =>
                zeilen(await wo((k) => k.elternNr === elternNr && k.art === 'frage' && k.status === 'offen')),
            offeneEingaenge: async () => (await wo((k) => k.elternNr === null && k.art === 'eingang' && k.status === 'neu')).length,
            vorfahren: async (nr) => {
                const kette: ProjektKnotenZeile[] = [];
                let [aktuell] = await bestand.knoten([nr]);
                while (aktuell?.elternNr != null && kette.length < MAX_TIEFE) {
                    [aktuell] = await bestand.knoten([aktuell.elternNr]);
                    if (aktuell) kette.push(bestand.zeile(aktuell));
                }
                return kette;
            },
            aufgabenIn: async (status) => zeilen(aelteste(await wo((k) => k.art === 'aufgabe' && status.includes(k.status)))),
            forschungsfragen: async () =>
                zeilen(aelteste(await wo((k) => k.art === 'frage' && k.status === 'offen' && k.wartetAuf === 'worker'))),
            alleWorker: () => PluginProjektStore.alleWorker(arbeit, kopf.pid),
            ereignisseJe: (knotenNrs, arten) => bestand.ereignisseJe(knotenNrs, arten),
            stuecke: () => PluginProjektStore.stuecke(arbeit, kopf.pid),
            worker: (wid, schluesselHash) => PluginProjektStore.einWorker(arbeit, kopf.pid, wid, schluesselHash),
            ereignisse: async (knotenNrs, grenze) =>
                bestand.ereignisZeilen(await bestand.ereignisse({ knotenNrs, grenze }, PluginProjektStore.grenze(grenze)), false),
        };
    }

    private static aufloesen(v: ProjektNrVerweis, neueNrs: readonly number[]): number {
        if (typeof v === 'number') return v;
        const nr = neueNrs[v.neu];
        if (nr === undefined) throw new Error(`Verweis auf neuen Knoten ${v.neu} ausserhalb der Aenderung (${neueNrs.length} neue)`);
        return nr;
    }

    private static geaendert(alt: Knoten, f: ProjektKnotenFelder, jetzt: number): Knoten {
        const gesetzt = Object.fromEntries(Object.entries(ohne(f, 'text')).filter(([, wert]) => wert !== undefined));
        return { ...alt, ...gesetzt, geaendertAm: f.geaendertAm ?? jetzt };
    }

    private static neuerKnoten(nr: number, k: ProjektKnotenNeu, aufloesen: (v: ProjektNrVerweis) => number, jetzt: number): Knoten {
        return {
            nr,
            elternNr: k.elternNr === null ? null : aufloesen(k.elternNr),
            art: k.art,
            titel: k.titel,
            kurz: k.kurz,
            status: k.status,
            wartetAuf: k.wartetAuf,
            ver: 1,
            geprueftVer: k.geprueftVer ?? null,
            freigabeVer: k.freigabeVer ?? null,
            freigabeVon: k.freigabeVon ?? null,
            nimmtVon: k.nimmtVon ?? null,
            nimmtSeit: k.nimmtSeit ?? null,
            stufe: k.stufe ?? null,
            braucht: k.braucht ?? null,
            fuer: k.fuer ?? null,
            variante: k.variante ?? false,
            vonArt: k.vonArt,
            von: k.von,
            angelegtAm: k.angelegtAm ?? jetzt,
            geaendertAm: k.geaendertAm ?? jetzt,
            teile: 0,
            ereignisse: 0,
        };
    }

    private static kopfZeile(k: Kopf): ProjektKopfZeile {
        return ohne(k, 'lebende', 'projektEreignisse');
    }

    private static zugangZeilen(pid: string, zugaenge: readonly Zugang[] | undefined): ProjektZugangZeile[] {
        return (zugaenge ?? []).map((z) => ({ pid, ...z }));
    }

    private static grenze(n: number): number {
        return Math.max(1, Math.min(Math.floor(n), 1000));
    }

    private static vergleiche(a: string, b: string): number {
        return a < b ? -1 : a > b ? 1 : 0;
    }
}
