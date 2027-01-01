// ProjektAnsichten — die lesenden Ansichten eines Projekt-Laufs (SPEC 6). Liest ueber IProjektStore ausserhalb einer
// Transaktion und baut GENAU die Datenformen, die das Paket `dogs-projekt` erwartet (`typen.ts`, Teil 2); den Text baut
// das Paket. Zaehler, Pfade und Teilbaeume kommen aus der schlanken Sicht (eine Abfrage), nichts ist gespeichert. Jede
// Zeile wird Feld fuer Feld gebaut — keine Nutzer-IDs (auch nicht die des Halters: das Detail sagt nur `genommen` und
// `vonDir`), keine Langtexte in Listen.
// Ob gelesen werden darf, entscheidet vorher ProjektRegeln.pruefeLesen (eine Lauscher-Bindung nur im Lauscher-Lauf).
//
// Was die Rolle des Betrachters sieht (Leck 19.12.: eine oeffentliche `lesen`-Bindung gab per Query jede Ansicht frei):
// - editor und besitzer sehen alles, auch Eingaenge (Knoten der Art `eingang`: Feedback Dritter, oft anonym) und die
//   gebauten Versionen (`versionen` aus `fertig` — Kennel-IDs).
// - anonym und leser (und alles darunter) sehen Eingaenge nie: keine Zeile in ueberblick, wartet und knoten (nur die Zahl
//   `verborgeneEingaenge`), `detail`/`knoten`/`verlauf` eines Eingangs = nicht_gefunden (wie ein fehlender Knoten), kein
//   Ereignis eines Eingangs im Verlauf (das Einwurf-Ereignis traegt den Titel in `kurz`). Dazu fehlen die Ereignisse des
//   Projekts selbst (Knoten 0: Bindung, Einstellung — Verwaltung, kein Inhalt) und `versionen`.
// - Fuer alle gleich: `von`, `nimmtVon` und `freigabeVon` (Nutzer-IDs) erscheinen nie; `genommen` ist nur ein Ja/Nein
//   (der Status `in_arbeit` sagt dasselbe). Der Langtext eines Knotens, der kein Eingang ist, steht im Detail auch fuer
//   anonym/leser — dafuer gibt es die `lesen`-Bindung. Ein uebernommener Eingang ist ein neuer Knoten (Frage/Aufgabe),
//   den ein Editor bewusst ins Projekt geholt hat. Sein Ereignis `aus Eingang K…: <Titel>` traegt den Titel des Eingangs
//   von damals — der Knoten kann seither umbenannt sein; anonym/leser sehen davon nur `aus Eingang K…`.

import type {
    IProjektStore,
    ProjektEreignisZeile,
    ProjektKnotenSchlank,
    ProjektKnotenZeile,
    ProjektKopfZeile,
} from '../ablage/IProjektStore';
import {
    ProjektRang,
    type ProjektDaten,
    type ProjektDetailDaten,
    type ProjektEreignisDaten,
    type ProjektErgebnis,
    type ProjektKnotenArt,
    type ProjektListeDaten,
    type ProjektPfadStueck,
    type ProjektRolleOderKeine,
    type ProjektVergleichDaten,
    type ProjektWorkerDaten,
    type ProjektVerlaufDaten,
    type ProjektVersionVerweis,
    type ProjektWartetAuf,
    type ProjektWartetFortsetzung,
    type ProjektZaehler,
    type ProjektZeile,
} from './projektTypen';

