// ProjektWorkerDienst — der Worker-Pool eines Nutzers: eintragen, Projekten zuordnen, Arbeit abholen und abliefern.
//
// Hier stehen nur die Regeln. Alles nach aussen (Routen, MCP-Zugang fuer die Worker, Texte, Drossel) steht unter `plugin/`.
//
// - Ein Worker gehoert dem, der ihn eintraegt (Name, Rollen, Einweisung, Modell), und steht in dessen Pool. Jedes Projekt des
//   Besitzers waehlt daraus; ein Worker kann in mehreren arbeiten, mit demselben Schluessel. Der gilt, bis der Besitzer den
//   Worker entfernt oder den Schluessel ersetzt; gespeichert ist nur der Hash.
// - Der Schluessel ist KEINE Anmeldung des Besitzers: er wird nur hier geprueft und kennt nur die Projekte des Workers und die
//   Aufrufe unten. Freigeben, abnehmen, zurueckweisen, binden und einstellen gibt es fuer Worker nicht.
// - Ein Worker handelt als `worker:<wid>`. Damit sind zwei Worker eines Besitzers verschiedene Halter (ProjektUebergaenge).
// - Rollen: recherchieren (Frage, die ein Planer an die Recherche gab: Antwort oder weiter an den Menschen), planen (Aufgabe in
//   pruefung: bereit, mit Mindeststufe und Faehigkeiten, oder Fragen), bauen (freigegeben → in_arbeit → abnahme), pruefen (abnahme:
//   Befund zum Ergebnis, nie zum eigenen; der Status bleibt, abnehmen tut der Mensch).
// - Verteilt wird nach dem, was der Besitzer eingetragen hat: Stufe und Faehigkeiten des Workers muessen fuer die Aufgabe reichen,
//   das Schwerste zuerst; pruefen soll ein anderes Modell als das, das gebaut hat (ausser es ist keins eingetragen).
// - Scheitert ein Bau, versucht es ein anderer Worker. Nach zwei gescheiterten Versuchen oder zwei Einwaenden zum selben Bau
//   steigt die Mindeststufe ueber die der bisherigen Bauer. Ist niemand mehr da, entscheidet der Mensch.
// - Frist: ein Stueck gehoert dem Worker WORKER_FRIST_MS, laenger mit `verlaengern`. Danach gibt es der naechste Abruf eines Workers
//   frei (kein Zeitgeber). Liefert jemand spaeter, zaehlt es nur, solange ihm das Stueck noch gehoert. Laeuft dieselbe
//   freigegebene Aufgabe MAX_ABGELAUFEN-mal ab, geht sie als Frage an den Menschen.
// - Mehrere Projekte kommen reihum dran; `gleichzeitig` gilt ueber alle zusammen. Nummern (K7) sind je Projekt: gibt es eine
//   doppelt, muss der Worker das Projekt dazusagen.
// - Alles unter der Kopfsperre der Ablage (`aendere`): zwei Abrufe zugleich bekommen nie dasselbe exklusive Stueck, und ein
//   entfernter Worker oder ein ersetzter Schluessel schreibt auch mitten in einem Aufruf nichts mehr.

import { createHash, randomBytes, randomInt } from 'node:crypto';
import {
    PROJEKT_FAEHIGKEITEN,
    PROJEKT_STUFEN,
    PROJEKT_WORKER_ROLLEN,
    type IProjektStore,
    type ProjektAbbruch,
    type ProjektAenderung,
    type ProjektEreignisNeu,
    type ProjektEreignisZeile,
    type ProjektFaehigkeit,
    type ProjektKnotenZeile,
    type ProjektKopfZeile,
    type ProjektPoolWorker,
    type ProjektStueckZeile,
    type ProjektTxLeser,
    type ProjektWorkerProfil,
    type ProjektWorkerRolle,
    type ProjektWorkerZeile,
} from '../ablage/IProjektStore';
import { ProjektAnsichten } from './ProjektAnsichten';
import { ProjektUebergaenge } from './ProjektUebergaenge';
import type { ProjektDaten, ProjektSchreibDaten } from './projektTypen';

/** Lang genug, dass ein beliebiges Programm nicht staendig verlaengern muss; ein abgestuerztes haelt die Aufgabe nicht laenger auf. */
export const WORKER_FRIST_MS = 2 * 60 * 60_000;
export const MAX_WORKER_JE_PROJEKT = 20;
export const MAX_WORKER_JE_NUTZER = 50;
/** So viele Projekte sieht ein Abruf hoechstens durch. */
export const MAX_PROJEKTE_JE_WORKER = 20;
/** So oft darf dieselbe Freigabe ohne Ergebnis zurueckkommen (Frist oder zurueckgegeben), dann fragt der Server den Menschen. */
export const MAX_ABGELAUFEN = 3;
/** So viele gescheiterte Versuche, dann steigt die Mindeststufe. */
export const MAX_GESCHEITERT = 2;
/** So lange haelt `naechste` eine Anfrage hoechstens offen. */
export const WARTEN_MAX_MS = 45_000;
/** Auch ohne Meldung so oft nachsehen: Fristen laufen still ab. */
const NACHSEHEN_MS = 15_000;
/** So viele Befunde anderer Worker je gebautem Stand. */
export const BEFUNDE_JE_STAND = 2;

/** So steht ein Worker als Halter und an Ereignissen. */
const HALTER_ANFANG = 'worker:';
/** Umbrueche und Zeichen, die die Schreibrichtung drehen: in Zeilen nie. */
const STEUERZEICHEN = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]+/gu;
/** So viele Abrufe warten je Projekt hoechstens zugleich; jede Aenderung laesst sie alle nachsehen. */
const WARTENDE_JE_PROJEKT = 40;
/** Und im ganzen Prozess; so viele sehen nach einem Wecken zugleich nach (die Datenbank gehoert auch den anderen Projekten). */
const WARTENDE_GESAMT = 200;
/** So viele davon je Konto, damit eines nicht alle Plaetze belegt. */
const WARTENDE_JE_KONTO = 40;
const NACHSEHEN_ZUGLEICH = 4;
/** Aenderungen kurz hintereinander wecken nur einmal. */
const WECKEN_NACH_MS = 250;
/** Nur wer sich so kuerzlich gemeldet hat, zaehlt als Ersatz: sonst wartet eine Aufgabe auf ein Programm, das keiner mehr startet. */
export const FRISCH_MS = 24 * 60 * 60_000;
/** So oft fragt der Planer zu einer Aufgabe zurueck, ehe seine Fragen wieder alle an den Menschen gehen. */
export const MAX_RECHERCHEN = 3;
const GRENZE_NAME = 40;
const GRENZE_MODELL = 60;
const MAX_GLEICHZEITIG = 10;
const GRENZE_EINWEISUNG = 4000;
const GRENZE_BEFUND = 20000;
const GRENZE_KURZ = 280;
const GESEHEN_ALLE_MS = 30_000;
/** Daran erkennt man einen Worker-Schluessel, auch wenn er irgendwo auftaucht, wo er nicht hingehoert. */
const SCHLUESSEL_ANFANG = 'sdworker_';
const WID_ZEICHEN = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** Offene Fragen je Aufgabe, ueber die ein Worker nicht hinausfragen kann, und Zeichen je Frage. */
const MAX_OFFENE_FRAGEN = 10;
const GRENZE_FRAGE = 2000;
const PROJEKT_VOLL = 'The project is full, nothing new fits in. Give the piece back with return_work.';
const ABGELAUFEN = 'Deadline passed';
const ZURUECK = 'Given back';
/** Woraus eine Rolle schoepft. */
const STATUS_JE_ROLLE: Readonly<Record<ProjektWorkerRolle, string>> = {
    recherchieren: 'offen',
    planen: 'pruefung',
    bauen: 'freigegeben',
    pruefen: 'abnahme',
};
/** Erst Fertiges pruefen, dann klaeren (Fakten vor dem Plan), dann Neues bauen. */
const REIHENFOLGE: readonly ProjektWorkerRolle[] = ['pruefen', 'recherchieren', 'planen', 'bauen'];
const STUFENNAME: Readonly<Record<number, string>> = { 1: 'light', 2: 'medium', 3: 'strong' };
const EINWAND = 'Objection';
/** Was seit der letzten Freigabe zaehlt, um einen Bauer auszuwaehlen. */
const BAU_ARTEN = ['freigegeben', 'gescheitert', 'gebaut', 'begutachtet'];

export type WorkerFehler = 'keine_rechte' | 'nicht_gefunden' | 'ungueltig' | 'zu_viele' | 'schluessel_ungueltig' | 'konflikt';
export type WorkerErgebnis<T> =
    { readonly ok: true; readonly daten: T } | { readonly ok: false; readonly fehler: WorkerFehler; readonly text: string };

/** Ein Worker, wie ihn der Besitzer sieht. */
export interface WorkerSicht extends ProjektWorkerProfil {
    readonly wid: string;
    /** null = noch nie verbunden. */
    readonly gesehenAm: number | null;
    readonly stuecke: readonly WorkerStueck[];
}

/** Ein Worker im Pool, mit den Projekten, in denen er arbeitet. */
export interface WorkerPoolSicht extends WorkerSicht {
    readonly projekte: readonly WorkerProjekt[];
}

export interface WorkerProjekt {
    readonly pid: string;
    readonly titel: string;
}

export interface WorkerStueck {
    /** pid */
    readonly projekt: string;
    readonly knoten: number;
    readonly zweck: ProjektWorkerRolle;
    readonly bis: number;
}

/** Was der Besitzer sieht: seine Worker und die Aufgaben, fuer die keiner von ihnen reicht. */
export interface WorkerUebersicht {
    readonly worker: readonly WorkerSicht[];
    readonly ohneWorker: readonly {
        readonly knoten: number;
        readonly titel: string;
        readonly stufe: number | null;
        readonly braucht: readonly string[];
        /** Es gibt passende Worker, aber keiner hat sich in den letzten 24 h gemeldet. */
        readonly still: boolean;
        /** Eine Frage an die Recherche, keine Aufgabe. */
        readonly recherche: boolean;
    }[];
}

