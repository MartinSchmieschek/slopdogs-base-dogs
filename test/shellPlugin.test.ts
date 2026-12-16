/**
 * dogs-shell 0.1.0, Plugin `shell`: die Shell fuer Kennels (um das HTML unter /k/<id>). Geprueft: Form des Plugins,
 * Kennel-ID-Muster, Leiste und Permissions-Policy nur fuer die angemeldeten Faehigkeiten, Hinweis statt Leiste ohne
 * Anmeldung, HTML-Escaping der Besitzer-Angaben, feste Teile des Skripts (event.source, Antworten, Token ohne Anzeige).
 * Der Host ist eine Attrappe; die Browser-Seite selbst pruefen die Startup-Tests des Servers und der Headless-Beweis.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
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
    permissionsPolicy,
    type ShellKennelInfo,
    type ShellPluginHost,
    type ShellPluginRoute,
    SHELL_MARKE_RX,
    SHELL_SKRIPT,
    SHELL_RAHMEN_ALLOW,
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
        body: { srcdoc, marke: 'MarkeMarkeMarke1234' },
        nutzerId: 'alice',
        roh: null,
        kopf: () => undefined,
        signal: new AbortController().signal,
    }) as never;

test('Plugin: Name shell, Version 1, an KennelShell, eine interne Seite (nur fuer den Server) und Skript und Stil, alle frei (nichts unter /api/shell/k)', () => {
    assert.equal((KennelShell as unknown as { plugin: unknown }).plugin, SHELL_PLUGIN);
    assert.equal(SHELL_PLUGIN_NAME, 'shell');
    const instanz = SHELL_PLUGIN.erzeuge({ basis: () => 'https://x' } as never);
    assert.deepEqual(
        instanz.routen?.map((r) => `${r.methode} ${r.pfad} ${r.anmeldung}`),
        ['POST /intern/seite/:kennelId frei', 'GET /skript frei', 'GET /stil frei'],
    );
});

test('Faehigkeiten: zehn bekannte, filtern verwirft Unbekanntes und Doppelte, Reihenfolge fest', () => {
    assert.equal(SHELL_FAEHIGKEITEN.length, 10);
    assert.deepEqual(filtereFaehigkeiten(['camera', 'x', 'microphone', 'camera', 3]), ['microphone', 'camera']);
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
});

test('Seite: ungueltige ID → 400; ohne angemeldete Faehigkeiten oder unbekannt → keine Seite (404), der Server antwortet wie sonst', async () => {
    assert.equal((await route({ faehigkeiten: ['camera'], besitz: 'fremd' }).behandle(anfrage('../x'))).status, 400);
    for (const info of [{ faehigkeiten: [], besitz: 'fremd' } as ShellKennelInfo, null]) {
        const a = await route(info).behandle(anfrage('kein-bedarf'));
        assert.equal(a.status, 404);
        assert.equal(a.seite, undefined);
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

test('Seite: Leiste und Policy nur fuer das Angemeldete; der Rahmen traegt Kennel-Inhalt (CSP macht der Server)', async () => {
    const a = await route({ faehigkeiten: ['microphone'], besitz: 'fremd' }).behandle(anfrage('shell-nur-mikro'));
    assert.ok(a.seite?.inhalt.includes('data-faehigkeiten="microphone"'));
    assert.ok(!a.seite?.inhalt.includes('camera'), 'Kamera taucht in der Seite auf, obwohl nicht angemeldet');
    assert.ok(String(a.kopf?.['permissions-policy']).startsWith('microphone=(self)'));
    assert.ok(!String(a.kopf?.['permissions-policy']).includes('camera=(self)'));
    assert.equal(a.seite?.kennelInhalt, true);
    assert.ok(
        a.seite?.inhalt.includes('<iframe id="rahmen"') && !/<iframe[^>]*\ssrcdoc=/.test(a.seite.inhalt),
        'srcdoc setzt erst das Skript',
    );
    assert.ok(a.seite?.inhalt.includes(`allow="${SHELL_RAHMEN_ALLOW}"`), 'allow am Rahmen');
    // D5: kein angemeldetes Merkmal geht ueber allow am Rahmen (nur ueber die Shell)
    for (const n of ['microphone', 'camera', 'display-capture', 'clipboard', 'geolocation', 'fullscreen', 'wake-lock'])
        assert.ok(!SHELL_RAHMEN_ALLOW.includes(n), `${n} darf nicht an den Rahmen delegiert werden`);
    assert.ok(!a.seite?.inhalt.includes('name="referrer"'), 'kein eigener Referrer-Meta (der Server-Kopf gilt wie unter /k/)');
    assert.ok(a.seite?.inhalt.includes('data-marke="MarkeMarkeMarke1234"'));
    assert.ok(String(a.kopf?.['permissions-policy']).includes('payment=()') && String(a.kopf?.['permissions-policy']).includes('usb=()'));
});

test('Marke (D1): ohne oder mit falscher Form → 400; die Form ist eng', async () => {
    const r = route({ faehigkeiten: ['camera'], besitz: 'fremd' });
    for (const marke of [undefined, '', 'kurz', 'a'.repeat(65), 'mit leerzeichen 1234567', '"><x>1234567890123', 42]) {
        const a = { ...(anfrage('k') as object), body: { srcdoc: '<p>x</p>', marke } } as never;
        assert.equal((await r.behandle(a)).status, 400, JSON.stringify(marke));
    }
    assert.ok(SHELL_MARKE_RX.test('AbCdEfGhIjKlMnOp-_12'));
});

test('Shell-Seite (D3): jede Einsetzung in shellHtml ist eine bekannte, maskierte oder zahlenfoermige Stelle', () => {
    const quelle = readFileSync(join(process.cwd(), 'packages/dogs-shell/src/Shell/shellSeite.ts'), 'utf8').replace(/\r\n/g, '\n');
    const von = quelle.indexOf('export function shellHtml');
    const bis = quelle.indexOf('export const SHELL_STIL');
    assert.ok(von > 0 && bis > von, 'shellHtml im Quelltext gefunden');
    const koerper = quelle.slice(von, bis);
    const gesehen = [...koerper.matchAll(/\$\{((?:[^{}]|\{[^{}]*\})*)\}/g)].map((m) => m[1].trim());
    const erlaubt = new Set([
        "esc(info.faehigkeiten.join(','))",
        'esc(info.besitz)',
        "esc(info.geminiZahlt ?? 'keiner')",
        "info.angemeldet === true ? '1' : '0'",
        "info.geminiRest === undefined ? '' : info.geminiRest === null ? 'unbegrenzt' : String(Math.max(0, Math.trunc(info.geminiRest)))",
        'SHELL_RAHMEN_ALLOW',
        'esc(marke)',
        'maskiereAttribut(srcdoc)',
    ]);
    // Kopf der Funktion hat eigene `${`? Nein: nur das Template zaehlt; alles ausserhalb der Liste faellt hier auf.
    const schloss = koerper.slice(koerper.indexOf('return `'));
    const imTemplate = [...schloss.matchAll(/\$\{((?:[^{}]|\{[^{}]*\})*)\}/g)].map((m) => m[1].trim());
    assert.ok(imTemplate.length >= 8, 'Einsetzungen gefunden: ' + imTemplate.length);
    for (const e of imTemplate) assert.ok(erlaubt.has(e), 'unbekannte Einsetzung in der Shell-Seite: ${' + e + '}');
    assert.ok(gesehen.length >= imTemplate.length);
});

test('Shell-Skript (D1/D2): Marke bindet den Port, ohne Marke kein Port, weg und zweite Marke bauen ab, abbauen leert den Rahmen wirklich', async () => {
    const skript = (await route(null, '/skript').behandle(anfrage('k'))).seite?.inhalt ?? '';
    assert.ok(
        skript.includes("m.typ === 'shell:dokument'") && skript.includes("m.typ === 'shell:weg'") && skript.includes('m.marke !== marke'),
    );
    assert.ok(skript.includes('if (!markeGesehen || e.source !== markeQuelle) return;'), 'hallo ohne Marke wird verworfen');
    assert.ok(skript.indexOf('markeGesehen = true;') < skript.indexOf('var kanal = new MessageChannel()'), 'Port erst nach der Marke');
    assert.ok(skript.includes("abbauen('Der Rahmen hat das Kennel-Dokument verlassen"), 'weg baut ab');
    assert.ok(skript.includes("abbauen('Das Dokument im Rahmen hat sich zweimal angemeldet"), 'zweite Marke baut ab');
    assert.ok(
        skript.indexOf("rahmen.removeAttribute('srcdoc')") < skript.indexOf("rahmen.src = 'about:blank'"),
        'srcdoc vor src entfernen',
    );
});

test('Seite: kein Name des Besitzers, Kennel-ID steht nicht im HTML', async () => {
    const info = { faehigkeiten: ['camera'], besitz: 'fremd', besitzerName: 'Klarname Muster' } as unknown as ShellKennelInfo;
    const a = await route(info).behandle(anfrage('mein-kennel'));
    const html = a.seite?.inhalt ?? '';
    assert.ok(!html.includes('Klarname') && !html.includes('data-besitzer'), 'ein Name des Besitzers steht in der Seite');
    assert.ok(!html.includes('mein-kennel'), 'Kennel-ID im HTML');
});

test('Gemini-Knopf: Besitzer-Key neutral, Rest nur wo gesetzt, Limit zeigt Limit, Anmeldeweg waehlt die Route', async () => {
    const a = await route({
        faehigkeiten: ['token:gemini'],
        besitz: 'fremd',
        geminiZahlt: 'besitzer',
        angemeldet: false,
        geminiRest: 7,
    }).behandle(anfrage('k'));
    const html = a.seite?.inhalt ?? '';
    assert.ok(
        html.includes('data-gemini-zahlt="besitzer"') && html.includes('data-angemeldet="0"') && html.includes('data-gemini-rest="7"'),
        html.slice(0, 400),
    );
    const l = await route({
        faehigkeiten: ['token:gemini'],
        besitz: 'fremd',
        geminiZahlt: 'limit',
        angemeldet: true,
        geminiRest: null,
    }).behandle(anfrage('k'));
    assert.ok(l.seite?.inhalt.includes('data-gemini-zahlt="limit"') && l.seite.inhalt.includes('data-gemini-rest="unbegrenzt"'));
    const skript = (await route(null, '/skript').behandle(anfrage('k'))).seite?.inhalt ?? '';
    assert.ok(skript.includes('/api/gemini/token/besucher') && skript.includes("'/api/gemini/token'"), 'beide Token-Routen im Skript');
});

test('Skript: prueft event.source, antwortet nicht_angemeldet, zeigt das Token nie an', async () => {
    const skript = (await route(null, '/skript').behandle(anfrage('k'))).seite?.inhalt ?? '';
    assert.ok(skript.includes('e.source !== rahmen.contentWindow'));
    assert.ok(skript.includes('nicht_angemeldet') && skript.includes('nicht_unterstuetzt'));
    assert.ok(!/innerHTML\s*=/.test(skript), 'innerHTML im Skript');
    assert.ok(!/textContent\s*=\s*[^;]*\.token/.test(skript), 'das Token wird angezeigt');
});

test('Skript: Port statt Fenster (A1), Abbau bei zweitem hallo und zweitem load, kein Neuaufbau, geprueftes ICE (C4), Knopf-Sperre (B7)', async () => {
    const skript = (await route(null, '/skript').behandle(anfrage('k'))).seite?.inhalt ?? '';
    assert.ok(skript.includes('new MessageChannel()') && skript.includes("'shell:hallo-antwort'") && skript.includes('[kanal.port2]'));
    assert.ok(!skript.includes('neuAufbau'), 'es gibt keinen Neuaufbau');
    assert.ok(skript.includes('function abbauen') && skript.includes("rahmen.addEventListener('load'") && skript.includes('ladeZahl > 1'));
    // gesendet wird nur ueber den Port, nie ueber das Rahmen-Fenster (ausser der Antwort auf das erste hallo)
    assert.equal((skript.match(/contentWindow\.postMessage/g) ?? []).length, 1);
    assert.ok(skript.includes('kandidatErlaubt') && skript.includes("t[7] === 'host'"));
    assert.ok(skript.includes('KLICK_SPERRE_MS') && skript.includes('Object.freeze') && skript.includes('bereits_angefragt'));
    assert.ok(skript.includes("'Zwischenablage ' + z.optionen.modus"));
    assert.ok(
        skript.includes("rahmen.srcdoc = rahmen.getAttribute('data-srcdoc')") && skript.includes('^\\/k\\/('),
        'Skript liest /k/<id> und setzt srcdoc erst selbst',
    );
    assert.ok(skript.includes("'Kennel ' + kennelId + ': '"), 'Benachrichtigung traegt die Kennel-ID');
    assert.ok(
        skript.includes('setzeText(z, ') && !/[^a-zA-Z.]text\(z, /.test(skript),
        'abbauen(text) darf nicht von einer Funktion namens text verdeckt werden',
    );
});

/**
 * Das Skript der Shell in einem nachgebauten Browser-Gerüst (node:vm): Verhalten statt Text. Geprüft wird die Bindung (D1) und
 * der Abbau (D2) über echte Nachrichten an das Fenster der Shell.
 */
