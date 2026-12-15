/**
 * =========================================================================
 *  WERKZEUGE — dateien_liste, dateien_ablegen, dateien_hochladen_adresse, dateien_freigeben, dateien_loeschen
 * =========================================================================
 *
 * Umgezogen aus dem Server (mcp/tools/dateien.ts, Teil 4) ins Plugin (Teil 7.8): gleiche Namen, Schemas und Texte. Neu
 * ist nur die oeffentliche Adresse: `https://…/k/datei?datei=<id>` (System-Kennel `datei`) — die einzige Form (0.4.0).
 *
 * Every call runs as the signed-in MCP user with THEIR OWN Google connection (scope drive.file, folder "SlopDogs");
 * there is no fallback to anyone else's connection. REST mirrors these tools (routen.ts) through the same DateienDienst —
 * one rule set, two doors. No tool ever returns a token. When the connection probably expires within 24 h, every
 * successful answer carries `verbindungHinweis`.
 */

import { base64Bytes } from '../dateiAusgabe';
import { DateiFehler, type DateienDienst } from './dateienDienst';
import type { DrivePluginHost, DrivePluginWerkzeug, DrivePluginWerkzeugErgebnis } from './pluginTypen';

const VERBINDEN_HINWEIS =
    'Open the connect link in a browser where you are signed in to SlopDogs, approve Google Drive access (drive.file), then retry. ' +
    'In Google’s test mode the connection expires after 7 days and must be reconnected.';

/** What stays and what needs the connection — the same sentence in every tool description. */
const OEFFENTLICH_BLEIBT =
    'Shared (public) files stay reachable at their public address (https://…/k/datei?datei=<id>) even when your Google connection expires; ' +
    'uploading, deleting and sharing/unsharing still need the connection.';

const KENNEL_ARG_LISTE = {
    type: 'string',
    description: "optional: kennel id — only the files in that kennel's folder SlopDogs/<kennel> of YOUR Drive (the kennel folder)",
};
const KENNEL_ARG_ABLEGEN = {
    type: 'string',
    description:
        "optional: kennel id of a kennel YOU own — the file goes into its kennel folder SlopDogs/<kennel>. In that kennel's runs the Drive dog " +
        'reads this folder (bereich=kennel), also for its editors (read-only, only this folder). Kennel runs never overwrite files you put there.',
};
const DATEI_ARG = { type: 'string', description: 'Drive file id from dateien_liste (field id) — not the public datei id' };

/** Base64 (also base64url, whitespace tolerated) → bytes; null when it is not base64. */
export function decodeBase64(raw: unknown): Uint8Array | null {
    return typeof raw === 'string' ? base64Bytes(raw) : null;
}

/** The signed-in user and the service, or a tool error; DateiFehler become `code: message` with the connect link. */
async function alsWerkzeug(
    host: DrivePluginHost,
    dienst: DateienDienst,
    nutzerId: string | null,
    tu: (userId: string) => Promise<unknown>,
): Promise<DrivePluginWerkzeugErgebnis> {
    if (!nutzerId)
        return { ok: false, fehler: 'no_identity: Files belong to a signed-in user — sign in (OAuth or personal access token).' };
    try {
        const ergebnis = await tu(nutzerId);
        const ablauf = await dienst.ablaufHinweis(nutzerId);
        if (ablauf && ergebnis && typeof ergebnis === 'object' && !Array.isArray(ergebnis)) {
            return {
                ok: true,
                daten: {
                    ...(ergebnis as Record<string, unknown>),
                    verbindungHinweis:
                        `Your Google connection probably expires at ${ablauf.laeuftVoraussichtlichAb} (estimate: Google’s test mode lets connections expire). ` +
                        `Reconnect before then: ${ablauf.verbindenUrl} — ${OEFFENTLICH_BLEIBT}`,
                },
            };
        }
        return { ok: true, daten: ergebnis };
    } catch (err) {
        const fehler = dienst.fehler(err);
        if (fehler.code === 'drive_fehler') host.log('warn', `[dateien] Werkzeug gescheitert (${fehler.code})`);
        if (fehler.verbindenPfad) {
            const url = host.basis() + fehler.verbindenPfad;
            return { ok: false, fehler: `${fehler.code}: ${fehler.message} Connect: ${url} — ${VERBINDEN_HINWEIS}` };
        }
        return { ok: false, fehler: `${fehler.code}: ${fehler.message}` };
    }
}

