/**
 * =========================================================================
 *  PROJEKT-MELDER — der Aenderungs-Lauscher des Projekt-Dogs (0.13.0, Phase 6)
 * =========================================================================
 *
 * Nach jeder Aenderung an einem Projekt stoesst der Dienst den Melder an (`angestossen(pid)`, ohne await). Der Melder
 * entprellt je Projekt (30 s nach der letzten Aenderung, spaetestens 120 s nach der ersten) und startet dann fuer jede
 * Lauscher-Bindung des Projekts einen Lauf des Lauscher-Kennels mit den neuen Ereignissen als Body.
 *
 * - Doppellauf bei zwei Instanzen verhindert der Merker in der Ablage (`beanspruche`): nur wer ihn bekommt, laeuft.
 * - Vor jedem Lauf prueft die eingespritzte `pruefe` frisch (Bindung lebt, keine Editoren am Lauscher-Kennel, eigene Hand
 *   mit Bestaetigung des Besitzers an der Kopfversion, Binder >= leser; ein Lesefehler ist ein Scheitern, nie „tot“)
 *   und nennt den Ausfuehrenden (Kennel-Besitzer des Lauscher-Kennels). Scheitert sie, gibt es keinen Lauf. Die eigene
 *   Hand gilt nur hier (Lauf mit fremder Identitaet ohne Zutun eines Menschen); fuer das Schreiben ins Projekt sonst
 *   zaehlen nur die erteilten Freigaben (ProjektRegeln).
 * - Ereignisse mit `vonArt = 'lauscher'` stossen nie einen Lauf an (Schleifen-Bremse); im Body stehen sie, wenn auch
 *   andere Ereignisse den Lauf ausloesen. Nach dem Filter nichts uebrig → gemeldet ohne Lauf, ohne Sperre.
 * - Body nur aus einer festen Feldliste (nie Langtext, nie Nutzer-IDs): hoechstens 20 Ereignisse ab `gemeldetBis`,
 *   der Rest als Zahl `weitere`.
 * - Jeder gestartete Lauf (gelungen oder gescheitert) setzt `letzterLaufAm` (Sicht des Lauschers); eine gescheiterte
 *   Pruefung ohne Lauf und „gemeldet ohne Lauf“ nicht.
 * - Lauf ok → gemeldet, Sperre 60 s (Mindestabstand). Lauf oder Pruefung scheitert → Rueckfall 1, 5, 15 min (ein
 *   groesseres `erneutNachMs` des Laufs geht vor); der dritte Fehlschlag ueberspringt den Stapel. Gesamtfrist 60 s.
 * - Liegengebliebenes (Sperre, fremde Instanz, Rueckfall) holt ein Timer je (pid, kennel) nach Ablauf der Sperre nach;
 *   nach einem Neustart `startRunde()`.
 *
 * Zustand im Prozess: nur Timer und laufende Abbruch-Signale. Projektdaten leben nur fuer einen Durchgang. Das Log
 * nennt pid, Kennel und einen Grund — keine Nutzer-IDs, keine Inhalte.
 */

import type { IProjektStore, ProjektEreignisZeile, ProjektKopfZeile, ProjektZugangZeile } from '../ablage/IProjektStore';

/** Ein Ereignis in der Meldung an den Lauscher-Kennel. */
export interface ProjektMeldungEreignis {
    readonly nr: number;
    /** Knoten-Nummer; 0 = das Projekt selbst (Einstellung, Bindung). */
    readonly knoten: number;
    readonly art: string;
    /** Status des Knotens nach dem Ereignis ('' wenn unveraendert). */
    readonly status: string;
    readonly wartetAuf: string;
    /** Titel des Knotens, hoechstens 120 Zeichen ('' beim Projekt selbst). */
    readonly titel: string;
    /** Kurztext des Ereignisses, hoechstens 200 Zeichen. */
    readonly kurz: string;
    readonly vonArt: string;
}

/** Der Body des Lauscher-Laufs. */
export interface ProjektMeldung {
    readonly projekt: string;
    readonly titel: string;
    /** Gemeldet bis zu dieser Ereignis-Nummer. */
    readonly bis: number;
    readonly ereignisse: readonly ProjektMeldungEreignis[];
    /** Weitere passende Ereignisse bis `bis`, die nicht im Body stehen. */
    readonly weitere: number;
}

