/**
 * =========================================================================
 *  EINRICHTUNGSSEITE — /api/telegram/einrichten (HTML), …/skript (JS), …/stil (CSS)
 * =========================================================================
 *
 * Statisch, ohne fremde Inhalte: der Server liefert sie mit strenger CSP aus (nur eigene Skripte und Styles vom selben
 * Origin, keine Inline-Skripte, keine `style=`-Attribute). Was aus Telegram kommt (Botname, Chat-Titel), ist fremder
 * Text: das Skript setzt ihn nur per `textContent`, nie als HTML. Links setzt es nur, wenn sie die erwartete Form haben.
 */

export const TELEGRAM_EINRICHTEN_HTML = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Telegram einrichten · SlopDogs</title>
<link rel="stylesheet" href="/api/telegram/einrichten/stil">
<script src="/api/telegram/einrichten/skript" defer></script>
</head>
<body>
<main>
<h1>Telegram einrichten</h1>
<p class="leise">Dein eigener Bot sendet Nachrichten deiner Kennels an deine Chats und nimmt Antworten nur aus diesen Chats an.</p>
<p id="meldung" class="meldung" role="status" hidden></p>

<section>
<h2>1. Bot-Token</h2>
<p>Lege bei <strong>@BotFather</strong> in Telegram einen Bot an (<code>/newbot</code>) und trage sein Token in deiner Key-Liste unter <strong>Telegram-Bot</strong> ein.</p>
<p id="schluessel-status">Lade …</p>
<p id="bot" class="leise"></p>
<p><a id="key-link" href="/account?tab=keys">Zur Key-Liste</a></p>
</section>

<section>
<h2>2. Webhook</h2>
<p>Damit Telegram Nachrichten an SlopDogs weitergibt, richtet SlopDogs einen Webhook für deinen Bot ein.</p>
<p id="webhook-status"></p>
<button id="webhook-knopf" type="button" disabled>Webhook einrichten</button>
</section>

<section>
<h2>3. Chat verbinden</h2>
<p>Erzeuge einen Code und sende den Befehl in dem Chat an deinen Bot, den du verbinden willst (höchstens 5 Chats).</p>
<p class="leise">Nur private Chats mit deinem Bot lassen sich verbinden. Gruppen, Supergruppen und Kanäle nimmt der Bot nicht an, auch nicht mit Code — dort könnte jedes Mitglied mitschreiben und mitlesen.</p>
<button id="code-knopf" type="button" disabled>Code erzeugen</button>
<div id="code-box" hidden>
<p>Sende diesen Befehl an deinen Bot (gilt 10 Minuten, nur einmal):</p>
<p><code id="befehl"></code></p>
<p><a id="code-link" rel="noopener noreferrer" target="_blank" hidden>In Telegram öffnen</a></p>
<p id="code-ablauf" class="leise"></p>
</div>
</section>

<section>
<h2>Verbundene Chats</h2>
<p id="keine-chats" class="leise">Noch kein Chat verbunden.</p>
<ul id="chats"></ul>
<p class="leise">Was deine Chats an den Bot schicken, wartet hier höchstens 7 Tage auf einen Kennel-Lauf; danach wird es gelöscht.</p>
</section>

