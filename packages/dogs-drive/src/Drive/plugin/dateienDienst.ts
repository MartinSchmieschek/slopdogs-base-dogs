/**
 * =========================================================================
 *  DATEIEN-DIENST — die Regeln fuer REST, Upload-Weg und MCP-Werkzeuge an EINER Stelle
 * =========================================================================
 *
 * Umgezogen aus dem Server (services/dateien/DriveDateien.ts, Teil 3 + 4) ins Plugin `dateien` (Teil 7.8). Der Server
 * stellt nur noch Allgemeines (`DrivePluginHost`): Verbindungen, ihren Status, die Freigabe-Tabelle, die Basis-Adresse.
 *
 *   - Jede Operation laeuft als der angemeldete Nutzer mit SEINER Verbindung (`host.verbindung(nutzerId, 'google',
 *     ['drive.file'])`). Kein Rueckgriff auf andere Nutzer, keine Verbindung ohne Anmeldung.
 *   - Mit `drive.file` sieht die Verbindung nur, was SlopDogs im Drive dieses Nutzers angelegt hat; der Client prueft
 *     zusaetzlich den Marker `slopdogs=datei`. Eine fremde Drive-ID ist damit fuer jeden anderen `nicht_gefunden`.
 *   - Freigaben stehen in der Tabelle des Servers (`host.freigaben`) — die Wahrheit fuer die Auslieferung —, immer mit
 *     ownerId gefiltert. Oeffentliche Adresse: `<basis>/k/datei?datei=<publicId>` (System-Kennel `datei`).
 *   - Freigeben setzt zusaetzlich in Drive „Jeder mit dem Link“, damit die Datei ohne die Verbindung des Besitzers
 *     ausgeliefert wird; Entziehen und Loeschen nehmen das wieder weg. Beides in einer Reihenfolge ohne halben Zustand:
 *     scheitert ein Schritt, wird der vorige zurueckgenommen oder nichts geaendert.
 *   - Entscheid 10-0 (14.12., 22:55): SlopDogs liefert aus und verfolgt nicht, was in Drive passiert. Keine
 *     Hintergrund-Pruefung, kein Nachfuehren, keine Heilung je Abruf. Altbestand (Zeilen ohne Drive-Freigabe) heilt
 *     einmal beim Start (`heileAltbestand`).
 *   - Kein Token und keine Drive-ID im Log; Fehler tragen Codes.
 */

import { DriveClient } from '../DriveClient';
import { DRIVE_MAX_BYTES, type DriveDatei, type DriveHochladen } from '../driveTypes';
import { HochladeTokens, type HochladeZiel } from './hochladeTokens';
import type { DrivePluginFreigabeZeile, DrivePluginHost } from './pluginTypen';

/** Das Recht, das jede Datei-Operation verlangt. */
export const DRIVE_RECHT = 'drive.file';

/** Ein DriveFehler (am Namen erkannt): stabiler Code und HTTP-Status. */
export function istDriveFehler(err: unknown): err is Error & { code: string; status: number } {
    return (
        err instanceof Error &&
        err.name === 'DriveFehler' &&
        typeof (err as { code?: unknown }).code === 'string' &&
        typeof (err as { status?: unknown }).status === 'number'
    );
}

/** Ein Fehler des Hosts, wenn die Verbindung nicht geht (`PluginVerbindungsFehler`), am Namen erkannt. */
export function istVerbindungsFehler(err: unknown): err is Error & { code: string; status?: number } {
    return (
        !!err &&
        typeof err === 'object' &&
        (err as { name?: unknown }).name === 'VerbindungsFehler' &&
        typeof (err as { code?: unknown }).code === 'string'
    );
}

/** Codes, bei denen der Nutzer (neu) verbinden muss. */
const VERBINDEN_CODES = new Set([
    'nicht_verbunden',
    'verbindung_ungueltig',
    'rechte_fehlen',
    'verbindung_unlesbar',
    'keine_verbindung',
    'verbindung_abgelaufen',
]);

/** Ein Fehler der Datei-Wege: `code` stabil, `status` fuer HTTP, `message` fuer Menschen — nie mit Token. */
export class DateiFehler extends Error {
    constructor(
        readonly code: string,
        message: string,
        readonly status: number,
        /** Bei Verbindungsfehlern: wo man (angemeldet, im Browser) verbindet — ein Pfad. */
        readonly verbindenPfad: string | null = null,
    ) {
        super(message);
        this.name = 'DateiFehler';
    }

    /** Fuer REST: die Antwort ohne Stack. */
    toJSON(): Record<string, unknown> {
        return {
            error: this.code,
            error_description: this.message,
            ...(this.verbindenPfad ? { verbindenPfad: this.verbindenPfad } : {}),
        };
    }

