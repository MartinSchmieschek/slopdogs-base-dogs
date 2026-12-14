/**
 * =========================================================================
 *  DRIVE CLIENT — Google Drive v3 im Ordner „SlopDogs“, ohne Token
 * =========================================================================
 *
 * Der Client bekommt eine `fetch`-artige Funktion (die Verbindung des Nutzers) und kennt kein Token. Er spricht nur
 * zwei Pfade auf einem Host:
 *
 *   https://www.googleapis.com/drive/v3/files…          Metadaten, Liste, Inhalt (alt=media, mit Range), Aendern
 *   https://www.googleapis.com/upload/drive/v3/files…   Hochladen: multipart (klein) und resumable (gross)
 *
 * Die Sitzungs-Adresse eines resumable Uploads liegt auf demselben Host (`…/upload/drive/v3/files?upload_id=…`).
 *
 * Mit dem Recht `drive.file` sieht SlopDogs nur, was es selbst angelegt hat. Der Ordner „SlopDogs“ traegt die
 * appProperty `slopdogs=ordner`, jede Datei `slopdogs=datei` — gesucht wird ueber den Marker, nicht ueber den Namen.
 * Eine Datei ohne Marker oder im Papierkorb gilt als nicht vorhanden.
 *
 * Lesen und Schreiben liegen in derselben Klasse; wer schreiben darf, entscheidet der Aufrufer (der Server). Der
 * Base-Dog ruft nur `liste`, `metadaten` und `text`.
 */

import { randomBytes } from 'node:crypto';
import { DRIVE_MAX_BYTES, DriveFehler, type DriveAnfrage, type DriveDatei, type DriveFetch, type DriveHochladen } from './driveTypes';

/** Roh-Datei, wie Drive sie mit `fields=…` liefert. */
interface DriveRoh {
    id?: unknown;
    name?: unknown;
    mimeType?: unknown;
    size?: unknown;
    modifiedTime?: unknown;
    createdTime?: unknown;
    md5Checksum?: unknown;
    version?: unknown;
    trashed?: unknown;
    appProperties?: Record<string, unknown> | null;
}

export interface DriveListe {
    dateien: DriveDatei[];
    /** Token fuer die naechste Seite; null am Ende. */
    naechsteSeite: string | null;
}

export interface DriveInhaltOptionen {
    /** Ein `Range`-Kopf wie vom Client (`bytes=0-1023`), unveraendert an Drive. */
    range?: string;
    signal?: AbortSignal;
}

export interface DriveStromOptionen {
    /** Hoechstens so viele Bytes; mehr bricht ab, ohne dass in Drive etwas entsteht. Standard: 25 MB. */
    maxBytes?: number;
    signal?: AbortSignal;
}

export interface DriveClientOptionen {
    /** Die Groesse eines resumable Stuecks; ein Vielfaches von 256 KiB (Drive). Standard 4 MiB. */
    stueckBytes?: number;
}

export class DriveClient {
    static readonly HOST = 'https://www.googleapis.com';
    static readonly API = `${DriveClient.HOST}/drive/v3/files`;
    static readonly UPLOAD = `${DriveClient.HOST}/upload/drive/v3/files`;
    static readonly ORDNER_NAME = 'SlopDogs';
    static readonly ORDNER_MIME = 'application/vnd.google-apps.folder';
    /** Marker an Ordner und Dateien (appProperties sind nur fuer diese App sichtbar). */
    static readonly MARKER = 'slopdogs';
    /** Die oeffentliche Adresse einer freigegebenen Datei — setzt und entfernt nur der Server. */
    static readonly FREIGABE_PROPERTY = 'slopdogsOeffentlich';
    static readonly FELDER = 'id,name,mimeType,size,modifiedTime,createdTime,md5Checksum,version,trashed,appProperties';
    private static readonly STUECK_BASIS = 256 * 1024;
    private static readonly ID_RX = /^[A-Za-z0-9_-]{10,200}$/;
    private static readonly MIME_RX = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;
    private static readonly OEFFENTLICH_RX = /^https:\/\/[a-z0-9.-]+(?::\d{1,5})?\/f\/[A-Za-z0-9_-]{22,64}$/;
    private static readonly NAME_MAX = 255;

