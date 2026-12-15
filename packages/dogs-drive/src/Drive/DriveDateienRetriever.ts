/**
 * =========================================================================
 *  DRIVE DATEIEN RETRIEVER — der Ordner „SlopDogs“ im eigenen Drive, nur lesend
 * =========================================================================
 *
 * Im Kennel-Lauf liest dieser Dog nur: auflisten, Metadaten, Text kleiner Dateien. Schreiben, Loeschen und
 * Freigeben gibt es hier nicht, auch nicht ueber Parameter — sie laufen ueber die MCP-Werkzeuge und die
 * angemeldete API des Servers. Grund: ein Kennel-Lauf (GET) nutzt die Verbindung dessen, der klickt; ein
 * praeparierter Link duerfte sonst in dessen Drive schreiben.
 *
 * Die Verbindung kommt je Lauf aus dem Lauf-Kontext (core 0.3.4, `setLaufKontext`), nur fuer den Ausfuehrenden
 * und nur, wenn der Server sie in diesem Kennel hergibt. Ohne Verbindung (anonym, nicht verbunden, fremder
 * Kennel, abgelaufen) antwortet der Dog klar mit `verbunden: false` und wirft nicht.
 */

import { Dog, IHuntingSeason, type ICacheHandler, type ICacheable, type IHuntingDog } from '@martinschmieschek/slopdogs-core';
import type { DriveGoogleAnmeldung, DriveLaufKontext, DriveLuecke, DriveVerbindung } from './laufKontext';
import { DriveClient } from './DriveClient';
import { DriveFehler } from './driveTypes';
import { DRIVE_DATEI_DIENST, type DriveDateiDienst } from './dateiDienst';
import { DATEIEN_PLUGIN } from './plugin/plugin';
import type { DriveDogPlugin } from './plugin/pluginTypen';
import { DriveDateienQueryPact, type DriveDateienQuery } from './pacts';
import { parseDriveQuery, type DriveParams } from './driveQuery';
import type { DriveDateienErgebnis, DriveNichtVerbunden, DriveVerbunden } from './interfaces/driveDateienTypes';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DogClass = new (...args: any[]) => IHuntingDog<unknown>;

/** Text wird nur bis zu dieser Groesse gelesen. */
export const DRIVE_TEXT_MAX_BYTES = 1024 * 1024;
/** So lange haelt der persoenliche Cache Liste und Metadaten. */
export const DRIVE_CACHE_TTL_MS = 30_000;
/** Wo man im Browser (angemeldet) die Google-Verbindung herstellt. */
export const DRIVE_VERBINDEN_PFAD = '/auth/verbinden/google';

const TEXT_TYPEN =
    /^(text\/[a-z0-9.+-]+|application\/(json|xml|javascript|ecmascript|x-ndjson|ld\+json|geo\+json|x-yaml|yaml|toml|csv|x-sh)|image\/svg\+xml)$/;

export class DriveDateienRetriever extends Dog<DriveDateienErgebnis> implements ICacheable {
    /** Anmeldung als Baustein (core 0.3.4): eine Google-Verbindung mit dem Recht `drive.file` (kurz, wie im Katalog). */
    static readonly anmeldung: readonly DriveGoogleAnmeldung[] = [
        {
            art: 'google',
            rechte: ['drive.file'],
            wozu: 'Dateien im Ordner „SlopDogs“ deines Google Drive ablegen, auflisten und lesen (SlopDogs sieht nur, was es selbst angelegt hat).',
        },
    ];

    /**
     * Fuer den Server: Drive-Client, Fehlerklasse und Grenze dieses Pakets. Der Server findet sie ueber die Base-Dogs der
     * App-Config und importiert dogs-drive nie selbst — ohne diesen Dog in der Config gibt es keine Dateifunktion.
     */
    static readonly dateiDienst: DriveDateiDienst = DRIVE_DATEI_DIENST;

