// Die Ablage der Projekte: Projekte, Knoten, Ereignisse, Bindungen und Worker. Reine Ablage — keine Rechte, keine Rollen, keine
// Uebergangsregeln; die rechnet der Kern. Die Ablage sichert nur, was nur sie sichern kann: lueckenlose Nummern je Projekt,
// bedingtes Schreiben (status + ver) in einer Transaktion, die Bindungsregeln (eine exklusive Bindung je Kennel, Grenzen je
// Projekt) und den Lauscher-Merker. Kein Cache. Zeiten als ms, JSON als String. Umsetzung: PluginProjektStore.

/** Bindungsarten; `voll`, `lesen`, `eingang` und `gemini` hat ein Kennel hoechstens einmal ueber alle Projekte. */
export type ProjektZugangArt = 'voll' | 'lesen' | 'eingang' | 'lauscher' | 'gemini';

/** Die Arten, von denen ein Kennel ueber alle Projekte hoechstens eine Bindung hat. */
export const EXKLUSIVE_ZUGANG_ARTEN: readonly ProjektZugangArt[] = ['voll', 'lesen', 'eingang', 'gemini'];
/** Hoechstens so viele Bindungen ohne Lauscher je Projekt. */
export const MAX_BINDUNGEN_JE_PROJEKT = 20;
/** Hoechstens so viele Lauscher je Projekt. */
export const MAX_LAUSCHER_JE_PROJEKT = 5;
/**
 * Hoechstens so viele Knoten je Projekt, die nicht `verworfen` sind. Verworfenes zaehlt nicht (sonst legten verworfene
 * Eingaenge ein Projekt dauerhaft still); `ProjektKopf.knotenNr` vergibt nur Nummern und waechst darueber hinaus.
 * `aendere` zaehlt unter der Kopfsperre in der Transaktion und lehnt mit `ungueltig`/`zu_viele_knoten` ab.
 */
export const MAX_KNOTEN_JE_PROJEKT = 2000;
/**
 * Reserve ueber MAX_KNOTEN_JE_PROJEKT nur fuer die Pflicht-Ops (`ProjektAenderung.reserve`: pruefen fragen, fertig
 * fragen/gescheitert, zurueckweisen) — damit ein Worker sein Scheitern melden und eine Abnahme zurueckgewiesen werden
 * kann, auch wenn das Projekt voll ist.
 */
export const KNOTEN_RESERVE_PFLICHT = 50;

/** Rollen eines Workers: was er im Projekt tun darf. */
export type ProjektWorkerRolle = 'recherchieren' | 'planen' | 'bauen' | 'pruefen';

export const PROJEKT_WORKER_ROLLEN: readonly ProjektWorkerRolle[] = ['recherchieren', 'planen', 'bauen', 'pruefen'];

/** Was ein Worker ausser Lesen und Schreiben kann. */
export type ProjektFaehigkeit = 'web' | 'code' | 'bilder';

export const PROJEKT_FAEHIGKEITEN: readonly ProjektFaehigkeit[] = ['web', 'code', 'bilder'];

/** 1 leicht, 2 mittel, 3 stark. */
export const PROJEKT_STUFEN: readonly number[] = [1, 2, 3];

/** Was der Besitzer ueber einen Worker eintraegt. */
export interface ProjektWorkerProfil {
    readonly name: string;
    readonly rollen: readonly ProjektWorkerRolle[];
    readonly einweisung: string;
    readonly modell: string;
    readonly stufe: number;
    readonly kann: readonly ProjektFaehigkeit[];
    /** So viele Stuecke darf er zugleich halten. */
    readonly gleichzeitig: number;
}

/** Ein Worker aus dem Pool seines Besitzers, ohne den Hash seines Schluessels. */
export interface ProjektPoolWorker extends ProjektWorkerProfil {
    readonly wid: string;
    /** Der Besitzer. */
    readonly angelegtVon: string;
    /** Letzter Aufruf (ms); null = noch nie verbunden. */
    readonly gesehenAm: number | null;
    readonly angelegtAm: number;
    /** Die Projekte (pid), in denen er arbeitet. */
    readonly projekte: readonly string[];
}

