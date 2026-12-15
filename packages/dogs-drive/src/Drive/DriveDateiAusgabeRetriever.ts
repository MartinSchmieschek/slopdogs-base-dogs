/**
 * =========================================================================
 *  DRIVE DATEI-AUSGABE RETRIEVER — liefert eine Datei statt Text (Teil 7)
 * =========================================================================
 *
 * Lead des System-Kennels `datei` (`/k/datei?datei=<publicId>` oder `/k/datei?link=<Drive-Link>`). Liest genau einen
 * der beiden Werte roh aus der Query (`kontext.rohParameter`, core 0.3.7) — nie andere Parameter, keine Pacts.
 *
 *   - `datei`: eine Freigabe aus der Tabelle des Servers (`kontext.freigabe`). Oeffentlich in Drive („Jeder mit dem
 *     Link“) → eine Quelle, die ohne Verbindung von Google laedt (auch Bereiche, 206). Typ und Name aus der Tabelle,
 *     keine Laenge und kein ETag aus der Tabelle (der Inhalt kann sich in Drive aendern; den ETag nimmt der Server aus
 *     Googles Antwort). Altbestand (noch nicht oeffentlich): nur der Besitzer selbst laedt die Datei ueber seine eigene
 *     Verbindung, als Strom (nie ganz im Speicher); alle anderen bekommen 503 `nicht_oeffentlich`.
 *   - `link`: ein Freigabe-Link von Google Drive (`driveIdAusLink`). Geladen wird NUR ueber den oeffentlichen Weg — nie
 *     ueber eine Verbindung, auch nicht ueber die des Ausfuehrenden. Name und Typ kommen von Google; HTML statt der
 *     Datei ist ein Fehlschlag.
 *
 * Fehler als `DateiAusgabeFehler` (Status 400/404/413/416/502/503), nie mit Drive-ID. Die Drive-ID steht nie im
 * Ergebnis (Name, Typ, Groesse, Quelle).
 */

import { Dog, type IHuntingDog } from '@martinschmieschek/slopdogs-core';
import { DriveClient } from './DriveClient';
import { DriveFehler, type OeffentlichFetch } from './driveTypes';
import {
    DATEI_AUSGABE_MAX_BYTES,
    DateiAusgabeFehler,
    OEFFENTLICHE_ID_RX,
    oeffentlichFetch,
    type DriveDateiAusgabe,
    type DriveDateiAusgabeDeklaration,
    type DriveDateiQuelle,
} from './dateiAusgabe';
import { driveIdAusLink } from './driveLink';
import type { DriveGoogleAnmeldung, DriveLaufFreigabe, DriveLaufKontext } from './laufKontext';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DogClass = new (...args: any[]) => IHuntingDog<unknown>;

export interface DateiAusgabeOptionen {
    /** `fetch` fuer den oeffentlichen Weg (Tests: die Attrappe); Standard: das des Plugin-Hosts bzw. das globale. */
    fetch?: OeffentlichFetch;
    /** Frist bis zu den Kopfzeilen beim ersten Abruf eines Links (Tests). */
    kopfFristMs?: number;
    /** Gesamtfrist des Altbestand-Ladens (Tests); Standard `DriveDateiAusgabeRetriever.ALTBESTAND_FRIST_MS`. */
    altbestandFristMs?: number;
}

export class DriveDateiAusgabeRetriever extends Dog<DriveDateiAusgabe> {
    /**
     * Frist fuer den Altbestand im Lauf bis zu den Kopfzeilen des Inhalts (Metadaten und Antwort): 60 s. Danach 503
     * `nicht_erreichbar` — eine haengende Verbindung haelt den Lauf-Platz nicht unbegrenzt. Den Rumpf stroemt der Server
     * mit seinen eigenen Grenzen (Leerlauf, Gesamtfrist, 25 MB) aus; er liegt nie ganz im Speicher (0.4.0).
     */
    static readonly ALTBESTAND_FRIST_MS = 60_000;