    /**
     * Plugin `dateien` (core 0.3.7, Teil 7.8): MCP-Werkzeuge `dateien_*`, REST unter `/api/dateien`,
     * System-Kennel `datei`, Kennel-Ablage. Der Server registriert es nur, wenn dieser Dog in der Config steht.
     * Aeltere Server lesen weiter `dateiDienst`.
     */
    static readonly plugin: DriveDogPlugin = DATEIEN_PLUGIN;

    /** Ergebnis haengt am Nutzer; der Server stuft ohnehin mindestens auf `persoenlich` (anmeldung google). */
    static readonly cacheClass = 'persoenlich';

    static readonly mcpGuidance: string =
        'DriveDateienRetriever liest im Kennel-Lauf NUR (Liste, Metadaten, Text bis 1 MB) — aus dem Drive dessen, der den Kennel ausfuehrt, ' +
        'und nur wenn alle eigenen Dogs im Kennel von ihm selbst stammen. Schreiben, Loeschen und Freigeben gehen nicht ueber Dogs, sondern ' +
        'ueber die MCP-Werkzeuge dateien_ablegen, dateien_hochladen_adresse, dateien_freigeben, dateien_loeschen (ein Kennel-Lauf legt Dateien nur ueber ' +
        'DriveAblageRetriever ab). Fuer Bilder auf einer Kennel-Seite: ' +
        'Datei freigeben (oder gleich oeffentlich hochladen: freigeben:true) und die oeffentliche Adresse (`oeffentlich`, Form https://…/k/datei?datei=<id>) als ' +
        '<img src>, Audio- oder Modell-URL verwenden — sie gilt auch anonym. Oeffentliche Dateien bleiben erreichbar, auch wenn die ' +
        'Google-Verbindung ablaeuft (Testmodus: nach 7 Tagen); Hochladen, Loeschen und Freigeben brauchen die Verbindung weiter. ' +
        'Ohne Verbindung liefert der Dog `verbunden: false` mit `grund` und `hinweis`; die Seite muss das zeigen koennen. Gruende: anonym, ' +
        'nicht_verbunden / verbindung_ungueltig / rechte_fehlen (nur dann `verbindenPfad`: mit Google (neu) verbinden), nicht_bestaetigt ' +
        '(eigener Kennel, aber Kennel oder eigene Dogs nicht als eigene bestaetigt — `bestaetigenPfad` auf die Kennel-Einstellungen, oder MCP ' +
        'update_kennel { besitzBestaetigen: true }), fremde_dogs (Dogs aus fremder Hand im Kennel) und fremder_kennel — bei den letzten drei hilft Verbinden nicht, ' +
        'zeige dann keinen Verbinden-Knopf. ' +
        'Kennel-Ordner (Teil 5): der Besitzer legt Dateien per dateien_ablegen/dateien_hochladen_adresse mit kennel:<id> in SlopDogs/<kennel> seines Drives. ' +
        'Im Lauf dieses Kennels liest der Dog diesen Ordner auch fuer Editoren und in gemischten Kennels (nur lesen, nur dieser Ordner, Antwort bereich:"kennel") — ' +
        'ersatzweise, wenn es die volle Verbindung nicht gibt, oder ausdruecklich mit bereich=kennel. Fuer eine Kennel-Seite, die fuer Besitzer und Editoren gleich ' +
        'aussehen soll: immer bereich=kennel.';

    private cacheHandler?: ICacheHandler;
    private kontext?: DriveLaufKontext;

    setCacheHandler(handler: ICacheHandler): void {
        this.cacheHandler = handler;
    }

    /** core 0.3.4 ruft das je Lauf (ILaufKontextEmpfaenger). */
    setLaufKontext(kontext: DriveLaufKontext): void {
        this.kontext = kontext;
    }

