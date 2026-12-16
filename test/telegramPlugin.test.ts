/* eslint-disable @typescript-eslint/no-explicit-any -- gespeicherte Eintraege werden strukturell gelesen */
/**
 * dogs-telegram 0.1.0, Plugin `telegram`: Einrichtungsseite, Status, Webhook setzen, Bindungscode, Chats, Trennen und
 * der Webhook-Eingang (Secret, Allowlist, Bindung genau einmal, Kappungen). Host, Speicher und Bot-API sind Attrappen
 * (test/support/fakeTelegram.ts). Kein Netz. Das Test-Token entsteht zur Laufzeit und darf in keiner Antwort, keinem
 * Log und keinem Speicher stehen.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as vm from 'node:vm';
import {
    TELEGRAM_PLUGIN,
    TelegramEingang,
    TelegramNachricht,
    TelegramUpdateId,
    erzeugeTelegramPlugin,
    type TelegramPluginAntwort,
    type TelegramPluginInstanzMitTeilen,
    type TelegramPluginRoute,
} from '@martinschmieschek/slopdogs-dogs-telegram';
import { BASIS, anfrage, fakeTelegramHost, neuesToken, rohKoerper, type FakeTelegramHost } from './support/fakeTelegram';

interface Aufbau {
    h: FakeTelegramHost;
    p: TelegramPluginInstanzMitTeilen;
    token: string;
    antworten: TelegramPluginAntwort[];
}

function aufbau(mitToken = true): Aufbau {
    const h = fakeTelegramHost();
    const p = erzeugeTelegramPlugin(h.host);
    const token = neuesToken();
    if (mitToken) h.tokens.set('alice', token);
    return { h, p, token, antworten: [] };
}

function route(p: TelegramPluginInstanzMitTeilen, methode: string, pfad: string): TelegramPluginRoute {
    const r = p.routen!.find((x) => x.methode === methode && x.pfad === pfad);
    assert.ok(r, `Route ${methode} ${pfad} fehlt`);
    return r;
}

async function rufe(a: Aufbau, methode: string, pfad: string, teil: Parameters<typeof anfrage>[0] = {}): Promise<TelegramPluginAntwort> {
    const antwort = await route(a.p, methode, pfad).behandle(anfrage(teil));
    a.antworten.push(antwort);
    return antwort;
}

function json(a: TelegramPluginAntwort): Record<string, unknown> {
    return a.json as Record<string, unknown>;
}

/** Richtet den Webhook ein und liefert hookId und Secret (aus dem Aufruf an die Bot-API). */
async function richteEin(a: Aufbau): Promise<{ hookId: string; secret: string }> {
    const antwort = await rufe(a, 'POST', '/webhook');
    assert.equal(antwort.status, 200, JSON.stringify(antwort.json));
    const aufruf = a.h.api.aufrufeVon('setWebhook').at(-1)!;
    const hookId = String(aufruf.koerper.url).split('/').at(-1)!;
    return { hookId, secret: String(aufruf.koerper.secret_token) };
}

async function hook(
    a: Aufbau,
    ziel: { hookId: string; secret?: string },
    update: unknown,
    extra: { roh?: string | Uint8Array; kopf?: Record<string, string>; quelle?: string } = {},
): Promise<TelegramPluginAntwort & { gelesen: number }> {
    const koerper = rohKoerper(extra.roh ?? JSON.stringify(update));
    const kopf: Record<string, string> = { ...(extra.kopf ?? {}) };
    if (ziel.secret !== undefined) kopf['x-telegram-bot-api-secret-token'] = ziel.secret;
    const antwort = await route(a.p, 'POST', '/hook/:hookId').behandle(
        anfrage({ nutzerId: null, params: { hookId: ziel.hookId }, roh: koerper.roh, kopf, quelle: extra.quelle }),
    );
    a.antworten.push(antwort);
    return { ...antwort, gelesen: koerper.gelesen.teile };
}

let updateZaehler = 1000;

/** Eine Nachricht; positive ID = privater Chat (Absender ist das Gegenueber), negative = Gruppe (Absender 7). */
function nachricht(chatId: number, text: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        update_id: ++updateZaehler,
        message: {
            message_id: 1,
            date: 1,
            chat: { id: chatId, type: chatId < 0 ? 'group' : 'private', first_name: 'Eve', title: chatId < 0 ? 'Gruppe' : undefined },
            from: { id: chatId < 0 ? 7 : chatId, first_name: 'Eve', last_name: 'Muster' },
            text,
            ...extra,
        },
    };
}

async function holeCode(a: Aufbau): Promise<string> {
    const antwort = await rufe(a, 'POST', '/code');
    assert.equal(antwort.status, 200, JSON.stringify(antwort.json));
    return String(json(antwort).code);
}

/** Webhook eingerichtet und Chat 42 gebunden. */
async function gebunden(a: Aufbau, chatId = 42): Promise<{ hookId: string; secret: string }> {
    const ziel = await richteEin(a);
    const code = await holeCode(a);
    const antwort = await hook(a, ziel, nachricht(chatId, `/start ${code}`));
    assert.equal(json(antwort).method, 'sendMessage');
    return ziel;
}

function eingangsSchluessel(a: Aufbau, nutzer = 'alice'): string[] {
    return [...(a.h.nutzer.get(nutzer)?.daten.keys() ?? [])].filter((k) => k.startsWith('eingang:'));
}

/** Kein Zugangswert in Antworten, Logs oder Speicher. */
function keinLeck(a: Aufbau, ...geheim: string[]): void {
    const alles = [a.h.alles(), ...a.antworten.map((x) => JSON.stringify(x))].join('\n');
    for (const g of [a.token, ...geheim]) assert.ok(!alles.includes(g), 'ein Zugangswert ist durchgesickert');
}