    /**
     * Die Verbindung braucht der Dog nur in einem Fall: der Besitzer laedt seine eigene, in Drive noch nicht oeffentliche
     * Freigabe. Oeffentliche Dateien und Drive-Links laden ohne Verbindung.
     */
    static readonly anmeldung: readonly DriveGoogleAnmeldung[] = [
        {
            art: 'google',
            rechte: ['drive.file'],
            wozu: 'Eigene freigegebene Dateien, die in Drive noch nicht oeffentlich sind, als Besitzer laden (oeffentliche Dateien und Drive-Links laden ohne Verbindung).',
        },
    ];

    /** Ausgabetyp „Datei“ (core 0.3.7, `ausgabeVon`): fuer die API-Doku je Kennel. */
    static readonly ausgabe: DriveDateiAusgabeDeklaration = {
        art: 'datei',
        typen: [],
        bereiche: true,
        eingaben: [
            {
                name: 'datei',
                beschreibung: 'Public id of a file shared from SlopDogs (dateien_freigeben / dateien_liste field oeffentlich).',
                muster: '^[A-Za-z0-9_-]{22}$',
                beispiel: 'AbCdEfGhIjKlMnOpQrStUv',
            },
            {
                name: 'link',
                beschreibung:
                    'A Google Drive file link shared as "anyone with the link": drive.google.com/file/d/<id>/…, …/open?id=<id>, …/uc?id=<id>, drive.usercontent.google.com/download?id=<id>. Folders and Google Docs/Sheets/Slides are not supported.',
                beispiel: 'https://drive.google.com/file/d/<id>/view',
            },
        ],
    };

    static readonly mcpGuidance: string =
        'DriveDateiAusgabeRetriever is the lead of the system kennel "datei": it returns a FILE, not JSON. ' +
        '/k/datei?datei=<public id> serves a file shared from SlopDogs (dateien_freigeben, field oeffentlich); /k/datei?link=<Google Drive link> serves any Drive file shared as ' +
        '"anyone with the link" (drive.google.com/file/d/<id>/…, /open?id=, /uc?id=, drive.usercontent.google.com/download?id=; no folders, no Google Docs/Sheets/Slides). ' +
        'Give exactly one of datei or link. Usable directly as <img src>, <audio>, <video>, fetch() or model URL; supports Range (206). Every load is a kennel run and counts ' +
        'against the caller’s quota. Max 25 MB. Images, audio, video and text are shown inline, everything else is a download (sandboxed, nosniff). ' +
        'The file output type is open to every dog: a lead dog returns { art: "datei", name, mimeType, inhalt } instead of text. Sandbox dogs return bytes or text only, ' +
        'max 8 MiB, e.g. `return { art: "datei", name: "x.csv", mimeType: "text/csv", inhalt: text }` (or a Uint8Array for PNG/STL). ' +
        'The server checks the type against its allow-list; unknown types go out as application/octet-stream download.';

    private kontext?: DriveLaufKontext;

    /** core 0.3.4+ ruft das je Lauf (ILaufKontextEmpfaenger). */
    setLaufKontext(kontext: DriveLaufKontext): void {
        this.kontext = kontext;
    }

    /** Das fetch fuer den oeffentlichen Weg (Tests ueberschreiben es in einer Unterklasse). */
    protected oeffentlichFetch(): OeffentlichFetch {
        return oeffentlichFetch();
    }

    get name(): string {
        return DriveDateiAusgabeRetriever.name;
    }
    get description(): string {
        return (
            'Returns a file (not JSON): ?datei=<public id> for a file shared from SlopDogs, or ?link=<Google Drive link> for a Drive file shared as "anyone with the link". ' +
            'Public files load without any connection; ranges (206) work. Lead of the system kennel "datei".'
        );
    }
    get icon(): string | undefined {
        return '📄';
    }
    get required(): DogClass[] {
        return [];
    }
    get optional(): DogClass[] {
        return [];
    }

    protected yieldCollectorFactory = async (): Promise<DriveDateiAusgabe> =>
        liefereDatei(this.kontext, { fetch: this.oeffentlichFetch() });
}

