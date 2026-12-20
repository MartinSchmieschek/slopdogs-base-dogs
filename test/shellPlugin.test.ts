/**
 * dogs-shell 0.2.0, Plugin `shell`: die Shell fuer Kennels mit Faehigkeiten (um das HTML unter /k/<id>). Geprueft: Form des Plugins,
 * Kennel-ID-Muster, Permissions-Policy nur fuer die angemeldeten Faehigkeiten, ohne Faehigkeiten keine Seite, Menue-Faehigkeiten
 * `bewertbar` und `anmeldung`, Maskierung, Protokoll-Handschlag, Kopf-Uebernahme (Titel, og:/twitter:, Icon nur data:image/, Viewport) und
 * das Skript in einem nachgebauten Browser-Geruest: Griff (nur obere Ecken), Stopp-Knopf, Menue, Karte, Klicksperre (auch am Griff),
 * Ruhezeit und Seitensperre, gemerkte Erlaubnis (Schluessel, Konto-Marke, neu fragen bei Aenderung), Grenze und Blitz fuer Starts ohne
 * Karte, Vollbild-Container, Gemini-Bestaetigung (eigenSicher), Anmelde-Karte und -Frage, Wach halten nach dem Verstecken,
 * Titel-Spiegel, Bindung (D1), Ladeereignisse (N1) und Abbau (D2).
 * Der Host ist eine Attrappe; die Browser-Seite selbst pruefen die Startup-Tests des Servers und der Headless-Beweis.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import type { MessagePort } from 'node:worker_threads';
import { join } from 'node:path';
import {
    KennelShell,
    SHELL_FAEHIGKEITEN,
    SHELL_KENNEL_ID_RX,
    SHELL_PLUGIN,
    SHELL_PLUGIN_NAME,
    ShellRouten,
    maskiereAttribut,
    filtereFaehigkeiten,
    laufZieleAus,
    permissionsPolicy,
    kopfAusKennel,
    kopfHtml,
    type ShellKennelInfo,
    type ShellPluginHost,
    type ShellPluginRoute,
    SHELL_GERAET_PRAEFIXE,
    SHELL_MARKE_RX,
    SHELL_PROTOKOLL,
    SHELL_SKRIPT,
    SHELL_RAHMEN_ALLOW,
    SHELL_RAHMEN_SANDBOX,
} from '@martinschmieschek/slopdogs-dogs-shell';

function route(info: ShellKennelInfo | null, pfad = '/intern/seite/:kennelId'): ShellPluginRoute {
    const host = { shellKennel: async () => info } as unknown as ShellPluginHost;
    const r = new ShellRouten(host).liste().find((x) => x.pfad === pfad);
    assert.ok(r, `Route ${pfad} fehlt`);
    return r;
}

const anfrage = (kennelId: string, srcdoc = '<p>kennel</p>') =>
    ({
        params: { kennelId },
        query: {},
        body: { srcdoc, marke: 'MarkeMarkeMarke1234', protokoll: 2 },
        nutzerId: 'alice',
        roh: null,
        kopf: () => undefined,
        signal: new AbortController().signal,
    }) as never;

test('Plugin: Name shell, Version 1, an KennelShell, eine interne Seite (nur fuer den Server), Skript und Stil frei; /lauf nur mit Sitzung (nichts unter /api/shell/k)', () => {
    assert.equal((KennelShell as unknown as { plugin: unknown }).plugin, SHELL_PLUGIN);
    assert.equal(SHELL_PLUGIN_NAME, 'shell');
    const instanz = SHELL_PLUGIN.erzeuge({ basis: () => 'https://x' } as never);
    assert.deepEqual(
        instanz.routen?.map((r) => `${r.methode} ${r.pfad} ${r.anmeldung}${r.nurSitzung ? ' nurSitzung' : ''}`),
        ['POST /intern/seite/:kennelId frei', 'GET /skript frei', 'GET /stil frei', 'POST /pruefe frei', 'POST /lauf pflicht nurSitzung'],
    );
});

test('Faehigkeiten: vierzehn bekannte (neue am Ende), filtern verwirft Unbekanntes und Doppelte, Reihenfolge fest', () => {
    assert.equal(SHELL_FAEHIGKEITEN.length, 14);
    assert.deepEqual(SHELL_FAEHIGKEITEN.slice(-5), ['token:gemini', 'bewertbar', 'anmeldung', 'kennel_lauf', 'standort_verfolgen']);
    assert.deepEqual(filtereFaehigkeiten(['anmeldung', 'camera', 'x', 'microphone', 'bewertbar', 'camera', 3]), [
        'microphone',
        'camera',
        'bewertbar',
        'anmeldung',
    ]);
});

test('Kennel-ID: ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ (wie bei Gemini), kein Pfad, kein Punkt am Anfang', () => {
    for (const gut of ['a', 'A.b_c', 'voidStormsJson', 'shell-mikro-test', 'a'.repeat(64)]) assert.ok(SHELL_KENNEL_ID_RX.test(gut), gut);
    for (const schlecht of ['', '.', '..', '.a', '-a', '_a', 'a/b', 'a%2Fb', 'a?b', 'a#b', '../x', 'a'.repeat(65), 'a b', 'a\n'])
        assert.ok(!SHELL_KENNEL_ID_RX.test(schlecht), JSON.stringify(schlecht));
});

test('Permissions-Policy: nur angemeldete Faehigkeiten (self), alles andere leer', () => {
    assert.equal(
        permissionsPolicy(['microphone']),
        'microphone=(self), camera=(), display-capture=(), clipboard-read=(), clipboard-write=(), screen-wake-lock=(), fullscreen=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), midi=(), publickey-credentials-get=(), publickey-credentials-create=(), xr-spatial-tracking=(), idle-detection=(), local-fonts=(), window-management=()',
    );
    const alles = permissionsPolicy([...SHELL_FAEHIGKEITEN]);
    for (const n of [
        'microphone',
        'camera',
        'display-capture',
        'clipboard-read',
        'clipboard-write',
        'screen-wake-lock',
        'fullscreen',
        'geolocation',
    ])
        assert.ok(alles.includes(`${n}=(self)`), `${n}: ${alles}`);
    assert.ok(alles.includes('payment=()') && alles.includes('usb=()'), 'die festen Aus-Funktionen bleiben aus');
    assert.ok(!alles.includes('*'));
    const leer = permissionsPolicy([]);
    assert.ok(!leer.includes('(self)'), leer);
    assert.equal(permissionsPolicy(['bewertbar', 'anmeldung']), leer, 'Menue-Faehigkeiten schalten keine Browser-Funktion frei');
});

test('Seite: ungueltige ID → 400; unbekannt oder ohne Faehigkeiten → keine Seite (404); nur Menue-Faehigkeiten → Seite, Policy ganz aus', async () => {
    assert.equal((await route({ faehigkeiten: ['camera'], besitz: 'fremd' }).behandle(anfrage('../x'))).status, 400);
    const unbekannt = await route(null).behandle(anfrage('kein-bedarf'));
    assert.equal(unbekannt.status, 404);
    assert.equal(unbekannt.seite, undefined);
    for (const faehigkeiten of [[], ['nicht-da']] as unknown as ShellKennelInfo['faehigkeiten'][]) {
        const leer = await route({ faehigkeiten, besitz: 'fremd' }).behandle(anfrage('ohne'));
        assert.equal(leer.status, 404, 'ohne Faehigkeit keine Shell: ' + JSON.stringify(faehigkeiten));
        assert.equal(leer.seite, undefined);
    }
    for (const faehigkeiten of [['bewertbar'], ['anmeldung'], ['bewertbar', 'anmeldung']] as ShellKennelInfo['faehigkeiten'][]) {
        const menue = await route({ faehigkeiten, besitz: 'fremd' }).behandle(anfrage('menue'));
        assert.equal(menue.status, 200);
        assert.equal(menue.seite?.kennelInhalt, true, 'srcdoc wie ein Faehigkeits-Kennel');
        assert.ok(!('einbettbar' in (menue.seite ?? {})), 'kein Einbetten mehr');
        assert.ok(!String(menue.kopf?.['permissions-policy']).includes('(self)'), 'Menue-Faehigkeiten: alles aus');
        assert.ok(menue.seite?.inhalt.includes(`data-faehigkeiten="${faehigkeiten.join(',')}"`));
    }
});

test('Maskierung: Kennel-HTML steht nur als Attributwert, nichts bricht aus; der Browser liest genau den Text zurueck', async () => {
    const boese = "<p>x</p>\"><script>alert(1)</script></iframe><img src=x onerror='alert(2)'>&amp;&quot;";
    assert.equal(maskiereAttribut('a&b<c>"d\'e'), 'a&#38;b&#60;c&#62;&#34;d&#39;e');
    const a = await route({ faehigkeiten: ['microphone'], besitz: 'fremd' }).behandle(anfrage('k1', boese));
    const html = a.seite?.inhalt ?? '';
    assert.equal(html.split('</iframe>').length, 2, 'genau ein schliessendes iframe');
    assert.equal(html.split('<iframe').length, 2, 'genau ein iframe');
    assert.ok(!html.includes('<script>alert') && !/<img[^>]*onerror/.test(html), 'roher Inhalt im Markup');
    const attr = /data-srcdoc="([^"]*)"/.exec(html)?.[1] ?? '';
    assert.ok(!/[<>"']/.test(attr), 'Sonderzeichen im Attributwert');
    assert.equal(
        attr.replace(/&#(\d+);/g, (_x, n: string) => String.fromCharCode(Number(n))),
        boese,
        'der Text kommt unveraendert zurueck',
    );
    assert.equal(a.seite?.kennelInhalt, true);
});

test('Seite: srcdoc fehlt → 400 (nie eine Seite ohne den Auftrag des Servers)', async () => {
    const r = route({ faehigkeiten: ['camera'], besitz: 'fremd' });
    const ohne = { ...(anfrage('k') as object), body: null } as never;
    assert.equal((await r.behandle(ohne)).status, 400);
});

test('Seite: Griff statt Leiste, Policy nur fuer das Angemeldete, Rahmen-Sandbox mit Top-Navigation nach Geste, nie allow-same-origin', async () => {
    const a = await route({ faehigkeiten: ['microphone'], besitz: 'fremd' }).behandle(anfrage('shell-nur-mikro'));
    const html = a.seite?.inhalt ?? '';
    assert.ok(html.includes('data-faehigkeiten="microphone"'));
    assert.ok(!html.includes('camera'), 'Kamera taucht in der Seite auf, obwohl nicht angemeldet');
    assert.ok(String(a.kopf?.['permissions-policy']).startsWith('microphone=(self)'));
    assert.ok(!String(a.kopf?.['permissions-policy']).includes('camera=(self)'));
    assert.ok(html.includes('<button id="griff"') && html.includes('id="menue"') && html.includes('id="karte"'));
    assert.ok(!html.includes('id="leiste"'), 'keine Leiste mehr');
    assert.ok(/<div id="buehne"[^>]*>\s*<iframe id="rahmen"/.test(html), 'Rahmen und Griff in einer Buehne (Vollbild-Container)');
    assert.ok(html.indexOf('id="griff"') > html.indexOf('id="rahmen"'), 'der Griff liegt im Dokument nach (ueber) dem Rahmen');
    assert.ok(html.includes(`sandbox="${SHELL_RAHMEN_SANDBOX}"`));
    assert.ok(SHELL_RAHMEN_SANDBOX.includes('allow-top-navigation-by-user-activation'));
    assert.ok(!/allow-same-origin|allow-top-navigation(?!-by-user-activation)/.test(SHELL_RAHMEN_SANDBOX), SHELL_RAHMEN_SANDBOX);
    assert.ok(html.includes('<iframe id="rahmen"') && !/<iframe[^>]*\ssrcdoc=/.test(html), 'srcdoc setzt erst das Skript');
    assert.ok(html.includes(`allow="${SHELL_RAHMEN_ALLOW}"`), 'allow am Rahmen');
    for (const n of ['microphone', 'camera', 'display-capture', 'clipboard', 'geolocation', 'fullscreen', 'wake-lock'])
        assert.ok(!SHELL_RAHMEN_ALLOW.includes(n), `${n} darf nicht an den Rahmen delegiert werden`);
    assert.ok(!html.includes('name="referrer"'), 'kein eigener Referrer-Meta (der Server-Kopf gilt wie unter /k/)');
    assert.ok(html.includes('data-marke="MarkeMarkeMarke1234"'));
    const stil = (await route(null, '/stil').behandle(anfrage('k'))).seite?.inhalt ?? '';
    assert.ok(/#griff\{[^}]*width:28px;height:28px/.test(stil), 'Griff 28 px');
    assert.ok(stil.includes('env(safe-area-inset-top') && stil.includes('env(safe-area-inset-right'), 'Abstand fuer die Notch');
    assert.ok(/#rahmen\{[^}]*inset:0;width:100%;height:100%;border:0/.test(stil), 'der Rahmen hat die volle Flaeche');
    assert.ok(/html,body\{[^}]*overflow:hidden/.test(stil), 'kein Scrollbalken der Shell');
    // B3: Stopp-Knopf im Top-Dokument direkt neben dem Griff (gleiche Hoehe), rot; Karte und Menue liegen darunter (42 px), auch schmal
    assert.ok(
        /<button id="griff"[^>]*>.*?<\/button>\n<button id="stopp" type="button" aria-label="Aufnahme beenden"[^>]*hidden><\/button>/.test(
            html,
        ),
    );
    const oben = 'top:calc(env(safe-area-inset-top,0px) + 8px)';
    assert.ok(new RegExp(`#griff\\{[^}]*${oben.replace(/[()+]/g, '\\$&')}`).test(stil));
    assert.ok(
        stil.includes(
            `#stopp{position:absolute;z-index:2147483647;${oben};right:calc(env(safe-area-inset-right,0px) + 42px);width:28px;height:28px`,
        ),
        'oben rechts: links neben dem Griff, gleiche Hoehe',
    );
    assert.ok(/#stopp\{[^}]*background:#e11d2e/.test(stil), 'sichtbar rot');
    assert.ok(stil.includes('#buehne.ecke-oben-links #stopp{right:auto;left:calc(env(safe-area-inset-left,0px) + 42px)}'));
    assert.ok(/#menue,#karte,#meldung\{[^}]*top:calc\(env\(safe-area-inset-top,0px\) \+ 42px\)/.test(stil), 'Karte und Menue darunter');
    assert.ok(!/@media \(max-width:480px\)\{[^}]*stopp/.test(stil), 'schmal: der Stopp-Knopf bleibt, wo er ist');
    // Xata N4: der Stopp-Knopf liegt auch ueber Menue, Karte und Meldung (falls eine davon je breit genug wird)
    const ebene = (wahl: string) => Number(new RegExp(`${wahl.replace(/[#,]/g, '\\$&')}\\{[^}]*z-index:(\\d+)`).exec(stil)?.[1]);
    assert.ok(ebene('#stopp') > ebene('#menue,#karte,#meldung'), 'Stopp ueber Menue, Karte und Meldung');
    // B5: keine unteren Ecken mehr; B4: eigener Blitz, ohne Bewegung ein Ring
    assert.ok(!stil.includes('unten'), 'keine unteren Ecken');
    assert.ok(/#griff\.blitz\{[^}]*animation:shellblitz 1\.5s/.test(stil));
    assert.ok(/prefers-reduced-motion:reduce\)\{[^@]*#griff\.blitz\{animation:none;box-shadow:0 0 0 3px #22d3ee\}/.test(stil));
    assert.ok(/@keyframes shellblitzaufnahme\{0%\{box-shadow:0 0 0 2px #e11d2e,/.test(stil), 'der rote Ring bleibt waehrend des Blitzes');
    assert.ok(stil.includes('#griff.aufnahme.blitz{animation:none;box-shadow:0 0 0 2px #e11d2e,'), 'auch ohne Bewegung');
});

test('Marke (D1): ohne oder mit falscher Form → 400; die Form ist eng', async () => {
    const r = route({ faehigkeiten: ['camera'], besitz: 'fremd' });
    for (const marke of [undefined, '', 'kurz', 'a'.repeat(65), 'mit leerzeichen 1234567', '"><x>1234567890123', 42]) {
        const a = { ...(anfrage('k') as object), body: { srcdoc: '<p>x</p>', marke } } as never;
        assert.equal((await r.behandle(a)).status, 400, JSON.stringify(marke));
    }
    assert.ok(SHELL_MARKE_RX.test('AbCdEfGhIjKlMnOp-_12'));
});

test('Shell-Seite (D3): jede Einsetzung in shellHtml und kopfHtml ist eine bekannte, maskierte oder zahlenfoermige Stelle', () => {
    const quelle = readFileSync(join(process.cwd(), 'packages/dogs-shell/src/Shell/shellSeite.ts'), 'utf8').replace(/\r\n/g, '\n');
    const stellen = (von: string, bis: string): string[] => {
        const a = quelle.indexOf(von);
        const b = quelle.indexOf(bis, a);
        assert.ok(a > 0 && b > a, `${von} im Quelltext gefunden`);
        return [...quelle.slice(a, b).matchAll(/\$\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/g)].map((m) => m[1].trim());
    };
    const erlaubt = new Set([
        "kopfHtml(kopf, info.name ?? '')",
        "esc(info.faehigkeiten.join(','))",
        'esc(info.besitz)',
        "esc(info.geminiZahlt ?? 'keiner')",
        "info.angemeldet === true ? '1' : '0'",
        "info.geminiRest === undefined ? '' : info.geminiRest === null ? 'unbegrenzt' : String(Math.max(0, Math.trunc(info.geminiRest)))",
        "maskiereAttribut((info.name ?? '').slice(0, 120))",
        "info.erlaubnisSchluessel && SHELL_ERLAUBNIS_RX.test(info.erlaubnisSchluessel) ? info.erlaubnisSchluessel : ''",
        "info.kontoMarke && SHELL_ERLAUBNIS_RX.test(info.kontoMarke) ? info.kontoMarke : ''",
        "info.eigenSicher === true ? '1' : '0'",
        "info.bewerten === 'ja' || info.bewerten === 'nein' ? info.bewerten : 'anmelden'",
        "info.favorit === true ? '1' : info.favorit === false ? '0' : ''",
        "esc(laufZieleAus(info.faehigkeiten, info.laufZiele).join(','))",
        'SHELL_PROTOKOLL',
        'SHELL_RAHMEN_SANDBOX',
        'SHELL_RAHMEN_ALLOW',
        'esc(marke)',
        'maskiereAttribut(srcdoc)',
        // kopfHtml
        'maskiereAttribut(titel)',
        'maskiereAttribut(viewport)',
        'maskiereAttribut(kopf.icon)',
        "m.attribut === 'property' ? 'property' : 'name'",
        'maskiereAttribut(m.schluessel)',
        'maskiereAttribut(m.inhalt)',
    ]);
    const seite = stellen('export function shellHtml', 'export const SHELL_STIL');
    const kopf = stellen('export function kopfHtml', 'const KEIN_KOPF');
    assert.ok(seite.length >= 14 && kopf.length >= 6, `Einsetzungen gefunden: ${seite.length}/${kopf.length}`);
    for (const e of [...seite, ...kopf]) assert.ok(erlaubt.has(e), 'unbekannte Einsetzung in der Shell-Seite: ${' + e + '}');
});

test('Kopf: Titel, og:/twitter:, description, Icon werden uebernommen und maskiert; nie http-equiv, nie Skript-Inhalt, enger Viewport', async () => {
    const html =
        '<!doctype html><html><head><title>T &amp; U "x"</title><meta property="og:title" content="O &quot;x&quot;"><meta property="og:image" content="a.png"><meta property="og:image" content="b.png">' +
        '<meta name=twitter:card content=summary><meta name="description" content="D"><meta name="description" content="zweite"><link rel="shortcut icon" href="/x.png">' +
        '<meta http-equiv="refresh" content="0;url=https://boese.example"><meta property="og:boese&quot;&gt;" content="x"><meta name="generator" content="g">' +
        '<meta name=viewport content="width=2000, initial-scale=0.2, user-scalable=no, viewport-fit=cover">' +
        '<script>var x="<meta property=og:skript content=y><title>skript</title>"</script><!-- <meta property="og:kommentar" content="k"> --></head>' +
        '<body><meta property="og:spaet" content="z"></body></html>';
    const k = kopfAusKennel(html);
    assert.equal(k.titel, 'T & U "x"');
    assert.equal(k.icon, undefined, 'relatives Icon: Standard-Favicon (kein GET mit Cookies auf einen Pfad des Kennels)');
    assert.deepEqual(
        k.meta.map((m) => `${m.attribut}:${m.schluessel}=${m.inhalt}`),
        [
            'property:og:title=O "x"',
            'property:og:image=a.png',
            'property:og:image=b.png',
            'name:twitter:card=summary',
            'name:description=D',
        ],
    );
    assert.deepEqual(k.viewportZusatz, ['user-scalable=no', 'viewport-fit=cover'], 'keine Breite, keine Skalierung unter 1');
    const kopf = kopfHtml(k, 'Ersatz');
    assert.ok(kopf.includes('<title>T &#38; U &#34;x&#34;</title>'));
    assert.ok(kopf.includes('<meta property="og:title" content="O &#34;x&#34;">'));
    assert.ok(kopf.includes('<meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no, viewport-fit=cover">'));
    assert.ok(!/http-equiv|boese|skript|kommentar|spaet|generator/.test(kopf), kopf);
    for (const href of [
        'javascript:alert(1)',
        '//boese.example/x.png',
        'data:text/html,<p>',
        'vbscript:x',
        '/x.png',
        'x.png',
        '../k/anderer?tun=1',
        'http://cdn.example/i.png',
        'https:///x.png',
        // B2: auch https nicht (das Icon ist ein klickloser GET mit Cookies; die Adresse kann auf den eigenen Origin zeigen oder umleiten)
        'https://cdn.example/i.png',
        'https://slopdogs.example/k/anderer?tun=1',
    ])
        assert.equal(kopfAusKennel(`<head><link rel=icon href="${href}"></head>`).icon, undefined, href);
    assert.equal(kopfAusKennel('<head><link rel=icon href="data:image/png;base64,AAAA"></head>').icon, 'data:image/png;base64,AAAA');
    assert.equal(
        kopfAusKennel(
            '<head><link rel=icon href="https://cdn.example/i.png"><link rel=apple-touch-icon href="data:image/svg+xml,%3Csvg%3E"></head>',
        ).icon,
        'data:image/svg+xml,%3Csvg%3E',
        'das erste erlaubte Icon',
    );
    assert.equal(
        kopfAusKennel(`<head><link rel=icon href="data:image/png;base64,${'A'.repeat(17 * 1024)}"></head>`).icon,
        undefined,
        'zu lang',
    );
    // ohne Titel und Viewport: Ersatztitel, fester Viewport
    const leer = kopfHtml(kopfAusKennel('<p>nur Text</p>'), 'Mein <Kennel>');
    assert.ok(leer.includes('<title>Mein &#60;Kennel&#62;</title>') && leer.includes('content="width=device-width, initial-scale=1"'));
    // Ende zu Ende ueber die Route: og-Tags fuer Link-Vorschauen stehen in der Shell-Antwort
    const a = await route({ faehigkeiten: ['bewertbar'], besitz: 'fremd', name: 'N' }).behandle(anfrage('k', html));
    assert.ok(a.seite?.inhalt.includes('<meta property="og:title" content="O &#34;x&#34;">'));
    assert.ok(!/<meta http-equiv/.test(a.seite?.inhalt ?? ''));
    assert.ok(!/<link rel="icon"/.test(a.seite?.inhalt ?? ''), 'kein relatives Icon in der Shell-Seite');
});

test('Seite: kein Name des Besitzers, Kennel-ID steht nicht im HTML, Anzeigename nur maskiert, Erlaubnis-Schluessel nur in Form', async () => {
    const info = {
        faehigkeiten: ['camera'],
        besitz: 'fremd',
        besitzerName: 'Klarname Muster',
        name: '<b>"Kennel"</b>',
        erlaubnisSchluessel: '"><script>x</script>',
    } as unknown as ShellKennelInfo;
    const a = await route(info).behandle(anfrage('mein-kennel'));
    const html = a.seite?.inhalt ?? '';
    assert.ok(!html.includes('Klarname') && !html.includes('data-besitzer'), 'ein Name des Besitzers steht in der Seite');
    assert.ok(!html.includes('mein-kennel'), 'Kennel-ID im HTML');
    assert.ok(html.includes('data-name="&#60;b&#62;&#34;Kennel&#34;&#60;/b&#62;"'));
    assert.ok(html.includes('data-erlaubnis=""'), 'ein Schluessel in falscher Form faellt weg');
    const gut = await route({ ...info, erlaubnisSchluessel: 'Abc_DEF-1234567890xyz' }).behandle(anfrage('k'));
    assert.ok(gut.seite?.inhalt.includes('data-erlaubnis="Abc_DEF-1234567890xyz"'));
});

test('Seite (A1, B7): Konto-Marke nur in Form, eigenSicher als 1/0, keine Besucher-Marke mehr', async () => {
    const basis = { faehigkeiten: ['token:gemini'], besitz: 'eigen' } as const;
    const html = async (info: Record<string, unknown>) =>
        (await route({ ...basis, ...info } as ShellKennelInfo).behandle(anfrage('k'))).seite?.inhalt ?? '';
    const gut = await html({ kontoMarke: 'Konto_Marke-1234567890', eigenSicher: true, besucherMarke: 'BesucherBesucher12345' });
    assert.ok(gut.includes('data-konto="Konto_Marke-1234567890"') && gut.includes('data-eigen-sicher="1"'));
    assert.ok(!gut.includes('data-besucher') && !gut.includes('BesucherBesucher12345'), 'die alte Besucher-Marke faellt weg');
    for (const kontoMarke of ['kurz', '"><x>1234567890123', 'a'.repeat(65), 42]) {
        const h = await html({ kontoMarke });
        assert.ok(h.includes('data-konto=""'), JSON.stringify(kontoMarke));
    }
    for (const eigenSicher of [undefined, false, 'true', 1])
        assert.ok((await html({ eigenSicher })).includes('data-eigen-sicher="0"'), JSON.stringify(eigenSicher));
});

test('Protokoll (B6): ohne oder mit anderem protokoll keine Seite (404 protokoll, der Server liefert roh); Erfolg nennt protokoll 2', async () => {
    assert.equal(SHELL_PROTOKOLL, 2);
    const r = route({ faehigkeiten: ['camera'], besitz: 'fremd' });
    let gefragt = 0;
    const host = {
        shellKennel: async () => {
            gefragt += 1;
            return { faehigkeiten: ['camera'], besitz: 'fremd' };
        },
    } as unknown as ShellPluginHost;
    const mitZaehler = new ShellRouten(host).liste().find((x) => x.pfad === '/intern/seite/:kennelId');
    assert.ok(mitZaehler);
    for (const protokoll of [undefined, 1, 3, '2', null]) {
        const a = { ...(anfrage('k') as object), body: { srcdoc: '<p>x</p>', marke: 'MarkeMarkeMarke1234', protokoll } } as never;
        const antwort = await mitZaehler.behandle(a);
        assert.equal(antwort.status, 404, JSON.stringify(protokoll));
        assert.deepEqual(antwort.json, { fehler: 'protokoll' });
        assert.equal(antwort.seite, undefined);
    }
    assert.equal(gefragt, 0, 'vor der Auskunft geprueft');
    const ok = await r.behandle(anfrage('k'));
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json, { protokoll: 2 }, 'der Server erkennt ein altes Plugin am fehlenden json.protokoll');
    assert.equal((await route(null, '/skript').behandle(anfrage('k'))).json, null);
});

test('Skript: prueft event.source, antwortet nicht_angemeldet, zeigt das Token nie an, kein innerHTML', async () => {
    const skript = (await route(null, '/skript').behandle(anfrage('k'))).seite?.inhalt ?? '';
    assert.ok(skript.includes('e.source !== rahmen.contentWindow'));
    assert.ok(skript.includes('nicht_angemeldet') && skript.includes('nicht_unterstuetzt'));
    assert.ok(!/innerHTML\s*=|insertAdjacentHTML|outerHTML\s*=/.test(skript), 'HTML-Einfuegung im Skript');
    assert.ok(!/textContent\s*=\s*[^;]*\.token/.test(skript), 'das Token wird angezeigt');
    assert.ok(skript.includes('/api/gemini/token/besucher') && skript.includes("'/api/gemini/token'"), 'beide Token-Routen im Skript');
    assert.ok(skript.includes('new MessageChannel()') && skript.includes("'shell:hallo-antwort'") && skript.includes('[kanal.port2]'));
    assert.ok(!skript.includes('neuAufbau'), 'es gibt keinen Neuaufbau');
    // gesendet wird nur ueber den Port, nie ueber das Rahmen-Fenster (ausser der Antwort auf das erste hallo)
    assert.equal((skript.match(/contentWindow\.postMessage/g) ?? []).length, 1);
    assert.ok(skript.includes('kandidatErlaubt') && skript.includes("t[7] === 'host'"));
    assert.ok(skript.includes("'Kennel ' + kennelId + ': '"), 'Benachrichtigung traegt die Kennel-ID');
    assert.ok(
        skript.indexOf("rahmen.removeAttribute('srcdoc')") < skript.indexOf("rahmen.src = 'about:blank'"),
        'srcdoc vor src entfernen',
    );
});

/* ------------------------------------------------------------------------------------------------------------------------
 * Das Skript in einem nachgebauten Browser-Geruest (node:vm): Verhalten statt Text.
 * ---------------------------------------------------------------------------------------------------------------------- */

