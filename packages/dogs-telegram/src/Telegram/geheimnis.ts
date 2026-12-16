/**
 * =========================================================================
 *  GEHEIMNIS — Zufallswerte, Hashes und der zeitkonstante Vergleich
 * =========================================================================
 *
 * Webhook-Secret und Bindungscode stehen nie im Klartext im Speicher, nur ihr sha256 (hex). Verglichen wird immer
 * Hash gegen Hash mit `timingSafeEqual` — gleich lange Puffer, unabhaengig von der Eingabe.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const HEX_SHA256_RX = /^[0-9a-f]{64}$/;
/** Vergleichswert, wenn es keinen gespeicherten Hash gibt (gleiche Arbeit wie ein echter Vergleich). */
const LEER_HASH = '0'.repeat(64);

export class Geheimnis {
    /** `bytes` Zufallsbytes als base64url (ohne Polsterung). */
    static zufall(bytes: number): string {
        return randomBytes(bytes).toString('base64url');
    }

    static hash(wert: string): string {
        return createHash('sha256').update(wert, 'utf8').digest('hex');
    }

    /** Passt `wert` zu `erwarteterHash`? Ohne gespeicherten Hash immer false, aber mit gleichem Aufwand. */
    static passt(wert: string, erwarteterHash: unknown): boolean {
        const gueltig = typeof erwarteterHash === 'string' && HEX_SHA256_RX.test(erwarteterHash);
        const soll = Buffer.from(gueltig ? erwarteterHash : LEER_HASH, 'hex');
        const ist = Buffer.from(Geheimnis.hash(wert), 'hex');
        return timingSafeEqual(soll, ist) && gueltig;
    }
}