    get name(): string {
        return DriveDateienRetriever.name;
    }
    get description(): string {
        return (
            'Files in the "SlopDogs" folder of the runner\'s own Google Drive (right drive.file: SlopDogs only sees what it created). ' +
            'Read-only in a kennel run: without query the list (name, mimeType, size, modified, public address if shared, newest first, ' +
            'page via seite); with datei=<driveId> the metadata of that file; with inhalt=text also its text (text-like types up to 1 MB). ' +
            'Writing, deleting and sharing are not possible here — use the MCP tools dateien_ablegen, dateien_freigeben, dateien_loeschen. ' +
            'Needs the runner\'s own Google connection (account page "Keys & connections"); without it the dog answers verbunden:false with grund ' +
            '(anonym, nicht_verbunden, verbindung_ungueltig, rechte_fehlen, nicht_bestaetigt, fremde_dogs, fremder_kennel) and hinweis instead of failing — ' +
            'verbindenPfad only where connecting helps, bestaetigenPfad for an unconfirmed own kennel. ' +
            "bereich=kennel reads only this kennel's folder SlopDogs/<kennel> in the kennel owner's Drive (read-only, also for editors and mixed kennels; " +
            'used as fallback when there is no full connection; answer bereich:"kennel"). Results are personal and never shared.'
        );
    }
    get icon(): string | undefined {
        return '📁';
    }
    get required(): DogClass[] {
        return [];
    }
    get optional(): DogClass[] {
        return [DriveDateienQueryPact];
    }

    protected yieldCollectorFactory = async (season: IHuntingSeason): Promise<DriveDateienErgebnis> => {
        const queryDog = season.exhausted.find((d) => this.matchesParent(DriveDateienQueryPact, d));
        const params = parseDriveQuery((queryDog?.collected as DriveDateienQuery | undefined) ?? {});
        return leseDrive(this.kontext, params, this.cacheHandler);
    };
}

/** Der Lesevorgang, ohne Dog-Huelle (Tests). Wirft nur bei ungueltiger Abfrage; Verbindungsprobleme sind Antworten. */
export async function leseDrive(
    kontext: DriveLaufKontext | undefined,
    params: DriveParams,
    cache?: ICacheHandler,
): Promise<DriveDateienErgebnis> {
    if (!kontext) return nichtVerbunden('kein_kontext');
    if (kontext.anonym) return nichtVerbunden('anonym');
    let verbindung: DriveVerbindung | null = null;
    let bereich: DriveVerbunden['bereich'] = 'drive';
    if (params.bereich !== 'kennel') {
        try {
            verbindung = await kontext.verbindung('google');
        } catch (err) {
            return nichtVerbunden(fehlerGrund(err) === 'verbindung_ungueltig' ? 'verbindung_ungueltig' : 'nicht_verbunden');
        }
    }
    if (!verbindung) {
        // Teil 5: der Kennel-Ordner ueber die vom Server beschraenkte Lese-Verbindung — auch ersatzweise, wenn es die volle
        // Verbindung nicht gibt (Editor, gemischter Kennel). Der Server baut jede Drive-Anfrage dieser Verbindung selbst.
        verbindung = await kennelVerbindung(kontext);
        bereich = 'kennel';
    }
    if (!verbindung) return ohneVerbindung(kontext);
    const v = verbindung;
    const client = new DriveClient((url, init) => v.fetch(url, init));
    const ordner = bereich === 'kennel' ? `${DriveClient.ORDNER_NAME}/<kennel>` : DriveClient.ORDNER_NAME;
    try {
        if (params.datei) return await leseDatei(client, params, bereich, ordner, cache);
        const liste = await gecacht(cache, `drive:${bereich}:liste:${params.seite ?? ''}`, () => client.liste({ seite: params.seite }));
        const ergebnis: DriveVerbunden = {
            verbunden: true,
            ordner,
            bereich,
            dateien: liste.dateien,
            naechsteSeite: liste.naechsteSeite,
        };
        return ergebnis;
    } catch (err) {
        const grund = fehlerGrund(err);
        if (grund === 'verbindung_ungueltig' || grund === 'nicht_verbunden') return nichtVerbunden(grund);
        if (err instanceof DriveFehler) return { verbunden: true, ordner, bereich, fehler: { code: err.code, meldung: err.message } };
        // Codes der Server-Verbindung (z. B. Kennel-Ordner: tageslimit_besitzer, kennel_ordner_abgelehnt) bleiben erkennbar;
        // ihr Text nicht (er koennte Server-Interna tragen).
        if (grund !== 'drive_fehler')
            return {
                verbunden: true,
                ordner,
                bereich,
                fehler: { code: grund, meldung: VERBINDUNGS_MELDUNG[grund] ?? 'Drive ist gerade nicht lesbar.' },
            };
        return {
            verbunden: true,
            ordner,
            bereich,
            fehler: { code: 'drive_fehler', meldung: 'Drive ist gerade nicht lesbar.' },
        };
    }
}

