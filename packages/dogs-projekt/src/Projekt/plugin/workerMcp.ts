/**
 * =========================================================================
 *  WORKER-MCP `/api/projekt/worker` — holen und liefern, fuer jedes MCP-Programm
 * =========================================================================
 *
 * Ein eigener kleiner MCP-Server (Streamable HTTP, zustandslos, eine JSON-Antwort je POST) neben dem `/mcp` des Servers: dort
 * gilt die Anmeldung des Nutzers mit all seinen Kennels, hier nur der Schluessel eines Workers, und der oeffnet ein Projekt.
 *
 *   - Der Schluessel steht im Kopf `Authorization: Bearer …`. Sitzung, Nutzer-Token und lokaler Modus zaehlen hier nichts;
 *     `anfrage.nutzerId` wird nie gelesen.
 *   - Jede Anfrage braucht den Schluessel, auch `initialize` und `tools/list`: ein entfernter Worker bekommt sofort 401.
 *   - Kein Werkzeug gibt frei, nimmt ab oder aendert Rollen. Alle Regeln rechnet der Server (`host.projekte.worker`).
 *   - Drossel: je Adresse vor dem Nachschlagen (weit, hinter einem Proxy teilen sich viele eine), je Schluessel danach.
 */

import type { ProjektPluginUmfeld } from './plugin';
import { createHash } from 'node:crypto';
import type { IPluginProjektWorker, ProjektPluginAnfrage, ProjektPluginAntwort, ProjektPluginRoute, ProjektWorkerErgebnis } from '../typen';
import { Drossel } from './drossel';
import { WORKER_BEFUND_MAX, WORKER_BRAUCHT, WORKER_ERGEBNISSE, WORKER_STUFEN, alsProjekttext, auftragAlsText } from './workerText';

const PROTOKOLLE: readonly string[] = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const JE_ADRESSE = 1200;
const JE_SCHLUESSEL = 120;
const SCHLUESSEL_RX = /^Bearer +(sdworker_[A-Za-z0-9_-]{20,90})$/i;

type Args = Readonly<Record<string, unknown>>;
type Antwort = { readonly text: string; readonly fehler?: boolean };

interface Werkzeug {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Readonly<Record<string, unknown>>;
    readonly tun: (worker: IPluginProjektWorker, schluessel: string, args: Args, signal: AbortSignal) => Promise<Antwort | 'schluessel'>;
}

const schema = (properties: Readonly<Record<string, unknown>> = {}, required: readonly string[] = []) => ({
    type: 'object',
    additionalProperties: false,
    properties,
    ...(required.length ? { required } : {}),
});

/** Gruende des Servers, die ein Modell sonst nicht versteht. */
const GRUND: Readonly<Record<string, string>> = {
    keine_fragen:
        'with "questions" the list questions needs one entry per question, each with a title. Questions written only into the report reach nobody.',
    offene_fragen: 'a question on this task is still open, so it cannot be "ready". Hand in "questions" instead.',
    fragen_bei_: 'questions only go with the result "questions".',
};

/** Ergebnis des Servers als Text; ein ungueltiger Schluessel ist kein Werkzeugfehler, sondern 401. */
function text<T>(e: ProjektWorkerErgebnis<T>, form: (daten: T) => string): Antwort | 'schluessel' {
    if (e.ok) return { text: form(e.daten) };
    if (e.fehler === 'schluessel_ungueltig') return 'schluessel';
    const grund = Object.keys(GRUND).find((g) => e.text.includes(g));
    return { text: grund ? `invalid: ${GRUND[grund]}` : e.text, fehler: true };
}

/** Wohin die Aufgabe nach dem Abliefern geht. */
const STAND: Readonly<Record<string, string>> = {
    bereit: 'waits for a person to approve it',
    rueckfrage: 'waits for answers',
    abnahme: 'waits for review and for a person to accept it',
    freigegeben: 'goes to another worker',
    beantwortet: 'is answered',
    offen: 'waits for a person to answer it',
};
const ANSICHT: Readonly<Record<string, string>> = {
    overview: 'ueberblick',
    waiting: 'wartet',
    tree: 'knoten',
    detail: 'detail',
    history: 'verlauf',
};
/** Felder von read_project → Felder der Ansicht. */
const LESEFELDER: readonly (readonly [string, string])[] = [
    ['task', 'knoten'],
    ['depth', 'tiefe'],
    ['ab', 'ab'],
    ['vor', 'vor'],
    ['am', 'am'],
    ['n', 'n'],
];
const ERGEBNIS: Readonly<Record<string, string>> = Object.assign({}, ...Object.values(WORKER_ERGEBNISSE));
const WEITER = { type: 'integer', description: 'to continue: the value from fortsetzung in the last answer' };