    /** Aus VerbindungsFehler/DriveFehler einen DateiFehler; Unbekanntes wird `drive_fehler` (ohne Text). */
    static aus(err: unknown, verbindenPfad: string): DateiFehler {
        if (err instanceof DateiFehler) return err;
        if (istVerbindungsFehler(err)) {
            const verbinden = VERBINDEN_CODES.has(err.code);
            const roh = typeof err.status === 'number' ? err.status : 0;
            const status = verbinden ? 409 : roh >= 500 && roh < 600 ? roh : 502;
            return new DateiFehler(err.code, err.message, status, verbinden ? verbindenPfad : null);
        }
        if (istDriveFehler(err)) {
            if (err.code === 'verbindung_ungueltig') return new DateiFehler(err.code, err.message, 409, verbindenPfad);
            return new DateiFehler(err.code, err.message, err.status);
        }
        return new DateiFehler('drive_fehler', 'Drive ist gerade nicht erreichbar.', 502);
    }
}

/** Eine Datei, wie REST, MCP und UI sie sehen: oeffentlich = die Adresse aus der Tabelle (nicht aus Drive). */
export interface DateiSicht {
    id: string;
    name: string;
    mimeType: string;
    groesse: number | null;
    geaendert: string | null;
    oeffentlich: string | null;
}

export interface DateiListe {
    ordner: string;
    dateien: DateiSicht[];
    naechsteSeite: string | null;
    maxBytes: number;
}

export interface HochladeAdresse {
    uploadPfad: string;
    uploadUrl: string;
    method: 'PUT';
    expiresAt: string;
    maxBytes: number;
}

/** Fuer MCP: ein Hinweis, wenn die Google-Verbindung bald (voraussichtlich) ablaeuft. */
export interface AblaufHinweis {
    laeuftVoraussichtlichAb: string;
    verbindenUrl: string;
}

export interface DateienDienstOptionen {
    /** Stueckgroesse des resumable Uploads (Tests: klein). */
    stueckBytes?: number;
    /** Obergrenze je Datei. */
    maxBytes?: number;
    /** Heilung beim Start: hoechstens so viele Zeilen, mit dieser Pause zwischen zwei Dateien. */
    heilLimit?: number;
    heilPauseMs?: number;
}

export class DateienDienst {
    /** Der System-Kennel, der Dateien ausliefert, und sein Parameter. */
    static readonly AUSGABE_PFAD = '/k/datei?datei=';
    static readonly UPLOAD_PFAD = '/api/dateien/hochladen/';
    /** dateien_ablegen: Base64 im JSON (Limit 5 MB) — hoechstens so viele Bytes nach dem Dekodieren. */
    static readonly ABLEGEN_MAX_BYTES = 3 * 1024 * 1024;
    /**
     * Gleichzeitige Uploads (PUT-Strom und dateien_ablegen) im Prozess und je Nutzer. Ein Upload haelt hoechstens etwa
     * 8 MiB (Stueck + Puffer; ablegen: JSON + dekodiert) — 4 Plaetze bleiben auf 512 MB weit unter der Grenze.
     */
    static readonly MAX_UPLOADS = 4;
    static readonly MAX_UPLOADS_JE_NUTZER = 2;
    /** Abstand der Wiederholungen gescheiterter Ruecknahmen; danach gibt die Warteschlange auf (Warnung im Log). */
    static readonly RUECKNAHME_ABSTAENDE_MS = [30_000, 2 * 60_000, 10 * 60_000] as const;
    private static readonly RUECKNAHME_MAX = 1_000;
    static readonly HEIL_LIMIT = 200;
    static readonly HEIL_PAUSE_MS = 500;
    /** Die Folge, wenn Entziehen an der Verbindung oder an Drive scheitert. */
    static readonly NICHTS_GEAENDERT_ENTZUG =
        'Die Datei bleibt freigegeben, bis das gelingt — bitte mit Google neu verbinden und noch einmal entziehen.';

    readonly maxBytes: number;
    readonly tokens: HochladeTokens;
    private laufend = 0;
    private readonly laufendJeNutzer = new Map<string, number>();
    /** Gescheiterte Ruecknahmen einer Drive-Berechtigung (ohne Zeile), je Besitzer und Datei — nur im RAM. */
    private readonly ruecknahmen = new Map<string, { ownerId: string; driveFileId: string; versuch: number; faellig: number }>();
    private ruecknahmeUhr: ReturnType<typeof setTimeout> | null = null;
    private readonly stueckBytes: number | undefined;
    private readonly heilLimit: number;
    private readonly heilPauseMs: number;

    constructor(
        private readonly host: DrivePluginHost,
        optionen: DateienDienstOptionen = {},
    ) {
        this.stueckBytes = optionen.stueckBytes;
        this.maxBytes = optionen.maxBytes ?? DRIVE_MAX_BYTES;
        this.heilLimit = optionen.heilLimit ?? DateienDienst.HEIL_LIMIT;
        this.heilPauseMs = optionen.heilPauseMs ?? DateienDienst.HEIL_PAUSE_MS;
        this.tokens = new HochladeTokens(() => host.now());
    }

