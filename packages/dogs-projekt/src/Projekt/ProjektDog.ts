/**
 * =========================================================================
 *  PROJEKT DOG — ein Kennel-Lauf liest und schreibt das Projekt, an das sein Kennel gebunden ist
 * =========================================================================
 *
 * Das Paket entscheidet nichts: Projekt, Bindung, Rolle, Tore und Uebergaenge rechnet der Server hinter
 * `kontext.projekt()` (core 0.3.10). Der Dog macht nur drei Dinge: die Anfrage bereinigen (`ProjektAnfrage`), sie an
 * `IProjektLauf.handle` geben und die strukturierten Daten in Text verwandeln (`ProjektText`). Eine Projekt-ID aus Body
 * oder Query wird nie weitergereicht. Kein Cache: jeder Lauf fragt den Server (`cacheClass = 'live'`).
 *
 * Die Anfrage kommt aus dem Body des Laufs (Eltern-Dog `BodyRetriever`, oder ein Dog, der `ProjektAnfragePact` erfuellt),
 * eine Ansicht ersatzweise aus der Query (`ansicht`, `auf`, `knoten`, `tiefe`, `ab`, `vor`, `am`, `n`). Ein `op` nur in
 * der Query wird nie ausgefuehrt: die Antwort ist `kein_anfrage_body` mit dem Weg zum Schreiben.
 *
 * Reihenfolge im Kennel: ProjektDog als Lead (oder hinter einer eigenen Seite, die ihn liest), `BodyRetriever` DANACH. Ein
 * BodyRetriever als Lead gibt nur den Body zurueck — die Antwort des ProjektDog sieht der Aufrufer dann nie. Der Server
 * bindet einen Kennel (ausser als Lauscher) nur mit `base:ProjektDog` in seinen Dogs.
 */

import { Dog, IHuntingSeason, type IHuntingDog } from '@martinschmieschek/slopdogs-core';
import { ProjektAnfrage } from './anfrage';
import { ProjektText } from './ansicht/text';
import { ProjektAnfragePact } from './pacts';
import { PROJEKT_PLUGIN } from './plugin/plugin';
import type { ProjektAntwort, ProjektDogPlugin, ProjektLaufKontext } from './typen';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DogClass = new (...args: any[]) => IHuntingDog<unknown>;

export class ProjektDog extends Dog<ProjektAntwort> {
    /** Plugin `projekt`: Routen `/api/projekt` fuer Anlegen, Einstellen, Binden und Loeschen (nur Browser-Sitzung). */
    static readonly plugin: ProjektDogPlugin = PROJEKT_PLUGIN;

    /** Jeder Lauf fragt den Server; nie aus einem Cache. (Ausnahmen liegen beim Server: Landing-Scope bis 300 s, MCP-Snapshot, Gespraechskontext.) */
    static readonly cacheClass = 'live';