const WARTEN_MAX_S = 45;
const PROJEKT = { type: 'string', description: 'only if you work in several projects: the project id as given by fetch_work' };
const STUECK = { type: 'integer', description: 'the number K… of a piece you hold; needed if you hold more than one' };
/** Manche Modelle verpacken alles noch einmal in `arguments`, auch als JSON-Text. Kein Werkzeug hat ein Feld, das so heisst. */
function auspacken(args: unknown): Args {
    let a: unknown = args;
    for (let i = 0; i < 3; i++) {
        if (typeof a === 'string') {
            try {
                a = JSON.parse(a);
            } catch {
                return {};
            }
        }
        if (!objekt(a)) return {};
        if (Object.keys(a).length !== 1 || !('arguments' in a)) return a;
        a = a.arguments;
    }
    return objekt(a) ? a : {};
}
/** Auch "7" und "K7": manche Modelle schreiben Nummern als Text. */
const zahl = (wert: unknown): number | undefined => {
    const n = typeof wert === 'string' && /^\s*K?\d{1,9}\s*$/i.test(wert) ? Number(wert.replace(/\D/g, '')) : wert;
    return typeof n === 'number' && Number.isInteger(n) ? n : undefined;
};
/** Eine Liste, auch als JSON-Text; ein anderer Text gilt als Liste mit einem Eintrag. */
const alsListe = (wert: unknown): readonly unknown[] => {
    if (Array.isArray(wert)) return wert;
    if (typeof wert !== 'string' || !wert.trim()) return [];
    try {
        const gelesen: unknown = JSON.parse(wert);
        if (Array.isArray(gelesen)) return gelesen;
    } catch {
        // Kein JSON: dann ist es der Eintrag selbst.
    }
    return [wert];
};

/** Nur, was wie ein Projekt aussieht: schwache Modelle fuellen Felder mit "", null oder dem Titel. */
const projektAus = (args: Args): string | undefined =>
    typeof args.project === 'string' && args.project.trim() ? args.project.trim() : undefined;

const mitProjekt = (args: Args): { projekt?: string } => {
    const projekt = projektAus(args);
    return projekt ? { projekt } : {};
};

/** `task` steht da, ist aber keine Nummer: nicht raten, sonst trifft es ein anderes Stueck. */
const keineNummer = (args: Args): Antwort | null =>
    args.task == null || (zahl(args.task) ?? 0) > 0 ? null : ungueltig('task must be a whole number, for example 7 for K7.');

const ungueltig = (text: string): Antwort => ({ text: `invalid: ${text}`, fehler: true });