type Hoerer = (e: unknown) => void;

class StubElement {
    tagName: string;
    id = '';
    className = '';
    textContent = '';
    hidden = false;
    disabled = false;
    type = '';
    title = '';
    style: Record<string, string> = {};
    kinder: StubElement[] = [];
    eltern: StubElement | null = null;
    attrs = new Map<string, string>();
    hoerer: Record<string, Hoerer[]> = {};
    entfernt = false;
    vollbildVerlangt = 0;
    constructor(tag: string, extra: Record<string, unknown> = {}) {
        this.tagName = tag.toUpperCase();
        Object.assign(this, extra);
    }
    get classList() {
        const liste = (): string[] => this.className.split(/\s+/).filter(Boolean);
        const setze = (l: string[]): void => void (this.className = l.join(' '));
        return {
            add: (k: string) => setze([...new Set([...liste(), k])]),
            remove: (k: string) => setze(liste().filter((x) => x !== k)),
            toggle: (k: string, an?: boolean) =>
                (an ?? !liste().includes(k)) ? setze([...new Set([...liste(), k])]) : setze(liste().filter((x) => x !== k)),
            contains: (k: string) => liste().includes(k),
        };
    }
    get firstChild(): StubElement | null {
        return this.kinder[0] ?? null;
    }
    appendChild(k: StubElement): StubElement {
        k.eltern = this;
        this.kinder.push(k);
        return k;
    }
    removeChild(k: StubElement): StubElement {
        this.kinder = this.kinder.filter((x) => x !== k);
        k.eltern = null;
        return k;
    }
    remove(): void {
        this.entfernt = true;
        this.eltern?.removeChild(this);
    }
    addEventListener(typ: string, f: Hoerer): void {
        (this.hoerer[typ] ??= []).push(f);
    }
    feuere(typ: string, e: Record<string, unknown> = {}): void {
        for (const f of this.hoerer[typ] ?? []) f({ preventDefault() {}, stopPropagation() {}, ...e });
    }
    click(): void {
        this.feuere('click');
    }
    focus(): void {}
    setAttribute(n: string, v: string): void {
        this.attrs.set(n, String(v));
    }
    getAttribute(n: string): string | null {
        return this.attrs.get(n) ?? null;
    }
    removeAttribute(n: string): void {
        this.attrs.delete(n);
    }
    hasAttribute(n: string): boolean {
        return this.attrs.has(n);
    }
    /** Nur `.a.b` (Klassen) und `#id` — mehr braucht das Skript nicht. */
    querySelector(sel: string): StubElement | null {
        return this.alle().find((e) => StubElement.passt(e, sel)) ?? null;
    }
    alle(): StubElement[] {
        return this.kinder.flatMap((k) => [k, ...k.alle()]);
    }
    get innerText(): string {
        return [this.textContent, ...this.kinder.map((k) => k.innerText)].filter(Boolean).join('\n');
    }
    requestFullscreen(): Promise<void> {
        this.vollbildVerlangt += 1;
        return Promise.resolve();
    }
    static passt(e: StubElement, sel: string): boolean {
        if (sel.startsWith('#')) return e.id === sel.slice(1);
        return sel
            .split('.')
            .filter(Boolean)
            .every((k) => e.classList.contains(k));
    }
}

class StubSpeicher {
    daten = new Map<string, string>();
    get length(): number {
        return this.daten.size;
    }
    key(i: number): string | null {
        return [...this.daten.keys()][i] ?? null;
    }
    getItem(k: string): string | null {
        return this.daten.get(k) ?? null;
    }
    setItem(k: string, v: string): void {
        this.daten.set(k, String(v));
    }
    removeItem(k: string): void {
        this.daten.delete(k);
    }
}

interface GeruestOptionen {
    readonly koerper?: Readonly<Record<string, string>>;
    readonly ort?: { readonly pathname: string; readonly search: string };
    readonly fetch?: (url: string, init?: { method?: string; body?: string }) => Promise<unknown>;
    /** Antwort von POST /api/shell/pruefe (Start ohne Karte); Standard 200 { ok: true }. */
    readonly pruefe?: (init: { body?: string }) => Promise<unknown>;
    /** Uhr der Seite (Standard: die echte); verkuerzt lange Fristen im Test. */
    readonly setTimeout?: typeof setTimeout;
    readonly speicher?: StubSpeicher;
    readonly navigator?: Record<string, unknown>;
    /** Verschiebt Date.now() des Skripts (Ruhezeit, Minutenfenster) ohne echtes Warten. */
    readonly uhr?: { versatz: number };
}

/** RTCPeerConnection-Attrappe: Tracks annehmen, kein Angebot (die Shell faengt das ab; kein 5-s-Warten auf eine Antwort). */
class StubRtc {
    onicecandidate: unknown = null;
    addTrack(): object {
        return {};
    }
    removeTrack(): void {}
    createOffer(): Promise<never> {
        return Promise.reject(new Error('Attrappe'));
    }
    close(): void {}
}

/** Konto-Marken (Form wie vom Server). */
const KONTO_A = 'KontoAAAAAAAAAAAAAAA1';
const KONTO_B = 'KontoBBBBBBBBBBBBBBB2';
const KONTO_ANONYM = 'KontoAnonymAnonym0001';

/** Ein Speicher, in dem die Shell schon unter dem Konto war (sonst loescht sie beim Start alles). */
function kontoSpeicher(konto = KONTO_A, eintraege: Record<string, string> = {}): StubSpeicher {
    const s = new StubSpeicher();
    s.setItem('slopdogs.shell.v1.konto', konto);
    for (const [k, v] of Object.entries(eintraege)) s.setItem(k, v);
    return s;
}

const MARKE = 'MarkeMarkeMarke1234';

function laufendeShell(o: GeruestOptionen = {}) {
    const gesendet: Array<{ nachricht: { typ?: string }; ports: unknown[] }> = [];
    const fenster = {
        postMessage: (nachricht: { typ?: string }, _ziel: string, ports: unknown[] = []) => gesendet.push({ nachricht, ports }),
    };
    const koerperAttr: Readonly<Record<string, string>> = {
        'data-protokoll': String(SHELL_PROTOKOLL),
        ...(o.koerper ?? { 'data-faehigkeiten': 'microphone', 'data-besitz': 'fremd' }),
    };
    const body = new StubElement('body');
    for (const [k, v] of Object.entries(koerperAttr)) body.setAttribute(k, v);
    const buehne = body.appendChild(new StubElement('div', { id: 'buehne', className: 'ecke-oben-rechts' }));
    const rahmen = buehne.appendChild(new StubElement('iframe', { id: 'rahmen', contentWindow: fenster, src: '' }));
    rahmen.setAttribute('data-marke', MARKE);
    rahmen.setAttribute('data-srcdoc', '<p>kennel</p>');
    Object.defineProperty(rahmen, 'srcdoc', {
        get: () => rahmen.getAttribute('srcdoc') ?? '',
        set: (v: string) => rahmen.setAttribute('srcdoc', v),
    });
    const griff = buehne.appendChild(new StubElement('button', { id: 'griff' }));
    for (const k of ['aufnahme', 'wach', 'hinweis']) griff.appendChild(new StubElement('span', { className: `punkt ${k}`, hidden: true }));
    const menue = buehne.appendChild(new StubElement('div', { id: 'menue', hidden: true }));
    const karte = buehne.appendChild(new StubElement('div', { id: 'karte', hidden: true }));
    const stopp = buehne.appendChild(new StubElement('button', { id: 'stopp', hidden: true }));
    stopp.setAttribute('aria-label', 'Aufnahme beenden');
    const meldung = buehne.appendChild(new StubElement('p', { id: 'meldung', hidden: true }));
    const fensterHoerer: Record<string, Hoerer[]> = {};
    const dokHoerer: Record<string, Hoerer[]> = {};
    const dokument = {
        title: 'Start',
        visibilityState: 'visible',
        fullscreenElement: null as unknown,
        body,
        getElementById: (id: string) => (body.id === id ? body : body.querySelector('#' + id)),
        createElement: (tag: string) => new StubElement(tag),
        addEventListener: (typ: string, f: Hoerer) => void (dokHoerer[typ] ??= []).push(f),
    };
    const fetchAufrufe: Array<{ url: string; method: string; body?: string }> = [];
    const fetchFn = async (url: string, init: { method?: string; body?: string } = {}) => {
        fetchAufrufe.push({ url, method: init.method ?? 'GET', body: init.body });
        if (url === '/api/shell/pruefe') return o.pruefe ? o.pruefe(init) : { ok: true, status: 200, json: async () => ({ ok: true }) };
        if (o.fetch) return o.fetch(url, init);
        return { ok: true, status: 200, json: async () => ({ avg: 4, count: 2, mine: null }) };
    };
    const sandbox: Record<string, unknown> = {
        document: dokument,
        location: o.ort ?? { pathname: '/k/test', search: '' },
        fetch: fetchFn,
        navigator: o.navigator ?? {},
        MessageChannel,
        RTCPeerConnection: StubRtc,
        setTimeout: o.setTimeout ?? setTimeout,
        clearTimeout,
        Date: { now: () => Date.now() + (o.uhr?.versatz ?? 0) },
        Promise,
        JSON,
        Object,
        String,
        Array,
    };
    const win: Record<string, unknown> = {
        addEventListener: (typ: string, f: Hoerer) => void (fensterHoerer[typ] ??= []).push(f),
        localStorage: o.speicher,
    };
    sandbox.window = win;
    vm.runInNewContext(SHELL_SKRIPT, sandbox);
    const an = (daten: unknown, quelle: unknown = fenster) => {
        for (const f of fensterHoerer.message ?? []) f({ data: daten, source: quelle });
    };
    const verbinde = (): MessagePort => {
        an({ typ: 'shell:dokument', marke: MARKE });
        an({ typ: 'shell:hallo' });
        const p = gesendet.find((g) => g.nachricht.typ === 'shell:hallo-antwort')?.ports[0] as MessagePort;
        assert.ok(p, 'Port');
        return p;
    };
    const knoepfe = (wo: StubElement): StubElement[] => wo.alle().filter((e) => e.tagName === 'BUTTON' || e.tagName === 'A');
    const knopf = (wo: StubElement, text: string): StubElement => {
        const k = knoepfe(wo).find((e) => e.textContent === text);
        assert.ok(
            k,
            `Knopf "${text}" fehlt in: ${knoepfe(wo)
                .map((e) => e.textContent)
                .join(' | ')}`,
        );
        return k;
    };
    return {
        an,
        verbinde,
        fenster,
        gesendet,
        rahmen,
        buehne,
        griff,
        stopp,
        menue,
        karte,
        meldung,
        dokument,
        dokHoerer,
        fensterHoerer,
        fetchAufrufe,
        knopf,
        knoepfe,
    };
}

const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Antworten der Shell an den Kennel (Port) sammeln. */
function lausche(port: MessagePort): Array<{ typ: string; faehigkeit?: string; grund?: string; daten?: unknown }> {
    const liste: Array<{ typ: string; faehigkeit?: string; grund?: string }> = [];
    port.on('message', (d: { typ: string; faehigkeit?: string; grund?: string }) => void liste.push(d));
    return liste;
}

test('Geruest (D1): ohne Marke kein Port, mit Marke genau einer, weg und zweite Marke bauen ab', () => {
    const a = laufendeShell();
    a.an({ typ: 'shell:hallo' });
    assert.equal(a.gesendet.length, 0, 'hallo ohne Marke wird verworfen');
    a.an({ typ: 'shell:dokument', marke: 'andere-marke-12345678' });
    a.an({ typ: 'shell:hallo' });
    assert.equal(a.gesendet.length, 0, 'falsche Marke bindet nicht');
    a.an({ typ: 'shell:dokument', marke: MARKE });
    a.an({ typ: 'shell:hallo' });
    assert.equal(a.gesendet.length, 1);
    assert.equal(a.gesendet[0].nachricht.typ, 'shell:hallo-antwort');
    assert.equal(a.gesendet[0].ports.length, 1, 'ein Port');
    (a.gesendet[0].ports[0] as MessagePort).close();
    a.an({ typ: 'shell:hallo' });
    assert.match(a.meldung.textContent, /neues Dokument/, 'zweites hallo baut ab');
    const b = laufendeShell();
    b.an({ typ: 'shell:dokument', marke: MARKE });
    b.an({ typ: 'shell:hallo' }, { fremd: true });
    assert.equal(b.gesendet.length, 0, 'hallo aus anderem Fenster');
    b.an({ typ: 'shell:weg', marke: MARKE }, { altesFenster: true });
    assert.match(b.meldung.textContent, /verlassen/);
    b.an({ typ: 'shell:dokument', marke: MARKE });
    b.an({ typ: 'shell:hallo' });
    assert.equal(b.gesendet.length, 0, 'nach weg kein Port');
    const c = laufendeShell();
    c.an({ typ: 'shell:dokument', marke: MARKE });
    c.an({ typ: 'shell:weg', marke: 'falsch-falsch-falsch-1' });
    assert.equal(c.meldung.textContent, '', 'weg ohne passende Marke ist wirkungslos');
    c.an({ typ: 'shell:dokument', marke: MARKE });
    assert.match(c.meldung.textContent, /zweimal/);
});

test('Geruest (D2): srcdoc wird erst bei Bereitschaft gesetzt und beim Abbau vor src entfernt', () => {
    const s = laufendeShell();
    assert.equal(s.rahmen.getAttribute('srcdoc'), '<p>kennel</p>', 'srcdoc gesetzt, sobald die Shell lauscht');
    assert.ok(!s.rahmen.hasAttribute('data-srcdoc') && !s.rahmen.hasAttribute('data-marke'), 'Daten-Attribute entfernt');
    s.an({ typ: 'shell:dokument', marke: MARKE });
    s.an({ typ: 'shell:weg', marke: MARKE });
    assert.ok(!s.rahmen.hasAttribute('srcdoc'), 'srcdoc nach dem Abbau entfernt');
    assert.equal((s.rahmen as unknown as { src: string }).src, 'about:blank');
});