/** Derselbe Worker in einem seiner Projekte. */
export interface ProjektWorkerZeile extends Omit<ProjektPoolWorker, 'projekte'> {
    readonly pid: string;
}

export interface ProjektWorkerNeu extends ProjektWorkerProfil {
    readonly wid: string;
    readonly angelegtVon: string;
    readonly schluesselHash: string;
}

/** Was ein Worker in der Hand hat. */
export interface ProjektStueckZeile {
    readonly wid: string;
    readonly pid: string;
    readonly nr: number;
    readonly zweck: ProjektWorkerRolle;
    readonly ver: number;
    readonly seit: number;
    readonly bis: number;
    /** Beim Holen war der Worker in mehreren Projekten: dann zaehlt das Stueck nur mit genanntem Projekt. */
    readonly mehrere?: boolean;
}

export type ProjektZuordnung = 'zugeordnet' | 'vorhanden' | 'zu_viele' | 'zu_viele_projekte' | 'nicht_gefunden';

/** Schreiben an den Stuecken in der Transaktion von `aendere`. */
export interface ProjektStueckAenderung {
    readonly setze?: ProjektStueckZeile;
    /** Diese Stuecke loeschen (vor `setze`). */
    readonly loese?: readonly { readonly wid: string; readonly nr: number }[];
}

export interface ProjektKopfZeile {
    readonly pid: string;
    readonly titel: string;
    readonly besitzerId: string;
    /** JSON der Einstellung — gelesen und geprueft vom Dienst. */
    readonly einstellung: string;
    /** Zuletzt vergebene Knoten-Nummer. */
    readonly knotenNr: number;
    /** Zuletzt vergebene Ereignis-Nummer. */
    readonly ereignisNr: number;
    readonly angelegtAm: number;
    readonly geaendertAm: number;
}

/** Was `anlegen` braucht; Zaehler beginnen bei 0, Zeiten setzt die Ablage. */
export interface ProjektKopfNeu {
    readonly pid: string;
    readonly titel: string;
    readonly besitzerId: string;
    readonly einstellung: string;
}

export interface ProjektKnotenZeile {
    readonly pid: string;
    readonly nr: number;
    readonly elternNr: number | null;
    readonly art: string;
    readonly titel: string;
    readonly kurz: string;
    /** Langtext — fehlt, wenn ohne Text gelesen wurde. */
    readonly text?: string;
    readonly status: string;
    readonly wartetAuf: string;
    readonly ver: number;
    readonly geprueftVer: number | null;
    readonly freigabeVer: number | null;
    readonly freigabeVon: string | null;
    readonly nimmtVon: string | null;
    readonly nimmtSeit: number | null;
    /** Mindeststufe des Workers; null = jeder. */
    readonly stufe: number | null;
    /** Noetige Faehigkeiten, mit Komma; null = keine. */
    readonly braucht: string | null;
    /** Nur dieser Worker (wid) baut sie: zugewiesen, oder seine Variante in einem Vergleich; null = jeder passende. */
    readonly fuer: string | null;
    /** Variante eines Vergleichs: beim Anlegen gesetzt, aendert sich nie. */
    readonly variante: boolean;
    readonly vonArt: string;
    readonly von: string;
    readonly angelegtAm: number;
    readonly geaendertAm: number;
}

/** Die schlanke Sicht fuer Ueberblick und Pfade: ohne Kurz- und Langtext. */
export type ProjektKnotenSchlank = Pick<
    ProjektKnotenZeile,
    'nr' | 'elternNr' | 'art' | 'status' | 'wartetAuf' | 'titel' | 'fuer' | 'variante'
>;