/** Zeilen je Liste (`ueberblick`, `knoten`, offene Fragen im Detail; Standard von `wartet`). */
const ZEILEN = 30;
/** Hoechstens so viele Zeilen in `wartet` (n). */
const WARTET_GRENZE = 50;
/** So viele wartende Knoten je Abfrage (die Ablage kappt bei 1000); `wartet` liest bis zum Ende, um den Rest zu zaehlen. */
const WARTET_SEITE = 1000;
/** Hoechstens so viele Seiten (wartende Knoten sind durch die Knotengrenze 2000 + Reserve 50 begrenzt). */
const WARTET_SEITEN = 5;
/** Text-Ausschnitt im Detail. */
const TEXT_AUSSCHNITT = 3000;
/** Ereignisse im Detail. */
const DETAIL_EREIGNISSE = 10;
/** In diesen Status zeigt das Detail einer Aufgabe das Ergebnis des letzten Baus. */
const MIT_ERGEBNIS: ReadonlySet<string> = new Set(['abnahme', 'erledigt']);
const VERLAUF_STANDARD = 20;
const VERLAUF_GRENZE = 50;
const TIEFE_GRENZE = 10;
/** Hoechstens so viele Versionen je Aufgabe (wie die Grenze in `fertig`). */
const VERSIONEN_GRENZE = 10;
/** Kurztext des Uebernahme-Ereignisses (ProjektUebergaenge.eingangUebernehmen): `aus Eingang K<nr>: <Titel>`. */
const UEBERNAHME = /^aus Eingang K(\d+):/;
/** `gebaut`-Ereignisse je Aufgabe, die `wartet` fuer die Versionen liest (das neueste zaehlt). */
const GEBAUT_JE_AUFGABE = 5;
const ANSICHTEN = ['ueberblick', 'wartet', 'knoten', 'detail', 'verlauf', 'vergleich', 'worker'] as const;
/** Status, die als erledigt zaehlen (Aufgabe/Bereich/Entscheidung erledigt, Frage beantwortet, Eingang uebernommen). */
const ERLEDIGT: ReadonlySet<string> = new Set(['erledigt', 'beantwortet', 'uebernommen']);

type Ansicht = (typeof ANSICHTEN)[number];

/** Der Baum aus der schlanken Sicht: Kinder je Eltern (nach Nummer), Pfade, Teilbaeume. */
class ProjektBaum {
    private readonly je = new Map<number, ProjektKnotenSchlank>();
    private readonly kinderVon = new Map<number | null, number[]>();

    constructor(readonly knoten: readonly ProjektKnotenSchlank[]) {
        for (const k of [...knoten].sort((a, b) => a.nr - b.nr)) {
            this.je.set(k.nr, k);
            const liste = this.kinderVon.get(k.elternNr) ?? [];
            liste.push(k.nr);
            this.kinderVon.set(k.elternNr, liste);
        }
    }

    hat(nr: number): boolean {
        return this.je.has(nr);
    }

    get(nr: number): ProjektKnotenSchlank | undefined {
        return this.je.get(nr);
    }

    kinder(nr: number | null): readonly ProjektKnotenSchlank[] {
        return (this.kinderVon.get(nr) ?? []).map((n) => this.je.get(n)!);
    }

    /** Vorfahren von oben nach unten, ohne den Knoten selbst. */
    pfad(nr: number): ProjektPfadStueck[] {
        const pfad: ProjektPfadStueck[] = [];
        const gesehen = new Set<number>([nr]);
        let eltern = this.je.get(nr)?.elternNr ?? null;
        while (eltern !== null && !gesehen.has(eltern)) {
            const k = this.je.get(eltern);
            if (!k) break;
            gesehen.add(eltern);
            pfad.unshift({ nr: k.nr, titel: k.titel });
            eltern = k.elternNr;
        }
        return pfad;
    }

    /**
     * Teilbaum unter `nr` (null = ganzes Projekt) bis `tiefe`, in Baumordnung (Tiefensuche, Kinder nach Nummer), ohne die
     * Wurzel. Mit eigenem Stapel statt Rekursion — ein tiefer Zweig sprengt so keinen Aufrufstapel; jeder Knoten hoechstens
     * einmal (Schutz gegen Zyklen, die es nicht geben darf).
     */
    unter(nr: number | null, tiefe: number): ProjektKnotenSchlank[] {
        const aus: ProjektKnotenSchlank[] = [];
        const gesehen = new Set<number>(nr === null ? [] : [nr]);
        const stapel: { readonly k: ProjektKnotenSchlank; readonly stufe: number }[] = [];
        const lege = (eltern: number | null, stufe: number): void => {
            if (stufe > tiefe) return;
            // Rueckwaerts auf den Stapel, damit das kleinste Kind zuerst herunterkommt.
            const kinder = this.kinder(eltern);
            for (let i = kinder.length - 1; i >= 0; i--) stapel.push({ k: kinder[i], stufe });
        };
        lege(nr, 1);
        for (let oben = stapel.pop(); oben; oben = stapel.pop()) {
            if (gesehen.has(oben.k.nr)) continue;
            gesehen.add(oben.k.nr);
            aus.push(oben.k);
            lege(oben.k.nr, oben.stufe + 1);
        }
        return aus;
    }

    /** Alle Nummern des Zweigs, mit der Wurzel. */
    zweig(nr: number): number[] {
        return [nr, ...this.unter(nr, Number.POSITIVE_INFINITY).map((k) => k.nr)];
    }