/** Die Kennel-Ordner-Verbindung (core 0.3.8); null bei aelterem Server, ohne Recht oder bei einem Fehler. */
async function kennelVerbindung(kontext: DriveLaufKontext): Promise<DriveVerbindung | null> {
    try {
        return (await kontext.kennelVerbindung?.('google')) ?? null;
    } catch {
        return null;
    }
}

/**
 * Keine Verbindung: der Grund kommt vom Server (core 0.3.8, `verbindungsLuecke`). Ein aelterer Server nennt keinen —
 * dann der alte, allgemeine Hinweis unter `nicht_verbunden`. Ein Fehler beim Fragen aendert nichts am Ergebnis.
 */
async function ohneVerbindung(kontext: DriveLaufKontext): Promise<DriveNichtVerbunden> {
    let luecke: DriveLuecke | null = null;
    try {
        luecke = (await kontext.verbindungsLuecke?.('google')) ?? null;
    } catch {
        luecke = null;
    }
    if (!luecke || luecke.grund === 'schreiben_aus') return nichtVerbunden('unbekannt');
    return nichtVerbunden(luecke.grund, luecke.bestaetigenPfad);
}

async function leseDatei(
    client: DriveClient,
    params: DriveParams,
    bereich: DriveVerbunden['bereich'],
    ordner: string,
    cache?: ICacheHandler,
): Promise<DriveVerbunden> {
    const id = params.datei!;
    const datei = await gecacht(cache, `drive:${bereich}:datei:${id}`, () => client.metadaten(id));
    const ergebnis: DriveVerbunden = { verbunden: true, ordner, bereich, datei };
    if (params.inhalt !== 'text') return ergebnis;
    if (!TEXT_TYPEN.test(datei.mimeType)) {
        return { ...ergebnis, fehler: { code: 'kein_text', meldung: `Nur Textdateien werden gelesen (Typ: ${datei.mimeType}).` } };
    }
    if (datei.groesse === null || datei.groesse > DRIVE_TEXT_MAX_BYTES) {
        return { ...ergebnis, fehler: { code: 'zu_gross', meldung: `Text wird nur bis ${DRIVE_TEXT_MAX_BYTES} Bytes gelesen.` } };
    }
    const schluessel = `drive:${bereich}:text:${id}:${datei.md5 ?? datei.version ?? ''}`;
    const { text } = await gecacht(cache, schluessel, () => client.text(id, DRIVE_TEXT_MAX_BYTES));
    return { ...ergebnis, text };
}

/** Nur Erfolge cachen (kein negativer Cache): erst lesen, dann ablegen. Der Namensraum je Nutzer kommt vom Kern. */
async function gecacht<T>(cache: ICacheHandler | undefined, key: string, laden: () => Promise<T>): Promise<T> {
    if (!cache) return laden();
    const da = await cache.get<T>(key);
    if (da !== undefined) return da;
    const frisch = await laden();
    await cache.set(key, frisch, DRIVE_CACHE_TTL_MS);
    return frisch;
}

/** Die Gruende, bei denen (Neu-)Verbinden hilft — nur dann gibt es `verbindenPfad`. */
const VERBINDEN_HILFT: ReadonlySet<DriveNichtVerbunden['grund']> = new Set(['nicht_verbunden', 'verbindung_ungueltig', 'rechte_fehlen']);