    private readonly stueckBytes: number;
    private ordner: Promise<string | null> | null = null;

    constructor(
        private readonly fetchFn: DriveFetch,
        optionen: DriveClientOptionen = {},
    ) {
        const stueck = optionen.stueckBytes ?? 16 * DriveClient.STUECK_BASIS;
        if (!Number.isInteger(stueck) || stueck <= 0 || stueck % DriveClient.STUECK_BASIS !== 0) {
            throw new DriveFehler('ungueltig', 'stueckBytes muss ein Vielfaches von 256 KiB sein.', 500);
        }
        this.stueckBytes = stueck;
    }

    // ------------------------------------------------------------------ Pruefung

    /** Eine Drive-ID, wie sie aus Liste oder Tabelle kommt; sonst `ungueltig` (nie in eine Adresse ungeprueft). */
    static pruefeId(id: unknown): string {
        if (typeof id !== 'string' || !DriveClient.ID_RX.test(id))
            throw new DriveFehler('ungueltig', 'Keine gueltige Drive-Datei-ID.', 400);
        return id;
    }

    /** Dateiname: 1-255 Zeichen, ohne Steuerzeichen, ohne fuehrende/abschliessende Leerzeichen. */
    static pruefeName(name: unknown): string {
        const wert = typeof name === 'string' ? name.trim() : '';
        if (!wert || wert.length > DriveClient.NAME_MAX || /[\u0000-\u001f\u007f]/.test(wert) || wert === '.' || wert === '..') {
            throw new DriveFehler('ungueltig', 'Der Dateiname muss 1-255 Zeichen lang sein, ohne Steuerzeichen.', 400);
        }
        return wert;
    }

    /** MIME-Typ ohne Parameter, klein; Google-eigene Typen (Docs, Ordner) sind keine Dateien. Leer = octet-stream. */
    static pruefeMimeType(raw: unknown): string {
        const wert = (typeof raw === 'string' ? raw.split(';')[0] : '').trim().toLowerCase();
        if (!wert) return 'application/octet-stream';
        if (!DriveClient.MIME_RX.test(wert) || wert.startsWith('application/vnd.google-apps.')) {
            throw new DriveFehler('ungueltig', `Kein zulaessiger Dateityp: ${wert.slice(0, 80)}`, 400);
        }
        return wert;
    }

    /** Ein ETag fuer den Inhalt: MD5 von Drive, sonst Version (stark, fuer If-Range tauglich). */
    static etagVon(datei: Pick<DriveDatei, 'md5' | 'version' | 'id'>): string {
        if (datei.md5 && /^[a-f0-9]{32}$/i.test(datei.md5)) return `"${datei.md5.toLowerCase()}"`;
        return `"v${String(datei.version ?? '0').replace(/[^0-9a-z]/gi, '')}-${datei.id.slice(0, 16)}"`;
    }

    // ------------------------------------------------------------------ Ordner

    /**
     * Die ID des Ordners „SlopDogs“. `anlegen: false` (Lesen) legt nichts an und liefert null, wenn es ihn nicht gibt.
     * Gibt es mehrere (zwei gleichzeitige erste Uploads), gilt der aelteste.
     */
    async ordnerId(anlegen: boolean): Promise<string | null> {
        const bekannt = this.ordner ? await this.ordner.catch(() => null) : null;
        if (bekannt) return bekannt;
        const suche = this.findeOrdner();
        this.ordner = suche;
        const gefunden = await suche.catch((err) => {
            this.ordner = null;
            throw err;
        });
        if (gefunden || !anlegen) return gefunden;
        const neu = this.legeOrdnerAn();
        this.ordner = neu;
        return neu.catch((err) => {
            this.ordner = null;
            throw err;
        });
    }