test('Plugin: Form wie core IDogPlugin — Name telegram, Routen unter /api/telegram, Key-Eintrag an TelegramNachricht', () => {
    assert.equal((TelegramNachricht as unknown as { plugin: unknown }).plugin, TELEGRAM_PLUGIN);
    assert.equal(TELEGRAM_PLUGIN.version, 1);
    assert.equal(TELEGRAM_PLUGIN.name, 'telegram');
    assert.match(TELEGRAM_PLUGIN.name, /^[a-z][a-z0-9]{1,31}$/);
    assert.deepEqual(TelegramNachricht.anmeldung, [
        {
            art: 'apiKey',
            alias: 'telegram-bot',
            domains: ['api.telegram.org'],
            wozu: 'Nachrichten ueber deinen eigenen Telegram-Bot an deine gebundenen Chats senden',
            titel: 'Telegram-Bot',
            beschreibung:
                'Das Token deines eigenen Bots von @BotFather. SlopDogs sendet damit nur an Chats, die du auf der Einrichtungsseite gebunden hast, und nimmt nur von ihnen Nachrichten an.',
            bezugUrl: 'https://t.me/BotFather',
            einrichtenPfad: '/api/telegram/einrichten',
        },
    ]);
    assert.equal((TelegramEingang as unknown as { anmeldung?: unknown }).anmeldung, undefined, 'TelegramEingang deklariert keinen Key');
    assert.equal((TelegramEingang as unknown as { plugin?: unknown }).plugin, undefined);

    const { p } = aufbau();
    const routen = p.routen!.map((r) => `${r.methode} ${r.pfad} ${r.anmeldung}${r.roh ? ' roh' : ''}`);
    assert.deepEqual(routen, [
        'GET /einrichten pflicht',
        'GET /einrichten/skript pflicht',
        'GET /einrichten/stil pflicht',
        'GET /status pflicht',
        'POST /webhook pflicht',
        'POST /code pflicht',
        'DELETE /chat/:chatId pflicht',
        'POST /trennen pflicht',
        'POST /hook/:hookId frei roh',
    ]);
    for (const r of p.routen!) for (const s of r.pfad.split('/').slice(1)) assert.match(s, /^([a-z0-9-]+|:[a-zA-Z]+)$/);
    assert.equal(typeof p.vergissNutzer, 'function');
});

