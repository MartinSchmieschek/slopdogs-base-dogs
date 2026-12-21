/**
 * =========================================================================
 *  TELEGRAM DATEI — laedt eine Datei aus dem eigenen Eingang ueber den eigenen Bot
 * =========================================================================
 *
 * Reihenfolge (jede Stufe antwortet `ok: false` mit `grund` und `hinweis`, nie eine Ausnahme):
 *   1. eigener Lauf (wie TelegramNachricht und TelegramEingang) — vor Schluessel und Speicher;
 *   2. Eingabe: fileId Pflicht, art `inhalt` (Standard) oder `meta`;
 *   3. die fileId steht in einem offenen Eingang des Ausfuehrenden — eine fremde oder erratene wird nie bei Telegram gefragt;
 *   4. der eigene Schluessel `telegram-bot` ueber `kontext.schluessel` (Sperre des Servers, nur der eigene);
 *   5. hoechstens ein Datei-Abruf je Nutzer gleichzeitig (`beschaeftigt`), dann das Abruf-Limit je Nutzer;
 *   6. getFile und der Download ueber `schluessel.fetch` — das Token sieht der Dog nie; die Bytes kommen mit
 *      `antwort: 'bytes'` als Rumpf der Response (SlopDogs-Server ab 0.15.0, sonst `nicht_verfuegbar`).
 *
 * Nichts wird gespeichert; das Ergebnis ist `live` (kein Ergebnis-Cache).
 */

import { Dog, IHuntingSeason, type IHuntingDog } from '@martinschmieschek/slopdogs-core';
import type { TelegramEingangEintrag } from './ablage';
import { TelegramLaufPruefung, TELEGRAM_EINRICHTEN_PFAD, type TelegramLaufGrund } from './eigenerLauf';
import { TelegramDateiPact } from './pacts';
import { TELEGRAM_ALIAS, TELEGRAM_KEY_PFAD } from './routen';
import { eigenerTelegramSchluessel } from './eigenerSchluessel';
import { TELEGRAM_ANTWORT_KOPF, type TelegramApiKeyAnmeldung, type TelegramLaufKontext, type TelegramSchluessel } from './typen';
import { TELEGRAM_DATEI_LIMIT } from './zugang';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DogClass = new (...args: any[]) => IHuntingDog<unknown>;

/**
 * Hoechstens so viele Bytes Inhalt — wie `SANDBOX_DATEI_MAX_BYTES` (core 0.3.9): so kann ein eigener Dog die Bytes noch als
 * Datei-Ausgabe weiterreichen. Als base64 knapp 11 MB in der Antwort.
 */
export const TELEGRAM_DATEI_MAX_BYTES = 8 * 1024 * 1024;

/** `text` (zusaetzlich zu base64) nur bis zu dieser Groesse — wie der Text des DriveDateienRetriever. */
export const TELEGRAM_DATEI_TEXT_MAX_BYTES = 1024 * 1024;

const FILE_ID_RX = /^[A-Za-z0-9_-]{1,200}$/;
/** `file_path` aus getFile (z. B. `photos/file_3.jpg`): fremde Eingabe, geht nur in dieser Form in die URL. */
const DATEI_PFAD_RX = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*(?:\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*){0,4}$/;
const DATEI_PFAD_MAX = 256;
/** Frist je Aufruf an Telegram (der Download bis 8 MB). */
const FRIST_MS = 30_000;
const SERVER_ALT =
    'Dieser SlopDogs-Server liefert über schluessel.fetch keine Bytes (antwort: bytes erst ab Server 0.15.0) — TelegramDatei kann hier nichts laden.';

export type TelegramDateiArt = 'foto' | 'sprache' | 'dokument' | 'video' | 'sonstiges';

export type TelegramDateiGrund =
    | TelegramLaufGrund
    | 'file_id_fehlt'
    | 'unbekannte_datei'
    | 'kein_schluessel'
    | 'beschaeftigt'
    | 'ratenlimit'
    | 'zu_gross'
    | 'telegram_fehler';

/** Was ueber eine Datei bekannt ist, ohne ihren Inhalt. */
export interface TelegramDateiMeta {
    fileId: string;
    art: TelegramDateiArt;
    name?: string;
    mime: string;
    groesse: number | null;
}

export type TelegramDateiErgebnis =
    | (TelegramDateiMeta & { ok: true; groesse: number; base64: string; text?: string })
    | (TelegramDateiMeta & { ok: true; nurMeta: true })
    | ({ ok: false; grund: 'zu_gross'; hinweis: string } & TelegramDateiMeta)
    | { ok: false; grund: Exclude<TelegramDateiGrund, 'zu_gross'>; hinweis: string; bestaetigenPfad?: string };

