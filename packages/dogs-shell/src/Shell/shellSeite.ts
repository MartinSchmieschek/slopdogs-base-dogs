/**
 * =========================================================================
 *  SHELL-SEITE — die Antwort unter /k/<id>, wenn der Lauf HTML liefert und der Server die Shell um den Kennel legt;
 *  /api/shell/skript (JS), /api/shell/stil (CSS)
 * =========================================================================
 *
 * Fester Code. Der Kennel bekommt die ganze Flaeche (Rahmen 100 % x 100 %, kein Rand, kein Scrollbalken der Shell); die Shell ist nur
 * ein kleiner runder Griff (oben rechts, ueber dem Kennel) mit einem Menue und einer Anfrage-Karte darunter. Griff, Menue und Karte
 * stehen im Top-Dokument und damit ueber dem Rahmen: der Kennel kann sie nicht ueberdecken, nur zwischen den beiden oberen Ecken waehlen
 * (unten verdeckte die Bildschirmtastatur den Aufnahme-Ring). Neben dem Griff steht, solange Mikrofon, Kamera, Bildschirm oder eine
 * GPS-Spur (standort_verfolgen) laufen,
 * ein roter Stopp-Knopf (`#stopp`): ein Klick beendet alle Aufnahmen, immer frei, nie unter Karte oder Menue.
 *
 * Das HTML traegt nur Daten aus dem Server (angemeldete Faehigkeiten aus einer festen Liste, Besitz, Anzeigename, Schluessel fuer
 * gemerkte Erlaubnisse, Konto-Marke, "eigen und sicher", Bewerten/Favorit) und Kennel-Inhalt an genau zwei Arten von Stellen, beide durch
 * `maskiereAttribut`: das HTML des Kennels als Wert von `data-srcdoc` am Rahmen und die uebernommenen Kopf-Angaben (Titel, og:/twitter:-Meta,
 * Icon nur als data:image/; siehe kopf.ts).
 * Das Skript liest die Kennel-ID aus dem Pfad, prueft sie noch einmal und setzt `srcdoc` des sandboxed Rahmens (ohne
 * allow-same-origin: Origin null) selbst — erst wenn die Shell lauscht, damit das erste `shell:hallo` des Kennels nicht ins Leere
 * geht. Die CSP dieser Seite erbt der Rahmen; sie darf ihn nicht enger fassen als `/k/` heute (der Server setzt nur
 * `frame-ancestors`). Server und Plugin pruefen ihr Protokoll (SHELL_PROTOKOLL, siehe routen.ts).
 *
 * Protokoll (alle `typ` mit Praefix `shell:`). Die Faehigkeiten haengen am DOKUMENT, nicht am Rahmen-Fenster: das erste
 * `shell:hallo` (per window.postMessage, nur vom Fenster des Rahmens) wird mit `shell:hallo-antwort` beantwortet, die einen
 * MessageChannel-Port (event.ports[0]) mitbringt, aber nur, wenn zuvor das Skript des Servers (Spitze des srcdoc) die Marke dieser
 * Antwort gezeigt hat (`shell:dokument`); beim Verlassen des Dokuments sendet es `shell:weg` und die Shell baut ab. Ein `hallo` ohne
 * Marke wird verworfen (fremdes Dokument nach einer Navigation). Alles Weitere laeuft nur ueber diesen Port. Ein spaeteres `shell:hallo`
 * oder ein zweites load-Ereignis baut alles ab: Medien stoppen, Verbindung und Port schliessen, Rahmen leeren, Meldung. Nie ein Neuaufbau.
 * Auch das erste load-Ereignis zaehlt nur, wenn das markierte Dokument selbst geladen hat (`shell:geladen` aus seinem load, binnen
 * LADE_FRIST_MS): sonst ist es ein Folgedokument (das markierte hat z. B. `shell:weg` verschluckt und vor seinem load navigiert).
 *   Kennel -> Shell (window): shell:hallo; vom Server-Skript: shell:dokument, shell:geladen, shell:weg, shell:titel { titel }
 *   Kennel -> Shell (Port):   shell:anfrage { faehigkeit, optionen? }, shell:stopp { faehigkeit }, shell:antwort { sdp }, shell:ice { ice },
 *                             shell:griff { ecke: 'oben-rechts' | 'oben-links' } (anderes wird ignoriert), shell:anmeldung;
 *                             kennel_lauf: shell:anfrage { faehigkeit: 'kennel_lauf', optionen: { anfrage, ziel, query?, body? } }
 *   Shell -> Kennel (Port):   shell:bereit { faehigkeit, ... }, shell:abgelehnt { faehigkeit, grund, detail?, bremse?, wartenSekunden?, grenze? },
 *                             (Notbremse: Wartezeit und Grenze nur im eigenen, sicheren Kennel), shell:beendet { faehigkeit, grund? },
 *                             shell:angebot { sdp }, shell:ice { ice }, shell:anmeldung { angemeldet },
 *                             shell:lauf-antwort { faehigkeit: 'kennel_lauf', anfrage, ok, status?, json?, fehler? },
 *                             shell:standort { faehigkeit: 'standort_verfolgen', punkt: { lat, lon, genauigkeit, hoehe, tempo, richtung, zeit } }
 *   Shell -> Kennel (window): shell:hallo-antwort { faehigkeiten, laufZiele? } + Port
 *
 * standort_verfolgen (0.4.0): eine GPS-Spur, z. B. einer Fahrt. Nach dem Tipp auf der Karte `shell:bereit`, dann laufend
 * `shell:standort` mit hoechstens einem Punkt je Sekunde (STANDORT_TAKT_MS; dazwischen nur der neueste): hoehe, tempo (m/s) und richtung
 * sind null, wenn das Geraet sie nicht kennt, zeit in ms. Ende mit `shell:stopp`, Stopp-Knopf oder "Aus" (`shell:beendet`); entzieht der
 * Besucher die Rechte, `shell:beendet { grund: 'nutzer_abgelehnt' }`. Kein Fix (Tunnel) beendet nichts. Die Shell haelt den Bildschirm
 * dabei selbst wach (eigener Wake Lock, nach dem Zurueckkehren neu geholt; ohne Wake Lock laeuft die Spur weiter). Gemerkt bleibt ein
 * Tipp auf "Starten": die Faehigkeit startet nie ohne Karte.
 *
 * kennel_lauf (0.3.0): Anfrage und Antwort statt Start und Stopp. Die Seite nennt eine Anfrage-ID (^[A-Za-z0-9_-]{1,64}$), ein Ziel und
 * hoechstens Query und Body; jede Antwort (auch jede Ablehnung) kommt als shell:lauf-antwort mit derselben ID, nie als shell:abgelehnt.
 * Das Ziel muss in der Startliste stehen, die der Server beim Seitenbau nennt (`data-lauf-ziele`, aus `shellLaufZiele` des Shell-Kennels;
 * die Seite erfaehrt sie in der hallo-antwort), sonst geht nichts ins Netz; ebenso ohne Anmeldung. Die Shell ruft `POST /api/shell/lauf`
 * mit `{ kennel: <Kennel aus dem eigenen Pfad>, ziel, query?, body? }` und der Sitzung; den Kennel nennt nie die Seite. Beim ersten Mal
 * je Seite fragt eine Karte ("Immer für diesen Kennel" merkt es wie jede Erlaubnis); danach laeuft jede Anfrage ohne Karte, der Griff
 * blitzt. Wartende Anfragen teilen sich eine Karte; "Nein" und Ablauf beantworten alle. Grenzen wie die Route: Body 8 KB, Antwort an die
 * Seite 64 KB (sonst `zu_gross`), hoechstens LAUF_OFFEN_MAX offen und LAUF_PRO_MINUTE je Minute.
 *
 * Menue-Faehigkeiten: `bewertbar` zeigt im Menue den Schnitt der Sterne (alle) und, angemeldet, Sterne (nicht am eigenen Kennel) und
 * Favorit. `anmeldung` zeigt Anmelden bzw. Konto; der Kennel darf fragen, ob der Besucher angemeldet ist (`shell:anmeldung` ->
 * `{ angemeldet: true|false }`, nie wer), und mit `shell:anfrage { faehigkeit: 'anmeldung' }` die Anmelde-Karte anstossen (fester Text,
 * das Ziel nur aus location der Shell). Ist `token:gemini` angemeldet, zeigt das Menue Anmelden auch ohne `anmeldung`.
 *
 * Anfrage: der Griff pulsiert, eine Karte unter dem Griff fragt mit festem Anfang 'Fremder Kennel „<Name>“ möchte ...' bzw.
 * 'Dein Kennel „<Name>“ möchte ...' (Name auf 40 Zeichen gekappt): "Immer für diesen Kennel" / "Einmal" / "Nein". Ein offenes Menue
 * bleibt offen (die Karte wartet, das Menue zeigt "Erlauben"); ein Tipp auf den Griff oeffnet das Menue auch bei offener Karte, die Karte
 * kommt nach dem Schliessen wieder. Je Faehigkeit hoechstens eine Karte; endet sie ohne Zusage ("Nein", 60 s, Rueckzug per shell:stopp),
 * lehnt die Shell neue Anfragen dieser Faehigkeit RUHE_MS lang ab (`ruhezeit`), nach dem dritten "Nein" bis zum Neuladen
 * (`abgelehnt_fuer_seite`); das gilt auch fuer die Anmelde-Karte.
 * "Immer" merkt die Erlaubnis im localStorage dieser Origin unter dem Schluessel des Servers (Lineage, Besitzer, angemeldete Faehigkeiten,
 * Editoren und Besucher; opak) und der Faehigkeit; aendert sich etwas davon, aendert sich der Schluessel und die Shell fragt neu. Nie ueber
 * Konten hinweg: weicht beim Laden die gespeicherte Konto-Marke von der des Servers ab, loescht die Shell alle ihre Eintraege (war ein
 * anderes Konto hier, auch den Speicher der Kennel-Liste: SHELL_GERAET_PRAEFIXE, dieselbe Abmelde-Routine wie in Angular und der
 * Kennel-Liste). Nach dem Laden raeumt sie nie mehr auf: eine fremde oder fehlende Marke (auch per storage-Ereignis) baut ab, und die
 * Seite fasst den Speicher nicht mehr an. Ohne Konto-Marke oder Schluessel merkt sie nichts.
 * Was die Seite beim Laden erfuhr, kann veralten (anderes Konto am Geraet, Sitzung abgelaufen, neue Editoren, Bestaetigung gefallen):
 * jeder Start ohne Karte fragt darum den Server, das Gemini-Token auf seiner Route, alles andere ueber `POST /api/shell/pruefe`
 * (`{ kennel, faehigkeit, konto, erlaubnis, ohneKarte: true }`). `konto_gewechselt` (auch ein 401 der Token-Route, waehrend die Seite
 * angemeldet war) loescht das Gedaechtnis des alten Kontos und baut ab; `karte_noetig` (und jeder Fehler) zeigt die volle Karte, und die
 * Seite merkt ab da nichts mehr unter dem alten Schluessel. Seite und Skript tragen dasselbe SHELL_PROTOKOLL (`data-protokoll`,
 * `?v=`): passt es nicht (Deploy-Ueberlappung), setzt das Skript nur den Kennel in den sandboxed Rahmen, ohne Griff und Port.
 * Gemerkt starten Mikrofon, Kamera, Standort, Wach halten und das Gemini-Token mit dem Key des Besitzers ohne Karte, hoechstens
 * AUTO_PRO_MINUTE mal je Minute und Faehigkeit (darueber die Karte mit "Starten"); jeder solche Start und jede gelieferte Standort-Lesung
 * oder jedes Gemini-Token laesst den Griff kurz aufblitzen. Bildschirm, Vollbild, Datei, Zwischenablage und Benachrichtigung brauchen eine
 * Geste des Browsers: dort bleibt ein Tipp auf der Karte; ebenso fuer die GPS-Spur (standort_verfolgen), die lange laeuft. Gemini mit
 * dem eigenen Key kommt ohne Karte nur im eigenen, sicheren Kennel (`eigenSicher`: bestaetigt, ohne fremde Haende), sonst jedes Mal
 * mit Karte und nie "Immer". Der Kennel-Inhalt kommt nie an den localStorage (Origin null). Jede Karte und jedes Menue nimmt 600 ms
 * nach Erscheinen oder Umbau keinen Klick an (der Kennel bestimmt das Timing), auch das Oeffnen per Griff nach einem Eckwechsel; frei
 * sind nur "Aus", "Nein", "Widerrufen", der Stopp-Knopf und das Schliessen des Menues.
 */

import {
    laufZieleAus,
    SHELL_LAUF_ANTWORT_MAX,
    SHELL_LAUF_BODY_MAX,
    SHELL_LAUF_QUERY_MAX,
    SHELL_LAUF_WERT_MAX,
    SHELL_LAUF_ZIELE_MAX,
    type ShellFaehigkeit,
} from './faehigkeiten';
import type { KennelKopf } from './kopf';
import { SHELL_PROTOKOLL } from './typen';

/**
 * Was ein Geraet ueber das Konto weiss, das zuletzt hier war: die gemerkten Erlaubnisse der Shell und der Speicher der Kennel-Liste
 * (Sortierung, zuletzt geoeffnet, gemerkte erste Seite). Abmelden loescht beides, in jeder Oberflaeche dieselbe Routine (Angular
 * `forgetDeviceMemory`, Kennel-Liste `K.forgetDevice`, Shell bei Kontowechsel); der Server prueft, dass die Listen gleich bleiben.
 */
export const SHELL_GERAET_PRAEFIXE: readonly string[] = Object.freeze(['slopdogs.shell.v1.', 'slopdogs.kennelList.']);