export interface ProjektEreignisZeile {
    readonly pid: string;
    readonly nr: number;
    /** 0 = das Projekt selbst (Einstellung, Bindung). */
    readonly knotenNr: number;
    readonly art: string;
    readonly vonArt: string;
    readonly von: string;
    readonly am: number;
    readonly statusVon: string | null;
    readonly statusNach: string | null;
    readonly knotenVer: number;
    readonly kurz: string;
    /** Langtext — fehlt (undefined), wenn ohne Text gelesen wurde; null = keiner gespeichert. */
    readonly text?: string | null;
    /** Nur 'gebaut': JSON [{lineageId, versionId}]. */
    readonly versionen: string | null;
    /** Nur Worker: mit welchem Modell. */
    readonly modell: string | null;
    /** wartetAuf des Knotens nach dem Ereignis. */
    readonly wartetAuf: string;
}

/** Was `ereignisse` lesen soll. */
export interface ProjektEreignisAbfrage {
    readonly knotenNrs?: readonly number[];
    readonly vorNr?: number;
    readonly grenze: number;
    readonly mitText?: boolean;
    /** Nur Ereignisse dieser Art. */
    readonly art?: string;
}

export interface ProjektZugangZeile {
    readonly pid: string;
    readonly kennelId: string;
    readonly art: ProjektZugangArt;
    readonly geburt: string;
    readonly gebundenVon: string;
    readonly gebundenAls: string;
    /** Nur lauscher: JSON-Liste der Ereignis-Arten, null = alle. */
    readonly arten: string | null;
    readonly gemeldetBis: number;
    readonly sperreBis: number;
    readonly fehlerFolge: number;
    /** Nur lauscher: ms des letzten Laufs (gelungen oder gescheitert); null/fehlt = noch keiner. */
    readonly letzterLaufAm?: number | null;
    readonly angelegtAm: number;
}

/** Was `binde` braucht; Lauscher-Merker beginnen bei 0, angelegtAm setzt die Ablage. */
export interface ProjektZugangNeu {
    readonly pid: string;
    readonly kennelId: string;
    readonly art: ProjektZugangArt;
    readonly geburt: string;
    readonly gebundenVon: string;
    readonly gebundenAls: string;
    readonly arten?: string | null;
}

/** Ein faelliger Lauscher: seine Zeile und die letzte Ereignis-Nummer seines Projekts. */
export interface ProjektLauscherFaellig extends ProjektZugangZeile {
    readonly ereignisNr: number;
}

/**
 * Verweis auf eine Knoten-Nummer in einer Aenderung: eine vorhandene Nummer oder `{ neu: i }` = der i-te neue Knoten
 * derselben Aenderung (Index in `ProjektAenderung.neu`, ab 0). Die Nummer vergibt die Ablage.
 */
export type ProjektNrVerweis = number | { readonly neu: number };

/** Ein neues Ereignis. `am` fehlt → die Zeit der Transaktion. */
export interface ProjektEreignisNeu {
    readonly knotenNr: ProjektNrVerweis;
    readonly art: string;
    readonly vonArt: string;
    readonly von: string;
    readonly am?: number;
    readonly statusVon?: string | null;
    readonly statusNach?: string | null;
    readonly knotenVer?: number;
    readonly kurz: string;
    readonly text?: string | null;
    readonly versionen?: string | null;
    readonly modell?: string | null;
    readonly wartetAuf?: string;
}

/** Ein neuer Knoten; Nummer vergibt die Ablage. `angelegtAm`/`geaendertAm` fehlen → die Zeit der Transaktion. */
export interface ProjektKnotenNeu {
    readonly elternNr: ProjektNrVerweis | null;
    readonly art: string;
    readonly titel: string;
    readonly kurz: string;
    readonly text: string;
    readonly status: string;
    readonly wartetAuf: string;
    readonly vonArt: string;
    readonly von: string;
    readonly geprueftVer?: number | null;
    readonly freigabeVer?: number | null;
    readonly freigabeVon?: string | null;
    readonly nimmtVon?: string | null;
    readonly nimmtSeit?: number | null;
    readonly stufe?: number | null;
    readonly braucht?: string | null;
    readonly fuer?: string | null;
    readonly variante?: boolean;
    readonly angelegtAm?: number;
    readonly geaendertAm?: number;
}

