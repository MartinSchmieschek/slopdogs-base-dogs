/* eslint-disable @typescript-eslint/no-explicit-any -- Dog-Klassen und Ergebnisse werden strukturell angesprochen */
/**
 * dogs-telegram 0.2.0, Base-Dog TelegramDatei: eigener Lauf zuerst, dann nur fileIds aus dem eigenen, offenen Eingang,
 * eigener Schluessel (Sperre des Servers) und Abruf-Limit; getFile und Download laufen ueber `host.fetch` mit dem Token
 * des Plugins. Bytes kommen als Rumpf (`antwort: 'bytes'`) und Byte-genau als base64 im Ergebnis an, Fehlertexte tragen nie
 * das Token; hoechstens ein Abruf je Nutzer gleichzeitig. Kein Netz.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
    TELEGRAM_DATEI_LIMIT,
    TELEGRAM_DATEI_MAX_BYTES,
    TELEGRAM_DATEI_TEXT_MAX_BYTES,
    TelegramDatei,
    TelegramDateiAbruf,
    TelegramDateiPact,
    TelegramUpdate,
    erzeugeTelegramPlugin,
} from '@martinschmieschek/slopdogs-dogs-telegram';
import { KennelRun, QueryRetriever, BodyRetriever } from '@martinschmieschek/slopdogs-core/runtime';
import type { DogClass } from './support/openMeteoKit';
import { fakeKontext, fakeTelegramHost, neuesToken, serverKontext, type FakeTelegramHost } from './support/fakeTelegram';

const FOTO_ID = 'AgACAgIAAxkBAAIBZ2foto_gross-1';
const DOK_ID = 'BQACAgIAAxkBAAIBdok-2';

/** Jeder Bytewert einmal, dann Zufall: ein Fehler in der Kodierung faellt sicher auf. */
function alleBytes(extra = 4096): Uint8Array {
    const b = new Uint8Array(256 + extra);
    for (let i = 0; i < 256; i++) b[i] = i;
    b.set(randomBytes(extra), 256);
    return b;
}

interface Aufbau extends FakeTelegramHost {
    token: string;
}

/** Plugin erzeugt, alice mit Token, gebundenem Chat und einem Eingang je Datei. */
async function aufbau(dateien: Array<{ updateId: number; datei: Record<string, unknown>; art?: string }> = []): Promise<Aufbau> {
    const h = fakeTelegramHost();
    erzeugeTelegramPlugin(h.host);
    const token = neuesToken();
    h.tokens.set('alice', token);
    const s = h.speicherVon('alice');
    await s.set('chat:42', { id: 42, titel: 'Chat', art: 'private', seit: 1 });
    for (const d of dateien) {
        await s.set(`eingang:${String(d.updateId).padStart(15, '0')}`, {
            updateId: d.updateId,
            chatId: 42,
            von: { id: 42, name: 'E' },
            art: d.art ?? 'foto',
            datei: d.datei,
            ts: h.uhr.jetzt,
        });
    }
    return { ...h, token };
}

/** Ein eigener Lauf von alice ueber den nachgebildeten Server. */
function lauf(h: Aufbau, teil: Parameters<typeof serverKontext>[2] = {}): ReturnType<typeof serverKontext>['kontext'] {
    return serverKontext(h.api, h.token, teil).kontext;
}

function getFile(h: FakeTelegramHost, pfad: string | null, groesse?: number): void {
    h.api.antworten.set('getFile', {
        status: 200,
        json: {
            ok: true,
            result: {
                file_id: 'x',
                file_unique_id: 'u',
                ...(groesse !== undefined ? { file_size: groesse } : {}),
                ...(pfad ? { file_path: pfad } : {}),
            },
        },
    });
}

