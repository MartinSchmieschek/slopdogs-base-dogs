/**
 * =========================================================================
 *  PLUGIN `gemini` — Kurzzeit-Tokens fuer Gemini Live (Stufe 1)
 * =========================================================================
 *
 * Haengt als `static plugin` an `GeminiStatus`: der Server registriert es nur, wenn dieser Dog in den Base-Dogs der
 * geladenen Config steht.
 *
 *   - routen: POST /api/gemini/token (`anmeldung: 'pflicht'`, `nurSitzung`) — praegt aus dem eigenen Key des Nutzers ein
 *             Token (30 Minuten ohne `kennel` oder im eigenen, sicheren Kennel, sonst 10); mit `{ kennel }` und ohne eigenen
 *             Key aus dem freigegebenen Besitzer-Key (10 Minuten);
 *             POST /api/gemini/token/besucher (`frei`) — fuer anonyme Besucher (Kennel-Shell): nur mit `{ kennel }`, nur aus
 *             dem Besitzer-Key, nur wenn der Besitzer ihn fuer Besucher freigegeben und den Kennel bestaetigt hat (Server,
 *             `host.schluesselFuerKennel`); immer kurze Laufzeit (10 Minuten) und gewichtete Limits je Quelle, je Quelle und
 *             Kennel, je Kennel
 *             GET/PUT /api/gemini/notbremse, POST /api/gemini/notbremse/entriegeln — die Notbremse des Nutzers (`notbremse.ts`)
 *   - werkzeuge: gemini_notbremse (nur lesen)
 *   - Limits: der Besitzer mit eigenem Key im eigenen, sicheren Kennel nur `GEMINI_EIGEN_SICHER_LIMIT` (Minute) und seine Notbremse;
 *             alle anderen wie bisher. Jede 429-Antwort traegt `bremse` (wer gebremst hat) und, wo bekannt, `wartenSekunden`
 *   - vergissNutzer(): Konto geloescht (Ratenlimit-Zaehler)
 *
 * Kein Sprach-Client und keine Seite — das folgt in Stufe 2.
 */

import {
    GEMINI_ANFRAGE_TIMEOUT_MS,
    GEMINI_BESITZER_LIMIT_BESUCHER,
    GEMINI_BESITZER_LIMIT_KENNEL,
    GEMINI_PLUGIN_NAME,
    GEMINI_TOKEN_ROUTE,
} from './konstanten';
import { geminiNotbremseRouten, geminiNotbremseWerkzeug } from './notbremse';
import { GeminiRatenlimit, type GeminiRatenlimitGrenzen } from './ratenlimit';
import { GeminiTokenDienst } from './tokenDienst';
import { GeminiTokenPraeger } from './tokenPraeger';
import { GEMINI_PLUGIN_VERSION, type GeminiDogPlugin, type GeminiPluginHost, type GeminiPluginInstanz } from './typen';

/** Optionen fuer Tests (andere Grenzen, kurze Frist). Der Server ruft `erzeuge(host)` ohne. */
export interface GeminiPluginOptionen {
    ratenlimit?: GeminiRatenlimitGrenzen;
    timeoutMs?: number;
}

/** Die Instanz samt Dienst (fuer Tests); der Server sieht nur die Felder aus `GeminiPluginInstanz`. */
export interface GeminiPluginInstanzMitDienst extends GeminiPluginInstanz {
    readonly dienst: GeminiTokenDienst;
}

/** Baut die Instanz; je Instanz eigene Zaehler. `erzeuge` des Plugins ruft das ohne Optionen. */
export function erzeugeGeminiPlugin(host: GeminiPluginHost, optionen: GeminiPluginOptionen = {}): GeminiPluginInstanzMitDienst {
    const jetzt = (): number => host.now();
    const dienst = new GeminiTokenDienst(
        host,
        new GeminiRatenlimit(jetzt, optionen.ratenlimit),
        new GeminiTokenPraeger((url, init) => host.fetch(url, init), jetzt, optionen.timeoutMs ?? GEMINI_ANFRAGE_TIMEOUT_MS),
        {
            besucher: new GeminiRatenlimit(jetzt, GEMINI_BESITZER_LIMIT_BESUCHER),
            kennel: new GeminiRatenlimit(jetzt, GEMINI_BESITZER_LIMIT_KENNEL),
        },
    );
    return {
        dienst,
        werkzeuge: [geminiNotbremseWerkzeug(dienst.notbremse)],
        routen: [
            {
                methode: 'POST',
                pfad: GEMINI_TOKEN_ROUTE,
                anmeldung: 'pflicht',
                nurSitzung: true,
                behandle: (anfrage) => dienst.behandle(anfrage),
            },
            {
                // Kennel-Shell: ein Besucher ohne Anmeldung holt ein Token nur ueber den Besitzer-Key eines Kennels ({ kennel }).
                methode: 'POST',
                pfad: GEMINI_TOKEN_ROUTE + '/besucher',
                anmeldung: 'frei',
                behandle: (anfrage) => dienst.behandle(anfrage, true),
            },
            // Notbremse: GET Stand, PUT Einstellungen, POST entriegeln (die schreibenden nur Sitzung und eigener Origin).
            ...geminiNotbremseRouten(dienst.notbremse, host),
        ],
        async vergissNutzer(nutzerId: string) {
            dienst.vergissNutzer(nutzerId);
        },
    };
}

/** `static plugin` an `GeminiStatus`. */
export const GEMINI_PLUGIN: GeminiDogPlugin = Object.freeze({
    version: GEMINI_PLUGIN_VERSION as 1,
    name: GEMINI_PLUGIN_NAME,
    erzeuge: (host: GeminiPluginHost): GeminiPluginInstanz => erzeugeGeminiPlugin(host),
});