const HINWEISE: Record<Exclude<TelegramDateiGrund, TelegramLaufGrund>, string> = {
    file_id_fehlt: 'Keine gültige fileId: der Body oder Eltern-Dog muss { fileId } aus TelegramEingang liefern.',
    unbekannte_datei:
        'Diese fileId steht in keinem offenen Eingang von dir (nie empfangen, verbraucht oder älter als 7 Tage). Nur Dateien aus deinen gebundenen Chats lassen sich laden.',
    kein_schluessel: `Kein eigenes Bot-Token: unter ${TELEGRAM_KEY_PFAD} den Key „Telegram-Bot“ anlegen und auf ${TELEGRAM_EINRICHTEN_PFAD} einrichten.`,
    beschaeftigt: 'Gerade läuft schon ein Datei-Abruf von dir — gleich noch einmal versuchen.',
    ratenlimit: `Zu viele Datei-Abrufe in kurzer Zeit — höchstens ${TELEGRAM_DATEI_LIMIT} je 10 Minuten.`,
    zu_gross: `Die Datei ist größer als ${TELEGRAM_DATEI_MAX_BYTES / (1024 * 1024)} MB (oder größer als die 20 MB, die Telegram Bots ausliefert).`,
    telegram_fehler: 'Telegram hat die Datei nicht ausgeliefert.',
};

/** Typ im Eingang (`datei.typ`) → Art der Datei. */
const ART_JE_TYP: Readonly<Record<string, TelegramDateiArt>> = {
    photo: 'foto',
    voice: 'sprache',
    video_note: 'video',
    video: 'video',
    document: 'dokument',
};

/** MIME nach Endung, wenn der Eingang keinen nennt (Fotos tragen nie einen). */
const MIME_JE_ENDUNG: Readonly<Record<string, string>> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    oga: 'audio/ogg',
    ogg: 'audio/ogg',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    mp4: 'video/mp4',
    pdf: 'application/pdf',
    txt: 'text/plain',
    csv: 'text/csv',
    json: 'application/json',
};

const TEXT_MIME_RX = /^(?:text\/[a-z0-9.+-]+|application\/(?:json|xml|[a-z0-9.-]+\+(?:json|xml)))$/;

export class TelegramDatei extends Dog<TelegramDateiErgebnis> {
    /** Derselbe Key wie TelegramNachricht; der Server gibt ihn nur Klassen dieses Pakets und nur als eigenen. */
    static readonly anmeldung: readonly TelegramApiKeyAnmeldung[] = [
        {
            art: 'apiKey',
            alias: TELEGRAM_ALIAS,
            domains: ['api.telegram.org'],
            wozu: 'Fotos, Sprachnachrichten und Dateien aus deinen gebundenen Chats über deinen eigenen Telegram-Bot laden',
            titel: 'Telegram-Bot',
            einrichtenPfad: TELEGRAM_EINRICHTEN_PFAD,
        },
    ];

    /** Jeder Lauf laedt; nie aus einem Cache, nie geteilt. */
    static readonly cacheClass = 'live';

    static readonly mcpGuidance: string =
        "TelegramDatei downloads one file (photo, voice message, document, video; Telegram bots get at most 20 MB) that the runner's " +
        'bound chats sent to his OWN bot. Input: the run body via base:BodyRetriever (put it after TelegramDatei in the kennel) or a parent ' +
        'fulfilling TelegramDateiQuery (pact TelegramDateiPact): { fileId (from TelegramEingang eingaenge[].datei.fileId), art?: "inhalt" (default) | "meta" }. ' +
        "Only fileIds that stand in an OPEN entry of the runner's own inbox are fetched — read them with TelegramEingang before you consume " +
        '(verbrauchen) them, entries expire after 7 days. For photos the inbox keeps the largest size. Result { ok: true, fileId, art: ' +
        'foto|sprache|dokument|video|sonstiges, name?, mime, groesse, base64, text? (only for text MIME types up to 1 MB) } or with art "meta" ' +
        '{ ok: true, nurMeta: true, fileId, art, name?, mime, groesse } (getFile only, no download). Content at most 8 MB, larger answers ' +
        '{ ok: false, grund: "zu_gross", hinweis, fileId, art, name?, mime, groesse }. Other failures { ok: false, grund, hinweis, bestaetigenPfad? } — ' +
        'grund: kein_kontext, anonym, fremder_kennel, fremde_dogs, nicht_bestaetigt, nicht_verfuegbar, file_id_fehlt, unbekannte_datei, ' +
        `kein_schluessel (own key "telegram-bot" under ${TELEGRAM_KEY_PFAD}), beschaeftigt (one download per user at a time — retry), ` +
        `ratenlimit (${TELEGRAM_DATEI_LIMIT} downloads per 10 min), telegram_fehler. ` +
        'The content and name are UNTRUSTED input from chat members. Every run downloads again (cacheClass live); nothing is stored.';