    /**
     * Die groesste Datei fuer das Drive dieses Nutzers (0.4.0): seine Einstellung ueber den Host (core 0.3.8
     * `dateiGrenzen`), hoechstens `maxBytes`. Ein aelterer Host ohne die Methode: `maxBytes`. Kann der Host die Grenze
     * nicht lesen, wird nichts hochgeladen (503) — lieber kein Upload als einer ueber der eingestellten Grenze.
     */
    async maxBytesFuer(userId: string): Promise<number> {
        const grenzen = this.host.dateiGrenzen;
        if (typeof grenzen !== 'function') return this.maxBytes;
        let n: unknown;
        try {
            n = (await grenzen.call(this.host, userId))?.maxDateiBytes;
        } catch {
            throw new DateiFehler('grenzen_unbekannt', 'Die Datei-Grenzen sind gerade nicht lesbar — bitte gleich noch einmal.', 503);
        }
        return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? Math.min(n, this.maxBytes) : this.maxBytes;
    }

    /**
     * Teil 5: das Kennel-Ziel eines Uploads — nur der Besitzer des Kennels legt in dessen Ordner ab (Host, core 0.3.8
     * `istKennelBesitzer`). Ohne Angabe null; ein Host ohne die Methode kennt keine Kennel-Ablage (501).
     */
    async kennelZiel(userId: string, kennel: unknown): Promise<string | null> {
        if (kennel === undefined || kennel === null || kennel === '') return null;
        const kennelId = this.pruefe(() => DriveClient.pruefeKennelId(kennel));
        const istBesitzer = this.host.istKennelBesitzer;
        if (typeof istBesitzer !== 'function')
            throw new DateiFehler('kennel_ablage_fehlt', 'Dieser Server kennt keine Kennel-Ordner (core 0.3.8 fehlt).', 501);
        let ja = false;
        try {
            ja = (await istBesitzer.call(this.host, userId, kennelId)) === true;
        } catch {
            ja = false;
        }
        if (!ja) throw new DateiFehler('nicht_besitzer', 'In den Ordner eines Kennels legt nur sein Besitzer ab.', 403);
        return kennelId;
    }

    /** Aus einem beliebigen Fehler einen DateiFehler (mit dem Verbinden-Pfad des Hosts). */
    fehler(err: unknown): DateiFehler {
        return DateiFehler.aus(err, this.host.verbindenPfad);
    }

    /**
     * Ein Upload-Platz fuer `userId`: liefert die Freigabe-Funktion oder null, wenn alle Plaetze (gesamt oder des
     * Nutzers) belegt sind. Die Freigabe-Funktion wirkt nur einmal.
     */
    belegePlatz(userId: string): (() => void) | null {
        const eigen = this.laufendJeNutzer.get(userId) ?? 0;
        if (this.laufend >= DateienDienst.MAX_UPLOADS || eigen >= DateienDienst.MAX_UPLOADS_JE_NUTZER) return null;
        this.laufend++;
        this.laufendJeNutzer.set(userId, eigen + 1);
        let frei = false;
        return () => {
            if (frei) return;
            frei = true;
            this.laufend = Math.max(0, this.laufend - 1);
            const rest = (this.laufendJeNutzer.get(userId) ?? 1) - 1;
            if (rest <= 0) this.laufendJeNutzer.delete(userId);
            else this.laufendJeNutzer.set(userId, rest);
        };
    }

    static zuGross(max: number): DateiFehler {
        return new DateiFehler('zu_gross', `Hoechstens ${max} Bytes je Datei (deine Grenze fuer dein Drive).`, 413);
    }

    static zuVieleUploads(): DateiFehler {
        return new DateiFehler('zu_viele_uploads', 'Gerade laufen zu viele Uploads — bitte gleich noch einmal.', 429);
    }

    /** Konto geloescht: alle Freigaben weg (Dateien in Drive bleiben dem Konto), offene Upload-Adressen verfallen. */
    async vergissNutzer(userId: string): Promise<number> {
        this.tokens.vergissNutzer(userId);
        // Best effort zuerst die Drive-Freigaben (solange die Verbindung noch geht), dann die Zeilen.
        const zeilen = [...(await this.host.freigaben.vonBesitzer(userId)).values()].filter((z) => z.driveOeffentlich);
        if (zeilen.length > 0) {
            try {
                const client = await this.clientFuer(userId);
                for (const z of zeilen) {
                    await client.oeffentlichEntziehen(z.driveFileId).catch(() => this.merkeRuecknahme(userId, z.driveFileId));
                }
            } catch {
                // Ohne Verbindung: die Drive-Freigaben bleiben; ohne Zeile liefert der Datei-Kennel nichts mehr.
            }
        }
        return this.host.freigaben.vergissNutzer(userId);
    }

    /** Die oeffentliche Adresse einer Freigabe: der System-Kennel `datei`. Nie ein Token, nie die Drive-ID. */
    oeffentlicheAdresse(publicId: string): string {
        return `${this.host.basis()}${DateienDienst.AUSGABE_PFAD}${publicId}`;
    }

    /** Das Google-Konto der aktuellen Verbindung des Nutzers (Anzeige-Mail); null ohne Verbindung oder unbekannt. */
    async kontoVon(userId: string): Promise<string | null> {
        return (await this.host.verbindungsStatus(userId, 'google').catch(() => null))?.kontoMail ?? null;
    }

