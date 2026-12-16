/**
 * =========================================================================
 *  SHELL-SEITE — die Antwort unter /k/<id>, wenn der Lauf HTML liefert und der Kennel Faehigkeiten angemeldet hat; /api/shell/skript (JS), /api/shell/stil (CSS)
 * =========================================================================
 *
 * Fester Code. Das HTML traegt nur Daten aus dem Server (angemeldete Faehigkeiten aus einer festen Liste, Besitz, Name des
 * Besitzers: nur "Besitzer", nie sein Name) und genau EINE Stelle mit Kennel-Inhalt: das HTML des Kennels als Wert des Attributs
 * `data-srcdoc` am Rahmen, maskiert von `maskiereAttribut` (der einzigen Stelle, die Kennel-Inhalt in diese Seite schreibt).
 * Das Skript liest die Kennel-ID aus dem Pfad, prueft sie noch einmal und setzt `srcdoc` des sandboxed Rahmens (ohne
 * allow-same-origin: Origin null) selbst — erst wenn die Shell lauscht, damit das erste `shell:hallo` des Kennels nicht ins Leere
 * geht. Die CSP dieser Seite erbt der Rahmen; sie darf ihn nicht enger fassen als `/k/` heute (der Server setzt nur
 * `frame-ancestors 'none'`).
 *
 * Protokoll (alle `typ` mit Praefix `shell:`). Die Faehigkeiten haengen am DOKUMENT, nicht am Rahmen-Fenster: das erste
 * `shell:hallo` (per window.postMessage, nur vom Fenster des Rahmens) wird mit `shell:hallo-antwort` beantwortet, die einen
 * MessageChannel-Port (event.ports[0]) mitbringt, aber nur, wenn zuvor das Skript des Servers (Spitze des srcdoc) die Marke dieser
 * Antwort gezeigt hat (`shell:dokument`); beim Verlassen des Dokuments sendet es `shell:weg` und die Shell baut ab. Ein `hallo` ohne
 * Marke wird verworfen (fremdes Dokument nach einer Navigation). Alles Weitere laeuft nur ueber diesen Port. Ein spaeteres `shell:hallo`
 * (der Rahmen hat ein anderes Dokument geladen, z. B. einen anderen Kennel) oder ein zweites load-Ereignis baut alles ab:
 * Medien stoppen, Verbindung und Port schliessen, Rahmen leeren, Meldung. Nie ein Neuaufbau.
 *   Kennel -> Shell (window): shell:hallo
 *   Kennel -> Shell (Port):   shell:anfrage { faehigkeit, optionen? }, shell:stopp { faehigkeit }, shell:antwort { sdp }, shell:ice { ice }
 *   Shell -> Kennel (Port):   shell:bereit { faehigkeit, ... }, shell:abgelehnt { faehigkeit, grund }, shell:beendet { faehigkeit },
 *                             shell:angebot { sdp }, shell:ice { ice }
 *   Shell -> Kennel (window): shell:hallo-antwort { faehigkeiten } + Port
 * Erst ein Klick des Nutzers loest eine Faehigkeit aus, nie die Anfrage. Eine Anfrage ausserhalb der Anmeldung des Kennels
 * wird mit `shell:abgelehnt` (grund `nicht_angemeldet`) beantwortet.
 */

import type { ShellFaehigkeit } from './faehigkeiten';

/** Was der Server ueber den Kennel weiss (Anmeldung, Besitz, wer das Gemini-Token bezahlt). */
export interface ShellKennelInfo {
    readonly faehigkeiten: readonly ShellFaehigkeit[];
    readonly besitz: 'eigen' | 'fremd';
    readonly geminiZahlt?: 'du' | 'besitzer' | 'keiner' | 'anmelden' | 'limit';
    /** Angemeldet? Bestimmt die Route fuer das Gemini-Token (Sitzung oder Besucher-Route). */
    readonly angemeldet?: boolean;
    /** Verbleibende Besucher-Nutzungen des eigenen Besucher-Keys heute (nur dem Besitzer gezeigt); null = unbegrenzt; fehlt = nicht gezeigt. */
    readonly geminiRest?: number | null;
}