    static readonly mcpGuidance: string =
        'ProjektDog reads and writes the project this kennel is bound to (a project is bound to a kennel on the account page, tab "Projects"; one kennel, one binding kind). ' +
        'The project comes only from that binding — a project id in the body or query is ignored. ' +
        'Kennel order: ProjektDog first (lead) or behind your own page dog that reads it, base:BodyRetriever after it — a BodyRetriever as lead only echoes the body. ' +
        'Reading: no body, or a body without "op"; query or body "ansicht" = ueberblick (default) | wartet {auf: mensch|worker, n?, vor?+am?} | knoten {knoten?, tiefe?} | ' +
        'detail {knoten, ab?} | verlauf {knoten?, vor?, n?} | vergleich {knoten} (all variants of a comparison side by side) | worker (who can be named when releasing). Anonymous callers and readers never see inbox items (eingang): only their number. ' +
        'Writing works ONLY with a body { op, ... } (execute_kennel/run_kennel with body, POST /k/<kennel> with a bearer token; an op only in the query is never run and answers kein_anfrage_body) ' +
        'and only in a run of your own kennel: op = anlegen {art, titel, kurz?, text?, eltern?} | aendern {knoten, ver, titel?, kurz?, text?} | vorlegen | antworten {knoten, ver, text, kurz?} | ' +
        'verwerfen | erledigen | einwerfen {titel, kurz?, text?} | eingang_uebernehmen {knoten, ver, als, eltern?} | freigeben {knoten, ver, stufe?, worker?: [names]} | pruefen {knoten, ver, ergebnis: bereit|fragen, fragen?, befund?, stufe?} | ' +
        'uebernehmen | fertig {knoten, ver, ergebnis: erledigt|fragen|gescheitert, fragen?, befund?, versionen?} | abnehmen {knoten, ver, kurz?} | zurueckweisen {knoten, ver, kurz?, text?} | ' +
        'zuruecksetzen {knoten}. freigeben with worker: one name = only that worker builds it; two to six names = comparison: each builds its own variant from the same text ' +
        'without seeing the others, abnehmen of one variant finishes the task and discards the rest, zuruecksetzen on the task stops the comparison. stufe = the lowest worker level that may build it: 1 light, 2 medium, 3 strong. Every change needs knoten and the version "ver" you read; a stale version answers fehler "konflikt" with the current state (aktuell). ' +
        "A task's title and text are locked while it is in progress or awaiting acceptance (konflikt, grund gesperrt); finishing and accepting need the approved version (grund freigabe_veraltet). " +
        'Limits: 2000 entries that are not discarded (discarded ones do not count; worker questions, a reported failure and a rejection may use a reserve of 50), 200 open inbox items, 50 levels (ungueltig, grund zu_viele_knoten, zu_viele_eingaenge, zu_tief). ' +
        'Answer { projekt, ok, text, weitere?, fortsetzung?, fehler?, grund?, aktuell? }: text is ready to read (at most 3500 characters), "weitere" counts what did not fit, ' +
        '"fortsetzung" { ab }, { vor } or for wartet { vor, am } tells where to continue. fehler is one of keine_rechte, eingefroren, konflikt, ungueltig, nicht_gefunden, lauf_nicht_eigen, kein_anfrage_body, bindung_tot, kein_projekt. ' +
        'Nothing is cached by the dog (cacheClass live); the server may still serve a landing-scope result for up to 300 s, an MCP snapshot, or conversation context — ' +
        'read again with a fresh run when the state matters.';

    private kontext?: ProjektLaufKontext;

    /** core 0.3.4 ruft das je Lauf (ILaufKontextEmpfaenger). */
    setLaufKontext(kontext: ProjektLaufKontext): void {
        this.kontext = kontext;
    }

    get name(): string {
        return ProjektDog.name;
    }
    get description(): string {
        return (
            'Reads and writes the project the kennel is bound to (nodes: bereich, aufgabe, frage, entscheidung, eingang; events). ' +
            'Views (no body needed): ueberblick, wartet {auf, n, vor+am}, knoten {knoten, tiefe}, detail {knoten, ab}, verlauf {knoten, vor, n}, vergleich {knoten}, worker. ' +
            'Put ProjektDog first (lead) and base:BodyRetriever after it. ' +
            'Operations (only with a body { op, ... }, in your own kennel run): anlegen, aendern, vorlegen, antworten, verwerfen, erledigen, einwerfen, ' +
            'eingang_uebernehmen, freigeben, pruefen, uebernehmen, fertig, abnehmen, zurueckweisen, zuruecksetzen. The server checks every right; ' +
            'the project id comes only from the binding, never from the body. Answers { projekt, ok, text, weitere?, fortsetzung?, fehler?, grund?, aktuell? } ' +
            '(text at most 3500 characters). Never cached by the dog; the server may serve a landing-scope result up to 300 s, an MCP snapshot or conversation context.'
        );
    }
    get icon(): string | undefined {
        return '🗂️';
    }
    get required(): DogClass[] {
        return [];
    }
    get optional(): DogClass[] {
        return [ProjektAnfragePact];
    }