const WERKZEUGE: readonly Werkzeug[] = [
    {
        name: 'fetch_work',
        description:
            'Fetches your next piece of work from your projects: what to do, the way from the goal down to it, answered questions and earlier results. ' +
            'It is yours until the time given in the answer. How many pieces you may hold at once is set by your owner: with one, you get the same ' +
            'piece again until you hand it in; with more, every call brings a new one, so give each to its own helper. ' +
            'With task you get a piece you hold once more. With wait the call stays open until there is work.',
        inputSchema: schema({
            task: { type: 'integer', description: 'show a piece you already hold again' },
            project: { type: 'string', description: 'only work from this project (its id); leave it out for all your projects' },
            wait: {
                type: 'integer',
                minimum: 0,
                maximum: WARTEN_MAX_S,
                description: 'seconds to wait for work if there is none; default 0',
            },
        }),
        tun: async (w, s, args, signal) => {
            // 0 heisst hier: keine bestimmte.
            const falsch = args.task === 0 ? null : keineNummer(args);
            if (falsch) return falsch;
            const knoten = zahl(args.task) || undefined;
            const warten = Math.min(Math.max(0, zahl(args.wait) ?? 0), WARTEN_MAX_S) * 1000;
            // Schwache Modelle erfinden beim ersten Aufruf eine Nummer: wer nichts haelt, meint "neue Arbeit".
            const halten = knoten ? await w.haelt(s) : null;
            const wieder = halten?.ok && halten.daten.length === 0 ? undefined : knoten;
            const e = await w.naechste(s, {
                ...(wieder ? { knoten: wieder } : {}),
                ...mitProjekt(args),
                ...(warten ? { warten } : {}),
                signal,
            });
            if (!e.ok || e.daten) return text(e, (a) => auftragAlsText(a!));
            const projekte = await w.projekte(s);
            if (projekte.ok && projekte.daten.length === 0)
                return { text: 'You are in no project yet. Your owner has to add you to one. Stop here.', fehler: false };
            return text(await w.haelt(s), (l) =>
                l.length
                    ? `Nothing new for you. You still hold ${l.map((x) => `K${x.knoten}`).join(', ')}: hand them in, or call fetch_work with task to see one again.`
                    : `Nothing to do right now. ${warten ? 'If you were told to stay on duty, call again with wait; otherwise stop' : 'Stop'} here; new work appears when people or other workers move on.`,
            );
        },
    },
    {
        name: 'deliver_work',
        description:
            'Hands in the result of a piece you hold. Research: "found" or "not_found". Plan: "ready" or "questions". Build: "done", "questions" or "failed". ' +
            'Review: "ok" or "objection". A person approves and accepts, never you.',
        inputSchema: schema(
            {
                task: { type: 'integer', description: 'the number K… of the piece you hold' },
                project: PROJEKT,
                result: { type: 'string', enum: Object.keys(ERGEBNIS) },
                report: {
                    type: 'string',
                    maxLength: WORKER_BEFUND_MAX,
                    description:
                        'the result itself (text, code) or where others reach it, how you checked it, what stays open; ' +
                        'others see only this, not your files',
                },
                questions: {
                    type: 'array',
                    maxItems: 10,
                    description: 'only with "questions": what you cannot settle yourself',
                    items: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            title: { type: 'string', maxLength: 120, description: 'the question in one sentence' },
                            ask: {
                                type: 'string',
                                enum: ['person', 'research'],
                                description:
                                    'who answers; research only while planning, if the project has a research worker. Default person',
                            },
                            text: { type: 'string', maxLength: 2000, description: 'background, options, your suggestion' },
                        },
                        required: ['title'],
                    },
                },
                level: {
                    type: 'string',
                    enum: Object.keys(WORKER_STUFEN),
                    description: 'only planning, with "ready": the weakest worker that can build this',
                },
                needs: {
                    type: 'array',
                    items: { type: 'string', enum: Object.keys(WORKER_BRAUCHT) },
                    description: 'only planning, with "ready": what the building worker must be able to do',
                },
            },
            ['task', 'result', 'report'],
        ),
        tun: async (w, s, args) => {
            const befund = typeof args.report === 'string' ? args.report.trim() : '';
            if (!befund) return ungueltig('report is missing. Others see only this text.');
            if (befund.length > WORKER_BEFUND_MAX)
                return ungueltig(
                    `report has ${befund.length} characters, at most ${WORKER_BEFUND_MAX}. Put the rest where others reach it and give the address.`,
                );
            const ergebnis = typeof args.result === 'string' && Object.hasOwn(ERGEBNIS, args.result) ? ERGEBNIS[args.result] : null;
            if (!ergebnis) return ungueltig(`result must be one of ${Object.keys(ERGEBNIS).join(', ')}.`);
            // Eine leere Liste meint "keine Fragen"; manche Modelle fuellen jedes Feld aus.
            const fragen = alsListe(args.questions).map((f) => (typeof f === 'string' ? { title: f } : f)) as Args[];
            if (!fragen.every((f) => objekt(f) && typeof f.title === 'string' && f.title.trim()))
                return ungueltig('every question needs a title.');
            const plan = ergebnis === 'bereit';
            const level = plan && args.level != null ? args.level : null;
            if (level !== null && (typeof level !== 'string' || !Object.hasOwn(WORKER_STUFEN, level)))
                return ungueltig(`level must be one of ${Object.keys(WORKER_STUFEN).join(', ')}.`);
            const needs = plan && args.needs != null ? alsListe(args.needs) : null;
            if (needs && !needs.every((n) => typeof n === 'string' && Object.hasOwn(WORKER_BRAUCHT, n)))
                return ungueltig(`needs can only contain ${Object.keys(WORKER_BRAUCHT).join(', ')}.`);
            return text(
                await w.liefern(s, {
                    knoten: zahl(args.task) ?? args.task,
                    ...mitProjekt(args),
                    ergebnis,
                    befund,
                    ...(fragen.length
                        ? {
                              fragen: fragen.map((f) => ({
                                  titel: f.title,
                                  ...(f.text == null ? {} : { text: f.text }),
                                  ...(f.ask === 'research' ? { recherche: true } : {}),
                              })),
                          }
                        : {}),
                    ...(level !== null ? { stufe: WORKER_STUFEN[level as string] } : {}),
                    ...(needs ? { braucht: needs.map((n) => WORKER_BRAUCHT[n as string]) } : {}),
                }),
                (d) => `K${d.knoten} handed in; it now ${STAND[d.status] ?? `is "${d.status}"`}. Get the next piece with fetch_work.`,
            );
        },
    },
    {
        name: 'extend_work',
        description: 'Keeps a piece you hold for longer. Call it when the work takes longer than the time given by fetch_work.',
        inputSchema: schema({ task: STUECK, project: PROJEKT }),
        tun: async (w, s, args) =>
            keineNummer(args) ??
            text(await w.verlaengern(s, zahl(args.task), projektAus(args)), (d) => `Yours until ${new Date(d.bis).toISOString()}.`),
    },
    {
        name: 'return_work',
        description: 'Gives a piece you hold back without a result, so that another worker can take it.',
        inputSchema: schema({ task: STUECK, project: PROJEKT }),
        tun: async (w, s, args) =>
            keineNummer(args) ??
            text(await w.zurueckgeben(s, zahl(args.task), projektAus(args)), (d) => `K${d.zurueckgegeben} given back.`),
    },
    {
        name: 'read_project',
        description:
            'Reads in the project, changes nothing. view: "overview" (default), "waiting" (what waits, see waiting_on), "tree" (with depth), ' +
            '"detail" (one entry with its whole text, needs task), "history". The answer is JSON with German field names ' +
            '(titel = title, kurz = summary, befund = report, bereich = area, aufgabe = task, frage = question, entscheidung = decision, modell = model that did it, stufe = lowest worker level 1 to 3, braucht = needs).',
        inputSchema: schema({
            view: { type: 'string', enum: Object.keys(ANSICHT) },
            project: PROJEKT,
            task: { type: 'integer', description: 'the number K… of an entry' },
            waiting_on: { type: 'string', enum: ['person', 'worker'] },
            depth: { type: 'integer' },
            ab: WEITER,
            vor: WEITER,
            am: WEITER,
            n: { type: 'integer', description: 'how many' },
        }),
        tun: async (w, s, args) => {
            const view = args.view ?? 'overview';
            if (typeof view !== 'string' || !Object.hasOwn(ANSICHT, view))
                return ungueltig(`view must be one of ${Object.keys(ANSICHT).join(', ')}.`);
            const anfrage: Record<string, unknown> = { ansicht: ANSICHT[view], ...mitProjekt(args) };
            if (args.waiting_on != null) anfrage.auf = args.waiting_on === 'person' ? 'mensch' : args.waiting_on;
            for (const [von, nach] of LESEFELDER) if (args[von] != null) anfrage[nach] = args[von];
            return text(await w.lesen(s, anfrage), (d) => alsProjekttext(JSON.stringify(d, null, 1)));
        },
    },
];