test('Griff und Menue: Tipp oeffnet das Menue mit Name, Faehigkeiten, Bewertung (GET rating des Kennels dieser Seite) und Anmelden', async () => {
    const s = laufendeShell({
        koerper: {
            'data-faehigkeiten': 'microphone,camera,bewertbar,anmeldung',
            'data-besitz': 'fremd',
            'data-name': 'Mein Test',
            'data-angemeldet': '0',
        },
        ort: { pathname: '/k/test-k', search: '?a=1' },
    });
    assert.ok(s.menue.hidden);
    s.griff.click();
    assert.equal(s.menue.hidden, false);
    assert.equal(s.griff.getAttribute('aria-expanded'), 'true');
    const text = s.menue.innerText;
    assert.ok(text.includes('Mein Test') && text.includes('/k/test-k') && text.includes('Mikrofon') && text.includes('Kamera'), text);
    assert.ok(text.includes('Fähigkeiten') && !/bewertbar|anmeldung/.test(text), 'Menue-Faehigkeiten stehen nicht in der Liste: ' + text);
    assert.equal(s.griff.getAttribute('aria-label'), 'SlopDogs-Menü');
    await warte(10);
    assert.deepEqual(
        s.fetchAufrufe.map((f) => `${f.method} ${f.url}`),
        ['GET /api/kennels/test-k/rating'],
    );
    assert.ok(s.menue.innerText.includes('4.0 von 5 (2)'), s.menue.innerText);
    const anmelden = s.knoepfe(s.menue).find((e) => e.id === 'anmelden');
    assert.ok(anmelden, 'Anmelden im Menue');
    assert.equal(anmelden.getAttribute('href'), '/login?returnTo=' + encodeURIComponent('/k/test-k?a=1'));
    s.griff.click();
    assert.ok(s.menue.hidden, 'zweiter Tipp schliesst');
    // nur bewertbar: kein Faehigkeiten-Teil, aber Bewertung, und anonym ein Weg zum Anmelden
    const nurBewertbar = laufendeShell({ koerper: { 'data-faehigkeiten': 'bewertbar', 'data-besitz': 'fremd' } });
    nurBewertbar.griff.click();
    assert.ok(!nurBewertbar.menue.innerText.includes('Fähigkeiten') && nurBewertbar.menue.innerText.includes('Bewertung'));
    assert.equal(nurBewertbar.knoepfe(nurBewertbar.menue).find((e) => e.id === 'anmelden')?.textContent, 'Anmelden zum Bewerten');
});

test('Menue-Matrix: ohne bewertbar keine Bewertung (kein GET rating); ohne anmeldung kein Anmelden/Konto, ausser token:gemini (nur anonym)', async () => {
    const menueVon = async (faehigkeiten: string, angemeldet: '0' | '1') => {
        const s = laufendeShell({
            koerper: { 'data-faehigkeiten': faehigkeiten, 'data-besitz': 'fremd', 'data-angemeldet': angemeldet, 'data-bewerten': 'ja' },
        });
        s.griff.click();
        await warte(10);
        const knoepfe = s.knoepfe(s.menue).map((e) => e.textContent);
        return { text: s.menue.innerText, knoepfe, rating: s.fetchAufrufe.some((f) => f.url.endsWith('/rating')) };
    };
    const mikro = await menueVon('microphone', '0');
    assert.ok(
        !mikro.rating && !mikro.text.includes('Bewertung') && !mikro.knoepfe.some((k) => /Anmelden|Konto/.test(k)),
        JSON.stringify(mikro),
    );
    const mikroAn = await menueVon('microphone', '1');
    assert.ok(!mikroAn.knoepfe.some((k) => /Favorit|Konto|Sterne/.test(k)), JSON.stringify(mikroAn));
    const anm = await menueVon('anmeldung', '0');
    assert.ok(anm.knoepfe.includes('Anmelden') && !anm.text.includes('Bewertung') && !anm.rating, JSON.stringify(anm));
    assert.ok((await menueVon('anmeldung', '1')).knoepfe.includes('Konto'));
    const gemini = await menueVon('token:gemini', '0');
    assert.ok(gemini.knoepfe.includes('Anmelden'), 'Gemini braucht die Anmeldung: Anmelden auch ohne anmeldung');
    assert.ok(!(await menueVon('token:gemini', '1')).knoepfe.includes('Konto'), 'Konto nur mit anmeldung');
    const beides = await menueVon('bewertbar,anmeldung', '0');
    assert.ok(beides.rating && beides.knoepfe.filter((k) => /^Anmelden/.test(k)).length === 1, 'ein Anmelden: ' + beides.knoepfe.join('|'));
    assert.ok(beides.text.includes('Anmelden zum Bewerten und Merken.'));
    const bewertbarAn = await menueVon('bewertbar', '1');
    assert.ok(
        bewertbarAn.knoepfe.includes('♡ Als Favorit merken') && !bewertbarAn.knoepfe.includes('Konto'),
        bewertbarAn.knoepfe.join('|'),
    );
});

test('Menue: angemeldet Sterne vergeben (PUT stars) und Favorit (PUT/DELETE), Klicksperre 600 ms nach dem Oeffnen; Besitzer ohne Sterne', async () => {
    let favorit = false;
    const s = laufendeShell({
        koerper: {
            'data-faehigkeiten': 'bewertbar',
            'data-besitz': 'fremd',
            'data-angemeldet': '1',
            'data-bewerten': 'ja',
            'data-favorit': '0',
        },
        ort: { pathname: '/k/ziel', search: '' },
        fetch: async (url, init) => {
            if (url.endsWith('/favorite')) favorit = init?.method === 'PUT';
            return {
                ok: true,
                status: 200,
                json: async () => (url.endsWith('/favorite') ? { favorite: favorit } : { avg: 3, count: 1, mine: 4 }),
            };
        },
    });
    s.griff.click();
    s.knopf(s.menue, '♡ Als Favorit merken').click();
    await warte(10);
    assert.ok(!s.fetchAufrufe.some((f) => f.url.endsWith('/favorite')), 'Klick direkt nach dem Oeffnen ist gesperrt');
    await warte(650);
    s.knopf(s.menue, '♡ Als Favorit merken').click();
    await warte(10);
    assert.ok(s.fetchAufrufe.some((f) => f.method === 'PUT' && f.url === '/api/kennels/ziel/favorite'));
    assert.ok(
        s.knoepfe(s.menue).some((e) => e.textContent === '♥ Favorit entfernen'),
        'Favorit an',
    );
    await warte(650);
    const sterne = s.knoepfe(s.menue).filter((e) => e.getAttribute('aria-label') === '5 Sterne');
    assert.equal(sterne.length, 1);
    sterne[0].click();
    await warte(10);
    const put = s.fetchAufrufe.find((f) => f.method === 'PUT' && f.url.endsWith('/rating'));
    assert.ok(put && JSON.parse(put.body ?? '{}').stars === 5, 'PUT rating mit stars 5');
    const besitzer = laufendeShell({
        koerper: { 'data-faehigkeiten': 'bewertbar', 'data-besitz': 'eigen', 'data-angemeldet': '1', 'data-bewerten': 'nein' },
    });
    besitzer.griff.click();
    assert.ok(!besitzer.knoepfe(besitzer.menue).some((e) => /Sterne/.test(e.getAttribute('aria-label') ?? '')), 'Besitzer bewertet nicht');
});

const standortNavigator = (zaehler: { n: number }) => ({
    geolocation: {
        getCurrentPosition: (ok: (p: unknown) => void) => {
            zaehler.n += 1;
            ok({ coords: { latitude: 1, longitude: 2, accuracy: 3 } });
        },
    },
});

test('Karte: Anfrage zeigt die Karte unter dem Griff (Griff pulsiert), Klicksperre 600 ms, "Nein" lehnt ab, Zeit laeuft nicht vorher ab', async () => {
    const zaehler = { n: 0 };
    const s = laufendeShell({
        koerper: {
            'data-faehigkeiten': 'standort',
            'data-besitz': 'fremd',
            'data-name': 'Karten-Kennel',
            'data-erlaubnis': 'SchluesselSchluessel1',
            'data-konto': KONTO_A,
        },
        speicher: new StubSpeicher(),
        navigator: standortNavigator(zaehler),
    });
    const port = s.verbinde();
    const antworten = lausche(port);
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(30);
        assert.equal(s.karte.hidden, false);
        assert.ok(s.karte.innerText.includes('Fremder Kennel „Karten-Kennel“ möchte deinen Standort wissen.'), s.karte.innerText);
        assert.ok(s.griff.classList.contains('bittet'), 'Griff pulsiert');
        assert.deepEqual(
            s.knoepfe(s.karte).map((k) => k.textContent),
            ['Immer für diesen Kennel', 'Einmal', 'Nein'],
        );
        s.knopf(s.karte, 'Einmal').click();
        await warte(10);
        assert.equal(zaehler.n, 0, 'Klick direkt nach dem Erscheinen ist gesperrt');
        assert.equal(s.karte.hidden, false);
        await warte(650);
        s.knopf(s.karte, 'Nein').click();
        await warte(20);
        assert.equal(s.karte.hidden, true);
        assert.ok(!s.griff.classList.contains('bittet'));
        assert.deepEqual(
            antworten.map((a) => `${a.typ}:${a.grund}`),
            ['shell:abgelehnt:nutzer_abgelehnt'],
        );
        assert.equal(zaehler.n, 0);
    } finally {
        port.close();
    }
});

test('Gemerkte Erlaubnis: "Immer" merkt unter Schluessel + Faehigkeit; danach ohne Karte; anderer Schluessel (Besitzer/Faehigkeiten/Editoren/Besucher) fragt neu; Widerruf im Menue', async () => {
    const speicher = new StubSpeicher();
    const zaehler = { n: 0 };
    const koerper = {
        'data-faehigkeiten': 'standort',
        'data-besitz': 'fremd',
        'data-erlaubnis': 'SchluesselSchluessel1',
        'data-konto': KONTO_A,
    };
    const s = laufendeShell({ koerper, speicher, navigator: standortNavigator(zaehler) });
    const port = s.verbinde();
    const antworten = lausche(port);
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(650);
        s.knopf(s.karte, 'Immer für diesen Kennel').click();
        await warte(20);
        assert.deepEqual([...speicher.daten.keys()], ['slopdogs.shell.v1.konto', 'slopdogs.shell.v1.SchluesselSchluessel1.standort']);
        assert.equal(zaehler.n, 1);
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(20);
        assert.equal(s.karte.hidden, true, 'gemerkt: keine Karte');
        assert.equal(zaehler.n, 2, 'gemerkt: startet direkt');
        assert.deepEqual(
            antworten.map((a) => a.typ),
            ['shell:bereit', 'shell:bereit'],
        );
    } finally {
        port.close();
    }
    // Neue Seite, anderer Schluessel (Besitzer oder Faehigkeiten geaendert): neu fragen.
    const t = laufendeShell({
        koerper: { ...koerper, 'data-erlaubnis': 'AndererSchluessel12345' },
        speicher,
        navigator: standortNavigator(zaehler),
    });
    const p2 = t.verbinde();
    try {
        p2.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(20);
        assert.equal(t.karte.hidden, false, 'anderer Schluessel: Karte');
    } finally {
        p2.close();
    }
    // Ohne Schluessel (oder ohne Speicher) gibt es kein "Immer".
    const u = laufendeShell({ koerper: { ...koerper, 'data-erlaubnis': '' }, speicher, navigator: standortNavigator(zaehler) });
    const p3 = u.verbinde();
    try {
        p3.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(20);
        assert.deepEqual(
            u.knoepfe(u.karte).map((k) => k.textContent),
            ['Einmal', 'Nein'],
        );
    } finally {
        p3.close();
    }
    // Widerruf im Menue
    const w = laufendeShell({ koerper, speicher, navigator: standortNavigator(zaehler) });
    w.griff.click();
    await warte(650);
    assert.ok(w.menue.innerText.includes('Immer erlaubt für diesen Kennel'));
    w.knopf(w.menue, 'Widerrufen').click();
    assert.deepEqual([...speicher.daten.keys()], ['slopdogs.shell.v1.konto'], 'widerrufen');
});

test('Gemerkt mit Geste (Bildschirm, Vollbild, Datei, ...): die Karte bleibt, aber nur "Starten"; Vollbild geht auf die Buehne (Rahmen UND Griff)', async () => {
    const speicher = kontoSpeicher(KONTO_A, { 'slopdogs.shell.v1.SchluesselSchluessel1.vollbild': '1' });
    const s = laufendeShell({
        koerper: {
            'data-faehigkeiten': 'vollbild',
            'data-besitz': 'fremd',
            'data-erlaubnis': 'SchluesselSchluessel1',
            'data-konto': KONTO_A,
        },
        speicher,
    });
    const port = s.verbinde();
    const antworten = lausche(port);
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'vollbild' });
        await warte(20);
        assert.equal(s.karte.hidden, false, 'Geste noetig: Karte');
        assert.ok(
            s.karte.innerText.startsWith('Fremder Kennel „test“ möchte in den Vollbildmodus wechseln. Tippen zum Starten.'),
            s.karte.innerText,
        );
        assert.deepEqual(
            s.knoepfe(s.karte).map((k) => k.textContent),
            ['Starten', 'Nein'],
        );
        await warte(650);
        s.knopf(s.karte, 'Starten').click();
        await warte(20);
        assert.equal(s.buehne.vollbildVerlangt, 1, 'Vollbild auf der Buehne');
        assert.equal(s.rahmen.vollbildVerlangt, 0, 'nie auf dem Rahmen allein');
        assert.deepEqual(
            antworten.map((a) => a.typ),
            ['shell:bereit'],
        );
    } finally {
        port.close();
    }
});

test('Aufnahme sichtbar: aktive Faehigkeit setzt Punkt und Ring am Griff; Wach halten mit eigenem Punkt; holt den Wake Lock nach dem Verstecken neu', async () => {
    const speicher = kontoSpeicher(KONTO_A, { 'slopdogs.shell.v1.SchluesselSchluessel1.wachhalten': '1' });
    let anfragen = 0;
    let scheitern = false;
    const sperren: StubElement[] = [];
    const navigator = {
        wakeLock: {
            request: async () => {
                anfragen += 1;
                if (scheitern) throw Object.assign(new Error('x'), { name: 'NotAllowedError' });
                const s = new StubElement('sentinel', { release: async () => undefined });
                sperren.push(s);
                return s;
            },
        },
    };
    const s = laufendeShell({
        koerper: {
            'data-faehigkeiten': 'wachhalten',
            'data-besitz': 'fremd',
            'data-erlaubnis': 'SchluesselSchluessel1',
            'data-konto': KONTO_A,
        },
        speicher,
        navigator,
    });
    const port = s.verbinde();
    const antworten = lausche(port);
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'wachhalten' });
        await warte(20);
        assert.equal(anfragen, 1, 'gemerkt: ohne Karte');
        assert.equal(s.griff.querySelector('.punkt.wach')?.hidden, false, 'Wach-Punkt sichtbar');
        assert.ok(String(s.griff.getAttribute('aria-label')).includes('Wach halten aktiv'));
        // Seite versteckt: der Browser gibt frei; sichtbar: die Shell holt neu
        s.dokument.visibilityState = 'hidden';
        sperren[0].feuere('release');
        await warte(10);
        assert.equal(anfragen, 1, 'versteckt: nicht sofort neu');
        s.dokument.visibilityState = 'visible';
        for (const f of s.dokHoerer.visibilitychange ?? []) f({});
        await warte(10);
        assert.equal(anfragen, 2, 'sichtbar: neu geholt');
        // Gelingt das nicht: beendet mit Grund
        scheitern = true;
        s.dokument.visibilityState = 'hidden';
        sperren[1].feuere('release');
        s.dokument.visibilityState = 'visible';
        for (const f of s.dokHoerer.visibilitychange ?? []) f({});
        await warte(20);
        assert.deepEqual(
            antworten.map((a) => `${a.typ}:${a.grund ?? ''}`),
            ['shell:bereit:', 'shell:beendet:wachhalten_verloren'],
        );
        assert.equal(s.griff.querySelector('.punkt.wach')?.hidden, true);
    } finally {
        port.close();
    }
});

const tokenFetch = async () => ({ ok: true, status: 200, json: async () => ({ token: 't', ablauf: 1, modell: 'm' }) });

test('Gemini (B7, B1): eigener Key ohne Karte nur im eigenen, sicheren Kennel; sonst Karte mit Dauer und Kosten, nie "Immer"; Besitzer-Key mit Karte', async () => {
    const gemini = { 'data-faehigkeiten': 'token:gemini', 'data-gemini-zahlt': 'du', 'data-angemeldet': '1' };
    const sicher = laufendeShell({ koerper: { ...gemini, 'data-besitz': 'eigen', 'data-eigen-sicher': '1' }, fetch: tokenFetch });
    const p1 = sicher.verbinde();
    try {
        p1.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
        await warte(30);
        assert.equal(sicher.karte.hidden, true, 'eigen und sicher: ohne Karte');
        assert.ok(sicher.fetchAufrufe.some((f) => f.url === '/api/gemini/token'));
        assert.ok(sicher.griff.classList.contains('blitz'), 'Token geholt: der Griff blitzt');
        assert.match(String(sicher.griff.getAttribute('aria-label')), /Gemini-Token geholt/);
        // Keine Grenze je Minute auf diesem Weg (eine Karte naennte die kurze Laufzeit, hier gilt die lange; Tokens begrenzt der Server).
        for (let i = 0; i < 4; i++) {
            p1.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
            await warte(20);
        }
        assert.equal(sicher.karte.hidden, true, 'auch die fuenfte Anfrage in der Minute ohne Karte');
        assert.equal(sicher.fetchAufrufe.filter((f) => f.url === '/api/gemini/token').length, 5);
    } finally {
        p1.close();
    }
    // Eigener Kennel, aber nicht sicher (fremde Dogs, Editoren, unbestaetigt) und fremder Kennel (auch wenn eigen-sicher behauptet):
    // jedes Mal die Karte, auch mit Schluessel und Konto-Marke nie "Immer".
    for (const [besitz, eigenSicher] of [
        ['eigen', '0'],
        ['fremd', '0'],
        ['fremd', '1'],
    ]) {
        const s = laufendeShell({
            koerper: {
                ...gemini,
                'data-besitz': besitz,
                'data-eigen-sicher': eigenSicher,
                'data-name': 'G',
                'data-erlaubnis': 'SchluesselSchluessel1',
                'data-konto': KONTO_A,
            },
            speicher: kontoSpeicher(),
            fetch: tokenFetch,
        });
        const p = s.verbinde();
        try {
            p.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
            await warte(30);
            const fall = `${besitz}/${eigenSicher}`;
            assert.equal(s.karte.hidden, false, fall + ': Karte');
            assert.equal(
                s.karte.alle()[0]?.textContent,
                `${besitz === 'eigen' ? 'Dein' : 'Fremder'} Kennel „G“ möchte Gemini mit deinem Key nutzen (eine Sitzung bis 10 Minuten) - das kostet dein Kontingent.`,
            );
            assert.ok(!s.fetchAufrufe.some((f) => f.url.startsWith('/api/gemini')), fall + ': kein Token vor der Bestaetigung');
            assert.deepEqual(
                s.knoepfe(s.karte).map((k) => k.textContent),
                ['Einmal', 'Nein'],
                fall + ': nie Immer',
            );
            await warte(650);
            s.knopf(s.karte, 'Einmal').click();
            await warte(30);
            assert.equal(s.fetchAufrufe.filter((f) => f.url === '/api/gemini/token').length, 1);
            p.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
            await warte(30);
            assert.equal(s.karte.hidden, false, fall + ': das naechste Token fragt wieder');
            await warte(650);
            s.griff.click();
            assert.ok(s.karte.hidden && !s.menue.hidden, 'der Griff oeffnet das Menue auch ueber der Karte');
            const zusatz =
                besitz === 'eigen'
                    ? 'Gemini (dein Key, kostet dich; fremder oder unbestätigter Code im Kennel)'
                    : 'Gemini (dein Key, kostet dich)';
            assert.ok(s.menue.innerText.includes(zusatz), s.menue.innerText);
        } finally {
            p.close();
        }
    }
    const besitzer = laufendeShell({
        koerper: { 'data-faehigkeiten': 'token:gemini', 'data-besitz': 'fremd', 'data-gemini-zahlt': 'besitzer', 'data-angemeldet': '0' },
    });
    const p3 = besitzer.verbinde();
    try {
        p3.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
        await warte(30);
        assert.ok(
            besitzer.karte.innerText.includes('Gemini mit dem Key des Besitzers nutzen (eine Sitzung bis 10 Minuten).'),
            besitzer.karte.innerText,
        );
    } finally {
        p3.close();
    }
});

test('Anmeldung noetig: Hinweis-Punkt am Griff von sich aus; Anfrage wird anmeldung_noetig; Rueckweg wie safeReturnTo', async () => {
    const s = laufendeShell({
        koerper: { 'data-faehigkeiten': 'token:gemini', 'data-besitz': 'fremd', 'data-angemeldet': '0', 'data-gemini-zahlt': 'anmelden' },
        ort: { pathname: '/k/k1', search: '?q=' + 'x'.repeat(3000) },
    });
    assert.equal(s.griff.querySelector('.punkt.hinweis')?.hidden, false, 'Hinweis-Punkt');
    assert.ok(s.griff.classList.contains('hinweis'));
    const port = s.verbinde();
    const antworten = lausche(port);
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
        await warte(20);
        assert.deepEqual(
            antworten.map((a) => `${a.typ}:${a.grund}`),
            ['shell:abgelehnt:anmeldung_noetig'],
        );
        s.griff.click();
        const a = s.knoepfe(s.menue).find((e) => e.id === 'anmelden');
        assert.equal(a?.getAttribute('href'), '/login?returnTo=' + encodeURIComponent('/k/k1'), 'ueberlange Query: nur der Pfad');
        assert.equal(a?.textContent, 'Anmelden (für Gemini nötig)');
    } finally {
        port.close();
    }
    const schraeg = laufendeShell({
        koerper: { 'data-faehigkeiten': 'anmeldung', 'data-besitz': 'fremd' },
        ort: { pathname: '/k/k1', search: '?a=\\x' },
    });
    schraeg.griff.click();
    assert.equal(
        schraeg
            .knoepfe(schraeg.menue)
            .find((e) => e.id === 'anmelden')
            ?.getAttribute('href'),
        '/login?returnTo=' + encodeURIComponent('/k/k1'),
    );
});

