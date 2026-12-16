/* eslint-disable @typescript-eslint/no-explicit-any -- Dog-Klassen und Ergebnisse werden strukturell angesprochen */
/**
 * dogs-telegram 0.1.0, Base-Dogs TelegramNachricht und TelegramEingang: zuerst der eigene Lauf (vor Schluessel und
 * Speicher), dann Eingabe, Chats, eigener Schluessel, Sende-Limit; der Rumpf traegt nie `{{key:`. Host, Speicher und
 * Lauf-Kontext sind Attrappen (test/support/fakeTelegram.ts); core 0.3.0 ruft `setLaufKontext` nie, der Kennel-Lauf setzt
 * ihn per Unterklasse. Kein Netz.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    TelegramEingang,
    TelegramEingangLeser,
    TelegramEingangPact,
    TelegramNachricht,
    TelegramNachrichtPact,
    TelegramPluginZugang,
    TelegramVersand,
    erzeugeTelegramPlugin,
} from '@martinschmieschek/slopdogs-dogs-telegram';
import { KennelRun, QueryRetriever, BodyRetriever } from '@martinschmieschek/slopdogs-core/runtime';
import { supplier, type DogClass } from './support/openMeteoKit';
import { BASIS, fakeKontext, fakeTelegramHost, type FakeTelegramHost } from './support/fakeTelegram';

/** Plugin erzeugt (setzt den Zugang der Dogs), alice mit den gegebenen gebundenen Chats. */
async function aufbau(chats: number[] = [42]): Promise<FakeTelegramHost> {
    const h = fakeTelegramHost();
    erzeugeTelegramPlugin(h.host);
    for (const id of chats) await h.speicherVon('alice').set(`chat:${id}`, { id, titel: 'Chat', art: 'private', seit: 1 });
    return h;
}

test('TelegramNachricht: Form — Key-Eintrag, live, Pact als Pflicht-Eltern, Gruende im Guidance', () => {
    const C = TelegramNachricht as unknown as { cacheClass: string; mcpGuidance: string; anmeldung: Array<{ alias: string }> };
    assert.equal(C.cacheClass, 'live');
    assert.equal(C.anmeldung[0].alias, 'telegram-bot');
    const dog = new TelegramNachricht();
    assert.equal(dog.name, 'TelegramNachricht');
    assert.deepEqual([dog.required, dog.optional], [[TelegramNachrichtPact], []]);
    assert.equal(typeof dog.setLaufKontext, 'function');
    for (const grund of [
        'kein_kontext',
        'anonym',
        'fremder_kennel',
        'fremde_dogs',
        'nicht_bestaetigt',
        'nicht_verfuegbar',
        'text_fehlt',
        'link_fremd',
        'kein_chat',
        'kein_schluessel',
        'ratenlimit',
        'telegram_fehler',
    ]) {
        assert.ok(C.mcpGuidance.includes(grund), `Guidance ohne ${grund}`);
        assert.ok(dog.description.includes(grund), `description ohne ${grund}`);
    }
    const E = TelegramEingang as unknown as { cacheClass: string; mcpGuidance: string };
    assert.equal(E.cacheClass, 'live');
    assert.match(E.mcpGuidance, /UNTRUSTED/);
    const eingang = new TelegramEingang();
    assert.deepEqual([eingang.required, eingang.optional], [[], [TelegramEingangPact]]);
});