    private async findeOrdner(): Promise<string | null> {
        const q = `mimeType='${DriveClient.ORDNER_MIME}' and appProperties has { key='${DriveClient.MARKER}' and value='ordner' } and trashed=false`;
        const url = `${DriveClient.API}?${new URLSearchParams({ q, spaces: 'drive', orderBy: 'createdTime', pageSize: '10', fields: 'files(id)' })}`;
        const json = (await this.json(url, { method: 'GET' })) as { files?: { id?: unknown }[] };
        const id = json.files?.find((f) => typeof f.id === 'string' && DriveClient.ID_RX.test(f.id))?.id;
        return typeof id === 'string' ? id : null;
    }

    private async legeOrdnerAn(): Promise<string> {
        const json = (await this.json(`${DriveClient.API}?fields=id`, {
            method: 'POST',
            headers: { 'content-type': 'application/json; charset=UTF-8' },
            body: JSON.stringify({
                name: DriveClient.ORDNER_NAME,
                mimeType: DriveClient.ORDNER_MIME,
                appProperties: { [DriveClient.MARKER]: 'ordner' },
            }),
        })) as { id?: unknown };
        return DriveClient.pruefeId(json.id);
    }

    // ------------------------------------------------------------------ Lesen

    /**
     * Die Dateien von SlopDogs, neueste zuerst — gefunden ueber den Marker, nicht ueber den Ordner: legen zwei erste
     * Uploads gleichzeitig zwei Ordner an, bleiben trotzdem alle Dateien sichtbar. Lesen legt nichts an.
     */
    async liste(optionen: { seite?: string | null; anzahl?: number } = {}): Promise<DriveListe> {
        const anzahl = Math.max(1, Math.min(1000, Math.floor(optionen.anzahl ?? 100)));
        const params = new URLSearchParams({
            q: `trashed=false and appProperties has { key='${DriveClient.MARKER}' and value='datei' }`,
            spaces: 'drive',
            orderBy: 'modifiedTime desc',
            pageSize: String(anzahl),
            fields: `nextPageToken,files(${DriveClient.FELDER})`,
        });
        const seite = optionen.seite;
        if (typeof seite === 'string' && seite) {
            if (seite.length > 2048 || !/^[\x21-\x7e]+$/.test(seite)) throw new DriveFehler('ungueltig', 'Ungueltiges Seiten-Token.', 400);
            params.set('pageToken', seite);
        }
        const json = (await this.json(`${DriveClient.API}?${params}`, { method: 'GET' })) as {
            files?: DriveRoh[];
            nextPageToken?: unknown;
        };
        const dateien = (json.files ?? []).map((roh) => DriveClient.dateiAus(roh)).filter((d): d is DriveDatei => d !== null);
        return { dateien, naechsteSeite: typeof json.nextPageToken === 'string' && json.nextPageToken ? json.nextPageToken : null };
    }

    /** Metadaten einer Datei; `nicht_gefunden`, wenn sie fehlt, im Papierkorb liegt oder nicht von SlopDogs stammt. */
    async metadaten(id: string, signal?: AbortSignal): Promise<DriveDatei> {
        const url = `${DriveClient.API}/${DriveClient.pruefeId(id)}?fields=${encodeURIComponent(DriveClient.FELDER)}`;
        const roh = (await this.json(url, { method: 'GET', signal })) as DriveRoh;
        const datei = DriveClient.dateiAus(roh);
        if (!datei || roh.trashed === true) throw new DriveFehler('nicht_gefunden', 'Datei nicht gefunden.', 404);
        return datei;
    }

