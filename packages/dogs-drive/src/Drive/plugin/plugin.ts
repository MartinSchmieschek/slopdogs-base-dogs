/**
 * =========================================================================
 *  PLUGIN `dateien` — was dogs-drive dem Server mitbringt (Teil 7.8)
 * =========================================================================
 *
 * Haengt als `static plugin` an `DriveDateienRetriever`: der Server registriert es nur, wenn dieser Dog in den
 * Base-Dogs der geladenen Config steht. Ohne ihn gibt es keine `dateien_*`-Werkzeuge, kein `/api/dateien` und keinen
 * System-Kennel `datei`.
 *
 *   - werkzeuge: dateien_liste, dateien_ablegen, dateien_hochladen_adresse, dateien_freigeben, dateien_loeschen
 *   - routen:    unter /api/dateien (Liste, Upload-Adresse, Upload-PUT, Freigabe an/aus, Loeschen)
 *   - systemKennel: `datei` mit dem Lead `DriveDateiAusgabeRetriever` (liefert freigegebene Dateien und Drive-Links aus) —
 *     die einzige oeffentliche Adresse einer Datei ist `/k/datei?datei=<publicId>` (0.4.0: kein Kurzweg `/f/` mehr)
 *   - ablage:    Kennel-Laeufe schreiben in `SlopDogs/<kennelId>` (Stufe, Freigabe, Limit und Log macht der Server)
 *   - start():   Altbestand ohne Drive-Freigabe einmal heilen; vergissNutzer(): Konto geloescht
 */

import { DriveClient } from '../DriveClient';
import { DriveFehler } from '../driveTypes';
import { istUint8Array, setzeOeffentlicheBasis, setzeOeffentlichFetch } from '../dateiAusgabe';
import { DateienDienst, DRIVE_RECHT, type DateienDienstOptionen } from './dateienDienst';
import { dateienRouten } from './routen';
import { dateienWerkzeuge } from './werkzeuge';
import { DRIVE_PLUGIN_VERSION, type DriveDogPlugin, type DrivePluginHost, type DrivePluginInstanz } from './pluginTypen';

/** Name des Plugins: `/api/dateien`, `funktionen.dateien` in `/api/health`, Textmarker `<!-- dateien -->`. */
export const DATEIEN_PLUGIN_NAME = 'dateien';
/** Der System-Kennel, der Dateien ausliefert. */
export const DATEI_KENNEL_ID = 'datei';

/** Optionen fuer Tests (kleine Upload-Stuecke, kurze Pausen). Der Server ruft `erzeuge(host)` ohne. */
export interface DateienPluginOptionen extends DateienDienstOptionen {
    leerlaufMs?: number;
}

/** Die Instanz samt Dienst (fuer Tests); der Server sieht nur die Felder aus `DrivePluginInstanz`. */
export interface DateienPluginInstanz extends DrivePluginInstanz {
    readonly dienst: DateienDienst;
}

/** Baut die Instanz; `erzeuge` des Plugins ruft das ohne Optionen. */
export function erzeugeDateienPlugin(host: DrivePluginHost, optionen: DateienPluginOptionen = {}): DateienPluginInstanz {
    const dienst = new DateienDienst(host, optionen);
    // Der oeffentliche Weg des Ausgabe-Dogs nimmt das fetch des Hosts (ohne Cookies, in Server-Tests ersetzbar).
    setzeOeffentlichFetch((url, init) => host.fetch(url, init));
    // Oeffentliche Adressen (Liste im Kennel-Lauf) baut der Dog mit der Basis des Hosts, nie aus einer gespeicherten Adresse.
    setzeOeffentlicheBasis(() => host.basis());
    return {
        dienst,
        werkzeuge: dateienWerkzeuge(host, dienst),
        routen: dateienRouten(host, dienst, optionen.leerlaufMs ? { leerlaufMs: optionen.leerlaufMs } : {}),
        systemKennel: {
            id: DATEI_KENNEL_ID,
            name: 'Datei',
            beschreibung:
                'Serves files: ?datei=<public id> for a file shared from SlopDogs (dateien_freigeben), or ?link=<Google Drive link> for any file shared as "anyone with the link".',
            dogIds: ['base:DriveDateiAusgabeRetriever'],
        },
        ablage: {
            art: 'google',
            rechte: [DRIVE_RECHT],
            async schreibe(verbindung, kennelId, datei, ziel) {
                if (!istUint8Array(datei.inhalt)) throw new DriveFehler('ungueltig', 'Der Inhalt muss aus Bytes bestehen.', 400);
                const client = new DriveClient((url, init) => verbindung.fetch(url, init));
                // Nie eine Datei ueberschreiben, die der Drive-Besitzer freigegeben hat — die Tabelle ist die Wahrheit, der
                // Marker in Drive nur ein Hinweis (Review B4). Ohne Ziel wird nie ueberschrieben, nur neu angelegt.
                const darfErsetzen = async (driveFileId: string): Promise<boolean> =>
                    !!ziel && !(await host.freigaben.hatZeile(ziel.nutzerId, driveFileId));
                return client.schreibeKennelDatei(
                    kennelId,
                    { name: datei.name, mimeType: datei.mimeType, inhalt: datei.inhalt },
                    undefined,
                    { darfErsetzen },
                );
            },
        },
        async start() {
            await dienst.heileAltbestand();
        },
        async vergissNutzer(nutzerId: string) {
            await dienst.vergissNutzer(nutzerId);
        },
    };
}

/** `static plugin` an `DriveDateienRetriever`. */
export const DATEIEN_PLUGIN: DriveDogPlugin = Object.freeze({
    version: DRIVE_PLUGIN_VERSION as 1,
    name: DATEIEN_PLUGIN_NAME,
    erzeuge: (host: DrivePluginHost): DrivePluginInstanz => erzeugeDateienPlugin(host),
});