/** Ein Stueck Arbeit mit allem, was der Worker dazu wissen muss. */
export interface WorkerAuftrag {
    readonly knoten: number;
    readonly zweck: ProjektWorkerRolle;
    readonly bis: number;
    readonly projekt: string;
    /** Nur, wenn der Worker in mehreren Projekten arbeitet: dann gehoert sie beim Abliefern dazu. */
    readonly pid?: string;
    readonly titel: string;
    readonly einweisung: string;
    /** Von oben nach unten: der Weg vom Ziel bis zu dieser Aufgabe. */
    readonly weg: readonly { readonly nr: number; readonly titel: string; readonly kurz: string }[];
    readonly text: string;
    readonly fragen: readonly {
        readonly nr: number;
        readonly frage: string;
        readonly antwort: string | null;
        readonly von?: 'mensch' | 'recherche';
    }[];
    /** Was andere an dieser Aufgabe schon geliefert haben, aeltestes zuerst. */
    readonly vorher: readonly { readonly art: string; readonly text: string; readonly modell?: string }[];
    /** Nur planen: was die Worker des Projekts koennen, und ob jemand recherchiert. */
    readonly team?: {
        readonly bauer: readonly { readonly stufe: number; readonly kann: readonly string[] }[];
        readonly recherche: boolean;
    };
}

/** Wer einen Uebergang ausfuehrt; ein eben entfernter Worker hat kein Modell mehr. */
type Handelnder = { readonly wid: string; readonly modell: string | null };
type Wer = { readonly worker: ProjektPoolWorker; readonly koepfe: readonly ProjektKopfZeile[]; readonly schluesselHash: string };
type Plan<T> = ProjektAenderung<T> | ProjektAbbruch;

export class ProjektWorkerDienst {
    /** Wartende Abrufe je Projekt: jede Aenderung weckt sie. */
    private readonly wartende = new Map<string, Set<() => void>>();
    /** Dieselben, jeder einmal: wer wartet. */
    private readonly wartet = new Map<() => void, ProjektPoolWorker>();
    /** Aus welchem Projekt ein Worker zuletzt etwas bekam: das naechste Mal kommt erst das naechste dran. */
    private readonly zuletzt = new Map<string, string>();
    /** wid → sein letzter laufender Abruf. */
    private readonly abrufe = new Map<string, Promise<unknown>>();
    private readonly weckt = new Set<string>();
    private nachsehende = 0;
    private readonly schlange: (() => void)[] = [];

    constructor(
        private readonly store: IProjektStore,
        private readonly uhr: () => number = () => Date.now(),
        /** Nach jeder Aenderung am Projekt (Melder); nicht abgewartet. */
        private readonly beiAenderung?: (pid: string) => void,
    ) {}

    // ================================================================== Verwaltung (nur der Besitzer)

    /** Alle Worker des Nutzers, mit ihren Projekten und dem, was sie gerade in der Hand haben. */
    async pool(nutzerId: string): Promise<WorkerErgebnis<{ readonly worker: readonly WorkerPoolSicht[] }>> {
        const worker = await this.store.poolVon(nutzerId);
        const koepfe = await this.store.koepfe([...new Set(worker.flatMap((w) => w.projekte))]);
        const stuecke = (await Promise.all(koepfe.map((k) => this.store.stueckeVon(k.pid)))).flat();
        return {
            ok: true,
            daten: {
                worker: worker.map((w) => ({
                    ...ProjektWorkerDienst.sicht(w, stuecke),
                    projekte: koepfe.filter((k) => w.projekte.includes(k.pid)).map(({ pid, titel }) => ({ pid, titel })),
                })),
            },
        };
    }

    async liste(nutzerId: string, pid: string): Promise<WorkerErgebnis<WorkerUebersicht>> {
        const kopf = await this.eigenes(nutzerId, pid);
        if (!kopf) return nichtGefunden();
        const jetzt = this.uhr();
        const [worker, stuecke] = await Promise.all([this.store.workerVon(pid), this.store.stueckeVon(pid)]);
        const frei =
            worker.length > 0 ? (await this.store.schlank(pid)).filter((k) => k.art === 'aufgabe' && k.status === 'freigegeben') : [];
        const knoten =
            frei.length > 0
                ? await this.store.knoten(
                      pid,
                      frei.map((k) => k.nr),
                      false,
                  )
                : [];
        const leser = this.store.lesend(kopf);
        const verglichen = (await leser.aufgabenIn(['vergleich'])).length > 0;
        const moeglich = await Promise.all(
            knoten.map(async (k) => ({ k, alle: verglichen ? await ProjektWorkerDienst.ohneGegner(k, leser) : worker })),
        );
        const ohneWorker = moeglich
            .map(({ k, alle }) => ({ k, passende: alle.filter((w) => reichtZumBauen(w, k)) }))
            .filter(({ passende }) => !passende.some((w) => frisch(w, jetzt)))
            .map(({ k, passende }) => ({
                knoten: k.nr,
                titel: k.titel,
                stufe: k.stufe,
                braucht: faehigkeiten(k),
                still: passende.length > 0,
                recherche: false,
            }));
        // Eine zurueckgewiesene Variante planen die anderen im Vergleich nie: fehlt ein Neutraler, plant der Mensch.
        for (const k of worker.length > 0 ? await leser.aufgabenIn(['pruefung']) : []) {
            if (!k.variante) continue;
            const planer = (await ProjektWorkerDienst.ohneGegner(k, leser)).filter((w) => w.rollen.includes('planen'));
            if (!planer.some((w) => frisch(w, jetzt)))
                ohneWorker.push({ knoten: k.nr, titel: k.titel, stufe: null, braucht: [], still: planer.length > 0, recherche: false });
        }
        // Ohne Rechercheur gehen die Fragen von selbst an den Menschen; hier fehlt nur einer, der sich meldet.
        if (worker.length > 0 && !worker.some((w) => w.rollen.includes('recherchieren') && frisch(w, jetzt)))
            for (const f of await leser.forschungsfragen())
                ohneWorker.push({ knoten: f.nr, titel: f.titel, stufe: null, braucht: [], still: true, recherche: true });
        return { ok: true, daten: { worker: worker.map((w) => ProjektWorkerDienst.sicht(w, stuecke)), ohneWorker } };
    }

    /** Am Projekt hat sich etwas geaendert (auch durch einen Menschen): wartende Abrufe sehen noch einmal nach. */
    geaendert(pid: string): void {
        if (!this.wartende.has(pid) || this.weckt.has(pid)) return;
        this.weckt.add(pid);
        setTimeout(() => {
            this.weckt.delete(pid);
            for (const wecke of [...(this.wartende.get(pid) ?? [])]) wecke();
        }, WECKEN_NACH_MS).unref();
    }

    /** Nach dem Warten sehen hoechstens NACHSEHEN_ZUGLEICH auf einmal nach, der Rest der Reihe nach. */
    /** Abrufe eines Workers nacheinander: `gleichzeitig` zaehlt ueber alle Projekte, die Kopfsperre gilt nur fuer eins. */
    private async jeWorker<T>(wid: string, tue: () => Promise<T>): Promise<T> {
        const lauf = (this.abrufe.get(wid) ?? Promise.resolve()).then(tue, tue);
        this.abrufe.set(wid, lauf);
        try {
            return await lauf;
        } finally {
            if (this.abrufe.get(wid) === lauf) this.abrufe.delete(wid);
        }
    }

    private async derReiheNach<T>(tue: () => Promise<T>): Promise<T> {
        if (this.nachsehende >= NACHSEHEN_ZUGLEICH) await new Promise<void>((los) => this.schlange.push(los));
        else this.nachsehende++;
        try {
            return await tue();
        } finally {
            // Der Platz geht direkt an den naechsten, sonst wird er frei.
            const naechster = this.schlange.shift();
            if (naechster) naechster();
            else this.nachsehende--;
        }
    }

    /** In den Pool eintragen, mit `projekte` (pids) gleich in diese Projekte. Der Schluessel steht nur in dieser Antwort. */
    async eintragen(
        nutzerId: string,
        eingabe: unknown,
    ): Promise<WorkerErgebnis<{ wid: string; schluessel: string; projekte: readonly string[] }>> {
        const felder = ProjektWorkerDienst.felder(eingabe, true);
        if (typeof felder === 'string') return nein('ungueltig', felder);
        const pids = (eingabe as { projekte?: unknown }).projekte ?? [];
        if (!Array.isArray(pids) || pids.length > MAX_PROJEKTE_JE_WORKER || !pids.every((pid) => typeof pid === 'string'))
            return nein('ungueltig', `The projects must be a list of at most ${MAX_PROJEKTE_JE_WORKER} project ids.`);
        for (const pid of pids) {
            if (!(await this.eigenes(nutzerId, pid))) return nichtGefunden();
            if ((await this.store.workerVon(pid)).length >= MAX_WORKER_JE_PROJEKT) return projektVoll();
        }
        const wid = zufall(WID_ZEICHEN, 12);
        const schluessel = neuerSchluessel();
        const neu = {
            wid,
            ...(felder as Omit<ProjektWorkerProfil, 'einweisung'>),
            einweisung: felder.einweisung ?? '',
            angelegtVon: nutzerId,
            schluesselHash: hash(schluessel),
        };
        if ((await this.store.workerAnlegen(neu, MAX_WORKER_JE_NUTZER)) === 'zu_viele')
            return nein('zu_viele', `You can have at most ${MAX_WORKER_JE_NUTZER} workers.`);
        // Der Schluessel muss hinaus, auch wenn ein Projekt inzwischen voll oder weg ist: `projekte` sagt, wo es geklappt hat.
        const projekte: string[] = [];
        for (const pid of new Set<string>(pids)) if ((await this.zuordnen(nutzerId, pid, wid)).ok) projekte.push(pid);
        return { ok: true, daten: { wid, schluessel, projekte } };
    }

    async aendern(nutzerId: string, wid: string, eingabe: unknown): Promise<WorkerErgebnis<{ geaendert: true }>> {
        const felder = ProjektWorkerDienst.felder(eingabe, false);
        if (typeof felder === 'string') return nein('ungueltig', felder);
        const worker = await this.store.workerAendern(nutzerId, wid, felder);
        if (!worker) return nichtGefunden();
        for (const pid of worker.projekte) {
            if (felder.rollen) await this.aufraeumen(pid, felder.rollen.includes('bauen') ? null : wid, nutzerId);
            this.melde(pid);
        }
        return { ok: true, daten: { geaendert: true } };
    }

    /** Neuer Schluessel: der bisherige gilt sofort nicht mehr. */
    async neuerSchluessel(nutzerId: string, wid: string): Promise<WorkerErgebnis<{ schluessel: string }>> {
        const schluessel = neuerSchluessel();
        if (!(await this.store.workerAendern(nutzerId, wid, { schluesselHash: hash(schluessel) }))) return nichtGefunden();
        return { ok: true, daten: { schluessel } };
    }