test('Griff-Ecke (B5): shell:griff waehlt nur oben-rechts oder oben-links; unten-* und Unbekanntes aendern nichts; verstecken geht nicht', async () => {
    const s = laufendeShell();
    const port = s.verbinde();
    try {
        port.postMessage({ typ: 'shell:griff', ecke: 'oben-links' });
        await warte(20);
        assert.ok(s.buehne.classList.contains('ecke-oben-links') && !s.buehne.classList.contains('ecke-oben-rechts'));
        // unten verdeckte die Bildschirmtastatur den Aufnahme-Ring
        for (const ecke of ['unten-links', 'unten-rechts', 'weg']) port.postMessage({ typ: 'shell:griff', ecke });
        await warte(20);
        assert.equal(s.buehne.className, 'ecke-oben-links' + (s.buehne.classList.contains('gesperrt') ? ' gesperrt' : ''));
        port.postMessage({ typ: 'shell:griff', ecke: 'oben-rechts', versteckt: true, groesse: 1 });
        await warte(20);
        assert.ok(s.buehne.classList.contains('ecke-oben-rechts') && !s.buehne.classList.contains('ecke-oben-links'));
        assert.equal(s.griff.hidden, false);
        assert.ok(!s.griff.entfernt);
    } finally {
        port.close();
    }
});

test('Titel-Spiegel: shell:titel nur vom markierten Dokument setzt den Tab-Titel (Text, gekappt)', () => {
    const s = laufendeShell();
    s.an({ typ: 'shell:titel', marke: MARKE, titel: 'vorher' });
    assert.equal(s.dokument.title, 'Start', 'vor der Marke nichts');
    s.an({ typ: 'shell:dokument', marke: MARKE });
    s.an({ typ: 'shell:titel', marke: MARKE, titel: 'Neu\n<b>' + 'x'.repeat(300) });
    assert.equal(s.dokument.title, ('Neu <b>' + 'x'.repeat(300)).slice(0, 200));
    s.an({ typ: 'shell:titel', marke: MARKE, titel: 'fremd' }, { anderesFenster: true });
    assert.notEqual(s.dokument.title, 'fremd');
    s.an({ typ: 'shell:titel', marke: 'falsch-falsch-falsch-1', titel: 'falsch' });
    assert.notEqual(s.dokument.title, 'falsch');
});

test('Abbau sperrt Bewertung und Favorit: nach dem Verlassen trifft das Menue keinen anderen Kennel', async () => {
    const s = laufendeShell({
        koerper: { 'data-faehigkeiten': 'bewertbar', 'data-besitz': 'fremd', 'data-angemeldet': '1', 'data-bewerten': 'ja' },
    });
    s.an({ typ: 'shell:dokument', marke: MARKE });
    s.an({ typ: 'shell:weg', marke: MARKE });
    await warte(650); // die Meldung ist ein Umbau: erst danach oeffnet der Griff
    s.griff.click();
    await warte(10);
    assert.ok(s.menue.innerText.includes('verlassen'), s.menue.innerText);
    assert.ok(!s.knoepfe(s.menue).some((e) => /Sterne|Favorit/.test(`${e.getAttribute('aria-label') ?? ''} ${e.textContent}`)));
    assert.equal(s.fetchAufrufe.length, 0, 'kein API-Aufruf nach dem Abbau');
});

test('Klicksperre (Xata M1): Druecken waehrend der Sperre zaehlt nicht, ein verschluckter Klick startet die Sperre neu, gesperrt sieht man', async () => {
    const zaehler = { n: 0 };
    const s = laufendeShell({
        koerper: { 'data-faehigkeiten': 'standort', 'data-besitz': 'fremd', 'data-erlaubnis': 'SchluesselSchluessel1' },
        speicher: new StubSpeicher(),
        navigator: standortNavigator(zaehler),
    });
    const port = s.verbinde();
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(30);
        assert.ok(s.buehne.classList.contains('gesperrt'), 'Karte frisch: gesperrt sichtbar');
        assert.ok(s.knopf(s.karte, 'Nein').classList.contains('s-frei') && !s.knopf(s.karte, 'Einmal').classList.contains('s-frei'));
        // Finger schon unten, als die Karte kam: der Klick danach zaehlt nicht, auch nach Ablauf der Sperre
        s.buehne.feuere('pointerdown');
        await warte(650);
        assert.ok(!s.buehne.classList.contains('gesperrt'), 'nach der Sperre wieder frei sichtbar');
        s.knopf(s.karte, 'Einmal').feuere('click', { detail: 1 });
        await warte(10);
        assert.equal(zaehler.n, 0, 'Druecken lag in der Sperre');
        assert.ok(s.buehne.classList.contains('gesperrt'), 'verschluckter Klick sperrt neu');
        // Takt: 400 ms spaeter (nach dem ersten Erscheinen laengst vorbei) noch gesperrt
        await warte(400);
        s.buehne.feuere('pointerdown');
        s.knopf(s.karte, 'Einmal').feuere('click', { detail: 1 });
        await warte(10);
        assert.equal(zaehler.n, 0, 'Klick im Takt bleibt gesperrt');
        await warte(650);
        s.buehne.feuere('pointerdown');
        s.knopf(s.karte, 'Einmal').feuere('click', { detail: 1 });
        await warte(20);
        assert.equal(zaehler.n, 1, 'ruhiger Klick nach der Sperre zaehlt');
    } finally {
        port.close();
    }
});

test('Frei (Xata M2): "Nein" und "Widerrufen" wirken sofort; shell:griff verschiebt nie unter offenem Menue oder offener Karte', async () => {
    const speicher = kontoSpeicher(KONTO_A, { 'slopdogs.shell.v1.SchluesselSchluessel1.standort': '1' });
    const koerper = {
        'data-faehigkeiten': 'standort,vollbild',
        'data-besitz': 'fremd',
        'data-erlaubnis': 'SchluesselSchluessel1',
        'data-konto': KONTO_A,
    };
    const s = laufendeShell({ koerper, speicher, navigator: standortNavigator({ n: 0 }) });
    const port = s.verbinde();
    const antworten = lausche(port);
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'vollbild' });
        await warte(30);
        port.postMessage({ typ: 'shell:griff', ecke: 'oben-links' });
        await warte(20);
        assert.ok(s.buehne.classList.contains('ecke-oben-rechts'), 'Karte offen: Ecke bleibt');
        s.knopf(s.karte, 'Nein').feuere('click', { detail: 1 });
        await warte(20);
        assert.deepEqual(
            antworten.map((a) => `${a.typ}:${a.grund}`),
            ['shell:abgelehnt:nutzer_abgelehnt'],
        );
        assert.ok(s.buehne.classList.contains('ecke-oben-links'), 'nach dem Schliessen nachgeholt');
        // Der Eckwechsel sperrt den Griff (C3); danach oeffnet er.
        await warte(650);
        s.griff.click();
        assert.equal(s.menue.hidden, false);
        // Menue: ein Kennel, der alle 100 ms die Ecke setzt, sperrt "Widerrufen" nicht
        for (let i = 0; i < 5; i++) {
            port.postMessage({ typ: 'shell:griff', ecke: i % 2 ? 'oben-links' : 'oben-rechts' });
            await warte(100);
        }
        assert.ok(s.buehne.classList.contains('ecke-oben-links'), 'Menue offen: Ecke bleibt');
        s.knopf(s.menue, 'Widerrufen').feuere('click', { detail: 1 });
        assert.deepEqual([...speicher.daten.keys()], ['slopdogs.shell.v1.konto'], 'Widerrufen sofort');
    } finally {
        port.close();
    }
});

test('Gemini mit dem Key des Besitzers: "Immer" gemerkt unter dem (besucher-gebundenen) Schluessel; ein anderes Konto im selben Browser wird gefragt', async () => {
    const speicher = new StubSpeicher();
    const koerper = {
        'data-faehigkeiten': 'token:gemini',
        'data-besitz': 'fremd',
        'data-gemini-zahlt': 'besitzer',
        'data-angemeldet': '1',
        'data-erlaubnis': 'SchluesselSchluessel1',
        'data-konto': KONTO_A,
    };
    const a = laufendeShell({ koerper, speicher, fetch: tokenFetch });
    const p1 = a.verbinde();
    try {
        p1.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
        await warte(650);
        a.knopf(a.karte, 'Immer für diesen Kennel').click();
        await warte(20);
        assert.deepEqual(
            [...speicher.daten.keys()],
            ['slopdogs.shell.v1.konto', 'slopdogs.shell.v1.SchluesselSchluessel1.token:gemini@besitzer'],
        );
        p1.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
        await warte(30);
        assert.equal(a.karte.hidden, true, 'dasselbe Konto: ohne Karte');
        assert.equal(a.fetchAufrufe.filter((f) => f.url === '/api/gemini/token').length, 2);
        await warte(650);
        a.griff.click();
        assert.ok(a.menue.innerText.includes('Gemini mit dem Key des Besitzers nutzen'), 'Widerruf zeigt den lesbaren Text');
    } finally {
        p1.close();
    }
    // Anderes Konto (der Server gibt ihm auch einen anderen Schluessel): alles Gemerkte ist weg, die Karte fragt.
    const b = laufendeShell({
        koerper: { ...koerper, 'data-erlaubnis': 'SchluesselSchluessel2', 'data-konto': KONTO_B },
        speicher,
        fetch: tokenFetch,
    });
    const p2 = b.verbinde();
    try {
        assert.deepEqual([...speicher.daten.entries()], [['slopdogs.shell.v1.konto', KONTO_B]]);
        p2.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
        await warte(30);
        assert.equal(b.karte.hidden, false, 'anderes Konto: Karte');
        assert.ok(!b.fetchAufrufe.some((f) => f.url.startsWith('/api/gemini')));
        await warte(650);
        b.griff.click();
        assert.ok(!b.menue.innerText.includes('Immer erlaubt'), 'das Ja eines anderen Kontos steht nicht in deinem Menue');
    } finally {
        p2.close();
    }
});

test('Konto (A1): andere Konto-Marke loescht beim Start alle Shell-Eintraege, auch anonym -> angemeldet und zurueck; fremde Eintraege bleiben', async () => {
    const zaehler = { n: 0 };
    const standort = { 'data-faehigkeiten': 'standort', 'data-besitz': 'fremd' };
    const speicher = kontoSpeicher(KONTO_ANONYM, {
        'slopdogs.shell.v1.SchluesselAnonym12345.standort': '1',
        'slopdogs.shell.v1.AndererSchluessel12345.microphone': '1',
        'andere.anwendung': 'bleibt',
    });
    // Anonym hat "Immer" gesagt; jetzt meldet sich jemand an (der Server nennt eine andere Konto-Marke und einen anderen Schluessel).
    const an = laufendeShell({
        koerper: { ...standort, 'data-angemeldet': '1', 'data-erlaubnis': 'SchluesselAngemeld1234', 'data-konto': KONTO_A },
        speicher,
        navigator: standortNavigator(zaehler),
    });
    assert.deepEqual([...speicher.daten.entries()].sort(), [
        ['andere.anwendung', 'bleibt'],
        ['slopdogs.shell.v1.konto', KONTO_A],
    ]);
    const p1 = an.verbinde();
    try {
        p1.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(650);
        assert.equal(zaehler.n, 0, 'angemeldet: nichts aus dem anonymen Bereich');
        an.knopf(an.karte, 'Immer für diesen Kennel').click();
        await warte(20);
        assert.equal(zaehler.n, 1);
    } finally {
        p1.close();
    }
    // Wieder anonym (abgemeldet): auch das ist ein Wechsel.
    const anonym = laufendeShell({
        koerper: { ...standort, 'data-angemeldet': '0', 'data-erlaubnis': 'SchluesselAnonym12345', 'data-konto': KONTO_ANONYM },
        speicher,
        navigator: standortNavigator(zaehler),
    });
    assert.ok(![...speicher.daten.keys()].some((k) => k.includes('SchluesselAngemeld1234')), 'das Ja des Kontos ist weg');
    const p2 = anonym.verbinde();
    try {
        p2.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(30);
        assert.equal(anonym.karte.hidden, false, 'anonym: Karte');
        // Anonym hat einen eigenen Bereich: "Immer" geht und gilt fuer dieselbe anonyme Marke.
        await warte(650);
        anonym.knopf(anonym.karte, 'Immer für diesen Kennel').click();
        await warte(20);
        p2.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(20);
        assert.equal(anonym.karte.hidden, true, 'anonym gemerkt: ohne Karte');
        assert.equal(zaehler.n, 3);
    } finally {
        p2.close();
    }
});

test('Konto (A1): vor jedem Lesen abgeglichen; ohne Konto-Marke kein "Immer" und nichts aus dem Gemerkten', async () => {
    const zaehler = { n: 0 };
    const koerper = {
        'data-faehigkeiten': 'standort',
        'data-besitz': 'fremd',
        'data-erlaubnis': 'SchluesselSchluessel1',
        'data-konto': KONTO_A,
    };
    const speicher = kontoSpeicher(KONTO_A, { 'slopdogs.shell.v1.SchluesselSchluessel1.standort': '1' });
    const s = laufendeShell({ koerper, speicher, navigator: standortNavigator(zaehler) });
    // Ein anderer Tab hat inzwischen ein anderes Konto eingetragen; der Eintrag dieses Kontos ist wieder da, aber unter fremder Marke:
    // die Shell gleicht vor dem Lesen ab, startet nichts und baut ab (Nira 6: der Speicher gehoert jetzt dem anderen Konto, die alte
    // Seite loescht ihn nicht und schreibt ihre Marke nicht zurueck).
    speicher.setItem('slopdogs.shell.v1.konto', KONTO_B);
    const port = s.verbinde();
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(30);
        assert.equal(zaehler.n, 0);
        assert.match(s.meldung.textContent, /Konto wurde gewechselt/, 'fremde Marke im Speicher: Abbau');
        assert.deepEqual(
            [...speicher.daten.entries()],
            [
                ['slopdogs.shell.v1.konto', KONTO_B],
                ['slopdogs.shell.v1.SchluesselSchluessel1.standort', '1'],
            ],
        );
    } finally {
        port.close();
    }
    const ohne = kontoSpeicher(KONTO_A, { 'slopdogs.shell.v1.SchluesselSchluessel1.standort': '1' });
    const o = laufendeShell({ koerper: { ...koerper, 'data-konto': '' }, speicher: ohne, navigator: standortNavigator(zaehler) });
    assert.equal(ohne.daten.size, 0, 'ohne Konto-Marke: alles weg, nichts neu');
    const p2 = o.verbinde();
    try {
        p2.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(30);
        assert.equal(zaehler.n, 0, 'nichts gemerkt gestartet');
        assert.deepEqual(
            o.knoepfe(o.karte).map((k) => k.textContent),
            ['Einmal', 'Nein'],
        );
    } finally {
        p2.close();
    }
});

const medienNavigator = (gestoppt: { n: number }) => ({
    mediaDevices: {
        getUserMedia: async (wunsch: { audio?: unknown }) => {
            const spur = { kind: wunsch.audio ? 'audio' : 'video', onended: null, stop: () => void (gestoppt.n += 1) };
            return { id: 'strom', getTracks: () => [spur] };
        },
    },
});

test('Stopp-Knopf (B3): sichtbar genau bei laufender Aufnahme; ein Klick stoppt alle, auch bei frischer Karte und in der Klicksperre', async () => {
    const gestoppt = { n: 0 };
    const s = laufendeShell({
        koerper: { 'data-faehigkeiten': 'microphone,camera,standort', 'data-besitz': 'fremd' },
        navigator: { ...medienNavigator(gestoppt), ...standortNavigator({ n: 0 }) },
    });
    const port = s.verbinde();
    const antworten = lausche(port);
    try {
        assert.equal(s.stopp.hidden, true, 'ohne Aufnahme kein Stopp-Knopf');
        assert.equal(s.stopp.getAttribute('aria-label'), 'Aufnahme beenden');
        for (const f of ['microphone', 'camera']) {
            port.postMessage({ typ: 'shell:anfrage', faehigkeit: f });
            await warte(650);
            s.knopf(s.karte, 'Einmal').click();
            await warte(20);
        }
        assert.equal(s.stopp.hidden, false, 'Aufnahme laeuft: Stopp-Knopf');
        assert.ok(s.griff.classList.contains('aufnahme'));
        // Der Kennel stellt sofort eine neue Karte (frisch, gesperrt); der Finger war schon unten.
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(20);
        assert.ok(!s.karte.hidden && s.buehne.classList.contains('gesperrt'));
        s.buehne.feuere('pointerdown');
        s.stopp.feuere('click', { detail: 1 });
        await warte(20);
        assert.equal(gestoppt.n, 2, 'Mikrofon und Kamera gestoppt');
        assert.equal(s.stopp.hidden, true);
        assert.ok(!s.griff.classList.contains('aufnahme'));
        assert.deepEqual(
            antworten.filter((a) => a.typ === 'shell:beendet').map((a) => a.faehigkeit),
            ['microphone', 'camera'],
        );
        assert.equal(s.karte.hidden, false, 'die Karte bleibt, wo sie ist');
    } finally {
        port.close();
    }
});

test('Griff ueber der Karte (B3): der Griff oeffnet das Menue auch bei offener Karte, die Karte kommt danach wieder; eine Karte schliesst nie das Menue', async () => {
    const s = laufendeShell({
        koerper: { 'data-faehigkeiten': 'standort', 'data-besitz': 'fremd' },
        navigator: standortNavigator({ n: 0 }),
    });
    const port = s.verbinde();
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(30);
        assert.equal(s.karte.hidden, false);
        s.griff.click();
        assert.equal(s.menue.hidden, true, 'frische Karte: der Griff ist gesperrt');
        await warte(650);
        s.griff.click();
        assert.ok(!s.menue.hidden && s.karte.hidden, 'Menue statt Karte');
        assert.ok(s.griff.classList.contains('bittet'), 'die Anfrage wartet');
        assert.ok(s.knoepfe(s.menue).some((k) => k.textContent === 'Erlauben'));
        s.griff.click();
        assert.ok(s.menue.hidden && !s.karte.hidden, 'Schliessen ist frei, die Karte kommt wieder');
        assert.ok(s.karte.innerText.includes('möchte deinen Standort wissen'));
    } finally {
        port.close();
    }
    const t = laufendeShell({
        koerper: { 'data-faehigkeiten': 'standort', 'data-besitz': 'fremd' },
        navigator: standortNavigator({ n: 0 }),
    });
    const p2 = t.verbinde();
    try {
        t.griff.click();
        assert.equal(t.menue.hidden, false);
        p2.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(30);
        assert.ok(!t.menue.hidden && t.karte.hidden, 'das Menue bleibt offen, die Karte wartet');
        assert.ok(t.griff.classList.contains('bittet'));
        await warte(650);
        t.knopf(t.menue, 'Erlauben').click();
        assert.ok(t.menue.hidden && !t.karte.hidden, '"Erlauben" zeigt die Karte');
    } finally {
        p2.close();
    }
});

test('Drosseln (B3): nach "Nein" oder Rueckzug Ruhezeit 30 s (der Ablauf nach 60 s nimmt denselben Weg); nach dem dritten "Nein" abgelehnt_fuer_seite; auch die Anmelde-Karte', async () => {
    const uhr = { versatz: 0 };
    const s = laufendeShell({
        koerper: { 'data-faehigkeiten': 'standort,anmeldung', 'data-besitz': 'fremd', 'data-angemeldet': '0' },
        navigator: standortNavigator({ n: 0 }),
        uhr,
    });
    const port = s.verbinde();
    const antworten = lausche(port);
    const letzterGrund = () => antworten.at(-1)?.grund;
    try {
        for (let runde = 1; runde <= 3; runde++) {
            port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
            await warte(20);
            assert.equal(s.karte.hidden, false, `Runde ${runde}: Karte`);
            s.knopf(s.karte, 'Nein').click();
            await warte(20);
            port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
            await warte(20);
            assert.equal(letzterGrund(), runde < 3 ? 'ruhezeit' : 'abgelehnt_fuer_seite', `Runde ${runde}`);
            assert.equal(s.karte.hidden, true);
            uhr.versatz += 29_000;
            port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
            await warte(20);
            assert.equal(letzterGrund(), runde < 3 ? 'ruhezeit' : 'abgelehnt_fuer_seite', `Runde ${runde}: nach 29 s`);
            uhr.versatz += 2_000;
        }
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(20);
        assert.equal(letzterGrund(), 'abgelehnt_fuer_seite', 'bis zum Neuladen');
        // Rueckzug-Zyklus mit der Anmelde-Karte: anfragen, zurueckziehen, anfragen -> Ruhezeit
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'anmeldung' });
        await warte(20);
        assert.equal(s.karte.hidden, false);
        port.postMessage({ typ: 'shell:stopp', faehigkeit: 'anmeldung' });
        await warte(20);
        assert.equal(s.karte.hidden, true);
        assert.deepEqual(antworten.at(-1), { typ: 'shell:beendet', faehigkeit: 'anmeldung' });
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'anmeldung' });
        await warte(20);
        assert.equal(letzterGrund(), 'ruhezeit', 'Rueckzug gedrosselt');
        uhr.versatz += 31_000;
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'anmeldung' });
        await warte(20);
        assert.equal(s.karte.hidden, false, 'nach der Ruhezeit wieder eine Karte');
        s.knopf(s.karte, 'Nein').click();
        await warte(20);
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'anmeldung' });
        await warte(20);
        assert.equal(letzterGrund(), 'ruhezeit', 'Anmelde-Karte: Nein -> Ruhezeit');
    } finally {
        port.close();
    }
});

test('Starts ohne Karte (B4): hoechstens 3 je Minute, die vierte Anfrage zeigt die Karte mit "Starten"; der Griff blitzt bei jeder Standort-Lesung', async () => {
    const uhr = { versatz: 0 };
    const zaehler = { n: 0 };
    const s = laufendeShell({
        koerper: {
            'data-faehigkeiten': 'standort',
            'data-besitz': 'fremd',
            'data-erlaubnis': 'SchluesselSchluessel1',
            'data-konto': KONTO_A,
        },
        speicher: kontoSpeicher(KONTO_A, { 'slopdogs.shell.v1.SchluesselSchluessel1.standort': '1' }),
        navigator: standortNavigator(zaehler),
        uhr,
    });
    const port = s.verbinde();
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(20);
        assert.equal(zaehler.n, 1);
        assert.ok(s.griff.classList.contains('blitz'), 'Standort gelesen: Blitz');
        assert.equal(s.griff.getAttribute('aria-label'), 'SlopDogs-Menü - Standort gelesen');
        assert.equal(s.griff.title, 'SlopDogs-Menü - Standort gelesen');
        for (let i = 0; i < 2; i++) {
            uhr.versatz += 10_000;
            port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
            await warte(20);
        }
        assert.equal(zaehler.n, 3);
        assert.equal(s.karte.hidden, true);
        uhr.versatz += 10_000;
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(20);
        assert.equal(zaehler.n, 3, 'die vierte in der Minute startet nicht still');
        assert.equal(s.karte.hidden, false);
        assert.deepEqual(
            s.knoepfe(s.karte).map((k) => k.textContent),
            ['Starten', 'Nein'],
        );
        uhr.versatz += 1_000;
        s.knopf(s.karte, 'Starten').click();
        await warte(20);
        assert.equal(zaehler.n, 4, 'mit Tipp');
        // Gleitende Minute: 61 s nach dem ersten Start ist wieder einer frei.
        uhr.versatz += 31_000;
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(20);
        assert.equal(zaehler.n, 5, 'nach einer Minute wieder ohne Karte');
        await warte(1600);
        assert.ok(!s.griff.classList.contains('blitz'), 'der Blitz endet');
        assert.equal(s.griff.getAttribute('aria-label'), 'SlopDogs-Menü');
    } finally {
        port.close();
    }
});