test('TelegramDatei: Form — Key-Eintrag wie TelegramNachricht, live, Pact optional, BodyRetriever zaehlt, Gruende im Guidance', () => {
    const C = TelegramDatei as unknown as {
        cacheClass: string;
        mcpGuidance: string;
        anmeldung: Array<{ alias: string; domains: string[] }>;
    };
    assert.equal(C.cacheClass, 'live');
    assert.deepEqual([C.anmeldung[0].alias, C.anmeldung[0].domains], ['telegram-bot', ['api.telegram.org']]);
    const dog = new TelegramDatei();
    assert.equal(dog.name, 'TelegramDatei');
    assert.deepEqual([dog.required, dog.optional], [[], [TelegramDateiPact]]);
    assert.equal(dog.matchesParent(TelegramDateiPact as any, new (BodyRetriever as any)()), true);
    for (const grund of [
        'kein_kontext',
        'anonym',
        'fremder_kennel',
        'fremde_dogs',
        'nicht_bestaetigt',
        'nicht_verfuegbar',
        'file_id_fehlt',
        'unbekannte_datei',
        'kein_schluessel',
        'ratenlimit',
        'zu_gross',
        'telegram_fehler',
    ]) {
        assert.ok(C.mcpGuidance.includes(grund), `Guidance ohne ${grund}`);
        assert.ok(dog.description.includes(grund), `description ohne ${grund}`);
    }
});

test('TelegramDatei: getFile und Download — base64 Byte-genau, Token nur in der URL an Telegram, nie in der Antwort', async () => {
    const h = await aufbau([{ updateId: 7, datei: { typ: 'photo', fileId: FOTO_ID, groesse: 4352 } }]);
    const bytes = alleBytes();
    h.api.dateien.set('photos/file_3.jpg', bytes);
    getFile(h, 'photos/file_3.jpg', bytes.byteLength);
    const k = serverKontext(h.api, h.token);
    const r: any = await new TelegramDateiAbruf(k.kontext).lade({ fileId: FOTO_ID });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    assert.deepEqual(
        { fileId: r.fileId, art: r.art, name: r.name, mime: r.mime, groesse: r.groesse, text: r.text },
        { fileId: FOTO_ID, art: 'foto', name: 'file_3.jpg', mime: 'image/jpeg', groesse: bytes.byteLength, text: undefined },
    );
    assert.ok(Buffer.from(r.base64, 'base64').equals(Buffer.from(bytes)), 'Bytes nach base64 und zurueck gleich');
    const [gf] = h.api.aufrufeVon('getFile');
    assert.deepEqual(gf.koerper, { file_id: FOTO_ID });
    assert.equal(h.api.aufrufeVon('download')[0].token, h.token, 'der Server setzt das Token ein');
    // Der Dog sieht das Token nie: er schickt nur den Platzhalter, die Bytes holt er mit antwort bytes und Grenze.
    assert.deepEqual(
        k.aufrufe.map((a) => a.url),
        [
            'https://api.telegram.org/bot{{key:telegram-bot}}/getFile',
            'https://api.telegram.org/file/bot{{key:telegram-bot}}/photos/file_3.jpg',
        ],
    );
    assert.deepEqual([k.aufrufe[1].init?.antwort, k.aufrufe[1].init?.maxBytes], ['bytes', TELEGRAM_DATEI_MAX_BYTES]);
    assert.ok(k.aufrufe.every((a) => !!a.init?.signal));
    assert.ok(!JSON.stringify(r).includes(h.token));
    assert.ok(!h.alles().includes(h.token), 'kein Token in Speicher oder Log');
});

test('TelegramDatei: Foto — der Eingang haelt die groesste Fassung, deren fileId geladen wird', async () => {
    const update = TelegramUpdate.lies({
        update_id: 11,
        message: {
            chat: { id: 42, type: 'private' },
            from: { id: 42, first_name: 'E' },
            photo: [
                { file_id: 'klein', file_size: 100, width: 90, height: 90 },
                { file_id: 'mittel', file_size: 1000, width: 320, height: 320 },
                { file_id: 'gross', file_size: 9000, width: 1280, height: 1280 },
            ],
        },
    });
    const eintrag = update!.eintrag(Date.parse('2026-12-16T10:00:00Z'));
    assert.equal(eintrag.datei?.fileId, 'gross');
    const h = await aufbau();
    await h.speicherVon('alice').set('eingang:000000000000011', eintrag);
    h.api.dateien.set('photos/file_9.jpg', alleBytes(16));
    getFile(h, 'photos/file_9.jpg');
    const klein: any = await new TelegramDateiAbruf(lauf(h)).lade({ fileId: 'klein' });
    assert.equal(klein.grund, 'unbekannte_datei', 'kleinere Fassungen stehen nicht im Eingang');
    const gross: any = await new TelegramDateiAbruf(lauf(h)).lade({ fileId: 'gross' });
    assert.equal(gross.ok, true);
});

