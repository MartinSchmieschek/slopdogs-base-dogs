/**
 * =========================================================================
 *  WERKZEUGE — Projekte ueber MCP und Actions verwalten
 * =========================================================================
 *
 * Damit die KI eines Nutzers ein Projekt anlegt und mit seinen Kennels verbindet, ohne dass er dafuer auf die Webseite muss.
 * Jedes Werkzeug prueft nur die Form und ruft `host.projekte` mit dem angemeldeten Nutzer; Rollen, Rechte am Kennel und Grenzen
 * rechnet der Server wie bei den Routen. Bewusst nicht hier: Einstellungen (wer was darf), Loeschen und jede Bindung, die das
 * Projekt mit anderen teilt; das bleibt im Konto-Reiter. Antworten tragen keine Nutzer-IDs (`gebundenVon` entfaellt).
 */

import type { ProjektPluginUmfeld } from './plugin';
import type {
    IPluginProjekte,
    ProjektPluginWerkzeug,
    ProjektPluginWerkzeugErgebnis,
    ProjektSicht,
    ProjektVerwaltungsErgebnis,
} from '../typen';
import { BINDUNGSARTEN, bindungAus, kennelAus, titelAus, type Eingabe } from './eingabe';

const GRENZE_PID = 64;
/** Der Server lehnt damit jeden Kennel ab, der das Projekt weitergaebe (oeffentlich, fremd, geteilt, Lauscher). */
const NUR_EIGENER = { nurEigenerPrivater: true } as const;
const ARTEN = BINDUNGSARTEN.filter((art) => art !== 'lauscher');
const NUR_WEBSEITE = 'Settings (who may do what) and deleting a project are only on the website, account page, tab Projects.';
const PID = { type: 'string', description: 'project id from projekt_liste or projekt_anlegen' };
const TITEL = { type: 'string', description: 'title, 1 to 120 characters' };
const KENNEL = { type: 'string', description: 'kennel id' };

type Args = Readonly<Record<string, unknown>>;
type Tun = (projekte: IPluginProjekte, nutzerId: string, args: Args) => Promise<ProjektPluginWerkzeugErgebnis>;