    /** Zaehler eines Zweigs (Wurzel eingeschlossen). */
    zaehler(nr: number): ProjektZaehler {
        const z = { wartetMensch: 0, wartetWorker: 0, offen: 0, inArbeit: 0, erledigt: 0 };
        for (const n of this.zweig(nr)) {
            const k = this.je.get(n)!;
            if (ProjektAnsichten.wartetSichtbar(k, 'mensch')) z.wartetMensch++;
            if (ProjektAnsichten.wartetSichtbar(k, 'worker')) z.wartetWorker++;
            if (k.status === 'in_arbeit') z.inArbeit++;
            else if (ERLEDIGT.has(k.status)) z.erledigt++;
            else if (k.status !== 'verworfen') z.offen++;
        }
        return z;
    }
}

/** Zeilen eines Berichts, die wie eine Ueberschrift dieser Ansicht aussehen, mit `| ` davor: niemand taeuscht eine Antwort des Menschen vor. */
function ohneUeberschrift(text: string): string {
    return text
        .replace(/\r\n?|[\v\f\u0085\u2028\u2029]/g, '\n')
        .replace(/^(?=[^\p{L}\p{N}\n]*(?:Ergebnis|Planung|Antwort)\b[^\n]*:)/gmu, '| ');
}

export class ProjektAnsichten {
    /**
     * @param betrachter Nutzer-ID des Lesenden (null/fehlt = anonym) — nur fuer `vonDir` im Detail, nie ausgegeben.
     * @param rolle      Rolle des Lesenden im Lauf (ProjektRollen.rolleUeber). Unter `editor` gilt die eingeschraenkte
     *                   Sicht (s. Kopf). Der Dienst gibt sie IMMER mit; der Standard `editor` ist nur fuer Tests der
     *                   Ansichten ohne Rollen gedacht.
     */
    constructor(
        private readonly store: IProjektStore,
        private readonly kopf: Pick<ProjektKopfZeile, 'pid' | 'titel'>,
        private readonly betrachter: string | null = null,
        private readonly rolle: ProjektRolleOderKeine = 'editor',
        /** Worker: alles wie ein Editor, aber nie Eingaenge (ungepruefte Texte Fremder). */
        private readonly ohneEingaenge = false,
    ) {}

    /**
     * Der Baum. Ein Worker sieht die Varianten der anderen, samt allem darunter, erst wenn der Vergleich entschieden ist: sonst
     * schriebe er ab. Sie fehlen auch in den Zaehlern, die sonst verrieten, wie weit die anderen sind.
     */
    private async schlank(): Promise<ProjektKnotenSchlank[]> {
        const alle = await this.store.schlank(this.kopf.pid);
        if (!this.ohneEingaenge) return alle;
        const status = new Map(alle.map((k) => [k.nr, k.status]));
        const verdeckt = new Set(
            alle
                .filter((k) => k.variante && `worker:${k.fuer}` !== this.betrachter && status.get(k.elternNr ?? 0) === 'vergleich')
                .map((k) => k.nr),
        );
        for (let vorher = -1; vorher !== verdeckt.size;) {
            vorher = verdeckt.size;
            for (const k of alle) if (k.elternNr !== null && verdeckt.has(k.elternNr)) verdeckt.add(k.nr);
        }
        const offen = alle.filter((k) => !verdeckt.has(k.nr));
        this.bekannt = new Set(offen.map((k) => k.nr));
        return offen;
    }
    /** Nur fuer Worker: die Knoten des gelesenen Baums. Was darin fehlt, ist verdeckt oder danach entstanden, also nicht zu zeigen. */
    private bekannt: ReadonlySet<number> | null = null;

    /** Sieht die Rolle alles (Eingaenge, Versionen, Projekt-Ereignisse)? Erst ab editor. */
    private get vollSicht(): boolean {
        return ProjektRang.mindestens(this.rolle, 'editor');
    }

    /** Darf die Rolle diesen Knoten sehen? Eingaenge nur ab editor. */
    private sieht(k: { readonly art: string; readonly nr?: number }): boolean {
        if (this.bekannt && !this.bekannt.has(k.nr ?? 0)) return false;
        return (this.vollSicht && !this.ohneEingaenge) || k.art !== 'eingang';
    }