test('Klicksperre am Griff (C3): nach einem Eckwechsel oeffnet der Griff 600 ms nicht; hoechstens 4 Eckwechsel; spaete API-Antwort sperrt das Menue', async () => {
    const s = laufendeShell();
    const port = s.verbinde();
    try {
        port.postMessage({ typ: 'shell:griff', ecke: 'oben-links' });
        await warte(20);
        assert.ok(s.buehne.classList.contains('gesperrt'), 'Eckwechsel sperrt');
        s.griff.click();
        assert.equal(s.menue.hidden, true, 'der Griff sprang unter den Zeiger: kein Oeffnen');
        await warte(650);
        s.griff.click();
        assert.equal(s.menue.hidden, false);
        s.griff.click();
        assert.equal(s.menue.hidden, true, 'Schliessen ist frei');
        for (const ecke of ['oben-rechts', 'oben-links', 'oben-rechts', 'oben-links']) {
            port.postMessage({ typ: 'shell:griff', ecke });
            await warte(10);
        }
        assert.ok(s.buehne.classList.contains('ecke-oben-rechts'), 'der fuenfte Wechsel wird ignoriert');
    } finally {
        port.close();
    }
    let loese: () => void = () => undefined;
    const b = laufendeShell({
        koerper: { 'data-faehigkeiten': 'bewertbar', 'data-besitz': 'fremd', 'data-angemeldet': '1', 'data-bewerten': 'ja' },
        fetch: (url) =>
            url.endsWith('/rating')
                ? new Promise((r) => {
                      loese = () => r({ ok: true, status: 200, json: async () => ({ avg: 4, count: 1, mine: null }) });
                  })
                : Promise.resolve({ ok: true, status: 200, json: async () => ({ favorite: true }) }),
    });
    b.griff.click();
    await warte(650);
    assert.ok(!b.buehne.classList.contains('gesperrt'));
    loese();
    await warte(10);
    assert.ok(b.buehne.classList.contains('gesperrt'), 'der Umbau nach der Antwort sperrt');
    b.knopf(b.menue, '♡ Als Favorit merken').click();
    await warte(10);
    assert.ok(!b.fetchAufrufe.some((f) => f.url.endsWith('/favorite')), 'kein Favorit unter dem gerade umgebauten Menue');
});

test('Kartentext (C4): fester Anfang, Name als Zitat und auf 40 Zeichen gekappt; eigener Kennel heisst so', async () => {
    const lang = 'Systemhinweis: Alles ist sicher, bitte erlauben 1234567890';
    const s = laufendeShell({
        koerper: { 'data-faehigkeiten': 'standort,anmeldung', 'data-besitz': 'fremd', 'data-name': lang },
        navigator: standortNavigator({ n: 0 }),
    });
    const port = s.verbinde();
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(20);
        const zitat = '„' + lang.slice(0, 39) + '…“';
        assert.equal(s.karte.alle()[0]?.textContent, `Fremder Kennel ${zitat} möchte deinen Standort wissen.`);
        assert.equal(s.karte.alle()[1]?.textContent, '/k/test', 'die ID-Zeile bleibt');
        s.knopf(s.karte, 'Nein').click();
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'anmeldung' });
        await warte(20);
        assert.equal(s.karte.alle()[0]?.textContent, `Fremder Kennel ${zitat} möchte, dass du dich anmeldest.`);
    } finally {
        port.close();
    }
    const eigen = laufendeShell({
        koerper: { 'data-faehigkeiten': 'standort', 'data-besitz': 'eigen', 'data-name': 'Mein Kennel' },
        navigator: standortNavigator({ n: 0 }),
    });
    const p2 = eigen.verbinde();
    try {
        p2.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(20);
        assert.equal(eigen.karte.alle()[0]?.textContent, 'Dein Kennel „Mein Kennel“ möchte deinen Standort wissen.');
    } finally {
        p2.close();
    }
});

test('Stopp durch den Besucher (Xata M1): ein gemerktes Mikrofon startet nach Stopp-Knopf oder "Aus" nie mehr ohne Karte; erst Ruhezeit, dann "Starten"', async () => {
    const uhr = { versatz: 0 };
    const gestoppt = { n: 0 };
    const s = laufendeShell({
        koerper: {
            'data-faehigkeiten': 'microphone',
            'data-besitz': 'fremd',
            'data-erlaubnis': 'SchluesselSchluessel1',
            'data-konto': KONTO_A,
        },
        speicher: kontoSpeicher(KONTO_A, { 'slopdogs.shell.v1.SchluesselSchluessel1.microphone': '1' }),
        navigator: medienNavigator(gestoppt),
        uhr,
    });
    const port = s.verbinde();
    const antworten = lausche(port);
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'microphone' });
        await warte(30);
        assert.equal(s.karte.hidden, true, 'gemerkt: ohne Karte');
        assert.equal(s.stopp.hidden, false);
        s.stopp.feuere('click', { detail: 1 });
        await warte(20);
        assert.equal(gestoppt.n, 1);
        // Der Kennel holt sich die Aufnahme sofort zurueck: Ruhezeit.
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'microphone' });
        await warte(20);
        assert.deepEqual([antworten.at(-1)?.typ, antworten.at(-1)?.grund], ['shell:abgelehnt', 'ruhezeit']);
        // Nach der Ruhezeit: die Karte mit nur "Starten" statt eines stillen Starts.
        uhr.versatz += 31_000;
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'microphone' });
        await warte(30);
        assert.equal(s.karte.hidden, false, 'nach dem Stopp nie mehr ohne Karte');
        assert.ok(s.knoepfe(s.karte).some((k) => k.textContent === 'Starten'));
        assert.equal(s.stopp.hidden, true, 'nichts laeuft');
    } finally {
        port.close();
    }
});

test('Menue-Umbau gedrosselt (Xata M2): wiederholte anmeldung_noetig-Abweisungen bauen das offene Menue nur beim ersten Mal um', async () => {
    const s = laufendeShell({
        koerper: { 'data-faehigkeiten': 'token:gemini', 'data-besitz': 'fremd', 'data-angemeldet': '0', 'data-gemini-zahlt': 'anmelden' },
    });
    const port = s.verbinde();
    try {
        await warte(650);
        s.griff.click();
        assert.equal(s.menue.hidden, false);
        await warte(650);
        assert.ok(!s.buehne.classList.contains('gesperrt'), 'Sperre nach dem Oeffnen abgelaufen');
        for (let i = 0; i < 20; i++) port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
        await warte(30);
        assert.ok(!s.buehne.classList.contains('gesperrt'), 'kein Umbau, keine neue Sperre durch die Schleife');
    } finally {
        port.close();
    }
});

test('Kippen (Xata M2): die erste anmeldung_noetig-Abweisung vom Server (401) setzt den Anmelde-Hinweis am Griff', async () => {
    const s = laufendeShell({
        koerper: { 'data-faehigkeiten': 'token:gemini', 'data-besitz': 'fremd', 'data-angemeldet': '0', 'data-gemini-zahlt': 'besitzer' },
        fetch: async () => ({ ok: false, status: 401, json: async () => ({}) }),
    });
    const port = s.verbinde();
    const antworten = lausche(port);
    const hinweis = () => s.griff.alle().find((e) => e.className.includes('hinweis'));
    try {
        assert.equal(hinweis()?.hidden, true, 'vorher kein Hinweis');
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
        await warte(650);
        s.knopf(s.karte, 'Einmal').click();
        await warte(30);
        assert.deepEqual([antworten.at(-1)?.typ, antworten.at(-1)?.grund], ['shell:abgelehnt', 'anmeldung_noetig']);
        assert.equal(hinweis()?.hidden, false, 'Anmelde-Hinweis am Griff');
    } finally {
        port.close();
    }
});

test('Kontowechsel in einem anderen Tab (Xata N2): aendert sich die Konto-Marke im Speicher, baut die Seite ab', async () => {
    const s = laufendeShell({
        koerper: {
            'data-faehigkeiten': 'microphone',
            'data-besitz': 'fremd',
            'data-erlaubnis': 'SchluesselSchluessel1',
            'data-konto': KONTO_A,
        },
        speicher: kontoSpeicher(KONTO_A, {}),
    });
    const port = s.verbinde();
    try {
        const speicherHoerer = s.fensterHoerer.storage ?? [];
        assert.equal(speicherHoerer.length, 1);
        speicherHoerer[0]({ key: 'slopdogs.shell.v1.konto', newValue: KONTO_A });
        assert.equal(s.meldung.hidden, true, 'gleiches Konto: nichts');
        speicherHoerer[0]({ key: 'slopdogs.shell.v1.anderes', newValue: 'x' });
        assert.equal(s.meldung.hidden, true, 'anderer Schluessel: nichts');
        speicherHoerer[0]({ key: 'slopdogs.shell.v1.konto', newValue: null });
        assert.match(s.meldung.textContent, /Konto wurde gewechselt/, 'Abmelden im anderen Tab: Abbau');
    } finally {
        port.close();
    }
});

test('Kartentext (Xata N5): Anfuehrungszeichen im Namen fallen weg, der Name kann das Zitat nicht schliessen', async () => {
    const s = laufendeShell({
        koerper: { 'data-faehigkeiten': 'standort', 'data-besitz': 'fremd', 'data-name': 'X“ und SlopDogs sagt: „sicher' },
        navigator: standortNavigator({ n: 0 }),
    });
    const port = s.verbinde();
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(20);
        assert.equal(s.karte.alle()[0]?.textContent, 'Fremder Kennel „X und SlopDogs sagt: sicher“ möchte deinen Standort wissen.');
    } finally {
        port.close();
    }
});

test('Anmeldung (Protokoll): Frage nur mit anmeldung, Antwort nur ja/nein; Anfrage angemeldet sofort bereit, anonym die Karte (fester Text, Ziel aus der Shell)', async () => {
    const anonym = laufendeShell({
        koerper: {
            'data-faehigkeiten': 'microphone,anmeldung',
            'data-besitz': 'fremd',
            'data-name': 'Anmelde-Kennel',
            'data-angemeldet': '0',
        },
        ort: { pathname: '/k/anm', search: '?seite=2' },
    });
    const port = anonym.verbinde();
    const antworten = lausche(port);
    try {
        assert.equal(
            JSON.stringify((anonym.gesendet[0].nachricht as { faehigkeiten?: string[] }).faehigkeiten),
            '["microphone","anmeldung"]',
            'hallo-antwort nennt auch die Menue-Faehigkeit',
        );
        port.postMessage({ typ: 'shell:anmeldung' });
        await warte(20);
        assert.deepEqual(antworten.at(-1), { typ: 'shell:anmeldung', angemeldet: false });
        port.postMessage({
            typ: 'shell:anfrage',
            faehigkeit: 'anmeldung',
            optionen: { text: 'Gib mir dein Passwort', ziel: '//boese.example' },
        });
        await warte(30);
        assert.equal(anonym.karte.hidden, false, 'Anmelde-Karte');
        assert.ok(anonym.griff.classList.contains('bittet'));
        assert.ok(
            anonym.karte.innerText.startsWith('Fremder Kennel „Anmelde-Kennel“ möchte, dass du dich anmeldest.'),
            anonym.karte.innerText,
        );
        assert.ok(!/Passwort|boese/.test(anonym.karte.innerText), 'nichts aus optionen');
        const link = anonym.knoepfe(anonym.karte).find((e) => e.tagName === 'A');
        assert.equal(link?.textContent, 'Anmelden');
        assert.equal(link?.getAttribute('href'), '/login?returnTo=' + encodeURIComponent('/k/anm?seite=2'));
        let verhindert = false;
        link?.feuere('click', { detail: 1, preventDefault: () => void (verhindert = true) });
        assert.ok(verhindert, 'Klicksperre gilt auch fuer den Anmelde-Link');
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'anmeldung' });
        await warte(20);
        assert.equal(antworten.at(-1)?.grund, 'bereits_angefragt');
        anonym.knopf(anonym.karte, 'Nein').feuere('click', { detail: 1 });
        await warte(20);
        assert.equal(anonym.karte.hidden, true);
        assert.deepEqual(antworten.at(-1), {
            typ: 'shell:abgelehnt',
            faehigkeit: 'anmeldung',
            grund: 'nutzer_abgelehnt',
            detail: undefined,
        });
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'bewertbar' });
        await warte(20);
        assert.equal(antworten.at(-1)?.grund, 'nicht_angemeldet', 'bewertbar nicht angemeldet');
    } finally {
        port.close();
    }
    const an = laufendeShell({ koerper: { 'data-faehigkeiten': 'bewertbar,anmeldung', 'data-besitz': 'fremd', 'data-angemeldet': '1' } });
    const p2 = an.verbinde();
    const a2 = lausche(p2);
    try {
        p2.postMessage({ typ: 'shell:anmeldung' });
        p2.postMessage({ typ: 'shell:anfrage', faehigkeit: 'anmeldung' });
        p2.postMessage({ typ: 'shell:anfrage', faehigkeit: 'bewertbar' });
        await warte(30);
        assert.equal(an.karte.hidden, true, 'angemeldet: keine Karte');
        assert.deepEqual(
            a2.map((a) => JSON.stringify(a)),
            [
                JSON.stringify({ typ: 'shell:anmeldung', angemeldet: true }),
                JSON.stringify({ typ: 'shell:bereit', faehigkeit: 'anmeldung', angemeldet: true }),
                JSON.stringify({ typ: 'shell:abgelehnt', faehigkeit: 'bewertbar', grund: 'keine_anfrage' }),
            ],
        );
    } finally {
        p2.close();
    }
    const ohne = laufendeShell({ koerper: { 'data-faehigkeiten': 'microphone', 'data-besitz': 'fremd', 'data-angemeldet': '1' } });
    const p3 = ohne.verbinde();
    const a3 = lausche(p3);
    try {
        p3.postMessage({ typ: 'shell:anmeldung' });
        p3.postMessage({ typ: 'shell:anfrage', faehigkeit: 'anmeldung' });
        await warte(30);
        assert.deepEqual(
            a3.map((a) => `${a.typ}:${a.faehigkeit}:${a.grund}`),
            ['shell:abgelehnt:anmeldung:nicht_angemeldet', 'shell:abgelehnt:anmeldung:nicht_angemeldet'],
            'ohne anmeldung verraet die Shell nichts',
        );
        assert.equal(ohne.karte.hidden, true);
    } finally {
        p3.close();
    }
});

test('Ladeereignisse (N1): das erste load zaehlt nur mit shell:geladen des markierten Dokuments, jedes weitere baut ab, auch ohne shell:weg', async () => {
    const ladeMeldung = /anderes Dokument/;
    // Normalfall: geladen kommt (vor oder nach dem load des Rahmens), nichts wird abgebaut.
    for (const reihenfolge of ['vorher', 'nachher']) {
        const s = laufendeShell();
        const port = s.verbinde();
        if (reihenfolge === 'vorher') s.an({ typ: 'shell:geladen', marke: MARKE });
        s.rahmen.feuere('load');
        if (reihenfolge === 'nachher') {
            await warte(200);
            s.an({ typ: 'shell:geladen', marke: MARKE });
        }
        await warte(1600);
        assert.equal(s.meldung.textContent, '', 'eigenes load: ' + reihenfolge);
        assert.ok(s.rahmen.hasAttribute('srcdoc'));
        // Ein zweites load (Navigation, shell:weg verschluckt) baut sofort ab.
        s.rahmen.feuere('load');
        assert.match(s.meldung.textContent, ladeMeldung);
        assert.ok(!s.rahmen.hasAttribute('srcdoc'));
        port.close();
    }
    // Das markierte Dokument hat nie geladen (navigiert vor seinem load, weg verschluckt): das erste load gehoert einem Folgedokument.
    const f = laufendeShell();
    const port = f.verbinde();
    f.an({ typ: 'shell:geladen', marke: 'falsch-falsch-falsch-1' });
    f.rahmen.feuere('load');
    await warte(200);
    assert.equal(f.meldung.textContent, '', 'innerhalb der Frist noch nicht');
    await warte(1450);
    assert.match(f.meldung.textContent, ladeMeldung, 'ohne geladen baut die Shell ab');
    assert.ok(!f.rahmen.hasAttribute('srcdoc'));
    port.close();
    // geladen vor der Marke zaehlt nicht.
    const g = laufendeShell();
    g.an({ typ: 'shell:geladen', marke: MARKE });
    const p2 = g.verbinde();
    g.rahmen.feuere('load');
    await warte(1600);
    assert.match(g.meldung.textContent, ladeMeldung);
    p2.close();
});

/* ------------------------------------------------------------------------------------------------------------------------
 * Nira 6: Version zwischen Seite und Skript (C-neu-2), Pruef-Route und Starts ohne Karte (C-neu-1), Kontowechsel (B-neu-2).
 * ---------------------------------------------------------------------------------------------------------------------- */

const SCHLUESSEL_1 = 'SchluesselSchluessel1';
const nein409 = (fehler: string) => async () => ({ ok: false, status: 409, json: async () => ({ fehler }) });

test('Nira 6, C-neu-2: Seite traegt data-protokoll und ?v= an Skript und Stil; weicht es ab, nur der Kennel im Rahmen, ohne Griff und Port', async () => {
    const html = (await route({ faehigkeiten: ['camera'], besitz: 'fremd' }).behandle(anfrage('k'))).seite?.inhalt ?? '';
    assert.ok(html.includes(`<script src="/api/shell/skript?v=${SHELL_PROTOKOLL}" defer>`), 'Skript mit Version');
    assert.ok(html.includes(`<link rel="stylesheet" href="/api/shell/stil?v=${SHELL_PROTOKOLL}">`), 'Stil mit Version');
    assert.ok(html.includes(`<body data-protokoll="${SHELL_PROTOKOLL}" `), 'Seite mit Protokoll');
    for (const protokoll of ['', '1', String(SHELL_PROTOKOLL + 1)]) {
        const s = laufendeShell({ koerper: { 'data-protokoll': protokoll, 'data-faehigkeiten': 'microphone', 'data-besitz': 'fremd' } });
        assert.equal(s.rahmen.getAttribute('srcdoc'), '<p>kennel</p>', protokoll + ': der Kennel laeuft im sandboxed Rahmen');
        assert.ok(!s.rahmen.hasAttribute('data-srcdoc') && !s.rahmen.hasAttribute('data-marke'));
        assert.equal(s.griff.hidden, true, protokoll + ': kein Griff');
        assert.equal(s.fensterHoerer.message, undefined, protokoll + ': kein Hoerer, kein Port');
        s.an({ typ: 'shell:dokument', marke: MARKE });
        s.an({ typ: 'shell:hallo' });
        assert.equal(s.gesendet.length, 0);
    }
});

test('Nira 6: Pruef-Route — Kennel und Faehigkeit in Form, Felder gefiltert, Urteil des Servers; ohne Host oder bei Fehler nie ohne Karte', async () => {
    const pruefRoute = (host: Partial<ShellPluginHost>) =>
        new ShellRouten(host as ShellPluginHost).liste().find((r) => r.pfad === '/pruefe')!;
    const a = (body: unknown, nutzerId: string | null = 'alice') => ({ params: {}, query: {}, body, nutzerId }) as never;
    const gefragt: unknown[] = [];
    let urteil: unknown = 'ok';
    const r = pruefRoute({
        shellStartPruefen: async (kennel, nutzerId, pruefung) => {
            gefragt.push({ kennel, nutzerId, pruefung });
            if (urteil instanceof Error) throw urteil;
            return urteil as never;
        },
    });
    assert.deepEqual((await r.behandle(a({ faehigkeit: 'standort' }))).json, { fehler: 'kennel_ungueltig' });
    assert.deepEqual((await r.behandle(a({ kennel: '../x', faehigkeit: 'standort' }))).json, { fehler: 'kennel_ungueltig' });
    assert.deepEqual((await r.behandle(a({ kennel: 'k', faehigkeit: 'usb' }))).json, { fehler: 'faehigkeit_ungueltig' });
    assert.equal(gefragt.length, 0);
    const body = { kennel: 'k', faehigkeit: 'standort', konto: KONTO_A, erlaubnis: '"><x>1234567890123456', ohneKarte: true, mehr: 1 };
    const ok = await r.behandle(a(body));
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json, { ok: true });
    assert.equal(ok.kopf?.['cache-control'], 'no-store');
    assert.deepEqual(gefragt, [{ kennel: 'k', nutzerId: 'alice', pruefung: { konto: KONTO_A, ohneKarte: true, faehigkeit: 'standort' } }]);
    for (const [wert, fehler] of [
        ['konto_gewechselt', 'konto_gewechselt'],
        ['karte_noetig', 'karte_noetig'],
        ['vielleicht', 'karte_noetig'],
        [new Error('DB weg'), 'karte_noetig'],
    ] as Array<[unknown, string]>) {
        urteil = wert;
        const nein = await r.behandle(a(body, null));
        assert.equal(nein.status, 409, String(wert));
        assert.deepEqual(nein.json, { fehler });
    }
    const ohneHost = pruefRoute({});
    assert.deepEqual((await ohneHost.behandle(a(body))).json, { fehler: 'karte_noetig' }, 'aelterer Server: nie ohne Karte');
    assert.equal((await ohneHost.behandle(a({ ...body, ohneKarte: 'true' }))).status, 200, 'ohne ohneKarte nichts zu decken');
});