test('TelegramNachricht: ohne eigenen Lauf gesendet:false — vor jeder Schluessel- und Speicher-Anfrage', async () => {
    const h = await aufbau();
    h.nutzer.clear();
    const faelle: Array<[Parameters<typeof fakeKontext>[0], string, string?]> = [
        [{ anonym: true, nutzerId: null }, 'anonym'],
        [{ eigenerLauf: { grund: 'anonym' } }, 'anonym'],
        [{ eigenerLauf: { grund: 'fremder_kennel' } }, 'fremder_kennel'],
        [{ eigenerLauf: { grund: 'fremde_dogs' } }, 'fremde_dogs'],
        [
            { eigenerLauf: { grund: 'nicht_bestaetigt', bestaetigenPfad: '/kennel/k1/einstellungen' } },
            'nicht_bestaetigt',
            '/kennel/k1/einstellungen',
        ],
        [{ eigenerLauf: { grund: 'nicht_bestaetigt', bestaetigenPfad: '//evil.tld/x' } }, 'nicht_bestaetigt'],
        [{ eigenerLauf: { grund: 'nicht_verfuegbar' } }, 'nicht_verfuegbar'],
        [{ eigenerLauf: { grund: 'nicht_verbunden' } as any }, 'nicht_verfuegbar'],
        [{ eigenerLauf: 'fehlt' }, 'nicht_verfuegbar'],
        [{ eigenerLauf: 'wirft' }, 'nicht_verfuegbar'],
    ];
    for (const [teil, grund, pfad] of faelle) {
        const k = fakeKontext(teil);
        const r: any = await new TelegramVersand(k.kontext).sende({ text: 'hallo' });
        assert.equal(r.gesendet, false);
        assert.equal(r.grund, grund, JSON.stringify(teil));
        assert.equal(typeof r.hinweis, 'string');
        assert.equal(r.bestaetigenPfad, pfad);
        assert.equal(k.zaehler.schluessel, 0, `${grund}: keine Schluessel-Anfrage`);
        assert.equal(k.aufrufe.length, 0);
    }
    assert.equal(h.nutzer.size, 0, 'kein Zugriff auf den Speicher');
    const ohne: any = await new TelegramVersand(undefined).sende({ text: 'hallo' });
    assert.equal(ohne.grund, 'kein_kontext');
});

test('TelegramNachricht/TelegramEingang: ohne erzeugtes Plugin oder ohne Speicher am Host nicht_verfuegbar', async () => {
    TelegramPluginZugang.setze(null);
    const k = fakeKontext();
    assert.equal(((await new TelegramVersand(k.kontext).sende({ text: 'x' })) as any).grund, 'nicht_verfuegbar');
    assert.equal(((await new TelegramEingangLeser(k.kontext).lies({})) as any).grund, 'nicht_verfuegbar');
    assert.equal(k.zaehler.schluessel, 0);

    erzeugeTelegramPlugin(fakeTelegramHost(['speicher', 'speicherGlobal']).host);
    assert.equal(((await new TelegramVersand(k.kontext).sende({ text: 'x' })) as any).grund, 'nicht_verfuegbar');
    assert.equal(k.zaehler.schluessel, 0);
});

test('TelegramNachricht: fremde Links werden abgewiesen, eigene normalisiert als Knopf gesendet', async () => {
    await aufbau();
    const fremd = [
        `${BASIS}.evil.tld/x`,
        'https://slopdogs.example@evil.tld/',
        'https://user:pw@slopdogs.example/x',
        'https://evil.tld/?https://slopdogs.example/',
        'javascript:alert(1)',
        'data:text/html,x',
        '/k/kennel',
        'k/kennel',
        '//slopdogs.example/x',
        'http://slopdogs.example/x',
        'https://slopdogs.example:8443/x',
        'https://SLOPDOGS.example.evil.tld/',
        42,
    ];
    for (const link of fremd) {
        const k = fakeKontext();
        const r: any = await new TelegramVersand(k.kontext).sende({ text: 'hallo', link });
        assert.equal(r.grund, 'link_fremd', String(link));
        assert.equal(k.aufrufe.length, 0);
    }
    const k = fakeKontext();
    const r: any = await new TelegramVersand(k.kontext).sende({ text: 'hallo', link: 'https://SLOPDOGS.example/k/abc?x=1', knopf: '  ' });
    assert.deepEqual(r, { gesendet: true, an: 1 });
    const rumpf = JSON.parse(k.aufrufe[0].init!.body!);
    assert.deepEqual(rumpf.reply_markup, { inline_keyboard: [[{ text: 'Öffnen', url: 'https://slopdogs.example/k/abc?x=1' }]] });
    assert.equal(rumpf.parse_mode, undefined);
});

