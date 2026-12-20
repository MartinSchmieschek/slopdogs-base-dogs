/**
 * =========================================================================
 *  KENNEL SHELL — nennt die Shell-Adresse eines Kennels und traegt das Plugin `shell`
 * =========================================================================
 */

import { Dog, type IHuntingDog } from '@martinschmieschek/slopdogs-core';
import { SHELL_PLUGIN } from './plugin';
import { SHELL_KENNEL_ID_RX } from './faehigkeiten';
import type { ShellDogPlugin } from './typen';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DogClass = new (...args: any[]) => IHuntingDog<unknown>;

export interface KennelShellErgebnis {
    muster: string;
    kennelIdMuster: string;
    hinweis: string;
}

export class KennelShell extends Dog<KennelShellErgebnis> {
    /** Plugin `shell`: Routen unter /api/shell. */
    static readonly plugin: ShellDogPlugin = SHELL_PLUGIN;

    static readonly cacheClass = 'static';

    static readonly mcpGuidance: string =
        'The shell wraps the kennel at its normal address GET /k/<kennelId> when the run delivers HTML and the kennel has registered at least one ' +
        'entry in shellFaehigkeiten (any entry, also only bewertbar or anmeldung): the answer is then the shell page and the kennel page runs full-size ' +
        'in a sandboxed frame inside it (srcdoc, origin null). That page can no longer be embedded anywhere (frame-ancestors none) and code that fetches ' +
        'the HTML of /k/<kennelId> gets the shell page. Without entries the kennel is served raw as before. JSON and files are never wrapped. ' +
        'The shell itself is a small round handle in the top right corner with a menu and a small request card below it; while microphone, camera, ' +
        'screen or a location track (standort_verfolgen) run, a red stop button next to the handle ends all recordings with one tap (always reachable, also over a pending card). ' +
        'FOR BUILDING AGENTS: inside the shell the kennel runs as srcdoc — location is about:srcdoc; path and query are in ' +
        'window.slopdogs = { kennel, pfad, query } (query with the leading "?"). Code that reads location.search/pathname/href must read window.slopdogs ' +
        'instead (invite links too). history.pushState/replaceState and localStorage do not work there. Relative addresses, fetch and POST to ' +
        '/k/<kennelId> work as before (the server sets a <base>); a clicked link without target navigates the browser tab (<base target=_top>). ' +
        'Capabilities: microphone, camera, screen, datei, zwischenablage, benachrichtigung, wachhalten, vollbild, standort, token:gemini, ' +
        'standort_verfolgen are requested by the page; bewertbar and anmeldung are menu capabilities. bewertbar: the menu shows the average ' +
        'stars to everybody and, for a signed-in ' +
        'visitor, stars (never on an own kennel) and favourite; no messages. anmeldung: the menu shows sign-in or account; the page may ask ' +
        '{ typ: "shell:anmeldung" } and gets { typ: "shell:anmeldung", angemeldet: true|false } (only yes or no, never who), and may send ' +
        '{ typ: "shell:anfrage", faehigkeit: "anmeldung" }: signed in -> shell:bereit { faehigkeit: "anmeldung", angemeldet: true }; otherwise a card ' +
        '"Fremder Kennel „<name>“ möchte, dass du dich anmeldest" whose button leads the tab to the sign-in and back to this address (the page loads ' +
        'anew), "Nein" or 60 s -> shell:abgelehnt (nutzer_abgelehnt, zeit_abgelaufen). With token:gemini the menu offers sign-in even without anmeldung. ' +
        'grund nicht_angemeldet always means "capability not registered", never "visitor not signed in" (that is anmeldung_noetig). ' +
        'Protocol: the page sends { typ: "shell:hallo" } to window.parent once; the shell answers with { typ: "shell:hallo-antwort", ' +
        'faehigkeiten } and a MessagePort (event.ports[0]) — every further message goes over that port: ' +
        '{ typ: "shell:anfrage", faehigkeit, optionen? }; answers shell:bereit / shell:abgelehnt (grund; a refused Gemini token also carries ' +
        'bremse slopdogs_minute|slopdogs_tag|notbremse|besitzer_limit|google and wartenSekunden when known, rounded up to whole minutes; ' +
        'notbremse is the emergency brake the user set; only in the own safe kennel it carries grenze in units and wartenSekunden ' +
        '(without them there it is released only by the user in his settings under Keys), in any other kennel just bremse — no page ' +
        'and no shell call can release it) / shell:beendet (grund?); ' +
        'standort_verfolgen records a GPS track (e.g. a ride): after shell:bereit the shell sends { typ: "shell:standort", faehigkeit: ' +
        '"standort_verfolgen", punkt: { lat, lon, genauigkeit, hoehe, tempo, richtung, zeit } } at most once per second (only the newest point in ' +
        'between; hoehe, tempo in m/s and richtung are null when unknown, zeit in ms) until shell:stopp, the stop button or "Aus" ' +
        '(shell:beendet); revoked or denied location rights (also the first browser prompt, after shell:bereit) end it with grund ' +
        'nutzer_abgelehnt, no fix (tunnel) ends nothing; the shell keeps the screen ' +
        'awake while it runs (best effort, regained after the page was hidden); WebRTC ' +
        'signalling shell:angebot, shell:antwort, shell:ice; { typ: "shell:griff", ecke: "oben-rechts"|"oben-links" } moves the handle to the other ' +
        'top corner (bottom corners are ignored: the phone keyboard would cover the recording ring; at most 4 moves per page load; it can never be ' +
        'hidden). A request shows a card "Fremder Kennel „<name>“ möchte ..." (or "Dein Kennel ...") with "Immer für diesen Kennel", "Einmal" and ' +
        '"Nein"; one card per capability. Remembered, microphone, camera, location, keep-awake and the Gemini token with the owner\'s key start ' +
        'without a card on the next request (at most 3 per minute and capability, then the card asks for one tap; the handle flashes on each such ' +
        'start, location read or token); screen, fullscreen, file, clipboard, notification and standort_verfolgen need one tap. Remembered permissions are bound to ' +
        'the visitor (anonymous visitors have their own), the owner, the registered capabilities and the editors: a new editor or a changed ' +
        "registration asks again; signing in, out or switching accounts forgets them all. Gemini with the visitor's own key starts without a card " +
        "only in the visitor's own confirmed kennel with no dogs from other hands (an editor who saves clears the confirmation); otherwise every token needs a card and is never remembered. " +
        'Expect shell:abgelehnt with grund nutzer_abgelehnt or zeit_abgelaufen; after a card ended without consent (Nein, 60 s, or the page ' +
        'withdrew it with shell:stopp) new requests of that capability get grund ruhezeit for 30 s, after the third Nein abgelehnt_fuer_seite until ' +
        'reload — so ask once, when the user acts, not in a loop. ' +
        'A second shell:hallo, any further document in the frame (navigation without a user click: location assignment, form.submit() from script) ' +
        'or document.open() ends everything — so a kennel with capabilities stays one page and uses fetch; window.open and target="_blank" keep working. ' +
        'A HEAD request sees no shell (it runs nothing) and returns the headers of the kennel itself (CSP with sandbox), while a GET that delivers HTML returns the ' +
        'headers of the shell page (CSP only frame-ancestors, Permissions-Policy per capability, COOP, no-store): HEAD and GET headers differ. Outside the shell ' +
        '(shell:hallo stays unanswered, e.g. the page opened in another way) show "no shell" after about 1.5 s. Prototype.';

    get name(): string {
        return KennelShell.name;
    }
    get description(): string {
        return 'Shell address pattern for a kennel: /k/<kennelId>, served as a fixed page that frames the kennel and grants the capabilities it registered after a click.';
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

    protected yieldCollectorFactory = async (): Promise<KennelShellErgebnis> => ({
        muster: '/k/<kennelId>',
        kennelIdMuster: SHELL_KENNEL_ID_RX.source,
        hinweis:
            'Open the address in a browser; the handle in the top right corner opens the menu with the capabilities the kennel registered (shellFaehigkeiten).',
    });
}