test('TelegramDatei: Text-MIME kommt zusaetzlich als text; Name und MIME aus dem Eingang; meta ohne Download', async () => {
    const h = await aufbau([
        { updateId: 8, art: 'datei', datei: { typ: 'document', fileId: DOK_ID, mime: 'text/plain', name: 'notiz.txt', groesse: 12 } },
    ]);
    h.api.dateien.set('documents/file_5.txt', new TextEncoder().encode('Grüße 1\n2\n'));
    getFile(h, 'documents/file_5.txt', 12);
    const meta: any = await new TelegramDateiAbruf(lauf(h)).lade({ fileId: DOK_ID, art: 'meta' });
    assert.deepEqual(meta, {
        ok: true,
        nurMeta: true,
        fileId: DOK_ID,
        art: 'dokument',
        name: 'notiz.txt',
        mime: 'text/plain',
        groesse: 12,
    });
    assert.equal(h.api.aufrufeVon('download').length, 0, 'meta laedt nichts');
    const r: any = await new TelegramDateiAbruf(lauf(h)).lade({ fileId: DOK_ID });
    assert.equal(r.text, 'Grüße 1\n2\n');
    assert.equal(r.name, 'notiz.txt');
    assert.equal(Buffer.from(r.base64, 'base64').toString('utf8'), 'Grüße 1\n2\n');
    // Ueber 1 MB nur base64, kein zweites Mal als text.
    h.api.dateien.set('documents/file_5.txt', new Uint8Array(TELEGRAM_DATEI_TEXT_MAX_BYTES + 1).fill(0x61));
    const gross: any = await new TelegramDateiAbruf(lauf(h)).lade({ fileId: DOK_ID });
    assert.equal(gross.ok, true);
    assert.equal(gross.text, undefined);
    assert.equal(gross.groesse, TELEGRAM_DATEI_TEXT_MAX_BYTES + 1);
});

test('TelegramDatei: fremde oder erratene fileId wird abgewiesen, ohne Telegram zu fragen — auch wenn Telegram sie liefern wuerde', async () => {
    const h = await aufbau([{ updateId: 7, datei: { typ: 'photo', fileId: FOTO_ID } }]);
    await h.speicherVon('bob').set('eingang:000000000000009', {
        updateId: 9,
        chatId: 77,
        von: { id: 77, name: 'B' },
        art: 'foto',
        datei: { typ: 'photo', fileId: 'bobs-foto' },
        ts: h.uhr.jetzt,
    });
    h.api.dateien.set('photos/file_1.jpg', alleBytes(8));
    getFile(h, 'photos/file_1.jpg');
    for (const fileId of ['bobs-foto', 'AgACAgIAAxkBAAIBZ2erraten', `${FOTO_ID}x`]) {
        const r: any = await new TelegramDateiAbruf(lauf(h)).lade({ fileId });
        assert.equal(r.grund, 'unbekannte_datei', fileId);
    }
    for (const eingabe of [undefined, {}, { fileId: '' }, { fileId: '../x' }, { fileId: 'a'.repeat(201) }, { fileId: 42 }]) {
        const r: any = await new TelegramDateiAbruf(lauf(h)).lade(eingabe);
        assert.equal(r.grund, 'file_id_fehlt', JSON.stringify(eingabe));
    }
    // Verbraucht: nach dem Loeschen des Eingangs ist die Datei nicht mehr abrufbar.
    await h.speicherVon('alice').delete('eingang:000000000000007');
    assert.equal(((await new TelegramDateiAbruf(lauf(h)).lade({ fileId: FOTO_ID })) as any).grund, 'unbekannte_datei');
    assert.equal(h.api.aufrufe.length, 0, 'kein Aufruf an Telegram');
});