    /**
     * Der Inhalt als Response (Body als Stream, 200 oder 206). Range wird durchgereicht. Die Metadaten prueft der
     * Aufrufer vorher (`metadaten`) — hier nur die ID. Andere Status werfen nach Abbruch des Bodys.
     */
    async inhalt(id: string, optionen: DriveInhaltOptionen = {}): Promise<Response> {
        const headers: Record<string, string> = {};
        if (optionen.range) {
            if (!/^bytes=(\d{1,15}-\d{0,15}|-\d{1,15})$/.test(optionen.range))
                throw new DriveFehler('bereich_ungueltig', 'Nur ein einzelner Bereich (bytes=a-b).', 416);
            headers.range = optionen.range;
        }
        const res = await this.fetchFn(`${DriveClient.API}/${DriveClient.pruefeId(id)}?alt=media`, {
            method: 'GET',
            headers,
            signal: optionen.signal,
        });
        if (res.status === 200 || res.status === 206) return res;
        if (res.status === 416) {
            await DriveClient.verwirf(res);
            throw new DriveFehler('bereich_ungueltig', 'Der verlangte Bereich liegt ausserhalb der Datei.', 416);
        }
        throw await DriveClient.fehlerAus(res);
    }

    /** Den Inhalt kleiner Textdateien lesen (UTF-8). Groesser als `maxBytes` → `zu_gross`, ohne zu laden. */
    async text(id: string, maxBytes: number): Promise<{ datei: DriveDatei; text: string }> {
        const datei = await this.metadaten(id);
        if (datei.groesse === null || datei.groesse > maxBytes) {
            throw new DriveFehler('zu_gross', `Die Datei ist groesser als ${maxBytes} Bytes; gelesen werden nur kleine Dateien.`, 413);
        }
        const res = await this.inhalt(id);
        const bytes = await DriveClient.leseBegrenzt(res, maxBytes);
        return { datei, text: new TextDecoder('utf-8', { fatal: false }).decode(bytes) };
    }

    // ------------------------------------------------------------------ Schreiben (nur Server)

    /** Hochladen aus dem Speicher: bis zu einem Stueck (4 MiB) ein multipart-Aufruf, darueber resumable in Stuecken. */
    async ladeHoch(ziel: DriveHochladen, daten: Uint8Array, optionen: DriveStromOptionen = {}): Promise<DriveDatei> {
        const max = optionen.maxBytes ?? DRIVE_MAX_BYTES;
        if (daten.byteLength > max) throw new DriveFehler('zu_gross', `Hoechstens ${max} Bytes je Datei.`, 413);
        return this.ladeHochStrom(ziel, einmal(daten), optionen);
    }

    /**
     * Hochladen aus einem Strom, ohne die Datei im Speicher zu halten: hoechstens ein Stueck (4 MiB) liegt im RAM.
     * Endet der Strom im ersten Stueck, geht alles per multipart; sonst resumable. Das letzte Stueck (mit der
     * Gesamtgroesse) geht erst, wenn der Strom zu Ende ist — wird `maxBytes` vorher ueberschritten, bricht die Sitzung
     * ab, und in Drive entsteht nichts (beim Ersetzen bleibt der alte Inhalt).
     */
    async ladeHochStrom(ziel: DriveHochladen, quelle: AsyncIterable<Uint8Array>, optionen: DriveStromOptionen = {}): Promise<DriveDatei> {
        const max = optionen.maxBytes ?? DRIVE_MAX_BYTES;
        const name = DriveClient.pruefeName(ziel.name);
        const mimeType = DriveClient.pruefeMimeType(ziel.mimeType);
        const ersetzeId = ziel.ersetzeId ? DriveClient.pruefeId(ziel.ersetzeId) : null;
        if (ersetzeId) await this.metadaten(ersetzeId, optionen.signal);

        const puffer = new StueckPuffer();
        let gesamt = 0;
        let sitzung: string | null = null;
        let gesendet = 0;
        try {
            for await (const teil of quelle) {
                gesamt += teil.byteLength;
                if (gesamt > max) throw new DriveFehler('zu_gross', `Hoechstens ${max} Bytes je Datei.`, 413);
                puffer.haenge(teil);
                while (puffer.laenge > this.stueckBytes) {
                    sitzung ??= await this.starteSitzung({ name, mimeType, ersetzeId }, optionen.signal);
                    gesendet = await this.sendeStueck(sitzung, puffer.nimm(this.stueckBytes), gesendet, null, optionen.signal);
                }
            }
            if (!sitzung) return await this.multipart({ name, mimeType, ersetzeId }, puffer.nimm(puffer.laenge), optionen.signal);
            const rest = puffer.nimm(puffer.laenge);
            const datei = await this.sendeLetztes(sitzung, rest, gesendet, gesamt, optionen.signal);
            sitzung = null;
            return datei;
        } catch (err) {
            if (sitzung) await this.brichAb(sitzung);
            throw err;
        }
    }