    /** Passt die aktuelle Verbindung zum Konto, mit dem freigegeben wurde? Altbestand ohne Konto passt immer. */
    async kontoPasst(zeile: Pick<DrivePluginFreigabeZeile, 'ownerId' | 'kontoMail'>): Promise<boolean> {
        if (!zeile.kontoMail) return true;
        return (await this.kontoVon(zeile.ownerId)) === zeile.kontoMail;
    }

    /** `a***@example.com`: das gemerkte Konto, ohne es ganz zu nennen. */
    static maskiere(mail: string): string {
        const at = mail.lastIndexOf('@');
        if (at <= 0) return '***';
        return `${mail.charAt(0)}***${mail.slice(at)}`;
    }

    /**
     * Mit einem anderen Google-Konto verbunden als beim Freigeben: SlopDogs sieht die Datei dann nicht (`drive.file`) —
     * „nicht gefunden“ waere falsch als erledigt gewertet. Klar abbrechen (409 `anderes_konto`), die Zeile bleibt.
     */
    private async pruefeKonto(zeile: DrivePluginFreigabeZeile | undefined, folge: string): Promise<void> {
        if (!zeile?.kontoMail || (await this.kontoPasst(zeile))) return;
        const konto = DateienDienst.maskiere(zeile.kontoMail);
        throw new DateiFehler(
            'anderes_konto',
            `Die Datei wurde mit dem Google-Konto ${konto} freigegeben; verbunden ist gerade ein anderes. Verbinde wieder ${konto}, dann geht es. ${folge}`,
            409,
            this.host.verbindenPfad,
        );
    }

    /** Der Drive-Client mit der eigenen Verbindung des Nutzers — wirft DateiFehler (409 + verbindenPfad), wenn sie fehlt. */
    async clientFuer(userId: string, folge?: string): Promise<DriveClient> {
        try {
            const verbindung = await this.host.verbindung(userId, 'google', [DRIVE_RECHT]);
            return new DriveClient((url, init) => verbindung.fetch(url, init), this.stueckBytes ? { stueckBytes: this.stueckBytes } : {});
        } catch (err) {
            if (folge) throw this.klar(err, 'Ohne gueltige Google-Verbindung geht das nicht', folge);
            throw this.fehler(err);
        }
    }

    /**
     * Die Dateien des Nutzers — mit `kennel` (Teil 5) nur die im Ordner dieses Kennels (`SlopDogs/<kennel>`) seines Drives.
     * Das ist immer das eigene Drive: ein Editor sieht hier den Ordner nicht, den der Besitzer angelegt hat.
     */
    async liste(userId: string, seite: string | null = null, kennel: string | null = null): Promise<DateiListe> {
        const kennelId = kennel === null ? null : this.pruefe(() => DriveClient.pruefeKennelId(kennel));
        return this.mitDrive(userId, async (client) => {
            const { dateien, naechsteSeite } = kennelId ? await client.listeKennel(kennelId, { seite }) : await client.liste({ seite });
            const freigaben = await this.host.freigaben.vonBesitzer(
                userId,
                dateien.map((d) => d.id),
            );
            return {
                ordner: kennelId ? `${DriveClient.ORDNER_NAME}/${kennelId}` : DriveClient.ORDNER_NAME,
                dateien: dateien.map((d) => this.sicht(d, freigaben.get(d.id))),
                naechsteSeite,
                maxBytes: await this.maxBytesFuer(userId),
            };
        });
    }

    /** Ablegen aus dem Speicher (MCP dateien_ablegen): optional ersetzen und gleich freigeben. */
    async ablegen(userId: string, ziel: DriveHochladen & { freigeben?: boolean }, inhalt: Uint8Array): Promise<DateiSicht> {
        const kennel = await this.kennelZiel(userId, ziel.kennel);
        if (inhalt.byteLength > DateienDienst.ABLEGEN_MAX_BYTES) {
            throw new DateiFehler(
                'zu_gross',
                `dateien_ablegen nimmt hoechstens ${DateienDienst.ABLEGEN_MAX_BYTES} Bytes — fuer Groesseres dateien_hochladen_adresse.`,
                413,
            );
        }
        const max = await this.maxBytesFuer(userId);
        if (inhalt.byteLength > max) throw DateienDienst.zuGross(max);
        const frei = this.belegePlatz(userId);
        if (!frei) throw DateienDienst.zuVieleUploads();
        try {
            return await this.mitDrive(userId, async (client) => {
                const datei = await client.ladeHoch(
                    {
                        name: ziel.name,
                        mimeType: ziel.mimeType,
                        ...(ziel.ersetzeId ? { ersetzeId: ziel.ersetzeId } : {}),
                        ...(kennel ? { kennel } : {}),
                    },
                    inhalt,
                    { maxBytes: max },
                );
                return this.nachUpload(userId, client, datei, ziel.freigeben === true);
            });
        } finally {
            frei();
        }
    }