    /** Die Ansicht zu einer (bereinigten) Anfrage ohne `op`. */
    async zeige(anfrage: Readonly<Record<string, unknown>>): Promise<ProjektErgebnis<ProjektDaten>> {
        if (anfrage.op !== undefined) return { ok: false, fehler: 'ungueltig', grund: 'op' };
        const ansicht = anfrage.ansicht ?? 'ueberblick';
        if (typeof ansicht !== 'string' || !(ANSICHTEN as readonly string[]).includes(ansicht)) {
            return { ok: false, fehler: 'ungueltig', grund: 'ansicht' };
        }
        const zahl = (name: string): number | undefined | null => {
            const w = anfrage[name];
            if (w === undefined || w === null) return undefined;
            return typeof w === 'number' && Number.isSafeInteger(w) && w > 0 ? w : null;
        };
        const werte = { knoten: zahl('knoten'), tiefe: zahl('tiefe'), ab: zahl('ab'), vor: zahl('vor'), n: zahl('n'), am: zahl('am') };
        for (const [name, wert] of Object.entries(werte)) if (wert === null) return { ok: false, fehler: 'ungueltig', grund: name };
        const auf = anfrage.auf ?? 'mensch';
        if (auf !== 'mensch' && auf !== 'worker') return { ok: false, fehler: 'ungueltig', grund: 'auf' };

        switch (ansicht as Ansicht) {
            case 'ueberblick':
                return { ok: true, daten: await this.ueberblick() };
            case 'wartet': {
                // Fortsetzung nur als Paar (Knoten `vor` und sein geaendertAm `am`), wie `fortsetzung` es liefert.
                if ((werte.vor === undefined) !== (werte.am === undefined)) {
                    return { ok: false, fehler: 'ungueltig', grund: werte.vor === undefined ? 'vor' : 'am' };
                }
                const nach = werte.vor != null && werte.am != null ? { vor: werte.vor, am: werte.am } : undefined;
                return { ok: true, daten: await this.wartet(auf, werte.n ?? ZEILEN, nach) };
            }
            case 'knoten':
                return this.teilbaum(werte.knoten ?? null, werte.tiefe ?? 1);
            case 'detail':
                if (werte.knoten == null) return { ok: false, fehler: 'ungueltig', grund: 'knoten' };
                return this.detail(werte.knoten, werte.ab ?? 0);
            case 'vergleich':
                if (werte.knoten == null) return { ok: false, fehler: 'ungueltig', grund: 'knoten' };
                return this.vergleich(werte.knoten);
            case 'worker':
                return this.worker();
            case 'verlauf':
                return this.verlauf(werte.knoten ?? null, werte.vor ?? undefined, werte.n ?? VERLAUF_STANDARD);
        }
    }

    /** Oberste Knoten mit den Zaehlern ihres Zweigs; Eingaenge fuer anonym/leser nur als Zahl. */
    async ueberblick(): Promise<ProjektListeDaten> {
        const baum = new ProjektBaum(await this.schlank());
        const alle = baum.kinder(null);
        const oben = alle.filter((k) => this.sieht(k));
        const gezeigt = oben.slice(0, ZEILEN);
        const zeilen = await this.zeilen(gezeigt.map((k) => k.nr));
        return {
            ansicht: 'ueberblick',
            titel: this.kopf.titel,
            knoten: null,
            zeilen: zeilen.map((z) => ({ ...z, zaehler: baum.zaehler(z.nr) })),
            weitere: oben.length - gezeigt.length,
            ...ProjektAnsichten.verborgen(alle.length - oben.length),
        };
    }

