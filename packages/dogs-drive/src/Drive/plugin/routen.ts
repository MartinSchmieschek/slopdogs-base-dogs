/**
 * =========================================================================
 *  ROUTEN — Dateien im eigenen Google Drive ueber REST, unter /api/dateien
 * =========================================================================
 *
 * Umgezogen aus dem Server (api/routes/DateienRouteHandler.ts, Teil 3) ins Plugin (Teil 7.8): gleiche Pfade, Methoden,
 * Status und JSON.
 *
 *   GET    /api/dateien                       Liste (mit oeffentlicher Adresse, wenn freigegeben)
 *   POST   /api/dateien/hochladen-adresse     Einmal-Adresse fuer den Upload (10 min, einmal)
 *   PUT    /api/dateien/hochladen/:token      roher Body als Strom, hoechstens 25 MB
 *   POST   /api/dateien/:id/freigabe          freigeben → oeffentliche Adresse
 *   DELETE /api/dateien/:id/freigabe          entziehen → Adresse sofort 404
 *   DELETE /api/dateien/:id                   in den Drive-Papierkorb, Freigabe faellt mit
 *
 * Was das Plugin vom Server erwartet (core `PluginRoute`):
 *   - `anmeldung: 'pflicht'`: ohne angemeldeten Nutzer antwortet der Server 401 (Login-Hinweis), bevor `behandle` laeuft;
 *     `nutzerId` ist dann ein echter Nutzer (Sitzung, OAuth oder Token, nicht der Super-User ohne Nutzer). Fehlt er
 *     trotzdem, antwortet das Plugin selbst 401.
 *   - Same-Origin-Schutz fuer ALLE Routen ausser dem Upload-PUT (auch GET: eine fremde Seite soll die Drive-Liste nicht
 *     mit der Session ausloesen) — 403 `cross_origin_refused` macht der Server.
 *   - Der Upload-PUT (`roh: true`, `anmeldung: 'frei'`): der Server parst den Body nicht (kein JSON-Parser), reicht ihn
 *     als `roh` (einmal lesbar) durch, setzt `nutzerId`, wenn die Anfrage angemeldet ist (sonst null — dann ist das
 *     Einmal-Token die Berechtigung), und leert ungelesenen Body vor einer fruehen Antwort (413/429/404), damit der
 *     Client sie sicher liest. `anfrage.signal` bricht ab, wenn der Client geht. Stehende Uploads bricht das Plugin nach
 *     30 s ohne Byte selbst ab (Leerlauf); eine Socket-Frist des Servers schadet nicht.
 *   - JSON-Koerper (`body`) fuer POST; `query.seite` fuer die Liste; `params.id` bzw. `params.token` aus dem Pfad.
 *   - Kopfzeilen aus `kopf` (z. B. `cache-control: no-store`, `retry-after`) setzt der Server unveraendert.
 * Nie ein Token in einer Antwort oder im Log.
 */

import { DateienDienst } from './dateienDienst';
import type { DrivePluginAnfrage, DrivePluginAntwort, DrivePluginHost, DrivePluginRoute } from './pluginTypen';

/** Kommt so lange kein Byte des Uploads an, wird er abgebrochen (stehende Verbindungen halten keinen Platz). */
export const UPLOAD_LEERLAUF_MS = 30_000;

const NO_STORE = { 'cache-control': 'no-store' } as const;

function antwort(status: number, json: unknown, kopf: Record<string, string> = {}): DrivePluginAntwort {
    return { status, json, kopf: { ...NO_STORE, ...kopf } };
}

export function dateienRouten(host: DrivePluginHost, dienst: DateienDienst, optionen: { leerlaufMs?: number } = {}): DrivePluginRoute[] {
    const leerlaufMs = optionen.leerlaufMs ?? UPLOAD_LEERLAUF_MS;

    /** Angemeldet, Fehler als DateiFehler-Antwort. */
    const mitNutzer = async (
        anfrage: DrivePluginAnfrage,
        tu: (userId: string) => Promise<DrivePluginAntwort>,
    ): Promise<DrivePluginAntwort> => {
        const userId = anfrage.nutzerId;
        if (!userId) return antwort(401, { error: 'login_required', error_description: 'Login required for your files.' });
        try {
            return await tu(userId);
        } catch (err) {
            const fehler = dienst.fehler(err);
            if (fehler.code === 'drive_fehler') host.log('warn', `[dateien] REST gescheitert (${fehler.code})`);
            return antwort(fehler.status, fehler.toJSON());
        }
    };

    const id = (anfrage: DrivePluginAnfrage): string => String(anfrage.params.id ?? '');

    return [
        {
            methode: 'GET',
            pfad: '',
            anmeldung: 'pflicht',
            behandle: (anfrage) =>
                mitNutzer(anfrage, async (u) => {
                    const seite = typeof anfrage.query.seite === 'string' && anfrage.query.seite ? anfrage.query.seite : null;
                    const kennel = typeof anfrage.query.kennel === 'string' && anfrage.query.kennel ? anfrage.query.kennel : null;
                    return antwort(200, { ok: true, ...(await dienst.liste(u, seite, kennel)) });
                }),
        },
        {
            methode: 'POST',
            pfad: '/hochladen-adresse',
            anmeldung: 'pflicht',
            behandle: (anfrage) =>
                mitNutzer(anfrage, async (u) => {
                    const body = (anfrage.body && typeof anfrage.body === 'object' ? anfrage.body : {}) as Record<string, unknown>;
                    const adresse = await dienst.hochladeAdresse(u, {
                        name: body.name,
                        ersetzeId: body.ersetzeId,
                        freigeben: body.freigeben,
                        kennel: body.kennel,
                    });
                    return antwort(200, { ok: true, ...adresse });
                }),
        },
        {
            methode: 'PUT',
            pfad: '/hochladen/:token',
            anmeldung: 'frei',
            roh: true,
            behandle: (anfrage) => hochladen(host, dienst, anfrage, leerlaufMs),
        },
        {
            methode: 'POST',
            pfad: '/:id/freigabe',
            anmeldung: 'pflicht',
            behandle: (anfrage) => mitNutzer(anfrage, async (u) => antwort(200, { ok: true, ...(await dienst.freigeben(u, id(anfrage))) })),
        },
        {
            methode: 'DELETE',
            pfad: '/:id/freigabe',
            anmeldung: 'pflicht',
            behandle: (anfrage) => mitNutzer(anfrage, async (u) => antwort(200, { ok: true, ...(await dienst.entziehen(u, id(anfrage))) })),
        },
        {
            methode: 'DELETE',
            pfad: '/:id',
            anmeldung: 'pflicht',
            behandle: (anfrage) =>
                mitNutzer(anfrage, async (u) => {
                    await dienst.loeschen(u, id(anfrage));
                    return antwort(200, { ok: true });
                }),
        },
    ];
}