function laufendeShell(marke = 'MarkeMarkeMarke1234') {
    const attribute = new Map<string, string>([
        ['data-marke', marke],
        ['data-srcdoc', '<p>kennel</p>'],
    ]);
    const gesendet: Array<{ nachricht: { typ?: string }; ports: unknown[] }> = [];
    const fenster = {
        postMessage: (nachricht: { typ?: string }, _ziel: string, ports: unknown[] = []) => gesendet.push({ nachricht, ports }),
    };
    const stub = (extra: Record<string, unknown> = {}) => ({
        textContent: '',
        hidden: false,
        disabled: false,
        className: '',
        style: {},
        classList: { add() {}, remove() {}, toggle() {} },
        appendChild() {},
        addEventListener() {},
        setAttribute() {},
        getAttribute: () => null,
        ...extra,
    });
    const rahmen = stub({
        contentWindow: fenster,
        src: '',
        getAttribute: (n: string) => attribute.get(n) ?? null,
        removeAttribute: (n: string) => attribute.delete(n),
        hasAttribute: (n: string) => attribute.has(n),
    });
    Object.defineProperty(rahmen, 'srcdoc', {
        get: () => attribute.get('srcdoc') ?? '',
        set: (v: string) => void attribute.set('srcdoc', v),
    });
    const meldung = stub();
    const elemente: Record<string, unknown> = { rahmen, meldung };
    const hoerer: Record<string, (e: unknown) => void> = {};
    const dokument = {
        getElementById: (id: string) => (elemente[id] ??= stub()),
        createElement: () => stub(),
        addEventListener() {},
        body: stub({
            getAttribute: (n: string) => (n === 'data-faehigkeiten' ? 'microphone' : n === 'data-besitz' ? 'fremd' : null),
            appendChild() {},
        }),
    };
    const sandbox: Record<string, unknown> = {
        document: dokument,
        location: { pathname: '/k/test' },
        navigator: {},
        MessageChannel,
        setTimeout,
        Date,
        Promise,
    };
    sandbox.window = {
        addEventListener: (typ: string, f: (e: unknown) => void) => void (hoerer[typ] = f),
    };
    vm.runInNewContext(SHELL_SKRIPT, sandbox);
    const an = (daten: unknown, quelle: unknown = fenster) => hoerer.message({ data: daten, source: quelle });
    return { an, fenster, attribute, gesendet, meldung, rahmen, marke };
}

