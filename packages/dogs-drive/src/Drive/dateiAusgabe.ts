/**
 * =========================================================================
 *  DATEI-AUSGABE — der Ausgabetyp „Datei“ aus core 0.3.7, hier strukturell nachgebildet
 * =========================================================================
 *
 * core 0.3.7 (Teil 7) erkennt ein Datei-Ergebnis an der Form `{ art: 'datei', name, mimeType, inhalt }` und einen
 * Fehler mit HTTP-Status an `name === 'DateiAusgabeFehler'`, `code` (a-z_) und `status` (400/404/413/416/502/503). Die
 * Pakete dieses Repos bauen gegen core 0.3.0; deshalb stehen Typen und Fehlerklasse hier als Struktur-Kopie. Der Server
 * prueft per Typecheck, dass die Kopie zu core passt.
 */

import { Buffer } from 'node:buffer';
import type { OeffentlichFetch } from './driveTypes';

/** Wie `DateiQuelle` in core: laedt erst beim Ausliefern, auch einen Bereich (`bytes=a-b`; null = ganz). */
export interface DriveDateiQuelle {
    lade(range: string | null, signal: AbortSignal): Promise<Response>;
    /** Gibt gehaltene Antworten frei, wenn der Server die Quelle nicht (mehr) liest. */
    verwerfe?(): void;
}

/** Wie `DateiAusgabe` in core (die Inhalte, die die Drive-Dogs liefern: Bytes, ein Strom oder eine Quelle). */
export interface DriveDateiAusgabe {
    readonly art: 'datei';
    readonly name: string;
    readonly mimeType: string;
    readonly groesse?: number | null;
    readonly etag?: string | null;
    /** Wie in core 0.3.7: Name und Typ aus der Antwort der Quelle (nur mit Quelle). */
    readonly kopfAusQuelle?: boolean;
    readonly inhalt: Uint8Array | ReadableStream<Uint8Array> | DriveDateiQuelle;
}

/** Wie `DateiEingabe` in core: eine Query-Eingabe fuer die API-Doku. */
export interface DriveDateiEingabe {
    readonly name: string;
    readonly beschreibung: string;
    readonly muster?: string;
    readonly beispiel?: string;
}

/** Wie `DateiAusgabeDeklaration` in core (`static ausgabe`). */
export interface DriveDateiAusgabeDeklaration {
    readonly art: 'datei';
    readonly typen: readonly string[];
    readonly bereiche: boolean;
    readonly eingaben: readonly DriveDateiEingabe[];
}

/** Die Statuscodes, die core fuer eine gescheiterte Datei-Ausgabe annimmt. */
export type DateiAusgabeStatus = 400 | 404 | 413 | 416 | 502 | 503;

/**
 * Wie `DateiAusgabeFehler` in core: wirft ein Lead-Dog ihn, antwortet der Server mit `status` statt 502. Erkannt an der
 * Form (`name`, `code`, `status`), nicht an der Klasse. Meldungen nennen nie eine Drive-ID.
 */
export class DateiAusgabeFehler extends Error {
    constructor(
        readonly code: string,
        message: string,
        readonly status: DateiAusgabeStatus = 502,
    ) {
        super(message);
        this.name = 'DateiAusgabeFehler';
    }
}

/** Obergrenze einer Datei-Ausgabe (wie `DATEI_MAX_BYTES` in core). */
export const DATEI_AUSGABE_MAX_BYTES = 25 * 1024 * 1024;

/** Die ID einer Freigabe (`?datei=`): 128 Bit, base64url, 22 Zeichen. */
export const OEFFENTLICHE_ID_RX = /^[A-Za-z0-9_-]{22}$/;

let hostFetch: OeffentlichFetch | null = null;
let hostBasis: (() => string) | null = null;

/**
 * Die oeffentliche Adresse einer Freigabe (0.4.0): immer `<basis>/k/datei?datei=<publicId>`, gebaut aus der ID — nie aus
 * einer gespeicherten Adresse (die alte Form `/f/<id>` gibt es nicht mehr). `basis` ist die des Plugin-Hosts, sobald das
 * Plugin erzeugt ist; sonst die mitgegebene (der Ursprung, unter dem die Datei freigegeben wurde). null fuer eine
 * ungueltige ID.
 */
export function oeffentlicheAdresse(publicId: string, ersatzBasis: string | null = null): string | null {
    if (!OEFFENTLICHE_ID_RX.test(publicId)) return null;
    const gueltig = (b: unknown): b is string => typeof b === 'string' && /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(b);
    let basis: unknown = null;
    try {
        basis = hostBasis ? hostBasis().replace(/\/+$/, '') : null;
    } catch {
        basis = null;
    }
    // Passt die Basis des Hosts nicht (Pfad, kaputt), gilt der gespeicherte Ursprung — sonst sahe eine Freigabe privat aus.
    if (!gueltig(basis)) basis = ersatzBasis;
    return gueltig(basis) ? `${basis}/k/datei?datei=${publicId}` : null;
}

/** Setzt das Plugin beim Erzeugen (`erzeuge(host)`): die Basis fuer oeffentliche Adressen; null = keine. */
export function setzeOeffentlicheBasis(basis: (() => string) | null): void {
    hostBasis = basis;
}

/**
 * Das `fetch` fuer den oeffentlichen Weg ohne Verbindung: das des Plugin-Hosts (`IPluginHost.fetch`, ohne Cookies, in
 * Server-Tests ersetzbar), sobald das Plugin erzeugt ist; sonst das globale. Gilt fuer den zuletzt erzeugten Host.
 */
export function oeffentlichFetch(): OeffentlichFetch {
    return hostFetch ?? ((url, init) => fetch(url, init));
}

/** Setzt das Plugin beim Erzeugen (`erzeuge(host)`); null = wieder das globale `fetch`. */
export function setzeOeffentlichFetch(f: OeffentlichFetch | null): void {
    hostFetch = f;
}

/** base64 oder base64url, Leerraum erlaubt (Zeilenumbrueche), hoechstens zwei `=` am Ende. */
const BASE64_RX = /^[A-Za-z0-9+/_\-\s]*(?:={1,2}\s*)?$/;

/**
 * base64/base64url-Text → Bytes, ohne Zwischenkopien des Texts (0.4.0, OOM): Node dekodiert beide Alphabete und
 * ueberspringt Leerraum selbst — kein `replace` ueber 30 MB Text, keine zweite Kopie der Bytes (Ansicht auf den Buffer).
 * null, wenn es kein base64 ist.
 */
export function base64Bytes(text: string): Uint8Array | null {
    if (!BASE64_RX.test(text)) return null;
    const buf = Buffer.from(text, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/** Ein Uint8Array (auch aus einem anderen Realm, z. B. einem Worker); `instanceof` allein reicht dort nicht. */
export function istUint8Array(v: unknown): v is Uint8Array {
    return ArrayBuffer.isView(v) && Object.prototype.toString.call(v) === '[object Uint8Array]';
}