export class ProjektWorkerMcp {
    private readonly jeAdresse: Drossel;
    private readonly jeSchluessel: Drossel;

    constructor(private readonly host: ProjektPluginUmfeld) {
        const jetzt = (): number => host.now?.() ?? Date.now();
        this.jeAdresse = new Drossel(JE_ADRESSE, jetzt);
        this.jeSchluessel = new Drossel(JE_SCHLUESSEL, jetzt);
    }

    routen(): ProjektPluginRoute[] {
        // GET waere der Ereignis-Strom, DELETE das Sitzungsende: beides gibt es hier nicht.
        const nichtHier = async (): Promise<ProjektPluginAntwort> => ({
            ...rpcFehler(405, null, -32000, 'Method not allowed. Use POST.'),
            kopf: { allow: 'POST' },
        });
        return [
            { methode: 'POST', pfad: '/worker', anmeldung: 'frei', behandle: (a) => this.behandle(a) },
            { methode: 'GET', pfad: '/worker', anmeldung: 'frei', behandle: nichtHier },
            { methode: 'PUT', pfad: '/worker', anmeldung: 'frei', behandle: nichtHier },
            { methode: 'DELETE', pfad: '/worker', anmeldung: 'frei', behandle: nichtHier },
        ];
    }

    private async behandle(a: ProjektPluginAnfrage): Promise<ProjektPluginAntwort> {
        const worker = this.host.projekte?.worker;
        if (!worker) return rpcFehler(404, null, -32000, 'Workers are not available on this server.');
        if (!this.jeAdresse.nimm(a.quelle ?? '')) return zuViele();
        const schluessel = SCHLUESSEL_RX.exec(a.kopf('authorization') ?? '')?.[1];
        if (!schluessel) return ohneSchluessel(null);
        if (!this.jeSchluessel.nimm(createHash('sha256').update(schluessel).digest('hex'))) return zuViele();

        const nachricht = a.body as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown } | null;
        if (!objekt(nachricht) || nachricht.jsonrpc !== '2.0' || typeof nachricht.method !== 'string')
            return rpcFehler(400, null, -32600, 'One JSON-RPC 2.0 message is required.');
        const { id, method } = nachricht;
        const params = objekt(nachricht.params) ? nachricht.params : {};
        // Mitteilungen (initialized, cancelled) haben keine Nummer und bekommen keine Antwort.
        if (id === undefined) return { status: 202, json: null };
        if (typeof id !== 'string' && typeof id !== 'number') return rpcFehler(400, null, -32600, 'The id must be a string or a number.');