    /** Ganz entfernen: erst den Eintrag (ab dann schreibt er nichts mehr), dann je Projekt seine Arbeit fuer andere frei. */
    async entfernen(nutzerId: string, wid: string): Promise<WorkerErgebnis<{ entfernt: true }>> {
        const worker = await this.store.workerEntfernen(nutzerId, wid);
        if (!worker) return nichtGefunden();
        this.zuletzt.delete(wid);
        for (const pid of worker.projekte) await this.nimmHeraus(nutzerId, pid, worker);
        return { ok: true, daten: { entfernt: true } };
    }

    /** Einen Worker aus dem eigenen Pool in ein eigenes Projekt aufnehmen; ist er schon darin, aendert sich nichts. */
    async zuordnen(nutzerId: string, pid: string, wid: string): Promise<WorkerErgebnis<{ zugeordnet: true }>> {
        const worker = (await this.store.poolVon(nutzerId)).find((w) => w.wid === wid);
        if (!worker || !(await this.eigenes(nutzerId, pid))) return nichtGefunden();
        if (!worker.projekte.includes(pid)) {
            const neu = ereignis(nutzerId, `Worker added: ${worker.name} (${worker.modell})`);
            const r = await this.store.workerZuordnen(pid, wid, { worker: MAX_WORKER_JE_PROJEKT, projekte: MAX_PROJEKTE_JE_WORKER }, neu);
            if (r === 'nicht_gefunden') return nichtGefunden();
            if (r === 'zu_viele') return projektVoll();
            if (r === 'zu_viele_projekte') return nein('zu_viele', `A worker can be in at most ${MAX_PROJEKTE_JE_WORKER} projects.`);
            this.melde(pid);
        }
        return { ok: true, daten: { zugeordnet: true } };
    }

    /** Aus einem Projekt nehmen; im Pool und in den anderen Projekten bleibt er. */
    async herausnehmen(nutzerId: string, pid: string, wid: string): Promise<WorkerErgebnis<{ herausgenommen: true }>> {
        const worker = (await this.store.poolVon(nutzerId)).find((w) => w.wid === wid);
        if (!worker || !(await this.eigenes(nutzerId, pid)) || !(await this.nimmHeraus(nutzerId, pid, worker))) return nichtGefunden();
        return { ok: true, daten: { herausgenommen: true } };
    }

    private async nimmHeraus(nutzerId: string, pid: string, worker: ProjektPoolWorker): Promise<boolean> {
        if (!(await this.store.workerHerausnehmen(pid, worker.wid, ereignis(nutzerId, `Worker removed: ${worker.name}`)))) return false;
        await this.aufraeumen(pid, worker.wid, nutzerId);
        this.melde(pid);
        return true;
    }

    /** Die Worker eines Projekts sind andere geworden: liegengebliebene Stuecke, Zuweisungen an `wid` und Recherchen loesen. */
    private async aufraeumen(pid: string, wid: string | null, nutzerId: string): Promise<void> {
        await this.gibFrei(pid);
        if (wid) await this.zuweisungLoesen(pid, wid, nutzerId);
        await this.forschungOhneWorker(pid);
    }

    /** Der Zugewiesene ist weg oder baut nicht mehr: seine Aufgaben darf jeder nehmen, seine unfertige Variante faellt aus dem Vergleich. Gebautes bleibt. */
    private async zuweisungLoesen(pid: string, wid: string, nutzerId: string): Promise<void> {
        const schlank = await this.store.schlank(pid);
        const status = new Map(schlank.map((k) => [k.nr, k.status]));
        const seine = schlank.filter((k) => k.fuer === wid && !['abnahme', 'erledigt', 'verworfen'].includes(k.status));
        for (const { nr, elternNr, variante: ist } of seine) {
            const variante = ist && elternNr !== null && status.get(elternNr) === 'vergleich';
            await this.store.aendere<unknown>(pid, async (leser) => {
                const [k] = await leser.knoten([nr]);
                if (!k || k.fuer !== wid) return { wert: null };
                if (!variante) return { wert: null, knoten: [{ nr, erwartet: { status: k.status, ver: k.ver }, setze: { fuer: null } }] };
                const v = new ProjektUebergaenge({ nutzerId, vonArt: 'nutzer' }, this.uhr).vorbereite({
                    op: 'verwerfen',
                    knoten: nr,
                    ver: k.ver,
                });
                return v.ok ? v.plane(leser) : { wert: null };
            });
        }
    }

    // ================================================================== Worker

    /**
     * Das naechste Stueck: das schwerste, am laengsten wartende der eigenen Rollen; null = gerade nichts da (oder die Haende sind
     * voll). Wer nur eins halten darf, bekommt sein angefangenes wieder; mit `knoten` gibt es ein gehaltenes noch einmal.
     * Mit `warten` (ms) bleibt die Anfrage offen, bis etwas da ist.
     */
    async naechste(
        schluessel: unknown,
        wunsch?: { readonly knoten?: unknown; readonly projekt?: unknown; readonly warten?: unknown; readonly signal?: AbortSignal },
    ): Promise<WorkerErgebnis<WorkerAuftrag | null>> {
        const warten = typeof wunsch?.warten === 'number' ? Math.min(Math.max(0, wunsch.warten), WARTEN_MAX_MS) : 0;
        const ende = Date.now() + warten;
        for (let gewartet = false; ; gewartet = true) {
            // Wer aufgelegt hat, nimmt keine Arbeit mehr.
            if (gewartet && wunsch?.signal?.aborted) return { ok: true, daten: null };
            const wer = await this.wer(schluessel);
            if (!wer) return schluesselUngueltig();
            // Vor dem Nachsehen anstellen: was dazwischen geschieht, weckt schon.
            const wecker = this.stelleAn(wer);
            try {
                const hole = (): Promise<WorkerErgebnis<WorkerAuftrag | null>> =>
                    gewartet && wunsch?.signal?.aborted
                        ? Promise.resolve({ ok: true, daten: null })
                        : this.jeWorker(wer.worker.wid, () => this.hole(wer, wunsch));
                const r = await (gewartet ? this.derReiheNach(hole) : hole());
                const rest = ende - Date.now();
                if (!r.ok || r.daten || rest <= 0 || !wecker || wunsch?.signal?.aborted) return r;
                if ((await this.gehalten(wer)).length >= wer.worker.gleichzeitig) return r;
                await wecker.warte(Math.min(rest, NACHSEHEN_MS), wunsch?.signal);
            } finally {
                wecker?.weg();
            }
        }
    }

    /** Was der Worker gerade in der Hand hat, aus allen seinen Projekten. */
    async haelt(schluessel: unknown): Promise<WorkerErgebnis<readonly WorkerStueck[]>> {
        const wer = await this.wer(schluessel);
        return wer ? { ok: true, daten: await this.gehalten(wer) } : schluesselUngueltig();
    }

    /** Die Projekte, in denen er arbeitet. */
    async projekte(schluessel: unknown): Promise<WorkerErgebnis<readonly WorkerProjekt[]>> {
        const wer = await this.wer(schluessel);
        return wer ? { ok: true, daten: wer.koepfe.map(({ pid, titel }) => ({ pid, titel })) } : schluesselUngueltig();
    }

    private async inDerHand(wid: string, koepfe: readonly ProjektKopfZeile[]): Promise<ProjektStueckZeile[]> {
        return (await Promise.all(koepfe.map((k) => this.store.stueckeVon(k.pid)))).flat().filter((s) => s.wid === wid);
    }

    private async gehalten(wer: Wer): Promise<WorkerStueck[]> {
        return (await this.inDerHand(wer.worker.wid, wer.koepfe)).filter((s) => s.bis > this.uhr()).map(stueckSicht);
    }

    /** Ein Platz unter den Wartenden; null = keiner frei, kein Projekt, oder der Worker hat schon so viele, wie er Stuecke halten darf. */
    private stelleAn({ worker, koepfe }: Wer): { warte(ms: number, signal?: AbortSignal): Promise<void>; weg(): void } | null {
        const wartende = [...this.wartet.values()];
        if (
            koepfe.length === 0 ||
            wartende.length >= WARTENDE_GESAMT ||
            wartende.filter((w) => w.angelegtVon === worker.angelegtVon).length >= WARTENDE_JE_KONTO ||
            koepfe.some((k) => (this.wartende.get(k.pid)?.size ?? 0) >= WARTENDE_JE_PROJEKT) ||
            wartende.filter((w) => w.wid === worker.wid).length >= worker.gleichzeitig
        )
            return null;
        let wecke!: () => void;
        const geweckt = new Promise<void>((los) => (wecke = los));
        this.wartet.set(wecke, worker);
        for (const { pid } of koepfe) this.wartende.set(pid, (this.wartende.get(pid) ?? new Set<() => void>()).add(wecke));
        return {
            warte: async (ms, signal) => {
                const uhr = setTimeout(wecke, ms);
                signal?.addEventListener('abort', wecke, { once: true });
                await geweckt;
                clearTimeout(uhr);
                signal?.removeEventListener('abort', wecke);
            },
            weg: () => {
                this.wartet.delete(wecke);
                for (const { pid } of koepfe) {
                    const hier = this.wartende.get(pid);
                    hier?.delete(wecke);
                    if (hier?.size === 0) this.wartende.delete(pid);
                }
            },
        };
    }

    private async hole(
        wer: Wer,
        wunsch?: { readonly knoten?: unknown; readonly projekt?: unknown },
    ): Promise<WorkerErgebnis<WorkerAuftrag | null>> {
        const { worker } = wer;
        const koepfe = projekteVon(wer, wunsch?.projekt);
        if (!koepfe) return fremdesProjekt(wer);
        const hat = await this.gehalten(wer);
        if (typeof wunsch?.knoten === 'number') {
            const { knoten } = wunsch;
            const treffer = koepfe.filter((k) => hat.some((s) => s.knoten === knoten && s.projekt === k.pid));
            if (treffer.length > 1) return mehrdeutig(knoten, treffer);
            return treffer[0] ? this.holeAus(wer, treffer[0], 0, knoten) : konflikt(`you do not hold K${knoten}`);
        }
        const je = new Map(koepfe.map((k) => [k.pid, 0]));
        for (const s of hat) je.set(s.projekt, (je.get(s.projekt) ?? 0) + 1);
        // Reihum ab dem Projekt nach dem letzten; wer nur eins halten darf, sieht zuerst nach seinem angefangenen.
        const letztes = koepfe.findIndex((k) => k.pid === this.zuletzt.get(worker.wid)) + 1;
        const reihe = [...koepfe.slice(letztes), ...koepfe.slice(0, letztes)];
        if (worker.gleichzeitig === 1) reihe.sort((a, z) => je.get(z.pid)! - je.get(a.pid)!);
        for (const kopf of reihe) {
            const anderswo = [...je].reduce((n, [pid, zahl]) => (pid === kopf.pid ? n : n + zahl), 0);
            const r = await this.holeAus(wer, kopf, anderswo);
            if (!r.ok) return r;
            if (r.daten) {
                this.zuletzt.set(worker.wid, kopf.pid);
                return r;
            }
            // Hinfaellige Stuecke sind jetzt weg und halten im naechsten Projekt keinen Platz mehr besetzt.
            if (je.get(kopf.pid)) je.set(kopf.pid, (await this.inDerHand(worker.wid, [kopf])).length);
        }
        return { ok: true, daten: null };
    }