    /** In den Papierkorb von Drive (30 Tage wiederherstellbar). Nur Dateien von SlopDogs. */
    async loesche(id: string): Promise<void> {
        await this.metadaten(id);
        await this.json(`${DriveClient.API}/${DriveClient.pruefeId(id)}?fields=id`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json; charset=UTF-8' },
            body: JSON.stringify({ trashed: true }),
        });
    }

    /**
     * Die oeffentliche Adresse an der Datei setzen (Freigeben) oder entfernen (null, Entziehen). Nur Anzeige fuer den
     * Base-Dog — die Wahrheit fuer `/f/` ist die Tabelle des Servers.
     */
    async setzeFreigabe(id: string, adresse: string | null): Promise<DriveDatei> {
        if (
            adresse !== null &&
            (!DriveClient.OEFFENTLICH_RX.test(adresse) || DriveClient.FREIGABE_PROPERTY.length + adresse.length > 124)
        ) {
            throw new DriveFehler('ungueltig', 'Die oeffentliche Adresse passt nicht in eine appProperty.', 400);
        }
        const url = `${DriveClient.API}/${DriveClient.pruefeId(id)}?fields=${encodeURIComponent(DriveClient.FELDER)}`;
        const roh = (await this.json(url, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json; charset=UTF-8' },
            body: JSON.stringify({ appProperties: { [DriveClient.FREIGABE_PROPERTY]: adresse } }),
        })) as DriveRoh;
        const datei = DriveClient.dateiAus(roh);
        if (!datei) throw new DriveFehler('nicht_gefunden', 'Datei nicht gefunden.', 404);
        return datei;
    }

    // ------------------------------------------------------------------ Upload intern

    private metadatenFuer(
        ziel: { name: string; mimeType: string; ersetzeId: string | null },
        ordner: string | null,
    ): Record<string, unknown> {
        return ziel.ersetzeId
            ? { name: ziel.name, mimeType: ziel.mimeType }
            : { name: ziel.name, mimeType: ziel.mimeType, parents: [ordner], appProperties: { [DriveClient.MARKER]: 'datei' } };
    }

    private async multipart(
        ziel: { name: string; mimeType: string; ersetzeId: string | null },
        daten: Uint8Array,
        signal?: AbortSignal,
    ): Promise<DriveDatei> {
        const ordner = ziel.ersetzeId ? null : await this.ordnerId(true);
        const grenze = `slopdogs-${randomBytes(16).toString('hex')}`;
        const kopf = new TextEncoder().encode(
            `--${grenze}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(this.metadatenFuer(ziel, ordner))}\r\n` +
                `--${grenze}\r\nContent-Type: ${ziel.mimeType}\r\n\r\n`,
        );
        const fuss = new TextEncoder().encode(`\r\n--${grenze}--\r\n`);
        // Als Blob aus den Teilen: die Daten werden nicht in einen zweiten Puffer kopiert.
        const body = new Blob([kopf, daten, fuss]);
        const basis = ziel.ersetzeId ? `${DriveClient.UPLOAD}/${ziel.ersetzeId}` : DriveClient.UPLOAD;
        const roh = (await this.json(`${basis}?uploadType=multipart&fields=${encodeURIComponent(DriveClient.FELDER)}`, {
            method: ziel.ersetzeId ? 'PATCH' : 'POST',
            headers: { 'content-type': `multipart/related; boundary=${grenze}` },
            body,
            signal,
        })) as DriveRoh;
        return DriveClient.hochgeladen(roh);
    }

    private async starteSitzung(ziel: { name: string; mimeType: string; ersetzeId: string | null }, signal?: AbortSignal): Promise<string> {
        const ordner = ziel.ersetzeId ? null : await this.ordnerId(true);
        const basis = ziel.ersetzeId ? `${DriveClient.UPLOAD}/${ziel.ersetzeId}` : DriveClient.UPLOAD;
        const res = await this.fetchFn(`${basis}?uploadType=resumable&fields=${encodeURIComponent(DriveClient.FELDER)}`, {
            method: ziel.ersetzeId ? 'PATCH' : 'POST',
            headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': ziel.mimeType },
            body: JSON.stringify(this.metadatenFuer(ziel, ordner)),
            signal,
        });
        if (!res.ok) throw await DriveClient.fehlerAus(res);
        await DriveClient.verwirf(res);
        const ort = res.headers.get('location') ?? '';
        if (!ort.startsWith(`${DriveClient.UPLOAD}?`) && !ort.startsWith(`${DriveClient.UPLOAD}/`)) {
            throw new DriveFehler('drive_fehler', 'Drive lieferte keine gueltige Upload-Adresse.', 502);
        }
        return ort;
    }

    /** Ein Zwischenstueck senden; liefert, wie viele Bytes Drive insgesamt bestaetigt. Unvollstaendiges wird nachgesendet. */
    private async sendeStueck(
        sitzung: string,
        stueck: Uint8Array,
        start: number,
        gesamt: number | null,
        signal?: AbortSignal,
    ): Promise<number> {
        let offen = stueck;
        let position = start;
        for (let versuch = 0; offen.byteLength > 0; versuch++) {
            if (versuch > 3) throw new DriveFehler('drive_fehler', 'Drive nimmt das Stueck nicht an.', 502);
            const ende = position + offen.byteLength - 1;
            const res = await this.fetchFn(sitzung, {
                method: 'PUT',
                headers: { 'content-range': `bytes ${position}-${ende}/${gesamt ?? '*'}` },
                body: offen,
                signal,
            });
            if (res.status !== 308) {
                if (!res.ok) throw await DriveClient.fehlerAus(res);
                await DriveClient.verwirf(res);
                throw new DriveFehler('drive_fehler', 'Drive hat den Upload zu frueh abgeschlossen.', 502);
            }
            await DriveClient.verwirf(res);
            const bestaetigt = DriveClient.bestaetigtBis(res.headers.get('range'));
            if (bestaetigt < position) throw new DriveFehler('drive_fehler', 'Drive hat bestaetigte Bytes verloren.', 502);
            offen = offen.subarray(bestaetigt - position);
            position = bestaetigt;
        }
        return position;
    }

    private async sendeLetztes(
        sitzung: string,
        rest: Uint8Array,
        start: number,
        gesamt: number,
        signal?: AbortSignal,
    ): Promise<DriveDatei> {
        let offen = rest;
        let position = start;
        for (let versuch = 0; versuch <= 3; versuch++) {
            const bereich = offen.byteLength > 0 ? `bytes ${position}-${position + offen.byteLength - 1}/${gesamt}` : `bytes */${gesamt}`;
            const res = await this.fetchFn(sitzung, { method: 'PUT', headers: { 'content-range': bereich }, body: offen, signal });
            if (res.status === 200 || res.status === 201) return DriveClient.hochgeladen((await res.json().catch(() => ({}))) as DriveRoh);
            if (res.status !== 308) throw await DriveClient.fehlerAus(res);
            await DriveClient.verwirf(res);
            const bestaetigt = DriveClient.bestaetigtBis(res.headers.get('range'));
            if (bestaetigt < position) throw new DriveFehler('drive_fehler', 'Drive hat bestaetigte Bytes verloren.', 502);
            offen = offen.subarray(Math.min(offen.byteLength, bestaetigt - position));
            position = bestaetigt;
        }
        throw new DriveFehler('drive_fehler', 'Drive schliesst den Upload nicht ab.', 502);
    }

    /** Eine resumable Sitzung verwerfen (Drive antwortet 499). Wirft nie. */
    private async brichAb(sitzung: string): Promise<void> {
        try {
            const res = await this.fetchFn(sitzung, { method: 'DELETE' });
            await DriveClient.verwirf(res);
        } catch {
            // Eine nicht verworfene Sitzung verfaellt bei Drive nach einer Woche, ohne Datei.
        }
    }

    /** `Range: bytes=0-N` einer 308-Antwort → N+1; ohne Kopf hat Drive nichts. */
    private static bestaetigtBis(range: string | null): number {
        const m = range ? /^bytes=0-(\d+)$/.exec(range.trim()) : null;
        return m ? Number(m[1]) + 1 : 0;
    }

    // ------------------------------------------------------------------ Hilfen

    private async json(url: string, init: DriveAnfrage): Promise<unknown> {
        const res = await this.fetchFn(url, { ...init, signal: DriveClient.mitFrist(init.signal ?? undefined) });
        if (!res.ok) {
            const fehler = await DriveClient.fehlerAus(res);
            throw fehler;
        }
        const text = await res.text();
        if (!text) return {};
        try {
            return JSON.parse(text);
        } catch {
            throw new DriveFehler('drive_fehler', 'Drive lieferte keine lesbare Antwort.', 502);
        }
    }

    /** Haengt Drive, gibt ein JSON-Aufruf nach `JSON_FRIST_MS` auf (Streams und Upload-Stuecke haben keine Frist). */
    static readonly JSON_FRIST_MS = 30_000;

    private static mitFrist(signal: AbortSignal | undefined): AbortSignal {
        const frist = AbortSignal.timeout(DriveClient.JSON_FRIST_MS);
        if (!signal) return frist;
        const beide = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any;
        return beide ? beide([signal, frist]) : signal;
    }

    private static hochgeladen(roh: DriveRoh): DriveDatei {
        const datei = DriveClient.dateiAus(roh);
        if (!datei) throw new DriveFehler('drive_fehler', 'Drive lieferte nach dem Upload keine Datei.', 502);
        return datei;
    }

    /** Roh → DriveDatei; null, wenn es keine Datei von SlopDogs ist (kein Marker, Ordner, keine ID). */
    static dateiAus(roh: DriveRoh | null | undefined): DriveDatei | null {
        if (!roh || typeof roh.id !== 'string' || !DriveClient.ID_RX.test(roh.id)) return null;
        if (roh.appProperties?.[DriveClient.MARKER] !== 'datei') return null;
        if (roh.mimeType === DriveClient.ORDNER_MIME) return null;
        const groesse = typeof roh.size === 'string' && /^\d{1,15}$/.test(roh.size) ? Number(roh.size) : null;
        const oeffentlich = roh.appProperties?.[DriveClient.FREIGABE_PROPERTY];
        return {
            id: roh.id,
            name: typeof roh.name === 'string' ? roh.name : '',
            mimeType: typeof roh.mimeType === 'string' ? roh.mimeType : 'application/octet-stream',
            groesse,
            geaendert: typeof roh.modifiedTime === 'string' ? roh.modifiedTime : null,
            erstellt: typeof roh.createdTime === 'string' ? roh.createdTime : null,
            md5: typeof roh.md5Checksum === 'string' ? roh.md5Checksum : null,
            version: typeof roh.version === 'string' ? roh.version : null,
            oeffentlich: typeof oeffentlich === 'string' && DriveClient.OEFFENTLICH_RX.test(oeffentlich) ? oeffentlich : null,
        };
    }

    /** Aus einer Fehler-Antwort von Drive einen DriveFehler — nur Status und `reason`, nie der Rumpf. */
    static async fehlerAus(res: Response): Promise<DriveFehler> {
        let reason = '';
        try {
            const json = (await res.json()) as { error?: { errors?: { reason?: unknown }[] } };
            const r = json?.error?.errors?.[0]?.reason;
            if (typeof r === 'string' && /^[A-Za-z]{1,64}$/.test(r)) reason = r;
        } catch {
            // kein JSON
        }
        const s = res.status;
        if (s === 401) return new DriveFehler('verbindung_ungueltig', 'Google nimmt die Verbindung nicht an — bitte neu verbinden.', 401);
        if (s === 404) return new DriveFehler('nicht_gefunden', 'Datei nicht gefunden.', 404);
        if (s === 413) return new DriveFehler('zu_gross', 'Die Datei ist zu gross.', 413);
        if (s === 429 || reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded') {
            return new DriveFehler('drive_ausgelastet', 'Drive drosselt gerade — bitte spaeter noch einmal.', 503);
        }
        if (s === 403 && (reason === 'storageQuotaExceeded' || reason === 'quotaExceeded')) {
            return new DriveFehler('speicher_voll', 'Der Speicher im Google-Konto ist voll.', 507);
        }
        if (s === 403) return new DriveFehler('keine_rechte', `Drive verweigert den Zugriff${reason ? ` (${reason})` : ''}.`, 403);
        return new DriveFehler('drive_fehler', `Drive antwortet mit HTTP ${s}${reason ? ` (${reason})` : ''}.`, 502);
    }

    private static async verwirf(res: Response): Promise<void> {
        await res.body?.cancel().catch(() => undefined);
    }

    /** Hoechstens `max` Bytes aus einer Antwort; mehr → `zu_gross` (Body abgebrochen). */
    static async leseBegrenzt(res: Response, max: number): Promise<Uint8Array> {
        const puffer = new StueckPuffer();
        const reader = res.body?.getReader();
        if (!reader) return new Uint8Array(0);
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (puffer.laenge + value.byteLength > max) {
                await reader.cancel().catch(() => undefined);
                throw new DriveFehler('zu_gross', `Mehr als ${max} Bytes.`, 413);
            }
            puffer.haenge(value);
        }
        return puffer.nimm(puffer.laenge);
    }
}

/** Ein einzelner Puffer als asynchroner Strom. */
async function* einmal(daten: Uint8Array): AsyncIterable<Uint8Array> {
    yield daten;
}

/** Ein Puffer aus Teilen: anhaengen, vorne eine feste Laenge abnehmen — ohne bei jedem Teil alles zu kopieren. */
class StueckPuffer {
    private teile: Uint8Array[] = [];
    laenge = 0;

    haenge(teil: Uint8Array): void {
        if (teil.byteLength === 0) return;
        this.teile.push(teil);
        this.laenge += teil.byteLength;
    }

    nimm(anzahl: number): Uint8Array {
        const out = new Uint8Array(anzahl);
        let gefuellt = 0;
        while (gefuellt < anzahl) {
            const teil = this.teile[0];
            const brauche = anzahl - gefuellt;
            if (teil.byteLength <= brauche) {
                out.set(teil, gefuellt);
                gefuellt += teil.byteLength;
                this.teile.shift();
            } else {
                out.set(teil.subarray(0, brauche), gefuellt);
                this.teile[0] = teil.subarray(brauche);
                gefuellt += brauche;
            }
        }
        this.laenge -= anzahl;
        return out;
    }
}