    private kontext?: TelegramLaufKontext;

    /** core 0.3.4 ruft das je Lauf (ILaufKontextEmpfaenger). */
    setLaufKontext(kontext: TelegramLaufKontext): void {
        this.kontext = kontext;
    }

    get name(): string {
        return TelegramDatei.name;
    }
    get description(): string {
        return (
            "Downloads a photo, voice message, document or video from the runner's own Telegram inbox (fileId from TelegramEingang) " +
            'through his own bot: { fileId, art?: inhalt|meta } from the body (base:BodyRetriever) or TelegramDateiQuery. Answers ' +
            '{ ok, fileId, art, name?, mime, groesse, base64, text? } (at most 8 MB) or ok:false with grund and hinweis (kein_kontext, anonym, ' +
            'fremder_kennel, fremde_dogs, nicht_bestaetigt, nicht_verfuegbar, file_id_fehlt, unbekannte_datei, kein_schluessel, beschaeftigt, ratenlimit, ' +
            'zu_gross, telegram_fehler) instead of failing.'
        );
    }
    get icon(): string | undefined {
        return '📎';
    }
    get required(): DogClass[] {
        return [];
    }
    get optional(): DogClass[] {
        return [TelegramDateiPact];
    }

    /** Der BodyRetriever gilt als Erfuellung des Pacts (wie beim ProjektDog): sein Body ist die Abfrage. */
    matchesParent(parentClass: DogClass, instance: IHuntingDog<unknown>): boolean {
        if (parentClass === TelegramDateiPact && instance.name === 'BodyRetriever') return true;
        return super.matchesParent(parentClass, instance);
    }

    protected yieldCollectorFactory = async (season: IHuntingSeason): Promise<TelegramDateiErgebnis> => {
        const eltern =
            season.exhausted.find((d) => d.name === 'BodyRetriever') ??
            season.exhausted.find((d) => this.matchesParent(TelegramDateiPact, d));
        return new TelegramDateiAbruf(this.kontext).lade(eltern?.collected);
    };
}

/** Die Abfrage, tolerant gelesen (Body oder Eltern-Dog). */
export class TelegramDateiAnfrage {
    private constructor(
        readonly fileId: string,
        readonly nurMeta: boolean,
    ) {}

    static aus(roh: unknown): TelegramDateiAnfrage | null {
        const r = (roh && typeof roh === 'object' ? roh : {}) as Record<string, unknown>;
        if (typeof r.fileId !== 'string' || !FILE_ID_RX.test(r.fileId)) return null;
        return new TelegramDateiAnfrage(r.fileId, r.art === 'meta');
    }
}

/** Was der Eingang ueber die Datei weiss, ergaenzt um getFile. */
class TelegramDateiBeschreibung {
    private constructor(
        private readonly datei: NonNullable<TelegramEingangEintrag['datei']>,
        private readonly pfad: string | null = null,
        private readonly gemeldet: number | null = null,
    ) {}

    static aus(eintrag: TelegramEingangEintrag): TelegramDateiBeschreibung {
        return new TelegramDateiBeschreibung(eintrag.datei!);
    }

    mitGetFile(pfad: string | null, groesse: number | null): TelegramDateiBeschreibung {
        return new TelegramDateiBeschreibung(this.datei, pfad, groesse);
    }

    get groesse(): number | null {
        return this.gemeldet ?? this.datei.groesse ?? null;
    }

    get zuGross(): boolean {
        return (this.groesse ?? 0) > TELEGRAM_DATEI_MAX_BYTES;
    }

    meta(groesse: number | null = this.groesse): TelegramDateiMeta {
        const name = this.datei.name ?? this.pfad?.split('/').pop();
        return {
            fileId: this.datei.fileId,
            art: ART_JE_TYP[this.datei.typ] ?? 'sonstiges',
            ...(name ? { name } : {}),
            mime: this.mime,
            groesse,
        };
    }

