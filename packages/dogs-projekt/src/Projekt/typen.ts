/**
 * =========================================================================
 *  PROJEKT-TYPEN — der Vertrag aus core 0.3.10 (`projekte.ts`), strukturell nachgebildet, plus die Datenformen
 * =========================================================================
 *
 * Dieses Repo baut gegen core 0.3.0; was es dort noch nicht gibt, steht hier als Kopie, Feld fuer Feld wie in core.
 * core prueft zur Laufzeit nur die Form, nicht die Herkunft der Typen. Der Server typecheckt diese Datei gegen
 * core 0.3.10. Namen mit Praefix `Projekt`, damit sie neben den core-Typen nicht verwechselt werden.
 *
 * Teil 2 (ab "Datenformen") ist der Vertrag zwischen Server und Paket: `IProjektLauf.handle` liefert bei Erfolg
 * `{ ok: true, projekt, daten }`, und `daten` hat GENAU eine dieser Formen. Das Paket baut daraus den Text
 * (`ProjektText`), der Server baut die Daten. Eine unbekannte Form wird nie geraten, sondern als `ungueltig` gemeldet.
 */
import type { IPluginKennels, IPluginTransaktionsSpeicher, IProjektLaufAnbieter, ProjektAltbestand, ProjektLaufUmgebung } from './host';

// ---------------------------------------------------------------------------------------------------------------
//  Teil 1: Spiegel der core-Typen
// ---------------------------------------------------------------------------------------------------------------

/** Wie `ProjektRolle`. */
export type ProjektRolle = 'besitzer' | 'editor' | 'leser' | 'anonym';
/** Wie `ProjektBindungsArt`. */
export type ProjektBindungsArt = 'voll' | 'lesen' | 'eingang' | 'gemini' | 'lauscher';
/** Wie `ProjektFehler`. */
export type ProjektFehler =
    | 'keine_rechte'
    | 'eingefroren'
    | 'konflikt'
    | 'ungueltig'
    | 'nicht_gefunden'
    | 'lauf_nicht_eigen'
    | 'kein_anfrage_body'
    | 'bindung_tot'
    | 'kein_projekt';

/** Wie `ProjektLaufErgebnis`: Daten strukturiert, den Text baut das Paket. */
export type ProjektLaufErgebnis =
    | { readonly ok: true; readonly projekt: string; readonly daten: unknown }
    | {
          readonly ok: false;
          readonly projekt: string | null;
          readonly fehler: ProjektFehler;
          readonly grund?: string;
          readonly aktuell?: unknown;
      };

/** Wie `IProjektLauf`: das Projekt eines Laufs, nur ueber die Bindung des laufenden Kennels. */
export interface IProjektLauf {
    readonly projekt: string;
    readonly art: ProjektBindungsArt;
    readonly rolle: ProjektRolle | 'keine';
    /** `anfrage` = bereinigter Body bzw. Ansicht-Anfrage; der Server prueft alles. */
    handle(anfrage: Readonly<Record<string, unknown>>): Promise<ProjektLaufErgebnis>;
}

/** Warum es kein Projekt gibt (`kein_projekt`, `bindung_tot`, ...). */
export interface ProjektLuecke {
    readonly fehler: ProjektFehler;
    readonly grund?: string;
}

/** Der Teil von `IBaseDogLaufKontext` (core 0.3.10), den der Projekt-Dog braucht; alles optional (aelterer Server). */
export interface ProjektLaufKontext {
    /** core 0.3.10: das Projekt dieses Laufs; null ohne lebende Bindung. */
    projekt?(): Promise<IProjektLauf | null>;
    /** core 0.3.10: warum `projekt()` null ist; null ohne Grund. */
    projektLuecke?(): Promise<ProjektLuecke | null>;
    /** core 0.3.7: der rohe Wert eines Query-Parameters; null, wenn er fehlt. */
    rohParameter?(name: string): string | null;
}

/** Wie `ProjektListenEintrag`. */
export interface ProjektListenEintrag {
    readonly pid: string;
    readonly titel: string;
    readonly rolle: ProjektRolle;
    readonly bindungen: number;
    readonly tot: number;
}