        if (method === 'tools/call') {
            const werkzeug = WERKZEUGE.find((w) => w.name === params.name);
            if (!werkzeug) return rpcFehler(200, id, -32602, 'Unknown tool.');
            const e = await werkzeug.tun(worker, schluessel, auspacken(params.arguments), a.signal);
            if (e === 'schluessel') return ohneSchluessel(id);
            return rpc(id, { content: [{ type: 'text', text: e.text }], ...(e.fehler ? { isError: true } : {}) });
        }
        // Ein billiger Lesezugriff prueft den Schluessel: wer entfernt ist, soll das schon beim Verbinden sehen.
        const da = await worker.projekte(schluessel);
        if (!da.ok && da.fehler === 'schluessel_ungueltig') return ohneSchluessel(id);
        switch (method) {
            case 'initialize':
                return rpc(id, {
                    protocolVersion: PROTOKOLLE.includes(params.protocolVersion as string) ? params.protocolVersion : PROTOKOLLE[0],
                    capabilities: { tools: {} },
                    serverInfo: { name: 'slopdogs-worker', version: '1' },
                    instructions:
                        'You are a worker. Fetch work with fetch_work, do it, hand it in with deliver_work, and repeat until there is ' +
                        'nothing left. If only a person can decide something, hand in "questions" instead of guessing.',
                });
            case 'ping':
                return rpc(id, {});
            case 'tools/list':
                return rpc(id, { tools: WERKZEUGE.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
            default:
                return rpcFehler(200, id, -32601, 'Method not found.');
        }
    }
}

function objekt(wert: unknown): wert is Record<string, unknown> {
    return typeof wert === 'object' && wert !== null && !Array.isArray(wert);
}

function rpc(id: string | number, result: unknown): ProjektPluginAntwort {
    return { status: 200, json: { jsonrpc: '2.0', id, result } };
}

function rpcFehler(status: number, id: string | number | null, code: number, message: string): ProjektPluginAntwort {
    return { status, json: { jsonrpc: '2.0', id, error: { code, message } } };
}

function ohneSchluessel(id: string | number | null): ProjektPluginAntwort {
    return rpcFehler(401, id, -32001, 'The worker key is missing or not valid (any more). Its owner can make a new one.');
}

function zuViele(): ProjektPluginAntwort {
    return { ...rpcFehler(429, null, -32000, 'Too many requests. Wait a minute.'), kopf: { 'retry-after': '60' } };
}
