/**
 * =========================================================================
 *  TELEGRAM PACTS
 * =========================================================================
 */

import { createPact } from '@martinschmieschek/slopdogs-core';

/** Was `TelegramNachricht` sendet: Text, optional ein Knopf mit Link auf diesen SlopDogs-Server. */
export interface TelegramNachrichtEingabe {
    /** Der Text (Pflicht), ohne Formatierung; wird auf 4096 Zeichen gekappt. */
    text: string;
    /** Optional: ein Link auf diesen SlopDogs-Server (gleicher Origin, https), als Knopf unter der Nachricht. */
    link?: string;
    /** Beschriftung des Knopfs (hoechstens 64 Zeichen), Standard „Öffnen“. */
    knopf?: string;
}

export const TelegramNachrichtPact = createPact<TelegramNachrichtEingabe>('TelegramNachrichtInput', {
    fromSourceType: 'TelegramNachrichtEingabe',
});

/** Was `TelegramEingang` liest. Ohne Feld: die aeltesten 20 offenen Eingaenge, ohne sie zu loeschen. */
export interface TelegramEingangAbfrage {
    /** Nur Eingaenge mit groesserer updateId (der `cursor` der vorigen Antwort). */
    seit?: number;
    /** true: die gelieferten Eingaenge danach loeschen. */
    verbrauchen?: boolean;
    /** Hoechstens so viele Eingaenge (1..50, Standard 20). */
    grenze?: number;
}

export const TelegramEingangPact = createPact<TelegramEingangAbfrage>('TelegramEingangQuery', {
    fromSourceType: 'TelegramEingangAbfrage',
});

/** Was `TelegramDatei` laedt: eine fileId aus dem eigenen Eingang. */
export interface TelegramDateiAbfrage {
    /** Die fileId aus `TelegramEingang` (`eingaenge[].datei.fileId`). */
    fileId: string;
    /** `inhalt` (Standard): Bytes als base64; `meta`: nur Name, MIME und Groesse. */
    art?: 'meta' | 'inhalt';
}

export const TelegramDateiPact = createPact<TelegramDateiAbfrage>('TelegramDateiQuery', {
    fromSourceType: 'TelegramDateiAbfrage',
});