/** Wie `ProjektEinstellung`. */
export interface ProjektEinstellung {
    readonly einwerfen: 'anonym' | 'leser' | 'editor' | 'besitzer';
    readonly schreiben: 'leser' | 'editor' | 'besitzer';
    readonly freigeben: 'editor' | 'besitzer';
    readonly worker: 'leser' | 'editor' | 'besitzer';
    readonly abnahme: 'editor' | 'besitzer';
    readonly binden: 'editor' | 'besitzer';
    readonly besucher: boolean;
    readonly lauscherSchreiben: boolean;
}

/** Wie `ProjektBindungSicht`. */
export interface ProjektBindungSicht {
    readonly kennel: string;
    readonly kennelName: string | null;
    readonly art: ProjektBindungsArt;
    readonly arten: readonly string[] | null;
    readonly gebundenVon: string;
    readonly gebundenAls: string;
    readonly lebt: boolean;
    readonly grund: 'kennel_fehlt' | 'neu_angelegt' | 'binder_ohne_recht' | 'unbekannt' | null;
    /** Nur bei Art `lauscher`: laeuft er, oder warum ruht er; Merker der Zustellung. */
    readonly lauscher?: ProjektLauscherZustand | null;
}

/** Wie `ProjektLauscherZustand` (ms seit 1970). */
export interface ProjektLauscherZustand {
    readonly laeuft: boolean;
    /** Warum er ruht (z. B. editoren, nicht_bestaetigt, fremde_dogs, binder_nicht_besitzer, gesperrt, unbekannt); null wenn er laeuft. */
    readonly grund: string | null;
    /** Bis zu diesem Ereignis ist zugestellt. */
    readonly gemeldetBis: number;
    /** Vor diesem Zeitpunkt kein neuer Lauf (Mindestabstand oder Rueckfall nach Fehlschlaegen). */
    readonly sperreBis: number | null;
    readonly fehlerFolge: number;
    readonly letzterLauf: number | null;
}

/** Wie `ProjektSicht`. */
export interface ProjektSicht {
    readonly pid: string;
    readonly titel: string;
    readonly besitzer: boolean;
    readonly rolle: ProjektRolle;
    readonly einstellung: ProjektEinstellung;
    readonly bindungen: readonly ProjektBindungSicht[];
}

/** Wie `ProjektVerwaltungsErgebnis<T>`. */
export type ProjektVerwaltungsErgebnis<T> =
    { readonly ok: true; readonly daten: T } | { readonly ok: false; readonly fehler: ProjektFehler | 'zu_viele'; readonly text: string };

/**
 * Wie `IPluginProjekte`: die Verwaltung, die der Server nur diesem Plugin gibt. Jede Rolle rechnet der Server. `nurEigenerPrivater`
 * (Server ab 0.17.0, nur die Werkzeuge setzen es): nur ein eigener, privater, ungeteilter Kennel, kein Lauscher.
 */
export interface IPluginProjekte {
    liste(nutzerId: string): Promise<ProjektVerwaltungsErgebnis<readonly ProjektListenEintrag[]>>;
    anlegen(nutzerId: string, e: { titel: string }): Promise<ProjektVerwaltungsErgebnis<{ pid: string }>>;
    sicht(nutzerId: string, pid: string): Promise<ProjektVerwaltungsErgebnis<ProjektSicht>>;
    aendern(
        nutzerId: string,
        pid: string,
        e: { titel?: string; einstellung?: Readonly<Record<string, unknown>> },
    ): Promise<ProjektVerwaltungsErgebnis<ProjektSicht>>;
    binden(
        nutzerId: string,
        pid: string,
        e: { kennel: string; art: ProjektBindungsArt; arten?: readonly string[] | null; nurEigenerPrivater?: boolean },
    ): Promise<ProjektVerwaltungsErgebnis<ProjektSicht>>;
    neuBinden(
        nutzerId: string,
        pid: string,
        kennel: string,
        e?: { nurEigenerPrivater?: boolean },
    ): Promise<ProjektVerwaltungsErgebnis<ProjektSicht>>;
    loesen(nutzerId: string, pid: string, kennel: string): Promise<ProjektVerwaltungsErgebnis<ProjektSicht>>;
    loeschen(nutzerId: string, pid: string, titel: string): Promise<ProjektVerwaltungsErgebnis<{ geloescht: true }>>;
    /** Worker (nicht in core). */
    readonly worker?: IPluginProjektWorker;
}