/**
 * PUT mit Einmal-Token: erst einen Upload-Platz fuer den Besitzer des Tokens belegen (bei 429 bleibt das Token
 * gueltig), dann einloesen, Groesse pruefen, Body als Strom an Drive (resumable).
 */
async function hochladen(
    host: DrivePluginHost,
    dienst: DateienDienst,
    anfrage: DrivePluginAnfrage,
    leerlaufMs: number,
): Promise<DrivePluginAntwort> {
    const token = String(anfrage.params.token ?? '');
    const besitzer = dienst.tokens.besitzerVon(token);
    const frei = besitzer ? dienst.belegePlatz(besitzer) : null;
    if (besitzer && !frei) return antwort(429, DateienDienst.zuVieleUploads().toJSON(), { 'retry-after': '5' });
    try {
        const einloesung = dienst.tokens.einloesen(token, anfrage.nutzerId);
        if (!einloesung.ok) {
            return antwort(einloesung.grund === 'fremder_nutzer' ? 403 : 404, {
                error: einloesung.grund,
                error_description: 'Die Upload-Adresse gilt nicht (mehr) — bitte eine neue holen.',
            });
        }
        const laengeRoh = anfrage.kopf('content-length');
        const laenge = laengeRoh === undefined ? NaN : Number(laengeRoh);
        // Die Grenze des Besitzers (seine Einstellung, hoechstens die des Servers); der Strom zaehlt ohnehin mit.
        const max = await dienst.maxBytesFuer(einloesung.ziel.userId);
        if (Number.isFinite(laenge) && laenge > max) {
            return antwort(413, { error: 'zu_gross', error_description: `Hoechstens ${max} Bytes je Datei.` });
        }
        if (!anfrage.roh) return antwort(400, { error: 'ungueltig', error_description: 'Der Upload-Body fehlt.' });
        const mimeType = String(anfrage.kopf('content-type') ?? '') || 'application/octet-stream';
        const datei = await dienst.ladeHochStrom(
            einloesung.ziel,
            mimeType,
            mitLeerlauf(anfrage.roh, leerlaufMs, anfrage.signal),
            anfrage.signal,
        );
        return antwort(200, { ok: true, datei });
    } catch (err) {
        const fehler = dienst.fehler(err);
        if (fehler.code === 'drive_fehler' && !anfrage.signal.aborted) host.log('warn', `[dateien] Upload gescheitert (${fehler.code})`);
        return antwort(fehler.status, fehler.toJSON());
    } finally {
        frei?.();
    }
}

/** Ein Strom, der abbricht, wenn `ms` lang kein Teil kommt oder das Signal feuert (Fehler `upload_leerlauf` 408). */
export async function* mitLeerlauf(quelle: AsyncIterable<Uint8Array>, ms: number, signal?: AbortSignal): AsyncIterable<Uint8Array> {
    const it = quelle[Symbol.asyncIterator]();
    try {
        for (;;) {
            let uhr: ReturnType<typeof setTimeout> | undefined;
            let weg: (() => void) | undefined;
            const halt = new Promise<never>((_, reject) => {
                uhr = setTimeout(() => reject(leerlauf()), ms);
                weg = () => reject(leerlauf());
                if (signal?.aborted) weg();
                else signal?.addEventListener('abort', weg, { once: true });
            });
            halt.catch(() => undefined);
            let schritt: IteratorResult<Uint8Array>;
            try {
                schritt = await Promise.race([it.next(), halt]);
            } finally {
                clearTimeout(uhr);
                if (weg) signal?.removeEventListener('abort', weg);
            }
            if (schritt.done) return;
            yield schritt.value;
        }
    } finally {
        // Nicht abwarten: haengt der Strom (Leerlauf), wartete ein `return` eines Generators hinter dem offenen `next`.
        try {
            void Promise.resolve(it.return?.()).catch(() => undefined);
        } catch {
            // Freigeben ist best effort.
        }
    }
}

function leerlauf(): Error {
    return Object.assign(new Error('Der Upload kam zum Stillstand (oder brach ab) — nichts wurde gespeichert.'), {
        name: 'DriveFehler',
        code: 'upload_leerlauf',
        status: 408,
    });
}