test('Einrichtungsseite: HTML ohne Inline-Skript, Inline-Style oder fremde URL; Skript ohne innerHTML und gueltig', async () => {
    const a = aufbau();
    const html = await rufe(a, 'GET', '/einrichten');
    assert.equal(html.status, 200);
    assert.equal(html.seite?.art, 'html');
    assert.equal(html.json, null);
    const inhalt = html.seite!.inhalt;
    const skripte = [...inhalt.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    assert.equal(skripte.length, 1);
    assert.match(skripte[0][1], /src="\/api\/telegram\/einrichten\/skript"/);
    assert.equal(skripte[0][2].trim(), '', 'kein Inline-Skript');
    assert.match(inhalt, /<link rel="stylesheet" href="\/api\/telegram\/einrichten\/stil">/);
    assert.doesNotMatch(inhalt, /<style/i);
    assert.doesNotMatch(inhalt, /\sstyle=/i);
    assert.doesNotMatch(inhalt, /\son[a-z]+=/i);
    assert.doesNotMatch(inhalt, /https?:\/\//i, 'keine fremde URL');
    assert.doesNotMatch(inhalt, /javascript:/i);
    for (const m of inhalt.matchAll(/(?:href|src)="([^"]*)"/g)) assert.match(m[1], /^\/[a-z]/, `nur eigene Pfade: ${m[1]}`);

    const skript = await rufe(a, 'GET', '/einrichten/skript');
    assert.equal(skript.seite?.art, 'javascript');
    const js = skript.seite!.inhalt;
    assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
    assert.match(js, /textContent/);
    assert.doesNotMatch(js, /https?:\/\/(?!t\.me\/)/, 'keine fremde Adresse ausser der Pruefung auf t.me');
    assert.doesNotThrow(() => new vm.Script(js), 'das Skript muss sich parsen lassen');

    const stil = await rufe(a, 'GET', '/einrichten/stil');
    assert.equal(stil.seite?.art, 'css');
    assert.doesNotMatch(stil.seite!.inhalt, /url\(|@import/);
    for (const x of [html, skript, stil]) assert.ok(Buffer.byteLength(x.seite!.inhalt) < 256 * 1024);
});

test('Status ohne Key: schluessel false, kein Bot, kein Webhook; mit Key: Bot per getMe', async () => {
    const a = aufbau(false);
    const leer = json(await rufe(a, 'GET', '/status'));
    assert.deepEqual(leer, { schluessel: false, bot: null, webhook: false, chats: [], bindung: null, keyPfad: '/account?tab=keys' });
    assert.equal(a.h.api.aufrufe.length, 0);

    a.h.tokens.set('alice', a.token);
    const mit = json(await rufe(a, 'GET', '/status'));
    assert.equal(mit.schluessel, true);
    assert.deepEqual(mit.bot, { name: 'Testbot', benutzer: 'test_bot' });

    a.h.api.antworten.set('getMe', { status: 401, json: { ok: false, description: `Unauthorized ${a.token}` } });
    const fehl = json(await rufe(a, 'GET', '/status'));
    assert.equal(fehl.bot, null);
    assert.equal(fehl.botFehler, 'telegram_abgelehnt');
    keinLeck(a);
});

test('Webhook ohne Key: 409 kein_schluessel, kein Aufruf an Telegram', async () => {
    const a = aufbau(false);
    const antwort = await rufe(a, 'POST', '/webhook');
    assert.equal(antwort.status, 409);
    assert.deepEqual(antwort.json, { fehler: 'kein_schluessel' });
    assert.equal(a.h.api.aufrufe.length, 0);
});

test('Webhook setzen: setWebhook mit neuer hookId und Secret, nur Hashes gespeichert, alte Zuordnung ersetzt', async () => {
    const a = aufbau();
    const antwort = await rufe(a, 'POST', '/webhook');
    assert.equal(antwort.status, 200);
    assert.deepEqual(antwort.json, { ok: true, webhook: true });
    const aufruf = a.h.api.aufrufeVon('setWebhook')[0];
    assert.ok(aufruf.token === a.token, 'setWebhook mit dem Token des Nutzers');
    assert.equal(aufruf.redirect, 'error');
    assert.equal(aufruf.signal, true);
    assert.match(String(aufruf.koerper.url), new RegExp(`^${BASIS}/api/telegram/hook/[A-Za-z0-9_-]{32}$`));
    assert.ok(/^[A-Za-z0-9_-]{43}$/.test(String(aufruf.koerper.secret_token)), 'Secret: 32 Bytes base64url');
    assert.deepEqual(aufruf.koerper.allowed_updates, ['message', 'callback_query']);
    assert.equal(aufruf.koerper.drop_pending_updates, true);
    const hookId = String(aufruf.koerper.url).split('/').at(-1)!;
    const secret = String(aufruf.koerper.secret_token);
    const zuordnung = (await a.h.global.get(`hook:${hookId}`)) as Record<string, unknown>;
    assert.equal(zuordnung.nutzerId, 'alice');
    assert.match(String(zuordnung.secretHash), /^[0-9a-f]{64}$/);
    assert.deepEqual(await a.h.speicherVon('alice').get('hook'), { hookId, seit: a.h.uhr.jetzt });
    keinLeck(a, secret);

    const zweit = await richteEin(a);
    assert.notEqual(zweit.hookId, hookId);
    assert.equal(await a.h.global.get(`hook:${hookId}`), undefined, 'alte Zuordnung geloescht');
    assert.deepEqual(await a.h.global.liste('hook:'), [`hook:${zweit.hookId}`]);
    assert.equal((await hook(a, { hookId, secret }, nachricht(42, 'x'))).status, 401, 'der alte Hook gilt nicht mehr');
});

test('setWebhook abgelehnt oder nicht erreichbar: fester Code, kein Token und keine URL in Antwort oder Log, keine Zuordnung', async () => {
    const a = aufbau();
    a.h.api.antworten.set('setWebhook', { status: 401, json: { ok: false, description: `bad token ${a.token}` } });
    const abgelehnt = await rufe(a, 'POST', '/webhook');
    assert.equal(abgelehnt.status, 502);
    assert.deepEqual(abgelehnt.json, { fehler: 'telegram_abgelehnt' });

    a.h.api.antworten.set('setWebhook', { status: 200, json: { ok: false } });
    assert.deepEqual((await rufe(a, 'POST', '/webhook')).json, { fehler: 'telegram_abgelehnt' });

    a.h.api.werfen.add('setWebhook');
    const weg = await rufe(a, 'POST', '/webhook');
    assert.equal(weg.status, 502);
    assert.deepEqual(weg.json, { fehler: 'telegram_nicht_erreichbar' });

    assert.deepEqual(await a.h.global.liste(''), [], 'keine Zuordnung ohne ok von Telegram');
    assert.equal(await a.h.speicherVon('alice').get('hook'), undefined);
    assert.ok(a.h.logs.length > 0);
    for (const l of a.h.logs) assert.doesNotMatch(l.text, /api\.telegram\.org|bot[0-9]/);
    keinLeck(a);

    // Ein Wert ohne die Form eines Bot-Tokens geht in keine URL.
    const b = aufbau(false);
    b.h.tokens.set('alice', 'kein/token?x');
    assert.deepEqual((await rufe(b, 'POST', '/webhook')).json, { fehler: 'schluessel_ungueltig' });
    assert.equal(b.h.api.aufrufe.length, 0);
});

test('Webhook-Eingang: ohne, mit falschem Secret und mit unbekannter hookId dieselbe Antwort 401 {}; Koerper ungelesen', async () => {
    const a = aufbau();
    const ziel = await gebunden(a);
    const faelle = [
        await hook(a, { hookId: ziel.hookId }, nachricht(42, 'ohne Secret')),
        await hook(a, { hookId: ziel.hookId, secret: '' }, nachricht(42, 'leeres Secret')),
        await hook(a, { hookId: ziel.hookId, secret: `${ziel.secret}x` }, nachricht(42, 'falsches Secret')),
        await hook(a, { hookId: ziel.hookId, secret: ziel.secret.slice(0, -1) }, nachricht(42, 'kuerzer')),
        await hook(a, { hookId: 'A'.repeat(32), secret: ziel.secret }, nachricht(42, 'unbekannte hookId')),
        await hook(a, { hookId: '../x', secret: ziel.secret }, nachricht(42, 'kaputte hookId')),
    ];
    for (const f of faelle) {
        assert.equal(f.status, 401);
        assert.deepEqual(f.json, {});
        assert.equal(f.gelesen, 0, 'der Koerper wird nicht gelesen');
    }
    assert.deepEqual(eingangsSchluessel(a), []);
    const echt = await hook(a, ziel, nachricht(42, 'richtig'));
    assert.equal(echt.status, 200);
    assert.equal(eingangsSchluessel(a).length, 1);
});

test('Webhook-Eingang: fremder Chat wird still verworfen (kein Eintrag), edited_message ebenso', async () => {
    const a = aufbau();
    const ziel = await gebunden(a, 42);
    const fremd = await hook(a, ziel, nachricht(99, 'hallo'));
    assert.equal(fremd.status, 200);
    assert.deepEqual(fremd.json, {});
    const bearbeitet = await hook(a, ziel, { update_id: 5, edited_message: nachricht(42, 'neu').message });
    assert.deepEqual(bearbeitet.json, {});
    const rueckfrageFremd = await hook(a, ziel, {
        update_id: 6,
        callback_query: { id: 'cb1', from: { id: 9 }, data: 'x', message: { chat: { id: 99, type: 'private' } } },
    });
    assert.deepEqual(rueckfrageFremd.json, {});
    assert.deepEqual(eingangsSchluessel(a), []);
});

test('Bindung: /start <code> bindet genau einmal; zweiter /start mit demselben Code bindet nicht', async () => {
    const a = aufbau();
    const ziel = await richteEin(a);
    const codeAntwort = await rufe(a, 'POST', '/code');
    const c = json(codeAntwort);
    const code = String(c.code);
    assert.ok(/^[A-Za-z0-9_-]{16}$/.test(code), 'Code: 12 Bytes base64url');
    assert.ok(c.befehl === `/start ${code}`, 'befehl');
    assert.ok(c.link === `https://t.me/test_bot?start=${code}`, 'link mit Botname');
    assert.equal(c.ablauf, a.h.uhr.jetzt + 10 * 60_000);
    assert.ok(!a.h.speicherVon('alice').dump().includes(code), 'nur der Hash des Codes liegt im Speicher');
    assert.equal(json(await rufe(a, 'GET', '/status')).bindung !== null, true);

    const erst = await hook(a, ziel, nachricht(42, `/start ${code}`));
    assert.deepEqual(erst.json, { method: 'sendMessage', chat_id: 42, text: 'Verbunden mit SlopDogs.' });
    const zweit = await hook(a, ziel, nachricht(43, `/start ${code}`));
    assert.deepEqual(zweit.json, {});
    const status = json(await rufe(a, 'GET', '/status'));
    assert.deepEqual(
        (status.chats as Array<{ id: number }>).map((x) => x.id),
        [42],
    );
    assert.equal(status.bindung, null);
    assert.deepEqual(eingangsSchluessel(a), [], '/start ist kein Eingang');

    // /start@botname <code> aus einem zweiten privaten Chat
    const code2 = await holeCode(a);
    const zweiter = await hook(a, ziel, nachricht(43, `/start@test_bot ${code2}`));
    assert.equal(json(zweiter).chat_id, 43);
    const chats = json(await rufe(a, 'GET', '/status')).chats as Array<{ id: number; titel: string; art: string }>;
    assert.deepEqual(
        chats.map((x) => [x.id, x.titel, x.art]),
        [
            [42, 'Eve', 'private'],
            [43, 'Eve', 'private'],
        ],
    );
    keinLeck(a);
});

test('Bindung: zwei gleichzeitige /start mit demselben Code binden genau einen Chat', async () => {
    const a = aufbau();
    const ziel = await richteEin(a);
    const code = await holeCode(a);
    const [x, y] = await Promise.all([hook(a, ziel, nachricht(50, `/start ${code}`)), hook(a, ziel, nachricht(51, `/start ${code}`))]);
    const gebundenAntworten = [x, y].filter((r) => json(r).method === 'sendMessage');
    assert.equal(gebundenAntworten.length, 1);
    const chats = [...a.h.speicherVon('alice').daten.keys()].filter((k) => k.startsWith('chat:'));
    assert.equal(chats.length, 1);
});

test('Bindung: abgelaufener Code bindet nicht; ohne Webhook gibt es keinen Code', async () => {
    const a = aufbau();
    const ohne = await rufe(a, 'POST', '/code');
    assert.equal(ohne.status, 409);
    assert.deepEqual(ohne.json, { fehler: 'kein_webhook' });

    const ziel = await richteEin(a);
    const code = await holeCode(a);
    a.h.uhr.jetzt += 10 * 60_000 + 1;
    const spaet = await hook(a, ziel, nachricht(42, `/start ${code}`));
    assert.deepEqual(spaet.json, {});
    assert.equal(await a.h.speicherVon('alice').get('chat:42'), undefined);
    assert.equal(json(await rufe(a, 'GET', '/status')).bindung, null);
});

test('Bindung (N4): falsche Codes von Fremden aendern nichts am offenen Code; nur der richtige bindet', async () => {
    const a = aufbau();
    const ziel = await richteEin(a);
    const code = await holeCode(a);
    const vorher = await a.h.speicherVon('alice').get('bindung');
    for (let i = 0; i < 50; i++) {
        a.h.uhr.jetzt += 1_000; // unter der Drossel je hookId bleiben
        assert.deepEqual((await hook(a, ziel, nachricht(100 + i, `/start falsch${i}`))).json, {});
    }
    assert.deepEqual(await a.h.speicherVon('alice').get('bindung'), vorher, 'der offene Code ist unveraendert');
    assert.equal(json(await hook(a, ziel, nachricht(42, `/start ${code}`))).method, 'sendMessage');
    assert.ok(await a.h.speicherVon('alice').get('chat:42'));

    // Ein abgelaufener Code: ein fremdes /start loescht nichts — auch keinen inzwischen neu geholten Code.
    await holeCode(a);
    a.h.uhr.jetzt += 10 * 60_000 + 1;
    assert.deepEqual((await hook(a, ziel, nachricht(66, '/start irgendwas'))).json, {});
    assert.ok(await a.h.speicherVon('alice').get('bindung'), 'der abgelaufene Eintrag bleibt, bis ein neuer Code ihn ersetzt');
    const neu = await holeCode(a);
    assert.equal(json(await hook(a, ziel, nachricht(43, `/start ${neu}`))).method, 'sendMessage');
});

test('Bindung: hoechstens 5 Chats; der Code bleibt dann gueltig', async () => {
    const a = aufbau();
    const ziel = await richteEin(a);
    for (let i = 1; i <= 5; i++) {
        const code = await holeCode(a);
        assert.equal(json(await hook(a, ziel, nachricht(i, `/start ${code}`))).text, 'Verbunden mit SlopDogs.');
    }
    const code = await holeCode(a);
    const voll = json(await hook(a, ziel, nachricht(6, `/start ${code}`)));
    assert.equal(voll.method, 'sendMessage');
    assert.match(String(voll.text), /schon 5 Chats/);
    assert.equal(await a.h.speicherVon('alice').get('chat:6'), undefined);
    assert.ok(await a.h.speicherVon('alice').get('bindung'));
    assert.deepEqual(json(await rufe(a, 'DELETE', '/chat/:chatId', { params: { chatId: '3' } })), { ok: true, entfernt: true });
    assert.equal(json(await hook(a, ziel, nachricht(6, `/start ${code}`))).text, 'Verbunden mit SlopDogs.');
});

test('B2: nur private Chats, in denen das Gegenueber selbst schreibt — Gruppen, Supergruppen, Kanaele still verworfen', async () => {
    const a = aufbau();
    const ziel = await richteEin(a);
    const code = await holeCode(a);
    const start = (chat: Record<string, unknown>, von: number | null) => ({
        update_id: ++updateZaehler,
        message: { chat, ...(von === null ? {} : { from: { id: von } }), text: `/start ${code}` },
    });
    for (const update of [
        start({ id: -1001, type: 'group', title: 'G' }, 7),
        start({ id: -1002, type: 'supergroup', title: 'S' }, 7),
        start({ id: -1003, type: 'channel', title: 'K' }, 7),
        start({ id: 77, type: 'private' }, 78),
        start({ id: 77, type: 'private' }, null),
        start({ id: 77 }, 77),
        { update_id: ++updateZaehler, channel_post: { chat: { id: -1003, type: 'channel' }, text: `/start ${code}` } },
    ]) {
        assert.deepEqual((await hook(a, ziel, update)).json, {});
    }
    const s = a.h.speicherVon('alice');
    assert.deepEqual(await s.liste('chat:'), [], 'kein Chat gebunden');
    assert.ok(await s.get('bindung'), 'der Code bleibt offen');
    assert.equal(json(await hook(a, ziel, nachricht(42, `/start ${code}`))).method, 'sendMessage');

    // Auch ein (gepflanzter) Gruppen-Eintrag nimmt nichts an; im privaten Chat nur das Gegenueber, auch beim Knopf.
    await s.set('chat:-1001', { id: -1001, titel: 'G', art: 'group', seit: 1 });
    await hook(a, ziel, nachricht(-1001, 'aus der Gruppe'));
    await hook(a, ziel, { update_id: ++updateZaehler, message: { chat: { id: 42, type: 'private' }, from: { id: 9 }, text: 'fremd' } });
    const knopfFremd = await hook(a, ziel, {
        update_id: ++updateZaehler,
        callback_query: { id: 'cb-x', from: { id: 9 }, data: 'x', message: { chat: { id: 42, type: 'private' } } },
    });
    assert.deepEqual(knopfFremd.json, {});
    assert.deepEqual(eingangsSchluessel(a), []);
    await hook(a, ziel, nachricht(42, 'echt'));
    assert.equal(eingangsSchluessel(a).length, 1);
});

test('C6: Drossel je hookId vor der Secret-Pruefung — 60 je Minute, dann 429 ohne Speicherzugriff', async () => {
    const a = aufbau();
    const ziel = await gebunden(a);
    let gelesen = 0;
    const get = a.h.global.get.bind(a.h.global);
    a.h.global.get = async (k: string) => {
        gelesen++;
        return get(k);
    };
    for (let i = 0; i < 58; i++) assert.equal((await hook(a, ziel, nachricht(42, `n${i}`))).status, 200);
    assert.equal((await hook(a, { hookId: ziel.hookId, secret: 'falsch' }, nachricht(42, 'x'))).status, 401);
    const vorher = gelesen;
    const gedrosselt = await hook(a, ziel, nachricht(42, 'zu viel'));
    assert.equal(gedrosselt.status, 429);
    assert.deepEqual(gedrosselt.json, {});
    assert.ok(Number(gedrosselt.kopf?.['retry-after']) >= 1);
    assert.equal(gedrosselt.gelesen, 0, 'Koerper ungelesen');
    assert.equal(gelesen, vorher, 'keine Zuordnung gelesen');
    a.h.uhr.jetzt += 60_000;
    assert.equal((await hook(a, ziel, nachricht(42, 'wieder'))).status, 200);
});

test('C6: Drossel je Quelle zaehlt nur Abweisungen und gilt nur fuer unbekannte hookIds — fremde Abweisungen stoppen keine Zustellung', async () => {
    const a = aufbau();
    const ziel = await gebunden(a);
    const fremd = (i: number) => `${'B'.repeat(30)}${String(i).padStart(2, '0')}`;
    let gelesen = 0;
    const get = a.h.global.get.bind(a.h.global);
    a.h.global.get = async (k: string) => {
        gelesen++;
        return get(k);
    };
    for (let i = 0; i < 30; i++) assert.equal((await hook(a, ziel, nachricht(42, `t${i}`), { quelle: 'telegram' })).status, 200);
    // Jemand laesst Telegram (dieselbe Adresse) an erfundene oder tote hookIds liefern.
    for (let i = 0; i < 20; i++) {
        assert.equal((await hook(a, { hookId: fremd(i), secret: 'x' }, {}, { quelle: 'telegram' })).status, 401);
    }
    const vorher = gelesen;
    const unbekannt = await hook(a, { hookId: fremd(99), secret: 'x' }, {}, { quelle: 'telegram' });
    assert.equal(unbekannt.status, 429, 'unbekannte hookId aus der gesperrten Quelle');
    assert.ok(Number(unbekannt.kopf?.['retry-after']) >= 1);
    assert.equal((await hook(a, { hookId: 'kurz', secret: 'x' }, {}, { quelle: 'telegram' })).status, 429);
    assert.equal(gelesen, vorher, 'gesperrt: kein Speicherzugriff');
    assert.equal((await hook(a, ziel, nachricht(42, 'weiter'), { quelle: 'telegram' })).status, 200, 'bekannter Hook mit Secret');
    assert.equal((await hook(a, { hookId: ziel.hookId, secret: 'falsch' }, {}, { quelle: 'telegram' })).status, 401);

    // Ein neu eingerichteter Hook ist sofort bekannt; ein getrennter nicht mehr.
    a.h.tokens.set('bob', neuesToken());
    const bobHook = await route(a.p, 'POST', '/webhook').behandle(anfrage({ nutzerId: 'bob' }));
    assert.equal(bobHook.status, 200);
    const aufruf = a.h.api.aufrufeVon('setWebhook').at(-1)!;
    const bob = { hookId: String(aufruf.koerper.url).split('/').at(-1)!, secret: String(aufruf.koerper.secret_token) };
    assert.equal((await hook(a, bob, nachricht(5, 'hallo'), { quelle: 'telegram' })).status, 200);
    await route(a.p, 'POST', '/trennen').behandle(anfrage({ nutzerId: 'bob' }));
    assert.equal((await hook(a, bob, nachricht(5, 'tot'), { quelle: 'telegram' })).status, 429);

    // Neustart: vor start() ist der Hook unbekannt, start() liest das Verzeichnis.
    const neu = erzeugeTelegramPlugin(a.h.host);
    const neuHook = (z: { hookId: string; secret: string }, q: string) =>
        route(neu, 'POST', '/hook/:hookId').behandle(
            anfrage({
                nutzerId: null,
                params: { hookId: z.hookId },
                roh: rohKoerper(JSON.stringify(nachricht(42, 'x'))).roh,
                kopf: { 'x-telegram-bot-api-secret-token': z.secret },
                quelle: q,
            }),
        );
    for (let i = 0; i < 20; i++) await neuHook({ hookId: fremd(i), secret: 'x' }, 'telegram');
    assert.equal((await neuHook(ziel, 'telegram')).status, 429, 'vor start() unbekannt');
    await neu.start!();
    assert.equal((await neuHook(ziel, 'telegram')).status, 200, 'nach start() bekannt');

    a.h.uhr.jetzt += 60_000;
    assert.equal((await hook(a, { hookId: fremd(99), secret: 'x' }, {}, { quelle: 'telegram' })).status, 401, 'nach einer Minute frei');
});

test('C8: Eingaenge laufen nach 7 Tagen ab — beim Einlegen geloescht, ein voller Eingang aus Abgelaufenem blockiert nicht', async () => {
    const a = aufbau();
    const ziel = await gebunden(a);
    const s = a.h.speicherVon('alice');
    const tag = 24 * 60 * 60_000;
    const start = a.h.uhr.jetzt;
    // 199 alte (8 Tage), dazu ein unlesbarer und ein junger Eintrag; die IDs sortieren nicht nach Alter.
    for (let i = 1; i <= 199; i++)
        await s.set(`eingang:${String(1000 + i).padStart(15, '0')}`, { updateId: 1000 + i, ts: start - 8 * tag });
    await s.set('eingang:000000000000001', { updateId: 1, ts: start - tag });
    await s.set('eingang:000000000000002', { updateId: 3, ts: start });
    assert.equal(eingangsSchluessel(a).length, 201);
    const ablage = a.p.zugang.ablage('alice')!;
    assert.equal(await ablage.eingang(TelegramUpdateId.aus(1001)!), null, 'abgelaufen ist unsichtbar');
    assert.ok(await ablage.eingang(TelegramUpdateId.aus(1)!));

    assert.equal((await hook(a, ziel, { ...nachricht(42, 'neu'), update_id: 5000 })).status, 200);
    assert.deepEqual(eingangsSchluessel(a), ['eingang:000000000000001', 'eingang:000000000005000']);

    a.h.uhr.jetzt = start + 7 * tag - 1;
    await hook(a, ziel, { ...nachricht(42, 'noch einer'), update_id: 5001 });
    assert.deepEqual(eingangsSchluessel(a), ['eingang:000000000005000', 'eingang:000000000005001'], 'aelter als 7 Tage: weg');
    a.h.uhr.jetzt = start + 7 * tag;
    await hook(a, ziel, { ...nachricht(42, 'und noch einer'), update_id: 5002 });
    assert.deepEqual(eingangsSchluessel(a), ['eingang:000000000005001', 'eingang:000000000005002'], 'genau 7 Tage: weg');
});

test('Webhook-Eingang: Koerper ueber 64 KB und kaputtes JSON werden mit 200 {} verworfen', async () => {
    const a = aufbau();
    const ziel = await gebunden(a);
    const gross = JSON.stringify(nachricht(42, 'x'.repeat(70 * 1024)));
    const zuGross = await hook(a, ziel, null, { roh: gross });
    assert.equal(zuGross.status, 200);
    assert.deepEqual(zuGross.json, {});
    assert.ok(zuGross.gelesen <= 5, 'Lesen bricht an der Grenze ab');
    const angesagt = await hook(a, ziel, null, { roh: '{}', kopf: { 'content-length': String(100 * 1024) } });
    assert.deepEqual(angesagt.json, {});
    assert.equal(angesagt.gelesen, 0);
    const kaputt = await hook(a, ziel, null, { roh: '{"update_id": 1, "message": ' });
    assert.equal(kaputt.status, 200);
    assert.deepEqual(kaputt.json, {});
    assert.deepEqual(eingangsSchluessel(a), []);
    for (const l of a.h.logs) assert.doesNotMatch(l.text, /xxxx|update_id/, 'nie den Koerper loggen');
});

test('Webhook-Eingang: Text, Bildunterschrift, Sprache, Foto, Knopf — gekappt, nur Meta-Daten, je Update ein Eintrag', async () => {
    const a = aufbau();
    const ziel = await gebunden(a);
    const langer = '😀'.repeat(5000);
    await hook(a, ziel, {
        update_id: 7,
        message: { chat: { id: 42, type: 'private' }, from: { id: 42, first_name: 'E'.repeat(100) }, text: langer },
    });
    await hook(a, ziel, {
        update_id: 8,
        message: {
            chat: { id: 42, type: 'private' },
            from: { id: 42, username: 'eve' },
            voice: { file_id: 'V1', file_size: 1234, mime_type: 'audio/ogg', duration: 3 },
        },
    });
    await hook(a, ziel, {
        update_id: 9,
        message: {
            chat: { id: 42, type: 'private' },
            from: { id: 42 },
            caption: 'Bild',
            photo: [
                { file_id: 'klein', file_size: 10 },
                { file_id: 'gross', file_size: 99 },
            ],
        },
    });
    const knopf = await hook(a, ziel, {
        update_id: 10,
        callback_query: {
            id: 'cb-7',
            from: { id: 42, first_name: 'Eve' },
            data: 'd'.repeat(100),
            message: { chat: { id: 42, type: 'private' }, from: { id: 1, is_bot: true } },
        },
    });
    assert.deepEqual(knopf.json, { method: 'answerCallbackQuery', callback_query_id: 'cb-7' });
    await hook(a, ziel, { update_id: 11, message: { chat: { id: 42, type: 'private' }, from: { id: 42 }, sticker: { file_id: 'S' } } });

    const s = a.h.speicherVon('alice');
    assert.deepEqual(eingangsSchluessel(a), [
        'eingang:000000000000007',
        'eingang:000000000000008',
        'eingang:000000000000009',
        'eingang:000000000000010',
        'eingang:000000000000011',
    ]);
    const text = (await s.get('eingang:000000000000007')) as Record<string, any>;
    assert.equal(text.art, 'text');
    assert.equal(Array.from(text.text as string).length, 4096);
    assert.equal(Array.from(text.von.name as string).length, 64);
    assert.equal(text.chatId, 42);
    assert.equal(text.ts, a.h.uhr.jetzt);
    assert.deepEqual(await s.get('eingang:000000000000008'), {
        updateId: 8,
        chatId: 42,
        von: { id: 42, name: 'eve' },
        art: 'sprache',
        datei: { typ: 'voice', fileId: 'V1', groesse: 1234, mime: 'audio/ogg' },
        ts: a.h.uhr.jetzt,
    });
    const foto = (await s.get('eingang:000000000000009')) as Record<string, any>;
    assert.equal(foto.art, 'foto');
    assert.equal(foto.text, 'Bild');
    assert.deepEqual(foto.datei, { typ: 'photo', fileId: 'gross', groesse: 99 });
    const k = (await s.get('eingang:000000000000010')) as Record<string, any>;
    assert.equal(k.art, 'knopf');
    assert.equal(k.daten, 'd'.repeat(64));
    assert.equal(((await s.get('eingang:000000000000011')) as Record<string, any>).art, 'sonstiges');
    assert.equal(a.h.api.aufrufeVon('getFile').length, 0, 'nie Inhalte laden');
});

test('Webhook-Eingang: hoechstens 200 offene Eingaenge je Nutzer, darueber verworfen', async () => {
    const a = aufbau();
    const ziel = await gebunden(a);
    const s = a.h.speicherVon('alice');
    for (let i = 1; i <= 199; i++) await s.set(`eingang:${String(i).padStart(15, '0')}`, { updateId: i, ts: a.h.uhr.jetzt });
    await hook(a, ziel, { update_id: 500, message: { chat: { id: 42, type: 'private' }, from: { id: 42 }, text: 'Nr. 200' } });
    assert.equal(eingangsSchluessel(a).length, 200);
    const zuViel = await hook(a, ziel, {
        update_id: 501,
        message: { chat: { id: 42, type: 'private' }, from: { id: 42 }, text: 'Nr. 201' },
    });
    assert.equal(zuViel.status, 200);
    assert.equal(eingangsSchluessel(a).length, 200);
    assert.equal(await s.get('eingang:000000000000501'), undefined);
});

test('Webhook-Eingang: unpassende update_id oder chat.id wird verworfen; eine Stoerung im Speicher wird 200 {}', async () => {
    const a = aufbau();
    const ziel = await gebunden(a);
    for (const update of [
        { update_id: -1, message: { chat: { id: 42, type: 'private' }, from: { id: 42 }, text: 'x' } },
        { update_id: 1e16, message: { chat: { id: 42, type: 'private' }, from: { id: 42 }, text: 'x' } },
        { update_id: 1.5, message: { chat: { id: 42, type: 'private' }, from: { id: 42 }, text: 'x' } },
        { update_id: 3, message: { chat: { id: '42; drop' }, text: 'x' } },
        { update_id: 4, message: { chat: { id: 2 ** 60 }, text: 'x' } },
        [1, 2, 3],
        'text',
    ]) {
        assert.deepEqual((await hook(a, ziel, update)).json, {});
    }
    assert.deepEqual(eingangsSchluessel(a), []);
    const s = a.h.speicherVon('alice');
    const set = s.set.bind(s);
    s.set = async () => {
        throw new Error('Speicher kaputt');
    };
    const gestoert = await hook(a, ziel, nachricht(42, 'x'));
    assert.equal(gestoert.status, 200);
    assert.deepEqual(gestoert.json, {});
    s.set = set;
});

test('Ratenlimit: /code und /webhook hoechstens 10 je Minute je Nutzer', async () => {
    const a = aufbau();
    await richteEin(a);
    for (let i = 0; i < 10; i++) assert.equal((await rufe(a, 'POST', '/code')).status, 200);
    const zuViel = await rufe(a, 'POST', '/code');
    assert.equal(zuViel.status, 429);
    assert.deepEqual(zuViel.json, { fehler: 'ratenlimit' });
    assert.ok(Number(zuViel.kopf?.['retry-after']) >= 1);
    for (let i = 0; i < 9; i++) await rufe(a, 'POST', '/webhook');
    assert.equal((await rufe(a, 'POST', '/webhook')).status, 429);
    assert.equal((await rufe(a, 'POST', '/code', { nutzerId: 'bob' })).status, 409, 'bob hat sein eigenes Limit');
    a.h.uhr.jetzt += 60_000;
    assert.equal((await rufe(a, 'POST', '/code')).status, 200);
});

test('Chat entfernen: DELETE /chat/:chatId; ungueltige ID 400', async () => {
    const a = aufbau();
    const ziel = await gebunden(a, 42);
    assert.deepEqual((await rufe(a, 'DELETE', '/chat/:chatId', { params: { chatId: '42' } })).json, { ok: true, entfernt: true });
    assert.deepEqual((await rufe(a, 'DELETE', '/chat/:chatId', { params: { chatId: '42' } })).json, { ok: true, entfernt: false });
    assert.equal((await rufe(a, 'DELETE', '/chat/:chatId', { params: { chatId: 'x:1' } })).status, 400);
    await hook(a, ziel, nachricht(42, 'nach dem Entfernen'));
    assert.deepEqual(eingangsSchluessel(a), []);
});

test('Trennen und vergissNutzer: deleteWebhook, Zuordnung weg, Speicher leer; der alte Hook weist ab', async () => {
    const a = aufbau();
    const ziel = await gebunden(a);
    await hook(a, ziel, nachricht(42, 'vorher'));
    a.h.api.werfen.add('deleteWebhook');
    const antwort = await rufe(a, 'POST', '/trennen');
    assert.deepEqual(antwort.json, { ok: true });
    assert.equal(a.h.api.aufrufeVon('deleteWebhook').length, 1);
    assert.deepEqual(await a.h.global.liste(''), []);
    assert.equal(a.h.speicherVon('alice').daten.size, 0);
    assert.equal((await hook(a, ziel, nachricht(42, 'danach'))).status, 401);

    const b = aufbau();
    const zielB = await gebunden(b);
    await b.p.vergissNutzer!('alice');
    assert.deepEqual(await b.h.global.liste(''), []);
    assert.equal(b.h.speicherVon('alice').daten.size, 0);
    assert.equal((await hook(b, zielB, nachricht(42, 'danach'))).status, 401);
    keinLeck(a, ziel.secret);
    keinLeck(b, zielB.secret);
});

test('host.fetch wird am Host aufgerufen (this bleibt der Host)', async () => {
    const h = fakeTelegramHost();
    const api = h.api;
    let gebunden = 0;
    const host = {
        ...h.host,
        fetch: function (this: unknown, url: string | URL | Request, init?: RequestInit) {
            if (this === host) gebunden++;
            return api.fetch(url, init);
        } as typeof fetch,
    };
    const p = erzeugeTelegramPlugin(host);
    h.tokens.set('alice', neuesToken());
    const a: Aufbau = { h, p, token: h.tokens.get('alice')!, antworten: [] };
    assert.equal((await rufe(a, 'POST', '/webhook')).status, 200);
    assert.ok(gebunden >= 1);
    assert.equal(gebunden, api.aufrufe.length);
});

test('Aelterer Server ohne Plugin-Speicher: Routen 503 nicht_verfuegbar, Webhook 401', async () => {
    const h = fakeTelegramHost(['speicher', 'speicherGlobal']);
    const p = erzeugeTelegramPlugin(h.host);
    const status = await p.routen!.find((r) => r.pfad === '/status')!.behandle(anfrage());
    assert.equal(status.status, 503);
    assert.deepEqual(status.json, { fehler: 'nicht_verfuegbar' });
    const eingang = await p
        .routen!.find((r) => r.pfad === '/hook/:hookId')!
        .behandle(anfrage({ nutzerId: null, params: { hookId: 'A'.repeat(32) }, kopf: { 'x-telegram-bot-api-secret-token': 'x' } }));
    assert.equal(eingang.status, 401);
    const ohneNutzer = await p.routen!.find((r) => r.pfad === '/status')!.behandle(anfrage({ nutzerId: null }));
    assert.equal(ohneNutzer.status, 401);
});

test('Altbestand vor der ersten Einrichtung (chat, bindung, eingang) verfaellt mit dem ersten Webhook', async () => {
    const a = aufbau();
    const s = a.h.speicherVon('alice');
    await s.set('chat:42', { id: 42, titel: 'x', art: 'private', seit: 1 });
    await s.set('chat:7', { id: 99, titel: 'x', art: 'private', seit: 1 });
    await s.set('bindung', { codeHash: 'a'.repeat(64), ablauf: a.h.uhr.jetzt + 60_000 });
    await s.set('eingang:000000000000001', { updateId: 1, ts: a.h.uhr.jetzt });
    await richteEin(a);
    assert.equal(await s.get('chat:42'), undefined);
    assert.equal(await s.get('chat:7'), undefined);
    assert.equal(await s.get('bindung'), undefined);
    assert.deepEqual(eingangsSchluessel(a), []);
    const status = json(await rufe(a, 'GET', '/status'));
    assert.deepEqual(status.chats, []);
    assert.equal(status.bindung, null);
});

test('Neue Einrichtung mit eigener Zuordnung laesst gebundene Chats stehen', async () => {
    const a = aufbau();
    await gebunden(a);
    await richteEin(a);
    assert.ok(await a.h.speicherVon('alice').get('chat:42'));
});

test('Hook-Eintrag ohne passende Zuordnung gilt als Altbestand', async () => {
    const a = aufbau();
    const s = a.h.speicherVon('alice');
    await s.set('hook', { hookId: 'A'.repeat(32), seit: 1 });
    await s.set('chat:42', { id: 42, titel: 'x', art: 'private', seit: 1 });
    await richteEin(a);
    assert.equal(await s.get('chat:42'), undefined);
});

test('Gepflanzte Eintraege mit falscher Form zaehlen nicht als gebunden oder als Bindung', async () => {
    const a = aufbau();
    await richteEin(a);
    const s = a.h.speicherVon('alice');
    await s.set('chat:42', { id: 43, titel: 'x', art: 'private', seit: 1 });
    await s.set('chat:5', true);
    await s.set('chat:6', { id: 6, titel: 1, art: 'private', seit: 1 });
    await s.set('bindung', { codeHash: 'klartext', ablauf: a.h.uhr.jetzt + 60_000 });
    const status = json(await rufe(a, 'GET', '/status'));
    assert.deepEqual(status.chats, []);
    assert.equal(status.bindung, null);
});