/** Was ein Worker tun darf: Fragen eines Planers recherchieren, Aufgaben auf Klarheit pruefen, Freigegebenes bauen, Ergebnisse anderer pruefen. */
export type ProjektWorkerRolle = 'recherchieren' | 'planen' | 'bauen' | 'pruefen';

export type ProjektWorkerErgebnis<T> =
    { readonly ok: true; readonly daten: T } | { readonly ok: false; readonly fehler: string; readonly text: string };

/** Ein Worker, wie ihn der Besitzer sieht (ms seit 1970). */
export interface ProjektWorkerSicht {
    readonly wid: string;
    readonly name: string;
    readonly rollen: readonly ProjektWorkerRolle[];
    readonly einweisung: string;
    readonly modell: string;
    /** 1 leicht, 2 mittel, 3 stark. */
    readonly stufe: number;
    readonly kann: readonly string[];
    /** So viele Stuecke darf er zugleich halten. */
    readonly gleichzeitig: number;
    /** null = noch nie verbunden. */
    readonly gesehenAm: number | null;
    readonly stuecke: readonly ProjektWorkerStueck[];
}

export interface ProjektWorkerProjekt {
    readonly pid: string;
    readonly titel: string;
}

/** Ein Worker im Pool seines Besitzers, mit den Projekten, in denen er arbeitet. */
export interface ProjektWorkerPoolSicht extends ProjektWorkerSicht {
    readonly projekte: readonly ProjektWorkerProjekt[];
}

/** Ein Stueck, das ein Worker gerade in der Hand hat. */
export interface ProjektWorkerStueck {
    /** pid */
    readonly projekt: string;
    readonly knoten: number;
    readonly zweck: ProjektWorkerRolle;
    readonly bis: number;
}

/** Die Worker eines Projekts und die freigegebenen Aufgaben, fuer die keiner von ihnen reicht. */
export interface ProjektWorkerUebersicht {
    readonly worker: readonly ProjektWorkerSicht[];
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
export interface ProjektWorkerAuftrag {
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
    /** Nur planen: was die Bauer des Projekts koennen, und ob jemand recherchiert. */
    readonly team?: {
        readonly bauer: readonly { readonly stufe: number; readonly kann: readonly string[] }[];
        readonly recherche: boolean;
    };
}

/**
 * Der Worker-Pool eines Nutzers. Jeder Worker gehoert dem, der ihn eintraegt; dessen Projekte waehlen daraus. Oben die Verwaltung
 * durch den Besitzer; unten die Aufrufe eines Workers, der nur seinen Schluessel hat. `projekt` (pid) braucht er nur, wenn er in
 * mehreren Projekten arbeitet und es sonst nicht eindeutig ist.
 */
export interface IPluginProjektWorker {
    pool(nutzerId: string): Promise<ProjektWorkerErgebnis<{ readonly worker: readonly ProjektWorkerPoolSicht[] }>>;
    /**
     * `eingabe.projekte` = gleich in diese Projekte (pids); die Antwort nennt die, in denen es geklappt hat. Der Schluessel steht nur
     * in dieser Antwort und gilt, bis der Worker entfernt oder der Schluessel ersetzt wird.
     */
    eintragen(
        nutzerId: string,
        eingabe: unknown,
    ): Promise<ProjektWorkerErgebnis<{ wid: string; schluessel: string; projekte: readonly string[] }>>;
    aendern(nutzerId: string, wid: string, eingabe: unknown): Promise<ProjektWorkerErgebnis<{ geaendert: true }>>;
    neuerSchluessel(nutzerId: string, wid: string): Promise<ProjektWorkerErgebnis<{ schluessel: string }>>;
    entfernen(nutzerId: string, wid: string): Promise<ProjektWorkerErgebnis<{ entfernt: true }>>;

