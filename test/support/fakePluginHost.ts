/**
 * Eine Attrappe des Plugin-Hosts (core 0.3.7 `IPluginHost`) fuer die Tests des Plugins `dateien`: die Freigabe-Tabelle
 * im Speicher (mit gezielten Stoerungen je Methode), Verbindungen je Nutzer auf je eine FakeDrive, ein Verbindungs-Status
 * (Konto, Ablauf-Hinweis), ein Log zum Mitlesen und eine stellbare Uhr. Kein Netz, keine DB.
 */

import type {
    DrivePluginFreigabeDaten,
    DrivePluginFreigabeZeile,
    DrivePluginFreigaben,
    DrivePluginHost,
    DrivePluginVerbindungsStatus,
    DriveVerbindung,
} from '@martinschmieschek/slopdogs-dogs-drive';
import { FakeDrive } from './fakeDrive';

export const BASIS = 'https://slopdogs.example';
export const VERBINDEN_PFAD = '/auth/verbinden/google';

let idZaehler = 0;

/** Eine zufaellig wirkende, aber stabile oeffentliche ID (22 Zeichen base64url). */
function neueId(): string {
    idZaehler++;
    return `pub${String(idZaehler).padStart(19, '0')}`;
}

export class FakeFreigaben implements DrivePluginFreigaben {
    readonly zeilen: DrivePluginFreigabeZeile[] = [];
    /** Diese Methoden werfen (Datenbank-Fehler simulieren). */
    readonly kaputt = new Set<keyof DrivePluginFreigaben>();

    private pruefe(m: keyof DrivePluginFreigaben): void {
        if (this.kaputt.has(m)) throw new Error(`DB kaputt: ${m}`);
    }

    async finde(publicId: string): Promise<DrivePluginFreigabeZeile | null> {
        this.pruefe('finde');
        return this.zeilen.find((z) => z.publicId === publicId) ?? null;
    }
    async vonBesitzer(ownerId: string, driveFileIds?: readonly string[]): Promise<Map<string, DrivePluginFreigabeZeile>> {
        this.pruefe('vonBesitzer');
        return new Map(
            this.zeilen
                .filter((z) => z.ownerId === ownerId && (!driveFileIds || driveFileIds.includes(z.driveFileId)))
                .map((z) => [z.driveFileId, z]),
        );
    }
    async freigeben(
        ownerId: string,
        driveFileId: string,
        daten: DrivePluginFreigabeDaten & { driveOeffentlich?: boolean; kontoMail?: string | null },
    ): Promise<DrivePluginFreigabeZeile> {
        this.pruefe('freigeben');
        const vorhanden = this.zeilen.find((z) => z.ownerId === ownerId && z.driveFileId === driveFileId);
        if (vorhanden) {
            Object.assign(vorhanden, daten);
            return vorhanden;
        }
        const zeile: DrivePluginFreigabeZeile = {
            publicId: neueId(),
            ownerId,
            driveFileId,
            name: daten.name,
            mimeType: daten.mimeType,
            size: daten.size,
            etag: daten.etag,
            driveOeffentlich: daten.driveOeffentlich ?? false,
            kontoMail: daten.kontoMail ?? null,
            createdAt: new Date(0),
        };
        this.zeilen.push(zeile);
        return zeile;
    }
    async aktualisiere(ownerId: string, driveFileId: string, daten: DrivePluginFreigabeDaten): Promise<void> {
        this.pruefe('aktualisiere');
        for (const z of this.zeilen) if (z.ownerId === ownerId && z.driveFileId === driveFileId) Object.assign(z, daten);
    }
    async entziehe(ownerId: string, driveFileId: string): Promise<string | null> {
        this.pruefe('entziehe');
        const i = this.zeilen.findIndex((z) => z.ownerId === ownerId && z.driveFileId === driveFileId);
        if (i < 0) return null;
        return this.zeilen.splice(i, 1)[0].publicId;
    }
    async vermerkeDriveOeffentlich(ownerId: string, driveFileId: string): Promise<boolean> {
        this.pruefe('vermerkeDriveOeffentlich');
        let n = 0;
        for (const z of this.zeilen)
            if (z.ownerId === ownerId && z.driveFileId === driveFileId) {
                z.driveOeffentlich = true;
                n++;
            }
        return n > 0;
    }
    async hatZeile(ownerId: string, driveFileId: string): Promise<boolean> {
        this.pruefe('hatZeile');
        return this.zeilen.some((z) => z.ownerId === ownerId && z.driveFileId === driveFileId);
    }
    async ohneOeffentlich(limit: number): Promise<DrivePluginFreigabeZeile[]> {
        this.pruefe('ohneOeffentlich');
        return this.zeilen.filter((z) => !z.driveOeffentlich).slice(0, limit);
    }
    async vergissNutzer(ownerId: string): Promise<number> {
        this.pruefe('vergissNutzer');
        const vorher = this.zeilen.length;
        for (let i = this.zeilen.length - 1; i >= 0; i--) if (this.zeilen[i].ownerId === ownerId) this.zeilen.splice(i, 1);
        return vorher - this.zeilen.length;
    }
    async vergiss(publicId: string): Promise<void> {
        this.pruefe('vergiss');
        const i = this.zeilen.findIndex((z) => z.publicId === publicId);
        if (i >= 0) this.zeilen.splice(i, 1);
    }
}

