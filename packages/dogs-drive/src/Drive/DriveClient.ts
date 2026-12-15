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
 *
 * Dazu ein statischer Weg ohne Verbindung: `ladeOeffentlich` laedt eine in Drive fuer „Jeder mit dem Link“ freigegebene
 * Datei von https://drive.usercontent.google.com (Freigabe setzt `oeffentlichMachen`, nimmt `oeffentlichEntziehen`).
 *
 * Kennel-Ablage (0.3.0, Teil 7.9): `schreibeKennelDatei` legt im Unterordner `SlopDogs/<kennelId>` an oder ueberschreibt
 * dort die gleichnamige Ablage-Datei — nie loeschen, nie freigeben, nie ausserhalb dieses Ordners.
 */

import { randomBytes } from 'node:crypto';
import { oeffentlicheAdresse } from './dateiAusgabe';
import {
    DRIVE_MAX_BYTES,
    DriveFehler,
    type DriveAnfrage,
    type DriveDatei,
    type DriveFetch,
    type DriveHochladen,
    type OeffentlichFetch,
} from './driveTypes';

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

export interface DriveOeffentlichOptionen {
    /** Ein einzelner Bereich (`bytes=a-b`, `bytes=a-`, `bytes=-n`), an Google durchgereicht. */
    range?: string;
    signal?: AbortSignal;
    /** Die bekannte Groesse der Datei (Tabelle des Servers): Laenge bzw. Gesamtgroesse der Antwort muessen passen. */
    erwarteteGroesse?: number;
    /** Der bekannte Typ der Datei: nur dann darf die Antwort HTML sein. */
    erwarteterTyp?: string;
    /** Frist bis zu den Kopfzeilen (Tests); Standard `OEFFENTLICH_KOPF_FRIST_MS`. */
    kopfFristMs?: number;
}

/** Eine Datei, die ein Kennel-Lauf in seinen Ordner schreibt. */
export interface DriveKennelDatei {
    name: string;
    mimeType: string;
    inhalt: Uint8Array;
}

export interface DriveKennelErgebnis {
    name: string;
    groesse: number;
    /** Eine Ablage-Datei gleichen Namens im Kennel-Ordner wurde ueberschrieben. */
    ueberschrieben: boolean;
}

/** Was intern hochgeladen wird: Ziel-Ordner und Marker stehen fest, bevor der Upload beginnt. */
interface UploadZiel {
    name: string;
    mimeType: string;
    /** Ersetzen: die Drive-ID ist vom Aufrufer schon geprueft (Marker bzw. Kennel-Ordner). */
    ersetzeId: string | null;
    /** Neu anlegen: in diesem Ordner (null = Ordner „SlopDogs“) mit diesen appProperties. */
    elternId?: string | null;
    appProperties?: Record<string, string>;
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
    /**
     * Kennel-Ablage: Unterordner `slopdogs=kennel`, Dateien `slopdogs=datei`, beide mit `kennel=<id>`. Ablage-Dateien
     * sind normale SlopDogs-Dateien: der Besitzer sieht sie in `dateien_liste` und kann sie freigeben oder loeschen
     * (Void, Teil 7: er soll sehen, was Besucher in sein Drive schreiben). Ueberschrieben wird nur, was `kennel=<id>`
     * traegt und im Kennel-Ordner liegt — eigene Uploads ohne Kennel nie.
     */
    static readonly KENNEL_PROPERTY = 'kennel';
    static readonly KENNEL_ORDNER_MARKER = 'kennel';
    static readonly ABLAGE_MARKER = 'datei';
    /**
     * Teil 5: eine Datei, die der Besitzer selbst in den Kennel-Ordner gelegt hat (`herkunft=besitzer`). Die Kennel-Ablage
     * eines Laufs (auch Besucher, Teil 7.9) ueberschreibt sie nie — sie legt dann eine neue gleichen Namens an.
     */
    static readonly HERKUNFT_PROPERTY = 'herkunft';
    /** Kennel-IDs, wie der Server sie vergibt. */
    static readonly KENNEL_ID_RX = /^[A-Za-z0-9._-]{1,64}$/;
    /** Die oeffentliche Adresse einer freigegebenen Datei — setzt und entfernt nur der Server. */
    static readonly FREIGABE_PROPERTY = 'slopdogsOeffentlich';
    static readonly FELDER = 'id,name,mimeType,size,modifiedTime,createdTime,md5Checksum,version,trashed,appProperties';
    /** Der einzige Host fuer den oeffentlichen Download ohne Verbindung (`ladeOeffentlich`). */
    static readonly OEFFENTLICH_HOST = 'https://drive.usercontent.google.com';
    static readonly OEFFENTLICH_DOWNLOAD = `${DriveClient.OEFFENTLICH_HOST}/download`;
    /** So lange darf der oeffentliche Download bis zu den Kopfzeilen brauchen (gemessen 1,4-2,0 s). */
    static readonly OEFFENTLICH_KOPF_FRIST_MS = 10_000;
    private static readonly HTML_TYPEN: ReadonlySet<string> = new Set(['text/html', 'application/xhtml+xml']);
    private static readonly PERM_ID_RX = /^[A-Za-z0-9_-]{1,200}$/;
    private static readonly STUECK_BASIS = 256 * 1024;
    private static readonly ID_RX = /^[A-Za-z0-9_-]{10,200}$/;
    private static readonly MIME_RX = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;
    /** Die oeffentliche Adresse, wie sie geschrieben wird: nur `…/k/datei?datei=<id>` (0.4.0: `/f/` gibt es nicht mehr). */
    private static readonly OEFFENTLICH_RX = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?\/k\/datei\?datei=[A-Za-z0-9_-]{22}$/;
    /**
     * Gelesen wird auch die alte Form `…/f/<id>` (appProperty von dogs-drive < 0.4.0) — aber nie unveraendert gezeigt: aus
     * ihr kommen nur Ursprung und ID, die Adresse baut `oeffentlicheAdresse` neu (Gruppe 1 = Ursprung, 2/3 = ID).
     */
    private static readonly OEFFENTLICH_LESEN_RX =
        /^(https?:\/\/[a-z0-9.-]+(?::\d{1,5})?)(?:\/f\/([A-Za-z0-9_-]{22})|\/k\/datei\?datei=([A-Za-z0-9_-]{22}))$/;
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