    /**
     * Was auf `auf` wartet, neueste Aenderung zuerst, mit Pfad und Kurzfassung; Aufgaben in rueckfrage fehlen (ihre Fragen
     * tragen den Pfad). Hoechstens `n` Zeilen (Standard 30, hoechstens 50); `nach` = Fortsetzung nach dieser Zeile.
     * Gelesen wird alles ab der Fortsetzung (ohne Langtext): so stimmt `weitere` (Rest hinter der Seite), und ausgeblendete
     * Eingaenge koennen eine Seite nicht leer machen.
     */
    async wartet(auf: 'mensch' | 'worker', n = ZEILEN, nach?: ProjektWartetFortsetzung): Promise<ProjektListeDaten> {
        const grenze = Math.min(Math.max(1, n), WARTET_GRENZE);
        const schlank = await this.schlank();
        const baum = new ProjektBaum(schlank);
        const rest: ProjektKnotenZeile[] = [];
        let cursor = nach;
        for (let seiten = 0; seiten < WARTET_SEITEN; seiten++) {
            const seite = await this.store.wartet(this.kopf.pid, auf, WARTET_SEITE, cursor?.am, cursor?.vor);
            for (const k of seite) if (ProjektAnsichten.wartetSichtbar(k, auf) && this.sieht(k)) rest.push(k);
            if (seite.length < WARTET_SEITE) break;
            const letzte = seite[seite.length - 1];
            cursor = { vor: letzte.nr, am: letzte.geaendertAm };
        }
        const gezeigt = rest.slice(0, grenze);
        const versionen = await this.versionenVon(gezeigt.filter((k) => k.art === 'aufgabe' && k.status === 'abnahme').map((k) => k.nr));
        const verborgen = schlank.filter((k) => ProjektAnsichten.wartetSichtbar(k, auf) && !this.sieht(k)).length;
        const letzte = gezeigt[gezeigt.length - 1];
        return {
            ansicht: 'wartet',
            titel: this.kopf.titel,
            auf,
            knoten: null,
            zeilen: gezeigt.map((k) => ({
                ...ProjektAnsichten.zeile(k),
                pfad: baum.pfad(k.nr),
                kurz: k.kurz,
                geaendert: k.geaendertAm,
                ...(versionen.has(k.nr) ? { versionen: versionen.get(k.nr)! } : {}),
            })),
            weitere: rest.length - gezeigt.length,
            ...ProjektAnsichten.verborgen(verborgen),
            ...(letzte && rest.length > gezeigt.length ? { fortsetzung: { vor: letzte.nr, am: letzte.geaendertAm } } : {}),
        };
    }

    /** Teilbaum unter `knoten` (null = oberste Ebene) bis `tiefe` (Standard 1, hoechstens 10). */
    async teilbaum(knoten: number | null, tiefe = 1): Promise<ProjektErgebnis<ProjektListeDaten>> {
        const baum = new ProjektBaum(await this.schlank());
        if (knoten !== null && !this.vorhanden(baum, knoten)) return { ok: false, fehler: 'nicht_gefunden', grund: 'knoten' };
        const unter = baum.unter(knoten, Math.min(Math.max(1, tiefe), TIEFE_GRENZE));
        const alle = unter.filter((k) => this.sieht(k));
        const gezeigt = alle.slice(0, ZEILEN);
        return {
            ok: true,
            daten: {
                ansicht: 'knoten',
                titel: this.kopf.titel,
                knoten,
                zeilen: await this.zeilen(gezeigt.map((k) => k.nr)),
                weitere: alle.length - gezeigt.length,
                ...ProjektAnsichten.verborgen(unter.length - alle.length),
            },
        };
    }

    /** Ein Knoten mit Text-Ausschnitt ab `ab`, seinen letzten 10 Ereignissen und den offenen Kind-Fragen. */
    async detail(nr: number, ab = 0): Promise<ProjektErgebnis<ProjektDetailDaten>> {
        // Nacheinander: erst der Baum sagt, was ein Worker sehen darf.
        const schlank = await this.schlank();
        const [k] = await this.store.knoten(this.kopf.pid, [nr], true);
        // Ein Eingang ist fuer anonym/leser wie nicht da — erst danach seine Ereignisse lesen.
        if (!k || !this.sieht(k)) return { ok: false, fehler: 'nicht_gefunden', grund: 'knoten' };
        const zugewiesen = k.fuer && this.vollSicht && !this.ohneEingaenge ? await this.store.workerVon(this.kopf.pid) : [];
        const fuer = zugewiesen.find((w) => w.wid === k.fuer)?.name;
        const [ereignisse, versionen, voll] = await Promise.all([
            this.store.ereignisse(this.kopf.pid, { knotenNrs: [nr], grenze: DETAIL_EREIGNISSE }),
            k.art === 'aufgabe' ? this.versionenVon([nr]) : Promise.resolve(new Map<number, ProjektVersionVerweis[]>()),
            this.textMitErgebnis(k),
        ]);
        const baum = new ProjektBaum(schlank);
        const offeneFragen = baum
            .kinder(nr)
            .filter((c) => c.art === 'frage' && c.status === 'offen')
            .slice(0, ZEILEN);
        const start = Math.min(Math.max(0, ab), voll.length);
        const ende = start + TEXT_AUSSCHNITT;
        return {
            ok: true,
            daten: {
                ansicht: 'detail',
                knoten: {
                    ...ProjektAnsichten.zeile(k),
                    pfad: baum.pfad(nr),
                    kurz: k.kurz,
                    freigabeVer: k.freigabeVer,
                    geprueftVer: k.geprueftVer,
                    genommen: k.nimmtVon !== null,
                    ...(fuer ? { fuer } : {}),
                    vonDir: !!this.betrachter && k.nimmtVon === this.betrachter,
                    ...(versionen.has(nr) ? { versionen: versionen.get(nr)! } : {}),
                },
                text: voll.slice(start, ende),
                textAb: start,
                textGesamt: voll.length,
                fortsetzung: ende < voll.length ? ende : null,
                ereignisse: ereignisse.map((e) => this.ereignis(e)),
                fragen: await this.zeilen(offeneFragen.map((c) => c.nr)),
            },
        };
    }