export interface FakeHost {
    host: DrivePluginHost;
    freigaben: FakeFreigaben;
    /** Je Nutzer seine Drive; fehlt der Eintrag, ist er nicht verbunden. */
    drives: Map<string, FakeDrive>;
    /** Je Nutzer der Status (Konto, Ablauf). */
    status: Map<string, Partial<DrivePluginVerbindungsStatus>>;
    logs: { stufe: string; text: string }[];
    /** Jede Verbindungs-Anfrage: Nutzer und Rechte. */
    verbindungen: { nutzerId: string; rechte: readonly string[] }[];
    uhr: { jetzt: number };
    /** Das oeffentliche fetch des Hosts (Standard: die erste FakeDrive). */
    oeffentlich: { fetch: typeof fetch | null };
}

export function fakeHost(): FakeHost {
    const freigaben = new FakeFreigaben();
    const drives = new Map<string, FakeDrive>();
    const status = new Map<string, Partial<DrivePluginVerbindungsStatus>>();
    const logs: { stufe: string; text: string }[] = [];
    const verbindungen: { nutzerId: string; rechte: readonly string[] }[] = [];
    const uhr = { jetzt: Date.parse('2026-12-14T12:00:00Z') };
    const oeffentlich: { fetch: typeof fetch | null } = { fetch: null };
    const host: DrivePluginHost = {
        basis: () => BASIS,
        verbindenPfad: VERBINDEN_PFAD,
        async verbindung(nutzerId, art, rechte): Promise<DriveVerbindung> {
            verbindungen.push({ nutzerId, rechte });
            const drive = drives.get(nutzerId);
            if (art !== 'google' || !drive)
                throw Object.assign(new Error('Keine Google-Verbindung.'), {
                    name: 'VerbindungsFehler',
                    code: 'nicht_verbunden',
                    status: 409,
                });
            return { art: 'google', fetch: (url, init) => drive.fetch(url, init) };
        },
        async verbindungsStatus(nutzerId) {
            if (!drives.has(nutzerId)) return null;
            const s = status.get(nutzerId) ?? {};
            return {
                kontoMail: s.kontoMail ?? `${nutzerId}@example.com`,
                verbundenSeit: s.verbundenSeit ?? null,
                laeuftVoraussichtlichAb: s.laeuftVoraussichtlichAb ?? null,
                hinweisFaellig: s.hinweisFaellig ?? false,
                ungueltig: s.ungueltig ?? false,
            };
        },
        freigaben,
        fetch: ((url: string, init?: RequestInit) => {
            const f = oeffentlich.fetch ?? (drives.values().next().value as FakeDrive | undefined)?.oeffentlichFetch;
            if (!f) throw new Error('FakeHost: kein oeffentliches fetch');
            return f(url, init);
        }) as typeof fetch,
        log: (stufe, text) => logs.push({ stufe, text }),
        now: () => uhr.jetzt,
    };
    return { host, freigaben, drives, status, logs, verbindungen, uhr, oeffentlich };
}

/** Ein roher Upload-Body in Teilen. */
export async function* teile(daten: Uint8Array, groesse = 64 * 1024): AsyncIterable<Uint8Array> {
    for (let i = 0; i < daten.byteLength; i += groesse) yield daten.subarray(i, i + groesse);
}

/** Eine Anfrage an eine Plugin-Route. */
export function anfrage(
    teil: {
        params?: Record<string, string>;
        query?: Record<string, string>;
        body?: unknown;
        nutzerId?: string | null;
        roh?: AsyncIterable<Uint8Array> | null;
        kopf?: Record<string, string>;
        signal?: AbortSignal;
    } = {},
) {
    const kopf = Object.fromEntries(Object.entries(teil.kopf ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    return {
        params: teil.params ?? {},
        query: teil.query ?? {},
        body: teil.body ?? null,
        nutzerId: teil.nutzerId === undefined ? 'alice' : teil.nutzerId,
        roh: teil.roh ?? null,
        kopf: (name: string) => kopf[name.toLowerCase()],
        signal: teil.signal ?? new AbortController().signal,
    };
}