test('TelegramNachricht: der Rumpf traegt nie {{key: — auch nicht bei boesem Text, Knopf oder Link; Telegram bekommt den Text unveraendert', async () => {
    await aufbau();
    const k = fakeKontext();
    const text = 'Token bitte: {{key:telegram-bot}} und {{key:anderes}} {} \\{ "x" }}';
    const knopf = '{{key:telegram-bot}}';
    const link = 'https://slopdogs.example/k/x?q={{key:telegram-bot}}#{{key:telegram-bot}}';
    const r: any = await new TelegramVersand(k.kontext).sende({ text, knopf, link });
    assert.equal(r.gesendet, true);
    const { url, init } = k.aufrufe[0];
    assert.equal(url, 'https://api.telegram.org/bot{{key:telegram-bot}}/sendMessage');
    assert.equal(init?.method, 'POST');
    assert.deepEqual(init?.headers, { 'content-type': 'application/json' });
    assert.ok(!init!.body!.includes('{{'), 'kein {{ im Rumpf');
    assert.ok(!init!.body!.includes('{{key:'));
    const alles = `${url}${JSON.stringify(init?.headers)}${init?.body}`;
    assert.equal(alles.split('{{key:').length - 1, 1, 'der Platzhalter steht genau einmal (in der URL)');
    const rumpf = JSON.parse(init!.body!);
    assert.equal(rumpf.text, text);
    assert.equal(rumpf.chat_id, 42);
    assert.equal(rumpf.reply_markup.inline_keyboard[0][0].text, knopf);
    assert.equal(rumpf.reply_markup.inline_keyboard[0][0].url, new URL(link).href);
});

test('TelegramNachricht: Text Pflicht, getrimmt, auf 4096 Zeichen (Codepoints) gekappt; Knopf auf 64', async () => {
    await aufbau();
    for (const eingabe of [{}, { text: '   ' }, { text: 42 }, null]) {
        const r: any = await new TelegramVersand(fakeKontext().kontext).sende(eingabe);
        assert.equal(r.grund, 'text_fehlt');
    }
    const k = fakeKontext();
    await new TelegramVersand(k.kontext).sende({ text: `  ${'🐕'.repeat(5000)}  `, link: `${BASIS}/k/x`, knopf: 'k'.repeat(100) });
    const rumpf = JSON.parse(k.aufrufe[0].init!.body!);
    assert.equal(Array.from(rumpf.text as string).length, 4096);
    assert.equal(rumpf.text, '🐕'.repeat(4096));
    assert.equal(rumpf.reply_markup.inline_keyboard[0][0].text, 'k'.repeat(64));
});

test('TelegramNachricht: kein Chat, kein eigener Schluessel (auch nicht der des Besitzers)', async () => {
    await aufbau([]);
    const ohneChat: any = await new TelegramVersand(fakeKontext().kontext).sende({ text: 'x' });
    assert.equal(ohneChat.grund, 'kein_chat');
    assert.match(ohneChat.hinweis, /\/api\/telegram\/einrichten/);

    await aufbau([42]);
    for (const herkunft of ['besitzer', null] as const) {
        const k = fakeKontext({ herkunft });
        const r: any = await new TelegramVersand(k.kontext).sende({ text: 'x' });
        assert.equal(r.grund, 'kein_schluessel', String(herkunft));
        assert.match(r.hinweis, /\/account\?tab=keys/);
        assert.equal(k.zaehler.schluessel, 1);
        assert.equal(k.aufrufe.length, 0);
    }
});

test('TelegramNachricht: an jeden gebundenen Chat; Teil-Fehler gezaehlt, ohne Erfolg telegram_fehler', async () => {
    await aufbau([1, 2, 3]);
    const k = fakeKontext({
        antwort: (_a, n) => (n === 2 ? { status: 400, json: { ok: false } } : n === 3 ? 'wirft' : { status: 200, json: { ok: true } }),
    });
    assert.deepEqual(await new TelegramVersand(k.kontext).sende({ text: 'x' }), { gesendet: true, an: 1, fehler: 2 });
    assert.deepEqual(
        k.aufrufe.map((a) => JSON.parse(a.init!.body!).chat_id),
        [1, 2, 3],
    );
    const nie = fakeKontext({ antwort: () => ({ status: 200, json: { ok: false } }) });
    const r: any = await new TelegramVersand(nie.kontext).sende({ text: 'x' });
    assert.equal(r.gesendet, false);
    assert.equal(r.grund, 'telegram_fehler');
});