    /** Alle Varianten einer Aufgabe nebeneinander (auch die verworfenen); eine Variante fuehrt zu ihrer Aufgabe. Nie fuer Worker. */
    async vergleich(nr: number): Promise<ProjektErgebnis<ProjektVergleichDaten>> {
        if (!this.vollSicht || this.ohneEingaenge) return { ok: false, fehler: 'keine_rechte', grund: 'editor' };
        const pid = this.kopf.pid;
        const schlank = await this.schlank();
        const kinder = (n: number | null | undefined): ProjektKnotenSchlank[] =>
            n == null ? [] : schlank.filter((k) => k.elternNr === n && k.variante);
        const oben = kinder(nr).length > 0 ? nr : (schlank.find((k) => k.nr === nr && k.variante)?.elternNr ?? null);
        const nrs = kinder(oben).map((k) => k.nr);
        if (oben === null || nrs.length === 0) return { ok: false, fehler: 'nicht_gefunden', grund: 'kein_vergleich' };
        const [knoten, worker, ereignisse] = await Promise.all([
            this.store.knoten(pid, [oben, ...nrs], false),
            this.store.workerVon(pid),
            this.store.ereignisse(pid, { knotenNrs: nrs, grenze: 1000, mitText: true }),
        ]);
        const je = new Map(knoten.map((k) => [k.nr, k]));
        return {
            ok: true,
            daten: {
                ansicht: 'vergleich',
                titel: this.kopf.titel,
                knoten: ProjektAnsichten.zeile(je.get(oben)!),
                varianten: nrs.map((n) => {
                    const k = je.get(n)!;
                    const e = ereignisse.filter((x) => x.knotenNr === n);
                    const bau = e.findIndex((x) => x.art === 'gebaut');
                    // Wer gebaut hat, nicht wer sollte.
                    const von = e[bau]?.von ?? `worker:${k.fuer}`;
                    const w = worker.find((x) => `worker:${x.wid}` === von);
                    const anfang = bau < 0 ? undefined : e.slice(bau).find((x) => x.art === 'uebernommen');
                    return {
                        ...ProjektAnsichten.zeile(k),
                        worker: w?.name ?? (von.startsWith('worker:') ? '' : 'Mensch'),
                        modell: e[bau]?.modell ?? w?.modell ?? '',
                        dauer: anfang ? e[bau].am - anfang.am : null,
                        ergebnis: e[bau]?.text ?? '',
                        befunde: e
                            .slice(0, Math.max(0, bau))
                            .filter((x) => x.art === 'begutachtet')
                            .map((x) => ({ modell: x.modell ?? '', text: x.kurz })),
                    };
                }),
            },
        };
    }

    /** Wen es gibt: zum Zuweisen. Nie fuer Worker. */
    async worker(): Promise<ProjektErgebnis<ProjektWorkerDaten>> {
        if (!this.vollSicht || this.ohneEingaenge) return { ok: false, fehler: 'keine_rechte', grund: 'editor' };
        const [alle, stuecke] = await Promise.all([this.store.workerVon(this.kopf.pid), this.store.stueckeVon(this.kopf.pid)]);
        return {
            ok: true,
            daten: {
                ansicht: 'worker',
                titel: this.kopf.titel,
                worker: alle.map((w) => ({
                    name: w.name,
                    modell: w.modell,
                    stufe: w.stufe,
                    kann: w.kann,
                    rollen: w.rollen,
                    gesehenAm: w.gesehenAm,
                    haelt: stuecke.filter((s) => s.wid === w.wid).map((s) => s.nr),
                })),
            },
        };
    }

