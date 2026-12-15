/**
 * =========================================================================
 *  DRIVE ABLAGE RETRIEVER — ein Kennel-Lauf legt eine Datei in Drive ab (Teil 7.9)
 * =========================================================================
 *
 * Schreibt per `kontext.ablage()` (core 0.3.7) in den Unterordner `SlopDogs/<kennel>`: neu anlegen oder die
 * gleichnamige Ablage-Datei dort ueberschreiben — nie loeschen, nie freigeben. Ob und in wessen Drive geschrieben wird,
 * entscheidet der Server (Stufe an der Google-Verbindung `nur_ich` / `auch_andere`, Freigabe am Kennel, Tageslimit,
 * Groesse, Protokoll); ohne Erlaubnis gibt es keine Ablage, und der Dog scheitert mit klarer Meldung.
 *
 * Eingabe ueber den Pact `DriveAblagePact` (`{ name, mimeType, inhalt, kodierung? }`) — oder der Dog, der den Pact
 * erfuellt, liefert eine Datei (`{ art: 'datei', name, mimeType, bytes | inhalt }`).
 */

import { Buffer } from 'node:buffer';
import { Dog, IHuntingSeason, type IHuntingDog } from '@martinschmieschek/slopdogs-core';
import { DATEI_AUSGABE_MAX_BYTES, base64Bytes, istUint8Array } from './dateiAusgabe';
import type { DriveGoogleAnmeldung, DriveKennelAblage, DriveLaufKontext, DriveLuecke } from './laufKontext';
import { DriveAblagePact, type DriveAblageEingabe } from './pacts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DogClass = new (...args: any[]) => IHuntingDog<unknown>;

/** Was der Dog nach dem Ablegen liefert. */
export interface DriveAblageGespeichert {
    gespeichert: true;
    name: string;
    groesse: number;
    /** Eine Ablage gleichen Namens im Kennel-Ordner wurde ueberschrieben. */
    ueberschrieben: boolean;
    /** In wessen Drive: `nur_ich` = des Ausfuehrenden, `auch_andere` = des Kennel-Besitzers. */
    stufe: DriveKennelAblage['stufe'];
}

/** Ablegen ging nicht: `code` stabil (schreiben_aus, eingabe_ungueltig, zu_gross, limit_erreicht, …). */
export class DriveAblageFehler extends Error {
    constructor(
        readonly code: string,
        message: string,
    ) {
        super(`DriveAblageRetriever: ${message}`);
        this.name = 'DriveAblageFehler';
    }
}

export class DriveAblageRetriever extends Dog<DriveAblageGespeichert> {
    static readonly anmeldung: readonly DriveGoogleAnmeldung[] = [
        {
            art: 'google',
            rechte: ['drive.file'],
            wozu: 'Dateien aus Kennel-Laeufen im Ordner „SlopDogs/<Kennel>“ ablegen — nur, wenn du das Schreiben an deiner Google-Verbindung erlaubst.',
        },
    ];

    static readonly mcpGuidance: string =
        'DriveAblageRetriever stores a file from a kennel run in Google Drive, folder "SlopDogs/<kennel id>": it creates the file or overwrites the file of the same ' +
        'name there; it never deletes or shares anything. Feed it through the pact DriveAblageInput: { name, mimeType, inhalt, kodierung?: "utf8" | "base64" } ' +
        '(or let that dog return a file { art: "datei", name, mimeType, inhalt }). Max 25 MB. Writing is OFF by default; the owner of the Google connection sets the ' +
        'write level in "Keys & connections": "nur_ich" = only runs by that user, and only in kennels whose own dogs are all theirs, write into their Drive; ' +
        '"auch_andere" = visitors of that user’s kennels (also anonymous) write into the OWNER’s Drive, only in kennels the owner enables with "visitors may write", ' +
        'with a daily limit (files and MB). Without permission the dog fails with code schreiben_aus. The result is { gespeichert, name, groesse, ueberschrieben, stufe }. ' +
        'A run that writes is personal and never served from the shared result cache.';

    private kontext?: DriveLaufKontext;