/** Was der Server ueber den Kennel weiss (Anmeldung, Besitz, wer das Gemini-Token bezahlt, Bewerten). */
export interface ShellKennelInfo {
    readonly faehigkeiten: readonly ShellFaehigkeit[];
    readonly besitz: 'eigen' | 'fremd';
    readonly geminiZahlt?: 'du' | 'besitzer' | 'keiner' | 'anmelden' | 'limit';
    /** Angemeldet? Bestimmt die Route fuer das Gemini-Token (Sitzung oder Besucher-Route) und das Menue (Anmelden oder Konto). */
    readonly angemeldet?: boolean;
    /** Verbleibende Besucher-Nutzungen des eigenen Besucher-Keys heute (nur dem Besitzer gezeigt); null = unbegrenzt; fehlt = nicht gezeigt. */
    readonly geminiRest?: number | null;
    /** Anzeigename des Kennels (vom Besitzer gesetzt: fremder Text, nur maskiert in die Seite). */
    readonly name?: string;
    /** Opaker Schluessel fuer gemerkte Erlaubnisse (Lineage, Besitzer, Faehigkeiten, Editoren, Besucher); fehlt = nichts merken. */
    readonly erlaubnisSchluessel?: string;
    /**
     * Opake Marke des Besuchers (kennel-unabhaengig, anonym eine eigene). Weicht die im Browser gemerkte ab, loescht die Shell alle
     * gemerkten Erlaubnisse; fehlt sie = nichts merken. Form wie der Schluessel.
     */
    readonly kontoMarke?: string;
    /**
     * Eigener Kennel aus sicherer Hand (Kennel und eigene Dogs bestaetigt, keine Dogs aus fremder Hand; Regel wie beim Drive-Dog — speichert ein Editor, faellt die Bestaetigung): nur dann holt die Shell
     * das Gemini-Token mit dem eigenen Key ohne Karte.
     */
    readonly eigenSicher?: boolean;
    /** Darf der Besucher bewerten? `anmelden` = erst nach Anmeldung, `nein` = Besitzer/Editor. */
    readonly bewerten?: 'ja' | 'anmelden' | 'nein';
    /** Ist der Kennel ein Favorit des angemeldeten Besuchers? Fehlt anonym. */
    readonly favorit?: boolean;
    /**
     * Ziele fuer `kennel_lauf` (Lineage-IDs, hoechstens 10; Spalte `shellLaufZiele` des Shell-Kennels, nur der Besitzer setzt sie). Der
     * Server liefert sie nur, wenn `kennel_lauf` angemeldet ist; die Seite nimmt nur IDs in Form (`laufZieleAus`).
     */
    readonly laufZiele?: readonly string[];
}