/** Die Ausgabe ohne Dog-Huelle (Tests). Wirft `DateiAusgabeFehler`. */
export async function liefereDatei(kontext: DriveLaufKontext | undefined, optionen: DateiAusgabeOptionen = {}): Promise<DriveDateiAusgabe> {
    if (!kontext || typeof kontext.rohParameter !== 'function') {
        throw new DateiAusgabeFehler('kein_kontext', 'This server gives file dogs no run context (core before 0.3.7).', 503);
    }
    const datei = wert(kontext.rohParameter('datei'));
    const link = wert(kontext.rohParameter('link'));
    if ((datei === null) === (link === null)) {
        throw new DateiAusgabeFehler('eingabe_ungueltig', 'Give exactly one of ?datei=<public id> or ?link=<Google Drive link>.', 400);
    }
    const f = optionen.fetch ?? oeffentlichFetch();
    if (datei !== null) return ausFreigabe(kontext, datei, f, optionen.altbestandFristMs ?? DriveDateiAusgabeRetriever.ALTBESTAND_FRIST_MS);
    const driveId = driveIdAusLink(link);
    // Teil 8: steht die Datei in der Freigabe-Tabelle, zaehlt der Abruf gegen die Grenzen ihres Besitzers (Server).
    await kontext.driveDateiMelden?.(driveId);
    return ausLink(driveId, f, optionen.kopfFristMs);
}

function wert(roh: string | null | undefined): string | null {
    return typeof roh === 'string' && roh.trim() !== '' ? roh.trim() : null;
}

// ------------------------------------------------------------------ datei=<publicId>

async function ausFreigabe(kontext: DriveLaufKontext, publicId: string, f: OeffentlichFetch, fristMs: number): Promise<DriveDateiAusgabe> {
    if (!OEFFENTLICHE_ID_RX.test(publicId)) {
        throw new DateiAusgabeFehler('datei_ungueltig', 'datei must be the 22-character public id of a shared file.', 400);
    }
    if (typeof kontext.freigabe !== 'function') {
        throw new DateiAusgabeFehler('kein_kontext', 'This server gives file dogs no share table (core before 0.3.7).', 503);
    }
    const zeile = await kontext.freigabe(publicId);
    if (!zeile) throw new DateiAusgabeFehler('nicht_gefunden', 'No shared file with this id.', 404);
    if (zeile.oeffentlich) return oeffentlicheFreigabe(zeile, f);
    return altbestand(kontext, zeile, fristMs);
}

/** Eine in Drive oeffentliche Freigabe: eine Quelle, die erst beim Ausliefern (auch einen Bereich) laedt. */
function oeffentlicheFreigabe(zeile: DriveLaufFreigabe, f: OeffentlichFetch): DriveDateiAusgabe {
    const driveId = zeile.driveFileId;
    const quelle: DriveDateiQuelle = {
        async lade(range, signal) {
            try {
                const res = await DriveClient.ladeOeffentlich(driveId, f, {
                    ...(range ? { range } : {}),
                    signal,
                    erwarteterTyp: zeile.mimeType,
                });
                return await pruefeGroesse(res);
            } catch (err) {
                throw alsAusgabeFehler(err, 'datei');
            }
        },
    };
    return { art: 'datei', name: zeile.name, mimeType: zeile.mimeType, inhalt: quelle };
}

/**
 * Altbestand (noch nicht oeffentlich in Drive): nur der Besitzer laedt die Datei — ueber seine eigene Verbindung, ganz
 * (ohne Bereich), hoechstens 25 MB. Alle anderen (auch anonym) bekommen 503, ohne dass eine Verbindung angefragt wird.
 *
 * 0.4.0 (OOM, 15.12.): die Datei wird nie mehr ganz in den Speicher gelesen. Im Lauf holt der Dog Metadaten und die
 * Kopfzeilen des Inhalts (beides unter der Gesamtfrist `fristMs`, der Lauf haelt seinen Platz nur so lange) und gibt den
 * Rumpf als Strom weiter; der Server stroemt ihn mit Gegendruck aus und bricht nach 25 MB ab. Der schon begonnene Abruf
 * gehoert zum Lauf; nach dessen Ende macht die Verbindung keinen neuen. Ein nicht ausgelieferter Strom wird verworfen.
 */