/** Die Felder, die eine Aenderung an einem vorhandenen Knoten setzen darf. `geaendertAm` fehlt → die Zeit der Transaktion. */
export type ProjektKnotenFelder = Partial<
    Pick<
        ProjektKnotenZeile,
        | 'elternNr'
        | 'titel'
        | 'kurz'
        | 'text'
        | 'status'
        | 'wartetAuf'
        | 'ver'
        | 'geprueftVer'
        | 'freigabeVer'
        | 'freigabeVon'
        | 'nimmtVon'
        | 'nimmtSeit'
        | 'stufe'
        | 'braucht'
        | 'fuer'
        | 'geaendertAm'
    >
>;

/**
 * Bedingtes Schreiben auf einen Knoten: greift nur, wenn `status` und `ver` noch so sind wie gelesen. Trifft es nicht,
 * rollt die ganze Aenderung zurueck (`konflikt`).
 */
export interface ProjektKnotenUpdate {
    readonly nr: number;
    readonly erwartet: { readonly status: string; readonly ver: number };
    readonly setze: ProjektKnotenFelder;
}

/** Was `plane` liefert: der Wert fuer den Aufrufer und die Schreibvorgaenge. */
export interface ProjektAenderung<T> {
    readonly wert: T;
    readonly knoten?: readonly ProjektKnotenUpdate[];
    readonly neu?: readonly ProjektKnotenNeu[];
    readonly ereignisse?: readonly ProjektEreignisNeu[];
    /** Stuecke der Worker, in derselben Transaktion. */
    readonly stuecke?: ProjektStueckAenderung;
    /** Pflicht-Op: darf die Reserve KNOTEN_RESERVE_PFLICHT ueber MAX_KNOTEN_JE_PROJEKT nutzen. */
    readonly reserve?: boolean;
}

/** Fachliche Ablehnung aus `plane` (z. B. `ungueltig`, `keine_rechte`): die Aenderung rollt zurueck. */
export interface ProjektAbbruch {
    readonly abbruch: true;
    readonly fehler: string;
    readonly grund?: string;
    readonly aktuell?: unknown;
}

/** Ergebnis von `aendere`. Bei Erfolg die vergebenen Nummern in der Reihenfolge von `neu` bzw. `ereignisse`. */
export type ProjektAendernErgebnis<T> =
    | { readonly ok: true; readonly wert: T; readonly knotenNrs: readonly number[]; readonly ereignisNrs: readonly number[] }
    | {
          readonly ok: false;
          readonly fehler: 'konflikt';
          readonly konflikt: true;
          readonly nr: number;
          readonly aktuell: ProjektKnotenZeile | null;
      }
    | { readonly ok: false; readonly fehler: 'nicht_gefunden' }
    | { readonly ok: false; readonly fehler: string; readonly abbruch: true; readonly grund?: string; readonly aktuell?: unknown };