function esc(text: string): string {
    return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * Die einzige Funktion, die fremden Inhalt (das HTML des Kennels, die Kopf-Angaben, den Anzeigenamen) in diese Seite schreibt: als Wert
 * eines in doppelte Anfuehrungszeichen gesetzten Attributs (oder als Titeltext). `&`, `"`, `'`, `<` und `>` werden zu Zeichenverweisen;
 * der Browser macht sie beim Lesen wieder zu genau dem urspruenglichen Text. Nichts kann ausbrechen.
 */
export function maskiereAttribut(text: string): string {
    return esc(text);
}

/**
 * Was der Rahmen von den Funktionen des Browsers bekommt (Attribut `allow`). Die angemeldeten Faehigkeiten (Mikrofon, Kamera, Bildschirm,
 * Zwischenablage, Standort, Wach halten, Vollbild) gehen NIE hierueber, sondern nur ueber die Shell (Karte, Anzeige). Hier stehen nur
 * Funktionen, die der Kennel unter /k/ heute auch ohne Shell nutzt, die keine Freigabe des Nutzers brauchen und nichts aufnehmen:
 *   autoplay        Ton und Video nach einer Geste im Kennel (Spiele, Player)
 *   gamepad         Gamepads (Spiele)
 *   accelerometer, gyroscope, magnetometer   Lage- und Bewegungssensoren (Handy-Spiele); ohne Kopf-Sperre der Seite (siehe faehigkeiten.ts)
 *   web-share       Teilen-Dialog des Systems (nur nach Geste, der Nutzer waehlt das Ziel)
 * Alles Weitere (usb, serial, hid, bluetooth, midi, payment, Passkeys, xr, ...) bleibt aus: es fragt den Nutzer nach dem Origin "null".
 */
export const SHELL_RAHMEN_ALLOW = 'autoplay; gamepad; accelerometer; gyroscope; magnetometer; web-share';

/**
 * Die Sandbox des Rahmens. Wie die CSP-Sandbox unter /k/ (SecurityHeaders.KENNEL_SANDBOX des Servers), dazu
 * `allow-top-navigation-by-user-activation`: ein Link (der Server setzt `<base target="_top">`) fuehrt nach einem Klick den Tab weiter
 * wie ohne Shell, statt den Rahmen auf ein fremdes Dokument zu setzen. Ohne Geste bleibt die Navigation im Rahmen (dann baut die Shell
 * ab). Nie `allow-same-origin`: der Kennel-Inhalt bleibt Origin null (kein localStorage, keine Cookies, keine Antworten der API).
 */
export const SHELL_RAHMEN_SANDBOX =
    'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-pointer-lock allow-orientation-lock allow-top-navigation-by-user-activation';

/** Die Form der Marke je Antwort (zufaellig, vom Server): nur diese Zeichen kommen in Attribut und Skript. */
export const SHELL_MARKE_RX = /^[A-Za-z0-9_-]{16,64}$/;

/** Die Form des Erlaubnis-Schluessels und der Konto-Marke (vom Server, opak). */
export const SHELL_ERLAUBNIS_RX = /^[A-Za-z0-9_-]{16,64}$/;

/** Titel, Viewport, Icon und Meta der Shell-Seite: jede fremde Stelle durch `maskiereAttribut`, die Schluessel aus kopf.ts (enges Muster). */
export function kopfHtml(kopf: KennelKopf, ersatzTitel: string): string {
    const titel = kopf.titel || ersatzTitel || 'SlopDogs';
    const viewport = ['width=device-width', 'initial-scale=1', ...kopf.viewportZusatz].join(', ');
    const zeilen = [
        `<title>${maskiereAttribut(titel)}</title>`,
        `<meta name="viewport" content="${maskiereAttribut(viewport)}">`,
        ...(kopf.icon ? [`<link rel="icon" href="${maskiereAttribut(kopf.icon)}">`] : []),
        ...kopf.meta.map(
            (m) =>
                `<meta ${m.attribut === 'property' ? 'property' : 'name'}="${maskiereAttribut(m.schluessel)}" content="${maskiereAttribut(m.inhalt)}">`,
        ),
    ];
    return zeilen.join('\n');
}

const KEIN_KOPF: KennelKopf = Object.freeze({ meta: [], viewportZusatz: [] });

export function shellHtml(info: ShellKennelInfo, srcdoc = '', marke = '', kopf: KennelKopf = KEIN_KOPF): string {
    return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
${kopfHtml(kopf, info.name ?? '')}
<link rel="stylesheet" href="/api/shell/stil?v=${SHELL_PROTOKOLL}">
<script src="/api/shell/skript?v=${SHELL_PROTOKOLL}" defer></script>
</head>
<body data-protokoll="${SHELL_PROTOKOLL}" data-faehigkeiten="${esc(info.faehigkeiten.join(','))}" data-besitz="${esc(info.besitz)}" data-gemini-zahlt="${esc(info.geminiZahlt ?? 'keiner')}" data-angemeldet="${info.angemeldet === true ? '1' : '0'}" data-gemini-rest="${info.geminiRest === undefined ? '' : info.geminiRest === null ? 'unbegrenzt' : String(Math.max(0, Math.trunc(info.geminiRest)))}" data-name="${maskiereAttribut((info.name ?? '').slice(0, 120))}" data-erlaubnis="${info.erlaubnisSchluessel && SHELL_ERLAUBNIS_RX.test(info.erlaubnisSchluessel) ? info.erlaubnisSchluessel : ''}" data-konto="${info.kontoMarke && SHELL_ERLAUBNIS_RX.test(info.kontoMarke) ? info.kontoMarke : ''}" data-eigen-sicher="${info.eigenSicher === true ? '1' : '0'}" data-bewerten="${info.bewerten === 'ja' || info.bewerten === 'nein' ? info.bewerten : 'anmelden'}" data-favorit="${info.favorit === true ? '1' : info.favorit === false ? '0' : ''}" data-lauf-ziele="${esc(laufZieleAus(info.faehigkeiten, info.laufZiele).join(','))}">
<div id="buehne" class="ecke-oben-rechts">
<iframe id="rahmen" title="Kennel" sandbox="${SHELL_RAHMEN_SANDBOX}" allow="${SHELL_RAHMEN_ALLOW}" data-marke="${esc(marke)}" data-srcdoc="${maskiereAttribut(srcdoc)}"></iframe>
<button id="griff" type="button" aria-label="SlopDogs-Menü" aria-haspopup="true" aria-expanded="false"><span class="punkt aufnahme" hidden></span><span class="punkt wach" hidden></span><span class="punkt hinweis" hidden></span></button>
<button id="stopp" type="button" aria-label="Aufnahme beenden" title="Aufnahme beenden" hidden></button>
<div id="menue" role="menu" aria-label="SlopDogs-Menü" hidden></div>
<div id="karte" role="alertdialog" aria-live="assertive" hidden></div>
<p id="meldung" role="status" hidden></p>
</div>
</body>
</html>
`;
}

export const SHELL_STIL = `html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#fff}
#buehne{position:fixed;inset:0;overflow:hidden;background:#fff}
#rahmen{position:absolute;inset:0;width:100%;height:100%;border:0;margin:0;padding:0;display:block;background:#fff}
[hidden]{display:none!important}
#griff{position:absolute;z-index:2147483646;top:calc(env(safe-area-inset-top,0px) + 8px);right:calc(env(safe-area-inset-right,0px) + 8px);width:28px;height:28px;min-width:28px;min-height:28px;margin:0;padding:0;box-sizing:border-box;border-radius:50%;border:1px solid rgba(255,255,255,.6);background:rgba(24,26,32,.62);color:#fff;opacity:.45;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.35);transition:opacity .15s;-webkit-tap-highlight-color:transparent;touch-action:manipulation;font:0/0 a}
#griff::before{content:"";position:absolute;left:50%;top:50%;width:10px;height:10px;margin:-6px 0 0 -6px;border-radius:50%;border:2px solid currentColor}
#griff:hover,#griff:focus-visible,#griff.offen,#griff.aufnahme,#griff.bittet,#griff.hinweis{opacity:1}
#griff:focus-visible{outline:2px solid #6ab0ff;outline-offset:2px}
#griff.aufnahme{box-shadow:0 0 0 2px #e11d2e,0 1px 4px rgba(0,0,0,.35)}
#griff.bittet{animation:shellpuls 1.2s ease-in-out infinite}
@keyframes shellpuls{0%,100%{box-shadow:0 0 0 0 rgba(255,196,0,.95)}50%{box-shadow:0 0 0 7px rgba(255,196,0,0)}}
#griff.blitz{opacity:1;animation:shellblitz 1.5s ease-out 1}
#griff.aufnahme.blitz{animation-name:shellblitzaufnahme}
@keyframes shellblitz{0%{box-shadow:0 0 0 0 rgba(34,211,238,.95)}100%{box-shadow:0 0 0 10px rgba(34,211,238,0)}}
@keyframes shellblitzaufnahme{0%{box-shadow:0 0 0 2px #e11d2e,0 0 0 2px rgba(34,211,238,.95)}100%{box-shadow:0 0 0 2px #e11d2e,0 0 0 12px rgba(34,211,238,0)}}
@media (prefers-reduced-motion:reduce){#griff.bittet{animation:none;box-shadow:0 0 0 2px #fc0}#griff.blitz{animation:none;box-shadow:0 0 0 3px #22d3ee}#griff.aufnahme.blitz{animation:none;box-shadow:0 0 0 2px #e11d2e,0 0 0 5px #22d3ee}}
#stopp{position:absolute;z-index:2147483647;top:calc(env(safe-area-inset-top,0px) + 8px);right:calc(env(safe-area-inset-right,0px) + 42px);width:28px;height:28px;min-width:28px;min-height:28px;margin:0;padding:0;box-sizing:border-box;border-radius:50%;border:1px solid #fff;background:#e11d2e;color:#fff;opacity:1;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.35);-webkit-tap-highlight-color:transparent;touch-action:manipulation;font:0/0 a}
#stopp::before{content:"";position:absolute;left:50%;top:50%;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:2px;background:currentColor}
#stopp:focus-visible{outline:2px solid #6ab0ff;outline-offset:2px}
.punkt{position:absolute;border-radius:50%;border:1px solid #fff;box-sizing:border-box}
.punkt.aufnahme{width:10px;height:10px;top:-3px;right:-3px;background:#e11d2e}
.punkt.wach{width:8px;height:8px;bottom:-2px;right:-2px;background:#6ab0ff}
.punkt.hinweis{width:9px;height:9px;top:-3px;left:-3px;background:#ffc400}
#menue,#karte,#meldung{position:absolute;z-index:2147483645;top:calc(env(safe-area-inset-top,0px) + 42px);right:calc(env(safe-area-inset-right,0px) + 8px);width:300px;max-width:calc(100vw - 16px);max-height:calc(100% - 60px);overflow:auto;box-sizing:border-box;margin:0;padding:10px 12px;border-radius:10px;border:1px solid #3a3f4b;background:#1b1e25;color:#ececec;box-shadow:0 8px 28px rgba(0,0,0,.45);font:14px/1.35 system-ui,-apple-system,sans-serif;text-align:left}
#buehne.ecke-oben-links #griff{right:auto;left:calc(env(safe-area-inset-left,0px) + 8px)}
#buehne.ecke-oben-links #stopp{right:auto;left:calc(env(safe-area-inset-left,0px) + 42px)}
#buehne.ecke-oben-links #menue,#buehne.ecke-oben-links #karte,#buehne.ecke-oben-links #meldung{right:auto;left:calc(env(safe-area-inset-left,0px) + 8px)}
@media (max-width:480px){#menue,#karte,#meldung,#buehne[class] #menue,#buehne[class] #karte,#buehne[class] #meldung{left:8px;right:8px;width:auto;max-width:none}}
#karte{border-color:#ffc400}
#meldung{background:#3a1d1d;border-color:#a33;color:#fcc}
.s-kopf{font-weight:600;margin:0 0 2px;word-break:break-word}
.s-leise{color:#9aa3b2;font-size:12px;margin:0 0 6px;word-break:break-all}
.s-teil{border-top:1px solid #2e333d;margin-top:8px;padding-top:8px}
.s-titel{font-size:12px;text-transform:none;letter-spacing:.02em;color:#9aa3b2;margin:0 0 4px}
.s-zeile{display:flex;align-items:center;gap:8px;margin:4px 0;min-height:30px}
.s-zeile>span{flex:none}
.s-zeile>span:first-child{flex:1;min-width:0}
.s-text{margin:0 0 8px;word-break:break-word}
.s-knoepfe{display:flex;flex-wrap:wrap;gap:6px}
#buehne.gesperrt #karte .s-k:not(.s-frei),#buehne.gesperrt #menue .s-k:not(.s-frei){opacity:.5;cursor:wait}
#buehne button.s-k,#buehne a.s-k{font:inherit;font-size:13px;line-height:1.2;padding:6px 10px;border-radius:7px;border:1px solid #4a5160;background:#2a2f3a;color:#f0f0f0;cursor:pointer;text-decoration:none;display:inline-block}
#buehne button.s-k:disabled{opacity:.45;cursor:default}
#buehne .s-k.haupt{border-color:#ffc400;background:#3d3418;color:#ffe38a}
#buehne .s-k.aus{border-color:#e05563;background:#4a1d23}
#buehne .s-k.stern{padding:4px 7px;font-size:16px;color:#ffc400;background:transparent;border-color:transparent}
#buehne .s-k.stern[aria-pressed="false"]{color:#5c6372}
.s-an{color:#ff6b78;font-weight:600}
`;

export const SHELL_SKRIPT = String.raw`(function () {
  'use strict';
  var PROTOKOLL = '${SHELL_PROTOKOLL}';
  var GERAET_PRAEFIXE = ${JSON.stringify(SHELL_GERAET_PRAEFIXE)};
  var KENNEL_ID_RX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  var ERLAUBNIS_RX = /^[A-Za-z0-9_-]{16,64}$/;
  var TYPEN = ['shell:anfrage', 'shell:stopp', 'shell:antwort', 'shell:ice', 'shell:griff', 'shell:anmeldung'];
  // Nur die oberen Ecken: unten verdeckt die Bildschirmtastatur den Aufnahme-Ring am Griff.
  var ECKEN = ['oben-rechts', 'oben-links'];
  var ECKWECHSEL_MAX = 4;
  var KLICK_SPERRE_MS = 600;
  var KARTE_MS = 60000;
  // Endet eine Karte ohne Zusage (Nein, Ablauf, Rueckzug), lehnt die Shell neue Anfragen dieser Faehigkeit so lange ab; nach NEIN_MAX
  // Absagen bis zum Neuladen. Sonst haelt ein Kennel mit staendig neuen Karten den Griff besetzt.
  var RUHE_MS = 30000;
  var NEIN_MAX = 3;
  // Gemerkt ohne Geste: hoechstens so viele Starts ohne Karte je Faehigkeit und gleitender Minute, darueber die Karte mit "Starten".
  var AUTO_PRO_MINUTE = 3;
  var AUTO_FENSTER_MS = 60000;
  var BLITZ_MS = 1500;
  var LADE_FRIST_MS = 1500;
  var GROESSE_MAX = 25 * 1024 * 1024;
  var NAME_MAX = 40;
  // kennel_lauf: Grenzen wie die Route /lauf; dazu hoechstens so viele offene Anfragen (wartend und laufend) und so viele je Minute.
  var LAUF = 'kennel_lauf';
  var LAUF_PFAD = '/api/shell/lauf';
  var LAUF_ZIELE_MAX = ${SHELL_LAUF_ZIELE_MAX};
  var LAUF_QUERY_MAX = ${SHELL_LAUF_QUERY_MAX};
  var LAUF_WERT_MAX = ${SHELL_LAUF_WERT_MAX};
  var LAUF_BODY_MAX = ${SHELL_LAUF_BODY_MAX};
  var LAUF_ANTWORT_MAX = ${SHELL_LAUF_ANTWORT_MAX};
  var LAUF_SCHLUESSEL_RX = /^[A-Za-z0-9_.-]{1,64}$/;
  var LAUF_ID_RX = /^[A-Za-z0-9_-]{1,64}$/;
  var LAUF_OFFEN_MAX = 8;
  var LAUF_PRO_MINUTE = 20;
  var LAUF_FRIST_MS = 30000;
  // standort_verfolgen: hoechstens ein Punkt je Takt an den Kennel; die Frist geht an watchPosition (ohne Fix laeuft die Spur weiter).
  var VERFOLGEN = 'standort_verfolgen';
  var STANDORT_TAKT_MS = 1000;
  var STANDORT_FRIST_MS = 30000;
  // Browser-Faehigkeiten (der Kennel fragt sie an). Die Menue-Faehigkeiten 'bewertbar' und 'anmeldung' stehen bewusst nicht hier.
  var NAMEN = {
    microphone: 'Mikrofon', camera: 'Kamera', screen: 'Bildschirm', datei: 'Datei', zwischenablage: 'Zwischenablage',
    benachrichtigung: 'Benachrichtigung', wachhalten: 'Wach halten', vollbild: 'Vollbild', standort: 'Standort', 'token:gemini': 'Gemini',
    standort_verfolgen: 'Standort verfolgen'
  };
  var AKTION = {
    microphone: 'dein Mikrofon nutzen', camera: 'deine Kamera nutzen', screen: 'deinen Bildschirm sehen', datei: 'eine Datei von dir bekommen',
    'zwischenablage:lesen': 'deine Zwischenablage lesen', 'zwischenablage:schreiben': 'in deine Zwischenablage schreiben',
    benachrichtigung: 'dir eine Benachrichtigung zeigen', wachhalten: 'den Bildschirm wach halten', vollbild: 'in den Vollbildmodus wechseln',
    standort: 'deinen Standort wissen',
    standort_verfolgen: 'deinen Standort fortlaufend aufzeichnen (der Bildschirm bleibt dabei an)',
    kennel_lauf: 'den verknüpften Kennel mit deiner Anmeldung lesen und darin schreiben',
    // Die Dauer ist an GEMINI_TOKEN_LEBENSDAUER_KURZ_MS in dogs-gemini gekoppelt: jede Karte fuer ein Token betrifft die kurze Laufzeit
    // (die lange gibt es nur fuer den eigenen Key im eigenen, sicheren Kennel, und der kommt ohne Karte).
    'token:gemini@du': 'Gemini mit deinem Key nutzen (eine Sitzung bis 10 Minuten) - das kostet dein Kontingent',
    'token:gemini@besitzer': 'Gemini mit dem Key des Besitzers nutzen (eine Sitzung bis 10 Minuten)'
  };
  var ANZEIGE = {
    microphone: 'Mikrofon aktiv', camera: 'Kamera aktiv', screen: 'Bildschirm wird geteilt', wachhalten: 'Wach halten aktiv', vollbild: 'Vollbild',
    standort_verfolgen: 'Standort wird aufgezeichnet'
  };
  // Kurzer Text am Griff, wenn etwas ohne Karte gestartet oder geliefert wurde (der Griff blitzt dazu auf).
  var BLITZ = { microphone: 'Mikrofon gestartet', camera: 'Kamera gestartet', wachhalten: 'Wach halten gestartet', standort: 'Standort gelesen', 'token:gemini': 'Gemini-Token geholt', kennel_lauf: 'Verknüpfter Kennel gelaufen' };
  var MEDIEN = { microphone: 1, camera: 1, screen: 1 };
  // Laufende Aufnahmen: roter Ring am Griff, der Stopp-Knopf beendet sie alle. Die GPS-Spur zaehlt dazu.
  var AUFNAHMEN = ['microphone', 'camera', 'screen', 'standort_verfolgen'];
  // Gemerkt starten diese ohne Karte (der Browser braucht keine Geste); alle anderen brauchen einen Tipp auf der Karte.
  // standort_verfolgen bewusst nicht: eine Spur laeuft lange und im Hintergrund der Fahrt, jeder Start ist ein Tipp auf "Starten".
  var OHNE_GESTE = { microphone: 1, camera: 1, standort: 1, wachhalten: 1, 'token:gemini': 1 };
  var $ = function (id) { return document.getElementById(id); };
  var rahmen = $('rahmen');
  var buehne = $('buehne');
  var griff = $('griff');
  var stoppKnopf = $('stopp');
  var menue = $('menue');
  var karte = $('karte');
  var body = document.body;
  var daten = function (n) { return body.getAttribute('data-' + n) || ''; };
  // Seite und Skript aus verschiedenen Staenden (Deploy-Ueberlappung): nur der Kennel im sandboxed Rahmen, ohne Griff, Port und
  // Faehigkeiten — wie roh mit Sandbox. Nie eine Shell, die Attribute anders liest, als die Seite sie meint.
  if (daten('protokoll') !== PROTOKOLL) {
    griff.hidden = true;
    stoppKnopf.hidden = true;
    rahmen.removeAttribute('data-marke');
    rahmen.srcdoc = rahmen.getAttribute('data-srcdoc') || '';
    rahmen.removeAttribute('data-srcdoc');
    return;
  }
  var roh = daten('faehigkeiten').split(',');
  var angemeldet = roh.filter(function (f) { return NAMEN[f]; });
  var bewertbar = roh.indexOf('bewertbar') >= 0;
  var mitAnmeldung = roh.indexOf('anmeldung') >= 0;
  // kennel_lauf ist keine Browser-Faehigkeit (kein Zustand, kein Start/Stopp): eigene Merker. Die Ziele nur aus der Seite des Servers.
  var mitLauf = roh.indexOf(LAUF) >= 0;
  var laufZiele = mitLauf ? daten('lauf-ziele').split(',').filter(function (z, i, alle) { return KENNEL_ID_RX.test(z) && alle.indexOf(z) === i; }).slice(0, LAUF_ZIELE_MAX) : [];
  // Was der Kennel in der hallo-antwort sieht: alle angemeldeten Faehigkeiten, auch die des Menues.
  var alleAngemeldet = angemeldet.concat(bewertbar ? ['bewertbar'] : [], mitAnmeldung ? ['anmeldung'] : [], mitLauf ? [LAUF] : []);
  var istAngemeldet = daten('angemeldet') === '1';
  var fremd = daten('besitz') === 'fremd';
  var zahlt = daten('gemini-zahlt');
  var schluessel = ERLAUBNIS_RX.test(daten('erlaubnis')) ? daten('erlaubnis') : '';
  var konto = ERLAUBNIS_RX.test(daten('konto')) ? daten('konto') : '';
  // Gemini mit dem eigenen Key ohne Karte nur im eigenen Kennel aus sicherer Hand (der Server rechnet es wie beim Drive-Dog).
  var eigenSicher = daten('eigen-sicher') === '1' && !fremd && istAngemeldet;
  var zustand = {};
  var pc = null, kette = Promise.resolve(), antwortWarten = null;
  var port = null, gesperrt = false, ladeZahl = 0;
  // Jede Aenderung an Menue oder Karte sperrt Aktions-Klicks fuer KLICK_SPERRE_MS: sonst rutscht etwas unter den Zeiger, das gerade erst
  // anders aussah. Ein Zeiger-Klick zaehlt nur, wenn auch sein Druecken nach der Sperre kam; ein verschluckter Klick startet die Sperre
  // neu (ein Klick-Takt des Kennels laeuft so ins Leere); gesperrte Knoepfe sehen gesperrt aus. Was nur Rechte wegnimmt ("Aus", "Nein",
  // "Widerrufen"), ist frei.
  var layoutSeit = 0, druckSeit = 0, sperrUhr = null;
  function umgebaut() {
    layoutSeit = Date.now();
    buehne.classList.add('gesperrt');
    clearTimeout(sperrUhr);
    sperrUhr = setTimeout(function () { if (!frisch()) buehne.classList.remove('gesperrt'); }, KLICK_SPERRE_MS + 20);
  }
  function frisch() { return Date.now() - layoutSeit < KLICK_SPERRE_MS; }
  function klickZaehlt(e) {
    if (frisch()) return false;
    // detail 0 = Tastatur (Enter/Leertaste im Shell-Dokument); sonst muss das Druecken nach der Sperre liegen.
    return !(e && e.detail > 0) || druckSeit - layoutSeit >= KLICK_SPERRE_MS;
  }
  function kappe(wert, max) { return typeof wert === 'string' ? wert.slice(0, max) : ''; }

  var treffer = /^\/k\/([^/]+)\/?$/.exec(location.pathname);
  var kennelId = treffer ? decodeURIComponent(treffer[1]) : '';
  if (!KENNEL_ID_RX.test(kennelId)) { meldung('Ungültige Kennel-ID.'); return; }
  var anzeigeName = (daten('name') || kennelId).slice(0, 120);
  // Karten beginnen mit festem Text, der Name steht nur kurz und als Zitat darin: er kann keinen Systemtext nachahmen.
  // Anfuehrungszeichen im Namen fallen weg (sonst schloesse der Name das Zitat und haengte eigenen Text an).
  var zitierbar = anzeigeName.replace(/[\u0022\u00ab\u00bb\u2018-\u201f\u2039\u203a]/g, '').trim() || kennelId;
  var kurzName = zitierbar.length > NAME_MAX ? zitierbar.slice(0, NAME_MAX - 1) + '…' : zitierbar;
  var kartenAnfang = (fremd ? 'Fremder Kennel „' : 'Dein Kennel „') + kurzName + '“';

  function el(tag, klasse, text) {
    var e = document.createElement(tag);
    if (klasse) e.className = klasse;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function knopf(text, klasse, tun, frei) {
    var k = el('button', 's-k' + (klasse ? ' ' + klasse : ''), text);
    k.type = 'button';
    if (frei) k.className += ' s-frei';
    k.addEventListener('click', function (e) { e.stopPropagation(); if (!frei && !klickZaehlt(e)) { umgebaut(); return; } tun(e); });
    return k;
  }
  buehne.addEventListener('pointerdown', function () { druckSeit = Date.now(); }, true);
  function sperreLink(e) { if (!klickZaehlt(e)) { e.preventDefault(); umgebaut(); } }
  function meldung(text) { var m = $('meldung'); if (!m) return; m.textContent = text || ''; m.hidden = !text; if (text) umgebaut(); }

  // --- Gemerkte Erlaubnisse (localStorage dieser Origin; der Kennel kommt nie heran) ---------------------------
  // Nie ueber Konten hinweg: der Schluessel des Servers ist schon an den Besucher gebunden (anonym ein eigener Bereich); dazu traegt der
  // Speicher die Konto-Marke. Weicht sie beim Laden ab oder fehlt sie (anderes Konto, Abmelden, Anmelden, Eintraege einer alten Fassung),
  // loescht die Shell ihre Eintraege und merkt sich die neue Marke; danach baut eine Abweichung ab (abgleich). Ohne Konto-Marke merkt sie
  // nichts.
  var BASIS = 'slopdogs.shell.v1.';
  var KONTO_EINTRAG = BASIS + 'konto';
  var PRAEFIX = BASIS + schluessel + '.';
  function speicher() { try { return window.localStorage; } catch (e) { return null; } }
  function loesche(s, praefixe) {
    var weg = [];
    for (var i = 0; i < s.length; i++) {
      var k = s.key(i);
      if (k && praefixe.some(function (p) { return k.indexOf(p) === 0; })) weg.push(k);
    }
    weg.forEach(function (k) { s.removeItem(k); });
  }
  // Nur beim Laden raeumt die Seite auf (sie kommt mit der Marke des Servers). Danach aendert nur ein anderer Tab die Marke (Abmelden,
  // anderes Konto); kam dessen storage-Ereignis hier nicht an, baut die Seite beim naechsten Lesen ab und fasst den Speicher nicht an.
  var abgeglichen = false;
  function abgleich(s) {
    var gemerkteMarke = s.getItem(KONTO_EINTRAG), beimLaden = !abgeglichen;
    abgeglichen = true;
    if (konto && gemerkteMarke === konto) return;
    if (!beimLaden) { if (konto) anderesKontoHier(true); return; }
    // War ein anderes Konto hier, gilt das wie Abmelden (beide Speicher weg); fehlt nur die Marke, die eigenen Eintraege.
    loesche(s, gemerkteMarke ? GERAET_PRAEFIXE : [BASIS]);
    if (konto) s.setItem(KONTO_EINTRAG, konto);
  }
  // Nach einem Kontowechsel gehoert der Speicher nicht mehr dieser Seite: sie liest und schreibt dort nie wieder (sonst schriebe sie
  // ihre alte Marke zurueck und risse die Tabs des neuen Kontos mit ab).
  var kontoAbgeloest = false;
  // Sofort aus dem storage-Ereignis; aus einem Lesen heraus (mitten in Anfrage, Karte oder Menue) erst nach dem laufenden Aufruf, sonst
  // zeigte dieser danach noch eine Karte oder stellte die Anfrage in die Schlange einer abgebauten Seite.
  function anderesKontoHier(spaeter) {
    if (kontoAbgeloest) return;
    kontoAbgeloest = true;
    var text = 'Das Konto wurde gewechselt. Alle Freigaben sind beendet - Seite neu laden.';
    if (spaeter) setTimeout(function () { abbauen(text); }, 0); else abbauen(text);
  }
  // Der abgeglichene Speicher, oder null (kein Speicher, keine Konto-Marke, kein Schluessel, Konto gewechselt: nichts merken, nichts lesen).
  // Wirft der Speicher einmal (voll, privater Modus), gilt er fuer diese Seite als nicht da: sonst fehlte spaeter die eigene Marke, und
  // die Seite hielte das fuer einen Kontowechsel.
  var speicherTot = false;
  function merkSpeicher() {
    var s = speicher();
    if (!s || kontoAbgeloest || speicherTot) return null;
    try { abgleich(s); } catch (e) { speicherTot = true; return null; }
    return konto && schluessel && !kontoAbgeloest ? s : null;
  }
  function merkName(f) {
    var z = zustand[f];
    if (f === 'zwischenablage') return 'zwischenablage:' + (z && z.optionen.modus === 'schreiben' ? 'schreiben' : 'lesen');
    // Mit deinem Key nie "Immer": jedes Token kostet dein Kontingent und geht in Code, den du nicht ganz in der Hand hast; der Tipp je
    // Token ist das einzige Zustimmungssignal (ein Tagesdeckel versteckte die Kosten nur). Ohne Karte nur im eigenen, sicheren Kennel.
    if (f === 'token:gemini') return zahlt === 'du' ? null : 'token:gemini@besitzer';
    return f;
  }
  function gemerkt(name) { var s = merkSpeicher(); if (!name || !s) return false; try { return s.getItem(PRAEFIX + name) === '1'; } catch (e) { return false; } }
  function merke(name) { var s = merkSpeicher(); if (!name || !s) return; try { s.setItem(PRAEFIX + name, '1'); } catch (e) {} }
  function vergiss(name) { var s = merkSpeicher(); if (!s) return; try { s.removeItem(PRAEFIX + name); } catch (e) {} }
  function alleGemerkten() {
    var s = merkSpeicher(), liste = [];
    if (!s) return liste;
    try { for (var i = 0; i < s.length; i++) { var k = s.key(i); if (k && k.indexOf(PRAEFIX) === 0) liste.push(k.slice(PRAEFIX.length)); } } catch (e) {}
    return liste.filter(function (n) { return AKTION[n] || NAMEN[n]; }).sort();
  }
  var merkbar = !!merkSpeicher();
  // Der Server kennt ein anderes Konto als diese Seite (Abmelden, Ablauf, anderes Konto an diesem Geraet). Steht noch die eigene Marke
  // im Speicher, ist es das Gedaechtnis des alten Kontos: weg damit (die Abmelde-Routine; das storage-Ereignis beendet auch die anderen
  // Tabs). Hat ein neues Konto schon seine Marke gesetzt, bleibt dessen Speicher unberuehrt. Dann baut die Seite ab.
  function kontoGewechselt() {
    if (kontoAbgeloest) return;
    var s = speicher();
    try { if (s && konto && s.getItem(KONTO_EINTRAG) === konto) loesche(s, GERAET_PRAEFIXE); } catch (e) {}
    kontoAbgeloest = true;
    abbauen('Die Anmeldung hat sich geändert (abgemeldet, abgelaufen oder ein anderes Konto). Alle Freigaben sind beendet - Seite neu laden.');
  }
  // Der Server deckt einen Start ohne Karte nicht mehr (Editoren, Besitz, Faehigkeiten oder Bestaetigung geaendert, oder er war nicht zu
  // fragen): ab jetzt fragt diese Seite mit voller Karte und merkt nichts mehr unter dem alten Schluessel.
  function zurKarte(f) {
    schluessel = '';
    merkbar = false;
    eigenSicher = false;
    var z = zustand[f];
    if (gesperrt || !z || !z.bittet || z.aktiv) return;
    if (schlange.indexOf(f) < 0) schlange.push(f);
    if (schlange.length === 1) zeigeKarte(); else punkte();
    menueNeu();
  }

  // --- Griff, Punkte und Stopp-Knopf ------------------------------------------------------------
  var anmeldenNoetig = !istAngemeldet && angemeldet.indexOf('token:gemini') >= 0 && zahlt === 'anmelden';
  var blitzText = '', blitzUhr = null;
  function laufendeAufnahmen() { return AUFNAHMEN.filter(function (f) { return zustand[f] && zustand[f].aktiv; }); }
  function punkte() {
    var aufnahme = laufendeAufnahmen();
    var wach = !!(zustand.wachhalten && zustand.wachhalten.aktiv);
    var bittet = schlange.length > 0;
    griff.classList.toggle('aufnahme', aufnahme.length > 0);
    griff.classList.toggle('bittet', bittet);
    griff.classList.toggle('hinweis', anmeldenNoetig);
    griff.querySelector('.punkt.aufnahme').hidden = aufnahme.length === 0;
    griff.querySelector('.punkt.wach').hidden = !wach;
    griff.querySelector('.punkt.hinweis').hidden = !anmeldenNoetig;
    stoppKnopf.hidden = aufnahme.length === 0;
    var teile = blitzText ? [blitzText] : [];
    aufnahme.forEach(function (f) { teile.push(ANZEIGE[f]); });
    if (wach) teile.push(ANZEIGE.wachhalten);
    if (bittet) teile.push('Anfrage wartet');
    if (anmeldenNoetig) teile.push('Anmeldung nötig');
    var text = 'SlopDogs-Menü' + (teile.length ? ' - ' + teile.join(', ') : '');
    griff.setAttribute('aria-label', text);
    griff.title = text;
  }
  // Sichtbares Zeichen fuer alles, was ohne Karte geschieht (gemerkter Start, Standort gelesen, Token geholt): der Griff blitzt kurz auf.
  function blitz(f) {
    blitzText = BLITZ[f] || '';
    griff.classList.remove('blitz');
    void griff.offsetWidth; // Animation neu starten, auch wenn der letzte Blitz noch laeuft
    griff.classList.add('blitz');
    punkte();
    clearTimeout(blitzUhr);
    blitzUhr = setTimeout(function () { blitzText = ''; griff.classList.remove('blitz'); punkte(); }, BLITZ_MS);
  }
  // Der Stopp-Knopf steht neben dem Griff, solange eine Aufnahme laeuft: ein Klick beendet alle. Frei (nie gesperrt) und nie unter Karte
  // oder Menue (die liegen tiefer: kleinerer z-index und erst ab 42 px): eine anstehende Karte kann ihn nicht verdraengen.
  stoppKnopf.addEventListener('click', function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    AUFNAHMEN.forEach(function (f) { if (zustand[f] && zustand[f].aktiv) nutzerStoppt(f); });
  });
  // Der Kennel waehlt die Ecke (nur oben). Jeder echte Wechsel sperrt Klicks wie ein Umbau (der Griff springt unter den Zeiger); mehr als
  // ECKWECHSEL_MAX Wechsel je Seite gibt es nicht.
  var wartendeEcke = null, eckWechsel = 0;
  function setzeEcke(ecke) {
    if (ECKEN.indexOf(ecke) < 0 || eckWechsel >= ECKWECHSEL_MAX) return;
    if (!menue.hidden || !karte.hidden) { wartendeEcke = ecke; return; }
    wartendeEcke = null;
    if (buehne.classList.contains('ecke-' + ecke)) return;
    ECKEN.forEach(function (e) { buehne.classList.remove('ecke-' + e); });
    buehne.classList.add('ecke-' + ecke);
    eckWechsel += 1;
    umgebaut();
  }
  function eckeNachholen() { if (wartendeEcke && menue.hidden && karte.hidden) setzeEcke(wartendeEcke); }
  // Der Griff oeffnet das Menue immer, auch ueber einer offenen Karte (sie wartet in der Schlange); Oeffnen nur mit zaehlendem Klick,
  // Schliessen ist frei.
  griff.addEventListener('click', function (e) {
    if (!menue.hidden) { schliesseMenue(); return; }
    if (!klickZaehlt(e)) { umgebaut(); return; }
    oeffneMenue();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !menue.hidden) { schliesseMenue(); griff.focus(); } });
  function oeffneMenue() {
    clearTimeout(karteZeit);
    karte.hidden = true;
    baueMenue(); menue.hidden = false; griff.classList.add('offen'); griff.setAttribute('aria-expanded', 'true'); umgebaut();
    if (bewertbar) ladeBewertung();
  }
  // Nach dem Menue kommt eine wartende Karte wieder.
  function schliesseMenue() {
    menue.hidden = true; griff.classList.remove('offen'); griff.setAttribute('aria-expanded', 'false');
    if (schlange.length) zeigeKarte(); else eckeNachholen();
  }
  // Ein Klick auf den Kennel (Rahmen) oder daneben schliesst das Menue.
  window.addEventListener('blur', function () { if (!menue.hidden) schliesseMenue(); });

  // --- Anmelden: das Ziel allein aus location der Shell (nie aus dem Kennel) -------------------------------
  var RUECKWEG_MAX = 2048; // wie safeReturnTo im Server: laenger, Backslash oder Steuerzeichen -> nur der Pfad
  function anmeldeZiel() {
    var zurueck = location.pathname + location.search;
    if (zurueck.length > RUECKWEG_MAX || /[\\\u0000-\u001f\u007f]/.test(zurueck)) zurueck = location.pathname;
    return '/login?returnTo=' + encodeURIComponent(zurueck);
  }
  function anmeldeLink(text, id) {
    var a = el('a', 's-k haupt', text);
    if (id) a.id = id;
    a.setAttribute('href', anmeldeZiel());
    a.addEventListener('click', sperreLink);
    return a;
  }

  // --- Bewertung und Favorit (APIs mit Sitzung, gleiche Origin; Ziel ist immer der Kennel dieser Seite) -------------------
  var bewertung = null; // { avg, count, mine } oder null
  var favorit = daten('favorit') === '1';
  var bewerten = daten('bewerten');
  var apiFehler = '';
  function api(methode, teil, koerper) {
    var init = { method: methode, credentials: 'same-origin', headers: { accept: 'application/json' } };
    if (koerper !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(koerper); }
    return fetch('/api/kennels/' + encodeURIComponent(kennelId) + '/' + teil, init).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, j: j || {} }; });
    });
  }
  function nimmBewertung(j) {
    if (!j || typeof j !== 'object') return;
    bewertung = { avg: typeof j.avg === 'number' ? j.avg : null, count: typeof j.count === 'number' ? j.count : 0, mine: typeof j.mine === 'number' ? j.mine : null };
  }
  function fehlerText(status) {
    if (status === 401) { istAngemeldet = false; return 'Bitte anmelden.'; }
    if (status === 403) return 'Für diesen Kennel nicht möglich.';
    return 'Hat nicht geklappt.';
  }
  function ladeBewertung() {
    if (gesperrt) return;
    api('GET', 'rating').then(function (a) { if (a.status === 200) { nimmBewertung(a.j); menueNeu(); } }).catch(function () {});
  }
  function bewerte(sterne) {
    if (gesperrt) return;
    api(sterne ? 'PUT' : 'DELETE', 'rating', sterne ? { stars: sterne } : undefined).then(function (a) {
      apiFehler = a.status === 200 ? '' : fehlerText(a.status);
      if (a.status === 200) nimmBewertung(a.j);
      menueNeu();
    }).catch(function () { apiFehler = 'Hat nicht geklappt.'; menueNeu(); });
  }
  function schalteFavorit() {
    if (gesperrt) return;
    api(favorit ? 'DELETE' : 'PUT', 'favorite').then(function (a) {
      apiFehler = a.status === 200 ? '' : fehlerText(a.status);
      if (a.status === 200) favorit = a.j.favorite === true;
      menueNeu();
    }).catch(function () { apiFehler = 'Hat nicht geklappt.'; menueNeu(); });
  }

  // --- Menue ---------------------------------------------------------------------------------
  function teil(titel) { var t = el('div', 's-teil'); if (titel) t.appendChild(el('p', 's-titel', titel)); return t; }
  function baueMenue() {
    while (menue.firstChild) menue.removeChild(menue.firstChild);
    menue.appendChild(el('p', 's-kopf', anzeigeName));
    menue.appendChild(el('p', 's-leise', '/k/' + kennelId + ' - ' + (fremd ? 'fremder Kennel' : 'dein Kennel')));
    if (gesperrt) menue.appendChild(el('p', 's-text', 'Die Seite hat den Kennel verlassen. Neu laden, um weiterzumachen.'));
    // Faehigkeiten: Zustand und Schalter (nur bei Kennels mit Faehigkeiten)
    if (angemeldet.length) {
      var t = teil('Fähigkeiten');
      angemeldet.forEach(function (f) {
        var z = zustand[f], zeile = el('div', 's-zeile');
        var name = el('span', '', NAMEN[f] + (f === 'token:gemini' ? geminiZusatz() : ''));
        zeile.appendChild(name);
        if (z.aktiv) { zeile.appendChild(el('span', 's-an', 'an')); zeile.appendChild(knopf('Aus', 'aus', function () { nutzerStoppt(f); }, true)); }
        else if (z.bittet) zeile.appendChild(knopf('Erlauben', 'haupt', function () { schliesseMenue(); }));
        else zeile.appendChild(el('span', 's-leise', 'aus'));
        t.appendChild(zeile);
      });
      menue.appendChild(t);
    }
    // Verknuepfte Kennels (kennel_lauf): die Ziele des Servers; "Aus" nimmt die Freigabe dieser Seite zurueck (frei, nimmt nur Rechte).
    if (mitLauf && laufZiele.length) {
      var tl = teil('Verknüpfte Kennels');
      var zl = el('div', 's-zeile');
      zl.appendChild(el('span', '', laufZiele.map(function (z) { return '/k/' + z; }).join(', ')));
      if (laufFrei) { zl.appendChild(el('span', 's-an', 'frei')); zl.appendChild(knopf('Aus', 'aus', function () { laufFrei = false; kartenEnde(LAUF, false); menueNeu(); }, true)); }
      else zl.appendChild(el('span', 's-leise', schlange.indexOf(LAUF) >= 0 ? 'fragt' : 'aus'));
      tl.appendChild(zl);
      menue.appendChild(tl);
    }
    // Gemerkte Erlaubnisse, auch die ohne Browser-Faehigkeit (kennel_lauf); Widerrufen wirkt sofort.
    var g = alleGemerkten();
    if (g.length) {
      var tg = teil('Immer erlaubt für diesen Kennel');
      g.forEach(function (n) {
        var zeile = el('div', 's-zeile');
        zeile.appendChild(el('span', '', AKTION[n] || NAMEN[n]));
        zeile.appendChild(knopf('Widerrufen', '', function () { vergiss(n); if (n === LAUF) laufFrei = false; baueMenue(); umgebaut(); }, true));
        tg.appendChild(zeile);
      });
      menue.appendChild(tg);
    }
    if (bewertbar) menue.appendChild(bewertungsTeil());
    // Konto: mit 'anmeldung' Anmelden bzw. Konto; braucht eine angemeldete Faehigkeit die Anmeldung (Gemini), Anmelden auch ohne.
    if (!kontoZeigen()) return;
    var tk = teil('');
    var kn = el('div', 's-knoepfe');
    if (!istAngemeldet) kn.appendChild(anmeldeLink(anmeldenNoetig ? 'Anmelden (für Gemini nötig)' : 'Anmelden', 'anmelden'));
    else { var a = el('a', 's-k', 'Konto'); a.setAttribute('href', '/account'); a.addEventListener('click', sperreLink); kn.appendChild(a); }
    tk.appendChild(kn);
    menue.appendChild(tk);
  }
  function kontoZeigen() { return istAngemeldet ? mitAnmeldung : mitAnmeldung || angemeldet.indexOf('token:gemini') >= 0; }
  // Bewertung ('bewertbar'): Schnitt fuer alle; Sterne nur angemeldet und nicht fuer den eigenen Kennel (die API regelt 401/403 ebenso)
  function bewertungsTeil() {
    var tb = teil('Bewertung');
    var schnitt = bewertung && bewertung.count > 0 && bewertung.avg !== null ? bewertung.avg.toFixed(1) + ' von 5 (' + bewertung.count + ')' : bewertung ? 'noch keine Bewertung' : '...';
    tb.appendChild(el('p', 's-text', schnitt));
    if (!gesperrt && istAngemeldet && bewerten === 'ja') {
      var reihe = el('div', 's-knoepfe');
      for (var s = 1; s <= 5; s++) (function (n) {
        var k = knopf(n <= ((bewertung && bewertung.mine) || 0) ? '★' : '☆', 'stern', function () { bewerte(n); });
        k.setAttribute('aria-label', n + ' Sterne'); k.setAttribute('aria-pressed', String(!!bewertung && bewertung.mine === n));
        reihe.appendChild(k);
      })(s);
      if (bewertung && bewertung.mine) reihe.appendChild(knopf('Entfernen', '', function () { bewerte(0); }));
      tb.appendChild(reihe);
    } else if (!istAngemeldet && kontoZeigen()) tb.appendChild(el('p', 's-leise', 'Anmelden zum Bewerten und Merken.'));
    else if (!istAngemeldet && !gesperrt) tb.appendChild(anmeldeLink('Anmelden zum Bewerten', 'anmelden'));
    else if (bewerten === 'nein') tb.appendChild(el('p', 's-leise', 'Eigene Kennels bewertest du nicht.'));
    if (!gesperrt && istAngemeldet) {
      var fz = el('div', 's-knoepfe');
      fz.style.marginTop = '6px';
      fz.appendChild(knopf(favorit ? '♥ Favorit entfernen' : '♡ Als Favorit merken', '', schalteFavorit));
      tb.appendChild(fz);
    }
    if (apiFehler) tb.appendChild(el('p', 's-leise', apiFehler));
    return tb;
  }
  function geminiZusatz() {
    var rest = daten('gemini-rest');
    if (zahlt === 'du') {
      var heute = !fremd && rest && rest !== 'unbegrenzt' ? '; Besucher heute noch ' + rest : '';
      // Ohne Karte nur im eigenen, sicheren Kennel; sonst kostet jedes Token nach einer Karte (fremder oder unbestaetigter Code).
      if (eigenSicher) return ' (dein Key' + heute + ')';
      return ' (dein Key, kostet dich' + (fremd ? '' : '; fremder oder unbestätigter Code im Kennel') + heute + ')';
    }
    if (zahlt === 'besitzer') return ' (Key des Besitzers)';
    if (zahlt === 'limit') return ' (Limit erreicht)';
    if (zahlt === 'anmelden') return ' (Anmeldung nötig)';
    return ' (kein Key)';
  }
  function menueNeu() { if (!menue.hidden) { baueMenue(); umgebaut(); } }

  // --- Karte unter dem Griff -----------------------------------------------------------------------
  var schlange = [];
  var karteZeit = null;
  function zeigeKarte() {
    clearTimeout(karteZeit);
    while (karte.firstChild) karte.removeChild(karte.firstChild);
    var f = schlange[0];
    // Ein offenes Menue bleibt offen: die Karte wartet (der Griff pulsiert, das Menue zeigt "Erlauben") und kommt nach dem Schliessen.
    if (!f || gesperrt || !menue.hidden) { karte.hidden = true; punkte(); eckeNachholen(); return; }
    if (f === 'anmeldung') anmeldeKarte();
    else erlaubnisKarte(f);
    karte.hidden = false;
    umgebaut();
    punkte();
    karteZeit = setTimeout(function () {
      if (schlange[0] !== f) return;
      schlange.shift(); ruhe(f); kartenEnde(f, false); ablehnen(f, 'zeit_abgelaufen'); zeigeKarte();
    }, KARTE_MS);
  }
  // Die Anmelde-Karte: fester Text, das Ziel nur aus location der Shell. Der Klick auf "Anmelden" verlaesst die Seite.
  function anmeldeKarte() {
    karte.appendChild(el('p', 's-kopf', kartenAnfang + ' möchte, dass du dich anmeldest.'));
    karte.appendChild(el('p', 's-leise', '/k/' + kennelId));
    var reihe = el('div', 's-knoepfe');
    reihe.appendChild(anmeldeLink('Anmelden'));
    reihe.appendChild(knopf('Nein', '', function () { entscheide('anmeldung', 'nein'); }, true));
    karte.appendChild(reihe);
  }
  function aktionText(f) {
    if (f === 'token:gemini') return AKTION[zahlt === 'du' ? 'token:gemini@du' : 'token:gemini@besitzer'];
    return AKTION[merkName(f)] || NAMEN[f];
  }
  function erlaubnisKarte(f) {
    var name = merkName(f);
    var text = aktionText(f);
    // Gemerkt, aber eine Geste noetig (oder die Grenze fuer Starts ohne Karte erreicht): nur ein Tipp auf "Starten".
    var nurTipp = gemerkt(name);
    if (nurTipp) karte.appendChild(el('p', 's-text', kartenAnfang + ' möchte ' + text + '. Tippen zum Starten.'));
    else {
      karte.appendChild(el('p', 's-kopf', kartenAnfang + ' möchte ' + text + '.'));
      karte.appendChild(el('p', 's-leise', '/k/' + kennelId));
    }
    var reihe = el('div', 's-knoepfe');
    if (nurTipp) reihe.appendChild(knopf('Starten', 'haupt', function () { entscheide(f, 'einmal'); }));
    else {
      var immer = merkbar && !!name;
      if (immer) reihe.appendChild(knopf('Immer für diesen Kennel', 'haupt', function () { entscheide(f, 'immer'); }));
      reihe.appendChild(knopf('Einmal', immer ? '' : 'haupt', function () { entscheide(f, 'einmal'); }));
    }
    reihe.appendChild(knopf('Nein', '', function () { entscheide(f, 'nein'); }, true));
    karte.appendChild(reihe);
    if (f === 'datei') karte.appendChild(el('p', 's-leise', 'Du kannst die Datei auch hierher ziehen.'));
    if (f === LAUF) karte.appendChild(el('p', 's-leise', 'Ziel: ' + laufZiele.map(function (z) { return '/k/' + z; }).join(', ')));
  }
  karte.addEventListener('dragover', function (e) { e.preventDefault(); });
  karte.addEventListener('drop', function (e) {
    e.preventDefault();
    if (schlange[0] !== 'datei' || frisch()) return;
    if (e.dataTransfer && e.dataTransfer.files.length) { schlange.shift(); clearTimeout(karteZeit); dateien('datei', e.dataTransfer.files); zeigeKarte(); }
  });
  // Die Entscheidung des Nutzers: der Klick ist die Geste, darum startet die Faehigkeit noch im selben Aufruf.
  function entscheide(f, wahl) {
    if (schlange[0] !== f || gesperrt) return;
    schlange.shift();
    clearTimeout(karteZeit);
    if (wahl === 'nein') { ruhe(f); kartenEnde(f, true); ablehnen(f, 'nutzer_abgelehnt'); }
    else { if (wahl === 'immer') merke(merkName(f)); starte(f); }
    zeigeKarte();
    menueNeu();
  }

  // --- Drosseln ---------------------------------------------------------------------------------
  // Endet eine Karte ohne Zusage (Nein, Ablauf, Rueckzug), ruht die Faehigkeit RUHE_MS (Anfragen -> 'ruhezeit'); nach NEIN_MAX "Nein"
  // bis zum Neuladen ('abgelehnt_fuer_seite'). Gilt auch fuer die Anmelde-Karte. Starts ohne Karte: hoechstens AUTO_PRO_MINUTE je
  // gleitender Minute und Faehigkeit, darueber kommt die Karte.
  var ruheBis = {}, neinZahl = {}, autoStarts = {};
  function kartenEnde(f, nein) {
    ruheBis[f] = Date.now() + RUHE_MS;
    if (nein) neinZahl[f] = (neinZahl[f] || 0) + 1;
  }
  function drosselGrund(f) {
    if ((neinZahl[f] || 0) >= NEIN_MAX) return 'abgelehnt_fuer_seite';
    if (Date.now() < (ruheBis[f] || 0)) return 'ruhezeit';
    return '';
  }
  // Zaehlt den Start mit, wenn er noch in die Grenze passt.
  function autoStartFrei(f) {
    var jetzt = Date.now();
    var liste = (autoStarts[f] || []).filter(function (t) { return jetzt - t < AUTO_FENSTER_MS; });
    autoStarts[f] = liste;
    if (liste.length >= AUTO_PRO_MINUTE) return false;
    liste.push(jetzt);
    return true;
  }
  // Ohne Karte: Gemini mit dem eigenen Key nur im eigenen, sicheren Kennel (sonst jedes Mal die Karte, siehe merkName; dort gilt die
  // lange Laufzeit, eine Karte mit der kurzen waere falsch; die Tokens begrenzt der Server). Gemerkt alles, was keine Geste braucht, in
  // der Grenze je Minute (darueber die Karte mit "Starten").
  function ohneKarte(f) {
    if (f === 'token:gemini' && zahlt === 'du') return eigenSicher;
    return !!OHNE_GESTE[f] && !nutzerGestoppt[f] && gemerkt(merkName(f)) && autoStartFrei(f);
  }
  // Was ein Start ohne Karte dem Server zeigt: das Konto und den Erlaubnis-Schluessel, mit denen die Seite geladen wurde.
  function startDaten(d, ohne) {
    if (konto) d.konto = konto;
    if (schluessel) d.erlaubnis = schluessel;
    if (ohne) d.ohneKarte = true;
    return d;
  }
  // Ohne Karte startet nur, was der Server jetzt noch deckt. Das Gemini-Token prueft seine Route selbst (dieselben Felder); alles andere
  // fragt vorher /api/shell/pruefe. Kein Netz, keine Antwort binnen PRUEF_FRIST_MS, etwas Unerwartetes: die Karte, nie der Start.
  var PRUEF_FRIST_MS = 8000;
  function ohneKarteStarten(f) {
    if (f === 'token:gemini') { starte(f, true); return; }
    new Promise(function (fertig) {
      var frist = setTimeout(function () { fertig('karte_noetig'); }, PRUEF_FRIST_MS);
      fetch('/api/shell/pruefe', {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(startDaten({ kennel: kennelId, faehigkeit: f }, true))
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (r.ok && j && j.ok === true) return 'ok';
          return j && j.fehler === 'konto_gewechselt' ? 'konto_gewechselt' : 'karte_noetig';
        });
      }).catch(function () { return 'karte_noetig'; }).then(function (urteil) { clearTimeout(frist); fertig(urteil); });
    }).then(function (urteil) {
      var z = zustand[f];
      if (gesperrt || !z || !z.bittet || z.aktiv) return;
      if (urteil === 'konto_gewechselt') kontoGewechselt();
      else if (urteil === 'ok' && !nutzerGestoppt[f]) starte(f, true);
      else zurKarte(f);
    });
  }

  // --- Faehigkeiten -----------------------------------------------------------------------------
  function sende(nachricht) { if (port && !gesperrt) port.postMessage(nachricht); }
  function grundVon(err) {
    var n = err && err.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'nutzer_abgelehnt';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'kein_geraet';
    return 'fehler';
  }
  function ablehnen(f, grund, detail, bremse) {
    // kennel_lauf antwortet je Anfrage mit ihrer ID (shell:lauf-antwort): Nein und Ablauf der Karte beantworten alle wartenden.
    if (f === LAUF) { laufAbweisen(grund); return; }
    // Nur beim Kippen umbauen: eine Schleife von Anfragen ohne Anmeldung baute sonst das Menue (und seine Sperre) alle paar ms neu.
    if (grund === 'anmeldung_noetig' && !istAngemeldet && !anmeldenNoetig) { anmeldenNoetig = true; punkte(); menueNeu(); }
    var m = { typ: 'shell:abgelehnt', faehigkeit: f, grund: grund, detail: detail };
    if (bremse && bremse.bremse) m.bremse = bremse.bremse;
    if (bremse && bremse.wartenSekunden !== undefined) m.wartenSekunden = bremse.wartenSekunden;
    if (bremse && bremse.grenze !== undefined) m.grenze = bremse.grenze;
    sende(m);
  }
  function ruhe(f) { var z = zustand[f]; if (z) z.bittet = false; punkte(); }
  function aktualisiere(f) { var z = zustand[f]; if (z.aktiv) z.bittet = false; punkte(); menueNeu(); }
  angemeldet.forEach(function (f) { zustand[f] = { aktiv: false, bittet: false, seit: 0, optionen: {}, strom: null, sender: [], stopp: null, wache: null }; });

  // WebRTC-Schleife (eine Verbindung, Tracks per Renegotiation). Nur Host-Kandidaten, deren Adresse eine eigene (dieses Geraets),
  // ein mDNS-Name (.local) oder Loopback ist: die Shell schickt keine Verbindungsproben an beliebige Adressen, die der Kennel nennt.
  var eigeneAdressen = {};
  function adresseVon(kandidat) {
    if (typeof kandidat !== 'string' || kandidat.length > 300) return null;
    var t = kandidat.split(' ');
    return t.length >= 8 && t[6] === 'typ' && t[7] === 'host' ? t[4] : null;
  }
  function kandidatErlaubt(ice) {
    var a = adresseVon(ice && ice.candidate);
    if (!a) return false;
    return eigeneAdressen[a] === 1 || /\.local$/.test(a) || a === '::1' || /^127\./.test(a);
  }
  // Auch die Kandidaten im SDP der Antwort laufen durch dieselbe Pruefung.
  function bereinigt(sdp) {
    if (!sdp || typeof sdp.sdp !== 'string' || sdp.sdp.length > 200000) return null;
    var zeilen = sdp.sdp.split(/\r?\n/).filter(function (z) { return z.indexOf('a=candidate:') !== 0 || kandidatErlaubt({ candidate: z.slice(2) }); });
    return { type: sdp.type, sdp: zeilen.join('\r\n') };
  }
  function sichereVerbindung() {
    if (pc) return pc;
    var diese = pc = new RTCPeerConnection({ iceServers: [] });
    diese.onicecandidate = function (e) {
      if (!e.candidate || pc !== diese) return;
      var a = adresseVon(e.candidate.candidate);
      if (a) eigeneAdressen[a] = 1;
      sende({ typ: 'shell:ice', ice: e.candidate.toJSON() });
    };
    return diese;
  }
  function erneuere() {
    kette = kette.then(function () {
      var diese = pc;
      if (!diese) return null;
      return diese.createOffer().then(function (o) { return diese.setLocalDescription(o); }).then(function () {
        sende({ typ: 'shell:angebot', sdp: diese.localDescription.toJSON() });
        return new Promise(function (res) { antwortWarten = res; setTimeout(res, 5000); });
      });
    }).catch(function () {});
    return kette;
  }
  function haengeAn(f) {
    var z = zustand[f], v = sichereVerbindung();
    z.sender = z.strom.getTracks().map(function (t) { return v.addTrack(t, z.strom); });
  }
  function mediumAn(f, auto) {
    var z = zustand[f];
    var p;
    if (f === 'microphone') p = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    else if (f === 'camera') p = navigator.mediaDevices.getUserMedia({ video: true });
    else p = navigator.mediaDevices.getDisplayMedia({ video: true });
    return p.then(function (strom) {
      if (gesperrt) { strom.getTracks().forEach(function (t) { t.stop(); }); return; }
      z.strom = strom; z.aktiv = true;
      strom.getTracks().forEach(function (t) { t.onended = function () { stoppe(f); }; });
      haengeAn(f);
      z.stopp = function () {
        strom.getTracks().forEach(function (t) { t.onended = null; t.stop(); });
        z.sender.forEach(function (s) { try { pc.removeTrack(s); } catch (e) {} });
        z.sender = []; z.strom = null;
        if (pc) erneuere();
      };
      aktualisiere(f);
      if (auto) blitz(f);
      erneuere();
      sende({ typ: 'shell:bereit', faehigkeit: f, strom: strom.id, spuren: strom.getTracks().map(function (t) { return t.kind; }) });
    });
  }
  function dateien(f, liste) {
    var ok = [], zuGross = [];
    Array.prototype.forEach.call(liste, function (d) { if (d.size > GROESSE_MAX) zuGross.push(d.name); else ok.push(d); });
    ruhe(f);
    if (!ok.length && zuGross.length) { ablehnen(f, 'zu_gross', zuGross.join(', ')); return; }
    sende({ typ: 'shell:bereit', faehigkeit: f, dateien: ok, zuGross: zuGross });
  }
  function dateiWaehlen(f) {
    var eingabe = document.createElement('input');
    eingabe.type = 'file'; eingabe.multiple = true; eingabe.hidden = true;
    var accept = zustand[f].optionen.accept;
    if (accept) eingabe.accept = accept;
    document.body.appendChild(eingabe);
    eingabe.addEventListener('change', function () { dateien(f, eingabe.files); eingabe.remove(); });
    eingabe.addEventListener('cancel', function () { eingabe.remove(); ruhe(f); ablehnen(f, 'abgebrochen'); });
    eingabe.click();
  }
  function einmalig(f, versprechen) {
    versprechen.then(function (daten) {
      ruhe(f);
      // Standort gelesen, Token geholt: immer sichtbar am Griff, auch wenn es ohne Karte kam.
      if (BLITZ[f]) blitz(f);
      sende({ typ: 'shell:bereit', faehigkeit: f, daten: daten });
    }).catch(function (err) {
      var grund = err && err.grund;
      if (grund === 'konto_gewechselt') { kontoGewechselt(); return; }
      if (grund === 'karte_noetig') { zurKarte(f); return; }
      ruhe(f); ablehnen(f, grund || grundVon(err), err && err.name, err && err.bremse);
    });
  }
  // Wer bei einer Ablehnung der Token-Route gebremst hat (dogs-gemini): nur bekannte Werte; die Wartezeit als Ganzzahl 0..86400 aus
  // dem Feld, sonst aus retry-after (nur Sekunden), sonst keine; an den Kennel nur auf volle Minuten aufgerundet (er soll nicht
  // sekundengenau erfahren, wann der Besucher sein aeltestes Token holte). Bei der Notbremse (vom Nutzer eingestellt) nur im eigenen,
  // sicheren Kennel dazu ihre Grenze in Einheiten und die Wartezeit; in jedem anderen Kennel nur die bremse — Grenze, Frist und ihr Fehlen
  // waeren die Einstellungen des Besuchers. Ohne Wartezeit entriegelt sie nur der Nutzer selbst auf der Kontoseite — die Shell ruft dafuer
  // nichts auf, keine Seite kann sie loesen. Nichts sonst aus der Antwort geht an den Kennel.
  var BREMSEN = ['slopdogs_minute', 'slopdogs_tag', 'notbremse', 'besitzer_limit', 'google'];
  function sekunden(wert) { return typeof wert === 'number' && Math.floor(wert) === wert && wert >= 0 && wert <= 86400 ? wert : null; }
  function tokenBremse(j, r) {
    var aus = {};
    if (j && BREMSEN.indexOf(j.bremse) >= 0) aus.bremse = j.bremse;
    if (aus.bremse === 'notbremse' && !eigenSicher) return aus;
    var w = sekunden(j && j.wartenSekunden);
    var kopf = r.headers && typeof r.headers.get === 'function' ? r.headers.get('retry-after') : null;
    if (w === null && typeof kopf === 'string' && /^\s*\d{1,5}\s*$/.test(kopf)) w = sekunden(Number(kopf));
    if (w !== null) aus.wartenSekunden = Math.min(86400, Math.ceil(w / 60) * 60);
    var g = j && j.grenze;
    if (aus.bremse === 'notbremse' && typeof g === 'number' && Math.floor(g) === g && g >= 1 && g <= 100000) aus.grenze = g;
    return aus;
  }
  function tokenHolen(auto) {
    // Angemeldet: Sitzungs-Route (eigener Key, sonst Besitzer-Key). Anonym: Besucher-Route, nur Besitzer-Key des Kennels. Konto und
    // Schluessel gehen immer mit, ohneKarte nur beim Start ohne Karte: der Server antwortet 409 konto_gewechselt bzw. karte_noetig.
    var route = istAngemeldet ? '/api/gemini/token' : '/api/gemini/token/besucher';
    return fetch(route, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(startDaten({ kennel: kennelId }, auto)) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (r.ok && j && typeof j.token === 'string') return { token: j.token, ablauf: j.ablauf, modell: j.modell };
          // Die Sitzung ist weg, die Seite war angemeldet: abgemeldet oder abgelaufen, wie ein Kontowechsel.
          if (r.status === 401 && istAngemeldet) throw { grund: 'konto_gewechselt', name: 'HTTP 401' };
          var grund = r.status === 401 ? 'anmeldung_noetig' : (j && typeof j.fehler === 'string' ? j.fehler : 'fehler');
          throw { grund: grund, name: 'HTTP ' + r.status, bremse: tokenBremse(j, r) };
        });
      });
  }
  function benachrichtigen(f) {
    if (!('Notification' in window)) return Promise.reject({ grund: 'nicht_unterstuetzt' });
    return Notification.requestPermission().then(function (erlaubnis) {
      if (erlaubnis !== 'granted') throw { grund: 'nutzer_abgelehnt' };
      var o = zustand[f].optionen;
      try { new Notification('Kennel ' + kennelId + ': ' + (o.titel || ''), { body: o.text.slice(0, 200) }); } catch (e) { throw { grund: 'nicht_unterstuetzt', name: e.name }; }
      return { gezeigt: true };
    });
  }
  function zwischenablage(f) {
    var o = zustand[f].optionen;
    if (!navigator.clipboard) return Promise.reject({ grund: 'nicht_unterstuetzt' });
    if (o.modus === 'schreiben') return navigator.clipboard.writeText(o.text).then(function () { return { geschrieben: true }; });
    return navigator.clipboard.readText().then(function (text) { return { text: text.slice(0, 100000) }; });
  }
  // Wach halten: der Browser gibt den Wake Lock frei, sobald die Seite versteckt ist. Solange die Faehigkeit an ist, holt die Shell ihn
  // beim Zurueckkehren selbst wieder; gelingt das nicht, endet sie mit Grund (shell:beendet { grund: 'wachhalten_verloren' }).
  function holeWache(f) {
    var z = zustand[f];
    return navigator.wakeLock.request('screen').then(function (s) {
      z.wache = s;
      z.stopp = function () { z.wache = null; s.release().catch(function () {}); };
      s.addEventListener('release', function () {
        if (!z.aktiv || z.wache !== s) return;
        z.wache = null;
        if (document.visibilityState === 'visible') holeWache(f).catch(function () { stoppe(f, 'wachhalten_verloren'); });
      });
    });
  }
  function wachhalten(f, auto) {
    var z = zustand[f];
    return holeWache(f).then(function () { z.aktiv = true; aktualisiere(f); if (auto) blitz(f); sende({ typ: 'shell:bereit', faehigkeit: f }); });
  }
  document.addEventListener('visibilitychange', function () {
    var z = zustand.wachhalten;
    if (z && z.aktiv && !z.wache && document.visibilityState === 'visible') holeWache('wachhalten').catch(function () { stoppe('wachhalten', 'wachhalten_verloren'); });
  });
  // Vollbild auf der Buehne (Rahmen UND Griff): der Griff mit seinen Punkten bleibt auch im Vollbild sichtbar.
  function vollbildAn() { return buehne.requestFullscreen ? buehne.requestFullscreen() : buehne.webkitRequestFullscreen ? Promise.resolve(buehne.webkitRequestFullscreen()) : Promise.reject({ grund: 'nicht_unterstuetzt' }); }
  function vollbildElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function vollbild(f) {
    var z = zustand[f];
    return vollbildAn().then(function () {
      z.aktiv = true;
      z.stopp = function () { if (vollbildElement()) (document.exitFullscreen ? document.exitFullscreen() : Promise.resolve(document.webkitExitFullscreen && document.webkitExitFullscreen())).catch(function () {}); };
      aktualisiere(f);
      sende({ typ: 'shell:bereit', faehigkeit: f });
    });
  }
  function vollbildWechsel() { var z = zustand.vollbild; if (z && z.aktiv && !vollbildElement()) stoppe('vollbild'); }
  document.addEventListener('fullscreenchange', vollbildWechsel);
  document.addEventListener('webkitfullscreenchange', vollbildWechsel);
  function standort() {
    if (!navigator.geolocation) return Promise.reject({ grund: 'nicht_unterstuetzt' });
    return new Promise(function (ok, nein) {
      navigator.geolocation.getCurrentPosition(function (p) {
        ok({ lat: p.coords.latitude, lon: p.coords.longitude, genauigkeit: p.coords.accuracy });
      }, function (e) { nein({ grund: e.code === 1 ? 'nutzer_abgelehnt' : 'fehler', name: 'GeolocationPositionError ' + e.code }); });
    });
  }
  // standort_verfolgen: eine GPS-Spur (Fahrt) statt einer Lesung. Der Kennel bekommt hoechstens einen Punkt je STANDORT_TAKT_MS als
  // shell:standort; dazwischen gilt nur der neueste. Nur entzogene Rechte (Code 1) beenden die Spur; kein Fix (Tunnel, Frist) nicht,
  // watchPosition misst weiter. Aktiv ist sie sofort mit dem Tipp (Ring, Stopp-Knopf und Abbau greifen schon vor dem ersten Fix).
  // Den Bildschirm haelt sie selbst wach, mit eigenem Wake Lock (nicht dem von 'wachhalten'), nach bestem Vermoegen: ohne Wake Lock
  // laeuft die Spur weiter. Jeder Lauf ist ein eigenes Objekt (z.spur); was zu einem beendeten Lauf zurueckkommt, wird verworfen.
  function zahlOderNull(wert) { return typeof wert === 'number' && isFinite(wert) ? wert : null; }
  function spurPunkt(p) {
    var c = p.coords;
    return {
      lat: c.latitude, lon: c.longitude, genauigkeit: c.accuracy,
      hoehe: zahlOderNull(c.altitude), tempo: zahlOderNull(c.speed), richtung: zahlOderNull(c.heading), zeit: p.timestamp
    };
  }
  function spurWache(z, spur) {
    if (!navigator.wakeLock || document.visibilityState !== 'visible') return;
    navigator.wakeLock.request('screen').then(function (s) {
      if (z.spur !== spur || z.wache) { s.release().catch(function () {}); return; }
      z.wache = s;
      s.addEventListener('release', function () {
        if (z.wache !== s) return;
        z.wache = null;
        if (z.spur === spur && document.visibilityState === 'visible') spurWache(z, spur);
      });
    }).catch(function () {});
  }
  function verfolgen(f) {
    var z = zustand[f];
    var spur = { id: null, uhr: null, neuester: null, zuletzt: 0 };
    function abgeben() {
      spur.uhr = null;
      if (z.spur !== spur || !spur.neuester) return;
      spur.zuletzt = Date.now();
      sende({ typ: 'shell:standort', faehigkeit: f, punkt: spur.neuester });
      spur.neuester = null;
    }
    z.spur = spur;
    z.aktiv = true;
    z.stopp = function () {
      z.spur = null;
      if (spur.id !== null) navigator.geolocation.clearWatch(spur.id);
      clearTimeout(spur.uhr);
      spur.uhr = null; spur.neuester = null;
      var wache = z.wache;
      z.wache = null;
      if (wache) wache.release().catch(function () {});
    };
    aktualisiere(f);
    sende({ typ: 'shell:bereit', faehigkeit: f });
    var id = navigator.geolocation.watchPosition(function (p) {
      if (z.spur !== spur) return;
      spur.neuester = spurPunkt(p);
      if (spur.uhr) return;
      var warten = STANDORT_TAKT_MS - (Date.now() - spur.zuletzt);
      if (warten <= 0) abgeben(); else spur.uhr = setTimeout(abgeben, warten);
    }, function (e) {
      if (z.spur === spur && e && e.code === 1) stoppe(f, 'nutzer_abgelehnt');
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: STANDORT_FRIST_MS });
    if (z.spur === spur) spur.id = id; else navigator.geolocation.clearWatch(id);
    spurWache(z, spur);
  }
  document.addEventListener('visibilitychange', function () {
    var z = zustand[VERFOLGEN];
    if (z && z.aktiv && z.spur && !z.wache && document.visibilityState === 'visible') spurWache(z, z.spur);
  });

  // Startet eine angefragte Faehigkeit. Aufgerufen aus dem Klick auf die Karte (Geste) oder, gemerkt und ohne Geste, direkt.
  function starte(f, auto) {
    if (f === LAUF) { if (!gesperrt) laufFreigegeben(); return; }
    var z = zustand[f];
    if (gesperrt || !z || z.aktiv) return;
    meldung('');
    if (MEDIEN[f]) { mediumAn(f, auto).catch(function (err) { ruhe(f); ablehnen(f, grundVon(err), err && err.name); }); return; }
    if (f === 'datei') { dateiWaehlen(f); return; }
    if (f === 'zwischenablage') { einmalig(f, zwischenablage(f)); return; }
    if (f === 'benachrichtigung') { einmalig(f, benachrichtigen(f)); return; }
    if (f === 'standort') { einmalig(f, standort()); return; }
    if (f === VERFOLGEN) { verfolgen(f); return; }
    if (f === 'token:gemini') { einmalig(f, tokenHolen(auto)); return; }
    if (f === 'wachhalten') { wachhalten(f, auto).catch(function (err) { ruhe(f); ablehnen(f, grundVon(err), err && err.name); }); return; }
    if (f === 'vollbild') { vollbild(f).catch(function (err) { ruhe(f); ablehnen(f, err && err.grund ? err.grund : grundVon(err), err && err.name); }); }
  }
  // Der Besucher stoppt selbst (Stopp-Knopf, "Aus"): die Faehigkeit ruht RUHE_MS und startet bis zum Neuladen nie mehr ohne Karte, auch
  // wenn sie gemerkt ist; sonst holte sich der Kennel die Aufnahme mit der naechsten Anfrage sofort zurueck.
  var nutzerGestoppt = {};
  function nutzerStoppt(f) {
    nutzerGestoppt[f] = true;
    kartenEnde(f, false);
    stoppe(f);
  }
  function stoppe(f, grund) {
    var z = zustand[f];
    if (!z || !z.aktiv) return;
    z.aktiv = false;
    if (z.stopp) z.stopp();
    z.stopp = null;
    aktualisiere(f);
    sende(grund ? { typ: 'shell:beendet', faehigkeit: f, grund: grund } : { typ: 'shell:beendet', faehigkeit: f });
  }

  // --- Anfragen des Kennels ----------------------------------------------------
  function unterstuetzt(f) {
    if (f === 'microphone' || f === 'camera') return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    if (f === 'screen') return !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
    if (f === 'benachrichtigung') return 'Notification' in window;
    if (f === 'zwischenablage') return !!navigator.clipboard;
    if (f === 'wachhalten') return !!navigator.wakeLock;
    if (f === 'vollbild') return !!(buehne.requestFullscreen || buehne.webkitRequestFullscreen);
    if (f === 'standort' || f === VERFOLGEN) return !!navigator.geolocation;
    return true;
  }
  // 'anmeldung': angemeldet sofort bereit (nur ja, nie wer), sonst die Anmelde-Karte. 'bewertbar' lebt nur im Menue.
  function menueAnfrage(f) {
    if (alleAngemeldet.indexOf(f) < 0) { ablehnen(f, 'nicht_angemeldet'); return; }
    if (f === 'bewertbar') { ablehnen(f, 'keine_anfrage'); return; }
    if (istAngemeldet) { sende({ typ: 'shell:bereit', faehigkeit: f, angemeldet: true }); return; }
    if (schlange.indexOf(f) >= 0) { ablehnen(f, 'bereits_angefragt'); return; }
    var gedrosselt = drosselGrund(f);
    if (gedrosselt) { ablehnen(f, gedrosselt); return; }
    schlange.push(f);
    if (schlange.length === 1) zeigeKarte(); else punkte();
  }
  function anfrage(m) {
    var f = m.faehigkeit;
    if (f === LAUF) { laufAnfrage(m); return; }
    if (f === 'bewertbar' || f === 'anmeldung') { menueAnfrage(f); return; }
    if (typeof f !== 'string' || !NAMEN[f]) { ablehnen(String(f).slice(0, 40), 'unbekannt'); return; }
    if (angemeldet.indexOf(f) < 0) { ablehnen(f, 'nicht_angemeldet'); return; }
    if (!unterstuetzt(f)) { ablehnen(f, 'nicht_unterstuetzt'); return; }
    var z = zustand[f];
    // Eine offene Anfrage bleibt wie sie ist: der Kennel kann Art und Text unter dem Zeiger nicht mehr aendern.
    if (z.bittet) { ablehnen(f, 'bereits_angefragt'); return; }
    if (z.aktiv) { ablehnen(f, 'bereits_aktiv'); return; }
    if (f === 'token:gemini') {
      // Wer zahlt, entscheidet der Server. Ohne Key oder ohne Anmeldung gibt es nichts zu fragen.
      if (zahlt === 'anmelden') { ablehnen(f, 'anmeldung_noetig'); return; }
      if (zahlt === 'limit') { ablehnen(f, 'besucher_limit_erreicht'); return; }
      if (zahlt !== 'du' && zahlt !== 'besitzer') { ablehnen(f, 'kein_key'); return; }
    }
    var gedrosselt = drosselGrund(f);
    if (gedrosselt) { ablehnen(f, gedrosselt); return; }
    var o = m.optionen && typeof m.optionen === 'object' ? m.optionen : {};
    z.optionen = Object.freeze({
      modus: o.modus === 'schreiben' ? 'schreiben' : 'lesen',
      text: kappe(o.text, 10000), titel: kappe(o.titel, 80), accept: kappe(o.accept, 200)
    });
    z.bittet = true; z.seit = Date.now();
    if (ohneKarte(f)) { ohneKarteStarten(f); menueNeu(); return; }
    schlange.push(f);
    if (schlange.length === 1) zeigeKarte(); else punkte();
    menueNeu();
  }

  // --- kennel_lauf: Anfrage -> Antwort mit derselben ID; das Ziel nur aus der Startliste des Servers -------------
  // Beim ersten Mal je Seite die Karte (alle wartenden Anfragen teilen sie); "Einmal" gibt bis zum Neuladen frei, "Immer" merkt es unter
  // dem Erlaubnis-Schluessel. Ohne Karte blitzt der Griff bei jedem Lauf. Der Server prueft jeden Lauf selbst (Faehigkeit, Ziel, Hand).
  var laufWartend = [], laufLaufend = 0, laufZeiten = [], laufFrei = false;
  function laufAntwort(id, antwort) {
    antwort.typ = 'shell:lauf-antwort';
    antwort.faehigkeit = LAUF;
    if (id !== null) antwort.anfrage = id;
    sende(antwort);
  }
  function laufFehler(id, fehler) { laufAntwort(id, { ok: false, fehler: fehler }); }
  function laufAbweisen(grund) { laufWartend.splice(0).forEach(function (a) { laufFehler(a.id, grund); }); punkte(); }
  // Laenge in Bytes (UTF-8) ohne TextEncoder; ein einzelnes Surrogat zaehlt als zu gross.
  function utf8Laenge(text) { try { return encodeURIComponent(text).replace(/%[0-9A-F]{2}/g, '.').length; } catch (e) { return Infinity; } }
  // Nur eine flache Query mit String-Werten (wie die Route); sonst null.
  function laufQuery(q) {
    if (q === undefined || q === null) return {};
    if (typeof q !== 'object' || Array.isArray(q)) return null;
    var namen = Object.keys(q), aus = {};
    if (namen.length > LAUF_QUERY_MAX) return null;
    for (var i = 0; i < namen.length; i++) {
      var wert = q[namen[i]];
      if (!LAUF_SCHLUESSEL_RX.test(namen[i]) || namen[i] === '__proto__' || typeof wert !== 'string' || wert.length > LAUF_WERT_MAX) return null;
      aus[namen[i]] = wert;
    }
    return aus;
  }
  function laufMinuteFrei() {
    var jetzt = Date.now();
    laufZeiten = laufZeiten.filter(function (t) { return jetzt - t < 60000; });
    if (laufZeiten.length >= LAUF_PRO_MINUTE) return false;
    laufZeiten.push(jetzt);
    return true;
  }
  function laufAnfrage(m) {
    var o = m.optionen && typeof m.optionen === 'object' ? m.optionen : {};
    var id = typeof o.anfrage === 'string' && LAUF_ID_RX.test(o.anfrage) ? o.anfrage : null;
    if (id === null) { laufFehler(null, 'anfrage_ungueltig'); return; }
    if (!mitLauf) { laufFehler(id, 'nicht_angemeldet'); return; }
    if (!istAngemeldet) { laufFehler(id, 'anmeldung_noetig'); return; }
    // Das Ziel nur aus der Startliste des Servers, nie von der Seite: sonst geht nichts ins Netz.
    var ziel = typeof o.ziel === 'string' && laufZiele.indexOf(o.ziel) >= 0 ? o.ziel : '';
    if (!ziel) { laufFehler(id, 'ziel_nicht_erlaubt'); return; }
    var query = laufQuery(o.query);
    if (!query) { laufFehler(id, 'query_ungueltig'); return; }
    var a = { id: id, ziel: ziel, query: query };
    if (o.body !== undefined) {
      var text;
      try { text = JSON.stringify(o.body); } catch (e) { text = undefined; }
      if (typeof text !== 'string') { laufFehler(id, 'body_ungueltig'); return; }
      if (utf8Laenge(text) > LAUF_BODY_MAX) { laufFehler(id, 'zu_gross'); return; }
      a.body = JSON.parse(text);
    }
    var gedrosselt = drosselGrund(LAUF);
    if (gedrosselt) { laufFehler(id, gedrosselt); return; }
    if (laufWartend.length + laufLaufend >= LAUF_OFFEN_MAX || !laufMinuteFrei()) { laufFehler(id, 'zu_viele'); return; }
    if (laufFrei || gemerkt(merkName(LAUF))) { laufSenden(a); return; }
    if (kontoAbgeloest || gesperrt) return; // das Lesen hat ein anderes Konto erkannt: die Seite baut ab
    laufWartend.push(a);
    if (schlange.indexOf(LAUF) >= 0) return; // eine Karte fuer alle wartenden Anfragen
    schlange.push(LAUF);
    if (schlange.length === 1) zeigeKarte(); else punkte();
    menueNeu();
  }
  function laufFreigegeben() {
    laufFrei = true;
    punkte();
    menueNeu();
    laufWartend.splice(0).forEach(laufSenden);
  }
  // Der Lauf: Kennel aus dem eigenen Pfad, Ziel aus der Startliste, Sitzung der Origin. Die Antwort geht mit Status und JSON an die
  // Seite, hoechstens LAUF_ANTWORT_MAX; 401 bei einer angemeldet geladenen Seite heisst: Sitzung weg (wie beim Gemini-Token).
  function laufSenden(a) {
    if (gesperrt) return;
    laufLaufend += 1;
    blitz(LAUF);
    var koerper = { kennel: kennelId, ziel: a.ziel };
    if (Object.keys(a.query).length) koerper.query = a.query;
    if (a.body !== undefined) koerper.body = a.body;
    var erledigt = false, frist = null;
    var steuerung = typeof AbortController === 'function' ? new AbortController() : null;
    function fertig(antwort) {
      if (erledigt) return;
      erledigt = true;
      laufLaufend -= 1;
      clearTimeout(frist);
      laufAntwort(a.id, antwort);
    }
    frist = setTimeout(function () { if (steuerung) steuerung.abort(); fertig({ ok: false, fehler: 'zeit_abgelaufen' }); }, LAUF_FRIST_MS);
    var init = { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(koerper) };
    if (steuerung) init.signal = steuerung.signal;
    fetch(LAUF_PFAD, init).then(function (r) {
      return r.text().then(function (text) {
        if (r.status === 401 && istAngemeldet) { fertig({ ok: false, status: 401, fehler: 'konto_gewechselt' }); kontoGewechselt(); return; }
        if (utf8Laenge(text) > LAUF_ANTWORT_MAX) { fertig({ ok: false, status: r.status, fehler: 'zu_gross' }); return; }
        var j;
        try { j = JSON.parse(text); } catch (e) { fertig({ ok: false, status: r.status, fehler: 'antwort_ungueltig' }); return; }
        var antwort = { ok: r.ok === true, status: r.status, json: j };
        if (!antwort.ok) antwort.fehler = j && typeof j.fehler === 'string' ? kappe(j.fehler, 40) : 'http_' + r.status;
        fertig(antwort);
      });
    }).catch(function () { fertig({ ok: false, fehler: 'netz' }); });
  }

  // --- Bindung an das erste Dokument --------------------------------------------
  // Alles stoppen und schliessen; die Shell bleibt danach tot, bis die Seite neu geladen wird. Nie ein Neuaufbau.
  function abbauen(text) {
    if (gesperrt) return;
    Object.keys(zustand).forEach(function (f) { if (zustand[f].aktiv) stoppe(f); });
    gesperrt = true;
    if (port) { port.onmessage = null; port.close(); port = null; }
    if (pc) { pc.close(); pc = null; }
    schlange.length = 0; laufWartend.length = 0; clearTimeout(karteZeit); karte.hidden = true;
    Object.keys(zustand).forEach(function (f) { var z = zustand[f]; z.bittet = false; z.optionen = {}; });
    // srcdoc hat Vorrang vor src: erst das Attribut entfernen, dann leeren (sonst liefe das Dokument weiter).
    rahmen.removeAttribute('srcdoc');
    rahmen.src = 'about:blank';
    punkte();
    menueNeu();
    meldung(text);
  }
  rahmen.addEventListener('load', function () {
    // Das erste leere Dokument des Rahmens (about:blank, fuer die Shell lesbar) zaehlt nicht; ein Dokument des Kennels (Origin null) wirft hier.
    var leer = false;
    try { leer = rahmen.contentWindow.location.href === 'about:blank'; } catch (err) { leer = false; }
    if (leer && !gesperrt) return;
    ladeZahl += 1;
    if (gesperrt) return;
    // Zweite Linie: ein weiteres Dokument im Rahmen (Navigation) beendet die Sitzung. Die erste Linie ist der Port.
    if (ladeZahl > 1) { abbauen('Der Rahmen hat ein anderes Dokument geladen. Alle Freigaben sind beendet - Seite neu laden.'); return; }
    // Das erste load gehoert nur dann dem markierten Dokument, wenn es selbst 'shell:geladen' meldet (die Reihenfolge zwischen dieser
    // Nachricht und dem load des Rahmens ist nicht fest, darum eine Frist). Sonst hat ein Folgedokument geladen: abbauen, auch ohne weg.
    if (!geladenGesehen) setTimeout(function () { if (!geladenGesehen) abbauen('Im Rahmen hat ein anderes Dokument geladen. Alle Freigaben sind beendet - Seite neu laden.'); }, LADE_FRIST_MS);
  });
  // Bindung an GENAU das Dokument, das der Server geschrieben hat: das Skript an der Spitze des srcdoc meldet sich beim Parsen mit der
  // Marke dieser Antwort (shell:dokument) und beim Verlassen (shell:weg). Nur ein Dokument, das seine Marke gezeigt hat, bekommt den Port;
  // ein Dokument, das nach einer Navigation folgt, kennt die Marke nicht (sie steht nur im srcdoc) und kommt nie an den Port.
  var marke = rahmen.getAttribute('data-marke') || '';
  rahmen.removeAttribute('data-marke');
  var markeGesehen = false;
  var markeQuelle = null; // das Fenster, das die Marke gezeigt hat: nur von ihm gilt ein hallo (nach einer Navigation oft ein anderes Objekt)
  var geladenGesehen = false;
  // Kontowechsel in einem anderen Tab (Abmelden raeumt die Konto-Marke weg, ein anderes Konto setzt seine): diese Seite haelt noch
  // Angaben des alten Kontos (angemeldet, eigenSicher, Gemini-Weg) und holte sonst mit dem Cookie des neuen ein Token. Sie baut ab.
  // Der andere Tab hat schon geloescht oder seine Marke gesetzt; diese Seite fasst den Speicher danach nicht mehr an (key null = geleert).
  window.addEventListener('storage', function (e) {
    if (!konto || !e || (e.key !== KONTO_EINTRAG && e.key !== null) || e.newValue === konto) return;
    anderesKontoHier();
  });
  window.addEventListener('message', function (e) {
    if (gesperrt) return;
    var m = e.data;
    if (!m || typeof m.typ !== 'string') return;
    // shell:weg kommt aus pagehide des alten Dokuments; bei der Navigation zeigt e.source dann nicht mehr auf das Fenster des Rahmens
    // (gemessen), darum zaehlt hier allein die Marke. Die Folge einer falschen Meldung waere nur der Abbau.
    if (m.typ === 'shell:weg') {
      if (marke && m.marke === marke && markeGesehen) abbauen('Der Rahmen hat das Kennel-Dokument verlassen. Alle Freigaben sind beendet - Seite neu laden.');
      return;
    }
    // shell:geladen kommt aus dem load des markierten Dokuments (Capture, vor jedem Kennel-Code): wie weg zaehlt allein die Marke.
    if (m.typ === 'shell:geladen') {
      if (marke && m.marke === marke && markeGesehen) geladenGesehen = true;
      return;
    }
    if (e.source !== rahmen.contentWindow) return;
    if (m.typ === 'shell:dokument') {
      if (!marke || m.marke !== marke) return; // fremdes Dokument: ignorieren
      if (markeGesehen) abbauen('Das Dokument im Rahmen hat sich zweimal angemeldet. Alle Freigaben sind beendet - Seite neu laden.');
      else { markeGesehen = true; markeQuelle = e.source; }
      return;
    }
    // Tab-Titel: der Kennel bestimmt ihn wie ohne Shell (nur Text, gekappt, nur vom markierten Dokument).
    if (m.typ === 'shell:titel') {
      if (markeGesehen && e.source === markeQuelle && m.marke === marke && typeof m.titel === 'string') {
        var t = m.titel.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200);
        if (t) document.title = t;
      }
      return;
    }
    if (m.typ !== 'shell:hallo') return;
    if (!markeGesehen || e.source !== markeQuelle) return; // ohne Marke: ein fremdes Dokument, kein Port
    if (port || ladeZahl > 1) { abbauen('Ein neues Dokument im Rahmen hat sich gemeldet. Alle Freigaben sind beendet - Seite neu laden.'); return; }
    var kanal = new MessageChannel();
    port = kanal.port1;
    port.onmessage = vomKennel;
    var halloAntwort = { typ: 'shell:hallo-antwort', faehigkeiten: alleAngemeldet };
    if (mitLauf) halloAntwort.laufZiele = laufZiele.slice();
    rahmen.contentWindow.postMessage(halloAntwort, '*', [kanal.port2]);
  });
  punkte();
  // Der Kennel laeuft als srcdoc im sandboxed Rahmen (Origin null). Erst jetzt, wo alles lauscht, bekommt der Rahmen sein Dokument.
  rahmen.srcdoc = rahmen.getAttribute('data-srcdoc') || '';
  rahmen.removeAttribute('data-srcdoc');
  function vomKennel(e) {
    if (gesperrt) return;
    var m = e.data;
    if (!m || typeof m.typ !== 'string' || TYPEN.indexOf(m.typ) < 0) return;
    if (m.typ === 'shell:anfrage') anfrage(m);
    else if (m.typ === 'shell:anmeldung') {
      if (mitAnmeldung) sende({ typ: 'shell:anmeldung', angemeldet: istAngemeldet });
      else ablehnen('anmeldung', 'nicht_angemeldet');
    }
    else if (m.typ === 'shell:stopp') {
      var f = m.faehigkeit;
      if (typeof f !== 'string' || (!zustand[f] && f !== 'anmeldung')) return;
      if (zustand[f] && zustand[f].aktiv) stoppe(f);
      else if (schlange.indexOf(f) >= 0) { schlange.splice(schlange.indexOf(f), 1); ruhe(f); kartenEnde(f, false); sende({ typ: 'shell:beendet', faehigkeit: f }); if (!karte.hidden) zeigeKarte(); }
      // Zurueckgezogen, waehrend die Shell den Server fragt (Start ohne Karte): die Antwort startet dann nichts mehr.
      else if (zustand[f] && zustand[f].bittet) { ruhe(f); sende({ typ: 'shell:beendet', faehigkeit: f }); }
    }
    else if (m.typ === 'shell:griff') setzeEcke(m.ecke);
    else if (m.typ === 'shell:antwort' && pc && bereinigt(m.sdp)) {
      pc.setRemoteDescription(bereinigt(m.sdp)).catch(function () {}).then(function () { if (antwortWarten) { antwortWarten(); antwortWarten = null; } });
    } else if (m.typ === 'shell:ice' && pc && m.ice && kandidatErlaubt(m.ice)) pc.addIceCandidate(m.ice).catch(function () {});
  }
})();
`;