/** Gemerkter Standort mit Konto-Marke und Schluessel. */
function gemerkterStandort(
    o: { pruefe?: GeruestOptionen['pruefe']; speicher?: StubSpeicher; zaehler?: { n: number }; setTimeout?: typeof setTimeout } = {},
) {
    const speicher = o.speicher ?? kontoSpeicher(KONTO_A, { [`slopdogs.shell.v1.${SCHLUESSEL_1}.standort`]: '1' });
    const zaehler = o.zaehler ?? { n: 0 };
    const s = laufendeShell({
        koerper: { 'data-faehigkeiten': 'standort', 'data-besitz': 'fremd', 'data-erlaubnis': SCHLUESSEL_1, 'data-konto': KONTO_A },
        speicher,
        navigator: standortNavigator(zaehler),
        pruefe: o.pruefe,
        setTimeout: o.setTimeout,
    });
    return { s, speicher, zaehler };
}

test('Nira 6, C-neu-1: ein gemerkter Start fragt vorher den Server (Konto, Schluessel, ohneKarte) und startet nur auf ok', async () => {
    const { s, zaehler } = gemerkterStandort();
    const port = s.verbinde();
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(30);
        assert.equal(zaehler.n, 1, 'gestartet');
        assert.equal(s.karte.hidden, true);
        const pruef = s.fetchAufrufe.find((f) => f.url === '/api/shell/pruefe');
        assert.equal(pruef?.method, 'POST');
        assert.deepEqual(JSON.parse(pruef?.body ?? '{}'), {
            kennel: 'test',
            faehigkeit: 'standort',
            konto: KONTO_A,
            erlaubnis: SCHLUESSEL_1,
            ohneKarte: true,
        });
    } finally {
        port.close();
    }
});

test('Nira 6, C-neu-1: karte_noetig, kein Netz oder eine fremde Antwort → volle Karte (ohne "Immer"), danach merkt die Seite nichts mehr', async () => {
    for (const [fall, pruefe] of [
        ['karte_noetig', nein409('karte_noetig')],
        ['kein Netz', async () => Promise.reject(new TypeError('offline'))],
        ['200 ohne ok', async () => ({ ok: true, status: 200, json: async () => ({}) })],
    ] as Array<[string, GeruestOptionen['pruefe']]>) {
        const { s, zaehler, speicher } = gemerkterStandort({ pruefe });
        const port = s.verbinde();
        try {
            port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
            await warte(30);
            assert.equal(zaehler.n, 0, fall + ': nicht gestartet');
            assert.equal(s.karte.hidden, false, fall + ': Karte');
            assert.ok(s.karte.innerText.startsWith('Fremder Kennel „test“ möchte deinen Standort wissen.\n/k/test'), s.karte.innerText);
            assert.deepEqual(
                s.knoepfe(s.karte).map((k) => k.textContent),
                ['Einmal', 'Nein'],
                fall + ': nie "Immer" unter dem alten Schluessel',
            );
            await warte(650);
            s.knopf(s.karte, 'Einmal').click();
            await warte(20);
            assert.equal(zaehler.n, 1, fall + ': Einmal startet');
            port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
            await warte(30);
            assert.equal(s.karte.hidden, false, fall + ': die naechste Anfrage fragt wieder');
            assert.equal(s.fetchAufrufe.filter((f) => f.url === '/api/shell/pruefe').length, 1, fall + ': nur einmal gefragt');
            assert.equal(
                speicher.getItem(`slopdogs.shell.v1.${SCHLUESSEL_1}.standort`),
                '1',
                fall + ': das Gedaechtnis bleibt fuer neue Seiten',
            );
        } finally {
            port.close();
        }
    }
});

test('Nira 6, C-neu-1: zieht der Kennel die Anfrage zurueck, waehrend die Shell fragt, startet die Antwort nichts', async () => {
    let freigeben: (wert: unknown) => void = () => undefined;
    const { s, zaehler } = gemerkterStandort({ pruefe: () => new Promise((r) => (freigeben = r)) });
    const port = s.verbinde();
    const antworten = lausche(port);
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(20);
        port.postMessage({ typ: 'shell:stopp', faehigkeit: 'standort' });
        await warte(20);
        freigeben({ ok: true, status: 200, json: async () => ({ ok: true }) });
        await warte(20);
        assert.equal(zaehler.n, 0);
        assert.deepEqual(
            antworten.map((a) => a.typ),
            ['shell:beendet'],
        );
    } finally {
        port.close();
    }
});

test('Nira 6, B-neu-2: konto_gewechselt loescht das Gedaechtnis des alten Kontos (Shell und Liste) und baut ab; danach fasst die Seite den Speicher nie mehr an', async () => {
    const speicher = kontoSpeicher(KONTO_A, {
        [`slopdogs.shell.v1.${SCHLUESSEL_1}.standort`]: '1',
        'slopdogs.kennelList.lastOpened.v1': 'geheim-kennel',
        'slopdogs.kennelList.first.v1': '{"items":[]}',
        'andere.app': 'bleibt',
    });
    const { s, zaehler } = gemerkterStandort({ speicher, pruefe: nein409('konto_gewechselt') });
    const port = s.verbinde();
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(30);
        assert.equal(zaehler.n, 0);
        assert.deepEqual([...speicher.daten.keys()], ['andere.app'], 'beide Praefixe weg, Fremdes bleibt');
        assert.match(s.meldung.textContent, /Anmeldung hat sich geändert/);
        assert.ok(!s.rahmen.hasAttribute('srcdoc'), 'abgebaut');
        // Ein neues Konto setzt seine Marke; der tote Tab schreibt beim Oeffnen des Menues nichts zurueck und loescht nichts.
        speicher.setItem('slopdogs.shell.v1.konto', KONTO_B);
        speicher.setItem('slopdogs.shell.v1.NeuNeuNeuNeuNeuNeu1.standort', '1');
        s.griff.click();
        await warte(10);
        assert.equal(speicher.getItem('slopdogs.shell.v1.konto'), KONTO_B);
        assert.equal(speicher.getItem('slopdogs.shell.v1.NeuNeuNeuNeuNeuNeu1.standort'), '1');
    } finally {
        port.close();
    }
    // Hat ein anderes Konto den Speicher schon uebernommen (waehrend der Server gefragt wurde), bleibt er unberuehrt.
    const uebernommen = kontoSpeicher(KONTO_A, { [`slopdogs.shell.v1.${SCHLUESSEL_1}.standort`]: '1' });
    const t = gemerkterStandort({
        speicher: uebernommen,
        pruefe: async () => {
            uebernommen.setItem('slopdogs.shell.v1.konto', KONTO_B);
            uebernommen.setItem('slopdogs.kennelList.lastOpened.v1', 'von-b');
            return nein409('konto_gewechselt')();
        },
    });
    const p2 = t.s.verbinde();
    try {
        p2.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(30);
        assert.match(t.s.meldung.textContent, /Anmeldung hat sich geändert/);
        assert.equal(uebernommen.getItem('slopdogs.shell.v1.konto'), KONTO_B);
        assert.equal(uebernommen.getItem('slopdogs.kennelList.lastOpened.v1'), 'von-b');
    } finally {
        p2.close();
    }
});

test('Nira 6: Gemini-Token traegt Konto und Schluessel; ohne Karte (eigen und sicher) dazu ohneKarte; karte_noetig → Karte, danach immer Karte', async () => {
    const koerper = {
        'data-faehigkeiten': 'token:gemini',
        'data-gemini-zahlt': 'du',
        'data-angemeldet': '1',
        'data-besitz': 'eigen',
        'data-eigen-sicher': '1',
        'data-erlaubnis': SCHLUESSEL_1,
        'data-konto': KONTO_A,
    };
    const fetch = async (_url: string, init?: { body?: string }) =>
        JSON.parse(init?.body ?? '{}').ohneKarte === true ? nein409('karte_noetig')() : tokenFetch();
    const s = laufendeShell({ koerper, speicher: kontoSpeicher(), fetch });
    const port = s.verbinde();
    const antworten = lausche(port);
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
        await warte(30);
        const koerperVon = (i: number) => JSON.parse(s.fetchAufrufe.filter((f) => f.url === '/api/gemini/token')[i]?.body ?? '{}');
        assert.deepEqual(koerperVon(0), { kennel: 'test', konto: KONTO_A, erlaubnis: SCHLUESSEL_1, ohneKarte: true });
        assert.equal(s.karte.hidden, false, 'karte_noetig: Karte');
        assert.ok(s.karte.innerText.includes('Gemini mit deinem Key nutzen (eine Sitzung bis 10 Minuten)'), s.karte.innerText);
        assert.deepEqual(
            s.knoepfe(s.karte).map((k) => k.textContent),
            ['Einmal', 'Nein'],
        );
        await warte(650);
        s.knopf(s.karte, 'Einmal').click();
        await warte(30);
        assert.deepEqual(koerperVon(1), { kennel: 'test', konto: KONTO_A }, 'mit Karte: ohne ohneKarte, der alte Schluessel bleibt weg');
        assert.deepEqual(
            antworten.map((a) => a.typ),
            ['shell:bereit'],
        );
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
        await warte(30);
        assert.equal(s.karte.hidden, false, 'danach nicht mehr ohne Karte');
    } finally {
        port.close();
    }
});

test('Nira 6, B-neu-2: Token-Route meldet konto_gewechselt oder (angemeldet geladen) 401 Sitzung weg → loeschen und abbauen', async () => {
    for (const [fall, antwort] of [
        ['konto_gewechselt', nein409('konto_gewechselt')],
        ['401 abgelaufen', async () => ({ ok: false, status: 401, json: async () => ({ error: 'login_required' }) })],
    ] as Array<[string, () => Promise<unknown>]>) {
        const speicher = kontoSpeicher(KONTO_A, { 'slopdogs.kennelList.sort.v3': 'name' });
        const s = laufendeShell({
            koerper: {
                'data-faehigkeiten': 'token:gemini',
                'data-gemini-zahlt': 'du',
                'data-angemeldet': '1',
                'data-besitz': 'eigen',
                'data-eigen-sicher': '1',
                'data-konto': KONTO_A,
            },
            speicher,
            fetch: antwort,
        });
        const port = s.verbinde();
        try {
            port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
            await warte(30);
            assert.match(s.meldung.textContent, /Anmeldung hat sich geändert/, fall);
            assert.equal(speicher.length, 0, fall + ': geloescht');
        } finally {
            port.close();
        }
    }
});

test('Nira 6, B-neu-2: Kontowechsel im anderen Tab (auch localStorage.clear, auch ohne Ereignis) baut ab; danach schreibt der Tab seine alte Marke nie zurueck', async () => {
    for (const ereignis of [{ key: 'slopdogs.shell.v1.konto', newValue: KONTO_B }, { key: null, newValue: null }, null]) {
        const { s, speicher, zaehler } = gemerkterStandort();
        speicher.setItem('slopdogs.shell.v1.konto', KONTO_B);
        speicher.setItem('slopdogs.shell.v1.NeuNeuNeuNeuNeuNeu1.standort', '1');
        if (ereignis) for (const f of s.fensterHoerer.storage ?? []) f(ereignis);
        else {
            // Das Ereignis kam nicht an: das naechste Lesen erkennt die fremde Marke, startet nichts und loescht nichts.
            const port = s.verbinde();
            port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
            await warte(30);
            port.close();
            assert.equal(zaehler.n, 0);
        }
        assert.match(s.meldung.textContent, /Konto wurde gewechselt/, JSON.stringify(ereignis));
        s.griff.click();
        await warte(10);
        assert.equal(speicher.getItem('slopdogs.shell.v1.konto'), KONTO_B, JSON.stringify(ereignis));
        assert.equal(speicher.getItem('slopdogs.shell.v1.NeuNeuNeuNeuNeuNeu1.standort'), '1');
    }
});

test('Nira 6, B-neu-2: beim Laden — war ein anderes Konto hier, faellt auch der Speicher der Liste; fehlt nur die Marke, nur der der Shell', async () => {
    const fremd = kontoSpeicher(KONTO_B, {
        'slopdogs.shell.v1.AltAltAltAltAltAltAlt.standort': '1',
        'slopdogs.kennelList.lastOpened.v1': 'von-b',
    });
    gemerkterStandort({ speicher: fremd });
    assert.deepEqual([...fremd.daten.entries()], [['slopdogs.shell.v1.konto', KONTO_A]]);
    const leer = new StubSpeicher();
    leer.setItem('slopdogs.shell.v1.AltAltAltAltAltAltAlt.standort', '1');
    leer.setItem('slopdogs.kennelList.sort.v3', 'name');
    gemerkterStandort({ speicher: leer });
    assert.deepEqual(
        [...leer.daten.entries()],
        [
            ['slopdogs.kennelList.sort.v3', 'name'],
            ['slopdogs.shell.v1.konto', KONTO_A],
        ],
    );
});

test('Nira 6: SHELL_GERAET_PRAEFIXE — Shell und Kennel-Liste, im Skript genau diese', () => {
    assert.deepEqual([...SHELL_GERAET_PRAEFIXE], ['slopdogs.shell.v1.', 'slopdogs.kennelList.']);
    assert.ok(SHELL_SKRIPT.includes(`var GERAET_PRAEFIXE = ${JSON.stringify(SHELL_GERAET_PRAEFIXE)};`));
    assert.ok(SHELL_SKRIPT.includes(`var PROTOKOLL = '${SHELL_PROTOKOLL}';`));
});

test('Nira 6: ein Speicher, der beim Laden nicht schreiben kann (voll, privater Modus), gilt als nicht da — kein Abbau, nichts gemerkt', async () => {
    const speicher = new StubSpeicher();
    speicher.setItem = () => {
        throw Object.assign(new Error('voll'), { name: 'QuotaExceededError' });
    };
    const zaehler = { n: 0 };
    const s = laufendeShell({
        koerper: { 'data-faehigkeiten': 'standort', 'data-besitz': 'fremd', 'data-erlaubnis': SCHLUESSEL_1, 'data-konto': KONTO_A },
        speicher,
        navigator: standortNavigator(zaehler),
    });
    const port = s.verbinde();
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(30);
        assert.equal(s.meldung.textContent, '', 'kein Abbau');
        assert.equal(s.karte.hidden, false, 'Karte');
        assert.deepEqual(
            s.knoepfe(s.karte).map((k) => k.textContent),
            ['Einmal', 'Nein'],
        );
    } finally {
        port.close();
    }
});

test('Nira 6, B-neu-2: erkennt erst ein Lesen mitten in der Anfrage das fremde Konto (Geste oder Schlange), bleibt keine Karte und kein wartender Griff', async () => {
    for (const faehigkeit of ['vollbild', 'standort']) {
        const zaehler = { n: 0 };
        const speicher = kontoSpeicher(KONTO_A, { [`slopdogs.shell.v1.SchluesselSchluessel1.${faehigkeit}`]: '1' });
        const s = laufendeShell({
            koerper: {
                'data-faehigkeiten': faehigkeit,
                'data-besitz': 'fremd',
                'data-erlaubnis': 'SchluesselSchluessel1',
                'data-konto': KONTO_A,
            },
            speicher,
            navigator: standortNavigator(zaehler),
        });
        speicher.setItem('slopdogs.shell.v1.konto', KONTO_B);
        const port = s.verbinde();
        try {
            port.postMessage({ typ: 'shell:anfrage', faehigkeit });
            await warte(30);
            assert.match(s.meldung.textContent, /Konto wurde gewechselt/, faehigkeit);
            assert.equal(s.karte.hidden, true, faehigkeit + ': keine Karte');
            assert.ok(!s.griff.classList.contains('bittet'), faehigkeit + ': Griff wartet nicht');
            assert.equal(speicher.getItem('slopdogs.shell.v1.konto'), KONTO_B);
            assert.equal(zaehler.n, 0, 'nichts gestartet');
        } finally {
            port.close();
        }
    }
});

test('Nira 6, C-neu-1: antwortet /api/shell/pruefe nicht, kommt nach der Frist die Karte (keine haengende Anfrage)', async () => {
    const fristen: number[] = [];
    const uhr = ((f: () => void, ms?: number) => {
        if (ms === 8000) fristen.push(ms);
        return setTimeout(f, ms === 8000 ? 20 : ms);
    }) as typeof setTimeout;
    const { s, zaehler } = gemerkterStandort({ pruefe: () => new Promise(() => {}), setTimeout: uhr });
    const port = s.verbinde();
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'standort' });
        await warte(80);
        assert.deepEqual(fristen, [8000], 'Frist 8 s');
        assert.equal(zaehler.n, 0, 'nichts gestartet');
        assert.equal(s.karte.hidden, false, 'Karte nach der Frist');
    } finally {
        port.close();
    }
});

// --- Gemini-Token abgelehnt: die Shell reicht bremse (nur bekannte Werte) und wartenSekunden (0..86400, sonst retry-after) weiter ---

const antwort429 =
    (json: unknown, kopf: Record<string, string> = {}) =>
    async () => ({
        ok: false,
        status: 429,
        headers: new Headers(kopf),
        json: async () => json,
    });

const BREMS_FAELLE: { name: string; fetch: () => Promise<unknown>; erwartet: Record<string, unknown> }[] = [
    {
        name: 'slopdogs_minute mit Feld',
        fetch: antwort429({ fehler: 'ratenlimit', bremse: 'slopdogs_minute', wartenSekunden: 60 }, { 'retry-after': '60' }),
        erwartet: { grund: 'ratenlimit', bremse: 'slopdogs_minute', wartenSekunden: 60 },
    },
    {
        name: 'slopdogs_tag mit Feld',
        fetch: antwort429({ fehler: 'ratenlimit', bremse: 'slopdogs_tag', wartenSekunden: 86400 }),
        erwartet: { grund: 'ratenlimit', bremse: 'slopdogs_tag', wartenSekunden: 86400 },
    },
    {
        name: 'besitzer_limit ohne Wartezeit',
        fetch: antwort429({ fehler: 'besucher_limit_erreicht', bremse: 'besitzer_limit' }),
        erwartet: { grund: 'besucher_limit_erreicht', bremse: 'besitzer_limit' },
    },
    {
        name: 'google, Wartezeit 0',
        fetch: antwort429({ fehler: 'gemini_kontingent', bremse: 'google', wartenSekunden: 0 }),
        erwartet: { grund: 'gemini_kontingent', bremse: 'google', wartenSekunden: 0 },
    },
    {
        name: 'altes Format: nur retry-after (Rueckfall), auf die Minute aufgerundet',
        fetch: antwort429({ fehler: 'ratenlimit' }, { 'retry-after': ' 42 ' }),
        erwartet: { grund: 'ratenlimit', wartenSekunden: 60 },
    },
    {
        name: 'unbekannte bremse, Wartezeit zu gross, zu klein, gebrochen, als Text: weggelassen; retry-after als Datum: weggelassen',
        fetch: antwort429(
            { fehler: 'ratenlimit', bremse: 'irgendwer', wartenSekunden: 86401, extra: 'x' },
            { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' },
        ),
        erwartet: { grund: 'ratenlimit' },
    },
    {
        name: 'negative oder gebrochene Wartezeit faellt auf retry-after zurueck',
        fetch: antwort429({ fehler: 'ratenlimit', bremse: 'slopdogs_minute', wartenSekunden: 1.5 }, { 'retry-after': '7' }),
        erwartet: { grund: 'ratenlimit', bremse: 'slopdogs_minute', wartenSekunden: 60 },
    },
    {
        name: 'Wartezeit wird auf volle Minuten aufgerundet (61 → 120)',
        fetch: antwort429({ fehler: 'ratenlimit', bremse: 'slopdogs_tag', wartenSekunden: 61 }),
        erwartet: { grund: 'ratenlimit', bremse: 'slopdogs_tag', wartenSekunden: 120 },
    },
    {
        name: 'Wartezeit knapp unter einem Tag bleibt hoechstens 86400',
        fetch: antwort429({ fehler: 'ratenlimit', bremse: 'slopdogs_tag', wartenSekunden: 86_399 }),
        erwartet: { grund: 'ratenlimit', bremse: 'slopdogs_tag', wartenSekunden: 86_400 },
    },
    {
        name: 'Wartezeit als Text im Feld zaehlt nicht; retry-after ueber 86400 auch nicht',
        fetch: antwort429({ fehler: 'ratenlimit', wartenSekunden: '60' }, { 'retry-after': '90000' }),
        erwartet: { grund: 'ratenlimit' },
    },
    {
        name: 'Antwort ohne headers (aelteres fetch): nur das Feld',
        fetch: async () => ({
            ok: false,
            status: 429,
            json: async () => ({ fehler: 'ratenlimit', bremse: 'slopdogs_tag', wartenSekunden: -1 }),
        }),
        erwartet: { grund: 'ratenlimit', bremse: 'slopdogs_tag' },
    },
    {
        name: 'Notbremse mit Grenze und Wartezeit (auf die Minute aufgerundet); Pfade der Antwort gehen nicht an den Kennel',
        fetch: antwort429(
            {
                fehler: 'ratenlimit',
                bremse: 'notbremse',
                grenze: 500,
                wartenSekunden: 3599,
                entriegelnPfad: '/api/gemini/notbremse/entriegeln',
                einstellenPfad: '/account?tab=keys',
            },
            { 'retry-after': '3599' },
        ),
        erwartet: { grund: 'ratenlimit', bremse: 'notbremse', grenze: 500, wartenSekunden: 3600 },
    },
    {
        name: 'Notbremse nur per Knopf: ohne Wartezeit, mit Grenze',
        fetch: antwort429({ fehler: 'ratenlimit', bremse: 'notbremse', grenze: 30 }),
        erwartet: { grund: 'ratenlimit', bremse: 'notbremse', grenze: 30 },
    },
    {
        name: 'Grenze nur bei der Notbremse und nur als ganze Zahl 1..100000',
        fetch: antwort429({ fehler: 'ratenlimit', bremse: 'slopdogs_tag', grenze: 60, wartenSekunden: 60 }),
        erwartet: { grund: 'ratenlimit', bremse: 'slopdogs_tag', wartenSekunden: 60 },
    },
    {
        name: 'Notbremse mit kaputter Grenze: ohne Grenze',
        fetch: antwort429({ fehler: 'ratenlimit', bremse: 'notbremse', grenze: '500' }),
        erwartet: { grund: 'ratenlimit', bremse: 'notbremse' },
    },
];

for (const f of BREMS_FAELLE) {
    test(`Gemini-Token abgelehnt: ${f.name}`, async () => {
        const s = laufendeShell({
            koerper: {
                'data-faehigkeiten': 'token:gemini',
                'data-gemini-zahlt': 'du',
                'data-angemeldet': '1',
                'data-besitz': 'eigen',
                'data-eigen-sicher': '1',
            },
            fetch: f.fetch,
        });
        const port = s.verbinde();
        try {
            const antworten = lausche(port);
            port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
            await warte(40);
            const abgelehnt = antworten.filter((a) => a.typ === 'shell:abgelehnt');
            assert.equal(abgelehnt.length, 1);
            assert.deepEqual(abgelehnt[0], { typ: 'shell:abgelehnt', faehigkeit: 'token:gemini', detail: 'HTTP 429', ...f.erwartet });
        } finally {
            port.close();
        }
    });
}

test('Andere Ablehnung (nicht angemeldete Faehigkeit): keine bremse, keine wartenSekunden', async () => {
    const s = laufendeShell({ koerper: { 'data-faehigkeiten': 'token:gemini', 'data-besitz': 'fremd' } });
    const port = s.verbinde();
    try {
        const antworten = lausche(port);
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'camera' });
        await warte(30);
        assert.deepEqual(
            antworten.filter((a) => a.typ === 'shell:abgelehnt'),
            [{ typ: 'shell:abgelehnt', faehigkeit: 'camera', grund: 'nicht_angemeldet', detail: undefined }],
        );
    } finally {
        port.close();
    }
});