async function altbestand(kontext: DriveLaufKontext, zeile: DriveLaufFreigabe, fristMs: number): Promise<DriveDateiAusgabe> {
    const nichtOeffentlich = () =>
        new DateiAusgabeFehler(
            'nicht_oeffentlich',
            'This shared file is not public in Google Drive yet; only its owner can load it until then. Try again later.',
            503,
        );
    if (kontext.anonym || kontext.nutzerId === null || kontext.nutzerId !== zeile.besitzerId) throw nichtOeffentlich();
    let verbindung;
    try {
        verbindung = await kontext.verbindung('google');
    } catch {
        verbindung = null;
    }
    if (!verbindung) throw nichtOeffentlich();
    const v = verbindung;
    const client = new DriveClient((url, init) => v.fetch(url, init));
    // Die Frist gilt bis zu den Kopfzeilen; danach traegt der Server die Grenzen des Stroms (Leerlauf, Gesamtfrist).
    const frist = new AbortController();
    const uhr = setTimeout(() => frist.abort(), fristMs);
    const kopfFrist = frist.signal;
    try {
        const meta = await client.metadaten(zeile.driveFileId, kopfFrist);
        if (meta.groesse === null || meta.groesse > DATEI_AUSGABE_MAX_BYTES) throw zuGross();
        // Die Uhr wird nach den Kopfzeilen geloescht (finally): das Signal bricht danach den Rumpf nicht mehr ab.
        const res = await client.inhalt(zeile.driveFileId, { signal: kopfFrist });
        const groesse = zahl(res.headers.get('content-length'));
        if ((groesse !== null && groesse > DATEI_AUSGABE_MAX_BYTES) || !res.body) {
            await res.body?.cancel().catch(() => undefined);
            if (!res.body)
                throw new DateiAusgabeFehler('nicht_erreichbar', 'Google Drive did not deliver the file right now — try again later.', 503);
            throw zuGross();
        }
        return {
            art: 'datei',
            name: zeile.name,
            mimeType: zeile.mimeType,
            groesse: groesse ?? meta.groesse,
            inhalt: res.body as ReadableStream<Uint8Array>,
        };
    } catch (err) {
        if (kopfFrist.aborted)
            throw new DateiAusgabeFehler('nicht_erreichbar', 'Google Drive did not deliver the file in time — try again later.', 503);
        if (err instanceof DateiAusgabeFehler) throw err;
        if (err instanceof DriveFehler && err.code === 'nicht_gefunden')
            throw new DateiAusgabeFehler('nicht_gefunden', 'The file is no longer in Google Drive.', 404);
        if (err instanceof DriveFehler && err.code === 'zu_gross') throw zuGross();
        throw new DateiAusgabeFehler('nicht_erreichbar', 'Google Drive is not reachable right now — try again later.', 503);
    } finally {
        clearTimeout(uhr);
    }
}

// ------------------------------------------------------------------ link=<Drive-Link>

/**
 * Ein Drive-Link, nur ueber den oeffentlichen Weg und erst beim Ausliefern (Review B2): der Lauf laedt nichts, sein Platz
 * ist frei, bevor Google antwortet. Name und Typ kommen mit der Antwort (`kopfAusQuelle`; der Server bereinigt den Namen
 * und prueft den Typ gegen seine Positivliste). HTML statt Datei ist ein Fehlschlag der Quelle (502), nie eine Auslieferung.
 */
function ausLink(driveId: string, f: OeffentlichFetch, kopfFristMs?: number): DriveDateiAusgabe {
    const quelle: DriveDateiQuelle = {
        async lade(range, signal) {
            try {
                return await pruefeGroesse(
                    await DriveClient.ladeOeffentlich(driveId, f, {
                        ...(range ? { range } : {}),
                        signal,
                        ...(kopfFristMs ? { kopfFristMs } : {}),
                    }),
                );
            } catch (err) {
                throw alsAusgabeFehler(err, 'link');
            }
        },
    };
    // Vorgabe, falls Google keinen Namen/Typ schickt — nie die Drive-ID.
    return { art: 'datei', name: 'datei', mimeType: 'application/octet-stream', kopfAusQuelle: true, inhalt: quelle };
}

// ------------------------------------------------------------------ Hilfen