    liste(nutzerId: string, pid: string): Promise<ProjektWorkerErgebnis<ProjektWorkerUebersicht>>;
    zuordnen(nutzerId: string, pid: string, wid: string): Promise<ProjektWorkerErgebnis<{ zugeordnet: true }>>;
    herausnehmen(nutzerId: string, pid: string, wid: string): Promise<ProjektWorkerErgebnis<{ herausgenommen: true }>>;

    /** `knoten` = ein gehaltenes Stueck noch einmal; `warten` = so viele ms offen halten, bis etwas da ist. */
    naechste(
        schluessel: string,
        wunsch?: { readonly knoten?: number; readonly projekt?: string; readonly warten?: number; readonly signal?: AbortSignal },
    ): Promise<ProjektWorkerErgebnis<ProjektWorkerAuftrag | null>>;
    haelt(schluessel: string): Promise<ProjektWorkerErgebnis<readonly ProjektWorkerStueck[]>>;
    projekte(schluessel: string): Promise<ProjektWorkerErgebnis<readonly ProjektWorkerProjekt[]>>;
    verlaengern(schluessel: string, knoten?: number, projekt?: string): Promise<ProjektWorkerErgebnis<{ bis: number }>>;
    zurueckgeben(schluessel: string, knoten?: number, projekt?: string): Promise<ProjektWorkerErgebnis<{ zurueckgegeben: number }>>;
    liefern(schluessel: string, eingabe: unknown): Promise<ProjektWorkerErgebnis<{ knoten: number; status: string }>>;
    lesen(schluessel: string, anfrage: unknown): Promise<ProjektWorkerErgebnis<unknown>>;
}

/** Wie `DOG_PLUGIN_VERSION` in core. */
export const PROJEKT_PLUGIN_VERSION = 1;

/** Wie `IDogPlugin`. */
export interface ProjektDogPlugin {
    readonly version: 1;
    readonly name: string;
    erzeuge(host: ProjektPluginHost): ProjektPluginInstanz;
}

/** Wie `IPluginHost`, soweit das Plugin ihn braucht; `transaktionsSpeicher` und `kennels` ab Server 0.18.0. */
export interface ProjektPluginHost {
    log(stufe: 'info' | 'warn', text: string): void;
    /** Basis nach aussen, z. B. `https://slopdogs.onrender.com`. */
    basis?(): string;
    now?(): number;
    transaktionsSpeicher?(): IPluginTransaktionsSpeicher;
    /** Nur, wenn die Config des Servers diesem Paket das Recht `kennels` gibt. */
    readonly kennels?: IPluginKennels;
    readonly altbestand?: ProjektAltbestand;
}

/** Wie `PluginAnfrage`. */
export interface ProjektPluginAnfrage {
    readonly params: Readonly<Record<string, string>>;
    readonly query: Readonly<Record<string, string>>;
    readonly body: unknown;
    readonly nutzerId: string | null;
    readonly roh: AsyncIterable<Uint8Array> | null;
    kopf(name: string): string | undefined;
    readonly signal: AbortSignal;
    /** core 0.3.9: die Client-Adresse als Schluessel fuer Drosseln. */
    readonly quelle?: string;
}

/** Wie `PluginAntwort`. */
export interface ProjektPluginAntwort {
    readonly status: number;
    readonly json: unknown;
    readonly kopf?: Readonly<Record<string, string>>;
    /** core 0.3.9: statt JSON eine Seite; Typ und CSP setzt der Server. */
    readonly seite?: { readonly art: 'html' | 'javascript' | 'css'; readonly inhalt: string };
}

/** Wie `PluginRoute`. */
export interface ProjektPluginRoute {
    readonly methode: 'GET' | 'POST' | 'PUT' | 'DELETE';
    readonly pfad: string;
    readonly anmeldung: 'pflicht' | 'frei';
    /** core 0.3.9: nur die Browser-Sitzung, kein Bearer-/Personal-Token. */
    readonly nurSitzung?: boolean;
    behandle(anfrage: ProjektPluginAnfrage): Promise<ProjektPluginAntwort>;
}

/** Wie `PluginSystemKennel` (core): Base-Dogs als `base:<Klasse>`, der erste ist der Lead. */
export interface ProjektPluginSystemKennel {
    readonly id: string;
    readonly name: string;
    readonly beschreibung: string;
    readonly dogIds: readonly string[];
}

/** Wie `PluginWerkzeugErgebnis`. */
export type ProjektPluginWerkzeugErgebnis =
    { readonly ok: true; readonly daten: unknown } | { readonly ok: false; readonly fehler: string };

/** Wie `PluginWerkzeug` (MCP und Actions). */
export interface ProjektPluginWerkzeug {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Readonly<Record<string, unknown>>;
    behandle(
        args: Readonly<Record<string, unknown>>,
        aufrufer: { readonly nutzerId: string | null },
    ): Promise<ProjektPluginWerkzeugErgebnis>;
}

/** Wie `IPluginInstanz` (Routen, Werkzeuge und System-Kennel). */
export interface ProjektPluginInstanz {
    readonly werkzeuge?: readonly ProjektPluginWerkzeug[];
    readonly routen?: readonly ProjektPluginRoute[];
    readonly systemKennel?: ProjektPluginSystemKennel;
    /** Das Projekt eines Laufs; der Server ruft es nur fuer Dog-Klassen aus diesem Paket. */
    projektLauf?(umgebung: ProjektLaufUmgebung): IProjektLaufAnbieter;
    start?(): Promise<void>;
    /** Der Server faehrt herunter. */
    schliesse?(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------------------------
//  Teil 2: Datenformen — was `IProjektLauf.handle` bei `ok: true` in `daten` liefert (der Server baut sie genau so)
// ---------------------------------------------------------------------------------------------------------------

export type ProjektKnotenArt = 'bereich' | 'aufgabe' | 'frage' | 'entscheidung' | 'eingang';
/** Auf wen ein Knoten wartet; '' = auf niemanden. */
export type ProjektWartetAuf = 'mensch' | 'worker' | '';

/** Zaehler je Zweig, vom Server aus der schlanken Sicht gerechnet (nichts gespeichert). Nur im `ueberblick`. */
export interface ProjektZaehler {
    readonly wartetMensch: number;
    readonly wartetWorker: number;
    readonly offen: number;
    readonly inArbeit: number;
    readonly erledigt: number;
}

/** Ein gebauter Stand aus `fertig` (Ereignis `gebaut`, Feld `versionen`). */
export interface ProjektVersionVerweis {
    readonly lineageId: string;
    readonly versionId: string;
}

/** Eine Zeile einer Liste: `nr`/`art`/`status`/`wartetAuf`/`titel`/`ver` immer, `zaehler` nur im Ueberblick. */
export interface ProjektZeile {
    readonly nr: number;
    readonly art: ProjektKnotenArt;
    readonly status: string;
    readonly wartetAuf: ProjektWartetAuf;
    readonly titel: string;
    readonly ver: number;
    readonly zaehler?: ProjektZaehler;
    /** Vorfahren von oben nach unten (nur wo die Ansicht sie braucht: `wartet`, `detail`). Leer/fehlt = oberste Ebene. */
    readonly pfad?: readonly ProjektPfadStueck[];
    /** Nur `wartet`: die Kurzfassung des Knotens (hoechstens 280 Zeichen). */
    readonly kurz?: string;
    /** Nur `wartet`: geaendertAm (ms) — mit `nr` der Cursor der Fortsetzung. */
    readonly geaendert?: number;
    /**
     * Die zuletzt gebauten Staende einer Aufgabe (`fertig` mit `versionen`): im Detail der Aufgabe und in `wartet` bei
     * `abnahme`. Nur ab Rolle editor — Lesende und Anonyme bekommen das Feld nie.
     */
    readonly versionen?: readonly ProjektVersionVerweis[];
    /** Mindeststufe des Workers (1 leicht, 2 mittel, 3 stark) und noetige Faehigkeiten; fehlt = jeder. */
    readonly stufe?: number;
    readonly braucht?: readonly string[];
}

/** Fortsetzung von `wartet`: die naechste Seite beginnt nach dem Knoten `vor` mit geaendertAm `am` (Query `vor`, `am`). */
export interface ProjektWartetFortsetzung {
    readonly vor: number;
    readonly am: number;
}

export interface ProjektPfadStueck {
    readonly nr: number;
    readonly titel: string;
}

/** Ein Ereignis; `kurz` ist hoechstens 280 Zeichen. `am` = ms seit 1970. */
export interface ProjektEreignisZeile {
    readonly nr: number;
    /** 0 = das Projekt selbst. */
    readonly knoten: number;
    readonly art: string;
    readonly vonArt: string;
    readonly am: number;
    readonly statusNach: string | null;
    readonly kurz: string;
    /** Von einem Worker, nicht von einem Menschen (auch nicht von dessen KI). */
    readonly worker?: true;
    /** Nur Worker: mit welchem Modell. */
    readonly modell?: string;
}

/**
 * `ueberblick` (Standard), `wartet`, `knoten`: Zeilen in der Reihenfolge der Ansicht. Der Server liefert hoechstens 30
 * Zeilen (`wartet`: `n`, Standard 30, hoechstens 50); `weitere` = was darueber hinaus da waere (0, wenn alles da ist;
 * in `wartet` der Rest hinter der Seite). `titel` = Projekttitel. `knoten` = Wurzel einer Teilbaum-Ansicht (`knoten`),
 * sonst null. `verborgeneEingaenge` = Eingaenge, die die Rolle (anonym, leser) nicht sieht — nur als Zahl, fehlt bei 0.
 * `fortsetzung` nur in `wartet`, wenn es weitergeht.
 */
export interface ProjektListeDaten {
    readonly ansicht: 'ueberblick' | 'wartet' | 'knoten';
    readonly titel: string;
    readonly auf?: 'mensch' | 'worker';
    readonly knoten: number | null;
    readonly zeilen: readonly ProjektZeile[];
    readonly weitere: number;
    readonly verborgeneEingaenge?: number;
    readonly fortsetzung?: ProjektWartetFortsetzung;
}

/**
 * `detail`: ein Knoten mit Text-Ausschnitt. `text` = der Teil ab `textAb` (Zeichen, 0-basiert), hoechstens 3000 Zeichen;
 * `textGesamt` = Laenge des ganzen Textes; `fortsetzung` = naechstes `ab` oder null, wenn der Text zu Ende ist.
 * `ereignisse` = die letzten 10 des Knotens (neueste zuerst), `fragen` = offene Kind-Fragen.
 */
export interface ProjektDetailDaten {
    readonly ansicht: 'detail';
    readonly knoten: ProjektZeile & {
        readonly kurz: string;
        readonly freigabeVer: number | null;
        readonly geprueftVer: number | null;
        /** Ein Worker haelt die Aufgabe (`in_arbeit`) — wer, verraet der Server nicht (keine Nutzer-ID). */
        readonly genommen: boolean;
        /** Der Lesende ist selbst der Halter. */
        /** Name des zugewiesenen Workers; nur ab editor. */
        readonly fuer?: string;
        readonly vonDir: boolean;
    };
    readonly text: string;
    readonly textAb: number;
    readonly textGesamt: number;
    readonly fortsetzung: number | null;
    readonly ereignisse: readonly ProjektEreignisZeile[];
    readonly fragen: readonly ProjektZeile[];
}

/**
 * `verlauf`: Ereignisse absteigend (neueste zuerst), hoechstens `n`. `fortsetzung` = Wert fuer das naechste `vor`
 * (kleinste gelieferte Nr) oder null, wenn es keine aelteren gibt. `knoten` = nur dieser Knoten, null = ganzes Projekt.
 */
export interface ProjektVerlaufDaten {
    readonly ansicht: 'verlauf';
    readonly knoten: number | null;
    readonly ereignisse: readonly ProjektEreignisZeile[];
    readonly fortsetzung: number | null;
}

/** Die Varianten eines Vergleichs nebeneinander (`vergleich`, nur ab editor). */
export interface ProjektVergleichDaten {
    readonly ansicht: 'vergleich';
    readonly titel: string;
    readonly knoten: ProjektZeile;
    readonly varianten: readonly (ProjektZeile & {
        /** Name des Workers; '' = er ist nicht mehr eingetragen. */
        readonly worker: string;
        readonly modell: string;
        /** Vom Uebernehmen bis zum Ergebnis, ms. */
        readonly dauer: number | null;
        readonly ergebnis: string;
        readonly befunde: readonly { readonly modell: string; readonly text: string }[];
    })[];
}

/** Die Worker des Projekts (`worker`, nur ab editor): wen man beim Freigeben nennen kann. */
export interface ProjektWorkerDaten {
    readonly ansicht: 'worker';
    readonly titel: string;
    readonly worker: readonly {
        readonly name: string;
        readonly modell: string;
        readonly stufe: number;
        readonly kann: readonly string[];
        readonly rollen: readonly string[];
        readonly gesehenAm: number | null;
        readonly haelt: readonly number[];
    }[];
}

/**
 * Ergebnis einer Schreiboperation. `knoten`/`ver`/`status`/`wartetAuf` = der Knoten NACH der Operation (bei
 * `einwerfen`/`anlegen`/`eingang_uebernehmen` der neue Knoten); `ereignis` = Nr des (ersten) Ereignisses;
 * `angelegt` = Nummern weiterer neuer Knoten (Kind-Fragen aus `pruefen`/`fertig`), fehlt oder leer ohne.
 */
export interface ProjektSchreibDaten {
    readonly ansicht: 'schreiben';
    readonly op: string;
    readonly knoten: number;
    readonly ver: number;
    readonly status: string;
    readonly wartetAuf: ProjektWartetAuf;
    readonly ereignis: number;
    readonly angelegt?: readonly number[];
}

export type ProjektDaten =
    ProjektListeDaten | ProjektDetailDaten | ProjektVerlaufDaten | ProjektVergleichDaten | ProjektWorkerDaten | ProjektSchreibDaten;

/**
 * `aktuell` bei `konflikt`: der Stand des Knotens, gegen den die Operation lief (`ver` ist die aktuelle Version).
 * Fehlt `aktuell` oder ist es kaputt, meldet der Text nur `konflikt`.
 */
export interface ProjektKonfliktAktuell {
    readonly knoten: number;
    readonly ver: number;
    readonly status: string;
}

// ---------------------------------------------------------------------------------------------------------------
//  Teil 3: Die Antwort des Dogs
// ---------------------------------------------------------------------------------------------------------------

/** Wo es weitergeht: der Wert fuer `ab` (Detail-Text), `vor` (Verlauf) bzw. `vor` und `am` (wartet). */
export type ProjektFortsetzung = { readonly ab: number } | { readonly vor: number } | ProjektWartetFortsetzung;

/** Die Antwort des `ProjektDog`. */
export interface ProjektAntwort {
    /** Die Projekt-ID des Laufs (aus der Bindung); null, wenn es kein Projekt gibt. */
    readonly projekt: string | null;
    readonly ok: boolean;
    /** Fertig lesbar, hoechstens 3500 Zeichen. */
    readonly text: string;
    readonly weitere?: number;
    readonly fortsetzung?: ProjektFortsetzung;
    readonly fehler?: ProjektFehler;
    readonly grund?: string;
    /** Nur bei `konflikt`: der Stand des Knotens. */
    readonly aktuell?: unknown;
}

/** Das Textbudget einer Antwort in Zeichen. */
export const PROJEKT_TEXT_BUDGET = 3500;
