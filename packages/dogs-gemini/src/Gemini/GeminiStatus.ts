/**
 * =========================================================================
 *  GEMINI STATUS — ist Gemini Live fuer den Ausfuehrenden bereit?
 * =========================================================================
 *
 * Ein kleiner Base-Dog ohne Eltern. Er traegt das Plugin `gemini` (`static plugin`) und den Key-Eintrag `gemini`
 * (`static anmeldung`), und er sagt einer Kennel-Seite, ob sie ein Token holen kann: bereit nur in einem eigenen Lauf
 * (`kontext.eigenerLauf()` null) mit einem eigenen Schluessel (`herkunft: 'eigener'`). Er fragt nur, ob es den
 * Schluessel gibt — er ruft nie `fetch` und nie das Netz, er praegt nichts und wirft nie.
 *
 * Das Token holt die Seite selbst per POST /api/gemini/token vom eigenen Origin (Same-Origin-Schutz des Servers).
 */

import { Dog, type IHuntingDog } from '@martinschmieschek/slopdogs-core';
import { GEMINI_PLUGIN } from './plugin';
import {
    GEMINI_ALIAS,
    GEMINI_DOMAIN,
    GEMINI_EIGEN_SICHER_LIMIT,
    GEMINI_KEY_PFAD,
    GEMINI_MODELL,
    GEMINI_NOTBREMSE,
    GEMINI_NOTBREMSE_EINSTELLEN_PFAD,
    GEMINI_TOKEN_PFAD,
} from './konstanten';
import type { GeminiApiKeyAnmeldung, GeminiDogPlugin, GeminiLaufKontext, GeminiLuecke } from './typen';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DogClass = new (...args: any[]) => IHuntingDog<unknown>;

/** Warum Gemini Live in diesem Lauf nicht bereit ist. */
export type GeminiStatusGrund =
    'kein_kontext' | 'anonym' | 'fremder_kennel' | 'fremde_dogs' | 'nicht_bestaetigt' | 'nicht_verfuegbar' | 'kein_schluessel';

/** Das Ergebnis eines Laufs. */
export interface GeminiStatusErgebnis {
    readonly bereit: boolean;
    readonly grund?: GeminiStatusGrund;
    readonly hinweis: string;
    /** Wo die Seite das Token holt (POST, eigener Origin). */
    readonly tokenPfad: typeof GEMINI_TOKEN_PFAD;
    /** Nur bei `nicht_bestaetigt`, wenn der Server ihn nennt: die Kennel-Einstellungen. */
    readonly bestaetigenPfad?: string;
}

export class GeminiStatus extends Dog<GeminiStatusErgebnis> {
    /** Der Key-Eintrag `gemini` (core 0.3.9: mit Titel, Beschreibung, Hinweis und Bezugsadresse fuer die Kontoseite). */
    static readonly anmeldung: readonly GeminiApiKeyAnmeldung[] = [
        {
            art: 'apiKey',
            alias: GEMINI_ALIAS,
            domains: [GEMINI_DOMAIN],
            wozu: 'Kurzzeit-Tokens fuer Gemini-Live-Gespraeche aus deinem eigenen Key praegen',
            titel: 'Google Gemini',
            beschreibung:
                'Dein API-Key aus Google AI Studio. SlopDogs praegt daraus nur kurzlebige Einmal-Tokens fuer Gespraeche mit Gemini Live (je Token eine Sitzung: 30 Minuten im eigenen Kennel ohne fremden Code, sonst 10 Minuten); der Key selbst verlaesst den Server nie.',
            hinweis:
                'Im EWR, in der Schweiz und im Vereinigten Königreich nur mit bezahlter Stufe (Paid Services) nutzen — im kostenlosen Tarif darf Google Ein- und Ausgaben auswerten.',
            bezugUrl: 'https://aistudio.google.com/app/apikey',
        },
    ];

    /** Plugin `gemini` (core 0.3.9): POST /api/gemini/token. Der Server registriert es nur, wenn dieser Dog in der Config steht. */
    static readonly plugin: GeminiDogPlugin = GEMINI_PLUGIN;