    /**
     * Hochladen aus einem Strom (PUT mit Einmal-Token): hoechstens maxBytes, sonst Abbruch ohne Rest in Drive. Den
     * Upload-Platz belegt der Aufrufer VOR dem Einloesen des Tokens (belegePlatz).
     */
    async ladeHochStrom(
        ziel: HochladeZiel,
        mimeType: string,
        quelle: AsyncIterable<Uint8Array>,
        signal?: AbortSignal,
    ): Promise<DateiSicht> {
        const max = await this.maxBytesFuer(ziel.userId);
        // Ein Kennel-Ziel gilt nur, solange der Nutzer Besitzer ist (Uebertragung waehrend der 10 Minuten des Tokens).
        if (ziel.kennel) await this.kennelZiel(ziel.userId, ziel.kennel);
        return this.mitDrive(ziel.userId, async (client) => {
            const datei = await client.ladeHochStrom(
                {
                    name: ziel.name,
                    mimeType,
                    ...(ziel.ersetzeId ? { ersetzeId: ziel.ersetzeId } : {}),
                    ...(ziel.kennel ? { kennel: ziel.kennel } : {}),
                },
                quelle,
                { maxBytes: max, ...(signal ? { signal } : {}) },
            );
            return this.nachUpload(ziel.userId, client, datei, ziel.freigeben);
        });
    }

    /**
     * Eine Einmal-Adresse fuer den Upload. Prueft vorher Name, ersetzen und die Verbindung (ein Token ohne Verbindung
     * nuetzt nichts). 429, wenn schon zu viele offene Tokens.
     */
    async hochladeAdresse(
        userId: string,
        eingabe: { name: unknown; ersetzeId?: unknown; freigeben?: unknown; kennel?: unknown },
    ): Promise<HochladeAdresse> {
        const ziel: HochladeZiel = {
            userId,
            name: this.pruefe(() => DriveClient.pruefeName(eingabe.name)),
            ersetzeId: eingabe.ersetzeId ? this.pruefe(() => DriveClient.pruefeId(eingabe.ersetzeId)) : null,
            freigeben: eingabe.freigeben === true,
            kennel: await this.kennelZiel(userId, eingabe.kennel),
        };
        await this.mitDrive(userId, async (client) => (ziel.ersetzeId ? client.metadaten(ziel.ersetzeId) : null));
        const ausgegeben = this.tokens.ausgeben(ziel);
        if (!ausgegeben) throw new DateiFehler('zu_viele_uploads', 'Zu viele offene Upload-Adressen — bitte erst diese nutzen.', 429);
        const uploadPfad = DateienDienst.UPLOAD_PFAD + ausgegeben.token;
        return {
            uploadPfad,
            uploadUrl: this.host.basis() + uploadPfad,
            method: 'PUT',
            expiresAt: new Date(ausgegeben.ablaufMs).toISOString(),
            maxBytes: await this.maxBytesFuer(userId),
        };
    }

    /**
     * Freigeben: erst in Drive „Jeder mit dem Link“, dann die Zeile (mit driveOeffentlich). Scheitert Drive, bleibt alles,
     * wie es war; scheitert die Zeile, wird die Drive-Freigabe zurueckgenommen. Liefert die oeffentliche Adresse.
     */
    async freigeben(userId: string, driveFileId: string): Promise<{ oeffentlich: string; datei: DateiSicht }> {
        const id = this.pruefe(() => DriveClient.pruefeId(driveFileId));
        return this.mitDrive(userId, async (client) => {
            const datei = await client.metadaten(id);
            const zeile = await this.oeffentlichAnlegen(userId, client, datei);
            const oeffentlich = this.oeffentlicheAdresse(zeile.publicId);
            await this.zeigeFreigabe(client, id, oeffentlich);
            return { oeffentlich, datei: this.sicht(datei, zeile) };
        });
    }

    /**
     * Entziehen: erst die Drive-Freigabe weg, dann die Zeile (die Adresse ist sofort tot). Ist die Datei in Drive
     * freigegeben, braucht das die Verbindung — fehlt sie oder scheitert Drive, bleibt alles, wie es war, und der Nutzer
     * bekommt eine klare Meldung. Scheitert danach die Zeile, wird die Drive-Freigabe wiederhergestellt. Altbestand ohne
     * Drive-Freigabe wird auch ohne Verbindung entzogen.
     */
    async entziehen(userId: string, driveFileId: string): Promise<{ entzogen: boolean }> {
        const id = this.pruefe(() => DriveClient.pruefeId(driveFileId));
        const zeile = (await this.host.freigaben.vonBesitzer(userId, [id])).get(id);
        await this.pruefeKonto(zeile, DateienDienst.NICHTS_GEAENDERT_ENTZUG);
        const client = zeile?.driveOeffentlich ? await this.clientFuer(userId, DateienDienst.NICHTS_GEAENDERT_ENTZUG) : null;
        if (client) await this.driveFreigabeWeg(client, id, DateienDienst.NICHTS_GEAENDERT_ENTZUG);
        let publicId: string | null;
        try {
            publicId = await this.host.freigaben.entziehe(userId, id);
        } catch (err) {
            if (client) await this.driveFreigabeZurueck(client, id);
            throw err;
        }
        // Best effort nach dem Loeschen der Zeile noch einmal (auch eine Drive-Freigabe ohne Vermerk), dann die Anzeige.
        try {
            const nachher = client ?? (await this.clientFuer(userId));
            await this.nimmZurueck(nachher, userId, id);
            await this.zeigeFreigabe(nachher, id, null);
        } catch {
            // Ohne Verbindung: die Tabelle (Wahrheit fuer die Auslieferung) ist leer, eine Drive-Freigabe war nicht vermerkt.
        }
        return { entzogen: publicId !== null };
    }