export function projektWerkzeuge(host: ProjektPluginUmfeld): ProjektPluginWerkzeug[] {
    const werkzeug = (
        name: string,
        description: string,
        properties: Readonly<Record<string, unknown>>,
        required: readonly string[],
        tun: Tun,
    ): ProjektPluginWerkzeug => ({
        name,
        description,
        inputSchema: { type: 'object', additionalProperties: false, properties, ...(required.length ? { required } : {}) },
        behandle: async (args, aufrufer) => {
            if (!host.projekte) return fehler('nicht_verfuegbar', 'Projects are not available on this server.');
            if (!aufrufer.nutzerId)
                return fehler('no_identity', 'Projects belong to a signed-in user — sign in (OAuth or personal access token).');
            return tun(host.projekte, aufrufer.nutzerId, args);
        },
    });
    return [
        werkzeug(
            'projekt_liste',
            'Lists YOUR projects (owned, or shared with you as editor): pid, titel, rolle, bindungen (bound kennels), tot (dead bindings). ' +
                'With pid: that project with its bound kennels (kennel, kennelName, art, lebt, grund). Reads only the administration; ' +
                'the content (questions, tasks, decisions) comes from running a bound kennel with base:ProjektDog.',
            { pid: { ...PID, description: 'optional: show this project with its bound kennels' } },
            [],
            async (p, nutzer, args) => {
                if (args.pid === undefined) return ergebnis(await p.liste(nutzer), (projekte) => ({ projekte }));
                const pid = pidAus(args.pid);
                return pid.ok ? ergebnis(await p.sicht(nutzer, pid.wert), sichtKurz) : abgelehnt(pid);
            },
        ),
        werkzeug(
            'projekt_anlegen',
            'Creates a new, empty project of yours and returns its pid. Check projekt_liste first and do not create a second project for the same topic. ' +
                'Next: create a private kennel with base:ProjektDog first and base:BodyRetriever second, then projekt_binden. ' +
                NUR_WEBSEITE,
            { titel: TITEL },
            ['titel'],
            async (p, nutzer, args) => {
                const titel = titelAus(args);
                return titel.ok
                    ? ergebnis(await p.anlegen(nutzer, { titel: titel.wert }), (d) => ({ ...d, titel: titel.wert }))
                    : abgelehnt(titel);
            },
        ),
        werkzeug(
            'projekt_umbenennen',
            'Renames one of YOUR projects (owner only). Changes nothing else. ' + NUR_WEBSEITE,
            { pid: PID, titel: TITEL },
            ['pid', 'titel'],
            async (p, nutzer, args) => {
                const pid = pidAus(args.pid);
                if (!pid.ok) return abgelehnt(pid);
                const titel = titelAus(args);
                return titel.ok ? ergebnis(await p.aendern(nutzer, pid.wert, { titel: titel.wert }), sichtKurz) : abgelehnt(titel);
            },
        ),
        werkzeug(
            'projekt_binden',
            "Binds the user's own private, unshared kennel to a project, so its runs read and write that project. " +
                'art: voll (default: read and write), lesen (read only), gemini (like voll, for the voice kennel), eingang (feed-in only). ' +
                'The kennel needs base:ProjektDog. erneuern:true renews a dead binding of this kennel (art stays) instead of adding one. ' +
                'Refused: public or run-only kennels, kennels of others, kennels shared with anyone, and listeners; that would share the project, so the user does it on the website, account page, tab Projects.',
            {
                pid: PID,
                kennel: { type: 'string', description: 'kennel id; own, private, shared with nobody' },
                art: { type: 'string', enum: ARTEN, description: 'kind of binding, default voll' },
                erneuern: { type: 'boolean', description: 'optional: renew the dead binding of this kennel' },
            },
            ['pid', 'kennel'],
            async (p, nutzer, args) => {
                const pid = pidAus(args.pid);
                if (!pid.ok) return abgelehnt(pid);
                if (args.erneuern === true) {
                    const kennel = kennelAus(args.kennel);
                    return kennel.ok
                        ? ergebnis(await p.neuBinden(nutzer, pid.wert, kennel.wert, NUR_EIGENER), sichtKurz)
                        : abgelehnt(kennel);
                }
                const bindung = bindungAus({ kennel: args.kennel, art: args.art ?? 'voll' });
                return bindung.ok
                    ? ergebnis(await p.binden(nutzer, pid.wert, { ...bindung.wert, ...NUR_EIGENER }), sichtKurz)
                    : abgelehnt(bindung);
            },
        ),
        werkzeug(
            'projekt_loesen',
            'Removes the binding between a kennel and a project. Kennel and project content stay; the kennel no longer reads or writes the project. Can be bound again with projekt_binden.',
            { pid: PID, kennel: KENNEL },
            ['pid', 'kennel'],
            async (p, nutzer, args) => {
                const pid = pidAus(args.pid);
                if (!pid.ok) return abgelehnt(pid);
                const kennel = kennelAus(args.kennel);
                return kennel.ok ? ergebnis(await p.loesen(nutzer, pid.wert, kennel.wert), sichtKurz) : abgelehnt(kennel);
            },
        ),
    ];
}

function fehler(code: string, text: string): ProjektPluginWerkzeugErgebnis {
    return { ok: false, fehler: `${code}: ${text}` };
}

function abgelehnt(e: Extract<Eingabe<never>, { ok: false }>): ProjektPluginWerkzeugErgebnis {
    const json = e.antwort.json as { fehler: string; text: string };
    return fehler(json.fehler, json.text);
}

function ergebnis<T>(e: ProjektVerwaltungsErgebnis<T>, form: (daten: T) => unknown): ProjektPluginWerkzeugErgebnis {
    return e.ok ? { ok: true, daten: form(e.daten) } : fehler(e.fehler, e.text);
}

function pidAus(wert: unknown): Eingabe<string> {
    if (typeof wert === 'string' && wert.trim() && wert.length <= GRENZE_PID) return { ok: true, wert: wert.trim() };
    return { ok: false, antwort: { status: 400, json: { fehler: 'ungueltig', text: 'A project id (pid) is required.' } } };
}

/** Die Sicht ohne Einstellungen und ohne Nutzer-IDs. */
function sichtKurz(s: ProjektSicht): unknown {
    return {
        pid: s.pid,
        titel: s.titel,
        rolle: s.rolle,
        bindungen: s.bindungen.map((b) => ({
            kennel: b.kennel,
            kennelName: b.kennelName,
            art: b.art,
            ...(b.arten ? { arten: b.arten } : {}),
            lebt: b.lebt,
            grund: b.grund,
        })),
    };
}