    /**
     * Der BodyRetriever gilt als Erfuellung des Pacts: so wartet der Dog auf ihn, und sein Body ist die Anfrage. Erkannt
     * wird er am Namen, weil die Laufzeit (und damit die Klasse) dem Server gehoert.
     */
    matchesParent(parentClass: DogClass, instance: IHuntingDog<unknown>): boolean {
        if (parentClass === ProjektAnfragePact && instance.name === 'BodyRetriever') return true;
        return super.matchesParent(parentClass, instance);
    }

    protected yieldCollectorFactory = async (season: IHuntingSeason): Promise<ProjektAntwort> => {
        // Der Body des Laufs (BodyRetriever) oder der Dog, der den Pact erfuellt; ein leerer Mimic fuer den Pact zaehlt nicht.
        const eltern =
            season.exhausted.find((d) => d.name === 'BodyRetriever') ??
            season.exhausted.find((d) => this.matchesParent(ProjektAnfragePact, d));
        return ProjektAblauf.antworte(this.kontext, eltern?.collected);
    };
}

/** Die Antwort auf einen Schreibversuch nur ueber die Query. */
export const PROJEKT_TEXT_OHNE_BODY =
    'kein_anfrage_body: op_in_query — an op in the query is never executed. Write with a request body { op, ... }: ' +
    'MCP execute_kennel/run_kennel with body, POST /k/<kennel> with a bearer token, or the shell of a page (gemini binding). ' +
    'Without op you get a view (ansicht).';

/** Der Ablauf eines Aufrufs ohne Dog-Huelle (auch fuer Tests). */
export class ProjektAblauf {
    static async antworte(kontext: ProjektLaufKontext | undefined, body: unknown): Promise<ProjektAntwort> {
        if (!kontext || typeof kontext.projekt !== 'function') return ProjektAblauf.fehler(null, 'kein_projekt', 'kein_kontext');
        const lauf = await kontext.projekt();
        if (!lauf) {
            const luecke = (await kontext.projektLuecke?.()) ?? null;
            return ProjektAblauf.fehler(null, luecke?.fehler ?? 'kein_projekt', luecke?.grund);
        }
        const query = kontext.rohParameter ? (name: string) => kontext.rohParameter!(name) : undefined;
        // Ein op nur in der Query: nie weiterreichen (ein POST mit leerem Body haette sonst einen Body) und nie still zur Ansicht.
        if (ProjektAnfrage.opNurInQuery(body, query)) {
            return ProjektAblauf.fehler(lauf.projekt, 'kein_anfrage_body', 'op_in_query', PROJEKT_TEXT_OHNE_BODY);
        }
        const anfrage = ProjektAnfrage.bereinige(body, query);
        const ergebnis = await lauf.handle(anfrage);
        if (!ergebnis.ok) {
            const text =
                ergebnis.fehler === 'konflikt'
                    ? ProjektText.konflikt(ergebnis.aktuell)
                    : ProjektText.fehler(ergebnis.fehler, ergebnis.grund);
            return ProjektAblauf.fehler(ergebnis.projekt, ergebnis.fehler, ergebnis.grund, text, ergebnis.aktuell);
        }
        const text = ProjektText.aus(ergebnis.daten);
        if (!text) return ProjektAblauf.fehler(ergebnis.projekt, 'ungueltig', 'daten_unbekannt');
        return {
            projekt: ergebnis.projekt,
            ok: true,
            text: text.text,
            ...(text.weitere ? { weitere: text.weitere } : {}),
            ...(text.fortsetzung ? { fortsetzung: text.fortsetzung } : {}),
        };
    }

    private static fehler(
        projekt: string | null,
        fehler: ProjektAntwort['fehler'] & string,
        grund?: string,
        text?: string,
        aktuell?: unknown,
    ): ProjektAntwort {
        return {
            projekt,
            ok: false,
            text: text ?? ProjektText.fehler(fehler, grund),
            fehler,
            ...(grund ? { grund } : {}),
            ...(aktuell !== undefined ? { aktuell } : {}),
        };
    }
}
