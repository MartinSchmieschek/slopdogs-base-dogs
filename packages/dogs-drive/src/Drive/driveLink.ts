/**
 * =========================================================================
 *  DRIVE-LINK — die Drive-ID aus einem Freigabe-Link von Google Drive
 * =========================================================================
 *
 * Erkannt werden nur diese Formen (Teil 7.7b), nur https, nur diese beiden Hosts, ohne Port und Zugangsdaten:
 *
 *   https://drive.google.com/file/d/<id>[/…]
 *   https://drive.google.com/open?id=<id>
 *   https://drive.google.com/uc?id=<id>[&export=download…]
 *   https://drive.usercontent.google.com/download?id=<id>[&…]
 *
 * Die ID wird wie `DriveClient.pruefeId` geprueft. Ordner-Links und Google Docs, Sheets und Slides (`docs.google.com`)
 * gehen nicht (sie braeuchten einen Export ueber die API) — `nicht_unterstuetzt`. Alles andere ist `link_ungueltig`.
 * Meldungen nennen weder den Link noch die ID.
 */

import { DateiAusgabeFehler } from './dateiAusgabe';

const ID_RX = /^[A-Za-z0-9_-]{10,200}$/;
const LINK_MAX = 2048;

/** Die Drive-ID aus einem unterstuetzten Freigabe-Link; sonst `DateiAusgabeFehler` 400. */
export function driveIdAusLink(raw: unknown): string {
    if (typeof raw !== 'string' || !raw.trim() || raw.length > LINK_MAX) throw ungueltig();
    let url: URL;
    try {
        url = new URL(raw.trim());
    } catch {
        throw ungueltig();
    }
    const host = url.hostname.toLowerCase();
    if (host === 'docs.google.com' || host.endsWith('.docs.google.com')) {
        throw nichtUnterstuetzt('Google Docs, Sheets and Slides links are not supported (they would need an export).');
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.port) throw ungueltig();
    const pfad = url.pathname;
    if (host === 'drive.google.com') {
        if (/^\/drive\/(?:u\/\d+\/)?folders\//i.test(pfad) || /^\/(?:embedded)?folderview/i.test(pfad)) {
            throw nichtUnterstuetzt('Drive folder links are not supported — link a single file.');
        }
        const datei = /^\/file\/d\/([^/]+)(?:\/.*)?$/.exec(pfad);
        if (datei) return pruefe(datei[1]);
        if (pfad === '/open' || pfad === '/uc') return pruefe(url.searchParams.get('id'));
        throw ungueltig();
    }
    if (host === 'drive.usercontent.google.com') {
        if (pfad === '/download') return pruefe(url.searchParams.get('id'));
        throw ungueltig();
    }
    throw ungueltig();
}

function pruefe(id: string | null): string {
    if (typeof id !== 'string' || !ID_RX.test(id)) throw ungueltig();
    return id;
}

function ungueltig(): DateiAusgabeFehler {
    return new DateiAusgabeFehler(
        'link_ungueltig',
        'link must be a Google Drive file link: https://drive.google.com/file/d/<id>/…, …/open?id=<id>, …/uc?id=<id> or https://drive.usercontent.google.com/download?id=<id>.',
        400,
    );
}

function nichtUnterstuetzt(text: string): DateiAusgabeFehler {
    return new DateiAusgabeFehler('nicht_unterstuetzt', text, 400);
}