    /** Das naechste Stueck aus einem Projekt. `anderswo` = so viele haelt er in anderen. */
    private async holeAus(
        wer: Wer,
        kopf: ProjektKopfZeile,
        anderswo: number,
        knoten?: number,
    ): Promise<WorkerErgebnis<WorkerAuftrag | null>> {
        const { worker, schluesselHash } = wer;
        const { pid } = kopf;
        const mehrere = wer.koepfe.length > 1;
        await this.gibFrei(pid);
        // Erst nur lesen: ist nichts da, braucht es die Kopfsperre nicht. Was hier da ist, wird darunter noch einmal geprueft.
        const vorab = await this.nimm({ ...worker, pid }, this.store.lesend(kopf), anderswo, mehrere, knoten);
        if (!('abbruch' in vorab) && !vorab.wert && !vorab.stuecke?.loese?.length) return { ok: true, daten: null };
        const r = await this.store.aendere<ProjektStueckZeile | null>(pid, async (leser) => {
            const ich = await leser.worker(worker.wid, schluesselHash);
            if (!ich) return { abbruch: true, fehler: 'keine_rechte', grund: 'worker' };
            return this.nimm(ich, leser, anderswo, mehrere, knoten);
        });
        if (!r.ok) {
            const grund = ('grund' in r && r.grund) || r.fehler;
            if (grund !== 'worker' && grund !== 'nicht_gefunden') return konflikt(grund);
            // Eben entfernt, oder nur dieses Projekt ist weg oder hat ihn herausgenommen.
            return (await this.giltNoch(schluesselHash)) ? { ok: true, daten: null } : schluesselUngueltig();
        }
        if (!r.wert) return { ok: true, daten: null };
        this.melde(pid);
        return { ok: true, daten: await this.auftrag(kopf, worker, r.wert, mehrere) };
    }

    /** Die Frist des eigenen Stuecks neu setzen. */
    async verlaengern(schluessel: unknown, knoten?: unknown, projekt?: unknown): Promise<WorkerErgebnis<{ bis: number }>> {
        return this.amStueck(schluessel, typeof knoten === 'number' ? knoten : undefined, projekt, async (stueck) => {
            const bis = this.uhr() + WORKER_FRIST_MS;
            return { wert: { bis }, stuecke: { setze: { ...stueck, bis } } };
        });
    }

    /** Das eigene Stueck ohne Ergebnis zurueckgeben. */
    async zurueckgeben(schluessel: unknown, knoten?: unknown, projekt?: unknown): Promise<WorkerErgebnis<{ zurueckgegeben: number }>> {
        const r = await this.gibZurueck(schluessel, knoten, projekt, true);
        return !r.ok && r.text === PROJEKT_VOLL ? this.gibZurueck(schluessel, knoten, projekt, false) : r;
    }

    /** `fragen` false: auch beim dritten Mal nur freigeben (im vollen Projekt hat die Frage keinen Platz). */
    private async gibZurueck(
        schluessel: unknown,
        knoten: unknown,
        projekt: unknown,
        fragen: boolean,
    ): Promise<WorkerErgebnis<{ zurueckgegeben: number }>> {
        return this.amStueck(schluessel, typeof knoten === 'number' ? knoten : undefined, projekt, async (stueck, leser, worker) => {
            const wert = { zurueckgegeben: stueck.nr };
            const stuecke = { loese: [stueck] };
            if (stueck.zweck === 'recherchieren') return { ...(await this.forschungOhneErgebnis(stueck, ZURUECK, leser)), wert, stuecke };
            if (stueck.zweck !== 'bauen') return { wert, stuecke };
            const plan = await this.ohneErgebnis(worker, stueck, ZURUECK, leser, fragen);
            return 'abbruch' in plan ? plan : { ...plan, wert, stuecke };
        });
    }

    /** Das Ergebnis abliefern; das Stueck ist danach abgegeben. */
    async liefern(schluessel: unknown, eingabe: unknown): Promise<WorkerErgebnis<{ knoten: number; status: string }>> {
        const e = objekt(eingabe) ? eingabe : {};
        return this.amStueck(schluessel, e.knoten ?? 0, e.projekt, async (stueck, leser, worker) => {
            const stuecke = { loese: [stueck] };
            if (stueck.zweck === 'pruefen') return this.befund(stueck, e, leser, worker);
            if (stueck.zweck === 'recherchieren') return this.antwort(stueck, e, leser, worker);
            const fragen = Array.isArray(e.fragen) ? e.fragen : [];
            const recherche = stueck.zweck === 'planen' && fragen.length > 0 && (await this.forschenMoeglich(stueck.nr, leser));
            if (!recherche && fragen.some((f) => objekt(f) && f.recherche === true))
                return {
                    abbruch: true,
                    fehler: 'konflikt',
                    grund: 'research is only possible while planning, with a research worker that was seen in the last 24 hours. Ask a person instead',
                };
            if (fragen.some((f) => objekt(f) && typeof f.text === 'string' && f.text.length > GRENZE_FRAGE))
                return { abbruch: true, fehler: 'konflikt', grund: `a question can have at most ${GRENZE_FRAGE} characters` };
            const offen = fragen.length > 0 ? (await leser.offeneKindFragen(stueck.nr)).length : 0;
            if (offen + fragen.length > MAX_OFFENE_FRAGEN)
                return {
                    abbruch: true,
                    fehler: 'konflikt',
                    grund: `${offen} questions on this task are still open, at most ${MAX_OFFENE_FRAGEN} can be. Ask fewer`,
                };
            if (stueck.zweck === 'bauen' && e.ergebnis === 'gescheitert') {
                const weiter = await this.gescheitert(stueck, e, leser, worker);
                if (weiter) return weiter;
            }
            const plan = await this.uebergang(
                worker,
                {
                    op: stueck.zweck === 'planen' ? 'pruefen' : 'fertig',
                    knoten: stueck.nr,
                    ver: stueck.ver,
                    ergebnis: e.ergebnis,
                    befund: e.befund,
                    fragen: e.fragen,
                    ...(stueck.zweck === 'planen' && e.ergebnis === 'bereit' ? { stufe: e.stufe, braucht: e.braucht } : {}),
                },
                leser,
                recherche && (await ProjektWorkerDienst.recherchen(stueck.nr, leser)) < MAX_RECHERCHEN,
            );
            if ('abbruch' in plan) return plan;
            return { ...plan, wert: { knoten: stueck.nr, status: plan.wert.status }, stuecke };
        });
    }

    /** Ein Projekt lesen (Ansichten wie der Projekt-Dog, ohne Eingaenge). Ohne `projekt` das einzige, sonst das, in dem er gerade etwas haelt. */
    async lesen(schluessel: unknown, anfrage: unknown): Promise<WorkerErgebnis<ProjektDaten>> {
        const wer = await this.wer(schluessel);
        if (!wer) return schluesselUngueltig();
        const { projekt, ...a } = objekt(anfrage) ? anfrage : {};
        if (a.op !== undefined) return nein('ungueltig', 'Reading only.');
        let koepfe = projekteVon(wer, projekt);
        if (!koepfe) return fremdesProjekt(wer);
        if (koepfe.length > 1) {
            const hat = await this.gehalten(wer);
            koepfe = koepfe.filter((k) => hat.some((s) => s.projekt === k.pid));
        }
        if (koepfe.length !== 1) return nein('ungueltig', `Say which project. ${projektliste(wer.koepfe)}`);
        const r = await new ProjektAnsichten(this.store, koepfe[0], halter(wer.worker.wid), 'editor', true).zeige(a);
        if (r.ok) return { ok: true, daten: r.daten };
        return nein(r.fehler === 'nicht_gefunden' ? 'nicht_gefunden' : 'ungueltig', r.grund ?? r.fehler);
    }

    // ------------------------------------------------------------------ Stueck nehmen