/** Lesen innerhalb der Transaktion von `aendere` — sieht, was die Transaktion sieht (Kopf ist gesperrt). */
export interface ProjektTxLeser {
    /** Der Kopf des Projekts, wie er beim Sperren stand. */
    readonly kopf: ProjektKopfZeile;
    knoten(nrs: readonly number[], mitText?: boolean): Promise<ProjektKnotenZeile[]>;
    /** Direkte Kinder (`elternNr`; null = oberste Ebene), ohne Langtext, nach Nummer. */
    kinder(elternNr: number | null): Promise<ProjektKnotenZeile[]>;
    /** Kinder der Art frage mit Status offen. */
    offeneKindFragen(elternNr: number): Promise<ProjektKnotenZeile[]>;
    /** Anzahl der Eingaenge in Status `neu` (noch nicht uebernommen oder verworfen). */
    offeneEingaenge(): Promise<number>;
    /** Die Vorfahren von `nr`, vom Elternknoten aufwaerts bis zur obersten Ebene, ohne Langtext. */
    vorfahren(nr: number): Promise<ProjektKnotenZeile[]>;
    /** Aufgaben in einem dieser Status, ohne Langtext, am laengsten unveraendert zuerst. */
    aufgabenIn(status: readonly string[]): Promise<ProjektKnotenZeile[]>;
    /** Offene Fragen, die ein Worker recherchieren soll, ohne Langtext, am laengsten unveraendert zuerst. */
    forschungsfragen(): Promise<ProjektKnotenZeile[]>;
    /** Alle Worker dieses Projekts. */
    alleWorker(): Promise<ProjektWorkerZeile[]>;
    /** Die Ereignisse dieser Arten je Knoten, ohne Langtext, neueste zuerst: eine Abfrage fuer viele Knoten. */
    ereignisseJe(knotenNrs: readonly number[], arten: readonly string[]): Promise<Map<number, ProjektEreignisZeile[]>>;
    /** Die Stuecke der Worker dieses Projekts. */
    stuecke(): Promise<ProjektStueckZeile[]>;
    /** Der Worker, wie er unter der Kopfsperre steht; null = nicht (mehr) in diesem Projekt, oder `schluesselHash` gilt nicht mehr. */
    worker(wid: string, schluesselHash?: string): Promise<ProjektWorkerZeile | null>;
    /** Die neuesten Ereignisse dieser Knoten, ohne Langtext, neueste zuerst. */
    ereignisse(knotenNrs: readonly number[], grenze: number): Promise<ProjektEreignisZeile[]>;
}

export type ProjektBindeErgebnis = 'angelegt' | 'vergeben' | 'zu_viele' | 'vorhanden' | 'nicht_gefunden';

export interface IProjektStore {
    /** Fuer Log und Tests: welche Ablage. */
    readonly name: string;

    // ---- Kopf
    kopf(pid: string): Promise<ProjektKopfZeile | null>;
    koepfeVonBesitzer(besitzerId: string): Promise<ProjektKopfZeile[]>;
    koepfe(pids: readonly string[]): Promise<ProjektKopfZeile[]>;
    /** 'vorhanden', wenn die pid schon vergeben ist. */
    anlegen(kopf: ProjektKopfNeu): Promise<'angelegt' | 'vorhanden'>;
    /** Titel/Einstellung aendern und ein Ereignis (knotenNr 0) schreiben, in einer Transaktion. false = Projekt fehlt. */
    aendereKopf(
        pid: string,
        felder: { readonly titel?: string; readonly einstellung?: string },
        ereignis: Omit<ProjektEreignisNeu, 'knotenNr'>,
    ): Promise<boolean>;
    zaehleVonBesitzer(besitzerId: string): Promise<number>;

    /** Derselbe Leser wie unter der Kopfsperre, aber ohne sie: zum Nachsehen, ob sich `aendere` lohnt. */
    lesend(kopf: ProjektKopfZeile): ProjektTxLeser;