    /**
     * Text des Knotens; bei einer gebauten Aufgabe darunter der ganze Befund des letzten Baus. Das Ereignis traegt nur die ersten 280
     * Zeichen: wer abnehmen soll, muss das Ergebnis lesen koennen. Ebenso bei einer beantworteten Frage die Antwort und bei einer
     * Aufgabe vor der Freigabe alles, was der Bauer mitliest: Plan und Recherche. Wie `versionen` nur ab editor.
     */
    private async textMitErgebnis(k: ProjektKnotenZeile): Promise<string> {
        const text = k.text ?? '';
        if (!this.vollSicht) return text;
        if (k.art === 'frage' || k.status === 'bereit') return [text, ...(await this.antworten(k))].filter(Boolean).join('\n\n');
        if (k.art !== 'aufgabe' || !MIT_ERGEBNIS.has(k.status)) return text;
        const [gebaut] = await this.store.ereignisse(this.kopf.pid, { knotenNrs: [k.nr], art: 'gebaut', grenze: 1, mitText: true });
        const ergebnis = gebaut?.text;
        return ergebnis ? `${text}${text ? '\n\n' : ''}Ergebnis:\n${ohneUeberschrift(ergebnis)}` : text;
    }

    private async antworten(k: ProjektKnotenZeile): Promise<string[]> {
        const pid = this.kopf.pid;
        const zu = (e: ProjektEreignisZeile, was: string): string =>
            `${was}${e.von.startsWith('worker:') ? ` (Worker${e.modell ? `, ${e.modell}` : ''})` : ''}:\n${ohneUeberschrift(e.text ?? '')}`;
        const lies = (knotenNrs: number[], art: string, grenze: number): Promise<ProjektEreignisZeile[]> =>
            this.store.ereignisse(pid, { knotenNrs, art, grenze, mitText: true });
        if (k.art === 'frage') return (await lies([k.nr], 'beantwortet', 1)).filter((e) => e.text).map((e) => zu(e, 'Antwort'));
        const fragen = (await this.schlank()).filter((f) => f.elternNr === k.nr && f.art === 'frage' && f.status !== 'verworfen');
        const plan = await lies([k.nr], 'geprueft_bereit', 1);
        const recherche =
            fragen.length > 0
                ? await lies(
                      fragen.map((f) => f.nr),
                      'beantwortet',
                      1000,
                  )
                : [];
        return [
            ...plan.filter((e) => e.text).map((e) => zu(e, 'Planung')),
            ...recherche
                .filter((e, i) => e.text && e.von.startsWith('worker:') && recherche.findIndex((x) => x.knotenNr === e.knotenNr) === i)
                .map((e) => zu(e, `Antwort zu K${e.knotenNr}`)),
        ];
    }

    /**
     * Ereignisse absteigend; mit `knoten` die des ganzen Zweigs. `fortsetzung` = kleinste gelieferte Nr, wenn es aeltere gibt.
     * Fuer anonym/leser ohne Eingaenge und ohne die Ereignisse des Projekts selbst (Knoten 0).
     */
    async verlauf(knoten: number | null, vor?: number, n = VERLAUF_STANDARD): Promise<ProjektErgebnis<ProjektVerlaufDaten>> {
        const grenze = Math.min(Math.max(1, n), VERLAUF_GRENZE);
        let knotenNrs: number[] | undefined;
        if (knoten !== null || !this.vollSicht || this.ohneEingaenge) {
            const baum = new ProjektBaum(await this.schlank());
            if (knoten !== null && !this.vorhanden(baum, knoten)) return { ok: false, fehler: 'nicht_gefunden', grund: 'knoten' };
            const nrs = knoten !== null ? baum.zweig(knoten) : baum.knoten.map((k) => k.nr);
            // Eingaenge haengen immer oben (eltern_eingang ist verboten); gefiltert wird trotzdem je Knoten.
            knotenNrs = nrs.filter((nr) => this.sieht(baum.get(nr) ?? { art: '' }));
        }
        const gelesen = await this.store.ereignisse(this.kopf.pid, {
            ...(knotenNrs ? { knotenNrs } : {}),
            ...(vor !== undefined ? { vorNr: vor } : {}),
            grenze: grenze + 1,
        });
        const gezeigt = gelesen.slice(0, grenze);
        return {
            ok: true,
            daten: {
                ansicht: 'verlauf',
                knoten,
                ereignisse: gezeigt.map((e) => this.ereignis(e)),
                fortsetzung: gelesen.length > grenze ? gezeigt[gezeigt.length - 1].nr : null,
            },
        };
    }

    /** Zaehlt ein Knoten in `wartet {auf}`? Aufgaben in rueckfrage nie (ihre offenen Fragen stehen dort). */
    static wartetSichtbar(k: Pick<ProjektKnotenSchlank, 'art' | 'status' | 'wartetAuf'>, auf: string): boolean {
        return k.wartetAuf === auf && !(k.art === 'aufgabe' && k.status === 'rueckfrage');
    }