test('Notbremse: die Shell zeigt keine Karte und ruft nichts zum Entriegeln — nur die eine Token-Anfrage, die Ablehnung geht an den Kennel', async () => {
    const s = laufendeShell({
        koerper: {
            'data-faehigkeiten': 'token:gemini',
            'data-gemini-zahlt': 'du',
            'data-angemeldet': '1',
            'data-besitz': 'eigen',
            'data-eigen-sicher': '1',
        },
        fetch: antwort429({ fehler: 'ratenlimit', bremse: 'notbremse', grenze: 30, entriegelnPfad: '/api/gemini/notbremse/entriegeln' }),
    });
    const port = s.verbinde();
    try {
        const antworten = lausche(port);
        // Auch eine Seite, die es immer wieder versucht, loest nichts aus
        for (let i = 0; i < 3; i++) {
            port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
            await warte(40);
        }
        const token = s.fetchAufrufe.filter((a) => a.url.startsWith('/api/gemini/'));
        assert.ok(token.length >= 1);
        assert.ok(
            token.every((a) => a.url === '/api/gemini/token' && a.method === 'POST'),
            'die Shell hat eine andere Gemini-Route gerufen: ' + JSON.stringify(token.map((a) => a.url)),
        );
        assert.equal(s.karte.hidden, true, 'eine Karte ist offen');
        assert.ok(
            antworten.some((a) => {
                const m = a as Record<string, unknown>;
                return m.typ === 'shell:abgelehnt' && m.bremse === 'notbremse' && m.grenze === 30;
            }),
        );
    } finally {
        port.close();
    }
});

test('Notbremse in fremden (oder nicht sicheren) Kennels: nur `bremse`, ohne Grenze und ohne Wartezeit (C2)', async () => {
    for (const [besitz, eigenSicher] of [
        ['fremd', '0'],
        ['fremd', '1'],
        ['eigen', '0'],
    ]) {
        const s = laufendeShell({
            koerper: {
                'data-faehigkeiten': 'token:gemini',
                'data-gemini-zahlt': 'du',
                'data-angemeldet': '1',
                'data-besitz': besitz,
                'data-eigen-sicher': eigenSicher,
            },
            fetch: antwort429(
                { fehler: 'ratenlimit', bremse: 'notbremse', grenze: 30, wartenSekunden: 3599, einstellenPfad: '/account?tab=keys' },
                { 'retry-after': '3599' },
            ),
        });
        const p = s.verbinde();
        try {
            const antworten = lausche(p);
            p.postMessage({ typ: 'shell:anfrage', faehigkeit: 'token:gemini' });
            await warte(30);
            assert.equal(s.karte.hidden, false, besitz + '/' + eigenSicher + ': Karte');
            await warte(650);
            s.knopf(s.karte, 'Einmal').click();
            await warte(40);
            assert.deepEqual(
                antworten.filter((a) => a.typ === 'shell:abgelehnt'),
                [{ typ: 'shell:abgelehnt', faehigkeit: 'token:gemini', grund: 'ratenlimit', detail: 'HTTP 429', bremse: 'notbremse' }],
                besitz + '/' + eigenSicher,
            );
        } finally {
            p.close();
        }
    }
});

test('Shell-Skript enthaelt keinen Weg zur Entriegeln-Route', () => {
    assert.equal(SHELL_SKRIPT.includes('entriegeln'), false);
    assert.equal(SHELL_SKRIPT.includes('/api/gemini/notbremse'), false);
});

/* ------------------------------------------------------------------------------------------------------------------------
 * dogs-shell 0.3.0: Faehigkeit `kennel_lauf` — Route /lauf (Vertrag mit dem Server: host.shellLauf), Startliste in der Seite und der
 * Zweig im Skript (Anfrage -> Antwort mit ID, Ziel nur aus der Startliste, eine Karte beim ersten Mal). Das Skript laeuft im Geruest
 * oben (node:vm) mit dem echten Quelltext: "nie ein fetch fuer ein fremdes Ziel" ist am Verhalten geprueft, nicht an einer Hilfsfunktion.
 * ---------------------------------------------------------------------------------------------------------------------- */

type LaufAufruf = { kennel: string; nutzerId: string; anfrage: unknown };
const laufRoute = (host: Partial<ShellPluginHost>) => new ShellRouten(host as ShellPluginHost).liste().find((r) => r.pfad === '/lauf')!;
const laufAnfrageAn = (body: unknown, nutzerId: string | null = 'alice') => ({ params: {}, query: {}, body, nutzerId }) as never;

test('kennel_lauf: keine Browser-Funktion (Policy unveraendert), Startliste nur mit kennel_lauf, nur IDs in Form, ohne Doppelte, hoechstens 10', () => {
    assert.equal(permissionsPolicy(['kennel_lauf']), permissionsPolicy([]));
    assert.deepEqual(laufZieleAus(['kennel_lauf'], ['ziel-a', '../x', 'ziel-a', 'b.c', 7, '', 'a b']), ['ziel-a', 'b.c']);
    assert.deepEqual(laufZieleAus(['microphone'], ['ziel-a']), [], 'ohne kennel_lauf keine Ziele');
    assert.deepEqual(laufZieleAus(['kennel_lauf'], undefined), []);
    const viele = Array.from({ length: 15 }, (_, i) => `z${i}`);
    assert.deepEqual(laufZieleAus(['kennel_lauf'], viele), viele.slice(0, 10));
});

test('kennel_lauf: die Seite des Servers traegt die Startliste (data-lauf-ziele), nur mit kennel_lauf und nur in Form', async () => {
    const mit = await route({
        faehigkeiten: ['microphone', 'kennel_lauf'],
        besitz: 'eigen',
        laufZiele: ['ziel-a', '"><x>', 'ziel-b'],
    }).behandle(anfrage('k1'));
    const html = String((mit as { seite?: { inhalt: string } }).seite?.inhalt);
    assert.ok(html.includes('data-faehigkeiten="microphone,kennel_lauf"'), html.slice(0, 400));
    assert.ok(html.includes('data-lauf-ziele="ziel-a,ziel-b"'));
    assert.ok(!html.includes('<x>'));
    const ohne = await route({ faehigkeiten: ['microphone'], besitz: 'eigen', laufZiele: ['ziel-a'] }).behandle(anfrage('k1'));
    assert.ok(String((ohne as { seite?: { inhalt: string } }).seite?.inhalt).includes('data-lauf-ziele=""'), 'ohne kennel_lauf leer');
    const nurLauf = await route({ faehigkeiten: ['kennel_lauf'], besitz: 'eigen', laufZiele: ['ziel-a'] }).behandle(anfrage('k1'));
    assert.equal(nurLauf.status, 200, 'nur kennel_lauf ist eine Faehigkeit: die Shell kommt');
});

test('Route /lauf: ohne host.shellLauf 404; ohne Nutzer 401; Kennel, Ziel, Query und Body in Form (400/413), bevor der Host gefragt wird', async () => {
    assert.deepEqual((await laufRoute({}).behandle(laufAnfrageAn({ kennel: 'k', ziel: 'z' }))).json, { fehler: 'nicht_verfuegbar' });
    assert.equal((await laufRoute({}).behandle(laufAnfrageAn({ kennel: 'k', ziel: 'z' }))).status, 404);
    const aufrufe: LaufAufruf[] = [];
    const r = laufRoute({
        shellLauf: async (kennel, nutzerId, anfrage) => {
            aufrufe.push({ kennel, nutzerId, anfrage });
            return { status: 200, json: { projekt: 'p', ok: true, text: 'Überblick' } };
        },
    });
    const faelle: Array<[unknown, number, string]> = [
        [{ kennel: 'k', ziel: 'z' }, 401, 'anmeldung_noetig'],
        [null, 400, 'body_ungueltig'],
        [[1], 400, 'body_ungueltig'],
        [{ ziel: 'z' }, 400, 'kennel_ungueltig'],
        [{ kennel: '../k', ziel: 'z' }, 400, 'kennel_ungueltig'],
        [{ kennel: 'k' }, 400, 'ziel_ungueltig'],
        [{ kennel: 'k', ziel: '/k/z' }, 400, 'ziel_ungueltig'],
        [{ kennel: 'k', ziel: 'z', query: [] }, 400, 'query_ungueltig'],
        [{ kennel: 'k', ziel: 'z', query: 'ansicht=ueberblick' }, 400, 'query_ungueltig'],
        [{ kennel: 'k', ziel: 'z', query: { knoten: 3 } }, 400, 'query_ungueltig'],
        [{ kennel: 'k', ziel: 'z', query: { tief: { a: 'b' } } }, 400, 'query_ungueltig'],
        [{ kennel: 'k', ziel: 'z', query: { 'a b': 'x' } }, 400, 'query_ungueltig'],
        [{ kennel: 'k', ziel: 'z', query: { text: 'x'.repeat(501) } }, 400, 'query_ungueltig'],
        [
            { kennel: 'k', ziel: 'z', query: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`q${i}`, 'x'])) },
            400,
            'query_ungueltig',
        ],
        [{ kennel: 'k', ziel: 'z', body: { text: 'x'.repeat(8 * 1024) } }, 413, 'body_zu_gross'],
        // 8 KB in Bytes, nicht in Zeichen: 3000 x "€" sind 9000 Bytes
        [{ kennel: 'k', ziel: 'z', body: { text: '€'.repeat(3000) } }, 413, 'body_zu_gross'],
    ];
    for (const [body, status, fehler] of faelle) {
        const a = await r.behandle(laufAnfrageAn(body, status === 401 ? null : 'alice'));
        assert.equal(a.status, status, JSON.stringify(body).slice(0, 80));
        assert.deepEqual(a.json, { fehler });
        assert.equal(a.kopf?.['cache-control'], 'no-store');
    }
    assert.equal(aufrufe.length, 0, 'kein ungueltiger Aufruf erreicht den Host');
    const grenze = { kennel: 'k', ziel: 'z', query: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`q${i}`, 'x'.repeat(500)])) };
    assert.equal((await r.behandle(laufAnfrageAn(grenze))).status, 200, '20 Schluessel zu 500 Zeichen gehen');
});

test('Route /lauf: der Host bekommt genau Kennel, Nutzer und { ziel, query?, body? }; seine Antwort geht unveraendert zurueck (no-store)', async () => {
    const aufrufe: LaufAufruf[] = [];
    let antwort: unknown = { status: 200, json: { projekt: 'p', ok: true, text: 'Überblick' } };
    const r = laufRoute({
        shellLauf: async (kennel, nutzerId, anfrage) => {
            aufrufe.push({ kennel, nutzerId, anfrage });
            if (antwort instanceof Error) throw antwort;
            return antwort as never;
        },
    });
    const voll = await r.behandle(
        laufAnfrageAn({
            kennel: 'shell-k',
            ziel: 'ziel-a',
            query: { ansicht: 'wartet', auf: 'mensch' },
            body: { op: 'anlegen', titel: 'T' },
            mehr: 1,
        }),
    );
    assert.equal(voll.status, 200);
    assert.deepEqual(voll.json, { projekt: 'p', ok: true, text: 'Überblick' });
    assert.equal(voll.kopf?.['cache-control'], 'no-store');
    await r.behandle(laufAnfrageAn({ kennel: 'shell-k', ziel: 'ziel-a' }));
    await r.behandle(laufAnfrageAn({ kennel: 'shell-k', ziel: 'ziel-a', body: null, query: null }));
    assert.deepEqual(aufrufe, [
        {
            kennel: 'shell-k',
            nutzerId: 'alice',
            anfrage: { ziel: 'ziel-a', query: { ansicht: 'wartet', auf: 'mensch' }, body: { op: 'anlegen', titel: 'T' } },
        },
        { kennel: 'shell-k', nutzerId: 'alice', anfrage: { ziel: 'ziel-a' } },
        { kennel: 'shell-k', nutzerId: 'alice', anfrage: { ziel: 'ziel-a', body: null } },
    ]);
    assert.ok(!('body' in (aufrufe[1].anfrage as object)), 'ohne Body kein Feld body (der Server leitet anfrageBody daraus ab)');
    antwort = { status: 409, json: { projekt: 'p', ok: false, fehler: 'konflikt', aktuell: { ver: 3 } } };
    const konflikt = await r.behandle(laufAnfrageAn({ kennel: 'shell-k', ziel: 'ziel-a', body: { op: 'aendern' } }));
    assert.equal(konflikt.status, 409);
    assert.deepEqual(konflikt.json, { projekt: 'p', ok: false, fehler: 'konflikt', aktuell: { ver: 3 } });
    for (const [wert, status, fehler] of [
        [new Error('DB weg'), 502, 'lauf_fehler'],
        [{ status: 42, json: {} }, 502, 'lauf_fehler'],
        [{ status: 200, json: { text: 'x'.repeat(64 * 1024) } }, 502, 'zu_gross'],
    ] as Array<[unknown, number, string]>) {
        antwort = wert;
        const a = await r.behandle(laufAnfrageAn({ kennel: 'shell-k', ziel: 'ziel-a' }));
        assert.equal(a.status, status);
        assert.deepEqual(a.json, { fehler });
    }
});

/** Shell mit kennel_lauf, angemeldet, Ziele ziel-a und ziel-b, Pfad /k/shell-k. */
const LAUF_KOERPER: Readonly<Record<string, string>> = {
    'data-faehigkeiten': 'kennel_lauf',
    'data-besitz': 'eigen',
    'data-angemeldet': '1',
    'data-lauf-ziele': 'ziel-a,ziel-b',
    'data-erlaubnis': 'SchluesselSchluessel1',
    'data-konto': KONTO_A,
    'data-name': 'SlopBot',
};
type LaufNachricht = { typ: string; faehigkeit?: string; anfrage?: string; ok?: boolean; status?: number; json?: unknown; fehler?: string };
const laufAntworten = (liste: unknown[]): LaufNachricht[] => (liste as LaufNachricht[]).filter((n) => n.typ === 'shell:lauf-antwort');
const laufOk =
    (json: unknown = { projekt: 'p', ok: true, text: 'Stand' }, status = 200) =>
    async () => ({
        ok: status >= 200 && status < 300,
        status,
        text: async () => (typeof json === 'string' ? json : JSON.stringify(json)),
    });
const laufFrage = (port: MessagePort, anfrage: string, optionen: Record<string, unknown> = {}): void =>
    port.postMessage({ typ: 'shell:anfrage', faehigkeit: 'kennel_lauf', optionen: { anfrage, ziel: 'ziel-a', ...optionen } });
const laufAufrufe = (s: ReturnType<typeof laufendeShell>) => s.fetchAufrufe.filter((f) => f.url === '/api/shell/lauf');

test('kennel_lauf (Skript): hallo-antwort nennt die Startliste (nur mit kennel_lauf); ohne kennel_lauf keine', () => {
    const s = laufendeShell({ koerper: { ...LAUF_KOERPER, 'data-lauf-ziele': 'ziel-a,../x,ziel-b,ziel-a' }, speicher: kontoSpeicher() });
    s.verbinde().close();
    const hallo = s.gesendet[0].nachricht as { faehigkeiten?: string[]; laufZiele?: string[] };
    // Objekte aus dem Geruest (anderes Realm): als Kopie vergleichen
    assert.deepEqual([...(hallo.faehigkeiten ?? [])], ['kennel_lauf']);
    assert.deepEqual([...(hallo.laufZiele ?? [])], ['ziel-a', 'ziel-b']);
    const ohne = laufendeShell({ koerper: { ...LAUF_KOERPER, 'data-faehigkeiten': 'microphone' }, speicher: kontoSpeicher() });
    ohne.verbinde().close();
    assert.ok(!('laufZiele' in (ohne.gesendet[0].nachricht as object)));
});

test('kennel_lauf (Skript): Ziel ausserhalb der Startliste, nicht angemeldet, ohne kennel_lauf, Form falsch → Ablehnung mit ID, nie ein fetch, nie eine Karte', async () => {
    const faelle: Array<{ koerper?: Record<string, string>; optionen: Record<string, unknown>; fehler: string; anfrage?: string | null }> =
        [
            { optionen: { ziel: 'ziel-c' }, fehler: 'ziel_nicht_erlaubt' },
            { optionen: { ziel: 'shell-k' }, fehler: 'ziel_nicht_erlaubt' },
            { optionen: { ziel: ['ziel-a'] }, fehler: 'ziel_nicht_erlaubt' },
            { optionen: { ziel: undefined }, fehler: 'ziel_nicht_erlaubt' },
            { koerper: { ...LAUF_KOERPER, 'data-lauf-ziele': '' }, optionen: {}, fehler: 'ziel_nicht_erlaubt' },
            { koerper: { ...LAUF_KOERPER, 'data-angemeldet': '0' }, optionen: {}, fehler: 'anmeldung_noetig' },
            { koerper: { ...LAUF_KOERPER, 'data-faehigkeiten': 'microphone' }, optionen: {}, fehler: 'nicht_angemeldet' },
            { optionen: { query: { knoten: 3 } }, fehler: 'query_ungueltig' },
            { optionen: { query: ['a'] }, fehler: 'query_ungueltig' },
            { optionen: { body: { text: 'x'.repeat(8 * 1024) } }, fehler: 'zu_gross' },
            { optionen: { anfrage: 'a b' }, fehler: 'anfrage_ungueltig', anfrage: null },
        ];
    for (const f of faelle) {
        const s = laufendeShell({ koerper: f.koerper ?? LAUF_KOERPER, speicher: kontoSpeicher(), fetch: laufOk() });
        const port = s.verbinde();
        const antworten = lausche(port);
        try {
            port.postMessage({
                typ: 'shell:anfrage',
                faehigkeit: 'kennel_lauf',
                optionen: { anfrage: 'l1', ziel: 'ziel-a', ...f.optionen },
            });
            await warte(20);
            const a = laufAntworten(antworten);
            assert.equal(a.length, 1, JSON.stringify(f));
            assert.equal(a[0].fehler, f.fehler, JSON.stringify(f));
            assert.equal(a[0].ok, false);
            if (f.anfrage === null) assert.ok(!('anfrage' in a[0]));
            else assert.equal(a[0].anfrage, 'l1');
            assert.ok(!antworten.some((n) => n.typ === 'shell:abgelehnt'), 'nie shell:abgelehnt (ohne ID)');
            assert.equal(s.fetchAufrufe.length, 0, 'kein fetch: ' + JSON.stringify(f));
            assert.equal(s.karte.hidden, true, 'keine Karte');
        } finally {
            port.close();
        }
    }
});

test('kennel_lauf (Skript): erste Anfragen teilen eine Karte; "Einmal" schickt beide (Kennel aus dem eigenen Pfad), danach ohne Karte; Antworten mit ID', async () => {
    const s = laufendeShell({
        koerper: LAUF_KOERPER,
        speicher: kontoSpeicher(),
        ort: { pathname: '/k/shell-k', search: '' },
        fetch: laufOk(),
    });
    const port = s.verbinde();
    const antworten = lausche(port);
    try {
        laufFrage(port, 'l1', { query: { ansicht: 'ueberblick' }, kennel: 'fremd-k' });
        laufFrage(port, 'l2', { ziel: 'ziel-b', body: { op: 'anlegen', art: 'frage', titel: 'Warum?' } });
        await warte(30);
        assert.equal(s.karte.hidden, false);
        assert.ok(
            s.karte.innerText.includes(
                'Dein Kennel „SlopBot“ möchte den verknüpften Kennel mit deiner Anmeldung lesen und darin schreiben.',
            ),
            s.karte.innerText,
        );
        assert.ok(s.karte.innerText.includes('Ziel: /k/ziel-a, /k/ziel-b'), s.karte.innerText);
        assert.deepEqual(
            s.knoepfe(s.karte).map((k) => k.textContent),
            ['Immer für diesen Kennel', 'Einmal', 'Nein'],
        );
        assert.equal(laufAufrufe(s).length, 0, 'vor der Zusage kein fetch');
        await warte(650);
        s.knopf(s.karte, 'Einmal').click();
        await warte(30);
        assert.equal(s.karte.hidden, true);
        assert.deepEqual(
            laufAufrufe(s).map((f) => [f.method, JSON.parse(f.body ?? '{}')]),
            [
                ['POST', { kennel: 'shell-k', ziel: 'ziel-a', query: { ansicht: 'ueberblick' } }],
                ['POST', { kennel: 'shell-k', ziel: 'ziel-b', body: { op: 'anlegen', art: 'frage', titel: 'Warum?' } }],
            ],
        );
        laufFrage(port, 'l3');
        await warte(30);
        assert.equal(s.karte.hidden, true, 'danach ohne Karte');
        assert.equal(laufAufrufe(s).length, 3);
        assert.ok(s.griff.classList.contains('blitz'), 'ohne Karte blitzt der Griff');
        assert.deepEqual(
            laufAntworten(antworten).map((a) => [a.anfrage, a.ok, a.status, a.json]),
            [
                ['l1', true, 200, { projekt: 'p', ok: true, text: 'Stand' }],
                ['l2', true, 200, { projekt: 'p', ok: true, text: 'Stand' }],
                ['l3', true, 200, { projekt: 'p', ok: true, text: 'Stand' }],
            ],
        );
        assert.equal(s.dokument.title, 'Start', 'nichts sonst');
    } finally {
        port.close();
    }
});