    /**
     * Die Wurzel `SlopDogs` — nur ein Ordner, der dem Nutzer selbst gehoert (`'me' in owners`, `ownedByMe`): ein Ordner mit
     * denselben Markern, den jemand anderes mit ihm teilt, wird nie zur Wurzel (Teil 8, Nira).
     */
    private async findeOrdner(): Promise<string | null> {
        const q = `mimeType='${DriveClient.ORDNER_MIME}' and 'me' in owners and appProperties has { key='${DriveClient.MARKER}' and value='ordner' } and trashed=false`;
        const url = `${DriveClient.API}?${new URLSearchParams({ q, spaces: 'drive', orderBy: 'createdTime', pageSize: '10', fields: 'files(id,ownedByMe)' })}`;
        const json = (await this.json(url, { method: 'GET' })) as { files?: { id?: unknown; ownedByMe?: unknown }[] };
        return DriveClient.ersterEigener(json.files);
    }

    /** Die erste gueltige ID unter den Treffern, die dem Nutzer selbst gehoeren. */
    private static ersterEigener(files: { id?: unknown; ownedByMe?: unknown }[] | undefined): string | null {
        const id = files?.find((f) => f.ownedByMe === true && typeof f.id === 'string' && DriveClient.ID_RX.test(f.id))?.id;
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
        return this.listeMit(`trashed=false and appProperties has { key='${DriveClient.MARKER}' and value='datei' }`, optionen);
    }

    /**
     * Teil 5: die Dateien im Ordner eines Kennels (`SlopDogs/<kennel>`), neueste zuerst — Eltern = dieser Ordner, nicht der
     * Marker `kennel=` (eine hinausgeschobene Datei traegt ihn weiter). Gibt es den Ordner nicht: leer; Lesen legt nichts an.
     */
    async listeKennel(kennelId: string, optionen: { seite?: string | null; anzahl?: number } = {}): Promise<DriveListe> {
        const ordner = await this.kennelOrdnerFinden(kennelId);
        if (!ordner) return { dateien: [], naechsteSeite: null };
        const q = `'${DriveClient.queryText(ordner)}' in parents and trashed=false and appProperties has { key='${DriveClient.MARKER}' and value='datei' }`;
        return this.listeMit(q, optionen);
    }

