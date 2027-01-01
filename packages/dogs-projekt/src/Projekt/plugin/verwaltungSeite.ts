/**
 * =========================================================================
 *  SEITE `/api/projekt/verwaltung` — Projekte und Worker im Browser
 * =========================================================================
 *
 * Eine feste Seite ohne Daten, englisch; alles holt ihr Skript mit der Sitzung ueber die Routen daneben, und die pruefen jedes
 * Recht. Typ und CSP setzt der Server: nur Skript und Style vom eigenen Origin, nichts inline. Das Skript baut alles mit
 * `textContent`, nie mit HTML: Titel und Namen stammen auch von anderen.
 */

import type { ProjektPluginAntwort, ProjektPluginRoute } from '../typen';

/** Ohne Punkte: der Server nimmt nur `[a-z0-9-]` je Pfadteil. */
const PFAD = '/verwaltung';

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Projects</title>
<link rel="stylesheet" href="/api/projekt${PFAD}/stil">
</head>
<body>
<header><a href="#/">Projects</a><a href="/">SlopDogs</a></header>
<main id="seite"><p class="leise">Loading…</p></main>
<p id="meldung" role="status" hidden></p>
<script src="/api/projekt${PFAD}/skript"></script>
</body>
</html>
`;

const STIL = `:root{color-scheme:light dark;--grund:#f5f7fa;--flaeche:#fff;--text:#17202e;--leise:#5a6779;--linie:#d9dfe8;--akzent:#2457d6;--akzenttext:#fff;--rot:#b3261e;--rotgrund:#fdecea;--gelbgrund:#fff6dd;--gelb:#7a5300}
@media (prefers-color-scheme:dark){:root{--grund:#10151d;--flaeche:#19212c;--text:#e6ebf2;--leise:#9aa8ba;--linie:#2d3846;--akzent:#7fa5ff;--akzenttext:#0d1420;--rot:#ff9a92;--rotgrund:#3a1c1a;--gelbgrund:#33290f;--gelb:#f0c766}}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:var(--grund);color:var(--text);font:16px/1.5 system-ui,sans-serif}
header{display:flex;justify-content:space-between;gap:16px;padding:14px max(16px,calc(50vw - 420px));border-bottom:1px solid var(--linie);background:var(--flaeche)}
header a{color:inherit;text-decoration:none;font-weight:600}
header a+a{color:var(--leise);font-weight:400}
main{max-width:872px;margin:0 auto;padding:24px 16px 96px}
h1{font-size:26px;line-height:1.25;margin:0 0 4px;overflow-wrap:anywhere}
h2{font-size:19px;margin:36px 0 4px}
p{margin:4px 0 12px}
a{color:var(--akzent)}
.leise{color:var(--leise);font-size:14px}
.rot{color:var(--rot)}
.liste{display:grid;gap:8px;margin:12px 0}
.karte{display:grid;gap:4px;padding:12px 14px;background:var(--flaeche);border:1px solid var(--linie);border-radius:10px;overflow-wrap:anywhere}
a.karte{color:inherit;text-decoration:none}
a.karte:hover{border-color:var(--akzent)}
.kopf{display:flex;flex-wrap:wrap;gap:2px 12px;align-items:baseline}
.zeile{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:6px}
.zeile input[type=text]{flex:1 1 200px}
.hinweis{padding:10px 14px;border-radius:10px;background:var(--gelbgrund);color:var(--gelb);font-size:14px}
button,input,select,textarea{font:inherit;color:inherit}
button{min-height:38px;padding:6px 14px;border:1px solid var(--linie);border-radius:8px;background:var(--flaeche);cursor:pointer}
button:hover{border-color:var(--akzent)}
button.haupt{background:var(--akzent);border-color:var(--akzent);color:var(--akzenttext)}
button.gefahr{color:var(--rot)}
button:disabled,input:disabled,select:disabled{opacity:.55;cursor:default}
input[type=text],input[type=number],select,textarea{width:100%;min-height:38px;padding:6px 10px;border:1px solid var(--linie);border-radius:8px;background:var(--flaeche)}
input[type=checkbox]{width:18px;height:18px;margin:0;flex:none;accent-color:var(--akzent)}
textarea{min-height:96px;resize:vertical}
:focus-visible{outline:2px solid var(--akzent);outline-offset:2px}
.feld{display:grid;gap:4px;margin:14px 0}
.feld>b,legend{font-weight:600;font-size:14px;padding:0}
fieldset{border:0;padding:0;margin:14px 0;display:grid;gap:6px}
.haken{display:flex;gap:10px;align-items:flex-start;padding:3px 0}
.haken input{margin-top:3px}
.haken span{display:grid}
.raster{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:2px 12px}
details{margin-top:36px;border-top:1px solid var(--linie);padding-top:12px}
summary{cursor:pointer;font-size:19px;font-weight:600}
dialog{width:min(640px,calc(100vw - 24px));max-height:calc(100dvh - 24px);overflow:auto;padding:20px;border:1px solid var(--linie);border-radius:14px;background:var(--flaeche);color:var(--text)}
dialog::backdrop{background:rgba(10,15,25,.5)}
dialog h2{margin-top:0}
pre{margin:0;padding:10px;border:1px solid var(--linie);border-radius:8px;background:var(--grund);font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere}
#meldung{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);margin:0;max-width:calc(100vw - 32px);padding:10px 16px;border-radius:10px;background:var(--text);color:var(--grund)}
#meldung.rot{background:var(--rotgrund);color:var(--rot);border:1px solid var(--rot)}
`;

/** Ohne Rueckstriche und `${`: der Text steht in einem Template. */
const SKRIPT = `'use strict';
(function () {
  var seite = document.getElementById('seite');
  var meldung = document.getElementById('meldung');
  var lauf = 0;
  var uhr = 0;

  var ROLLEN = [
    ['recherchieren', 'Research', 'looks up facts for the planner, with sources'],
    ['planen', 'Plan', 'checks whether a task is clear, asks you what is missing, says which level it needs'],
    ['bauen', 'Build', 'does the work you approved'],
    ['pruefen', 'Review', 'checks the results of other workers, never its own']
  ];
  var STUFEN = [[1, 'Light', 'small, clear tasks'], [2, 'Medium', 'normal tasks'], [3, 'Strong', 'everything, the hard tasks first']];
  var KANN = [['web', 'Web'], ['code', 'Run code'], ['bilder', 'Images']];
  // Planning is where a weak model costs the most.
  var ROLLEN_JE_STUFE = { 1: ['recherchieren', 'bauen'], 2: ['recherchieren', 'bauen', 'pruefen'], 3: ['recherchieren', 'planen', 'bauen', 'pruefen'] };
  var PERSON = { anonym: 'anyone', leser: 'reader', editor: 'editor', besitzer: 'owner' };
  var ARTEN = [['voll', 'read and write'], ['lesen', 'read only'], ['eingang', 'inbox only'], ['gemini', 'Gemini'], ['lauscher', 'listener']];
  var EINSTELLUNG = [
    ['einwerfen', 'Drop into the inbox', ['anonym', 'leser', 'editor', 'besitzer']],
    ['schreiben', 'Write entries', ['leser', 'editor', 'besitzer']],
    ['freigeben', 'Approve tasks', ['editor', 'besitzer']],
    ['worker', 'Take and hand in tasks (people and their AI)', ['leser', 'editor', 'besitzer']],
    ['abnahme', 'Accept results', ['editor', 'besitzer']],
    ['binden', 'Connect kennels', ['editor', 'besitzer']],
    ['besucher', 'Visitors of a confirmed kennel may write, never approve or accept'],
    ['lauscherSchreiben', 'Listeners may write']
  ];
  var TOT = {
    kennel_fehlt: 'kennel deleted', neu_angelegt: 'kennel re-created', binder_ohne_recht: 'whoever connected it lost the right',
    gesperrt: 'paused after failed runs', editoren: 'the kennel has editors', nicht_bestaetigt: 'kennel or its dogs not confirmed by the owner',
    fremde_dogs: 'dogs of someone else in the kennel', binder_nicht_besitzer: 'connected by someone who does not own the kennel',
    binder_ohne_rolle: 'whoever connected it has no role here any more', eingefroren: 'kennel frozen', ohne_besitzer: 'kennel without owner',
    besitzer_gewechselt: 'kennel owner changed', ohne_dogs: 'kennel without dogs', nicht_bereit: 'server is starting',
    unbekannt: 'could not check right now'
  };
  var EREIGNISSE = [
    ['angelegt', 'created'], ['geaendert', 'changed'], ['beantwortet', 'answered'], ['vorgelegt', 'submitted'],
    ['geprueft_bereit', 'checked ready'], ['geprueft_fragen', 'checked with questions'], ['freigegeben', 'approved'],
    ['uebernommen', 'taken'], ['gebaut', 'built'], ['gescheitert', 'failed'], ['rueckfall', 'fell back'], ['verworfen', 'discarded'],
    ['eingang', 'inbox item'], ['erledigt', 'done'], ['abgenommen', 'accepted'], ['zurueckgewiesen', 'rejected'],
    ['einstellung', 'settings changed'], ['bindung', 'kennel connected'], ['wartet_mensch', 'waits for a person']
  ];

  // ---- helpers

  function h(tag, attr) {
    var e = document.createElement(tag);
    Object.keys(attr || {}).forEach(function (k) {
      var v = attr[k];
      if (v === null || v === undefined || v === false) return;
      if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') e[k] = v;
      else e.setAttribute(k, v);
    });
    for (var i = 2; i < arguments.length; i++) fuege(e, arguments[i]);
    return e;
  }
  function fuege(e, kind) {
    if (Array.isArray(kind)) kind.forEach(function (k) { fuege(e, k); });
    else if (kind !== null && kind !== undefined && kind !== false) e.append(kind);
  }
  function name(liste, wert) {
    var z = liste.find(function (x) { return x[0] === wert; });
    return z ? z[1] : String(wert);
  }
  function zeit(ms) {
    return new Date(ms).toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }
  function zeige(text, rot) {
    clearTimeout(uhr);
    meldung.textContent = text;
    meldung.className = rot ? 'rot' : '';
    // A dialog lies above the page: the message has to be inside it to be seen.
    (document.querySelector('dialog[open]') || document.body).append(meldung);
    meldung.hidden = false;
    uhr = setTimeout(function () { meldung.hidden = true; }, rot ? 9000 : 3000);
  }
  function teil(s) { return encodeURIComponent(s); }

  function ruf(methode, pfad, body) {
    var o = { method: methode, credentials: 'same-origin', headers: {} };
    if (body !== undefined) { o.headers['content-type'] = 'application/json'; o.body = JSON.stringify(body); }
    return fetch('/api/projekt' + pfad, o).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) {
        if (r.ok) return d;
        var f = new Error((d && d.text) || (r.status === 401 ? 'Sign in first.' : 'The request failed. Try again.'));
        f.status = r.status;
        throw f;
      });
    });
  }
  /** One action: the button rests until the answer is there. */
  function tu(knopf, versprechen, ok, danach, sonst) {
    knopf.disabled = true;
    meldung.hidden = true;
    return versprechen().then(function (d) {
      knopf.disabled = false;
      if (ok) zeige(ok);
      return danach ? danach(d) : start();
    }).catch(function (e) { knopf.disabled = false; zeige(e.message, true); if (sonst) sonst(); });
  }
  function knopf(text, klasse, tun) {
    var k = h('button', { type: 'button', class: klasse }, text);
    k.addEventListener('click', function () { tun(k); });
    return k;
  }
  /** A click that cannot be undone asks once more on the button itself. */
  function zweimal(text, sicher, tun) {
    var bereit = 0;
    var k = h('button', { type: 'button', class: 'gefahr' }, text);
    k.addEventListener('click', function () {
      if (Date.now() - bereit > 5000) {
        bereit = Date.now();
        k.textContent = sicher;
        setTimeout(function () { if (Date.now() - bereit >= 5000) k.textContent = text; }, 5050);
      } else tun(k);
    });
    return k;
  }
  function dialog(inhalt) {
    var d = h('dialog', {}, inhalt);
    d.addEventListener('close', function () { document.body.append(meldung); d.remove(); });
    document.body.append(d);
    d.showModal();
    return d;
  }
  function wahl(werte, jetzt, attr) {
    return h('select', attr || {}, werte.map(function (w) { return h('option', { value: w[0], selected: w[0] === jetzt }, w[1]); }));
  }
  function haken(an, text, hilfe, attr) {
    var i = h('input', Object.assign({ type: 'checkbox', checked: an }, attr || {}));
    return { feld: i, zeile: h('label', { class: 'haken' }, i, h('span', {}, text, hilfe && h('span', { class: 'leise' }, hilfe))) };
  }

  // ---- workers

  function profil(w) {
    return [w.modell, name(STUFEN, w.stufe).toLowerCase()]
      .concat(w.kann.map(function (k) { return name(KANN, k).toLowerCase(); }))
      .concat(w.gleichzeitig > 1 ? [w.gleichzeitig + ' tasks at once'] : []).join(' · ');
  }
  function rollen(w) {
    return ROLLEN.filter(function (r) { return w.rollen.includes(r[0]); }).map(function (r) { return r[1]; }).join(', ');
  }
  function zustand(w, pid) {
    var hier = pid ? w.stuecke.filter(function (s) { return s.projekt === pid; }) : w.stuecke;
    var jetzt = hier.filter(function (s) { return s.bis > Date.now(); });
    if (jetzt.length) return 'works on ' + jetzt.map(function (s) { return 'K' + s.knoten; }).join(', ');
    return w.gesehenAm ? 'last seen ' + zeit(w.gesehenAm) : 'not connected yet';
  }

  function zeigeSchluessel(wie, d) {
    var g = dialog([
      h('h2', {}, 'Connect ' + wie),
      h('p', { class: 'leise' }, 'The key is shown only now. It works until you remove the worker or make a new key. Give the worker a folder of its own without secrets: texts from your projects steer it.'),
      d.einrichtung.map(function (e) {
        var k = knopf('Copy', '', function () {
          var los = navigator.clipboard ? navigator.clipboard.writeText(e.text) : Promise.reject();
          los.then(function () { k.textContent = 'Copied'; }, function () { zeige('The browser does not allow copying here. Select the text and copy it by hand.', true); });
        });
        k.setAttribute('aria-label', 'Copy: ' + e.programm);
        return h('div', { class: 'feld' }, h('div', { class: 'kopf' }, h('b', {}, e.programm), k), h('span', { class: 'leise' }, e.hinweis), h('pre', {}, e.text));
      }),
      h('div', { class: 'zeile' }, knopf('Done', 'haupt', function () { g.close(); }))
    ]);
    // Escape would throw the key away.
    g.addEventListener('cancel', function (e) { e.preventDefault(); });
  }

  /** w = the worker to change, or null for a new one; projekte = [{pid, titel}] to offer, pid = ticked from the start. */
  function workerDialog(w, modelle, projekte, pid) {
    var stufe = w ? w.stufe : 2;
    var fName = h('input', { type: 'text', maxlength: 40, autocomplete: 'off', placeholder: 'e.g. Laptop', value: w ? w.name : '' });
    var fModell = h('input', { type: 'text', maxlength: 60, autocomplete: 'off', list: 'modelle', placeholder: 'e.g. Claude Sonnet, or any name', value: w ? w.modell : '' });
    var fStufe = wahl(STUFEN.map(function (s) { return [s[0], s[1] + ': ' + s[2]]; }), stufe);
    var fKann = KANN.map(function (k) { return [k[0], haken(w ? w.kann.includes(k[0]) : k[0] === 'code', k[1])]; });
    var fRollen = ROLLEN.map(function (r) { return [r[0], haken((w ? w.rollen : ROLLEN_JE_STUFE[stufe]).includes(r[0]), r[1], r[2])]; });
    var fGleich = h('input', { type: 'number', min: 1, max: 10, step: 1, value: w ? w.gleichzeitig : 1 });
    var fText = h('textarea', { maxlength: 4000, placeholder: 'What this worker should always know or keep to', value: w ? w.einweisung : '' });
    var fProjekte = w ? [] : projekte.map(function (p) { return [p.pid, haken(p.pid === pid, p.titel)]; });
    var gewaehlt = function (l) { return l.filter(function (x) { return x[1].feld.checked; }).map(function (x) { return x[0]; }); };
    var neueStufe = function () {
      if (!w) fRollen.forEach(function (r) { r[1].feld.checked = ROLLEN_JE_STUFE[fStufe.value].includes(r[0]); });
    };
    fStufe.addEventListener('change', neueStufe);
    fModell.addEventListener('input', function () {
      // Longest name first: "GPT mini" is not "GPT".
      var da = modelle.slice().sort(function (a, b) { return b.name.length - a.name.length; })
        .find(function (m) { return fModell.value.toLowerCase().includes(m.name.toLowerCase()); });
      if (da && String(da.stufe) !== fStufe.value) { fStufe.value = String(da.stufe); neueStufe(); }
    });
    var speichern = h('button', { type: 'submit', class: 'haupt' }, w ? 'Save' : 'Add worker');
    var form = h('form', {
      onsubmit: function (ev) {
        ev.preventDefault();
        var e = {
          name: fName.value.trim(), modell: fModell.value.trim(), stufe: Number(fStufe.value), kann: gewaehlt(fKann),
          rollen: gewaehlt(fRollen), gleichzeitig: Number(fGleich.value), einweisung: fText.value
        };
        if (w) tu(speichern, function () { return ruf('PUT', '/pool/' + teil(w.wid), e); }, 'Saved.', function () { g.close(); return start(); });
        else {
          e.projekte = gewaehlt(fProjekte);
          tu(speichern, function () { return ruf('POST', '/pool', e); }, '', function (d) { g.close(); zeigeSchluessel(e.name, d); return start(); });
        }
      }
    },
      h('h2', {}, w ? 'Change ' + w.name : 'Add a worker'),
      h('label', { class: 'feld' }, h('b', {}, 'Name'), fName),
      h('label', { class: 'feld' }, h('b', {}, 'Model'), fModell, h('span', { class: 'leise' }, 'What this worker runs with. If you switch it in the program, change it here too.')),
      h('datalist', { id: 'modelle' }, modelle.map(function (m) { return h('option', { value: m.name }); })),
      h('label', { class: 'feld' }, h('b', {}, 'Level'), fStufe),
      h('fieldset', {}, h('legend', {}, 'Able to'), fKann.map(function (k) { return k[1].zeile; })),
      h('fieldset', {}, h('legend', {}, 'Roles'), fRollen.map(function (r) { return r[1].zeile; })),
      fProjekte.length > 0 && h('fieldset', {}, h('legend', {}, 'Works in'), fProjekte.map(function (p) { return p[1].zeile; })),
      h('label', { class: 'feld' }, h('b', {}, 'Tasks at the same time'), fGleich, h('span', { class: 'leise' }, '1 to 10, over all projects. More than 1 only if the program can run helpers side by side.')),
      h('label', { class: 'feld' }, h('b', {}, 'Briefing (optional)'), fText),
      h('div', { class: 'zeile' }, speichern, knopf('Cancel', '', function () { g.close(); }))
    );
    var g = dialog(form);
  }

  function workerKarte(w, modelle) {
    return h('div', { class: 'karte' },
      h('div', { class: 'kopf' }, h('b', {}, w.name), h('span', { class: 'leise' }, rollen(w)), h('span', { class: 'leise' }, zustand(w))),
      h('div', { class: 'leise' }, profil(w)),
      h('div', { class: 'leise' }, w.projekte.length ? 'Works in: ' + w.projekte.map(function (p) { return p.titel; }).join(', ') : 'In no project yet'),
      h('div', { class: 'zeile' },
        knopf('Change', '', function () { workerDialog(w, modelle, []); }),
        zweimal('New key', 'Stop the old key?', function (k) { tu(k, function () { return ruf('POST', '/pool/' + teil(w.wid) + '/schluessel', {}); }, '', function (d) { zeigeSchluessel(w.name, d); return start(); }); }),
        zweimal('Remove', 'Remove from everywhere?', function (k) { tu(k, function () { return ruf('DELETE', '/pool/' + teil(w.wid)); }, 'Removed.'); })));
  }

  // ---- start page

  function startseite(projekte, pool) {
    var titel = h('input', { type: 'text', maxlength: 120, autocomplete: 'off', placeholder: 'project title', 'aria-label': 'New project title' });
    var eigene = projekte.filter(function (p) { return p.rolle === 'besitzer'; });
    return [
      h('h1', {}, 'Projects'),
      h('p', { class: 'leise' }, 'A project is a growing tree of tasks, questions and results. You approve and accept; workers do the rest.'),
      h('div', { class: 'liste' }, projekte.length ? projekte.map(function (p) {
        var dort = pool.worker.filter(function (w) { return w.projekte.some(function (x) { return x.pid === p.pid; }); }).length;
        return h('a', { class: 'karte', href: '#/p/' + teil(p.pid) }, h('b', {}, p.titel), h('span', { class: 'leise' },
          [p.rolle === 'besitzer' ? dort + (dort === 1 ? ' worker' : ' workers') : PERSON[p.rolle], p.bindungen + (p.bindungen === 1 ? ' kennel' : ' kennels')].join(' · '),
          p.tot > 0 && h('span', { class: 'rot' }, ' · ' + p.tot + ' not working')));
      }) : h('p', { class: 'leise' }, 'No projects yet.')),
      h('form', {
        class: 'zeile', onsubmit: function (ev) {
          ev.preventDefault();
          if (titel.value.trim()) tu(ev.submitter || titel, function () { return ruf('POST', '', { titel: titel.value.trim() }); }, 'Project created.', function (d) { location.hash = '#/p/' + d.pid; });
        }
      }, titel, h('button', { type: 'submit', class: 'haupt' }, 'New project')),
      h('h2', {}, 'Your workers'),
      h('p', { class: 'leise' }, 'A worker is an AI program on any computer: Claude Code, OpenCode or anything else that speaks MCP, with any model. Connect it once, then choose per project who works there. It never approves or accepts.'),
      h('div', { class: 'liste' }, pool.worker.length ? pool.worker.map(function (w) { return workerKarte(w, pool.modelle); }) : h('p', { class: 'leise' }, 'No workers yet.')),
      h('div', { class: 'zeile' }, knopf('Add worker', pool.worker.length ? '' : 'haupt', function () { workerDialog(null, pool.modelle, eigene); }))
    ];
  }

  // ---- one project

  function projektWorker(p, pool, hier) {
    var drin = {};
    hier.worker.forEach(function (w) { drin[w.wid] = true; });
    return [
      h('h2', {}, 'Workers'),
      h('p', { class: 'leise' }, 'Tick who works on this project. Work goes to whoever is able to do it, by level, abilities and role.'),
      hier.ohneWorker.length > 0 && h('div', { class: 'hinweis' }, h('b', {}, 'Nobody here can take these right now:'), hier.ohneWorker.map(function (t) {
        var braucht = t.recherche ? 'research' : [name(STUFEN, t.stufe || 1).toLowerCase()].concat(t.braucht.map(function (b) { return name(KANN, b).toLowerCase(); })).join(', ');
        return h('div', {}, 'K' + t.knoten + ' ' + t.titel + ' (needs ' + braucht + (t.still ? '; its workers have not called for 24 hours' : '') + ')');
      })),
      h('div', { class: 'liste' }, pool.worker.length ? pool.worker.map(function (w) {
        var x = haken(!!drin[w.wid], h('b', {}, w.name), rollen(w) + ' · ' + profil(w) + (drin[w.wid] ? ' · ' + zustand(w, p.pid) : ''), {
          onchange: function () {
            var an = x.feld.checked;
            tu(x.feld, function () { return ruf(an ? 'PUT' : 'DELETE', '/' + teil(p.pid) + '/worker/' + teil(w.wid), an ? {} : undefined); }, an ? w.name + ' works here now.' : w.name + ' no longer works here.', null, function () { x.feld.checked = !an; });
          }
        });
        return h('div', { class: 'karte' }, x.zeile);
      }) : h('p', { class: 'leise' }, 'You have no workers yet.')),
      h('div', { class: 'zeile' }, knopf('Add worker', '', function () { workerDialog(null, pool.modelle, [{ pid: p.pid, titel: p.titel }], p.pid); }))
    ];
  }

  function bindung(p, b) {
    var tot = !b.lebt && b.grund !== 'unbekannt';
    var weg = '/' + teil(p.pid) + '/bindungen/' + teil(b.kennel);
    var l = b.lauscher;
    var grund = l && (l.grund || 'unbekannt').replace('bindung_tot:', '');
    return h('div', { class: 'karte' },
      h('div', { class: 'kopf' }, h('b', {}, b.kennelName || b.kennel), h('a', { href: '/k/' + teil(b.kennel), target: '_blank', rel: 'noopener' }, 'Open'), h('a', { href: '/kennel/' + teil(b.kennel) + '/edit' }, 'Settings')),
      h('div', { class: 'leise' }, name(ARTEN, b.art) + (b.art === 'lauscher' ? ' · ' + (b.arten ? b.arten.map(function (a) { return name(EREIGNISSE, a); }).join(', ') : 'all events') : '') + ' · connected by ' + b.gebundenVon),
      !b.lebt && h('div', { class: tot ? 'rot' : 'leise' }, (tot ? 'Not working: ' : '') + (TOT[b.grund] || 'unknown reason')),
      l && b.lebt && h('div', { class: l.laeuft ? 'leise' : 'rot' }, (l.laeuft ? 'Runs' : 'Rests: ' + (TOT[grund] || grund)) + (l.letzterLauf ? ' · last run ' + zeit(l.letzterLauf) : ' · no run yet') +
        (l.sperreBis ? ' · next run not before ' + zeit(l.sperreBis) : '') + (l.fehlerFolge > 0 ? ' · ' + l.fehlerFolge + ' failed in a row' : '')),
      h('div', { class: 'zeile' },
        tot && knopf('Connect again', '', function (k) { tu(k, function () { return ruf('POST', weg + '/neu', {}); }, 'Connected again.'); }),
        zweimal('Disconnect', 'Disconnect it?', function (k) { tu(k, function () { return ruf('DELETE', weg); }, 'Disconnected.'); })));
  }

  function kennels(p) {
    var id = h('input', { type: 'text', maxlength: 64, autocomplete: 'off', placeholder: 'kennel id', 'aria-label': 'Kennel id' });
    var art = wahl(ARTEN, 'voll', { 'aria-label': 'What the kennel may do' });
    var arten = EREIGNISSE.map(function (e) { return [e[0], haken(false, e[1])]; });
    var box = h('fieldset', { hidden: 'hidden' }, h('legend', {}, 'Events it listens to (none ticked: all)'), h('div', { class: 'raster' }, arten.map(function (a) { return a[1].zeile; })));
    art.addEventListener('change', function () { box.hidden = art.value !== 'lauscher'; });
    return [
      h('h2', {}, 'Connected kennels'),
      h('p', { class: 'leise' }, 'Through a kennel your AI, a page or Gemini reads and writes this project.'),
      h('div', { class: 'liste' }, p.bindungen.length ? p.bindungen.map(function (b) { return bindung(p, b); }) : h('p', { class: 'leise' }, 'None yet.')),
      h('form', {
        onsubmit: function (ev) {
          ev.preventDefault();
          var w = arten.filter(function (a) { return a[1].feld.checked; }).map(function (a) { return a[0]; });
          if (id.value.trim()) tu(ev.submitter || id, function () {
            return ruf('POST', '/' + teil(p.pid) + '/bindungen', { kennel: id.value.trim(), art: art.value, arten: art.value === 'lauscher' && w.length ? w : null });
          }, 'Connected.');
        }
      }, h('div', { class: 'zeile' }, id, h('div', {}, art), h('button', { type: 'submit' }, 'Connect')), box)
    ];
  }

  function einstellungen(p) {
    var aus = !p.besitzer;
    var titel = h('input', { type: 'text', maxlength: 120, autocomplete: 'off', value: p.titel, disabled: aus });
    var felder = EINSTELLUNG.map(function (e) {
      var jetzt = p.einstellung[e[0]];
      if (!e[2]) { var x = haken(jetzt === true, e[1], '', { disabled: aus }); return [e[0], function () { return x.feld.checked; }, x.zeile]; }
      var s = wahl(e[2].map(function (r) { return [r, PERSON[r]]; }), jetzt, { disabled: aus });
      return [e[0], function () { return s.value; }, h('label', { class: 'feld' }, h('b', {}, e[1]), s)];
    });
    return h('details', {}, h('summary', {}, 'Title and rights'),
      h('p', { class: 'leise' }, aus ? 'Only the owner changes these.' : 'The least role that may do each thing. Workers never approve or accept, whatever you set here.'),
      h('form', {
        onsubmit: function (ev) {
          ev.preventDefault();
          var neu = {};
          felder.forEach(function (f) { neu[f[0]] = f[1](); });
          tu(ev.submitter || titel, function () { return ruf('PUT', '/' + teil(p.pid), { titel: titel.value.trim(), einstellung: neu }); }, 'Saved.');
        }
      }, h('label', { class: 'feld' }, h('b', {}, 'Title'), titel), felder.map(function (f) { return f[2]; }),
        p.besitzer && h('div', { class: 'zeile' }, h('button', { type: 'submit', class: 'haupt' }, 'Save'))));
  }

  function loeschen(p) {
    var t = h('input', { type: 'text', autocomplete: 'off', 'aria-label': 'Project title to confirm' });
    var k = knopf('Delete for good', 'gefahr', function () {
      tu(k, function () { return ruf('DELETE', '/' + teil(p.pid), { titel: t.value }); }, 'Project deleted.', function () { location.hash = '#/'; });
    });
    k.disabled = true;
    t.addEventListener('input', function () { k.disabled = t.value !== p.titel; });
    return h('details', {}, h('summary', {}, 'Delete project'),
      h('p', { class: 'leise' }, 'Deletes all its entries and results. Kennels and workers stay. Type the title to confirm: ', h('b', {}, p.titel)), h('div', { class: 'zeile' }, t, k));
  }

  function projektseite(p, pool, hier) {
    return [
      h('h1', {}, p.titel),
      !p.besitzer && h('p', { class: 'leise' }, 'You are ' + PERSON[p.rolle] + ' here.'),
      hier && projektWorker(p, pool, hier),
      kennels(p), einstellungen(p), p.besitzer && loeschen(p)
    ];
  }

  // ---- routing

  function start() {
    var meins = ++lauf;
    var pid = /^#\\/p\\/([a-z0-9]{1,40})$/.exec(location.hash);
    var pool = ruf('GET', '/pool');
    var laden = pid
      ? Promise.all([ruf('GET', '/' + pid[1]), pool]).then(function (r) {
          // Only the owner sees the workers of a project.
          return (r[0].besitzer ? ruf('GET', '/' + pid[1] + '/worker') : Promise.resolve(null)).then(function (w) { return projektseite(r[0], r[1], w); });
        })
      : Promise.all([ruf('GET', ''), pool]).then(function (r) { return startseite(r[0], r[1]); });
    return laden.then(function (inhalt) {
      if (meins !== lauf) return;
      var offen = Array.from(seite.querySelectorAll('details')).map(function (d) { return d.open; });
      var gleich = seite.dataset.ort === location.hash;
      seite.replaceChildren();
      fuege(seite, inhalt);
      if (gleich) seite.querySelectorAll('details').forEach(function (d, i) { d.open = !!offen[i]; });
      seite.dataset.ort = location.hash;
      document.title = seite.querySelector('h1').textContent;
    }).catch(function (e) {
      if (meins !== lauf) return;
      seite.replaceChildren(h('p', {}, e.message), e.status === 401 ? h('p', {}, h('a', { href: '/account' }, 'Sign in')) : h('p', {}, h('a', { href: '#/' }, 'All projects')));
    });
  }
  window.addEventListener('hashchange', function () { scrollTo(0, 0); start(); });
  // Workers come and go: look again when the person comes back, unless something is being typed.
  document.addEventListener('visibilitychange', function () {
    var a = document.activeElement;
    if (!document.hidden && !document.querySelector('dialog[open]') && !(a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName))) start();
  });
  start();
})();
`;

/** Vor `/:pid` eintragen. Ohne Anmeldung: die Seite selbst verraet nichts und sagt, wenn man sich anmelden muss. */
export function verwaltungSeiten(): ProjektPluginRoute[] {
    const seite = (pfad: string, art: 'html' | 'javascript' | 'css', inhalt: string): ProjektPluginRoute => ({
        methode: 'GET',
        pfad: PFAD + pfad,
        anmeldung: 'frei',
        behandle: async (): Promise<ProjektPluginAntwort> => ({ status: 200, json: null, seite: { art, inhalt } }),
    });
    return [seite('', 'html', HTML), seite('/stil', 'css', STIL), seite('/skript', 'javascript', SKRIPT)];
}