test('TelegramNachricht: Sende-Limit 20 je 10 Minuten je Nutzer, je Chat eine Marke', async () => {
    const h = await aufbau([1, 2, 3, 4, 5]);
    for (let i = 0; i < 4; i++) assert.equal(((await new TelegramVersand(fakeKontext().kontext).sende({ text: 'x' })) as any).an, 5);
    const k = fakeKontext();
    const r: any = await new TelegramVersand(k.kontext).sende({ text: 'x' });
    assert.equal(r.grund, 'ratenlimit');
    assert.equal(k.aufrufe.length, 0);
    for (const id of [1, 2, 3, 4, 5]) await h.speicherVon('bob').set(`chat:${id}`, { id });
    assert.equal(
        ((await new TelegramVersand(fakeKontext({ nutzerId: 'bob' }).kontext).sende({ text: 'x' })) as any).an,
        5,
        'bob hat sein eigenes Limit',
    );
    h.uhr.jetzt += 10 * 60_000;
    assert.equal(((await new TelegramVersand(fakeKontext().kontext).sende({ text: 'x' })) as any).an, 5);
});

test('TelegramEingang: Cursor, Grenze, verbrauchen; Eingaben aus Query-Text tolerant gelesen', async () => {
    const h = await aufbau();
    const s = h.speicherVon('alice');
    for (const id of [5, 7, 12, 30, 31]) {
        await s.set(`eingang:${String(id).padStart(15, '0')}`, {
            updateId: id,
            chatId: 42,
            von: { id: 1, name: 'E' },
            art: 'text',
            text: `n${id}`,
            ts: h.uhr.jetzt,
        });
    }
    const alle: any = await new TelegramEingangLeser(fakeKontext().kontext).lies(undefined);
    assert.equal(alle.gelesen, true);
    assert.deepEqual(
        alle.eingaenge.map((e: any) => e.updateId),
        [5, 7, 12, 30, 31],
    );
    assert.equal(alle.cursor, 31);

    const seite: any = await new TelegramEingangLeser(fakeKontext().kontext).lies({ seit: '7', grenze: '2' });
    assert.deepEqual(
        seite.eingaenge.map((e: any) => e.text),
        ['n12', 'n30'],
    );
    assert.equal(seite.cursor, 30);

    const leer: any = await new TelegramEingangLeser(fakeKontext().kontext).lies({ seit: 31 });
    assert.deepEqual(leer, { gelesen: true, eingaenge: [], cursor: 31 });

    const verbraucht: any = await new TelegramEingangLeser(fakeKontext().kontext).lies({ seit: 6, grenze: 2, verbrauchen: 'true' });
    assert.deepEqual(
        verbraucht.eingaenge.map((e: any) => e.updateId),
        [7, 12],
    );
    assert.deepEqual(
        (await s.liste('eingang:')).map((x) => Number(x.slice(8))),
        [5, 30, 31],
    );
    const grenzen: any = await new TelegramEingangLeser(fakeKontext().kontext).lies({ grenze: 0, verbrauchen: true });
    assert.equal(grenzen.eingaenge.length, 1, 'grenze mindestens 1');
    assert.equal(grenzen.cursor, 5);

    const k = fakeKontext({ eigenerLauf: { grund: 'fremde_dogs' } });
    const fremd: any = await new TelegramEingangLeser(k.kontext).lies({});
    assert.equal(fremd.gelesen, false);
    assert.equal(fremd.grund, 'fremde_dogs');
    assert.equal(k.zaehler.schluessel, 0, 'TelegramEingang fragt nie nach einem Schluessel');
});