    private async listeMit(q: string, optionen: { seite?: string | null; anzahl?: number }): Promise<DriveListe> {
        const anzahl = Math.max(1, Math.min(1000, Math.floor(optionen.anzahl ?? 100)));
        const params = new URLSearchParams({
            q,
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
        const name = DriveClient.pruefeName(ziel.name);
        const mimeType = DriveClient.pruefeMimeType(ziel.mimeType);
        const ersetzeId = ziel.ersetzeId ? DriveClient.pruefeId(ziel.ersetzeId) : null;
        const kennel = ziel.kennel === undefined ? null : DriveClient.pruefeKennelId(ziel.kennel);
        if (ersetzeId) await this.metadaten(ersetzeId, optionen.signal);
        const intern: UploadZiel =
            kennel && !ersetzeId
                ? {
                      name,
                      mimeType,
                      ersetzeId,
                      elternId: await this.kennelOrdnerId(kennel),
                      appProperties: {
                          [DriveClient.MARKER]: DriveClient.ABLAGE_MARKER,
                          [DriveClient.KENNEL_PROPERTY]: kennel,
                          [DriveClient.HERKUNFT_PROPERTY]: 'besitzer',
                      },
                  }
                : { name, mimeType, ersetzeId };
        return DriveClient.hochgeladen(await this.ladeHochIntern(intern, quelle, optionen));
    }

    /** Der Upload selbst; Name, Typ und Ersetzen hat der Aufrufer geprueft. Liefert Drives Antwort (mit gueltiger ID). */
    private async ladeHochIntern(ziel: UploadZiel, quelle: AsyncIterable<Uint8Array>, optionen: DriveStromOptionen): Promise<DriveRoh> {
        const max = optionen.maxBytes ?? DRIVE_MAX_BYTES;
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
                    sitzung ??= await this.starteSitzung(ziel, optionen.signal);
                    gesendet = await this.sendeStueck(sitzung, puffer.nimm(this.stueckBytes), gesendet, null, optionen.signal);
                }
            }
            if (!sitzung) return await this.multipart(ziel, puffer.nimm(puffer.laenge), optionen.signal);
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
     * Base-Dog — die Wahrheit fuer `/k/datei?datei=` ist die Tabelle des Servers.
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

    // ------------------------------------------------------------------ Kennel-Ablage (Teil 7.9)

    /**
     * Eine Datei eines Kennel-Laufs ablegen: im Unterordner `SlopDogs/<kennelId>` (gefunden ueber `slopdogs=kennel` und
     * `kennel=<id>` im Ordner „SlopDogs“, sonst angelegt) eine neue Datei anlegen — oder die Ablage-Datei gleichen Namens
     * dort ueberschreiben (`slopdogs=datei`, `kennel=<id>`, Eltern = dieser Ordner). Nie loeschen, nie freigeben, nie
     * ausserhalb dieses Ordners; hoechstens `DRIVE_MAX_BYTES`.
     */
    async schreibeKennelDatei(
        kennelId: string,
        datei: DriveKennelDatei,
        signal?: AbortSignal,
        optionen: { darfErsetzen?: (driveFileId: string) => Promise<boolean> } = {},
    ): Promise<DriveKennelErgebnis> {
        const kennel = DriveClient.pruefeKennelId(kennelId);
        const name = DriveClient.pruefeName(datei.name);
        const mimeType = DriveClient.pruefeMimeType(datei.mimeType);
        if (!ArrayBuffer.isView(datei.inhalt) || Object.prototype.toString.call(datei.inhalt) !== '[object Uint8Array]')
            throw new DriveFehler('ungueltig', 'Der Inhalt muss aus Bytes bestehen.', 400);
        if (datei.inhalt.byteLength > DRIVE_MAX_BYTES)
            throw new DriveFehler('zu_gross', `Hoechstens ${DRIVE_MAX_BYTES} Bytes je Datei.`, 413);
        const ordner = await this.kennelOrdnerId(kennel);
        const kandidat = await this.findeAblage(ordner, kennel, name);
        // Darf diese Datei ersetzt werden (z. B. nicht freigegeben)? Sonst eine neue gleichen Namens.
        const vorhanden = kandidat && (!optionen.darfErsetzen || (await optionen.darfErsetzen(kandidat))) ? kandidat : null;
        const ziel: UploadZiel = vorhanden
            ? { name, mimeType, ersetzeId: vorhanden }
            : {
                  name,
                  mimeType,
                  ersetzeId: null,
                  elternId: ordner,
                  appProperties: { [DriveClient.MARKER]: DriveClient.ABLAGE_MARKER, [DriveClient.KENNEL_PROPERTY]: kennel },
              };
        await this.ladeHochIntern(ziel, einmal(datei.inhalt), { maxBytes: DRIVE_MAX_BYTES, signal });
        return { name, groesse: datei.inhalt.byteLength, ueberschrieben: vorhanden !== null };
    }

    /** Eine Kennel-ID, wie der Server sie vergibt (`[A-Za-z0-9._-]`, 1-64); sonst `ungueltig`. */
    static pruefeKennelId(id: unknown): string {
        if (typeof id !== 'string' || !DriveClient.KENNEL_ID_RX.test(id) || id === '.' || id === '..')
            throw new DriveFehler('ungueltig', 'Keine gueltige Kennel-ID.', 400);
        return id;
    }

    /** Text in einem Drive-Query (`'…'`): Backslash und Hochkomma maskiert. */
    static queryText(wert: string): string {
        return wert.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    }

    /** Der Unterordner des Kennels im Ordner „SlopDogs“; legt beide an, wenn sie fehlen. Bei mehreren gilt der aelteste. */
    async kennelOrdnerId(kennelId: string): Promise<string> {
        const kennel = DriveClient.pruefeKennelId(kennelId);
        const wurzel = (await this.ordnerId(true))!;
        const id = await this.sucheKennelOrdner(wurzel, kennel);
        if (id) return id;
        const neu = (await this.json(`${DriveClient.API}?fields=id`, {
            method: 'POST',
            headers: { 'content-type': 'application/json; charset=UTF-8' },
            body: JSON.stringify({
                name: kennel,
                mimeType: DriveClient.ORDNER_MIME,
                parents: [wurzel],
                appProperties: { [DriveClient.MARKER]: DriveClient.KENNEL_ORDNER_MARKER, [DriveClient.KENNEL_PROPERTY]: kennel },
            }),
        })) as { id?: unknown };
        return DriveClient.pruefeId(neu.id);
    }

    /** Teil 5: der Unterordner des Kennels, nur suchen (aelteste Wurzel, aeltester Ordner) — legt nie etwas an. */
    async kennelOrdnerFinden(kennelId: string): Promise<string | null> {
        const kennel = DriveClient.pruefeKennelId(kennelId);
        const wurzel = await this.ordnerId(false);
        return wurzel ? this.sucheKennelOrdner(wurzel, kennel) : null;
    }

    private async sucheKennelOrdner(wurzel: string, kennel: string): Promise<string | null> {
        const q =
            `mimeType='${DriveClient.ORDNER_MIME}' and '${DriveClient.queryText(wurzel)}' in parents and 'me' in owners` +
            ` and appProperties has { key='${DriveClient.MARKER}' and value='${DriveClient.KENNEL_ORDNER_MARKER}' }` +
            ` and appProperties has { key='${DriveClient.KENNEL_PROPERTY}' and value='${DriveClient.queryText(kennel)}' } and trashed=false`;
        const url = `${DriveClient.API}?${new URLSearchParams({ q, spaces: 'drive', orderBy: 'createdTime', pageSize: '10', fields: 'files(id,ownedByMe)' })}`;
        const json = (await this.json(url, { method: 'GET' })) as { files?: { id?: unknown; ownedByMe?: unknown }[] };
        return DriveClient.ersterEigener(json.files);
    }

    /** Die Ablage-Datei dieses Namens im Kennel-Ordner (aelteste zuerst); null, wenn es keine gibt. */
    private async findeAblage(ordner: string, kennel: string, name: string): Promise<string | null> {
        const q =
            `'${DriveClient.queryText(ordner)}' in parents and name='${DriveClient.queryText(name)}'` +
            ` and appProperties has { key='${DriveClient.MARKER}' and value='${DriveClient.ABLAGE_MARKER}' }` +
            ` and appProperties has { key='${DriveClient.KENNEL_PROPERTY}' and value='${DriveClient.queryText(kennel)}' } and trashed=false`;
        const url = `${DriveClient.API}?${new URLSearchParams({ q, spaces: 'drive', orderBy: 'createdTime', pageSize: '10', fields: 'files(id,name,parents,mimeType,appProperties)' })}`;
        const json = (await this.json(url, { method: 'GET' })) as {
            files?: {
                id?: unknown;
                name?: unknown;
                parents?: unknown;
                mimeType?: unknown;
                appProperties?: Record<string, unknown> | null;
            }[];
        };
        // Doppelt geprueft: nur, was wirklich in diesem Ordner liegt, den Marker traegt und so heisst.
        const treffer = (json.files ?? []).find(
            (f) =>
                typeof f.id === 'string' &&
                DriveClient.ID_RX.test(f.id) &&
                f.name === name &&
                f.mimeType !== DriveClient.ORDNER_MIME &&
                Array.isArray(f.parents) &&
                f.parents.includes(ordner) &&
                f.appProperties?.[DriveClient.MARKER] === DriveClient.ABLAGE_MARKER &&
                f.appProperties?.[DriveClient.KENNEL_PROPERTY] === kennel &&
                // Eine vom Besitzer freigegebene Datei wird nie ueberschrieben (Review N1): sonst waere fremder Inhalt
                // sofort unter seiner oeffentlichen Adresse. Dann legt der Lauf eine neue Datei gleichen Namens an.
                !f.appProperties?.[DriveClient.FREIGABE_PROPERTY] &&
                // Teil 5: was der Besitzer selbst in den Kennel-Ordner gelegt hat, ueberschreibt kein Lauf.
                f.appProperties?.[DriveClient.HERKUNFT_PROPERTY] !== 'besitzer',
        );
        return typeof treffer?.id === 'string' ? treffer.id : null;
    }

    // ------------------------------------------------------------------ Freigabe in Drive (nur Server)

    /**
     * Die Datei in Drive fuer „Jeder mit dem Link“ lesbar machen (`type: anyone`, `role: reader`, nicht auffindbar).
     * Danach laedt `ladeOeffentlich` sie ohne Verbindung. Idempotent: besteht schon eine `anyone`-Berechtigung, bleibt
     * sie, wie sie ist (keine zweite). Nur Dateien von SlopDogs (Marker); mit `drive.file` erlaubt (permissions.create).
     */
    async oeffentlichMachen(id: string): Promise<void> {
        await this.metadaten(id);
        if ((await this.anyoneBerechtigungen(id)).length > 0) return;
        await this.json(`${DriveClient.API}/${DriveClient.pruefeId(id)}/permissions?fields=id`, {
            method: 'POST',
            headers: { 'content-type': 'application/json; charset=UTF-8' },
            body: JSON.stringify({ type: 'anyone', role: 'reader', allowFileDiscovery: false }),
        });
    }

    /**
     * Jede `anyone`-Berechtigung der Datei loeschen — danach liefert der oeffentliche Download nichts mehr. Idempotent:
     * ohne solche Berechtigung passiert nichts; eine schon geloeschte (404) gilt als erledigt. Fehlt die Datei selbst,
     * wirft es `nicht_gefunden` (der Aufrufer entscheidet, ob das „nicht oeffentlich“ heisst).
     */
    async oeffentlichEntziehen(id: string): Promise<void> {
        for (const permId of await this.anyoneBerechtigungen(id)) {
            try {
                await this.json(`${DriveClient.API}/${DriveClient.pruefeId(id)}/permissions/${permId}`, { method: 'DELETE' });
            } catch (err) {
                if (!(err instanceof DriveFehler && err.code === 'nicht_gefunden')) throw err;
            }
        }
    }

    /** Die IDs der `anyone`-Berechtigungen einer Datei (gepruefte Zeichen, nie ungeprueft in eine Adresse). */
    private async anyoneBerechtigungen(id: string): Promise<string[]> {
        const ids: string[] = [];
        let seite: string | null = null;
        for (let runde = 0; runde < 20; runde++) {
            const params = new URLSearchParams({ fields: 'nextPageToken,permissions(id,type)', pageSize: '100' });
            if (seite) params.set('pageToken', seite);
            const json = (await this.json(`${DriveClient.API}/${DriveClient.pruefeId(id)}/permissions?${params}`, { method: 'GET' })) as {
                permissions?: { id?: unknown; type?: unknown }[];
                nextPageToken?: unknown;
            };
            for (const p of json.permissions ?? []) {
                if (p.type === 'anyone' && typeof p.id === 'string' && DriveClient.PERM_ID_RX.test(p.id)) ids.push(p.id);
            }
            seite = typeof json.nextPageToken === 'string' && /^[\x21-\x7e]{1,2048}$/.test(json.nextPageToken) ? json.nextPageToken : null;
            if (!seite) break;
        }
        return ids;
    }

    // ------------------------------------------------------------------ Oeffentlich laden (ohne Verbindung)

    /**
     * Eine in Drive oeffentlich freigegebene Datei OHNE Verbindung laden (kein Token, kein Schluessel, keine Cookies):
     * `GET https://drive.usercontent.google.com/download?id=<id>&export=download`. Gemessen 14.12.: 200 ohne Umleitung,
     * `Content-Disposition: attachment`, Range → 206 mit `Content-Range`, ausserhalb → 416, unbekannt/privat → 404 (HTML).
     *
     * Der Weg ist bei Google nicht offiziell dokumentiert. Deshalb wird die Antwort streng geprueft, und jede Abweichung
     * ist ein Fehlschlag (DriveFehler) — nie wird etwas anderes als die Datei zurueckgegeben:
     *   - nur dieser Host, keine Umleitung (jede 3xx scheitert), die Drive-ID per Regex geprueft, ungepackt (identity);
     *   - nur 200 oder 206; 206 nur auf eine Range-Anfrage, mit passendem Start und passender Gesamtgroesse;
     *   - `Content-Disposition: attachment` muss da sein (Googles Hinweis-, Fehler-, Virus- und Quota-Seiten haben es nicht);
     *   - HTML (`text/html`, `application/xhtml+xml`) nur, wenn genau dieser Typ erwartet wird;
     *   - mit `erwarteteGroesse`: Laenge (200) bzw. Gesamtgroesse und Teil-Laenge (206) muessen stimmen.
     * Bis die Kopfzeilen da sind, gilt eine Frist (`OEFFENTLICH_KOPF_FRIST_MS`); der Body selbst hat keine.
     * Fehlermeldungen nennen die Drive-ID nie.
     */
    static async ladeOeffentlich(driveId: string, fetchFn: OeffentlichFetch, optionen: DriveOeffentlichOptionen = {}): Promise<Response> {
        const id = DriveClient.pruefeId(driveId);
        const range = optionen.range ? DriveClient.pruefeRange(optionen.range) : null;
        const url = `${DriveClient.OEFFENTLICH_DOWNLOAD}?${new URLSearchParams({ id, export: 'download' })}`;
        const frist = new AbortController();
        const uhr = setTimeout(() => frist.abort(), optionen.kopfFristMs ?? DriveClient.OEFFENTLICH_KOPF_FRIST_MS);
        const weiter = () => frist.abort();
        optionen.signal?.addEventListener('abort', weiter, { once: true });
        if (optionen.signal?.aborted) frist.abort();
        let res: Response;
        try {
            res = await fetchFn(url, {
                method: 'GET',
                // Ungepackt: die Laengenpruefung gilt den Bytes der Datei, nicht einer Kompression unterwegs.
                headers: range ? { range, 'accept-encoding': 'identity' } : { 'accept-encoding': 'identity' },
                redirect: 'manual',
                credentials: 'omit',
                signal: frist.signal,
            });
        } catch {
            optionen.signal?.removeEventListener('abort', weiter);
            throw new DriveFehler('oeffentlich_nicht_erreichbar', 'Der oeffentliche Download antwortet nicht.', 504);
        } finally {
            clearTimeout(uhr);
        }
        // Bricht der Aufrufer spaeter ab, bricht auch der Body ab (das Signal bleibt bis dahin verbunden).
        try {
            DriveClient.pruefeOeffentlich(res, range, optionen);
            return res;
        } catch (err) {
            optionen.signal?.removeEventListener('abort', weiter);
            await DriveClient.verwirf(res);
            throw err;
        }
    }

    private static pruefeOeffentlich(res: Response, range: string | null, optionen: DriveOeffentlichOptionen): void {
        const s = res.status;
        if (s === 416) throw new DriveFehler('bereich_ungueltig', 'Der verlangte Bereich liegt ausserhalb der Datei.', 416);
        if (s === 429 || s === 503) throw new DriveFehler('drive_ausgelastet', 'Der oeffentliche Download drosselt gerade.', 503);
        if (s >= 300 && s < 400) throw new DriveFehler('nicht_oeffentlich', 'Der oeffentliche Download leitet um.', 404);
        if (s === 401 || s === 403 || s === 404) throw new DriveFehler('nicht_oeffentlich', 'Die Datei ist nicht oeffentlich.', 404);
        if (s !== 200 && s !== 206) throw new DriveFehler('drive_fehler', `Der oeffentliche Download antwortet mit HTTP ${s}.`, 502);
        if (s === 206 && !range) throw DriveClient.keineDatei('Teilantwort ohne Bereich');

        const kodierung = (res.headers.get('content-encoding') ?? '').trim().toLowerCase();
        if (kodierung && kodierung !== 'identity') throw DriveClient.keineDatei('gepackt');
        const disposition = (res.headers.get('content-disposition') ?? '').trim();
        if (!/^attachment(\s*;|$)/i.test(disposition)) throw DriveClient.keineDatei('kein Download');
        const typ = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
        const erwartet = (optionen.erwarteterTyp ?? '').split(';')[0].trim().toLowerCase();
        if (DriveClient.HTML_TYPEN.has(typ) && typ !== erwartet) throw DriveClient.keineDatei('HTML statt Datei');

        // Ohne bekannte Groesse (Teil 7: der Inhalt kann sich in Drive aendern) gilt die Gesamtgroesse aus Content-Range;
        // Start, Ende und Teil-Laenge eines 206 werden trotzdem gegen den verlangten Bereich geprueft.
        const erwartet200 = optionen.erwarteteGroesse;
        const laenge = DriveClient.zahl(res.headers.get('content-length'));
        if (s === 200) {
            if (erwartet200 !== undefined && laenge !== erwartet200) throw DriveClient.keineDatei('Laenge passt nicht');
            return;
        }
        const cr = /^bytes (\d{1,15})-(\d{1,15})\/(\d{1,15})$/.exec((res.headers.get('content-range') ?? '').trim());
        if (!cr || (erwartet200 !== undefined && Number(cr[3]) !== erwartet200)) throw DriveClient.keineDatei('Bereich passt nicht');
        const groesse = Number(cr[3]);
        const start = Number(cr[1]);
        const ende = Number(cr[2]);
        const verlangt = /^bytes=(\d*)-(\d*)$/.exec(range!)!;
        const startVerlangt = verlangt[1] === '' ? Math.max(0, groesse - Number(verlangt[2])) : Number(verlangt[1]);
        const endeVerlangt = verlangt[1] === '' || verlangt[2] === '' ? groesse - 1 : Math.min(Number(verlangt[2]), groesse - 1);
        if (start !== startVerlangt || ende < start || ende > endeVerlangt) throw DriveClient.keineDatei('Bereich passt nicht');
        if (laenge !== null && laenge !== ende - start + 1) throw DriveClient.keineDatei('Teil-Laenge passt nicht');
    }

    private static keineDatei(grund: string): DriveFehler {
        return new DriveFehler('keine_datei', `Der oeffentliche Download lieferte nicht die Datei (${grund}).`, 502);
    }

    private static zahl(raw: string | null): number | null {
        return raw !== null && /^\d{1,15}$/.test(raw.trim()) ? Number(raw.trim()) : null;
    }

    /** Ein einzelner Bereich (bytes=a-b, bytes=a-, bytes=-n); sonst `bereich_ungueltig`. */
    private static pruefeRange(range: string): string {
        if (!/^bytes=(\d{1,15}-\d{0,15}|-\d{1,15})$/.test(range))
            throw new DriveFehler('bereich_ungueltig', 'Nur ein einzelner Bereich (bytes=a-b).', 416);
        return range;
    }

    // ------------------------------------------------------------------ Upload intern

    private metadatenFuer(ziel: UploadZiel, ordner: string | null): Record<string, unknown> {
        return ziel.ersetzeId
            ? { name: ziel.name, mimeType: ziel.mimeType }
            : {
                  name: ziel.name,
                  mimeType: ziel.mimeType,
                  parents: [ordner],
                  appProperties: ziel.appProperties ?? { [DriveClient.MARKER]: 'datei' },
              };
    }

    /** Der Eltern-Ordner einer neuen Datei: der vorgegebene, sonst „SlopDogs“ (angelegt, wenn er fehlt). */
    private async elternFuer(ziel: UploadZiel): Promise<string | null> {
        if (ziel.ersetzeId) return null;
        return ziel.elternId ?? (await this.ordnerId(true));
    }

    private async multipart(ziel: UploadZiel, daten: Uint8Array, signal?: AbortSignal): Promise<DriveRoh> {
        const ordner = await this.elternFuer(ziel);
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
        return DriveClient.mitId(roh);
    }

    private async starteSitzung(ziel: UploadZiel, signal?: AbortSignal): Promise<string> {
        const ordner = await this.elternFuer(ziel);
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

    private async sendeLetztes(sitzung: string, rest: Uint8Array, start: number, gesamt: number, signal?: AbortSignal): Promise<DriveRoh> {
        let offen = rest;
        let position = start;
        for (let versuch = 0; versuch <= 3; versuch++) {
            const bereich = offen.byteLength > 0 ? `bytes ${position}-${position + offen.byteLength - 1}/${gesamt}` : `bytes */${gesamt}`;
            const res = await this.fetchFn(sitzung, { method: 'PUT', headers: { 'content-range': bereich }, body: offen, signal });
            if (res.status === 200 || res.status === 201) return DriveClient.mitId((await res.json().catch(() => ({}))) as DriveRoh);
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

    /** Drives Antwort nach einem Upload: mit gueltiger ID, sonst `drive_fehler`. */
    private static mitId(roh: DriveRoh): DriveRoh {
        if (!roh || typeof roh.id !== 'string' || !DriveClient.ID_RX.test(roh.id))
            throw new DriveFehler('drive_fehler', 'Drive lieferte nach dem Upload keine Datei.', 502);
        return roh;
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
        const oeffentlich = DriveClient.oeffentlichAusProperty(roh.appProperties?.[DriveClient.FREIGABE_PROPERTY]);
        return {
            id: roh.id,
            name: typeof roh.name === 'string' ? roh.name : '',
            mimeType: typeof roh.mimeType === 'string' ? roh.mimeType : 'application/octet-stream',
            groesse,
            geaendert: typeof roh.modifiedTime === 'string' ? roh.modifiedTime : null,
            erstellt: typeof roh.createdTime === 'string' ? roh.createdTime : null,
            md5: typeof roh.md5Checksum === 'string' ? roh.md5Checksum : null,
            version: typeof roh.version === 'string' ? roh.version : null,
            oeffentlich,
        };
    }

    /**
     * Die Anzeige-Adresse aus der appProperty: neu gebaut aus der ID (`oeffentlicheAdresse`), mit der Basis des Plugin-Hosts
     * oder ersatzweise dem gespeicherten Ursprung — eine alte `/f/`-Adresse kommt so nie mehr heraus. Unbekanntes: null.
     */
    static oeffentlichAusProperty(raw: unknown): string | null {
        if (typeof raw !== 'string') return null;
        const m = DriveClient.OEFFENTLICH_LESEN_RX.exec(raw);
        if (!m) return null;
        return oeffentlicheAdresse(m[2] ?? m[3], m[1]);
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

    /**
     * Hoechstens `max` Bytes aus einer Antwort; mehr → `zu_gross` (Body abgebrochen). Mit `signal`: bricht es ab, wird
     * der Body abgebrochen und es wirft `drive_fehler` (503) — auch wenn der Strom selbst das Signal nicht kennt (ein fetch,
     * das es nicht an den Body weiterreicht). Nie wird ein abgeschnittener Inhalt geliefert.
     */
    static async leseBegrenzt(res: Response, max: number, signal?: AbortSignal): Promise<Uint8Array> {
        const puffer = new StueckPuffer();
        const reader = res.body?.getReader();
        const abgebrochen = () => new DriveFehler('drive_fehler', 'Das Laden wurde abgebrochen (Frist oder Laufende).', 503);
        if (signal?.aborted) {
            await reader?.cancel().catch(() => undefined);
            throw abgebrochen();
        }
        if (!reader) return new Uint8Array(0);
        const brichAb = () => void reader.cancel().catch(() => undefined);
        signal?.addEventListener('abort', brichAb, { once: true });
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (signal?.aborted) throw abgebrochen();
                if (done) break;
                if (puffer.laenge + value.byteLength > max) {
                    await reader.cancel().catch(() => undefined);
                    throw new DriveFehler('zu_gross', `Mehr als ${max} Bytes.`, 413);
                }
                puffer.haenge(value);
            }
        } catch (err) {
            if (signal?.aborted) throw abgebrochen();
            throw err;
        } finally {
            signal?.removeEventListener('abort', brichAb);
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