const HINWEISE: Record<DriveNichtVerbunden['grund'] | 'unbekannt', string> = {
    kein_kontext: 'Dieser Server gibt Base-Dogs keinen Lauf-Kontext (core vor 0.3.4).',
    anonym: 'Nicht angemeldet: Drive-Dateien gibt es nur fuer den angemeldeten Nutzer. Oeffentliche Dateien laufen ueber ihre oeffentliche Adresse (/k/datei?datei=…).',
    nicht_verbunden: 'Du hast keine Google-Verbindung — verbinde Google unter „Keys & connections“.',
    verbindung_ungueltig: 'Google nimmt die Verbindung nicht mehr an (abgelaufen oder widerrufen) — bitte neu verbinden.',
    rechte_fehlen: 'Deiner Google-Verbindung fehlt das Recht drive.file — bitte neu verbinden und alle Haken setzen.',
    nicht_bestaetigt:
        'Deine Google-Verbindung gibt es in diesem Kennel erst, wenn du ihn (und deine Dogs darin) als eigene bestaetigst: in den Kennel-Einstellungen oder per MCP update_kennel { besitzBestaetigen: true } (vorher { besitzVorschau: true } zeigt, was bestaetigt wird). ' +
        'Neu verbinden hilft hier nicht. Eingefrorene Dogs und Pins auf alte Versionen nimmt das Bestaetigen nicht an — auftauen bzw. neu pinnen.',
    fremde_dogs:
        'Dieser Kennel enthaelt Dogs, die nicht aus deiner Hand stammen (anderer Besitzer, Editoren, unbestaetigt). Deine Google-Verbindung gibt es nur, wenn alle eigenen Dogs im Kennel von dir sind — Verbinden hilft hier nicht.',
    fremder_kennel:
        'Dieser Kennel gehoert nicht dir: Drive-Dateien liest der Dog nur in eigenen Kennels. Oeffentliche Dateien laufen ueber /k/datei?datei=….',
    nicht_verfuegbar: 'Google-Verbindungen sind auf diesem Server gerade nicht verfuegbar.',
    unbekannt:
        'Keine Google-Verbindung in diesem Lauf: nicht verbunden, Recht drive.file fehlt, oder der Kennel enthaelt Dogs, die nicht von dir stammen.',
};

/** `unbekannt` = ein aelterer Server ohne Grund: der alte Hinweis unter `nicht_verbunden`, mit Verbinden-Pfad wie bisher. */
function nichtVerbunden(grund: DriveNichtVerbunden['grund'] | 'unbekannt', bestaetigenPfad?: string): DriveNichtVerbunden {
    const sichtbar: DriveNichtVerbunden['grund'] = grund === 'unbekannt' ? 'nicht_verbunden' : grund;
    return {
        verbunden: false,
        grund: sichtbar,
        hinweis: HINWEISE[grund],
        ...(VERBINDEN_HILFT.has(sichtbar) ? { verbindenPfad: DRIVE_VERBINDEN_PFAD } : {}),
        ...(sichtbar === 'nicht_bestaetigt' && bestaetigenPfad ? { bestaetigenPfad } : {}),
    };
}

/** Der Code eines Fehlers der Verbindung oder von Drive, ohne Text zu uebernehmen. */
const VERBINDUNGS_MELDUNG: Record<string, string> = {
    tageslimit_besitzer: 'Das Tageslimit des Besitzers fuer Downloads ist erreicht — wieder ab Mitternacht (Europe/Berlin).',
    zu_gross: 'Die Datei ist groesser, als der Besitzer erlaubt.',
    kennel_ordner_abgelehnt: 'Diese Anfrage ist ueber den Kennel-Ordner nicht erlaubt.',
};

function fehlerGrund(err: unknown): string {
    const code = (err as { code?: unknown } | null)?.code;
    if (code === 'verbindung_ungueltig') return 'verbindung_ungueltig';
    if (code === 'nicht_verbunden' || code === 'verbindung_unlesbar' || code === 'lauf_beendet') return 'nicht_verbunden';
    return typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? code : 'drive_fehler';
}