    /** Gibt es den Knoten fuer diese Rolle? (Ein Eingang fuer anonym/leser nicht.) */
    private vorhanden(baum: ProjektBaum, nr: number): boolean {
        const k = baum.get(nr);
        return k !== undefined && this.sieht(k);
    }

    /**
     * Die zuletzt gebauten Versionen je Aufgabe (das neueste `gebaut`-Ereignis zaehlt; ohne Versionen dort: keine) — nur ab
     * editor, sonst leer (Kennel-IDs). Ein kaputtes JSON in der Ablage ergibt keine Versionen, nie einen Fehler.
     */
    private async versionenVon(nrs: readonly number[]): Promise<Map<number, ProjektVersionVerweis[]>> {
        const aus = new Map<number, ProjektVersionVerweis[]>();
        if (!this.vollSicht || nrs.length === 0) return aus;
        const gebaut = await this.store.ereignisse(this.kopf.pid, {
            knotenNrs: nrs,
            art: 'gebaut',
            grenze: Math.min(1000, nrs.length * GEBAUT_JE_AUFGABE),
        });
        const gesehen = new Set<number>();
        for (const e of gebaut) {
            if (gesehen.has(e.knotenNr)) continue;
            gesehen.add(e.knotenNr);
            const versionen = ProjektAnsichten.versionen(e.versionen);
            if (versionen.length > 0) aus.set(e.knotenNr, versionen);
        }
        return aus;
    }

    /** `versionen` eines `gebaut`-Ereignisses (JSON [{lineageId, versionId}]) — nur gueltige Eintraege, hoechstens 10. */
    private static versionen(json: string | null): ProjektVersionVerweis[] {
        if (!json) return [];
        let roh: unknown;
        try {
            roh = JSON.parse(json);
        } catch {
            return [];
        }
        if (!Array.isArray(roh)) return [];
        const aus: ProjektVersionVerweis[] = [];
        for (const v of roh) {
            const e = v as { lineageId?: unknown; versionId?: unknown } | null;
            if (!e || typeof e.lineageId !== 'string' || typeof e.versionId !== 'string' || !e.lineageId || !e.versionId) continue;
            aus.push({ lineageId: e.lineageId, versionId: e.versionId });
            if (aus.length >= VERSIONEN_GRENZE) break;
        }
        return aus;
    }

    /** `verborgeneEingaenge` nur, wenn etwas ausgeblendet wurde (sonst bleibt die Form der vollen Sicht). */
    private static verborgen(anzahl: number): { readonly verborgeneEingaenge?: number } {
        return anzahl > 0 ? { verborgeneEingaenge: anzahl } : {};
    }

    /** Zeilen in der Reihenfolge der Nummern (die schlanke Sicht hat kein `ver`). */
    private async zeilen(nrs: readonly number[]): Promise<ProjektZeile[]> {
        if (nrs.length === 0) return [];
        const je = new Map((await this.store.knoten(this.kopf.pid, nrs, false)).map((k) => [k.nr, k]));
        return nrs.filter((nr) => je.has(nr)).map((nr) => ProjektAnsichten.zeile(je.get(nr)!));
    }

    private static zeile(k: ProjektKnotenZeile): ProjektZeile {
        return {
            nr: k.nr,
            art: k.art as ProjektKnotenArt,
            status: k.status,
            wartetAuf: (k.wartetAuf === 'mensch' || k.wartetAuf === 'worker' ? k.wartetAuf : '') as ProjektWartetAuf,
            titel: k.titel,
            ver: k.ver,
            ...(k.stufe ? { stufe: k.stufe } : {}),
            ...(k.braucht ? { braucht: k.braucht.split(',') } : {}),
        };
    }

    private ereignis(e: ProjektEreignisZeile): ProjektEreignisDaten {
        // Die Uebernahme nennt den Titel des Eingangs von damals: fuer anonym/leser nur der Verweis.
        const uebernahme = this.vollSicht ? null : UEBERNAHME.exec(e.kurz);
        const kurz = uebernahme ? `aus Eingang K${uebernahme[1]}` : e.kurz;
        return {
            nr: e.nr,
            knoten: e.knotenNr,
            art: e.art,
            vonArt: e.vonArt,
            am: e.am,
            statusNach: e.statusNach,
            kurz,
            ...(e.von.startsWith('worker:') ? { worker: true as const } : {}),
            ...(e.modell && this.vollSicht ? { modell: e.modell } : {}),
        };
    }
}