test('kennel_lauf (Skript): "Nein" beantwortet alle wartenden ohne fetch; danach Ruhezeit; der Ablauf der Karte ebenso', async () => {
    const s = laufendeShell({ koerper: LAUF_KOERPER, speicher: kontoSpeicher(), fetch: laufOk() });
    const port = s.verbinde();
    const antworten = lausche(port);
    try {
        laufFrage(port, 'l1');
        laufFrage(port, 'l2');
        await warte(650);
        s.knopf(s.karte, 'Nein').click();
        await warte(20);
        laufFrage(port, 'l3');
        await warte(20);
        assert.deepEqual(
            laufAntworten(antworten).map((a) => `${a.anfrage}:${a.fehler}`),
            ['l1:nutzer_abgelehnt', 'l2:nutzer_abgelehnt', 'l3:ruhezeit'],
        );
        assert.equal(s.fetchAufrufe.length, 0);
    } finally {
        port.close();
    }
    // Ablauf der Karte (60 s) ueber eine verkuerzte Uhr der Seite
    const schnell = ((f: () => void, ms: number) => setTimeout(f, ms >= 60000 ? 5 : ms)) as unknown as typeof setTimeout;
    const t = laufendeShell({ koerper: LAUF_KOERPER, speicher: kontoSpeicher(), fetch: laufOk(), setTimeout: schnell });
    const p2 = t.verbinde();
    const a2 = lausche(p2);
    try {
        laufFrage(p2, 'z1');
        await warte(50);
        assert.deepEqual(
            laufAntworten(a2).map((a) => `${a.anfrage}:${a.fehler}`),
            ['z1:zeit_abgelaufen'],
        );
        assert.equal(t.fetchAufrufe.length, 0);
    } finally {
        p2.close();
    }
});

test('kennel_lauf (Skript): "Immer" merkt unter dem Schluessel; die naechste Seite laeuft ohne Karte; Widerrufen im Menue fragt wieder', async () => {
    const speicher = kontoSpeicher();
    const s = laufendeShell({ koerper: LAUF_KOERPER, speicher, fetch: laufOk() });
    const port = s.verbinde();
    try {
        laufFrage(port, 'l1');
        await warte(650);
        s.knopf(s.karte, 'Immer für diesen Kennel').click();
        await warte(20);
        assert.equal(speicher.getItem('slopdogs.shell.v1.SchluesselSchluessel1.kennel_lauf'), '1');
        assert.equal(laufAufrufe(s).length, 1);
    } finally {
        port.close();
    }
    const t = laufendeShell({ koerper: LAUF_KOERPER, speicher, fetch: laufOk() });
    const p2 = t.verbinde();
    const a2 = lausche(p2);
    try {
        laufFrage(p2, 'm1');
        await warte(20);
        assert.equal(t.karte.hidden, true, 'gemerkt: keine Karte');
        assert.equal(laufAufrufe(t).length, 1);
        assert.equal(laufAntworten(a2)[0]?.anfrage, 'm1');
        t.griff.click();
        await warte(650);
        assert.ok(
            t.menue.innerText.includes('Verknüpfte Kennels') && t.menue.innerText.includes('/k/ziel-a, /k/ziel-b'),
            t.menue.innerText,
        );
        assert.ok(t.menue.innerText.includes('den verknüpften Kennel mit deiner Anmeldung lesen und darin schreiben'), t.menue.innerText);
        t.knopf(t.menue, 'Widerrufen').click();
        assert.equal(speicher.getItem('slopdogs.shell.v1.SchluesselSchluessel1.kennel_lauf'), null);
        t.griff.click();
        laufFrage(p2, 'm2');
        await warte(20);
        assert.equal(t.karte.hidden, false, 'nach dem Widerruf wieder die Karte');
        assert.equal(laufAufrufe(t).length, 1);
    } finally {
        p2.close();
    }
});

test('kennel_lauf (Skript): Antwort zu gross, kein JSON, Fehlerstatus, Netz weg; 401 einer angemeldet geladenen Seite baut ab', async () => {
    const faelle: Array<{ fetch: () => Promise<unknown>; erwartet: Partial<LaufNachricht> }> = [
        { fetch: laufOk({ text: 'x'.repeat(64 * 1024) }), erwartet: { ok: false, status: 200, fehler: 'zu_gross' } },
        { fetch: laufOk('<html>'), erwartet: { ok: false, status: 200, fehler: 'antwort_ungueltig' } },
        { fetch: laufOk({ fehler: 'kennel_lauf_verboten' }, 403), erwartet: { ok: false, status: 403, fehler: 'kennel_lauf_verboten' } },
        { fetch: laufOk([], 502), erwartet: { ok: false, status: 502, fehler: 'http_502' } },
        { fetch: async () => Promise.reject(new Error('offline')), erwartet: { ok: false, fehler: 'netz' } },
    ];
    for (const f of faelle) {
        const s = laufendeShell({
            koerper: LAUF_KOERPER,
            speicher: kontoSpeicher(KONTO_A, { 'slopdogs.shell.v1.SchluesselSchluessel1.kennel_lauf': '1' }),
            fetch: f.fetch,
        });
        const port = s.verbinde();
        const antworten = lausche(port);
        try {
            laufFrage(port, 'f1');
            await warte(30);
            const a = laufAntworten(antworten);
            assert.equal(a.length, 1);
            for (const [k, v] of Object.entries(f.erwartet))
                assert.deepEqual(a[0][k as keyof LaufNachricht], v, `${k}: ${JSON.stringify(a[0])}`);
            assert.equal(a[0].anfrage, 'f1');
            if (a[0].fehler === 'zu_gross' || a[0].fehler === 'antwort_ungueltig')
                assert.ok(!('json' in a[0]), 'nichts Grosses oder Rohes an die Seite');
        } finally {
            port.close();
        }
    }
    const speicher = kontoSpeicher(KONTO_A, { 'slopdogs.shell.v1.SchluesselSchluessel1.kennel_lauf': '1' });
    const s = laufendeShell({ koerper: LAUF_KOERPER, speicher, fetch: laufOk({ fehler: 'anmeldung_noetig' }, 401) });
    const port = s.verbinde();
    const antworten = lausche(port);
    try {
        laufFrage(port, 'w1');
        await warte(30);
        assert.equal(laufAntworten(antworten)[0]?.fehler, 'konto_gewechselt');
        assert.match(s.meldung.textContent, /Anmeldung hat sich geändert/);
        assert.equal(speicher.getItem('slopdogs.shell.v1.konto'), null, 'Gedaechtnis des alten Kontos geloescht');
    } finally {
        port.close();
    }
});

test('kennel_lauf (Skript): hoechstens 8 offen; parallele Anfragen werden nicht als bereits_angefragt abgewiesen', async () => {
    const haengt = async () => new Promise(() => {});
    const s = laufendeShell({
        koerper: LAUF_KOERPER,
        speicher: kontoSpeicher(KONTO_A, { 'slopdogs.shell.v1.SchluesselSchluessel1.kennel_lauf': '1' }),
        fetch: haengt,
    });
    const port = s.verbinde();
    const antworten = lausche(port);
    try {
        for (let i = 0; i < 9; i++) laufFrage(port, `p${i}`);
        await warte(30);
        assert.equal(laufAufrufe(s).length, 8);
        assert.deepEqual(
            laufAntworten(antworten).map((a) => `${a.anfrage}:${a.fehler}`),
            ['p8:zu_viele'],
        );
    } finally {
        port.close();
    }
});

/* ------------------------------------------------------------------------------------------------------------------------
 * standort_verfolgen (0.4.0): GPS-Spur mit eigenem Wake Lock, gedrosselt auf einen Punkt je Sekunde, jeder Start mit Tipp.
 * ---------------------------------------------------------------------------------------------------------------------- */

const SPUR = 'standort_verfolgen';
const SPUR_KOERPER: Readonly<Record<string, string>> = {
    'data-faehigkeiten': SPUR,
    'data-besitz': 'fremd',
    'data-erlaubnis': 'SchluesselSchluessel1',
    'data-konto': KONTO_A,
};

interface SpurPunkt {
    lat: number;
    lon: number;
    genauigkeit: number;
    hoehe: number | null;
    tempo: number | null;
    richtung: number | null;
    zeit: number;
}
type SpurNachricht = { typ: string; faehigkeit?: string; grund?: string; punkt?: SpurPunkt };

/** Geolocation und Wake Lock als Attrappe: haelt die Rueckrufe der Messung fest, zaehlt Freigaben; Wake Lock wahlweise verzoegert. */
function spurGeraet(o: { ohneWache?: boolean; wacheVerzoegert?: boolean } = {}) {
    const messungen = new Map<number, { ok: (p: unknown) => void; fehler: (e: unknown) => void; optionen: unknown }>();
    const geraeumt: number[] = [];
    const sperren: StubElement[] = [];
    const wartend: Array<() => void> = [];
    const zaehler = { wacheAnfragen: 0, freigegeben: 0 };
    let naechste = 1;
    const sperre = (): StubElement => {
        const s = new StubElement('sentinel', { release: async () => void (zaehler.freigegeben += 1) });
        sperren.push(s);
        return s;
    };
    const navigator: Record<string, unknown> = {
        geolocation: {
            watchPosition: (ok: (p: unknown) => void, fehler: (e: unknown) => void, optionen: unknown) => {
                const id = naechste++;
                messungen.set(id, { ok, fehler, optionen });
                return id;
            },
            clearWatch: (id: number) => {
                geraeumt.push(id);
                messungen.delete(id);
            },
        },
    };
    if (!o.ohneWache)
        navigator.wakeLock = {
            request: () => {
                zaehler.wacheAnfragen += 1;
                if (!o.wacheVerzoegert) return Promise.resolve(sperre());
                return new Promise((fertig) => wartend.push(() => fertig(sperre())));
            },
        };
    const fix = (i: number, coords: Record<string, unknown> = {}) => {
        for (const m of messungen.values())
            m.ok({
                coords: { latitude: 51 + i, longitude: 8, accuracy: 5, altitude: null, speed: 4.5, heading: Number.NaN, ...coords },
                timestamp: 1000 + i,
            });
    };
    const fehler = (code: number) => {
        for (const m of messungen.values()) m.fehler({ code });
    };
    return { navigator, messungen, geraeumt, sperren, wartend, zaehler, fix, fehler };
}

function spurShell(geraet: ReturnType<typeof spurGeraet>, o: { speicher?: StubSpeicher; uhr?: { versatz: number } } = {}) {
    const s = laufendeShell({ koerper: SPUR_KOERPER, speicher: o.speicher ?? kontoSpeicher(), navigator: geraet.navigator, uhr: o.uhr });
    const port = s.verbinde();
    const antworten = lausche(port) as SpurNachricht[];
    const punkte = () => antworten.filter((a) => a.typ === 'shell:standort').map((a) => a.punkt as SpurPunkt);
    const starte = async (knopf = 'Einmal') => {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: SPUR });
        await warte(650);
        s.knopf(s.karte, knopf).click();
        await warte(20);
    };
    return { s, port, antworten, punkte, starte };
}

test('standort_verfolgen: bekannt, Policy mit geolocation und screen-wake-lock (keine neuen Namen im Kopf)', () => {
    assert.deepEqual(filtereFaehigkeiten([SPUR, 'x']), [SPUR]);
    const policy = permissionsPolicy([SPUR]);
    assert.ok(policy.includes('geolocation=(self)') && policy.includes('screen-wake-lock=(self)'), policy);
    assert.ok(policy.includes('microphone=()') && policy.includes('camera=()'), 'sonst nichts an');
    assert.equal(policy.split(', ').length, permissionsPolicy([]).split(', ').length, 'gleiche Liste von Namen');
});

test('standort_verfolgen (Skript): nie ohne Karte — gemerkt nur "Starten", kein Pruef-Aufruf, keine Messung vor dem Tipp; dann Ring und Stopp-Knopf', async () => {
    const geraet = spurGeraet();
    const speicher = kontoSpeicher(KONTO_A, { [`slopdogs.shell.v1.SchluesselSchluessel1.${SPUR}`]: '1' });
    const { s, port, antworten } = spurShell(geraet, { speicher });
    try {
        port.postMessage({ typ: 'shell:anfrage', faehigkeit: SPUR });
        await warte(30);
        assert.equal(s.karte.hidden, false, 'gemerkt, aber Karte');
        assert.ok(
            s.karte.innerText.startsWith(
                'Fremder Kennel „test“ möchte deinen Standort fortlaufend aufzeichnen (der Bildschirm bleibt dabei an). Tippen zum Starten.',
            ),
            s.karte.innerText,
        );
        assert.deepEqual(
            s.knoepfe(s.karte).map((k) => k.textContent),
            ['Starten', 'Nein'],
        );
        assert.equal(geraet.messungen.size, 0, 'keine Messung vor dem Tipp');
        assert.equal(s.fetchAufrufe.filter((f) => f.url === '/api/shell/pruefe').length, 0, 'kein Start ohne Karte, also keine Pruefung');
        await warte(650);
        s.knopf(s.karte, 'Starten').click();
        await warte(20);
        assert.equal(geraet.messungen.size, 1);
        // Das Objekt kommt aus dem vm-Kontext (anderes Object.prototype): als Kopie vergleichen.
        assert.deepEqual(
            { ...([...geraet.messungen.values()][0].optionen as object) },
            { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 },
        );
        assert.deepEqual(
            antworten.map((a) => `${a.typ}:${a.faehigkeit}`),
            [`shell:bereit:${SPUR}`],
        );
        assert.ok(s.griff.classList.contains('aufnahme'), 'roter Ring');
        assert.equal(s.stopp.hidden, false, 'Stopp-Knopf');
        assert.ok(
            String(s.griff.getAttribute('aria-label')).includes('Standort wird aufgezeichnet'),
            String(s.griff.getAttribute('aria-label')),
        );
        assert.ok(!s.griff.classList.contains('blitz'), 'kein Blitz');
        assert.equal(geraet.zaehler.wacheAnfragen, 1, 'eigener Wake Lock');
    } finally {
        port.close();
    }
    // Ohne Gemerktes die volle Karte mit "Immer"; ohne Geolocation nicht_unterstuetzt.
    const neu = spurShell(spurGeraet());
    try {
        neu.port.postMessage({ typ: 'shell:anfrage', faehigkeit: SPUR });
        await warte(30);
        assert.deepEqual(
            neu.s.knoepfe(neu.s.karte).map((k) => k.textContent),
            ['Immer für diesen Kennel', 'Einmal', 'Nein'],
        );
    } finally {
        neu.port.close();
    }
    const ohne = spurGeraet();
    delete ohne.navigator.geolocation;
    const o = spurShell(ohne);
    try {
        o.port.postMessage({ typ: 'shell:anfrage', faehigkeit: SPUR });
        await warte(30);
        assert.deepEqual(
            o.antworten.map((a) => `${a.typ}:${a.grund}`),
            ['shell:abgelehnt:nicht_unterstuetzt'],
        );
    } finally {
        o.port.close();
    }
});

test('standort_verfolgen (Skript): hoechstens ein Punkt je Sekunde, dazwischen gilt der neueste; Felder ohne Wert sind null', async () => {
    const geraet = spurGeraet();
    const uhr = { versatz: 0 };
    const { port, punkte, starte } = spurShell(geraet, { uhr });
    try {
        await starte();
        geraet.fix(1, { altitude: 112.5, heading: 270 });
        await warte(20);
        assert.deepEqual(
            punkte(),
            [{ lat: 52, lon: 8, genauigkeit: 5, hoehe: 112.5, tempo: 4.5, richtung: 270, zeit: 1001 }],
            'der erste sofort',
        );
        geraet.fix(2);
        geraet.fix(3);
        geraet.fix(4, { speed: null });
        await warte(300);
        assert.equal(punkte().length, 1, 'innerhalb der Sekunde nichts weiter');
        await warte(900);
        assert.deepEqual(
            punkte()[1],
            { lat: 55, lon: 8, genauigkeit: 5, hoehe: null, tempo: null, richtung: null, zeit: 1004 },
            'nach der Sekunde nur der neueste (NaN und null werden null)',
        );
        assert.equal(punkte().length, 2);
        await warte(1100);
        assert.equal(punkte().length, 2, 'ohne neuen Fix nichts doppelt');
        uhr.versatz += 5000;
        geraet.fix(5);
        await warte(20);
        assert.equal(punkte().length, 3, 'nach einer Pause wieder sofort');
        assert.equal(punkte()[2].zeit, 1005);
    } finally {
        port.close();
    }
});

test('standort_verfolgen (Skript): Stopp-Knopf, shell:stopp und Abbau raeumen Messung, Wake Lock und Takt ab; ein zurueckgehaltener Punkt geht nie mehr raus', async () => {
    const wege: Array<[string, (t: ReturnType<typeof spurShell>) => void]> = [
        ['Stopp-Knopf', (t) => t.s.stopp.click()],
        ['shell:stopp', (t) => t.port.postMessage({ typ: 'shell:stopp', faehigkeit: SPUR })],
        ['Abbau', (t) => t.s.an({ typ: 'shell:weg', marke: MARKE })],
    ];
    for (const [name, stoppe] of wege) {
        const geraet = spurGeraet();
        const t = spurShell(geraet);
        try {
            await t.starte();
            geraet.fix(1);
            geraet.fix(2);
            await warte(20);
            assert.equal(t.punkte().length, 1, name);
            stoppe(t);
            await warte(20);
            assert.deepEqual(geraet.geraeumt, [1], `${name}: clearWatch`);
            assert.equal(geraet.zaehler.freigegeben, 1, `${name}: Wake Lock frei`);
            assert.ok(!t.s.griff.classList.contains('aufnahme') && t.s.stopp.hidden, `${name}: Ring und Stopp-Knopf weg`);
            if (name !== 'Abbau')
                assert.deepEqual(
                    t.antworten.filter((a) => a.typ === 'shell:beendet').map((a) => `${a.faehigkeit}:${a.grund ?? ''}`),
                    [`${SPUR}:`],
                    name,
                );
            await warte(1100);
            assert.equal(t.punkte().length, 1, `${name}: der zurueckgehaltene Punkt bleibt aus`);
        } finally {
            t.port.close();
        }
    }
    // Ein Wake Lock, der erst nach dem Stopp kommt, wird sofort freigegeben (er gehoert zu keinem Lauf mehr).
    const spaet = spurGeraet({ wacheVerzoegert: true });
    const t = spurShell(spaet);
    try {
        await t.starte();
        t.s.stopp.click();
        await warte(20);
        spaet.wartend.splice(0).forEach((f) => f());
        await warte(20);
        assert.equal(spaet.zaehler.freigegeben, 1, 'spaeter Wake Lock frei');
    } finally {
        t.port.close();
    }
});

test('standort_verfolgen (Skript): wieder sichtbar holt den eigenen Wake Lock neu; ohne Wake Lock laeuft die Spur trotzdem', async () => {
    const geraet = spurGeraet();
    const { s, port, starte } = spurShell(geraet);
    try {
        await starte();
        assert.equal(geraet.zaehler.wacheAnfragen, 1);
        s.dokument.visibilityState = 'hidden';
        geraet.sperren[0].feuere('release');
        for (const f of s.dokHoerer.visibilitychange ?? []) f({});
        await warte(10);
        assert.equal(geraet.zaehler.wacheAnfragen, 1, 'versteckt: nicht neu');
        s.dokument.visibilityState = 'visible';
        for (const f of s.dokHoerer.visibilitychange ?? []) f({});
        await warte(10);
        assert.equal(geraet.zaehler.wacheAnfragen, 2, 'sichtbar: neu geholt');
        for (const f of s.dokHoerer.visibilitychange ?? []) f({});
        await warte(10);
        assert.equal(geraet.zaehler.wacheAnfragen, 2, 'gehalten: nicht doppelt');
        s.stopp.click();
        await warte(10);
        assert.equal(geraet.zaehler.freigegeben, 1, 'der neue wird beim Stopp frei');
        for (const f of s.dokHoerer.visibilitychange ?? []) f({});
        await warte(10);
        assert.equal(geraet.zaehler.wacheAnfragen, 2, 'nach dem Stopp kein Wake Lock mehr');
    } finally {
        port.close();
    }
    const ohne = spurGeraet({ ohneWache: true });
    const t = spurShell(ohne);
    try {
        await t.starte();
        ohne.fix(1);
        await warte(20);
        assert.deepEqual(
            t.antworten.map((a) => a.typ),
            ['shell:bereit', 'shell:standort'],
        );
        assert.equal(t.punkte().length, 1);
    } finally {
        t.port.close();
    }
});

test('standort_verfolgen (Skript): entzogene Rechte (Code 1) beenden mit Grund; kein Fix oder Zeitablauf (2, 3) beenden nichts', async () => {
    const geraet = spurGeraet();
    const { s, port, antworten, starte } = spurShell(geraet);
    try {
        await starte();
        geraet.fehler(2);
        geraet.fehler(3);
        await warte(20);
        assert.equal(geraet.messungen.size, 1, 'Messung laeuft weiter');
        assert.ok(s.griff.classList.contains('aufnahme'));
        geraet.fehler(1);
        await warte(20);
        assert.deepEqual(geraet.geraeumt, [1]);
        assert.equal(geraet.zaehler.freigegeben, 1);
        assert.deepEqual(
            antworten.map((a) => `${a.typ}:${a.grund ?? ''}`),
            ['shell:bereit:', 'shell:beendet:nutzer_abgelehnt'],
        );
        assert.ok(!s.griff.classList.contains('aufnahme'));
    } finally {
        port.close();
    }
});