    private get mime(): string {
        if (this.datei.mime) return this.datei.mime;
        const endung = /\.([A-Za-z0-9]{1,8})$/.exec(this.pfad ?? '')?.[1]?.toLowerCase();
        if (endung && MIME_JE_ENDUNG[endung]) return MIME_JE_ENDUNG[endung];
        return this.datei.typ === 'photo' ? 'image/jpeg' : 'application/octet-stream';
    }
}

/** Der Abruf ohne Dog-Huelle (auch fuer Tests). Wirft nie; Fehlertexte sind fest, nie die URL oder der Text Telegrams. */
export class TelegramDateiAbruf {
    constructor(private readonly kontext: TelegramLaufKontext | undefined) {}

    async lade(eingabe: unknown): Promise<TelegramDateiErgebnis> {
        try {
            return await this.versuche(eingabe);
        } catch {
            return TelegramDateiAbruf.nicht('telegram_fehler');
        }
    }

    private async versuche(eingabe: unknown): Promise<TelegramDateiErgebnis> {
        const lauf = await TelegramLaufPruefung.pruefe(this.kontext);
        if (!lauf.ok)
            return {
                ok: false,
                grund: lauf.grund,
                hinweis: lauf.hinweis,
                ...(lauf.bestaetigenPfad ? { bestaetigenPfad: lauf.bestaetigenPfad } : {}),
            };
        const anfrage = TelegramDateiAnfrage.aus(eingabe);
        if (!anfrage) return TelegramDateiAbruf.nicht('file_id_fehlt');
        const eintrag = await lauf.ablage.eingangMitDatei(anfrage.fileId);
        if (!eintrag) return TelegramDateiAbruf.nicht('unbekannte_datei');
        const beschreibung = TelegramDateiBeschreibung.aus(eintrag);
        if (!anfrage.nurMeta && beschreibung.zuGross) return TelegramDateiAbruf.zuGross(beschreibung);
        const schluessel = await eigenerTelegramSchluessel(lauf);
        if (!schluessel) return TelegramDateiAbruf.nicht('kein_schluessel');
        // Hoechstens ein Abruf je Nutzer gleichzeitig (bis 8 MB je Abruf im Speicher) — vor dem Limit, damit ein
        // abgewiesener Versuch keine Marke kostet.
        if (TelegramDateiAbruf.laufend.has(lauf.nutzerId)) return TelegramDateiAbruf.nicht('beschaeftigt');
        TelegramDateiAbruf.laufend.add(lauf.nutzerId);
        try {
            if (!lauf.zugang.dateiLimit.nimm(lauf.nutzerId)) return TelegramDateiAbruf.nicht('ratenlimit');
            return await TelegramDateiAbruf.mitTelegram(new TelegramDateiQuelle(schluessel), anfrage, beschreibung);
        } finally {
            TelegramDateiAbruf.laufend.delete(lauf.nutzerId);
        }
    }

    /** Nutzer, fuer die gerade ein Abruf laeuft (prozessweit). */
    private static readonly laufend = new Set<string>();

    private static async mitTelegram(
        quelle: TelegramDateiQuelle,
        anfrage: TelegramDateiAnfrage,
        beschreibung: TelegramDateiBeschreibung,
    ): Promise<TelegramDateiErgebnis> {
        let bekannt = beschreibung;
        try {
            const info = await quelle.getFile(anfrage.fileId);
            bekannt = beschreibung.mitGetFile(info.pfad, info.groesse);
            if (anfrage.nurMeta) return { ok: true, nurMeta: true, ...bekannt.meta() };
            if (bekannt.zuGross || !info.pfad) return TelegramDateiAbruf.zuGross(bekannt);
            const bytes = await quelle.lade(info.pfad);
            const meta = bekannt.meta(bytes.byteLength);
            return {
                ok: true,
                ...meta,
                groesse: bytes.byteLength,
                base64: bytes.toString('base64'),
                ...(TEXT_MIME_RX.test(meta.mime) && bytes.byteLength <= TELEGRAM_DATEI_TEXT_MAX_BYTES
                    ? { text: new TextDecoder('utf-8').decode(bytes) }
                    : {}),
            };
        } catch (err) {
            const code = err instanceof TelegramDateiFehler ? err.code : 'telegram_fehler';
            if (code === 'zu_gross') return TelegramDateiAbruf.zuGross(bekannt);
            if (code === 'server_alt') return { ok: false, grund: 'nicht_verfuegbar', hinweis: SERVER_ALT };
            return TelegramDateiAbruf.nicht('telegram_fehler');
        }
    }