    setLaufKontext(kontext: DriveLaufKontext): void {
        this.kontext = kontext;
    }

    get name(): string {
        return DriveAblageRetriever.name;
    }
    get description(): string {
        return (
            'Stores a file from a kennel run in Google Drive, folder "SlopDogs/<kennel id>" (create or overwrite the file of the same name there; never delete or share). ' +
            'Input via the pact DriveAblageInput { name, mimeType, inhalt, kodierung? }. Only when the connection owner allows writing (levels nur_ich / auch_andere).'
        );
    }
    get icon(): string | undefined {
        return '💾';
    }
    get required(): DogClass[] {
        return [DriveAblagePact];
    }
    get optional(): DogClass[] {
        return [];
    }

    protected yieldCollectorFactory = async (season: IHuntingSeason): Promise<DriveAblageGespeichert> => {
        const eingabe = season.exhausted.find((d) => this.matchesParent(DriveAblagePact, d));
        return legeAb(this.kontext, eingabe?.collected);
    };
}

/** Das Ablegen ohne Dog-Huelle (Tests). Wirft `DriveAblageFehler`. */
export async function legeAb(kontext: DriveLaufKontext | undefined, eingabe: unknown): Promise<DriveAblageGespeichert> {
    const datei = dateiAus(eingabe);
    if (!kontext || typeof kontext.ablage !== 'function') {
        throw new DriveAblageFehler('kein_kontext', 'this server gives dogs no storage (core before 0.3.7).');
    }
    const ablage = await kontext.ablage();
    if (!ablage) throw await ohneAblage(kontext);
    let ergebnis: { name: string; groesse: number; ueberschrieben: boolean };
    try {
        ergebnis = await ablage.lege(datei);
    } catch (err) {
        const roh = (err as { code?: unknown } | null)?.code;
        const code = typeof roh === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(roh) ? roh : 'ablage_fehler';
        const text = err instanceof Error && err.message ? err.message : 'storing failed.';
        throw new DriveAblageFehler(code, `${code}: ${text}`);
    }
    return {
        gespeichert: true,
        name: ergebnis.name,
        groesse: ergebnis.groesse,
        ueberschrieben: ergebnis.ueberschrieben,
        stufe: ablage.stufe,
    };
}

const ABLAGE_HINWEISE: Partial<Record<DriveLuecke['grund'], string>> = {
    anonym: 'not signed in, and this kennel does not let visitors write (its owner has not enabled "visitors may write" with write level "auch_andere").',
    nicht_verbunden: 'you have no Google connection — connect Google in "Keys & connections" (/auth/verbinden/google).',
    verbindung_ungueltig: 'your Google connection has expired or was revoked — reconnect in "Keys & connections" (/auth/verbinden/google).',
    rechte_fehlen: 'your Google connection lacks drive.file — reconnect in "Keys & connections" (/auth/verbinden/google).',
    schreiben_aus: 'writing is off on your Google connection — set the write level ("nur_ich" or "auch_andere") in "Keys & connections".',
    nicht_bestaetigt:
        'this kennel (or your dogs in it) is not confirmed as yours yet — confirm it in the kennel settings or with MCP update_kennel { besitzBestaetigen: true } (first { besitzVorschau: true } to see what gets confirmed). Reconnecting does not help.',
    fremde_dogs:
        'this kennel contains dogs that are not from your own hand (other owner, editors, unconfirmed) — no write access, connecting does not help.',
    fremder_kennel:
        'this kennel is not yours, and its owner does not let visitors write here ("visitors may write" plus write level "auch_andere" on their connection).',
    nicht_verfuegbar: 'Google connections are not available on this server right now.',
};