export type ProjektMelderPruefung = { readonly ok: true; readonly ausfuehrender: string } | { readonly ok: false; readonly grund: string };
export type ProjektMelderLaufErgebnis =
    { readonly ok: true } | { readonly ok: false; readonly grund: string; readonly erneutNachMs?: number };

export interface ProjektMelderTimer {
    setze(fn: () => unknown, ms: number): unknown;
    loesche(handle: unknown): void;
}

export interface ProjektMelderAbhaengigkeiten {
    readonly store: IProjektStore;
    /** Prueft vor jedem Lauf (frisch, nie gemerkt): Bindung lebt, keine Editoren am Lauscher-Kennel, eigene Hand, Binder >= leser. */
    pruefe(zugang: ProjektZugangZeile): Promise<ProjektMelderPruefung>;
    /** Startet den Lauf des Lauscher-Kennels (weg lauscher, anfrageBody true, projekt = pid) als `ausfuehrender`. */
    laufe(zugang: ProjektZugangZeile, ausfuehrender: string, body: ProjektMeldung, signal: AbortSignal): Promise<ProjektMelderLaufErgebnis>;
    readonly uhr?: () => number;
    readonly timer?: ProjektMelderTimer;
    readonly log?: (text: string) => void;
}

/** Entprellen: so lange nach der letzten Aenderung … */
export const MELDER_ENTPRELL_MS = 30_000;
/** … aber spaetestens so lange nach der ersten. */
export const MELDER_ENTPRELL_HOECHSTENS_MS = 120_000;
/** Sperre beim Beanspruchen (laenger als die Gesamtfrist eines Laufs). */
export const MELDER_ANSPRUCH_MS = 120_000;
/** Mindestabstand zwischen zwei Laeufen eines Lauscher-Kennels fuer ein Projekt (K3). */
export const MELDER_MINDESTABSTAND_MS = 60_000;
/** Gesamtfrist je Lauf. */
export const MELDER_FRIST_MS = 60_000;
/** Rueckfall nach dem 1., 2., 3. Fehlschlag; der dritte ueberspringt den Stapel. */
export const MELDER_RUECKFALL_MS: readonly number[] = [60_000, 300_000, 900_000];
/** Hoechstens so viele Ereignisse im Body. */
export const MELDER_MAX_EREIGNISSE = 20;

const SEITE = 500;
const TITEL_MAX = 120;
const KURZ_MAX = 200;