    private static zuGross(beschreibung: TelegramDateiBeschreibung): TelegramDateiErgebnis {
        return { ok: false, grund: 'zu_gross', hinweis: HINWEISE.zu_gross, ...beschreibung.meta() };
    }

    private static nicht(grund: Exclude<TelegramDateiGrund, TelegramLaufGrund | 'zu_gross'>): TelegramDateiErgebnis {
        return { ok: false, grund, hinweis: HINWEISE[grund] };
    }
}

type TelegramDateiFehlerCode = 'zu_gross' | 'telegram_fehler' | 'server_alt';

/** Ein Fehler mit festem Code — nie mit dem Text des Servers oder Telegrams. */
class TelegramDateiFehler extends Error {
    constructor(readonly code: TelegramDateiFehlerCode) {
        super(code);
        this.name = 'TelegramDateiFehler';
    }
}

/**
 * getFile und Download ueber den Schluessel des Laufs. Der Server setzt das Token fuer `{{key:telegram-bot}}` ein und
 * gibt die Antwort ohne den Wert zurueck; die Bytes kommen als Rumpf der Response mit Marke `x-slopdogs-antwort: bytes`.
 */
class TelegramDateiQuelle {
    constructor(private readonly schluessel: TelegramSchluessel) {}

    async getFile(fileId: string): Promise<{ pfad: string | null; groesse: number | null }> {
        const antwort = await this.rufe(`https://api.telegram.org/bot{{key:${TELEGRAM_ALIAS}}}/getFile`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ file_id: fileId }),
        });
        const daten = (await antwort.json().catch(() => null)) as { ok?: unknown; result?: Record<string, unknown> } | null;
        if (!antwort.ok || daten?.ok !== true) throw new TelegramDateiFehler('telegram_fehler');
        const pfad = daten.result?.file_path;
        const groesse = daten.result?.file_size;
        // Ein Pfad in fremder Form geht nie in eine URL; ganz ohne Pfad liefert Telegram die Datei nicht aus (ueber 20 MB).
        if (pfad !== undefined && !(typeof pfad === 'string' && pfad.length <= DATEI_PFAD_MAX && DATEI_PFAD_RX.test(pfad)))
            throw new TelegramDateiFehler('telegram_fehler');
        return {
            pfad: typeof pfad === 'string' ? pfad : null,
            groesse: typeof groesse === 'number' && Number.isSafeInteger(groesse) && groesse >= 0 ? groesse : null,
        };
    }

    async lade(pfad: string): Promise<Buffer> {
        const antwort = await this.rufe(`https://api.telegram.org/file/bot{{key:${TELEGRAM_ALIAS}}}/${pfad}`, {
            method: 'GET',
            antwort: 'bytes',
            maxBytes: TELEGRAM_DATEI_MAX_BYTES,
        });
        if (!antwort.ok) throw new TelegramDateiFehler('telegram_fehler');
        if (antwort.headers.get(TELEGRAM_ANTWORT_KOPF) !== 'bytes') throw new TelegramDateiFehler('server_alt');
        return TelegramDateiQuelle.bytesAus(antwort);
    }

    /**
     * Der Rumpf als Buffer, ohne Kopie, wo es geht: der Server reicht die Bytes als EIN Stueck im Strom, das hier nur
     * eingewickelt wird (`arrayBuffer()` kopierte es noch einmal). Ueber 8 MB: zu_gross.
     */
    private static async bytesAus(antwort: Response): Promise<Buffer> {
        if (!antwort.body) return Buffer.alloc(0);
        const leser = antwort.body.getReader();
        const teile: Buffer[] = [];
        let groesse = 0;
        for (;;) {
            const { done, value } = await leser.read();
            if (done) break;
            groesse += value.byteLength;
            if (groesse > TELEGRAM_DATEI_MAX_BYTES) {
                await leser.cancel().catch(() => undefined);
                throw new TelegramDateiFehler('zu_gross');
            }
            teile.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        }
        return teile.length === 1 ? teile[0] : Buffer.concat(teile, groesse);
    }

    /** Ein Aufruf; ein Fehler des Servers wird zum festen Code (`response_too_large` → zu_gross). */
    private async rufe(url: string, init: Parameters<TelegramSchluessel['fetch']>[1]): Promise<Response> {
        try {
            return await this.schluessel.fetch(url, { ...init, signal: AbortSignal.timeout(FRIST_MS) });
        } catch (err) {
            const text = err instanceof Error ? err.message : '';
            throw new TelegramDateiFehler(text.includes('response_too_large') ? 'zu_gross' : 'telegram_fehler');
        }
    }
}