test('TelegramDatei: wem die Bindung nicht gehoert, bekommt nichts — vor Schluessel, Speicher und Netz', async () => {
    const h = await aufbau([{ updateId: 7, datei: { typ: 'photo', fileId: FOTO_ID } }]);
    h.api.dateien.set('photos/file_1.jpg', alleBytes(8));
    getFile(h, 'photos/file_1.jpg');
    const faelle: Array<[Parameters<typeof fakeKontext>[0], string]> = [
        [{ anonym: true, nutzerId: null }, 'anonym'],
        [{ eigenerLauf: { grund: 'fremder_kennel' } }, 'fremder_kennel'],
        [{ eigenerLauf: { grund: 'fremde_dogs' } }, 'fremde_dogs'],
        [{ eigenerLauf: { grund: 'nicht_bestaetigt' } }, 'nicht_bestaetigt'],
        [{ eigenerLauf: 'wirft' }, 'nicht_verfuegbar'],
    ];
    for (const [teil, grund] of faelle) {
        const k = fakeKontext(teil);
        const r: any = await new TelegramDateiAbruf(k.kontext).lade({ fileId: FOTO_ID });
        assert.equal(r.grund, grund);
        assert.equal(k.zaehler.schluessel, 0);
    }
    // bob fuehrt aus: alices fileId steht nicht in seinem Eingang.
    h.tokens.set('bob', neuesToken());
    const bob: any = await new TelegramDateiAbruf(fakeKontext({ nutzerId: 'bob' }).kontext).lade({ fileId: FOTO_ID });
    assert.equal(bob.grund, 'unbekannte_datei');
    // Nur der eigene Schluessel: ein Besucher-Schluessel des Kennel-Besitzers oder keiner → kein_schluessel.
    assert.equal(
        ((await new TelegramDateiAbruf(fakeKontext({ herkunft: 'besitzer' }).kontext).lade({ fileId: FOTO_ID })) as any).grund,
        'kein_schluessel',
    );
    assert.equal(
        ((await new TelegramDateiAbruf(fakeKontext({ herkunft: null }).kontext).lade({ fileId: FOTO_ID })) as any).grund,
        'kein_schluessel',
    );
    assert.equal(h.api.aufrufe.length, 0);
});

test('TelegramDatei: zu gross — laut Eingang, laut getFile, ohne Pfad, und beim Lesen ohne Laengenangabe', async () => {
    const max = TELEGRAM_DATEI_MAX_BYTES;
    const h = await aufbau([
        { updateId: 1, art: 'datei', datei: { typ: 'video', fileId: 'v-eingang', groesse: max + 1, mime: 'video/mp4' } },
        { updateId: 2, art: 'datei', datei: { typ: 'video', fileId: 'v-getfile', mime: 'video/mp4' } },
        { updateId: 3, art: 'datei', datei: { typ: 'document', fileId: 'd-strom', name: 'gross.bin' } },
    ]);
    const eingang: any = await new TelegramDateiAbruf(lauf(h)).lade({ fileId: 'v-eingang' });
    assert.deepEqual(eingang, {
        ok: false,
        grund: 'zu_gross',
        hinweis: eingang.hinweis,
        fileId: 'v-eingang',
        art: 'video',
        mime: 'video/mp4',
        groesse: max + 1,
    });
    assert.equal(h.api.aufrufe.length, 0, 'laut Eingang zu gross: kein Aufruf');

    getFile(h, 'videos/file_2.mp4', max + 10);
    const gemeldet: any = await new TelegramDateiAbruf(lauf(h)).lade({ fileId: 'v-getfile' });
    assert.equal(gemeldet.grund, 'zu_gross');
    assert.equal(gemeldet.groesse, max + 10);
    getFile(h, null, 25 * 1024 * 1024);
    assert.equal(((await new TelegramDateiAbruf(lauf(h)).lade({ fileId: 'v-getfile' })) as any).grund, 'zu_gross');
    assert.equal(h.api.aufrufeVon('download').length, 0);

    getFile(h, 'documents/file_4.bin');
    h.api.dateien.set('documents/file_4.bin', new Uint8Array(max + 1));
    const strom: any = await new TelegramDateiAbruf(lauf(h)).lade({ fileId: 'd-strom' });
    assert.equal(strom.grund, 'zu_gross');
    assert.equal(strom.name, 'gross.bin');
    assert.equal(strom.base64, undefined);
});