/** Mehr als 25 MB laut Content-Length (200) bzw. Gesamtgroesse (206): Body abbrechen, 413. */
async function pruefeGroesse(res: Response): Promise<Response> {
    const gesamt = /\/(\d{1,15})$/.exec(res.headers.get('content-range') ?? '')?.[1];
    const groesse = res.status === 206 && gesamt ? Number(gesamt) : zahl(res.headers.get('content-length'));
    if (groesse !== null && groesse > DATEI_AUSGABE_MAX_BYTES) {
        await res.body?.cancel().catch(() => undefined);
        throw zuGross();
    }
    return res;
}

function zuGross(): DateiAusgabeFehler {
    return new DateiAusgabeFehler('zu_gross', `The file is larger than ${DATEI_AUSGABE_MAX_BYTES} bytes.`, 413);
}

/** Ein Fehler des oeffentlichen Wegs als DateiAusgabeFehler — eigene Texte, nie die Drive-ID. */
export function alsAusgabeFehler(err: unknown, weg: 'datei' | 'link'): DateiAusgabeFehler {
    if (err instanceof DateiAusgabeFehler) return err;
    const code = err instanceof DriveFehler ? err.code : 'drive_fehler';
    switch (code) {
        case 'nicht_oeffentlich':
            return weg === 'link'
                ? new DateiAusgabeFehler(
                      'nicht_oeffentlich',
                      'Google does not serve this file without login: it is not shared as "anyone with the link", or it does not exist.',
                      404,
                  )
                : new DateiAusgabeFehler('nicht_gefunden', 'Google Drive no longer serves this file.', 404);
        case 'bereich_ungueltig':
            return new DateiAusgabeFehler('bereich_ungueltig', 'The requested range lies outside the file.', 416);
        case 'keine_datei':
            return weg === 'link'
                ? new DateiAusgabeFehler(
                      'keine_datei',
                      'Google answered with a page instead of the file (e.g. a virus-scan or quota notice) — not delivered.',
                      502,
                  )
                : new DateiAusgabeFehler('keine_datei', 'Google Drive did not deliver the file right now — try again later.', 503);
        case 'drive_ausgelastet':
            return new DateiAusgabeFehler('drive_ausgelastet', 'Google Drive is throttling right now — try again shortly.', 503);
        case 'oeffentlich_nicht_erreichbar':
            return new DateiAusgabeFehler('nicht_erreichbar', 'Google Drive does not answer right now — try again later.', 503);
        default:
            return new DateiAusgabeFehler('nicht_erreichbar', 'Google Drive did not deliver the file right now — try again later.', 503);
    }
}

function zahl(raw: string | null): number | null {
    return raw !== null && /^\d{1,15}$/.test(raw.trim()) ? Number(raw.trim()) : null;
}

/**
 * Der Dateiname aus `Content-Disposition` (`filename*=UTF-8''…` vor `filename="…"`), bereinigt: ohne Steuerzeichen und
 * Pfadtrenner, hoechstens 255 Zeichen. Enthaelt er die Drive-ID, oder bleibt nichts, heisst die Datei `datei`.
 */
export function nameAusDisposition(raw: string | null, driveId: string): string {
    let name: string | null = null;
    if (raw) {
        const stern = /filename\*\s*=\s*([^;]+)/i.exec(raw);
        const kodiert = stern ? /^[A-Za-z0-9!#$&+.^_`|~-]+'[^']*'(.+)$/.exec(stern[1].trim()) : null;
        if (kodiert) {
            try {
                name = decodeURIComponent(kodiert[1]);
            } catch {
                name = null;
            }
        }
        if (!name) {
            const zitiert = /filename\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(raw);
            const nackt = zitiert ? null : /filename\s*=\s*([^;\s]+)/i.exec(raw);
            name = zitiert ? zitiert[1].replace(/\\(.)/g, '$1') : nackt ? nackt[1] : null;
        }
    }
    const sauber = (name ?? '')
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .replace(/[/\\]/g, '_')
        .trim()
        .slice(0, 255);
    if (!sauber || sauber === '.' || sauber === '..' || sauber.includes(driveId)) return 'datei';
    return sauber;
}