    // ---- Knoten und Ereignisse lesen
    schlank(pid: string): Promise<ProjektKnotenSchlank[]>;
    knoten(pid: string, nrs: readonly number[], mitText: boolean): Promise<ProjektKnotenZeile[]>;
    /**
     * Knoten mit `wartetAuf = auf`, ohne Langtext, neueste Aenderung zuerst (`geaendertAm` absteigend, dann `nr`),
     * hoechstens `grenze`. Fortsetzung: `vorGeaendertAm` (nur aeltere) und `vorNr` = geaendertAm und nr der letzten
     * Zeile — gleiche Zeitstempel (mehrere Knoten einer Aenderung) gehen an der Seitengrenze sonst verloren. Aufgaben in
     * `rueckfrage` fehlen — die tragen ihre Fragen (Ansicht `wartet`, sonst stimmte die Grenze nicht).
     */
    wartet(pid: string, auf: string, grenze: number, vorGeaendertAm?: number, vorNr?: number): Promise<ProjektKnotenZeile[]>;
    /**
     * Ereignisse absteigend nach Nummer; `vorNr` = Fortsetzung (nur kleinere Nummern). `knotenNrs` darf beliebig lang
     * sein (die Ablage fragt in Stuecken und fuehrt zusammen); leer = keine Ereignisse, fehlt = alle. `art` = nur
     * Ereignisse dieser Art (z. B. `gebaut` fuer die Versionen einer Aufgabe).
     */
    ereignisse(pid: string, abfrage: ProjektEreignisAbfrage): Promise<ProjektEreignisZeile[]>;
    /** Ereignisse mit Nummer > abNr, aufsteigend, ohne Langtext — fuer den Lauscher. */
    ereignisseAb(pid: string, abNr: number, grenze: number): Promise<ProjektEreignisZeile[]>;

    // ---- Schreiben in einer Transaktion
    /**
     * EINE Transaktion: Kopf sperren, `plane` liest im selben tx und liefert bedingte Knoten-Updates, neue Knoten und
     * Ereignisse; die Ablage vergibt die Nummern lueckenlos und zaehlt den Kopf hoch. Trifft ein bedingtes Update nicht
     * → Rollback, `konflikt` mit dem aktuellen Knoten. `ProjektAbbruch` aus `plane` → Rollback. Kopf fehlt → `nicht_gefunden`.
     * Mehr als MAX_KNOTEN_JE_PROJEKT Knoten ausser `verworfen` (mit `reserve` zusaetzlich KNOTEN_RESERVE_PFLICHT) →
     * Rollback, Abbruch `ungueltig` mit grund `zu_viele_knoten`.
     */
    aendere<T>(
        pid: string,
        plane: (leser: ProjektTxLeser) => Promise<ProjektAenderung<T> | ProjektAbbruch>,
    ): Promise<ProjektAendernErgebnis<T>>;

    // ---- Bindungen
    zugaenge(pid: string): Promise<ProjektZugangZeile[]>;
    zugaengeVonKennel(kennelId: string): Promise<ProjektZugangZeile[]>;
    zugang(pid: string, kennelId: string): Promise<ProjektZugangZeile | null>;
    /**
     * Bindung anlegen (Transaktion): hoechstens eine Bindung voll/lesen/eingang/gemini je Kennel ueber alle Projekte,
     * je Projekt hoechstens 20 ohne Lauscher und 5 Lauscher, je Projekt und Kennel eine Zeile. Mit `ereignis` (knotenNr 0)
     * in derselben Transaktion.
     */
    binde(zeile: ProjektZugangNeu, ereignis?: Omit<ProjektEreignisNeu, 'knotenNr'>): Promise<ProjektBindeErgebnis>;
    /** Neu binden: geburt, gebundenVon, gebundenAls setzen. false = keine Bindung. */
    bindeNeu(
        pid: string,
        kennelId: string,
        neu: { readonly geburt: string; readonly gebundenVon: string; readonly gebundenAls: string },
        ereignis?: Omit<ProjektEreignisNeu, 'knotenNr'>,
    ): Promise<boolean>;
    /** Bindung entfernen. false = es gab keine. */
    loese(pid: string, kennelId: string, ereignis?: Omit<ProjektEreignisNeu, 'knotenNr'>): Promise<boolean>;
    /**
     * Bindung nur entfernen, wenn sie noch so aussieht wie beurteilt (Art, Geburt, Binder) — Bedingung, Loeschen und
     * Ereignis in einer Transaktion unter der Kopfsperre. false = keine solche Zeile mehr (neu gebunden, entfernt): nichts
     * geloescht, kein Ereignis.
     */
    loeseWenn(
        pid: string,
        kennelId: string,
        erwartet: { readonly art: ProjektZugangArt; readonly geburt: string; readonly gebundenVon: string },
        ereignis?: Omit<ProjektEreignisNeu, 'knotenNr'>,
    ): Promise<boolean>;