export function dateienWerkzeuge(host: DrivePluginHost, dienst: DateienDienst): DrivePluginWerkzeug[] {
    return [
        {
            name: 'dateien_liste',
            description:
                'Lists YOUR files in the folder "SlopDogs" of your own Google Drive (scope drive.file: SlopDogs only sees files it created), newest first: ' +
                'id (Drive id), name, mimeType, groesse (bytes), geaendert, and oeffentlich (the public https://…/k/datei?datei=<id> address if shared, else null). ' +
                'Paged: pass naechsteSeite as seite. Needs your own Google connection; without one (or expired) the error carries the connect link. ' +
                OEFFENTLICH_BLEIBT,
            inputSchema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    seite: { type: 'string', description: 'naechsteSeite of the previous answer' },
                    kennel: KENNEL_ARG_LISTE,
                },
            },
            behandle: (args, aufrufer) =>
                alsWerkzeug(host, dienst, aufrufer.nutzerId, async (u) => ({
                    ok: true,
                    ...(await dienst.liste(
                        u,
                        typeof args.seite === 'string' ? args.seite : null,
                        typeof args.kennel === 'string' && args.kennel ? args.kennel : null,
                    )),
                })),
        },
        {
            name: 'dateien_ablegen',
            description:
                'Stores a file in YOUR Google Drive folder "SlopDogs" from base64 content — up to 3 MB decoded (the JSON limit is 5 MB; for larger files use dateien_hochladen_adresse, max 25 MB). ' +
                'name (1-255 chars), mimeType (e.g. image/png; default application/octet-stream), optional ersetzeId (Drive id of one of your files: replaces its content, ' +
                'its public address stays) and freigeben:true (upload as public: shares at once, also in Drive itself as "anyone with the link"; the answer then carries ' +
                'oeffentlich = https://…/k/datei?datei=<id>, usable as <img src>/<audio>/model URL on kennel pages, also for anonymous visitors). ' +
                'Writes only with your own connection; kennel runs write only through DriveAblageRetriever into SlopDogs/<kennel> when you allow it on your connection. ' +
                OEFFENTLICH_BLEIBT,
            inputSchema: {
                type: 'object',
                required: ['name', 'inhaltBase64'],
                additionalProperties: false,
                properties: {
                    name: { type: 'string', description: 'file name shown in Drive and in downloads' },
                    mimeType: { type: 'string', description: 'content type, e.g. image/png, text/plain, audio/mpeg' },
                    inhaltBase64: { type: 'string', description: 'the file content, base64 (max 3 MB decoded)' },
                    ersetzeId: { type: 'string', description: 'optional: Drive id of your file whose content is replaced' },
                    freigeben: {
                        type: 'boolean',
                        description: 'optional: upload as public — share right away (stays reachable without your connection)',
                    },
                    kennel: KENNEL_ARG_ABLEGEN,
                },
            },
            behandle: (args, aufrufer) =>
                alsWerkzeug(host, dienst, aufrufer.nutzerId, async (u) => {
                    const inhalt = decodeBase64(args.inhaltBase64);
                    if (!inhalt) throw new DateiFehler('ungueltig', 'inhaltBase64 is not base64.', 400);
                    const datei = await dienst.ablegen(
                        u,
                        {
                            name: String(args.name ?? ''),
                            mimeType: typeof args.mimeType === 'string' ? args.mimeType : '',
                            ...(typeof args.ersetzeId === 'string' && args.ersetzeId ? { ersetzeId: args.ersetzeId } : {}),
                            freigeben: args.freigeben === true,
                            ...(typeof args.kennel === 'string' && args.kennel ? { kennel: args.kennel } : {}),
                        },
                        inhalt,
                    );
                    return { ok: true, datei };
                }),
        },
        {
            name: 'dateien_hochladen_adresse',
            description:
                'Returns a one-time upload address for a larger file (up to 25 MB) into YOUR Drive folder "SlopDogs": PUT the raw bytes to uploadUrl with the file’s Content-Type ' +
                '(e.g. `curl -T bild.png -H "Content-Type: image/png" <uploadUrl>`). Valid 10 minutes, once, bound to you and to name (and ersetzeId if given); ' +
                'the token in the address is the permission, keep it private. freigeben:true uploads as public: the file is shared after the upload (also in Drive itself). ' +
                'Over 25 MB the upload is refused (413) and nothing stays in Drive. ' +
                OEFFENTLICH_BLEIBT,
            inputSchema: {
                type: 'object',
                required: ['name'],
                additionalProperties: false,
                properties: {
                    name: { type: 'string', description: 'file name' },
                    ersetzeId: { type: 'string', description: 'optional: Drive id of your file whose content is replaced' },
                    freigeben: { type: 'boolean', description: 'optional: upload as public — share right after the upload' },
                    kennel: KENNEL_ARG_ABLEGEN,
                },
            },
            behandle: (args, aufrufer) =>
                alsWerkzeug(host, dienst, aufrufer.nutzerId, async (u) => ({
                    ok: true,
                    ...(await dienst.hochladeAdresse(u, {
                        name: args.name,
                        ersetzeId: args.ersetzeId,
                        freigeben: args.freigeben,
                        kennel: args.kennel,
                    })),
                })),
        },
        {
            name: 'dateien_freigeben',
            description:
                'Shares (an:true) or unshares (an:false) one of YOUR files. Shared: anyone can load it at oeffentlich = https://…/k/datei?datei=<random id> without login ' +
                '(images, audio, video and text inline; PDF, HTML, SVG, scripts and unknown types only as download). Each load is a run of the system kennel "datei" ' +
                'and counts against the caller’s run quota. Sharing also sets "anyone with the link" on the file in your Drive, so the address serves it without your ' +
                'Google connection; unsharing removes that again and the address answers 404 at once. SlopDogs does not track changes made directly in Drive: a file ' +
                'in the Drive trash stays reachable until Google deletes it for good (up to 30 days). If Drive refuses either step, nothing changes and the error says so. ' +
                'The public id is random, never the Drive id. ' +
                OEFFENTLICH_BLEIBT,
            inputSchema: {
                type: 'object',
                required: ['datei', 'an'],
                additionalProperties: false,
                properties: { datei: DATEI_ARG, an: { type: 'boolean', description: 'true = share, false = unshare' } },
            },
            behandle: (args, aufrufer) =>
                alsWerkzeug(host, dienst, aufrufer.nutzerId, async (u) =>
                    args.an === true
                        ? { ok: true, ...(await dienst.freigeben(u, String(args.datei ?? ''))) }
                        : { ok: true, ...(await dienst.entziehen(u, String(args.datei ?? ''))) },
                ),
        },
        {
            name: 'dateien_loeschen',
            description:
                'Deletes one of YOUR files: removes its public address and the Drive sharing, then moves it to the trash of your Google Drive (restorable there for 30 days). ' +
                'Unknown ids and files of others answer the same: nicht_gefunden.',
            inputSchema: {
                type: 'object',
                required: ['datei'],
                additionalProperties: false,
                properties: { datei: DATEI_ARG },
            },
            behandle: (args, aufrufer) =>
                alsWerkzeug(host, dienst, aufrufer.nutzerId, async (u) => {
                    await dienst.loeschen(u, String(args.datei ?? ''));
                    return { ok: true };
                }),
        },
    ];
}