/** Keine Ablage: der Grund vom Server (core 0.3.8, `ablageLuecke`), sonst der alte allgemeine Satz. Code bleibt `schreiben_aus`. */
async function ohneAblage(kontext: DriveLaufKontext): Promise<DriveAblageFehler> {
    let luecke: DriveLuecke | null = null;
    try {
        luecke = (await kontext.ablageLuecke?.()) ?? null;
    } catch {
        luecke = null;
    }
    const text = luecke ? ABLAGE_HINWEISE[luecke.grund] : undefined;
    const pfad = luecke?.grund === 'nicht_bestaetigt' && luecke.bestaetigenPfad ? ` Settings: ${luecke.bestaetigenPfad}` : '';
    const fehler = new DriveAblageFehler(
        'schreiben_aus',
        text
            ? `writing to Google Drive is not allowed in this run (${luecke!.grund}): ${text}${pfad}`
            : 'writing to Google Drive is not allowed in this run. The owner of the Google connection must set the write level in "Keys & connections" ' +
                  '("nur_ich": own runs in own kennels; "auch_andere": visitors too, only in kennels with "visitors may write"), and the runner or owner must be connected.',
    );
    return luecke ? Object.assign(fehler, { grund: luecke.grund }) : fehler;
}

/** Pact-Form oder Datei-Form → Name, Typ, Inhalt (Bytes oder Text). */
function dateiAus(eingabe: unknown): { name: string; mimeType: string; inhalt: Uint8Array | string } {
    if (!eingabe || typeof eingabe !== 'object') {
        throw new DriveAblageFehler('eingabe_ungueltig', 'no input — the pact DriveAblageInput must deliver { name, mimeType, inhalt }.');
    }
    const e = eingabe as Partial<DriveAblageEingabe> & { art?: unknown; bytes?: unknown; inhalt?: unknown };
    if (typeof e.name !== 'string' || !e.name.trim()) throw new DriveAblageFehler('eingabe_ungueltig', 'name must be a non-empty string.');
    if (typeof e.mimeType !== 'string') throw new DriveAblageFehler('eingabe_ungueltig', 'mimeType must be a string (e.g. text/csv).');
    let inhalt: Uint8Array | string;
    if (e.art === 'datei') {
        // Datei-Form: ein DateiErgebnis aus core (Getter `bytes`) oder eine rohe Datei-Ausgabe mit Bytes oder Text.
        const bytes = e.bytes;
        const roh = e.inhalt;
        if (istUint8Array(bytes)) inhalt = bytes;
        else if (istUint8Array(roh)) inhalt = roh;
        else if (Object.prototype.toString.call(roh) === '[object ArrayBuffer]') inhalt = new Uint8Array(roh as unknown as ArrayBuffer);
        else if (typeof roh === 'string') inhalt = roh;
        else throw new DriveAblageFehler('eingabe_ungueltig', 'a file input must carry its content as bytes or text (no stream).');
    } else {
        if (typeof e.inhalt !== 'string')
            throw new DriveAblageFehler('eingabe_ungueltig', 'inhalt must be a string (text, or base64 with kodierung "base64").');
        const kodierung = e.kodierung ?? 'utf8';
        if (kodierung === 'base64') {
            // Zu gross schon am Text erkennbar (4 Zeichen → hoechstens 3 Bytes): dann wird gar nicht erst dekodiert.
            if (Math.floor((e.inhalt.length * 3) / 4) > DATEI_AUSGABE_MAX_BYTES + 3 * 1024 * 1024)
                throw new DriveAblageFehler('zu_gross', `the file is larger than ${DATEI_AUSGABE_MAX_BYTES} bytes.`);
            const bytes = base64Bytes(e.inhalt);
            if (!bytes) throw new DriveAblageFehler('eingabe_ungueltig', 'inhalt is not base64.');
            inhalt = bytes;
        } else if (kodierung === 'utf8') {
            inhalt = e.inhalt;
        } else {
            throw new DriveAblageFehler('eingabe_ungueltig', 'kodierung must be "utf8" or "base64".');
        }
    }
    const groesse = typeof inhalt === 'string' ? Buffer.byteLength(inhalt, 'utf8') : inhalt.byteLength;
    if (groesse > DATEI_AUSGABE_MAX_BYTES)
        throw new DriveAblageFehler('zu_gross', `the file is larger than ${DATEI_AUSGABE_MAX_BYTES} bytes.`);
    return { name: e.name, mimeType: e.mimeType, inhalt };
}