const STANDARD_TIMER: ProjektMelderTimer = {
    setze(fn, ms) {
        const handle = setTimeout(fn, ms);
        handle.unref?.();
        return handle;
    },
    loesche(handle) {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
};

export class ProjektMelder {
    private readonly uhr: () => number;
    private readonly timer: ProjektMelderTimer;
    private readonly log: (text: string) => void;
    /** Entprell-Timer je pid, mit der Zeit der ersten Aenderung. */
    private readonly entprellt = new Map<string, { readonly erste: number; readonly handle: unknown }>();
    /** Ein Nachfass-Timer je (pid, kennel) auf das Ende der Sperre. */
    private readonly nachfassen = new Map<string, unknown>();
    /** Laufende Meldungen je (pid, kennel), mit ihrem Abbruch. */
    private readonly laufend = new Map<string, AbortController>();
    /** Laufende Durchgaenge — `schliesse` wartet auf sie. */
    private readonly offen = new Set<Promise<void>>();
    private geschlossen = false;

    constructor(private readonly ab: ProjektMelderAbhaengigkeiten) {
        this.uhr = ab.uhr ?? Date.now;
        this.timer = ab.timer ?? STANDARD_TIMER;
        this.log = ab.log ?? ((text) => console.log(text));
    }

    /** Nach dem Commit einer Aenderung, ohne await: entprellt, dann ein Durchgang fuer das Projekt. */
    angestossen(pid: string): void {
        if (this.geschlossen) return;
        const jetzt = this.uhr();
        const alt = this.entprellt.get(pid);
        if (alt) this.timer.loesche(alt.handle);
        const erste = alt?.erste ?? jetzt;
        const faellig = Math.min(jetzt + MELDER_ENTPRELL_MS, erste + MELDER_ENTPRELL_HOECHSTENS_MS);
        const handle = this.timer.setze(
            () => {
                this.entprellt.delete(pid);
                return this.starte(pid);
            },
            Math.max(0, faellig - jetzt),
        );
        this.entprellt.set(pid, { erste, handle });
    }

    /** Einmal beim Start: alle Lauscher mit ungemeldeten Ereignissen abarbeiten (der Merker verhindert Doppellaeufe). */
    async startRunde(): Promise<void> {
        if (this.geschlossen) return;
        let pids: string[];
        try {
            pids = [...new Set((await this.ab.store.lauscherFaellig()).map((z) => z.pid))];
        } catch (err) {
            this.protokolliere('-', '-', `ablage_fehler:${ProjektMelder.fehlerName(err)}`);
            return;
        }
        await Promise.all(pids.map((pid) => this.starte(pid)));
    }

    /** Timer loeschen, laufende Laeufe abbrechen und auf die Durchgaenge warten. */
    async schliesse(): Promise<void> {
        this.geschlossen = true;
        for (const { handle } of this.entprellt.values()) this.timer.loesche(handle);
        this.entprellt.clear();
        for (const handle of this.nachfassen.values()) this.timer.loesche(handle);
        this.nachfassen.clear();
        for (const steuerung of this.laufend.values()) steuerung.abort();
        while (this.offen.size > 0) await Promise.allSettled([...this.offen]);
    }

    // ------------------------------------------------------------------ Durchgang

    /** Ein Durchgang fuer ein Projekt (oder nur einen seiner Lauscher); wirft nie. */
    private starte(pid: string, nurKennel?: string): Promise<void> {
        const durchgang: Promise<void> = this.durchgang(pid, nurKennel)
            .catch((err) => this.protokolliere(pid, nurKennel ?? '-', `ablage_fehler:${ProjektMelder.fehlerName(err)}`))
            .finally(() => this.offen.delete(durchgang));
        this.offen.add(durchgang);
        return durchgang;
    }

    private async durchgang(pid: string, nurKennel?: string): Promise<void> {
        if (this.geschlossen) return;
        const kopf = await this.ab.store.kopf(pid);
        if (!kopf) return;
        const lauscher = (await this.ab.store.zugaenge(pid)).filter(
            (z) => z.art === 'lauscher' && (nurKennel === undefined || z.kennelId === nurKennel),
        );
        // Je Lauscher fuer sich: ein Fehler bei einem haelt die anderen nicht auf, und der Durchgang endet erst mit allen.
        await Promise.all(
            lauscher.map((z) =>
                this.melde(kopf, z).catch((err) => this.protokolliere(pid, z.kennelId, `ablage_fehler:${ProjektMelder.fehlerName(err)}`)),
            ),
        );
    }

    private async melde(kopf: ProjektKopfZeile, gelesen: ProjektZugangZeile): Promise<void> {
        const { pid, kennelId } = gelesen;
        const bis = kopf.ereignisNr;
        const schluessel = ProjektMelder.schluessel(pid, kennelId);
        // Laeuft hier schon eine Meldung, fasst sie selbst nach; schon gemeldet → nichts zu tun.
        if (this.geschlossen || this.laufend.has(schluessel) || gelesen.gemeldetBis >= bis) return;
        const steuerung = new AbortController();
        this.laufend.set(schluessel, steuerung);
        try {
            const jetzt = this.uhr();
            if (gelesen.sperreBis >= jetzt) return this.fasseNach(pid, kennelId, gelesen.sperreBis);
            if (!(await this.ab.store.beanspruche(pid, kennelId, bis, jetzt, MELDER_ANSPRUCH_MS))) {
                // Sperre (Mindestabstand, Rueckfall) oder die andere Instanz: nach Ablauf der Sperre erneut.
                const frisch = await this.ab.store.zugang(pid, kennelId);
                if (frisch && frisch.gemeldetBis < bis) this.fasseNach(pid, kennelId, frisch.sperreBis);
                return;
            }
            try {
                // Frisch nach dem Beanspruchen: gemeldetBis, fehlerFolge und arten koennen sich geaendert haben.
                const zugang = await this.ab.store.zugang(pid, kennelId);
                if (!zugang || zugang.art !== 'lauscher') return;
                await this.meldeBeansprucht(kopf, zugang, bis, steuerung);
            } catch (err) {
                // Ablage gestoert: der Anspruch laeuft ab, dann erneut.
                this.fasseNach(pid, kennelId, jetzt + MELDER_ANSPRUCH_MS);
                throw err;
            }
        } finally {
            this.laufend.delete(schluessel);
        }
    }

    private async meldeBeansprucht(
        kopf: ProjektKopfZeile,
        zugang: ProjektZugangZeile,
        bis: number,
        steuerung: AbortController,
    ): Promise<void> {
        const { pid, kennelId } = zugang;
        const stapel = await this.stapel(zugang, bis);
        if (!stapel) {
            // Nichts, das einen Lauf ausloest: gemeldet ohne Lauf und ohne Sperre. Gleich nachfassen — ein Anstoss
            // waehrend dieses Durchgangs wurde uebergangen (`laufend`).
            await this.ab.store.gemeldet(pid, kennelId, bis, 0);
            this.fasseNach(pid, kennelId, this.uhr());
            return;
        }
        const meldung: ProjektMeldung = {
            projekt: pid,
            titel: kopf.titel,
            bis,
            ereignisse: await this.mitTiteln(pid, stapel.ereignisse),
            weitere: stapel.weitere,
        };

        let pruefung: ProjektMelderPruefung;
        try {
            pruefung = await this.ab.pruefe(zugang);
        } catch (err) {
            pruefung = { ok: false, grund: `pruefung_fehler:${ProjektMelder.fehlerName(err)}` };
        }
        // Geschlossen waehrend Lesen oder Pruefung: kein Lauf, nichts schreiben.
        if (this.geschlossen || steuerung.signal.aborted) return;
        if (!pruefung.ok) return this.scheitere(zugang, bis, pruefung.grund);

        const start = this.uhr();
        const ergebnis = await this.laufeMitFrist(zugang, pruefung.ausfuehrender, meldung, steuerung);
        // Abbruch durch `schliesse`: nichts schreiben — der Anspruch laeuft ab, die naechste Runde holt es nach.
        if (this.geschlossen) return;
        const ende = this.uhr();
        if (!ergebnis.ok) return this.scheitere(zugang, bis, ergebnis.grund, ergebnis.erneutNachMs, ende);
        await this.ab.store.gemeldet(pid, kennelId, bis, ende + MELDER_MINDESTABSTAND_MS, ende);
        this.protokolliere(pid, kennelId, `ok bis=${bis} dauer=${ende - start}ms`);
        this.fasseNach(pid, kennelId, ende + MELDER_MINDESTABSTAND_MS);
    }

    /**
     * Die Ereignisse nach `gemeldetBis` bis `bis`, gefiltert nach `arten`: die ersten 20 und die Zahl der weiteren.
     * null, wenn keines einen Lauf ausloest (leer oder nur Lauscher-Ereignisse).
     */
    private async stapel(
        zugang: ProjektZugangZeile,
        bis: number,
    ): Promise<{ readonly ereignisse: ProjektEreignisZeile[]; readonly weitere: number } | null> {
        const arten = ProjektMelder.arten(zugang.arten);
        const ereignisse: ProjektEreignisZeile[] = [];
        let weitere = 0;
        let anstoss = false;
        let ab = zugang.gemeldetBis;
        while (ab < bis) {
            const seite = await this.ab.store.ereignisseAb(zugang.pid, ab, SEITE);
            if (seite.length === 0) break;
            for (const e of seite) {
                if (e.nr > bis) break;
                if (!ProjektMelder.passt(e, arten)) continue;
                if (e.vonArt !== 'lauscher') anstoss = true;
                if (ereignisse.length < MELDER_MAX_EREIGNISSE) ereignisse.push(e);
                else weitere++;
            }
            ab = Math.min(bis, seite[seite.length - 1].nr);
            if (seite.length < SEITE) break;
        }
        return anstoss ? { ereignisse, weitere } : null;
    }

    /** Feste Feldliste — nie Langtext, nie Nutzer-IDs, nie `versionen`. Titel aus dem Knoten. */
    private async mitTiteln(pid: string, ereignisse: readonly ProjektEreignisZeile[]): Promise<ProjektMeldungEreignis[]> {
        const nrs = [...new Set(ereignisse.map((e) => e.knotenNr).filter((nr) => nr > 0))];
        const titel = new Map<number, string>();
        if (nrs.length > 0) for (const k of await this.ab.store.knoten(pid, nrs, false)) titel.set(k.nr, k.titel);
        return ereignisse.map((e) => ({
            nr: e.nr,
            knoten: e.knotenNr,
            art: e.art,
            status: e.statusNach ?? '',
            wartetAuf: e.wartetAuf,
            titel: ProjektMelder.kappe(titel.get(e.knotenNr) ?? '', TITEL_MAX),
            kurz: ProjektMelder.kappe(e.kurz, KURZ_MAX),
            vonArt: e.vonArt,
        }));
    }

    /** Der Lauf mit Gesamtfrist; wirft nie. Haelt sich `laufe` nicht an das Signal, gewinnt die Frist trotzdem. */
    private async laufeMitFrist(
        zugang: ProjektZugangZeile,
        ausfuehrender: string,
        meldung: ProjektMeldung,
        steuerung: AbortController,
    ): Promise<ProjektMelderLaufErgebnis> {
        const frist = this.timer.setze(() => steuerung.abort(), MELDER_FRIST_MS);
        const abgebrochen = new Promise<ProjektMelderLaufErgebnis>((aufloesen) => {
            const melde = () => aufloesen({ ok: false, grund: this.geschlossen ? 'geschlossen' : 'frist' });
            if (steuerung.signal.aborted) melde();
            else steuerung.signal.addEventListener('abort', melde, { once: true });
        });
        try {
            return await Promise.race([this.ab.laufe(zugang, ausfuehrender, meldung, steuerung.signal), abgebrochen]);
        } catch (err) {
            return { ok: false, grund: `lauf_fehler:${ProjektMelder.fehlerName(err)}` };
        } finally {
            this.timer.loesche(frist);
        }
    }

    /**
     * Rueckfall 1, 5, 15 min (oder `erneutNachMs`, wenn groesser); der dritte Fehlschlag ueberspringt den Stapel. `laufAm` nur,
     * wenn ein Lauf gestartet wurde.
     */
    private async scheitere(zugang: ProjektZugangZeile, bis: number, grund: string, erneutNachMs?: number, laufAm?: number): Promise<void> {
        const folge = Math.min(zugang.fehlerFolge + 1, MELDER_RUECKFALL_MS.length);
        const erneut = typeof erneutNachMs === 'number' && Number.isFinite(erneutNachMs) && erneutNachMs > 0 ? erneutNachMs : 0;
        const sperreBis = this.uhr() + Math.max(MELDER_RUECKFALL_MS[folge - 1], erneut);
        const ueberspringen = folge >= MELDER_RUECKFALL_MS.length;
        await this.ab.store.fehlgeschlagen(zugang.pid, zugang.kennelId, sperreBis, ueberspringen ? bis : undefined, laufAm);
        this.protokolliere(zugang.pid, zugang.kennelId, ueberspringen ? `${grund} uebersprungen_bis=${bis}` : `${grund} versuch=${folge}`);
        this.fasseNach(zugang.pid, zugang.kennelId, sperreBis);
    }

    /** Ein Timer je (pid, kennel) kurz nach dem Ende der Sperre (`beanspruche` verlangt sperreBis < jetzt). */
    private fasseNach(pid: string, kennelId: string, sperreBis: number): void {
        if (this.geschlossen) return;
        const schluessel = ProjektMelder.schluessel(pid, kennelId);
        const alt = this.nachfassen.get(schluessel);
        if (alt !== undefined) this.timer.loesche(alt);
        const handle = this.timer.setze(
            () => {
                this.nachfassen.delete(schluessel);
                return this.starte(pid, kennelId);
            },
            Math.max(0, sperreBis + 1 - this.uhr()),
        );
        this.nachfassen.set(schluessel, handle);
    }

    private protokolliere(pid: string, kennelId: string, grund: string): void {
        this.log(`[projekt-lauscher] pid=${pid} kennel=${kennelId} grund=${grund.replace(/[^\w .:=-]/g, '_').slice(0, 120)}`);
    }

    // ------------------------------------------------------------------ Hilfen

    /** Ereignis passt zum Filter; `wartet_mensch` trifft Ereignisse mit wartetAuf = mensch. null = alle. */
    private static passt(e: ProjektEreignisZeile, arten: ReadonlySet<string> | null): boolean {
        return arten === null || arten.has(e.art) || (arten.has('wartet_mensch') && e.wartetAuf === 'mensch');
    }

    /** `arten` der Bindung (JSON-Liste); null oder unlesbar = alle. */
    private static arten(json: string | null): ReadonlySet<string> | null {
        if (json === null) return null;
        try {
            const liste: unknown = JSON.parse(json);
            return Array.isArray(liste) ? new Set(liste.filter((a): a is string => typeof a === 'string')) : null;
        } catch {
            return null;
        }
    }

    private static kappe(text: string, max: number): string {
        return text.length > max ? text.slice(0, max) : text;
    }

    private static schluessel(pid: string, kennelId: string): string {
        return `${pid}\u0000${kennelId}`;
    }

    private static fehlerName(err: unknown): string {
        return err instanceof Error ? err.name : typeof err;
    }
}