    /** Haengt am Ausfuehrenden und an seinem Key-Store: nie cachen. */
    static readonly cacheClass = 'live';

    static readonly mcpGuidance: string =
        'GeminiStatus is stage 1 of Gemini Live: it only tells a kennel page whether the runner can get a Gemini Live token, it never ' +
        'talks to Google and has no voice client (the voice client and page follow in stage 2). Result: { bereit, grund?, hinweis, tokenPfad }. ' +
        `bereit is true only in the runner's own run (own kennel, own confirmed dogs) with the runner's OWN key under alias "${GEMINI_ALIAS}" ` +
        `(set_key, domain ${GEMINI_DOMAIN}; a key shared by the kennel owner does not count). grund: kein_kontext, anonym, fremder_kennel, ` +
        'fremde_dogs, nicht_bestaetigt (with bestaetigenPfad when the server names it), nicht_verfuegbar, kein_schluessel. ' +
        `The token itself comes ONLY from POST ${GEMINI_TOKEN_PFAD}, called by the page from its own origin with the signed-in session ` +
        '(the server refuses other origins with 403, bearer or personal tokens with 403 sitzung_noetig and anonymous calls with 401). The answer is { token, ablauf, modell } — a one-use ' +
        `ephemeral token for ${GEMINI_MODELL} (one session per token): valid 30 minutes without kennel or in the runner's own confirmed ` +
        'kennel without foreign code, otherwise 10 minutes (owner key, foreign or unconfirmed kennel); a session must start within 1 minute, ' +
        'reconnecting with the same token works until ablauf; never store, log or share it. Daily limits count 5-minute units (a 30-minute ' +
        'token costs 6, a 10-minute token 2); the owner with the own key in the own confirmed kennel has ' +
        `${GEMINI_EIGEN_SICHER_LIMIT.proMinute} per minute and his own emergency brake instead (units per 24 hours, default ` +
        `${GEMINI_NOTBREMSE.grenzeStandard}, set on ${GEMINI_NOTBREMSE_EINSTELLEN_PFAD}; read it with gemini_notbremse). ` +
        'Errors: 409 kein_schluessel (keyPfad), 429 ratenlimit (retry-after) or gemini_kontingent — every 429 names in bremse who braked ' +
        '(slopdogs_minute, slopdogs_tag, notbremse, besitzer_limit, google) and, where known, wartenSekunden (notbremse carries grenze ' +
        'and its wait; it counts only the own safe kennel with the own key, and it releases itself at most once in 24 hours, otherwise only ' +
        'the user in his settings under Keys can release it), ' +
        '502 gemini_abgelehnt/gemini_nicht_erreichbar/' +
        'gemini_antwort_ungueltig, 503 nicht_verfuegbar. Never put an API key into dog code or a page.';

    private kontext?: GeminiLaufKontext;

    /** core 0.3.4+ ruft das je Lauf (ILaufKontextEmpfaenger). */
    setLaufKontext(kontext: GeminiLaufKontext): void {
        this.kontext = kontext;
    }

    get name(): string {
        return GeminiStatus.name;
    }
    get description(): string {
        return (
            "Gemini Live readiness for the runner (stage 1): whether a kennel page can get a short-lived Gemini Live token from the runner's own " +
            `API key (alias "${GEMINI_ALIAS}"). Answers { bereit, grund?, hinweis, tokenPfad: "${GEMINI_TOKEN_PFAD}" } and never fails; ` +
            'grund is kein_kontext, anonym, fremder_kennel, fremde_dogs, nicht_bestaetigt, nicht_verfuegbar or kein_schluessel. ' +
            'Makes no network call. The token comes only from POST /api/gemini/token on the same origin; no voice client yet.'
        );
    }
    get icon(): string | undefined {
        return '🎙️';
    }
    get required(): DogClass[] {
        return [];
    }
    get optional(): DogClass[] {
        return [];
    }