    private async nimm(
        ich: ProjektWorkerZeile,
        leser: ProjektTxLeser,
        anderswo: number,
        mehrere: boolean,
        knoten?: number,
    ): Promise<Plan<ProjektStueckZeile | null>> {
        const jetzt = this.uhr();
        const stuecke = await leser.stuecke();
        const setze = (nr: number, zweck: ProjektWorkerRolle, ver: number, seit = jetzt): ProjektStueckZeile => ({
            wid: ich.wid,
            pid: ich.pid,
            nr,
            zweck,
            ver,
            seit,
            bis: jetzt + WORKER_FRIST_MS,
            ...(mehrere ? { mehrere } : {}),
        });

        const meine: ProjektStueckZeile[] = [];
        const tot: ProjektStueckZeile[] = [];
        for (const m of stuecke.filter((x) => x.wid === ich.wid)) {
            const [k] = await leser.knoten([m.nr]);
            const noch = k && ich.rollen.includes(m.zweck) && (await ProjektWorkerDienst.gilt(m, k, leser));
            (noch ? meine : tot).push(m);
        }
        const nochmal = knoten !== undefined ? meine.find((m) => m.nr === knoten) : ich.gleichzeitig === 1 ? meine[0] : undefined;
        if (nochmal) {
            const s = setze(nochmal.nr, nochmal.zweck, nochmal.ver, nochmal.seit);
            return { wert: s, stuecke: { setze: s, loese: tot } };
        }
        if (knoten !== undefined) return { abbruch: true, fehler: 'konflikt', grund: `you do not hold K${knoten}` };
        const nichts = { wert: null, stuecke: { loese: tot } };
        if (meine.length + anderswo >= ich.gleichzeitig) return nichts;

        const fremde = stuecke.filter((s) => s.wid !== ich.wid);
        const aktive = (await leser.alleWorker()).filter((w) => frisch(w, jetzt));
        const [aufgaben, fragen] = [
            await leser.aufgabenIn(REIHENFOLGE.filter((r) => ich.rollen.includes(r)).map((r) => STATUS_JE_ROLLE[r])),
            await leser.forschungsfragen(),
        ];
        const inKlaerung = new Set(fragen.map((f) => f.elternNr));
        // Fragen unter verworfenen oder laengst weiteren Aufgaben braucht niemand mehr.
        const eltern = fragen.length > 0 ? await leser.knoten([...inKlaerung].filter((nr): nr is number => nr !== null)) : [];
        const gefragt = new Set(eltern.filter((k) => k.status === 'rueckfrage' || k.status === 'pruefung').map((k) => k.nr));
        const verglichen = (await leser.aufgabenIn(['vergleich'])).length > 0;
        for (const rolle of REIHENFOLGE) {
            if (!ich.rollen.includes(rolle)) continue;
            const passend = (rolle === 'recherchieren' ? fragen.filter((f) => f.elternNr !== null && gefragt.has(f.elternNr)) : aufgaben)
                .filter((k) => k.status === STATUS_JE_ROLLE[rolle] && !meine.some((m) => m.nr === k.nr))
                // Geplant wird erst, wenn die Recherche dazu da ist.
                .filter((k) => rolle !== 'planen' || !inKlaerung.has(k.nr))
                .filter((k) => (rolle !== 'bauen' || reichtZumBauen(ich, k)) && (rolle !== 'pruefen' || ich.stufe >= (k.stufe ?? 1)))
                .sort((a, z) => (z.stufe ?? 1) - (a.stufe ?? 1));
            // Der Verlauf aller Kandidaten in einer Abfrage: das laeuft unter der Kopfsperre.
            const mitVerlauf = rolle === 'bauen' || rolle === 'pruefen';
            const verlauf =
                mitVerlauf && passend.length > 0
                    ? await leser.ereignisseJe(
                          passend.map((k) => k.nr),
                          BAU_ARTEN,
                      )
                    : null;
            for (const k of passend) {
                const e = verlauf?.get(k.nr) ?? [];
                let daran = 0;
                for (const s of fremde)
                    if (s.nr === k.nr && s.zweck === rolle && s.bis > jetzt && (await ProjektWorkerDienst.gilt(s, k, leser))) daran++;
                // Wer im selben Vergleich antritt, bekommt nichts, was zur Variante eines anderen gehoert.
                const gegner = verglichen ? await ProjektUebergaenge.gegner(k, leser) : new Set<string>();
                if (gegner.has(ich.wid)) continue;
                const neutral = aktive.filter((w) => !gegner.has(w.wid));
                if (rolle === 'pruefen' ? !ProjektWorkerDienst.darfPruefen(ich, k, daran, e, neutral) : daran > 0) continue;
                if (rolle === 'bauen' && !ProjektWorkerDienst.darfBauen(ich, k, e, neutral)) continue;
                const s = setze(k.nr, rolle, k.ver);
                if (rolle !== 'bauen') return { wert: s, stuecke: { setze: s, loese: tot } };
                const plan = await this.uebergang(ich, { op: 'uebernehmen', knoten: k.nr, ver: k.ver }, leser);
                if ('abbruch' in plan) continue;
                return { ...plan, wert: s, stuecke: { setze: s, loese: tot } };
            }
        }
        return nichts;
    }

    /**
     * Nie das eigene Werk, nie zweimal denselben Stand, hoechstens BEFUNDE_JE_STAND je Stand. Dasselbe Modell wie das des Bauers
     * nur, wenn kein anderer eingetragener Pruefer in Frage kommt: es uebersieht am ehesten dieselben Fehler.
     */
    private static darfPruefen(
        ich: ProjektWorkerZeile,
        k: ProjektKnotenZeile,
        daran: number,
        ereignisse: readonly ProjektEreignisZeile[],
        alle: readonly ProjektWorkerZeile[],
    ): boolean {
        const ichBin = halter(ich.wid);
        const bau = ereignisse.findIndex((e) => e.art === 'gebaut');
        const gebaut = ereignisse[bau];
        const seitBau = (bau < 0 ? ereignisse : ereignisse.slice(0, bau)).filter((e) => e.art === 'begutachtet');
        if (gebaut?.von === ichBin || seitBau.some((e) => e.von === ichBin) || seitBau.length + daran >= BEFUNDE_JE_STAND) return false;
        const modell = gebaut?.modell;
        if (!modell || !gleichesModell(ich.modell, modell)) return true;
        return !alle.some(
            (w) =>
                w.rollen.includes('pruefen') &&
                w.stufe >= (k.stufe ?? 1) &&
                !gleichesModell(w.modell, modell) &&
                halter(w.wid) !== gebaut.von,
        );
    }

    /** Wer an dieser Freigabe schon gescheitert ist, bekommt sie nur wieder, wenn sonst niemand reicht. */
    private static darfBauen(
        ich: ProjektWorkerZeile,
        k: ProjektKnotenZeile,
        ereignisse: readonly ProjektEreignisZeile[],
        alle: readonly ProjektWorkerZeile[],
    ): boolean {
        const raus = new Set(seitFreigabe(ereignisse).flatMap((e) => (e.art === 'gescheitert' ? [e.von] : [])));
        return !raus.has(halter(ich.wid)) || !alle.some((w) => reichtZumBauen(w, k) && !raus.has(halter(w.wid)));
    }

    /**
     * Ein Bau ist gescheitert, und ein anderer Worker kann es versuchen: die Freigabe bleibt, der Bericht geht an den naechsten.
     * Ab dem MAX_GESCHEITERT-ten Mal nur noch an einen staerkeren. null = niemand mehr da, der Mensch entscheidet.
     */
    private async gescheitert(
        stueck: ProjektStueckZeile,
        e: Readonly<Record<string, unknown>>,
        leser: ProjektTxLeser,
        worker: ProjektWorkerZeile,
    ): Promise<Plan<{ knoten: number; status: string }> | null> {
        const text = sauber(e.befund);
        const fragen = Array.isArray(e.fragen) ? e.fragen.length : 0;
        const [k] = await leser.knoten([stueck.nr]);
        // Wer fragt, braucht den Menschen, keinen anderen Worker.
        if (!text || fragen > 0 || k.freigabeVer !== k.ver) return null;
        // Seit der Freigabe kam eine Frage oder Antwort dazu: die hat noch niemand mit freigegeben.
        if (await ProjektWorkerDienst.neuGefragt(k.nr, leser)) return null;
        const alle = await ProjektWorkerDienst.ohneGegner(k, leser);
        const jetzt = this.uhr();
        const verlauf = seitFreigabe((await leser.ereignisseJe([k.nr], BAU_ARTEN)).get(k.nr) ?? []);
        const raus = new Set([halter(worker.wid), ...verlauf.filter((x) => x.art === 'gescheitert').map((x) => x.von)]);
        const hoeher = verlauf.filter((x) => x.art === 'gescheitert').length + 1 >= MAX_GESCHEITERT;
        const stufe = hoeher ? ProjektWorkerDienst.stufeUeber(raus, k, alle, jetzt) : null;
        if (hoeher ? stufe === null : !alle.some((w) => frisch(w, jetzt) && reichtZumBauen(w, k) && !raus.has(halter(w.wid)))) return null;
        const plan = await this.uebergang(worker, { op: 'zuruecksetzen', knoten: k.nr }, leser);
        if ('abbruch' in plan) return plan;
        return {
            ...plan,
            wert: { knoten: k.nr, status: plan.wert.status },
            stuecke: { loese: [stueck] },
            knoten: plan.knoten?.map((u) => (stufe && u.nr === k.nr ? { ...u, setze: { ...u.setze, stufe } } : u)),
            ereignisse: [
                ...(plan.ereignisse ?? []).map((x) => ({ ...x, art: 'gescheitert', kurz: einzeilig(text), text })),
                ...(stufe ? [hochgestuft(worker, k, 'freigegeben', stufe, `${MAX_GESCHEITERT} failed attempts`)] : []),
            ],
        };
    }

    /** Wer an `k` arbeiten darf: alle Worker ausser den anderen im selben Vergleich. */
    private static async ohneGegner(k: ProjektKnotenZeile, leser: ProjektTxLeser): Promise<ProjektWorkerZeile[]> {
        const gegner = await ProjektUebergaenge.gegner(k, leser);
        return (await leser.alleWorker()).filter((w) => !gegner.has(w.wid));
    }

    /** Die Stufe ueber allen, die es schon versucht haben, wenn dort jemand bauen kann, der sich kuerzlich gemeldet hat; sonst null. */
    private static stufeUeber(
        versucht: ReadonlySet<string>,
        k: ProjektKnotenZeile,
        alle: readonly ProjektWorkerZeile[],
        jetzt: number,
    ): number | null {
        const bisher = Math.max(k.stufe ?? 1, ...alle.filter((w) => versucht.has(halter(w.wid))).map((w) => w.stufe));
        return alle.some((w) => frisch(w, jetzt) && reichtZumBauen(w, k) && w.stufe > bisher) ? bisher + 1 : null;
    }

    // ------------------------------------------------------------------ Recherche

    private async forschenMoeglich(nr: number, leser: ProjektTxLeser): Promise<boolean> {
        const jetzt = this.uhr();
        const [k] = await leser.knoten([nr]);
        const gegner = await ProjektUebergaenge.gegner(k, leser);
        return (await leser.alleWorker()).some((w) => !gegner.has(w.wid) && w.rollen.includes('recherchieren') && frisch(w, jetzt));
    }

    /** Rueckfragen des Planers, seit ein Mensch die Aufgabe angefasst oder eine Frage dazu beantwortet hat. */
    private static async recherchen(nr: number, leser: ProjektTxLeser): Promise<number> {
        const fragen = (await leser.kinder(nr)).filter((k) => k.art === 'frage').map((k) => k.nr);
        const je = await leser.ereignisseJe(
            [nr, ...fragen],
            ['geprueft_fragen', 'vorgelegt', 'geaendert', 'zurueckgewiesen', 'beantwortet'],
        );
        const alle = [...je.values()].flat();
        const mensch = Math.max(0, ...alle.filter((e) => !e.von.startsWith(HALTER_ANFANG)).map((e) => e.nr));
        return alle.filter((e) => e.art === 'geprueft_fragen' && e.nr > mensch).length;
    }