    /**
     * Loeschen: erst die Drive-Freigabe weg (scheitert das, bleibt alles), dann die Zeile (oeffentlich sofort weg), dann
     * in den Drive-Papierkorb. Scheitert nur der Papierkorb, ist die Datei privat und ohne oeffentliche Adresse.
     */
    async loeschen(userId: string, driveFileId: string): Promise<void> {
        const id = this.pruefe(() => DriveClient.pruefeId(driveFileId));
        await this.pruefeKonto((await this.host.freigaben.vonBesitzer(userId, [id])).get(id), 'Nichts wurde geloescht.');
        const client = await this.clientFuer(userId);
        await this.driveFreigabeWeg(client, id, 'Nichts wurde geloescht.');
        await this.host.freigaben.entziehe(userId, id);
        await this.mitClient(() => client.loesche(id));
    }

    /** Fuer die MCP-Werkzeuge: laeuft die Verbindung des Nutzers in 24 h (voraussichtlich) ab, der Hinweis; sonst null. */
    async ablaufHinweis(userId: string): Promise<AblaufHinweis | null> {
        try {
            const status = await this.host.verbindungsStatus(userId, 'google');
            if (!status?.hinweisFaellig || !status.laeuftVoraussichtlichAb) return null;
            return { laeuftVoraussichtlichAb: status.laeuftVoraussichtlichAb, verbindenUrl: this.host.basis() + this.host.verbindenPfad };
        } catch {
            return null;
        }
    }

    /**
     * Altbestand heilen (Plugin-`start()`): Zeilen ohne Drive-Freigabe mit der Verbindung ihres Besitzers in Drive
     * „Jeder mit dem Link“ machen und vermerken. Best effort, gedrosselt (eine Datei je `heilPauseMs`), hoechstens
     * `heilLimit` Zeilen; Fehler nur im Log (Code, nie eine Drive-ID). Gibt es keine Zeile mehr oder scheitert der
     * Vermerk, wird die Berechtigung wieder entfernt — die Tabelle bleibt die Wahrheit. Wirft nie.
     */
    async heileAltbestand(): Promise<{ geheilt: number; gescheitert: number }> {
        let zeilen: DrivePluginFreigabeZeile[];
        try {
            zeilen = await this.host.freigaben.ohneOeffentlich(this.heilLimit);
        } catch (err) {
            this.host.log('warn', `[dateien] Altbestand nicht lesbar (${this.fehler(err).code})`);
            return { geheilt: 0, gescheitert: 0 };
        }
        const jeBesitzer = new Map<string, DrivePluginFreigabeZeile[]>();
        for (const z of zeilen) {
            if (z.driveOeffentlich) continue;
            jeBesitzer.set(z.ownerId, [...(jeBesitzer.get(z.ownerId) ?? []), z]);
        }
        let geheilt = 0;
        let gescheitert = 0;
        let erste = true;
        for (const [ownerId, eigene] of jeBesitzer) {
            let client: DriveClient;
            try {
                client = await this.clientFuer(ownerId);
            } catch (err) {
                gescheitert += eigene.length;
                this.host.log(
                    'warn',
                    `[dateien] Altbestand: ${eigene.length} Freigabe(n) ohne Verbindung des Besitzers (${this.fehler(err).code})`,
                );
                continue;
            }
            for (const z of eigene) {
                if (!erste) await schlafe(this.heilPauseMs);
                erste = false;
                try {
                    if (!(await this.kontoPasst(z))) {
                        gescheitert++;
                        this.host.log('warn', '[dateien] Altbestand: Freigabe mit anderem Google-Konto — uebersprungen');
                        continue;
                    }
                    await client.oeffentlichMachen(z.driveFileId);
                    const vermerkt = await this.host.freigaben.vermerkeDriveOeffentlich(ownerId, z.driveFileId).catch(() => false);
                    if (!vermerkt) {
                        await this.nimmZurueck(client, ownerId, z.driveFileId, { trotzZeile: true });
                        continue;
                    }
                    geheilt++;
                } catch (err) {
                    gescheitert++;
                    this.host.log('warn', `[dateien] Altbestand: Drive-Freigabe nicht nachgeholt (${this.fehler(err).code})`);
                }
            }
        }
        if (geheilt + gescheitert > 0) this.host.log('info', `[dateien] Altbestand: ${geheilt} geheilt, ${gescheitert} nicht`);
        return { geheilt, gescheitert };
    }