test('TelegramDatei: Telegram-Fehler ohne Token im Text — abgelehnt, nicht erreichbar, 404, fremder Pfad', async () => {
    const h = await aufbau([{ updateId: 7, datei: { typ: 'voice', fileId: FOTO_ID, mime: 'audio/ogg' } }]);
    const pruefe = async (): Promise<void> => {
        const r: any = await new TelegramDateiAbruf(lauf(h)).lade({ fileId: FOTO_ID });
        assert.equal(r.grund, 'telegram_fehler');
        assert.ok(!JSON.stringify(r).includes(h.token), 'Token in der Antwort');
        assert.ok(!JSON.stringify(r).includes('api.telegram.org'), 'URL in der Antwort');
    };
    h.api.antworten.set('getFile', { status: 400, json: { ok: false, description: `Bad Request: bot${h.token} file not found` } });
    await pruefe();
    h.api.werfen.add('getFile');
    await pruefe();
    h.api.werfen.delete('getFile');
    getFile(h, 'voice/file_1.oga');
    await pruefe(); // 404 mit URL im Rumpf
    h.api.dateien.set('voice/file_1.oga', alleBytes(8));
    h.api.werfen.add('download');
    await pruefe();
    h.api.werfen.delete('download');
    for (const pfad of ['../bot/x', 'voice/../x', 'voice/file?x=1', 'https://evil.tld/x', 'voice//x', '%2e%2e/x']) {
        getFile(h, pfad);
        await pruefe();
    }
    assert.ok(
        h.api.aufrufeVon('download').every((a) => a.url.endsWith('/voice/file_1.oga')),
        'nur der saubere Pfad geht in eine URL',
    );
    assert.ok(!h.alles().includes(h.token), 'kein Token in Speicher oder Log');
});

test('TelegramDatei: Server vor 0.15.0 (keine Bytes-Antwort) — nicht_verfuegbar statt verfaelschter Bytes', async () => {
    const h = await aufbau([{ updateId: 7, datei: { typ: 'photo', fileId: FOTO_ID } }]);
    h.api.dateien.set('photos/file_1.jpg', alleBytes(8));
    getFile(h, 'photos/file_1.jpg');
    const r: any = await new TelegramDateiAbruf(lauf(h, { alt: true })).lade({ fileId: FOTO_ID });
    assert.equal(r.grund, 'nicht_verfuegbar');
    assert.match(r.hinweis, /0\.15\.0/);
    assert.equal(r.base64, undefined);
});

test('TelegramDatei: ein Token in der Datei kommt nie heraus — der Server ersetzt es auch in den Bytes', async () => {
    const h = await aufbau([{ updateId: 7, art: 'datei', datei: { typ: 'document', fileId: DOK_ID, mime: 'application/octet-stream' } }]);
    h.api.dateien.set('documents/file_8.bin', Buffer.concat([Buffer.from(alleBytes(0)), Buffer.from(h.token), Buffer.from(alleBytes(0))]));
    getFile(h, 'documents/file_8.bin');
    const r: any = await new TelegramDateiAbruf(lauf(h)).lade({ fileId: DOK_ID });
    assert.equal(r.ok, true);
    assert.ok(!Buffer.from(r.base64, 'base64').includes(Buffer.from(h.token)));
    assert.ok(!JSON.stringify(r).includes(h.token));
});