    /** Steht unter der Aufgabe eine offene Frage, oder eine, die nach der Freigabe kam oder beantwortet wurde? */
    private static async neuGefragt(nr: number, leser: ProjektTxLeser): Promise<boolean> {
        const fragen = (await leser.kinder(nr)).filter((k) => k.art === 'frage' && k.status !== 'verworfen');
        if (fragen.some((f) => f.status === 'offen')) return true;
        const je = await leser.ereignisseJe([nr, ...fragen.map((f) => f.nr)], ['freigegeben', 'angelegt', 'geaendert', 'beantwortet']);
        const frei = je.get(nr)?.find((e) => e.art === 'freigegeben')?.nr ?? 0;
        return fragen.some((f) => (je.get(f.nr)?.[0]?.nr ?? 0) > frei);
    }

    /** Die Antwort auf eine Frage an die Recherche; nichts gefunden → die Frage geht mit dem Bericht an den Menschen. */
    private async antwort(
        stueck: ProjektStueckZeile,
        e: Readonly<Record<string, unknown>>,
        leser: ProjektTxLeser,
        worker: ProjektWorkerZeile,
    ): Promise<Plan<{ knoten: number; status: string }>> {
        const text = sauber(e.befund);
        if (e.ergebnis !== 'gefunden' && e.ergebnis !== 'nichts') return { abbruch: true, fehler: 'ungueltig', grund: 'ergebnis' };
        if (!text) return { abbruch: true, fehler: 'ungueltig', grund: 'befund' };
        const stuecke = { loese: [stueck] };
        if (e.ergebnis === 'nichts') {
            const plan = await ProjektWorkerDienst.anMensch([stueck.nr], leser, text, worker);
            return { ...plan, wert: { knoten: stueck.nr, status: 'offen' }, stuecke };
        }
        const plan = await this.uebergang(worker, { op: 'antworten', knoten: stueck.nr, ver: stueck.ver, text }, leser);
        if ('abbruch' in plan) return plan;
        return { ...plan, wert: { knoten: stueck.nr, status: plan.wert.status }, stuecke };
    }

    /** Fragen, die die Recherche nicht beantwortet: ab jetzt warten sie, und ihre Aufgabe, auf den Menschen. */
    private static async anMensch(
        nrs: readonly number[],
        leser: ProjektTxLeser,
        bericht: string,
        worker?: ProjektWorkerZeile,
    ): Promise<ProjektAenderung<null>> {
        const fragen = (await leser.knoten(nrs)).filter((f) => f.status === 'offen' && f.wartetAuf === 'worker');
        const eltern = (await leser.knoten(fragen.flatMap((f) => (f.elternNr === null ? [] : [f.elternNr])))).filter(
            (k) => k.status === 'rueckfrage' && k.wartetAuf === 'worker',
        );
        return {
            wert: null,
            knoten: [...fragen, ...eltern].map((k) => ({
                nr: k.nr,
                erwartet: { status: k.status, ver: k.ver },
                setze: { wartetAuf: 'mensch' },
            })),
            ereignisse: fragen.map((f) => ({
                knotenNr: f.nr,
                art: 'recherchiert',
                vonArt: 'agent',
                von: worker ? halter(worker.wid) : '',
                statusVon: f.status,
                statusNach: f.status,
                knotenVer: f.ver,
                kurz: einzeilig(bericht),
                text: bericht,
                modell: worker?.modell ?? null,
                wartetAuf: 'mensch',
            })),
        };
    }

    /** Recherchiert niemand mehr, warten die offenen Fragen daran sonst fuer immer. */
    private async forschungOhneWorker(pid: string): Promise<void> {
        await this.store.aendere<null>(pid, async (leser) => {
            const forscher = (await leser.alleWorker()).filter((w) => w.rollen.includes('recherchieren'));
            const offen: number[] = [];
            for (const f of await leser.forschungsfragen()) {
                const gegner = forscher.length > 0 ? await ProjektUebergaenge.gegner(f, leser) : new Set<string>();
                if (!forscher.some((w) => !gegner.has(w.wid))) offen.push(f.nr);
            }
            return offen.length > 0
                ? ProjektWorkerDienst.anMensch(offen, leser, 'No research worker is left in this project.')
                : { wert: null };
        });
    }

    /** Eine Recherche ohne Ergebnis: wieder frei, beim MAX_ABGELAUFEN-ten Mal beantwortet sie der Mensch. */
    private async forschungOhneErgebnis(s: ProjektStueckZeile, grund: string, leser: ProjektTxLeser): Promise<ProjektAenderung<null>> {
        if ((await ProjektWorkerDienst.rueckfaelle(s.nr, leser)) + 1 >= MAX_ABGELAUFEN)
            return ProjektWorkerDienst.anMensch([s.nr], leser, `Research came back ${MAX_ABGELAUFEN} times without an answer.`);
        const [f] = await leser.knoten([s.nr]);
        return {
            wert: null,
            ereignisse: [
                {
                    knotenNr: s.nr,
                    art: 'rueckfall',
                    vonArt: 'agent',
                    von: halter(s.wid),
                    statusVon: f.status,
                    statusNach: f.status,
                    knotenVer: f.ver,
                    kurz: grund,
                    wartetAuf: f.wartetAuf,
                },
            ],
        };
    }

    private async befund(
        stueck: ProjektStueckZeile,
        e: Readonly<Record<string, unknown>>,
        leser: ProjektTxLeser,
        worker: ProjektWorkerZeile,
    ): Promise<Plan<{ knoten: number; status: string }>> {
        const text = sauber(e.befund);
        if (e.ergebnis !== 'passt' && e.ergebnis !== 'einwand') return { abbruch: true, fehler: 'ungueltig', grund: 'ergebnis' };
        if (!text) return { abbruch: true, fehler: 'ungueltig', grund: 'befund' };
        const [k] = await leser.knoten([stueck.nr]);
        const wort = e.ergebnis === 'passt' ? 'OK' : EINWAND;
        // Zwei Einwaende zum selben Bau: ein staerkerer Worker baut neu, solange die Freigabe noch gilt.
        const verlauf = (await leser.ereignisseJe([k.nr], BAU_ARTEN)).get(k.nr) ?? [];
        const bau = verlauf.findIndex((x) => x.art === 'gebaut');
        const zweiter = verlauf.slice(0, Math.max(0, bau)).some((x) => x.art === 'begutachtet' && x.kurz.startsWith(EINWAND));
        const bauer = new Set(seitFreigabe(verlauf).flatMap((x) => (x.art === 'gebaut' || x.art === 'gescheitert' ? [x.von] : [])));
        const stufe =
            wort === EINWAND && zweiter && k.freigabeVer === k.ver && !(await ProjektWorkerDienst.neuGefragt(k.nr, leser))
                ? ProjektWorkerDienst.stufeUeber(bauer, k, await ProjektWorkerDienst.ohneGegner(k, leser), this.uhr())
                : null;
        return {
            wert: { knoten: stueck.nr, status: stufe ? 'freigegeben' : k.status },
            stuecke: { loese: [stueck] },
            ...(stufe
                ? {
                      knoten: [
                          {
                              nr: k.nr,
                              erwartet: { status: k.status, ver: k.ver },
                              setze: { status: 'freigegeben', wartetAuf: 'worker', stufe },
                          },
                      ],
                  }
                : {}),
            ereignisse: [
                {
                    knotenNr: stueck.nr,
                    art: 'begutachtet',
                    vonArt: 'agent',
                    von: halter(worker.wid),
                    statusVon: k.status,
                    statusNach: k.status,
                    knotenVer: k.ver,
                    kurz: einzeilig(`${wort} (${worker.name}): ${text}`),
                    text,
                    modell: worker.modell,
                    wartetAuf: k.wartetAuf,
                },
                ...(stufe ? [hochgestuft(worker, k, 'freigegeben', stufe, 'two objections')] : []),
            ],
        };
    }

    // ------------------------------------------------------------------ Freigeben

    /** Abgelaufene Stuecke freigeben, dazu die entfernter Worker und die, deren Rolle der Worker nicht mehr hat. */
    private async gibFrei(pid: string): Promise<void> {
        const faellig = async (
            stuecke: readonly ProjektStueckZeile[],
            da: (s: ProjektStueckZeile) => Promise<boolean>,
        ): Promise<ProjektStueckZeile[]> => {
            const liste: ProjektStueckZeile[] = [];
            for (const s of stuecke) if (s.bis <= this.uhr() || !(await da(s))) liste.push(s);
            return liste;
        };
        const [alle, worker] = await Promise.all([this.store.stueckeVon(pid), this.store.workerVon(pid)]);
        const rollen = new Map(worker.map((w) => [w.wid, w.rollen]));
        for (const { wid, nr } of await faellig(alle, async (s) => rollen.get(s.wid)?.includes(s.zweck) ?? false)) {
            // Je Stueck eine Transaktion; unter der Sperre noch einmal pruefen (es kann eben verlaengert oder geliefert sein).
            const gib =
                (fragen: boolean) =>
                async (leser: ProjektTxLeser): Promise<Plan<null>> => {
                    const jetzt = (await leser.stuecke()).filter((s) => s.wid === wid && s.nr === nr);
                    const [s] = await faellig(jetzt, async (x) => (await leser.worker(x.wid))?.rollen.includes(x.zweck) ?? false);
                    if (!s) return { wert: null };
                    const stuecke = { loese: [s] };
                    const [k] = await leser.knoten([s.nr]);
                    if (!k || !ProjektWorkerDienst.passt(s, k)) return { wert: null, stuecke };
                    if (s.zweck === 'recherchieren' && s.bis <= this.uhr())
                        return { ...(await this.forschungOhneErgebnis(s, ABGELAUFEN, leser)), stuecke };
                    if (s.zweck !== 'bauen') return { wert: null, stuecke };
                    const besitzer = await leser.worker(wid);
                    const plan = await this.ohneErgebnis(
                        besitzer ?? { wid, modell: null },
                        s,
                        s.bis <= this.uhr() ? ABGELAUFEN : null,
                        leser,
                        fragen,
                    );
                    return 'abbruch' in plan ? plan : { ...plan, wert: null, stuecke };
                };
            const r = await this.store.aendere<null>(pid, gib(true));
            if (!r.ok && 'grund' in r && r.grund === 'zu_viele_knoten') await this.store.aendere<null>(pid, gib(false));
            this.melde(pid);
        }
    }