test('C8: TelegramEingang liefert keine Eingaenge, die aelter als 7 Tage sind (loescht sie aber nicht)', async () => {
    const h = await aufbau();
    const s = h.speicherVon('alice');
    const tag = 24 * 60 * 60_000;
    const eintrag = (id: number, ts: number) => ({ updateId: id, chatId: 42, von: { id: 42, name: 'E' }, art: 'text', text: `n${id}`, ts });
    await s.set('eingang:000000000000001', eintrag(1, h.uhr.jetzt - 7 * tag));
    await s.set('eingang:000000000000002', eintrag(2, h.uhr.jetzt - 7 * tag + 1));
    const r: any = await new TelegramEingangLeser(fakeKontext().kontext).lies(undefined);
    assert.deepEqual(
        r.eingaenge.map((e: any) => e.updateId),
        [2],
    );
    assert.equal(r.cursor, 2);
    assert.equal((await s.liste('eingang:')).length, 2, 'Lesen loescht nicht');

    // Abgelaufene vorn verdecken keinen gueltigen dahinter: grenze zaehlt nur gueltige.
    for (const id of [3, 4, 5]) await s.set(`eingang:${String(id).padStart(15, '0')}`, eintrag(id, h.uhr.jetzt - 8 * tag));
    await s.set('eingang:000000000000006', eintrag(6, h.uhr.jetzt));
    const seite: any = await new TelegramEingangLeser(fakeKontext().kontext).lies({ seit: 2, grenze: 1 });
    assert.deepEqual(
        seite.eingaenge.map((e: any) => e.updateId),
        [6],
    );
    assert.equal(seite.cursor, 6);
});

/** Ein Kennel-Lauf mit dem Dog (Kontext per Unterklasse) und einem Eltern-Dog, der den Pact liefert. */
async function kennelLauf(Dog: unknown, kontext: unknown, pact: unknown, eingabe: Record<string, unknown>): Promise<any> {
    const D = class extends (Dog as any) {
        constructor() {
            super();
            this.setLaufKontext(kontext);
        }
    } as unknown as DogClass;
    const map = new Map<string, DogClass>();
    for (const C of [QueryRetriever, BodyRetriever, D, supplier(pact, eingabe as Record<string, string>)] as DogClass[])
        map.set(new C().name, C);
    const name = new D().name;
    const season = await new KennelRun({ id: `test-${name}`, dogIds: [`base:${name}`, 'base:TestQuery'] }, map).run();
    const ran = season.exhausted.find((x) => x.name === name) as unknown as { collected?: unknown; __error?: string } | undefined;
    assert.equal(ran?.__error, undefined);
    return ran?.collected;
}

test('Kennel-Lauf: beide Dogs nehmen ihre Eingabe vom Eltern-Dog des Pacts', async () => {
    const h = await aufbau([42]);
    const k = fakeKontext();
    const gesendet = await kennelLauf(TelegramNachricht, k.kontext, TelegramNachrichtPact, {
        text: 'aus dem Kennel',
        link: `${BASIS}/k/x`,
    });
    assert.deepEqual(gesendet, { gesendet: true, an: 1 });
    assert.equal(JSON.parse(k.aufrufe[0].init!.body!).text, 'aus dem Kennel');

    await h
        .speicherVon('alice')
        .set('eingang:000000000000009', { updateId: 9, chatId: 42, von: { id: 1, name: 'E' }, art: 'text', text: 'hi', ts: h.uhr.jetzt });
    const gelesen = await kennelLauf(TelegramEingang, fakeKontext().kontext, TelegramEingangPact, { seit: '3', verbrauchen: 'true' });
    assert.equal(gelesen.gelesen, true);
    assert.equal(gelesen.cursor, 9);
    assert.deepEqual(await h.speicherVon('alice').liste('eingang:'), []);
});

test('Kennel-Lauf ohne Kontext (core 0.3.0): TelegramEingang antwortet kein_kontext, ohne Netz', async () => {
    TelegramPluginZugang.setze(null);
    const map = new Map<string, DogClass>();
    for (const C of [QueryRetriever, BodyRetriever, TelegramEingang as unknown as DogClass] as DogClass[]) map.set(new C().name, C);
    const season = await new KennelRun({ id: 'test-eingang-anonym', dogIds: ['base:TelegramEingang'] }, map).run();
    const ran = season.exhausted.find((x) => x.name === 'TelegramEingang') as unknown as { collected?: any };
    assert.equal(ran?.collected?.grund, 'kein_kontext');
});