    protected yieldCollectorFactory = async (): Promise<GeminiStatusErgebnis> => leseGeminiStatus(this.kontext);
}

/** Die Pruefung ohne Dog-Huelle (Tests). Wirft nie und ruft kein Netz. */
export async function leseGeminiStatus(kontext: GeminiLaufKontext | undefined): Promise<GeminiStatusErgebnis> {
    if (!kontext) return nichtBereit('kein_kontext');
    if (kontext.anonym) return nichtBereit('anonym');
    if (typeof kontext.eigenerLauf !== 'function') return nichtBereit('nicht_verfuegbar');
    let luecke: GeminiLuecke | null;
    try {
        luecke = await kontext.eigenerLauf();
    } catch {
        return nichtBereit('nicht_verfuegbar');
    }
    if (luecke) return nichtBereit(grundAusLuecke(luecke), luecke.bestaetigenPfad);
    if (typeof kontext.schluessel !== 'function') return nichtBereit('nicht_verfuegbar');
    try {
        const schluessel = await kontext.schluessel(GEMINI_ALIAS);
        if (!schluessel || schluessel.herkunft !== 'eigener') return nichtBereit('kein_schluessel');
    } catch {
        return nichtBereit('nicht_verfuegbar');
    }
    return {
        bereit: true,
        hinweis: `Bereit: hole ein Kurzzeit-Token per POST ${GEMINI_TOKEN_PFAD} (eine Sitzung, Modell ${GEMINI_MODELL}; gilt 30 Minuten im eigenen Kennel ohne fremden Code, sonst 10 Minuten).`,
        tokenPfad: GEMINI_TOKEN_PFAD,
    };
}

/** Nur die Gruende aus `eigenerLauf`, die hier Sinn haben; alles andere gilt als `nicht_verfuegbar`. */
function grundAusLuecke(luecke: GeminiLuecke): GeminiStatusGrund {
    switch (luecke.grund) {
        case 'anonym':
        case 'fremder_kennel':
        case 'fremde_dogs':
        case 'nicht_bestaetigt':
        case 'nicht_verfuegbar':
            return luecke.grund;
        default:
            return 'nicht_verfuegbar';
    }
}

const HINWEISE: Record<GeminiStatusGrund, string> = {
    kein_kontext: 'Dieser Server gibt Base-Dogs keinen Lauf-Kontext (core vor 0.3.4).',
    anonym: 'Nicht angemeldet: Gemini Live gibt es nur fuer angemeldete Nutzer mit eigenem Key.',
    fremder_kennel: 'Dieser Kennel gehoert nicht dir: Gemini Live laeuft nur in eigenen Kennels, mit deinem eigenen Key.',
    fremde_dogs:
        'Dieser Kennel enthaelt Dogs, die nicht aus deiner Hand stammen. Gemini Live gibt es nur, wenn alle eigenen Dogs im Kennel von dir sind.',
    nicht_bestaetigt:
        'Gemini Live gibt es in diesem Kennel erst, wenn du ihn (und deine Dogs darin) als eigene bestaetigst: in den Kennel-Einstellungen oder per MCP update_kennel { besitzBestaetigen: true }.',
    nicht_verfuegbar: 'Gemini Live ist auf diesem Server gerade nicht verfuegbar.',
    kein_schluessel: `Kein eigener Gemini-API-Key: hinterlege ihn unter dem Alias „${GEMINI_ALIAS}“ in der Key-Liste der Kontoseite (${GEMINI_KEY_PFAD}). Ein Key des Kennel-Besitzers zaehlt nicht.`,
};

function nichtBereit(grund: GeminiStatusGrund, bestaetigenPfad?: string): GeminiStatusErgebnis {
    return {
        bereit: false,
        grund,
        hinweis: HINWEISE[grund],
        tokenPfad: GEMINI_TOKEN_PFAD,
        ...(grund === 'nicht_bestaetigt' && bestaetigenPfad ? { bestaetigenPfad } : {}),
    };
}