    /** Eine Bau-Aufgabe ohne Ergebnis: wieder frei, beim MAX_ABGELAUFEN-ten Mal eine Frage an den Menschen. `grund` null = zaehlt nicht mit. */
    private async ohneErgebnis(
        wer: Handelnder,
        s: ProjektStueckZeile,
        grund: string | null,
        leser: ProjektTxLeser,
        fragen: boolean,
    ): Promise<Plan<ProjektSchreibDaten>> {
        if (fragen && grund && (await ProjektWorkerDienst.rueckfaelle(s.nr, leser)) + 1 >= MAX_ABGELAUFEN) {
            const befund = `This task came back from the workers ${MAX_ABGELAUFEN} times without a result. Is it too big?`;
            return this.uebergang(wer, { op: 'fertig', knoten: s.nr, ver: s.ver, ergebnis: 'gescheitert', befund }, leser);
        }
        const plan = await this.uebergang(wer, { op: 'zuruecksetzen', knoten: s.nr }, leser);
        if ('abbruch' in plan || !grund) return plan;
        return { ...plan, ereignisse: plan.ereignisse?.map((e) => ({ ...e, kurz: grund })) };
    }

    /** Wie oft die Aufgabe seit der letzten Freigabe schon ohne Ergebnis zurueckkam. */
    private static async rueckfaelle(nr: number, leser: ProjektTxLeser): Promise<number> {
        let n = 0;
        for (const e of await leser.ereignisse([nr], 200)) {
            if (e.art === 'freigegeben') break;
            if (e.art === 'rueckfall' && (e.kurz === ABGELAUFEN || e.kurz === ZURUECK)) n++;
        }
        return n;
    }

    // ------------------------------------------------------------------ gemeinsam

    /** Schreiben am eigenen Stueck, unter der Kopfsperre: Worker noch da, Stueck noch seins, Knoten noch im Stand dazu. */
    private async amStueck<T>(
        schluessel: unknown,
        /** Welches Stueck; fehlt = das einzige. */
        knoten: unknown,
        /** pid, wenn es die Nummer in mehreren seiner Projekte gibt. */
        projekt: unknown,
        plane: (stueck: ProjektStueckZeile, leser: ProjektTxLeser, worker: ProjektWorkerZeile) => Promise<Plan<T>>,
    ): Promise<WorkerErgebnis<T>> {
        const wer = await this.wer(schluessel);
        if (!wer) return schluesselUngueltig();
        const koepfe = projekteVon(wer, projekt);
        if (!koepfe) return fremdesProjekt(wer);
        const { wid } = wer.worker;
        const hat = await this.inDerHand(wid, koepfe);
        const treffer = knoten === undefined ? hat : hat.filter((s) => s.nr === knoten);
        const liste = hat.map((s) => `K${s.nr}`).join(', ');
        if (treffer.length > 1)
            return knoten === undefined
                ? konflikt(`you hold ${liste}: say which task`)
                : mehrdeutig(
                      treffer[0].nr,
                      koepfe.filter((k) => treffer.some((s) => s.pid === k.pid)),
                  );
        if (treffer.length === 0) return konflikt(hat.length > 0 ? `you hold ${liste}, not that one` : 'kein_stueck');
        const { pid, nr } = treffer[0];
        // Auch wenn gerade nur eins passt: das gemeinte kann inzwischen weg sein, dann landete das Ergebnis im falschen Projekt.
        // Die Meldung nennt das uebrige nicht, sonst schriebe ein Modell es einfach ab.
        if (projekt === undefined && (wer.koepfe.length > 1 || treffer[0].mehrere))
            return konflikt(
                `name the project this work came from, as given by fetch_work. If you lost it, call fetch_work with task ${nr}`,
            );
        const r = await this.store.aendere<T>(pid, async (leser) => {
            const ich = await leser.worker(wid, wer.schluesselHash);
            if (!ich) return { abbruch: true, fehler: 'keine_rechte', grund: 'worker' };
            const stueck = (await leser.stuecke()).find((s) => s.wid === wid && s.nr === nr);
            const [k] = stueck ? await leser.knoten([stueck.nr]) : [];
            if (!stueck || !k || !ich.rollen.includes(stueck.zweck) || !(await ProjektWorkerDienst.gilt(stueck, k, leser)))
                return { abbruch: true, fehler: 'konflikt', grund: 'kein_stueck' };
            return plane(stueck, leser, ich);
        });
        if (r.ok) {
            this.melde(pid);
            return { ok: true, daten: r.wert };
        }
        const grund = 'grund' in r ? r.grund : undefined;
        if (grund === 'worker' || r.fehler === 'nicht_gefunden')
            return (await this.giltNoch(wer.schluesselHash)) ? konflikt('kein_stueck') : schluesselUngueltig();
        if (grund === 'zu_viele_knoten') return nein('konflikt', PROJEKT_VOLL);
        if (r.fehler === 'ungueltig') return nein('ungueltig', `Invalid or missing: ${grund ?? 'input'}.`);
        return konflikt(grund ?? r.fehler);
    }

    /** Passt das Stueck noch zum Knoten (nicht geaendert, nicht weitergewandert, bei bauen noch der Halter)? */
    private static passt(s: ProjektStueckZeile, k: ProjektKnotenZeile): boolean {
        if (k.ver !== s.ver) return false;
        if (s.zweck === 'recherchieren') return k.status === 'offen' && k.wartetAuf === 'worker';
        return s.zweck === 'bauen' ? k.status === 'in_arbeit' && k.nimmtVon === halter(s.wid) : k.status === STATUS_JE_ROLLE[s.zweck];
    }

    /**
     * Wie `passt`, und seit dem Holen lief keine neue Runde: zurueckgewiesen und neu gebaut (oder gefragt und wieder vorgelegt)
     * laesst `ver` stehen, ein Gutachten zum alten Bau zaehlte sonst fuer den neuen.
     */
    private static async gilt(s: ProjektStueckZeile, k: ProjektKnotenZeile, leser: ProjektTxLeser): Promise<boolean> {
        if (!ProjektWorkerDienst.passt(s, k)) return false;
        if (s.zweck === 'bauen' || s.zweck === 'recherchieren') return true;
        const beginn = (await leser.ereignisse([k.nr], 200)).find((e) => e.statusNach === k.status && e.statusVon !== k.status);
        return !beginn || beginn.am <= s.seit;
    }

    /** Ein Uebergang als dieser Worker. Die Op waehlt immer dieser Dienst, nie der Worker. */
    private async uebergang(
        wer: Handelnder,
        anfrage: Readonly<Record<string, unknown>>,
        leser: ProjektTxLeser,
        recherche = false,
    ): Promise<Plan<ProjektSchreibDaten>> {
        const v = new ProjektUebergaenge({ nutzerId: halter(wer.wid), vonArt: 'agent' }, this.uhr, {
            modell: wer.modell ?? '',
            recherche,
        }).vorbereite(anfrage);
        return v.ok ? v.plane(leser) : { abbruch: true, fehler: v.fehler, grund: v.grund };
    }

    /** Der Worker zu einem Schluessel, mit den Projekten, die es noch gibt und die noch seinem Besitzer gehoeren. */
    private async wer(schluessel: unknown): Promise<Wer | null> {
        if (typeof schluessel !== 'string' || !schluessel.startsWith(SCHLUESSEL_ANFANG) || schluessel.length > 100) return null;
        const schluesselHash = hash(schluessel);
        const worker = await this.store.workerZuSchluessel(schluesselHash);
        if (!worker) return null;
        const da = new Map((await this.store.koepfe(worker.projekte)).map((k) => [k.pid, k]));
        const koepfe = worker.projekte.flatMap((pid) => da.get(pid) ?? []).filter((k) => k.besitzerId === worker.angelegtVon);
        const jetzt = this.uhr();
        if (jetzt - (worker.gesehenAm ?? 0) >= GESEHEN_ALLE_MS) await this.store.workerGesehen(worker.wid, jetzt);
        return { worker, koepfe, schluesselHash };
    }

    private async giltNoch(schluesselHash: string): Promise<boolean> {
        return (await this.store.workerZuSchluessel(schluesselHash)) !== null;
    }

    private async auftrag(
        kopf: ProjektKopfZeile,
        worker: ProjektPoolWorker,
        s: ProjektStueckZeile,
        mehrere: boolean,
    ): Promise<WorkerAuftrag> {
        const pid = kopf.pid;
        const schlank = await this.store.schlank(pid);
        const eltern = new Map(schlank.map((k) => [k.nr, k.elternNr]));
        const wegNrs: number[] = [];
        for (let nr = eltern.get(s.nr) ?? null; nr !== null && !wegNrs.includes(nr); nr = eltern.get(nr) ?? null) wegNrs.unshift(nr);
        // Eine Variante bringt mit, was an der verglichenen Aufgabe geklaert und geplant wurde.
        const je0 = new Map(schlank.map((k) => [k.nr, k]));
        const selbst = je0.get(s.nr);
        const oben = selbst?.variante && selbst.elternNr !== null ? je0.get(selbst.elternNr) : undefined;
        const basis = oben?.status === 'vergleich' ? oben.nr : null;
        const fragen = schlank.filter(
            (k) => k.elternNr !== null && (k.elternNr === s.nr || k.elternNr === basis) && k.art === 'frage' && k.status !== 'verworfen',
        );
        const [knoten, ereignisse, antworten] = await Promise.all([
            this.store.knoten(pid, [s.nr, ...wegNrs, ...fragen.map((f) => f.nr)], true),
            this.store.ereignisse(pid, { knotenNrs: [s.nr, ...(basis === null ? [] : [basis])], grenze: 200, mitText: true }),
            this.store.ereignisse(pid, { knotenNrs: fragen.map((f) => f.nr), art: 'beantwortet', grenze: 1000, mitText: true }),
        ]);
        const je = new Map(knoten.map((k) => [k.nr, k]));
        const antwort = (nr: number): { antwort: string | null; von?: 'mensch' | 'recherche' } => {
            const e = antworten.find((x) => x.knotenNr === nr);
            return e ? { antwort: e.text ?? null, von: e.von.startsWith(HALTER_ANFANG) ? 'recherche' : 'mensch' } : { antwort: null };
        };
        const team = s.zweck === 'planen' ? await this.store.workerVon(pid) : null;
        const frage = (nr: number): string => [je.get(nr)?.titel, je.get(nr)?.text || je.get(nr)?.kurz].filter(Boolean).join('\n');
        const geliefert = ereignisse.filter(
            (e) =>
                (e.knotenNr === s.nr || e.art === 'geprueft_bereit') &&
                e.text &&
                ['geprueft_bereit', 'geprueft_fragen', 'gebaut', 'gescheitert', 'begutachtet', 'zurueckgewiesen'].includes(e.art),
        );
        return {
            knoten: s.nr,
            zweck: s.zweck,
            bis: s.bis,
            projekt: kopf.titel,
            ...(mehrere ? { pid } : {}),
            titel: je.get(s.nr)?.titel ?? '',
            einweisung: worker.einweisung,
            weg: wegNrs.map((nr) => ({ nr, titel: je.get(nr)?.titel ?? '', kurz: je.get(nr)?.kurz ?? '' })),
            text: je.get(s.nr)?.text || je.get(s.nr)?.kurz || '',
            fragen: fragen.map((f) => ({ nr: f.nr, frage: frage(f.nr), ...antwort(f.nr) })),
            vorher: geliefert
                .slice(0, 6)
                .reverse()
                .map((e) => ({ art: e.art, text: e.text!, ...(e.modell ? { modell: e.modell } : {}) })),
            ...(team
                ? {
                      team: {
                          bauer: team.filter((w) => w.rollen.includes('bauen')).map((w) => ({ stufe: w.stufe, kann: w.kann })),
                          recherche: team.some((w) => w.rollen.includes('recherchieren') && frisch(w, this.uhr())),
                      },
                  }
                : {}),
        };
    }