function esc(text: string): string {
    return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * Die einzige Funktion, die fremden Inhalt (das HTML des Kennels) in diese Seite schreibt: als Wert eines in doppelte
 * Anfuehrungszeichen gesetzten Attributs. `&`, `"`, `'`, `<` und `>` werden zu Zeichenverweisen; der Browser macht sie beim
 * Lesen des Attributs wieder zu genau dem urspruenglichen Text. Nichts kann aus dem Attribut ausbrechen.
 */
export function maskiereAttribut(text: string): string {
    return esc(text);
}

/**
 * Was der Rahmen von den Funktionen des Browsers bekommt (Attribut `allow`). Die angemeldeten Faehigkeiten (Mikrofon, Kamera, Bildschirm,
 * Zwischenablage, Standort, Wach halten, Vollbild) gehen NIE hierueber, sondern nur ueber die Shell (Klick, Anzeige). Hier stehen nur
 * Funktionen, die der Kennel unter /k/ heute auch ohne Shell nutzt, die keine Freigabe des Nutzers brauchen und nichts aufnehmen:
 *   autoplay        Ton und Video nach einer Geste im Kennel (Spiele, Player)
 *   gamepad         Gamepads (Spiele)
 *   accelerometer, gyroscope, magnetometer   Lage- und Bewegungssensoren (Handy-Spiele); ohne Kopf-Sperre der Seite (siehe faehigkeiten.ts)
 *   web-share       Teilen-Dialog des Systems (nur nach Geste, der Nutzer waehlt das Ziel)
 * Alles Weitere (usb, serial, hid, bluetooth, midi, payment, Passkeys, xr, ...) bleibt aus: es fragt den Nutzer nach dem Origin "null".
 */
export const SHELL_RAHMEN_ALLOW = 'autoplay; gamepad; accelerometer; gyroscope; magnetometer; web-share';

/** Die Form der Marke je Antwort (zufaellig, vom Server): nur diese Zeichen kommen in Attribut und Skript. */
export const SHELL_MARKE_RX = /^[A-Za-z0-9_-]{16,64}$/;

export function shellHtml(info: ShellKennelInfo, srcdoc = '', marke = ''): string {
    return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Shell-Prototyp · SlopDogs</title>
<link rel="stylesheet" href="/api/shell/stil">
<script src="/api/shell/skript" defer></script>
</head>
<body data-faehigkeiten="${esc(info.faehigkeiten.join(','))}" data-besitz="${esc(info.besitz)}" data-gemini-zahlt="${esc(info.geminiZahlt ?? 'keiner')}" data-angemeldet="${info.angemeldet === true ? '1' : '0'}" data-gemini-rest="${info.geminiRest === undefined ? '' : info.geminiRest === null ? 'unbegrenzt' : String(Math.max(0, Math.trunc(info.geminiRest)))}">
<header id="leiste">
<strong>Shell-Prototyp</strong>
<span id="kennel-id" class="leise"></span>
<span id="besitz" class="leise"></span>
<span id="spacer"></span>
<span id="anzeigen"></span>
<span id="knoepfe"></span>
</header>
<p id="verlangt" class="leise"></p>
<p id="meldung" role="status" hidden></p>
<iframe id="rahmen" title="Kennel" sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-pointer-lock allow-orientation-lock" allow="${SHELL_RAHMEN_ALLOW}" data-marke="${esc(marke)}" data-srcdoc="${maskiereAttribut(srcdoc)}"></iframe>
</body>
</html>
`;
}

export const SHELL_STIL = `html,body{height:100%;margin:0}
body{display:flex;flex-direction:column;font:15px system-ui,sans-serif;background:#0f1115;color:#e8e8e8}
#leiste{display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;padding:8px 12px;background:#1b1e25;border-bottom:1px solid #333;flex:none}
#spacer{flex:1}
#knoepfe,#anzeigen{display:flex;flex-wrap:wrap;gap:6px}
.leise{color:#9aa}
p{margin:0}
#verlangt{padding:4px 12px;font-size:13px}
button{font:inherit;padding:6px 12px;border-radius:6px;border:1px solid #556;background:#2d3340;color:#eee;cursor:pointer}
button.bittet{border-color:#fc4;box-shadow:0 0 8px #fc4}
button.an{background:#611;border-color:#f66}
button.warnung{border-color:#e83}
.anzeige{background:#c22;color:#fff;font-weight:600;padding:4px 10px;border-radius:12px}
#meldung{padding:8px 12px;background:#4a2020;color:#fbb}
#meldung[hidden]{display:none}
#rahmen{flex:1;width:100%;border:0;background:#fff}
.hinweis{padding:24px;max-width:560px}
code{color:#9cf}
`;

export const SHELL_SKRIPT = String.raw`(function () {
  'use strict';
  var KENNEL_ID_RX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  var TYPEN = ['shell:anfrage', 'shell:stopp', 'shell:antwort', 'shell:ice'];
  var KLICK_SPERRE_MS = 600;
  // N7: jede Aenderung am Layout der Leiste (Beschriftung, Anzeige) sperrt ALLE Anfrage-Klicks fuer KLICK_SPERRE_MS, sonst koennte ein
  // Knopf unter den Zeiger rutschen, der gerade erst anders aussah. Beenden-Klicks bleiben frei.
  var layoutSeit = 0;
  function setzeText(z, t) { if (z.knopf.textContent !== t) { z.knopf.textContent = t; layoutSeit = Date.now(); } }
  var GROESSE_MAX = 25 * 1024 * 1024;
  var NAMEN = {
    microphone: 'Mikrofon', camera: 'Kamera', screen: 'Bildschirm', datei: 'Datei waehlen', zwischenablage: 'Zwischenablage',
    benachrichtigung: 'Benachrichtigung', wachhalten: 'Wach halten', vollbild: 'Vollbild', standort: 'Standort', 'token:gemini': 'Gemini-Token'
  };
  var ANZEIGE = { microphone: 'Mikrofon aktiv', camera: 'Kamera aktiv', screen: 'Bildschirm wird geteilt', wachhalten: 'Wach halten aktiv', vollbild: 'Vollbild' };
  var MEDIEN = { microphone: 1, camera: 1, screen: 1 };
  var $ = function (id) { return document.getElementById(id); };
  var rahmen = $('rahmen');
  var body = document.body;
  var angemeldet = (body.getAttribute('data-faehigkeiten') || '').split(',').filter(function (f) { return NAMEN[f]; });
  var zustand = {};
  var pc = null, kette = Promise.resolve(), antwortWarten = null;
  var port = null, gesperrt = false, ladeZahl = 0;

  function meldung(text) { var m = $('meldung'); m.textContent = text || ''; m.hidden = !text; }
  // Gesendet wird nur ueber den Port des ersten Dokuments; ohne Port (oder nach dem Abbau) geht nichts hinaus.
  function sende(nachricht) { if (port && !gesperrt) port.postMessage(nachricht); }
  function grundVon(err) {
    var n = err && err.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'nutzer_abgelehnt';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'kein_geraet';
    return 'fehler';
  }
  function ablehnen(f, grund, detail) { sende({ typ: 'shell:abgelehnt', faehigkeit: f, grund: grund, detail: detail }); }
  function kappe(wert, max) { return typeof wert === 'string' ? wert.slice(0, max) : ''; }

  var treffer = /^\/k\/([^/]+)\/?$/.exec(location.pathname);
  var kennelId = treffer ? decodeURIComponent(treffer[1]) : '';
  if (!KENNEL_ID_RX.test(kennelId)) { meldung('Ungueltige Kennel-ID.'); return; }
  $('kennel-id').textContent = kennelId;
  var fremd = body.getAttribute('data-besitz') === 'fremd';
  $('besitz').textContent = fremd ? 'fremder Kennel (Besitzer)' : 'dein Kennel';
  $('verlangt').textContent = 'Der Kennel hat angemeldet: ' + (angemeldet.map(function (f) { return NAMEN[f]; }).join(', ') || 'nichts');

  // --- Leiste -----------------------------------------------------------
  function knopfText(f) {
    var z = zustand[f];
    if (z && z.aktiv) return NAMEN[f] + ' beenden';
    if (f === 'token:gemini') {
      var zahlt = body.getAttribute('data-gemini-zahlt');
      var rest = body.getAttribute('data-gemini-rest');
      if (zahlt === 'besitzer') return 'Gemini-Token (Key des Besitzers)';
      if (zahlt === 'limit') return 'Gemini-Token (Limit erreicht)';
      if (zahlt === 'du') return 'Gemini-Token (dein Key' + (fremd ? ' - Kosten fuer dich!' : '') + (!fremd && rest && rest !== 'unbegrenzt' ? ', Besucher heute noch ' + rest : '') + ')';
      if (zahlt === 'anmelden') return 'Gemini-Token (Anmeldung noetig)';
      return 'Gemini-Token (kein Key)';
    }
    if (f === 'zwischenablage' && z && z.bittet) return 'Zwischenablage ' + z.optionen.modus;
    return NAMEN[f];
  }
  function sorge(f) {
    if (angemeldet.indexOf(f) < 0) return null;
    if (zustand[f]) return zustand[f];
    var k = document.createElement('button');
    k.type = 'button'; k.setAttribute('data-f', f);
    if (f === 'token:gemini' && fremd && body.getAttribute('data-gemini-zahlt') === 'du') k.classList.add('warnung');
    if (f === 'token:gemini' && body.getAttribute('data-gemini-zahlt') === 'limit') k.classList.add('warnung');
    k.disabled = true;
    var z = zustand[f] = { knopf: k, aktiv: false, bittet: false, seit: 0, anzeige: null, optionen: {}, strom: null, sender: [], stopp: null };
    k.textContent = knopfText(f);
    layoutSeit = Date.now();
    k.addEventListener('click', function () { klick(f); });
    $('knoepfe').appendChild(k);
    return z;
  }
  function aktualisiere(f) {
    var z = zustand[f];
    setzeText(z, knopfText(f));
    z.knopf.classList.toggle('an', z.aktiv);
    if (z.aktiv) { z.bittet = false; z.knopf.classList.remove('bittet'); }
    z.knopf.disabled = !(z.aktiv || z.bittet);
    if (z.aktiv && ANZEIGE[f] && !z.anzeige) {
      z.anzeige = document.createElement('span'); z.anzeige.className = 'anzeige'; z.anzeige.setAttribute('data-f', f);
      z.anzeige.textContent = ANZEIGE[f]; $('anzeigen').appendChild(z.anzeige); layoutSeit = Date.now();
    }
    if (!z.aktiv && z.anzeige) { z.anzeige.remove(); z.anzeige = null; layoutSeit = Date.now(); }
  }
  // Feste Plaetze: alle angemeldeten Knoepfe gibt es von Anfang an (gesperrt, bis der Kennel etwas anfragt); sie verschieben sich nie.
  angemeldet.forEach(sorge);
  function ruhe(f) { var z = zustand[f]; z.bittet = false; z.knopf.classList.remove('bittet'); setzeText(z, knopfText(f)); z.knopf.disabled = !z.aktiv; }

  // --- WebRTC-Schleife (eine Verbindung, Tracks per Renegotiation) -----------
  // Nur Host-Kandidaten, deren Adresse eine eigene (dieses Geraets), ein mDNS-Name (.local) oder Loopback ist: die Shell
  // schickt keine Verbindungsproben an beliebige Adressen, die der Kennel nennt.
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

  function mediumAn(f) {
    var z = zustand[f];
    var p;
    if (f === 'microphone') p = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    else if (f === 'camera') p = navigator.mediaDevices.getUserMedia({ video: true });
    else p = navigator.mediaDevices.getDisplayMedia({ video: true });
    return p.then(function (strom) {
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
      erneuere();
      sende({ typ: 'shell:bereit', faehigkeit: f, strom: strom.id, spuren: strom.getTracks().map(function (t) { return t.kind; }) });
    });
  }

  // --- Einzelne Faehigkeiten ------------------------------------------------
  function dateien(f, liste) {
    var ok = [], zuGross = [];
    Array.prototype.forEach.call(liste, function (d) { if (d.size > GROESSE_MAX) zuGross.push(d.name); else ok.push(d); });
    if (!ok.length && zuGross.length) { ablehnen(f, 'zu_gross', zuGross.join(', ')); return; }
    ruhe(f);
    sende({ typ: 'shell:bereit', faehigkeit: f, dateien: ok, zuGross: zuGross });
  }
  function dateiWaehlen(f) {
    var eingabe = document.createElement('input');
    eingabe.type = 'file'; eingabe.multiple = true; eingabe.hidden = true;
    var accept = zustand[f].optionen.accept;
    if (accept) eingabe.accept = accept;
    document.body.appendChild(eingabe);
    eingabe.addEventListener('change', function () { dateien(f, eingabe.files); eingabe.remove(); });
    eingabe.addEventListener('cancel', function () { eingabe.remove(); ablehnen(f, 'abgebrochen'); });
    eingabe.click();
  }
  function einmalig(f, versprechen) {
    versprechen.then(function (daten) {
      ruhe(f);
      sende({ typ: 'shell:bereit', faehigkeit: f, daten: daten });
    }).catch(function (err) { ablehnen(f, err && err.grund ? err.grund : grundVon(err), err && err.name); });
  }
  function tokenHolen() {
    // Angemeldet: Sitzungs-Route (eigener Key, sonst Besitzer-Key). Anonym: Besucher-Route, nur Besitzer-Key des Kennels.
    var route = body.getAttribute('data-angemeldet') === '1' ? '/api/gemini/token' : '/api/gemini/token/besucher';
    return fetch(route, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kennel: kennelId }) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (r.ok && j && typeof j.token === 'string') return { token: j.token, ablauf: j.ablauf, modell: j.modell };
          var grund = r.status === 401 ? 'anmeldung_noetig' : (j && typeof j.fehler === 'string' ? j.fehler : 'fehler');
          throw { grund: grund, name: 'HTTP ' + r.status };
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
  function wachhalten(f) {
    var z = zustand[f];
    return navigator.wakeLock.request('screen').then(function (s) {
      z.aktiv = true;
      z.stopp = function () { s.release().catch(function () {}); };
      s.addEventListener('release', function () { if (z.aktiv) stoppe(f); });
      aktualisiere(f);
      sende({ typ: 'shell:bereit', faehigkeit: f });
    });
  }
  function vollbild(f) {
    var z = zustand[f];
    return rahmen.requestFullscreen().then(function () {
      z.aktiv = true;
      z.stopp = function () { if (document.fullscreenElement) document.exitFullscreen().catch(function () {}); };
      aktualisiere(f);
      sende({ typ: 'shell:bereit', faehigkeit: f });
    });
  }
  document.addEventListener('fullscreenchange', function () {
    var z = zustand.vollbild;
    if (z && z.aktiv && !document.fullscreenElement) stoppe('vollbild');
  });
  function standort(f) {
    if (!navigator.geolocation) return Promise.reject({ grund: 'nicht_unterstuetzt' });
    return new Promise(function (ok, nein) {
      navigator.geolocation.getCurrentPosition(function (p) {
        ok({ lat: p.coords.latitude, lon: p.coords.longitude, genauigkeit: p.coords.accuracy });
      }, function (e) { nein({ grund: e.code === 1 ? 'nutzer_abgelehnt' : 'fehler', name: 'GeolocationPositionError ' + e.code }); });
    });
  }

  function klick(f) {
    var z = zustand[f];
    if (gesperrt) return;
    if (z.aktiv) { stoppe(f); return; }
    // Eine frisch aufgetauchte oder umgeschriebene Schaltflaeche bekommt keinen Klick, der einer anderen galt.
    if (!z.bittet || Date.now() - z.seit < KLICK_SPERRE_MS || Date.now() - layoutSeit < KLICK_SPERRE_MS) return;
    meldung('');
    if (MEDIEN[f]) { mediumAn(f).catch(function (err) { ablehnen(f, grundVon(err), err && err.name); }); return; }
    if (f === 'datei') { dateiWaehlen(f); return; }
    if (f === 'zwischenablage') { einmalig(f, zwischenablage(f)); return; }
    if (f === 'benachrichtigung') { einmalig(f, benachrichtigen(f)); return; }
    if (f === 'standort') { einmalig(f, standort(f)); return; }
    if (f === 'token:gemini') { einmalig(f, tokenHolen()); return; }
    if (f === 'wachhalten') { wachhalten(f).catch(function (err) { ablehnen(f, grundVon(err), err && err.name); }); return; }
    if (f === 'vollbild') { vollbild(f).catch(function (err) { ablehnen(f, grundVon(err), err && err.name); }); return; }
  }
  function stoppe(f) {
    var z = zustand[f];
    if (!z || !z.aktiv) return;
    z.aktiv = false;
    if (z.stopp) z.stopp();
    z.stopp = null;
    aktualisiere(f);
    sende({ typ: 'shell:beendet', faehigkeit: f });
  }

  // --- Anfragen des Kennels ----------------------------------------------------
  function unterstuetzt(f) {
    if (f === 'microphone' || f === 'camera') return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    if (f === 'screen') return !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
    if (f === 'benachrichtigung') return 'Notification' in window;
    if (f === 'zwischenablage') return !!navigator.clipboard;
    if (f === 'wachhalten') return !!navigator.wakeLock;
    if (f === 'vollbild') return !!(rahmen.requestFullscreen);
    if (f === 'standort') return !!navigator.geolocation;
    return true;
  }
  function anfrage(m) {
    var f = m.faehigkeit;
    if (typeof f !== 'string' || !NAMEN[f]) { ablehnen(String(f).slice(0, 40), 'unbekannt'); return; }
    if (angemeldet.indexOf(f) < 0) { ablehnen(f, 'nicht_angemeldet'); return; }
    if (!unterstuetzt(f)) { ablehnen(f, 'nicht_unterstuetzt'); return; }
    var z = zustand[f];
    // Eine offene Anfrage bleibt wie sie ist: der Kennel kann Art und Text unter dem Zeiger nicht mehr aendern.
    if (z.bittet) { ablehnen(f, 'bereits_angefragt'); return; }
    if (z.aktiv) { ablehnen(f, 'bereits_aktiv'); return; }
    var o = m.optionen && typeof m.optionen === 'object' ? m.optionen : {};
    z.optionen = Object.freeze({
      modus: o.modus === 'schreiben' ? 'schreiben' : 'lesen',
      text: kappe(o.text, 10000), titel: kappe(o.titel, 80), accept: kappe(o.accept, 200)
    });
    z.bittet = true; z.seit = Date.now();
    z.knopf.classList.add('bittet');
    z.knopf.disabled = false;
    setzeText(z, knopfText(f));
  }
  rahmen.addEventListener('dragover', function (e) { e.preventDefault(); });
  $('leiste').addEventListener('dragover', function (e) { e.preventDefault(); });
  $('leiste').addEventListener('drop', function (e) {
    e.preventDefault();
    var z = zustand.datei;
    if (z && z.bittet && e.dataTransfer && e.dataTransfer.files.length) dateien('datei', e.dataTransfer.files);
  });

  // --- Bindung an das erste Dokument --------------------------------------------
  // Alles stoppen und schliessen; die Shell bleibt danach tot, bis die Seite neu geladen wird. Nie ein Neuaufbau.
  function abbauen(text) {
    if (gesperrt) return;
    Object.keys(zustand).forEach(function (f) { if (zustand[f].aktiv) stoppe(f); });
    gesperrt = true;
    if (port) { port.onmessage = null; port.close(); port = null; }
    if (pc) { pc.close(); pc = null; }
    Object.keys(zustand).forEach(function (f) {
      var z = zustand[f]; z.bittet = false; z.optionen = {}; z.knopf.disabled = true; z.knopf.classList.remove('bittet');
      setzeText(z, NAMEN[f]);
    });
    // srcdoc hat Vorrang vor src: erst das Attribut entfernen, dann leeren (sonst liefe das Dokument weiter).
    rahmen.removeAttribute('srcdoc');
    rahmen.src = 'about:blank';
    meldung(text);
  }
  rahmen.addEventListener('load', function () {
    // Das erste leere Dokument des Rahmens (about:blank, fuer die Shell lesbar) zaehlt nicht; ein Dokument des Kennels (Origin null) wirft hier.
    var leer = false;
    try { leer = rahmen.contentWindow.location.href === 'about:blank'; } catch (err) { leer = false; }
    if (leer && !gesperrt) return;
    ladeZahl += 1;
    // Zweite Linie: ein weiteres Dokument im Rahmen (Navigation) beendet die Sitzung. Die erste Linie ist der Port.
    if (ladeZahl > 1 && !gesperrt) abbauen('Der Rahmen hat ein anderes Dokument geladen. Alle Freigaben sind beendet - Seite neu laden.');
  });
  // Bindung an GENAU das Dokument, das der Server geschrieben hat: das Skript an der Spitze des srcdoc meldet sich beim Parsen mit der
  // Marke dieser Antwort (shell:dokument) und beim Verlassen (shell:weg). Nur ein Dokument, das seine Marke gezeigt hat, bekommt den Port;
  // ein Dokument, das nach einer Navigation folgt, kennt die Marke nicht (sie steht nur im srcdoc) und kommt nie an den Port.
  var marke = rahmen.getAttribute('data-marke') || '';
  rahmen.removeAttribute('data-marke');
  var markeGesehen = false;
  var markeQuelle = null; // das Fenster, das die Marke gezeigt hat: nur von ihm gilt ein hallo (nach einer Navigation oft ein anderes Objekt)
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
    if (e.source !== rahmen.contentWindow) return;
    if (m.typ === 'shell:dokument') {
      if (!marke || m.marke !== marke) return; // fremdes Dokument: ignorieren
      if (markeGesehen) abbauen('Das Dokument im Rahmen hat sich zweimal angemeldet. Alle Freigaben sind beendet - Seite neu laden.');
      else { markeGesehen = true; markeQuelle = e.source; }
      return;
    }
    if (m.typ !== 'shell:hallo') return;
    if (!markeGesehen || e.source !== markeQuelle) return; // ohne Marke: ein fremdes Dokument, kein Port
    if (port || ladeZahl > 1) { abbauen('Ein neues Dokument im Rahmen hat sich gemeldet. Alle Freigaben sind beendet - Seite neu laden.'); return; }
    var kanal = new MessageChannel();
    port = kanal.port1;
    port.onmessage = vomKennel;
    rahmen.contentWindow.postMessage({ typ: 'shell:hallo-antwort', faehigkeiten: angemeldet }, '*', [kanal.port2]);
  });
  // Der Kennel laeuft als srcdoc im sandboxed Rahmen (Origin null). Erst jetzt, wo alles lauscht, bekommt der Rahmen sein Dokument.
  rahmen.srcdoc = rahmen.getAttribute('data-srcdoc') || '';
  rahmen.removeAttribute('data-srcdoc');
  function vomKennel(e) {
    if (gesperrt) return;
    var m = e.data;
    if (!m || typeof m.typ !== 'string' || TYPEN.indexOf(m.typ) < 0) return;
    if (m.typ === 'shell:anfrage') anfrage(m);
    else if (m.typ === 'shell:stopp') { if (typeof m.faehigkeit === 'string' && zustand[m.faehigkeit]) stoppe(m.faehigkeit); }
    else if (m.typ === 'shell:antwort' && pc && bereinigt(m.sdp)) {
      pc.setRemoteDescription(bereinigt(m.sdp)).catch(function () {}).then(function () { if (antwortWarten) { antwortWarten(); antwortWarten = null; } });
    } else if (m.typ === 'shell:ice' && pc && m.ice && kandidatErlaubt(m.ice)) pc.addIceCandidate(m.ice).catch(function () {});
  }
})();
`;