<section>
<h2>Trennen</h2>
<p>Entfernt den Webhook, alle Chats und alle offenen Eingänge. Das Bot-Token bleibt in deiner Key-Liste.</p>
<button id="trennen-knopf" type="button" class="gefahr">Telegram trennen</button>
</section>
</main>
</body>
</html>
`;

export const TELEGRAM_EINRICHTEN_SKRIPT = `(function () {
    'use strict';
    var API = '/api/telegram';
    var MELDUNGEN = {
        kein_schluessel: 'Lege zuerst das Token deines Bots in der Key-Liste an.',
        kein_webhook: 'Richte zuerst den Webhook ein.',
        telegram_abgelehnt: 'Telegram hat die Anfrage abgelehnt. Prüfe das Bot-Token.',
        telegram_nicht_erreichbar: 'Telegram ist gerade nicht erreichbar. Versuche es gleich noch einmal.',
        schluessel_ungueltig: 'Das hinterlegte Token hat nicht die Form eines Bot-Tokens.',
        ratenlimit: 'Zu viele Versuche. Bitte kurz warten.',
        nicht_verfuegbar: 'Telegram ist auf diesem Server gerade nicht verfügbar.'
    };
    var abfrage = null;

    function el(id) {
        return document.getElementById(id);
    }

    function rufe(methode, pfad, koerper) {
        var init = { method: methode, credentials: 'same-origin', cache: 'no-store', headers: {} };
        if (koerper) {
            init.headers['content-type'] = 'application/json';
            init.body = JSON.stringify(koerper);
        }
        return fetch(API + pfad, init).then(function (r) {
            return r.json().catch(function () {
                return {};
            }).then(function (j) {
                return { status: r.status, json: j || {} };
            });
        }, function () {
            return { status: 0, json: {} };
        });
    }

    function meldung(text, fehler) {
        var m = el('meldung');
        m.textContent = text || '';
        m.className = fehler ? 'meldung fehler' : 'meldung';
        m.hidden = !text;
    }

    function fehlerText(code) {
        return MELDUNGEN[code] || 'Das hat nicht geklappt.';
    }

    function datum(ms) {
        return typeof ms === 'number' ? new Date(ms).toLocaleString('de-DE') : '';
    }

    function eigenerPfad(pfad) {
        return typeof pfad === 'string' && pfad.charAt(0) === '/' && pfad.charAt(1) !== '/' && pfad.indexOf('\\\\') < 0;
    }

    function leere(knoten) {
        while (knoten.firstChild) knoten.removeChild(knoten.firstChild);
    }

    function zeigeChats(chats) {
        var liste = el('chats');
        leere(liste);
        chats.forEach(function (c) {
            var li = document.createElement('li');
            var name = document.createElement('span');
            name.textContent = (c.titel || 'Chat') + ' (' + c.art + ', seit ' + datum(c.seit) + ')';
            var knopf = document.createElement('button');
            knopf.type = 'button';
            knopf.textContent = 'Entfernen';
            knopf.addEventListener('click', function () {
                knopf.disabled = true;
                rufe('DELETE', '/chat/' + encodeURIComponent(String(c.id))).then(lade);
            });
            li.appendChild(name);
            li.appendChild(knopf);
            liste.appendChild(li);
        });
        el('keine-chats').hidden = chats.length > 0;
    }

    function zeige(s) {
        var chats = Array.isArray(s.chats) ? s.chats : [];
        el('schluessel-status').textContent = s.schluessel ? 'Das Bot-Token ist hinterlegt.' : 'Noch kein Bot-Token hinterlegt.';
        if (eigenerPfad(s.keyPfad)) el('key-link').setAttribute('href', s.keyPfad);
        if (s.bot) el('bot').textContent = 'Bot: ' + s.bot.name + (s.bot.benutzer ? ' (@' + s.bot.benutzer + ')' : '');
        else el('bot').textContent = s.botFehler ? fehlerText(s.botFehler) : '';
        el('webhook-status').textContent = s.webhook ? 'Der Webhook ist eingerichtet.' : 'Noch kein Webhook eingerichtet.';
        el('webhook-knopf').textContent = s.webhook ? 'Webhook neu einrichten' : 'Webhook einrichten';
        el('webhook-knopf').disabled = !s.schluessel;
        el('code-knopf').disabled = !s.webhook;
        if (!s.bindung) beendeAbfrage();
        zeigeChats(chats);
    }

    function lade() {
        return rufe('GET', '/status').then(function (a) {
            if (a.status !== 200) return meldung(fehlerText(a.json.fehler), true);
            zeige(a.json);
        });
    }

    function beendeAbfrage() {
        if (abfrage) clearInterval(abfrage);
        abfrage = null;
        el('code-box').hidden = true;
    }

    function zeigeCode(c) {
        el('befehl').textContent = c.befehl;
        var link = el('code-link');
        if (typeof c.link === 'string' && c.link.indexOf('https://t.me/') === 0) {
            link.setAttribute('href', c.link);
            link.hidden = false;
        } else {
            link.removeAttribute('href');
            link.hidden = true;
        }
        el('code-ablauf').textContent = 'Gültig bis ' + datum(c.ablauf) + '.';
        el('code-box').hidden = false;
        if (abfrage) clearInterval(abfrage);
        abfrage = setInterval(lade, 5000);
    }

    function aktion(knopfId, methode, pfad, danach) {
        var knopf = el(knopfId);
        knopf.disabled = true;
        meldung('');
        return rufe(methode, pfad, {}).then(function (a) {
            knopf.disabled = false;
            if (a.status !== 200) return meldung(fehlerText(a.json.fehler), true);
            if (danach) danach(a.json);
            return lade();
        });
    }

    function starte() {
        el('webhook-knopf').addEventListener('click', function () {
            aktion('webhook-knopf', 'POST', '/webhook', function () {
                meldung('Der Webhook ist eingerichtet.');
            });
        });
        el('code-knopf').addEventListener('click', function () {
            aktion('code-knopf', 'POST', '/code', zeigeCode);
        });
        el('trennen-knopf').addEventListener('click', function () {
            if (!window.confirm('Telegram wirklich trennen? Webhook, Chats und offene Eingänge werden entfernt.')) return;
            aktion('trennen-knopf', 'POST', '/trennen', function () {
                beendeAbfrage();
                meldung('Telegram ist getrennt.');
            });
        });
        lade();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', starte);
    else starte();
})();
`;

export const TELEGRAM_EINRICHTEN_STIL = `:root {
    color-scheme: light dark;
    --rand: #8884;
    --akzent: #2a7ab0;
    --fehler: #c0392b;
}
* {
    box-sizing: border-box;
}
body {
    margin: 0;
    font: 16px/1.5 system-ui, sans-serif;
}
main {
    max-width: 40rem;
    margin: 0 auto;
    padding: 1.5rem 1rem 3rem;
}
h1 {
    font-size: 1.6rem;
}
h2 {
    font-size: 1.15rem;
    margin-top: 0;
}
section {
    border: 1px solid var(--rand);
    border-radius: 8px;
    padding: 1rem;
    margin: 1rem 0;
}
button {
    font: inherit;
    padding: 0.4rem 0.9rem;
    border-radius: 6px;
    border: 1px solid var(--akzent);
    background: var(--akzent);
    color: #fff;
    cursor: pointer;
}
button:disabled {
    opacity: 0.5;
    cursor: default;
}
button.gefahr {
    border-color: var(--fehler);
    background: var(--fehler);
}
code {
    font-size: 1.05rem;
    padding: 0.1rem 0.3rem;
    border: 1px solid var(--rand);
    border-radius: 4px;
    user-select: all;
}
ul {
    padding: 0;
    list-style: none;
}
li {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
    padding: 0.4rem 0;
    border-bottom: 1px solid var(--rand);
}
li button {
    background: transparent;
    color: inherit;
}
.leise {
    opacity: 0.75;
}
.meldung {
    padding: 0.5rem 0.75rem;
    border-radius: 6px;
    border: 1px solid var(--akzent);
}
.meldung.fehler {
    border-color: var(--fehler);
}
[hidden] {
    display: none !important;
}
`;
