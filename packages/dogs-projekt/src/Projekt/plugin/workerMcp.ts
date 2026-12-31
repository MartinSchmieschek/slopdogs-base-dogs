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

import { createHash } from 'node:crypto';
import type {
    IPluginProjektWorker,
    ProjektPluginAnfrage,
    ProjektPluginAntwort,
    ProjektPluginHost,
    ProjektPluginRoute,
    ProjektWorkerErgebnis,
} from '../typen';
import { Drossel } from './drossel';
import { WORKER_BEFUND_MAX, WORKER_ERGEBNISSE, alsProjekttext, auftragAlsText } from './workerText';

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
    readonly tun: (worker: IPluginProjektWorker, schluessel: string, args: Args) => Promise<Antwort | 'schluessel'>;
}

const schema = (properties: Readonly<Record<string, unknown>> = {}, required: readonly string[] = []) => ({
    type: 'object',
    additionalProperties: false,
    properties,
    ...(required.length ? { required } : {}),
});

/** Ergebnis des Servers als Text; ein ungueltiger Schluessel ist kein Werkzeugfehler, sondern 401. */
function text<T>(e: ProjektWorkerErgebnis<T>, form: (daten: T) => string): Antwort | 'schluessel' {
    if (e.ok) return { text: form(e.daten) };
    return e.fehler === 'schluessel_ungueltig' ? 'schluessel' : { text: e.text, fehler: true };
}

/** Wohin die Aufgabe nach dem Abliefern geht. */
const STAND: Readonly<Record<string, string>> = {
    bereit: 'waits for a person to approve it',
    rueckfrage: 'waits for answers from a person',
    abnahme: 'waits for review and for a person to accept it',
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

const ungueltig = (text: string): Antwort => ({ text: `invalid: ${text}`, fehler: true });

const WERKZEUGE: readonly Werkzeug[] = [
    {
        name: 'fetch_work',
        description:
            'Fetches your next piece of work from the project: what to do, the way from the goal down to it, answered questions and earlier results. ' +
            'It is yours until the time given in the answer. If you already hold a piece, you get the same one again. One piece at a time.',
        inputSchema: schema(),
        tun: async (w, s) =>
            text(await w.naechste(s), (a) =>
                a ? auftragAlsText(a) : 'Nothing to do right now. Stop here; new work appears when people or other workers move on.',
            ),
    },
    {
        name: 'deliver_work',
        description:
            'Hands in the result of the piece you hold. Plan: "ready" or "questions". Build: "done", "questions" or "failed". ' +
            'Review: "ok" or "objection". A person approves and accepts, never you.',
        inputSchema: schema(
            {
                task: { type: 'integer', description: 'the number K… of the piece you hold' },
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
                    description: 'only with "questions": what only a person can answer',
                    items: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            title: { type: 'string', maxLength: 120, description: 'the question in one sentence' },
                            text: { type: 'string', maxLength: 2000, description: 'background, options, your suggestion' },
                        },
                        required: ['title'],
                    },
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
            const fragen = Array.isArray(args.questions) ? args.questions : [];
            if (!fragen.every((f) => objekt(f) && typeof f.title === 'string' && f.title.trim()))
                return ungueltig('every question needs a title.');
            return text(
                await w.liefern(s, {
                    knoten: args.task,
                    ergebnis,
                    befund,
                    ...(fragen.length
                        ? { fragen: fragen.map((f) => ({ titel: f.title, ...(f.text == null ? {} : { text: f.text }) })) }
                        : {}),
                }),
                (d) => `K${d.knoten} handed in; it now ${STAND[d.status] ?? `is "${d.status}"`}. Get the next piece with fetch_work.`,
            );
        },
    },
    {
        name: 'extend_work',
        description: 'Keeps the piece you hold for longer. Call it when the work takes longer than the time given by fetch_work.',
        inputSchema: schema(),
        tun: async (w, s) => text(await w.verlaengern(s), (d) => `Yours until ${new Date(d.bis).toISOString()}.`),
    },
    {
        name: 'return_work',
        description: 'Gives the piece you hold back without a result, so that another worker can take it.',
        inputSchema: schema(),
        tun: async (w, s) => text(await w.zurueckgeben(s), (d) => `K${d.zurueckgegeben} given back.`),
    },
    {
        name: 'read_project',
        description:
            'Reads in the project, changes nothing. view: "overview" (default), "waiting" (what waits, see waiting_on), "tree" (with depth), ' +
            '"detail" (one entry with its whole text, needs task), "history". The answer is JSON with German field names ' +
            '(titel = title, kurz = summary, befund = report, bereich = area, aufgabe = task, frage = question, entscheidung = decision).',
        inputSchema: schema({
            view: { type: 'string', enum: Object.keys(ANSICHT) },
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
            const anfrage: Record<string, unknown> = { ansicht: ANSICHT[view] };
            if (args.waiting_on != null) anfrage.auf = args.waiting_on === 'person' ? 'mensch' : args.waiting_on;
            for (const [von, nach] of LESEFELDER) if (args[von] != null) anfrage[nach] = args[von];
            return text(await w.lesen(s, anfrage), (d) => alsProjekttext(JSON.stringify(d, null, 1)));
        },
    },
];

export class ProjektWorkerMcp {
    private readonly jeAdresse: Drossel;
    private readonly jeSchluessel: Drossel;

    constructor(private readonly host: ProjektPluginHost) {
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
            const e = await werkzeug.tun(worker, schluessel, objekt(params.arguments) ? params.arguments : {});
            if (e === 'schluessel') return ohneSchluessel(id);
            return rpc(id, { content: [{ type: 'text', text: e.text }], ...(e.fehler ? { isError: true } : {}) });
        }
        // Ein billiger Lesezugriff prueft den Schluessel: wer entfernt ist, soll das schon beim Verbinden sehen.
        const da = await worker.lesen(schluessel, { ansicht: 'verlauf', n: 1 });
        if (!da.ok && da.fehler === 'schluessel_ungueltig') return ohneSchluessel(id);
        switch (method) {
            case 'initialize':
                return rpc(id, {
                    protocolVersion: PROTOKOLLE.includes(params.protocolVersion as string) ? params.protocolVersion : PROTOKOLLE[0],
                    capabilities: { tools: {} },
                    serverInfo: { name: 'slopdogs-worker', version: '1' },
                    instructions:
                        'You are a worker in one project. Fetch work with fetch_work, do it, hand it in with deliver_work, and repeat until there is ' +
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
    return rpcFehler(401, id, -32001, 'The worker key is missing or not valid (any more). The project owner can make a new one.');
}

function zuViele(): ProjektPluginAntwort {
    return { ...rpcFehler(429, null, -32000, 'Too many requests. Wait a minute.'), kopf: { 'retry-after': '60' } };
}