test(`TelegramDatei: hoechstens ${TELEGRAM_DATEI_LIMIT} Abrufe je 10 Minuten und Nutzer`, async () => {
    const h = await aufbau([{ updateId: 7, datei: { typ: 'photo', fileId: FOTO_ID } }]);
    h.api.dateien.set('photos/file_1.jpg', alleBytes(8));
    getFile(h, 'photos/file_1.jpg');
    for (let i = 0; i < TELEGRAM_DATEI_LIMIT; i++) {
        assert.equal(((await new TelegramDateiAbruf(lauf(h)).lade({ fileId: FOTO_ID })) as any).ok, true, `Abruf ${i + 1}`);
    }
    assert.equal(((await new TelegramDateiAbruf(lauf(h)).lade({ fileId: FOTO_ID })) as any).grund, 'ratenlimit');
    h.uhr.jetzt += 60_000;
    assert.equal(((await new TelegramDateiAbruf(lauf(h)).lade({ fileId: FOTO_ID })) as any).ok, true, 'nach einer Minute wieder 3');
});

test('TelegramDatei: hoechstens ein Abruf je Nutzer gleichzeitig (beschaeftigt, ohne Marke); nach einem Fehler wieder frei', async () => {
    const h = await aufbau([{ updateId: 7, datei: { typ: 'photo', fileId: FOTO_ID } }]);
    const bytes = alleBytes(64);
    h.api.dateien.set('photos/file_1.jpg', bytes);
    getFile(h, 'photos/file_1.jpg');
    let los!: () => void;
    const halt = new Promise<void>((r) => (los = r));
    const erster = new TelegramDateiAbruf(lauf(h, { halt })).lade({ fileId: FOTO_ID });
    // Warten, bis der erste beim Download steht.
    while (h.api.aufrufeVon('getFile').length === 0) await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    const zweiter: any = await new TelegramDateiAbruf(lauf(h)).lade({ fileId: FOTO_ID });
    assert.equal(zweiter.grund, 'beschaeftigt');
    assert.match(zweiter.hinweis, /noch einmal/);
    los();
    const r: any = await erster;
    assert.equal(r.ok, true);
    assert.ok(Buffer.from(r.base64, 'base64').equals(Buffer.from(bytes)));
    // Danach wieder frei; der abgewiesene Versuch hat keine Marke gekostet (1 + 1 von 30).
    assert.equal(((await new TelegramDateiAbruf(lauf(h)).lade({ fileId: FOTO_ID })) as any).ok, true);
    // Ein gescheiterter Download gibt die Sperre ebenfalls frei.
    const kaputt: any = await new TelegramDateiAbruf(lauf(h, { wirft: true })).lade({ fileId: FOTO_ID });
    assert.equal(kaputt.grund, 'telegram_fehler');
    assert.equal(((await new TelegramDateiAbruf(lauf(h)).lade({ fileId: FOTO_ID })) as any).ok, true);
    assert.ok(!h.alles().includes(h.token));
});

test('Kennel-Lauf: TelegramDatei nimmt { fileId } aus dem Body (BodyRetriever) und liefert die Bytes', async () => {
    const h = await aufbau([{ updateId: 7, datei: { typ: 'photo', fileId: FOTO_ID } }]);
    const bytes = alleBytes(1024);
    h.api.dateien.set('photos/file_1.jpg', bytes);
    getFile(h, 'photos/file_1.jpg');
    const kontext = lauf(h);
    const D = class extends (TelegramDatei as any) {
        constructor() {
            super();
            this.setLaufKontext(kontext);
        }
    } as unknown as DogClass;
    const map = new Map<string, DogClass>();
    for (const C of [QueryRetriever, BodyRetriever, D] as DogClass[]) map.set(new C().name, C);
    const season = await new KennelRun(
        { id: 'test-telegram-datei', dogIds: ['base:TelegramDatei', 'base:BodyRetriever'] },
        map,
        undefined,
        {},
        { fileId: FOTO_ID },
    ).run();
    const ran = season.exhausted.find((x) => x.name === 'TelegramDatei') as unknown as { collected?: any; __error?: string };
    assert.equal(ran?.__error, undefined);
    assert.equal(ran?.collected?.ok, true, JSON.stringify(ran?.collected).slice(0, 300));
    assert.ok(Buffer.from(ran.collected.base64, 'base64').equals(Buffer.from(bytes)));
});