    // ---- Worker: sie gehoeren ihrem Besitzer (Pool), ein Projekt verweist auf sie
    workerVon(pid: string): Promise<ProjektWorkerZeile[]>;
    poolVon(besitzerId: string): Promise<ProjektPoolWorker[]>;
    /** Der Worker zu einem Schluessel-Hash; null = unbekannt, entfernt oder ersetzt. */
    workerZuSchluessel(schluesselHash: string): Promise<ProjektPoolWorker | null>;
    stueckeVon(pid: string): Promise<ProjektStueckZeile[]>;
    workerAnlegen(neu: ProjektWorkerNeu, hoechstens: number): Promise<'angelegt' | 'zu_viele'>;
    /** Gilt sofort in allen seinen Projekten; mit `schluesselHash` gilt der bisherige Schluessel nicht mehr. null = gibt es nicht. */
    workerAendern(
        besitzerId: string,
        wid: string,
        felder: Partial<ProjektWorkerProfil> & { readonly schluesselHash?: string },
    ): Promise<ProjektPoolWorker | null>;
    /** Loeschen: ab dann schreibt er nirgends mehr. Liefert ihn, wie er war; aus den Projekten nimmt ihn `workerHerausnehmen`. */
    workerEntfernen(besitzerId: string, wid: string): Promise<ProjektPoolWorker | null>;
    /** In ein Projekt seines Besitzers aufnehmen, beide Grenzen (Worker im Projekt, Projekte des Workers) unter den Sperren gezaehlt; Ereignis (knotenNr 0) in derselben Transaktion. */
    workerZuordnen(
        pid: string,
        wid: string,
        hoechstens: { readonly worker: number; readonly projekte: number },
        ereignis: Omit<ProjektEreignisNeu, 'knotenNr'>,
    ): Promise<ProjektZuordnung>;
    /** Aus einem Projekt nehmen; seine Stuecke gibt danach der Dienst frei. false = er war nicht darin. */
    workerHerausnehmen(pid: string, wid: string, ereignis: Omit<ProjektEreignisNeu, 'knotenNr'>): Promise<boolean>;
    workerGesehen(wid: string, jetzt: number): Promise<void>;

    // ---- Lauscher-Merker
    /** Alle Lauscher-Zeilen mit gemeldetBis < ereignisNr ihres Projekts. */
    lauscherFaellig(): Promise<ProjektLauscherFaellig[]>;
    /** Meldung beanspruchen: nur wenn gemeldetBis < bisNr und sperreBis < jetzt; true nur fuer genau einen Aufrufer. */
    beanspruche(pid: string, kennelId: string, bisNr: number, jetzt: number, sperreMs: number): Promise<boolean>;
    /**
     * Gemeldet bis `bisNr` (nie rueckwaerts), Sperre setzen, fehlerFolge 0. `laufAm` = Zeit des Laufs, der gemeldet hat
     * (letzterLaufAm); fehlt bei „gemeldet ohne Lauf“ (Binden, nichts im Filter) — dann bleibt letzterLaufAm stehen.
     */
    gemeldet(pid: string, kennelId: string, bisNr: number, sperreBis: number, laufAm?: number): Promise<void>;
    /**
     * Meldung gescheitert: Sperre setzen, fehlerFolge + 1 — oder mit `ueberspringenBis` gemeldetBis setzen und fehlerFolge 0.
     * `laufAm` nur, wenn ein Lauf gestartet wurde (nicht bei gescheiterter Pruefung).
     */
    fehlgeschlagen(pid: string, kennelId: string, sperreBis: number, ueberspringenBis?: number, laufAm?: number): Promise<void>;

    // ---- Loeschen
    /** Alle Zeilen der Projekt-Tabellen dieser pid, in einer Transaktion. false = es gab keinen Kopf. */
    loesche(pid: string): Promise<boolean>;
}