    /** Das Projekt, wenn es diesem Nutzer gehoert; sonst null (ein fremdes sieht aus wie keins). */
    private async eigenes(nutzerId: string, pid: string): Promise<ProjektKopfZeile | null> {
        const kopf = typeof nutzerId === 'string' && nutzerId && typeof pid === 'string' ? await this.store.kopf(pid) : null;
        return kopf?.besitzerId === nutzerId ? kopf : null;
    }

    private static sicht(w: Omit<ProjektPoolWorker, 'projekte'>, stuecke: readonly ProjektStueckZeile[]): WorkerSicht {
        return {
            wid: w.wid,
            name: w.name,
            rollen: w.rollen,
            einweisung: w.einweisung,
            modell: w.modell,
            stufe: w.stufe,
            kann: w.kann,
            gleichzeitig: w.gleichzeitig,
            gesehenAm: w.gesehenAm,
            stuecke: stuecke.filter((x) => x.wid === w.wid).map(stueckSicht),
        };
    }

    private static felder(eingabe: unknown, alles: boolean): Partial<ProjektWorkerProfil> | string {
        if (!objekt(eingabe)) return 'An object is required.';
        const { name, rollen, einweisung, modell, stufe, kann, gleichzeitig } = eingabe;
        const aus: { -readonly [F in keyof ProjektWorkerProfil]?: ProjektWorkerProfil[F] } = {};
        if (name !== undefined || alles) {
            const n = typeof name === 'string' ? name.replace(STEUERZEICHEN, ' ').replace(/\s+/g, ' ').trim() : '';
            if (!n || n.length > GRENZE_NAME) return `A name of 1 to ${GRENZE_NAME} characters is required.`;
            aus.name = n;
        }
        if (modell !== undefined || alles) {
            const m = typeof modell === 'string' ? modell.replace(STEUERZEICHEN, ' ').replace(/\s+/g, ' ').trim() : '';
            if (!m || m.length > GRENZE_MODELL) return `The model is required, with at most ${GRENZE_MODELL} characters.`;
            aus.modell = m;
        }
        if (stufe !== undefined || alles) {
            if (!PROJEKT_STUFEN.includes(stufe as number)) return 'The level must be 1 (light), 2 (medium) or 3 (strong).';
            aus.stufe = stufe as number;
        }
        if (kann !== undefined || alles) {
            const liste: readonly unknown[] = kann === undefined ? [] : Array.isArray(kann) ? kann : [null];
            if (!liste.every((f) => (PROJEKT_FAEHIGKEITEN as readonly unknown[]).includes(f)))
                return `Abilities can only be: ${PROJEKT_FAEHIGKEITEN.join(', ')}.`;
            aus.kann = PROJEKT_FAEHIGKEITEN.filter((f) => liste.includes(f));
        }
        if (gleichzeitig !== undefined || alles) {
            const n = gleichzeitig ?? 1;
            if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_GLEICHZEITIG)
                return `Tasks at the same time: 1 to ${MAX_GLEICHZEITIG}.`;
            aus.gleichzeitig = n;
        }
        if (rollen !== undefined || alles) {
            if (!Array.isArray(rollen) || rollen.length === 0 || !rollen.every((r) => PROJEKT_WORKER_ROLLEN.includes(r)))
                return `At least one role is required: ${PROJEKT_WORKER_ROLLEN.join(', ')}.`;
            aus.rollen = PROJEKT_WORKER_ROLLEN.filter((r) => rollen.includes(r));
        }
        if (einweisung !== undefined) {
            if (typeof einweisung !== 'string' || einweisung.length > GRENZE_EINWEISUNG)
                return `The briefing can have at most ${GRENZE_EINWEISUNG} characters.`;
            aus.einweisung = einweisung.trim();
        }
        return Object.keys(aus).length > 0 ? aus : 'Nothing to change.';
    }

    private melde(pid: string): void {
        this.geaendert(pid);
        try {
            this.beiAenderung?.(pid);
        } catch {
            // Der Melder scheitert fuer sich, die Aenderung steht.
        }
    }
}

function stueckSicht(s: ProjektStueckZeile): WorkerStueck {
    return { projekt: s.pid, knoten: s.nr, zweck: s.zweck, bis: s.bis };
}

/** Alle Projekte des Workers, oder nur das genannte; null = in dem arbeitet er nicht. */
function projekteVon(wer: Wer, projekt: unknown): readonly ProjektKopfZeile[] | null {
    if (projekt === undefined || projekt === null || projekt === '') return wer.koepfe;
    const eins = wer.koepfe.filter((k) => k.pid === projekt);
    return eins.length > 0 ? eins : null;
}

function projektliste(koepfe: readonly ProjektKopfZeile[]): string {
    return koepfe.length > 0
        ? `Your projects: ${koepfe.map((k) => `"${k.pid}" (${einzeilig(k.titel)})`).join(', ')}.`
        : 'You are in no project yet.';
}

/** Wer ein Knoten haelt oder ein Ereignis schrieb: nie eine Nutzer-ID (UUID), also nie mit dem Besitzer verwechselbar. */
function halter(wid: string): string {
    return HALTER_ANFANG + wid;
}

function hash(wert: string): string {
    return createHash('sha256').update(wert).digest('hex');
}

function zufall(zeichen: string, laenge: number): string {
    return Array.from({ length: laenge }, () => zeichen[randomInt(zeichen.length)]).join('');
}

function neuerSchluessel(): string {
    return SCHLUESSEL_ANFANG + randomBytes(32).toString('base64url');
}

function objekt(wert: unknown): wert is Record<string, unknown> {
    return typeof wert === 'object' && wert !== null && !Array.isArray(wert);
}

function ereignis(nutzerId: string, kurz: string): { art: string; vonArt: string; von: string; kurz: string } {
    return { art: 'einstellung', vonArt: 'nutzer', von: nutzerId, kurz };
}

type Nein = Extract<WorkerErgebnis<never>, { ok: false }>;

function nein(fehler: WorkerFehler, text: string): Nein {
    return { ok: false, fehler, text };
}

function nichtGefunden(): Nein {
    return nein('nicht_gefunden', 'No such project or worker, or it is not yours.');
}

function projektVoll(): Nein {
    return nein('zu_viele', `A project can have at most ${MAX_WORKER_JE_PROJEKT} workers.`);
}

function fremdesProjekt(wer: Wer): Nein {
    return nein('ungueltig', `You are not in that project. ${projektliste(wer.koepfe)}`);
}

function mehrdeutig(nr: number, koepfe: readonly ProjektKopfZeile[]): Nein {
    return konflikt(`you hold K${nr} in ${koepfe.length} projects, say which project: ${koepfe.map((k) => `"${k.pid}"`).join(' or ')}`);
}

function schluesselUngueltig(): Nein {
    return nein('schluessel_ungueltig', 'This key is not valid (any more). Its owner can make a new one.');
}

function konflikt(grund: string): Nein {
    return nein(
        'konflikt',
        grund === 'kein_stueck' ? 'You hold no piece of work: it was delivered, changed, or its deadline passed.' : `Conflict: ${grund}.`,
    );
}

function frisch(w: ProjektWorkerZeile, jetzt: number): boolean {
    return jetzt - (w.gesehenAm ?? 0) < FRISCH_MS;
}

function faehigkeiten(k: Pick<ProjektKnotenZeile, 'braucht'>): ProjektFaehigkeit[] {
    return PROJEKT_FAEHIGKEITEN.filter((f) => k.braucht?.split(',').includes(f));
}

function reichtZumBauen(w: ProjektWorkerZeile, k: Pick<ProjektKnotenZeile, 'stufe' | 'braucht' | 'fuer'>): boolean {
    // Zugewiesen: der Mensch hat ausgesucht, Stufe und Faehigkeiten entscheiden nicht mehr.
    if (k.fuer) return k.fuer === w.wid && w.rollen.includes('bauen');
    return w.rollen.includes('bauen') && w.stufe >= (k.stufe ?? 1) && faehigkeiten(k).every((f) => w.kann.includes(f));
}

/** Freitext des Besitzers: Gross/klein, Leer- und Satzzeichen machen kein anderes Modell. */
function gleichesModell(a: string, b: string): boolean {
    const kern = (m: string): string => m.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    return kern(a) === kern(b);
}

/** Die Ereignisse (neueste zuerst) bis zur letzten Freigabe. */
function seitFreigabe(ereignisse: readonly ProjektEreignisZeile[]): readonly ProjektEreignisZeile[] {
    const i = ereignisse.findIndex((e) => e.art === 'freigegeben');
    return i < 0 ? ereignisse : ereignisse.slice(0, i);
}

function sauber(text: unknown): string {
    return typeof text === 'string' ? text.replaceAll('\0', '').trim().slice(0, GRENZE_BEFUND) : '';
}

function einzeilig(text: string): string {
    return text.replace(STEUERZEICHEN, ' ').slice(0, GRENZE_KURZ);
}

function hochgestuft(w: ProjektWorkerZeile, k: ProjektKnotenZeile, nach: string, stufe: number, grund: string): ProjektEreignisNeu {
    return {
        knotenNr: k.nr,
        art: 'hochgestuft',
        vonArt: 'agent',
        von: halter(w.wid),
        statusVon: k.status,
        statusNach: nach,
        knotenVer: k.ver,
        kurz: `Now for a ${STUFENNAME[stufe]} worker, after ${grund}`,
        wartetAuf: 'worker',
    };
}