    /** Wie viele Ruecknahmen noch in der Warteschlange stehen (Tests, Diagnose). */
    get ruecknahmenOffen(): number {
        return this.ruecknahmen.size;
    }

    /**
     * Die faelligen Ruecknahmen (mit `alle` jede) jetzt versuchen. Gibt es inzwischen wieder eine Zeile zur Datei, bleibt
     * die Berechtigung. Nach dem letzten Versuch: Warnung im Log (nur der Code), der Eintrag faellt weg.
     */
    async ruecknahmenNachholen(alle = false): Promise<void> {
        const jetzt = this.host.now();
        for (const [schluessel, r] of [...this.ruecknahmen]) {
            if (!alle && r.faellig > jetzt) continue;
            this.ruecknahmen.delete(schluessel);
            try {
                if (await this.host.freigaben.hatZeile(r.ownerId, r.driveFileId)) continue;
                const client = await this.clientFuer(r.ownerId);
                await client.oeffentlichEntziehen(r.driveFileId);
            } catch (err) {
                const abstand = DateienDienst.RUECKNAHME_ABSTAENDE_MS[r.versuch];
                if (abstand === undefined) {
                    this.host.log(
                        'warn',
                        `[dateien] Drive-Freigabe ohne Zeile nach mehreren Versuchen nicht entfernt (${this.fehler(err).code})`,
                    );
                    continue;
                }
                this.ruecknahmen.set(schluessel, { ...r, versuch: r.versuch + 1, faellig: this.host.now() + abstand });
            }
        }
        this.planeRuecknahmen();
    }

    /** Die Uhr der Warteschlange anhalten (Tests, Herunterfahren). */
    stoppe(): void {
        if (this.ruecknahmeUhr) clearTimeout(this.ruecknahmeUhr);
        this.ruecknahmeUhr = null;
    }

    // ------------------------------------------------------------------ intern

    private async nachUpload(userId: string, client: DriveClient, datei: DriveDatei, freigeben: boolean): Promise<DateiSicht> {
        // Ersetzt: eine bestehende Freigabe fuehrt Name, Typ, Groesse und ETag nach (die oeffentliche Adresse bleibt).
        await this.host.freigaben.aktualisiere(userId, datei.id, this.daten(datei));
        const vorhanden = (await this.host.freigaben.vonBesitzer(userId, [datei.id])).get(datei.id);
        if (!freigeben) return this.sicht(datei, vorhanden);
        let zeile: DrivePluginFreigabeZeile;
        try {
            zeile = await this.oeffentlichAnlegen(userId, client, datei, vorhanden);
        } catch (err) {
            const fehler = this.fehler(err);
            throw new DateiFehler(
                fehler.code,
                `Die Datei liegt in Drive (id ${datei.id}), wurde aber nicht freigegeben: ${fehler.message}`,
                fehler.status,
                fehler.verbindenPfad,
            );
        }
        await this.zeigeFreigabe(client, datei.id, this.oeffentlicheAdresse(zeile.publicId));
        return this.sicht(datei, zeile);
    }

    /**
     * Freigeben ohne halben Zustand: erst Drive („Jeder mit dem Link“, idempotent), dann die Zeile mit driveOeffentlich.
     * Scheitert die Zeile, wird die Drive-Freigabe zurueckgenommen — ausser sie war schon vorher vermerkt.
     */
    private async oeffentlichAnlegen(
        userId: string,
        client: DriveClient,
        datei: DriveDatei,
        vorhanden?: DrivePluginFreigabeZeile,
    ): Promise<DrivePluginFreigabeZeile> {
        const max = await this.maxBytesFuer(userId);
        if (datei.groesse === null || datei.groesse > max) {
            throw new DateiFehler('zu_gross', `Freigegeben werden nur Dateien bis ${max} Bytes (deine Grenze fuer dein Drive).`, 413);
        }
        const vorher = vorhanden ?? (await this.host.freigaben.vonBesitzer(userId, [datei.id])).get(datei.id);
        try {
            await client.oeffentlichMachen(datei.id);
        } catch (err) {
            // Brach der Aufruf erst nach Google ab (Frist), kann die Berechtigung trotzdem stehen: best effort weg.
            if (!vorher?.driveOeffentlich) await this.nimmZurueck(client, userId, datei.id);
            throw this.klar(err, 'Google Drive hat die Freigabe abgelehnt', 'Nichts wurde freigegeben.');
        }
        try {
            // Das Konto der Verbindung, mit der freigegeben wurde: Entziehen/Loeschen pruefen es (anderes_konto).
            const kontoMail = await this.kontoVon(userId);
            return await this.host.freigaben.freigeben(userId, datei.id, { ...this.daten(datei), driveOeffentlich: true, kontoMail });
        } catch (err) {
            if (!vorher?.driveOeffentlich) await this.nimmZurueck(client, userId, datei.id);
            throw err;
        }
    }