test('Shell-Skript im Gerüst (D1): ohne Marke kein Port, mit Marke genau einer, weg und zweite Marke bauen ab', () => {
    // ohne Marke: ein hallo bekommt nichts
    const a = laufendeShell();
    a.an({ typ: 'shell:hallo' });
    assert.equal(a.gesendet.length, 0, 'hallo ohne Marke wird verworfen');
    // falsche Marke zählt nicht
    a.an({ typ: 'shell:dokument', marke: 'andere-marke-12345678' });
    a.an({ typ: 'shell:hallo' });
    assert.equal(a.gesendet.length, 0, 'falsche Marke bindet nicht');
    // richtige Marke: das erste hallo bekommt Antwort und Port, das zweite baut ab
    a.an({ typ: 'shell:dokument', marke: a.marke });
    a.an({ typ: 'shell:hallo' });
    assert.equal(a.gesendet.length, 1);
    assert.equal(a.gesendet[0].nachricht.typ, 'shell:hallo-antwort');
    assert.equal(a.gesendet[0].ports.length, 1, 'ein Port');
    a.an({ typ: 'shell:hallo' });
    assert.match(a.meldung.textContent, /neues Dokument/, 'zweites hallo baut ab');
    // ein hallo aus einem anderen Fenster hat keine Bindung
    const b = laufendeShell();
    b.an({ typ: 'shell:dokument', marke: b.marke });
    b.an({ typ: 'shell:hallo' }, { fremd: true });
    assert.equal(b.gesendet.length, 0, 'hallo aus anderem Fenster');
    // weg (auch aus anderem Fenster, nur die Marke zählt) baut ab; danach kommt kein Port mehr
    b.an({ typ: 'shell:weg', marke: b.marke }, { altesFenster: true });
    assert.match(b.meldung.textContent, /verlassen/);
    b.an({ typ: 'shell:dokument', marke: b.marke });
    b.an({ typ: 'shell:hallo' });
    assert.equal(b.gesendet.length, 0, 'nach weg kein Port');
    // weg mit falscher Marke tut nichts; zweite Marke baut ab
    const c = laufendeShell();
    c.an({ typ: 'shell:dokument', marke: c.marke });
    c.an({ typ: 'shell:weg', marke: 'falsch-falsch-falsch-1' });
    assert.equal(c.meldung.textContent, '', 'weg ohne passende Marke ist wirkungslos');
    c.an({ typ: 'shell:dokument', marke: c.marke });
    assert.match(c.meldung.textContent, /zweimal/);
});

test('Shell-Skript im Gerüst (D2): srcdoc wird erst bei Bereitschaft gesetzt und beim Abbau vor src entfernt', () => {
    const s = laufendeShell();
    assert.equal(s.attribute.get('srcdoc'), '<p>kennel</p>', 'srcdoc gesetzt, sobald die Shell lauscht');
    assert.ok(!s.attribute.has('data-srcdoc') && !s.attribute.has('data-marke'), 'Daten-Attribute entfernt');
    s.an({ typ: 'shell:dokument', marke: s.marke });
    s.an({ typ: 'shell:weg', marke: s.marke });
    assert.ok(!s.attribute.has('srcdoc'), 'srcdoc nach dem Abbau entfernt');
    assert.equal((s.rahmen as { src?: string }).src, 'about:blank');
});