    /** Die Drive-Freigabe weg; eine verschwundene Datei ist nicht oeffentlich. Sonst DateiFehler mit klarem Satz. */
    private async driveFreigabeWeg(client: DriveClient, id: string, folge: string): Promise<void> {
        try {
            await client.oeffentlichEntziehen(id);
        } catch (err) {
            if (istDriveFehler(err) && err.code === 'nicht_gefunden') return;
            throw this.klar(err, 'Die Freigabe in Google Drive liess sich nicht entfernen', folge);
        }
    }

    /** Ausgleich nach einem gescheiterten Tabellen-Schritt beim Entziehen: die Drive-Freigabe wiederherstellen. */
    private async driveFreigabeZurueck(client: DriveClient, id: string): Promise<void> {
        await client.oeffentlichMachen(id).catch((err) => {
            this.host.log('warn', `[dateien] Drive-Freigabe nicht wiederhergestellt (${this.fehler(err).code})`);
        });
    }

    /**
     * Eine Drive-Berechtigung ohne (gueltige) Zeile wegnehmen; scheitert das, in die RAM-Warteschlange (wenige
     * Wiederholungen mit wachsendem Abstand). Gibt es eine Zeile zur Datei, bleibt sie — ausser `trotzZeile`.
     */
    private async nimmZurueck(client: DriveClient, ownerId: string, id: string, opt: { trotzZeile?: boolean } = {}): Promise<void> {
        if (!opt.trotzZeile && (await this.host.freigaben.hatZeile(ownerId, id).catch(() => false))) return;
        try {
            await client.oeffentlichEntziehen(id);
        } catch (err) {
            // Ganz weg (nicht nur im Papierkorb): dann ist auch nichts mehr oeffentlich.
            if (istDriveFehler(err) && err.code === 'nicht_gefunden') return;
            this.host.log('warn', `[dateien] Drive-Freigabe nicht zurueckgenommen (${this.fehler(err).code}) — neuer Versuch spaeter`);
            this.merkeRuecknahme(ownerId, id);
        }
    }

    private merkeRuecknahme(ownerId: string, driveFileId: string): void {
        const schluessel = `${ownerId}\n${driveFileId}`;
        if (!this.ruecknahmen.has(schluessel) && this.ruecknahmen.size >= DateienDienst.RUECKNAHME_MAX) {
            this.host.log('warn', '[dateien] Ruecknahme-Warteschlange voll — Eintrag verworfen');
            return;
        }
        this.ruecknahmen.set(schluessel, {
            ownerId,
            driveFileId,
            versuch: 1,
            faellig: this.host.now() + DateienDienst.RUECKNAHME_ABSTAENDE_MS[0],
        });
        this.planeRuecknahmen();
    }

    /** Eine Uhr fuer den naechsten faelligen Eintrag; haelt den Prozess nicht am Leben. */
    private planeRuecknahmen(): void {
        this.stoppe();
        if (this.ruecknahmen.size === 0) return;
        const naechste = Math.min(...[...this.ruecknahmen.values()].map((r) => r.faellig));
        const uhr = setTimeout(() => void this.ruecknahmenNachholen(), Math.max(1_000, naechste - this.host.now()));
        (uhr as { unref?: () => void }).unref?.();
        this.ruecknahmeUhr = uhr;
    }

    /** Verbindungs- und Drive-Fehler mit einem klaren Satz und der Folge („Nichts wurde …“); Code und Status bleiben. */
    private klar(err: unknown, was: string, folge: string): DateiFehler {
        const fehler = this.fehler(err);
        return new DateiFehler(fehler.code, `${was}: ${fehler.message} ${folge}`, fehler.status, fehler.verbindenPfad);
    }

    /** Die appProperty fuer den Lese-Dog (Anzeige); scheitert sie, bleibt die Freigabe trotzdem gueltig. */
    private async zeigeFreigabe(client: DriveClient, id: string, adresse: string | null): Promise<void> {
        try {
            await client.setzeFreigabe(id, adresse);
        } catch (err) {
            this.host.log('warn', `[dateien] Freigabe-Anzeige in Drive nicht gesetzt (${this.fehler(err).code})`);
        }
    }

    private sicht(datei: DriveDatei, zeile: DrivePluginFreigabeZeile | undefined): DateiSicht {
        return {
            id: datei.id,
            name: datei.name,
            mimeType: datei.mimeType,
            groesse: datei.groesse,
            geaendert: datei.geaendert,
            oeffentlich: zeile ? this.oeffentlicheAdresse(zeile.publicId) : null,
        };
    }

    private daten(datei: DriveDatei) {
        return { name: datei.name, mimeType: datei.mimeType, size: datei.groesse ?? 0, etag: DriveClient.etagVon(datei) };
    }

    private async mitDrive<T>(userId: string, tu: (client: DriveClient) => Promise<T>): Promise<T> {
        const client = await this.clientFuer(userId);
        return this.mitClient(() => tu(client));
    }

    private async mitClient<T>(tu: () => Promise<T>): Promise<T> {
        try {
            return await tu();
        } catch (err) {
            throw this.fehler(err);
        }
    }

    private pruefe<T>(tu: () => T): T {
        try {
            return tu();
        } catch (err) {
            throw this.fehler(err);
        }
    }
}

function schlafe(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((r) => setTimeout(r, ms));
}
