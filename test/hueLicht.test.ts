/**
 * dogs-hue 0.4.0, Plugin `hue`: der Takt gegen eine nachgebaute Bridge (Uhr von Hand, kein Netz), das Speichern der Wohnung, die Rechnung
 * (Waende, Moebel, Streifen, Ebenen) und dass Seite und Takt dieselbe Rechnung benutzen. Alle Lampen und Raeume sind erfunden.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
    HUE_PLUGIN,
    HuePlaygroundRetriever,
    HueTakt,
    erzeugeEbenen,
    erzeugeHuePlugin,
    erzeugeSzene,
    saubereWohnung,
    type Ebene,
    type EbenenArt,
    type HuePlaygroundLightEntry,
    type HueMelder,
    type HueMelderStand,
    type HuePluginAntwort,
    type HueZustand,
    type IHueBridge,
    type Szene,
} from '@martinschmieschek/slopdogs-dogs-hue';

const SZ = erzeugeSzene();
const EB = erzeugeEbenen();

/** Zwei Raeume mit gemeinsamer Wand; 1 und 2 links, 3 rechts, 9 ist eine Steckdose links. */
const szene = (): Szene => ({
    raeume: [
        {
            id: 'a',
            name: 'Links',
            hue: ['Links'],
            h: 250,
            f: [90, 80, 70],
            p: [
                [0, 0],
                [400, 0],
                [400, 300],
                [0, 300],
            ],
        },
        {
            id: 'b',
            name: 'Rechts',
            hue: ['Rechts'],
            h: 250,
            f: [70, 80, 90],
            p: [
                [408, 0],
                [800, 0],
                [800, 300],
                [408, 300],
            ],
        },
    ],
    lampen: {
        1: { x: 100, y: 100, z: 220, typ: 'lampe' },
        2: { x: 300, y: 200, z: 70, typ: 'lampe' },
        3: { x: 600, y: 150, z: 220, typ: 'lampe' },
        9: { x: 20, y: 20, z: 30, typ: 'steckdose' },
    },
    moebel: [],
});

const ebene = (art: EbenenArt, raeume: string[], mehr: Partial<Ebene> = {}): Ebene => ({ ...EB.neu(art, raeume, 0), ...mehr });

class Nachbau implements IHueBridge {
    lichter = new Map<string, HuePlaygroundLightEntry>();
    befehle: Array<{ id: string } & HueZustand> = [];
    abfragen = 0;
    kaputt = false;
    lehntAb = '';
    sensoren = new Map<string, HueMelderStand & { name: string; dunkel: boolean | null }>();
    gelesen = 0;

    constructor() {
        this.haenge('1', 'Links');
        this.haenge('2', 'Links');
        this.haenge('3', 'Rechts');
        this.haenge('9', 'Links', null);
    }

    haenge(id: string, room: string, bri: number | null = 100): void {
        this.lichter.set(id, { id, name: `Lampe ${id}`, room, on: true, bri, reachable: true, kind: bri === null ? 'plug' : 'white' });
    }

    aendere(id: string, mehr: Partial<HuePlaygroundLightEntry>): void {
        this.lichter.set(id, { ...this.lichter.get(id)!, ...mehr });
    }

    async lampen(): Promise<HuePlaygroundLightEntry[]> {
        this.abfragen++;
        if (this.kaputt) throw new Error('weg');
        return [...this.lichter.values()].map((l) => ({ ...l }));
    }

    async melder(): Promise<HueMelder[]> {
        return [...this.sensoren].map(([id, s]) => ({ id, name: s.name, lichtId: `${id}0` }));
    }

    async liesMelder(id: string): Promise<HueMelderStand> {
        this.gelesen++;
        const { bewegung, reachable, akku } = this.sensoren.get(id)!;
        return { bewegung, reachable, akku };
    }

    async liesDunkel(lichtId: string): Promise<boolean | null> {
        return this.sensoren.get(lichtId.slice(0, -1))!.dunkel;
    }

    melde(id: string, bewegung: boolean, dunkel: boolean | null = true): void {
        this.sensoren.set(id, { name: `Melder Rechts ${id}`, bewegung, reachable: true, akku: 90, dunkel });
    }

    async setze(id: string, z: HueZustand): Promise<void> {
        if (id === this.lehntAb) throw new Error('abgelehnt');
        // Wie die echte Bridge: nur Helligkeit an eine ausgeschaltete Lampe wird abgelehnt.
        if (z.on === undefined && !this.lichter.get(id)!.on) throw new Error('device is set to off');
        this.befehle.push({ id, ...z });
        this.aendere(id, {
            ...(z.on === undefined ? {} : { on: z.on }),
            ...(z.bri ? { bri: z.bri } : {}),
            ...(z.xy ? { xy: [...z.xy] } : {}),
            ...(z.ct ? { ct: z.ct } : {}),
        });
    }
}

class Ablage {
    werte = new Map<string, string>();
    async get(k: string): Promise<unknown> {
        const v = this.werte.get(k);
        return v === undefined ? undefined : JSON.parse(v);
    }
    async set(k: string, v: unknown): Promise<void> {
        this.werte.set(k, JSON.stringify(v));
    }
}

function aufbau(ablage = new Ablage(), bridge = new Nachbau(), beginn = 1_000_000) {
    const uhr = { ms: HueTakt.NULLPUNKT + beginn };
    const logs: string[] = [];
    const takt = new HueTakt(bridge, ablage, { jetzt: () => uhr.ms, log: (_s, t) => logs.push(t) });
    /** Laesst den Takt so lange laufen. */
    const laufe = async (ms: number): Promise<void> => {
        const ende = uhr.ms + ms;
        while (uhr.ms < ende) uhr.ms += await takt.schritt();
    };
    const richte = async (ebenen: Ebene[], an = true): Promise<void> => {
        const { nr } = await takt.lies();
        const e = await takt.speichere({ nr, szene: szene(), ebenen });
        assert.ok(e.ok, JSON.stringify(e));
        if (an) await takt.laufen(true);
    };
    const lampe = async (id: string) => (await takt.stand()).lights.find((l) => (l as { id: string }).id === id) as Record<string, unknown>;
    return { takt, bridge, ablage, uhr, logs, laufe, richte, lampe };
}

test('ohne Start schaltet der Takt nichts, auch nicht mit gespeicherten Ebenen', async () => {
    const a = aufbau();
    await a.laufe(1_000);
    await a.richte([ebene('ruhe', ['a', 'b'])], false);
    await a.laufe(30_000);
    assert.equal(a.bridge.befehle.length, 0);
    assert.ok(a.bridge.abfragen >= 3);
});

test('gestartet: jede Lampe bekommt ihr Soll mit Ueberblendung, die Steckdose nichts', async () => {
    const a = aufbau();
    await a.laufe(500);
    await a.richte([ebene('ruhe', ['a', 'b'], { staerke: 0.5 })]);
    await a.laufe(3_000);
    assert.deepEqual(a.bridge.befehle.map((b) => b.id).sort(), ['1', '2', '3']);
    for (const b of a.bridge.befehle) assert.deepEqual([b.on, b.bri, b.transitiontime], [true, 127, 5]);
});

test('hoechstens ein Befehl je Pause, auch mit vielen Lampen und schneller Welle', async () => {
    const a = aufbau();
    const s = szene();
    for (let i = 20; i < 50; i++) {
        a.bridge.haenge(String(i), 'Links');
        s.lampen[i] = { x: (i - 20) * 12, y: 50, z: 200, typ: 'lampe' };
    }
    await a.laufe(500);
    await a.takt.speichere({ nr: 0, szene: s, ebenen: [ebene('welle', ['a', 'b'], { tempo: 1, groesse: 0 })] });
    await a.takt.laufen(true);
    await a.laufe(12_000);
    assert.ok(a.bridge.befehle.length > 60 && a.bridge.befehle.length <= 100, String(a.bridge.befehle.length));
    assert.equal(new Set(a.bridge.befehle.map((b) => b.id)).size, 33, 'keine Lampe verhungert');
});

test('Strom weg: kein Befehl mehr; wieder da: sofort und als Erste auf das Soll von jetzt', async () => {
    const a = aufbau();
    await a.laufe(500);
    await a.richte([ebene('atmen', ['a', 'b'], { tempo: 1 })]);
    await a.laufe(5_000);
    a.bridge.aendere('1', { reachable: false });
    await a.laufe(2_500);
    assert.equal((await a.lampe('1')).reachable, false);
    assert.ok(typeof (await a.lampe('1')).weg === 'number');
    a.bridge.befehle = [];
    await a.laufe(20_000);
    assert.ok(a.bridge.befehle.length > 10);
    assert.ok(a.bridge.befehle.every((b) => b.id !== '1'));
    // Wandschalter an: die Lampe leuchtet voll
    a.bridge.aendere('1', { reachable: true, on: true, bri: 254 });
    a.bridge.befehle = [];
    const davor = a.bridge.abfragen;
    while (a.bridge.abfragen === davor) a.uhr.ms += await a.takt.schritt();
    a.bridge.befehle = [];
    await a.takt.schritt();
    const erster = a.bridge.befehle[0];
    assert.equal(erster?.id, '1');
    assert.equal(erster.transitiontime, 4);
    const soll = EB.wert(ebene('atmen', ['a'], { tempo: 1 }), 0, 0, (a.uhr.ms - HueTakt.NULLPUNKT) / 1000 + 0.4) * 0.8;
    assert.equal(erster.bri ?? 0, Math.round(soll * 254));
});

test('von Hand aus: bleibt aus, auch nach einem Neustart; an, sobald eine Ebene im Raum neu startet', async () => {
    const a = aufbau();
    await a.laufe(500);
    const e = ebene('ruhe', ['a', 'b'], { staerke: 0.5 });
    await a.richte([e]);
    await a.laufe(3_000);
    a.bridge.aendere('1', { on: false });
    a.bridge.befehle = [];
    await a.laufe(90_000);
    assert.ok(a.bridge.befehle.every((b) => b.id !== '1'));
    assert.equal((await a.lampe('1')).hand, true);

    const b = aufbau(a.ablage, a.bridge, 2_000_000);
    a.bridge.befehle = [];
    await b.laufe(10_000);
    assert.ok(
        a.bridge.befehle.some((x) => x.id === '2'),
        'die anderen laufen nach dem Neustart weiter',
    );
    assert.ok(
        a.bridge.befehle.every((x) => x.id !== '1'),
        'sie geht nachts nicht von selbst an',
    );

    const { nr, szene: s } = await b.takt.lies();
    await b.takt.speichere({ nr, szene: s, ebenen: [e, ebene('atmen', ['b'])] });
    await b.laufe(5_000);
    assert.ok(
        a.bridge.befehle.every((x) => x.id !== '1'),
        'eine Ebene im anderen Raum aendert nichts',
    );
    await b.takt.speichere({ nr: nr + 1, szene: s, ebenen: [e, ebene('atmen', ['a', 'b'])] });
    await b.laufe(5_000);
    assert.ok(a.bridge.befehle.some((x) => x.id === '1' && x.on));
});

test('von Hand aus mitten in der Bewegung: kein Befehl schaltet sie wieder ein, gleich zu welchem Zeitpunkt', async () => {
    for (let versatz = 0; versatz < 2_400; versatz += 130) {
        const a = aufbau();
        await a.laufe(500);
        await a.richte([ebene('ruhe', ['a', 'b'], { staerke: 0.3 }), ebene('atmen', ['a', 'b'], { tempo: 1, staerke: 0.6 })]);
        await a.laufe(5_000 + versatz);
        // Im dunkelsten Moment ist sie schon aus; das laesst sich nicht unterscheiden.
        if (!a.bridge.lichter.get('1')!.on) continue;
        a.bridge.aendere('1', { on: false });
        await a.laufe(30_000);
        assert.equal(a.bridge.lichter.get('1')!.on, false, `Versatz ${versatz}`);
        assert.equal((await a.lampe('1')).hand, true);
        assert.equal(a.logs.length, 0);
    }
});

test('von Hand wieder an: die Ebene uebernimmt', async () => {
    const a = aufbau();
    await a.laufe(500);
    await a.richte([ebene('ruhe', ['a'], { staerke: 0.5 })]);
    await a.laufe(3_000);
    a.bridge.aendere('1', { on: false });
    await a.laufe(3_000);
    a.bridge.aendere('1', { on: true, bri: 200 });
    a.bridge.befehle = [];
    await a.laufe(3_000);
    assert.deepEqual([a.bridge.befehle[0]?.id, a.bridge.befehle[0]?.bri], ['1', 127]);
});

test('anhalten gibt den Stand von davor zurueck, auch nach einem Neustart', async () => {
    const a = aufbau();
    a.bridge.aendere('2', { on: false, bri: 30 });
    await a.laufe(500);
    await a.richte([ebene('ruhe', ['a'], { staerke: 1 })]);
    await a.laufe(3_000);
    assert.equal(a.bridge.lichter.get('1')!.bri, 254);
    assert.equal(a.bridge.lichter.get('2')!.on, true);
    const b = aufbau(a.ablage, a.bridge, 2_000_000);
    await b.laufe(3_000);
    await b.takt.laufen(false);
    await b.laufe(3_000);
    assert.equal(a.bridge.lichter.get('1')!.bri, 100);
    assert.equal(a.bridge.lichter.get('1')!.on, true);
    assert.equal(a.bridge.lichter.get('2')!.on, false);
    a.bridge.befehle = [];
    await b.laufe(70_000);
    assert.equal(a.bridge.befehle.length, 0);
});

test('alles aus: alle Lampen aus, Steckdose bleibt, nichts geht wieder an', async () => {
    const a = aufbau();
    await a.laufe(500);
    await a.richte([ebene('ruhe', ['a', 'b'])]);
    await a.laufe(3_000);
    await a.takt.allesAus();
    await a.laufe(70_000);
    assert.deepEqual(
        [...a.bridge.lichter.values()].map((l) => l.on),
        [false, false, false, true],
    );
});

test('angehalten, waehrend eine Lampe ohne Strom war: am Wandschalter eingeschaltet bleibt sie an', async () => {
    const a = aufbau();
    a.bridge.aendere('1', { on: false, bri: 30 });
    await a.laufe(500);
    await a.richte([ebene('ruhe', ['a'])]);
    await a.laufe(3_000);
    a.bridge.aendere('1', { reachable: false });
    await a.laufe(3_000);
    await a.takt.laufen(false);
    await a.laufe(15_000);
    a.bridge.aendere('1', { reachable: true, on: true, bri: 254 });
    await a.laufe(30_000);
    assert.equal(a.bridge.lichter.get('1')!.on, true);
});

test('alles aus: ein abgelehnter Befehl wird wiederholt, aber nicht endlos', async () => {
    const a = aufbau();
    await a.laufe(500);
    await a.richte([], false);
    const setze = a.bridge.setze.bind(a.bridge);
    let fehler = 0;
    a.bridge.setze = async (id, z) => {
        if (id === '1' && fehler++ === 0) throw new Error('voll');
        return setze(id, z);
    };
    await a.takt.allesAus();
    await a.laufe(5_000);
    assert.equal(a.bridge.lichter.get('1')!.on, false);
    a.bridge.aendere('1', { on: true });
    a.bridge.setze = async () => {
        fehler++;
        throw new Error('voll');
    };
    fehler = 0;
    await a.laufe(11_000);
    await a.takt.allesAus();
    await a.laufe(60_000);
    assert.equal(fehler, 9, 'drei Lampen, je drei Versuche');
});

test('alles aus, waehrend ein Befehl noch unterwegs ist: gilt nicht als von Hand ausgeschaltet', async () => {
    const a = aufbau();
    await a.laufe(500);
    await a.richte([ebene('atmen', ['a', 'b'], { tempo: 1 })]);
    await a.laufe(4_000);
    const setze = a.bridge.setze.bind(a.bridge);
    let unterwegs = false;
    a.bridge.setze = async (id, z) => {
        await setze(id, z);
        if (unterwegs || z.on === false) return;
        unterwegs = true;
        await a.takt.allesAus();
    };
    await a.laufe(10_000);
    assert.ok(unterwegs);
    for (const id of ['1', '2', '3']) assert.deepEqual([a.bridge.lichter.get(id)!.on, (await a.lampe(id)).hand], [false, false]);
});

test('Steckdose: nur sie laesst sich einzeln schalten, ohne Strom gar nicht', async () => {
    const a = aufbau();
    await a.laufe(500);
    await a.richte([], false);
    assert.equal(await a.takt.schalte('1', false), 'unbekannt');
    assert.equal(await a.takt.schalte('77', false), 'unbekannt');
    assert.equal(await a.takt.schalte('9', false), 'ok');
    await a.laufe(1_000);
    assert.deepEqual(a.bridge.befehle, [{ id: '9', on: false }]);
    a.bridge.aendere('9', { reachable: false });
    await a.laufe(11_000);
    assert.equal(await a.takt.schalte('9', true), 'ohne_strom');
});

test('Bridge weg: seltener fragen, einmal melden, keine Befehle; danach geht es weiter', async () => {
    const a = aufbau();
    await a.laufe(500);
    await a.richte([ebene('atmen', ['a'], { tempo: 1 })]);
    await a.laufe(2_000);
    a.bridge.kaputt = true;
    await a.laufe(3_000);
    a.bridge.befehle = [];
    const davor = a.bridge.abfragen;
    await a.laufe(120_000);
    assert.ok(a.bridge.abfragen - davor <= 10, String(a.bridge.abfragen - davor));
    assert.equal(a.bridge.befehle.length, 0);
    assert.equal(a.logs.filter((l) => l.includes('antwortet nicht')).length, 1);
    assert.equal((await a.takt.stand()).fehler, true);
    a.bridge.kaputt = false;
    await a.laufe(35_000);
    assert.ok(a.bridge.befehle.length > 5);
});

test('eine Lampe, deren Befehle scheitern, haelt die anderen nicht auf', async () => {
    const a = aufbau();
    a.bridge.lehntAb = '1';
    await a.laufe(500);
    await a.richte([ebene('atmen', ['a', 'b'], { tempo: 1 })]);
    await a.laufe(20_000);
    assert.ok(a.bridge.befehle.length > 60);
    assert.ok(a.logs.length <= 5, String(a.logs.length));
});

test('speichern: alte Nummer 409, Unsinn 400, zu gross 413; zwei zugleich: genau einer gewinnt', async () => {
    const a = aufbau();
    const e = await Promise.all([1, 2].map(() => a.takt.speichere({ nr: 0, szene: szene(), ebenen: [] })));
    assert.deepEqual(
        e.map((x) => x.ok),
        [true, false],
    );
    assert.deepEqual(e[1], { ok: false, grund: 'veraltet' });
    assert.deepEqual(await a.takt.speichere({ nr: 1, szene: { raeume: 3 } }), { ok: false, grund: 'form' });
    assert.deepEqual(await a.takt.speichere(null), { ok: false, grund: 'form' });
    const voll = szene();
    for (let i = 0; i < 60; i++)
        voll.raeume.push({ ...voll.raeume[0], id: `r${i}`, p: Array.from({ length: 40 }, (_, k) => [k / 3, k / 7]) });
    voll.raeume.length = 60;
    assert.deepEqual(await a.takt.speichere({ nr: 1, szene: voll, ebenen: [] }), { ok: false, grund: 'zu_gross' });
    assert.equal((await a.takt.lies()).nr, 1);
});

test('speichern scheitert: der alte Stand gilt weiter, der naechste Versuch geht', async () => {
    const a = aufbau();
    const set = a.ablage.set.bind(a.ablage);
    a.ablage.set = async () => {
        throw new Error('voll');
    };
    await assert.rejects(a.takt.speichere({ nr: 0, szene: szene(), ebenen: [] }));
    a.ablage.set = set;
    assert.deepEqual(await a.takt.speichere({ nr: 0, szene: szene(), ebenen: [] }), { ok: true, nr: 1 });
});

test('Eingang: Kennungen und Arten streng, Zahlen begrenzt, Unbekanntes faellt weg', () => {
    const gut = { szene: { ...szene(), extra: 1 }, ebenen: [{ ...ebene('ruhe', ['a', 'weg']), staerke: 7, x: 5 }] };
    const s = saubereWohnung(gut)!;
    assert.equal('extra' in s.szene, false);
    assert.deepEqual([s.ebenen[0].staerke, s.ebenen[0].raeume], [1, ['a']]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- absichtlich Unsinn
    const mit = (tu: (d: any) => void) => {
        const d = JSON.parse(JSON.stringify(gut));
        tu(d);
        return saubereWohnung(d);
    };
    assert.equal(
        mit((d) => (d.szene.raeume[0].id = '"><img src=x>')),
        null,
    );
    assert.equal(
        mit((d) => (d.szene.raeume[1].id = 'a')),
        null,
    );
    assert.equal(
        mit((d) => (d.szene.raeume[0].f = ['red', 0, 0])),
        null,
    );
    assert.equal(
        mit((d) => (d.szene.raeume[0].p[0][0] = null)),
        null,
    );
    assert.equal(
        mit((d) => (d.ebenen[0].art = 'constructor')),
        null,
    );
    assert.equal(
        mit((d) => d.szene.moebel.push({ art: '__proto__' })),
        null,
    );
});

test('erster Start ohne Vorlage: je Hue-Raum ein Raum, jede Lampe in ihrem', async () => {
    const a = aufbau();
    await a.laufe(500);
    const { nr, szene: s } = await a.takt.lies();
    assert.equal(nr, 0);
    assert.deepEqual(
        s.raeume.map((r) => r.name),
        ['Links', 'Rechts'],
    );
    assert.equal(SZ.raumAn(s, s.lampen['3'].x, s.lampen['3'].y)?.name, 'Rechts');
    assert.equal(s.lampen['9'].typ, 'steckdose');
    assert.ok(saubereWohnung({ szene: s, ebenen: [] }), 'die Vorlage laesst sich so speichern');
});

test('Sonnenaufgang beginnt mit dem Start, nicht mit dem Anlegen', async () => {
    const a = aufbau();
    await a.laufe(500);
    await a.richte([ebene('sonne', ['a'], { tempo: 0, staerke: 1 })]);
    await a.laufe(10_000);
    assert.ok(a.bridge.befehle.length > 0);
    assert.ok(a.bridge.befehle.every((b) => (b.bri ?? 0) < 30));
});

const ROT: [number, number, number] = [255, 30, 15];

test('Farbe: jede Lampenart bekommt nur, was sie kann, und beim Anhalten ihre alte Farbe', async () => {
    const a = aufbau();
    a.bridge.aendere('1', { kind: 'color', xy: [0.2, 0.3] });
    a.bridge.aendere('2', { kind: 'ambiance', ct: 250 });
    await a.laufe(500);
    await a.richte([ebene('ruhe', ['a', 'b'], { farbe: ROT })]);
    await a.laufe(4_000);
    const erster = (id: string) => a.bridge.befehle.find((b) => b.id === id)!;
    assert.ok(erster('1').xy![0] > 0.6 && erster('1').ct === undefined, JSON.stringify(erster('1')));
    assert.ok(erster('2').ct! > 400 && erster('2').xy === undefined, JSON.stringify(erster('2')));
    assert.ok(erster('3').ct === undefined && erster('3').xy === undefined && erster('3').bri! > 0);
    // Die Farbe wechselt, die Helligkeit nicht
    a.bridge.befehle = [];
    const { nr, szene: s, ebenen } = await a.takt.lies();
    await a.takt.speichere({ nr, szene: s, ebenen: [{ ...ebenen[0], farbe: [35, 70, 255] }] });
    await a.laufe(4_000);
    assert.ok(erster('1').xy![0] < 0.2, JSON.stringify(erster('1')));
    assert.equal(erster('2').ct, 154);
    assert.equal(erster('3'), undefined, 'eine reine Weisslampe merkt von der Farbe nichts');
    a.bridge.befehle = [];
    await a.takt.laufen(false);
    await a.laufe(3_000);
    assert.deepEqual(erster('1'), { id: '1', on: true, bri: 100, xy: [0.2, 0.3] });
    assert.deepEqual(erster('2'), { id: '2', on: true, bri: 100, ct: 250 });
    assert.deepEqual(erster('3'), { id: '3', on: true, bri: 100 });
});

test('Ebene nur fuer farbige oder nur fuer weisse Lampen', async () => {
    const a = aufbau();
    a.bridge.aendere('1', { kind: 'color' });
    a.bridge.aendere('2', { kind: 'ambiance' });
    await a.laufe(500);
    await a.richte([ebene('ruhe', ['a', 'b'], { nur: 'farbe' })]);
    await a.laufe(3_000);
    assert.deepEqual([...new Set(a.bridge.befehle.map((b) => b.id))], ['1']);
    const { nr, szene: s, ebenen } = await a.takt.lies();
    await a.takt.speichere({ nr, szene: s, ebenen: [{ ...ebenen[0], nur: 'weiss' }] });
    a.bridge.befehle = [];
    await a.laufe(3_000);
    assert.deepEqual([...new Set(a.bridge.befehle.map((b) => b.id))].sort(), ['1', '2', '3']);
    assert.equal(a.bridge.lichter.get('1')!.bri, 100, 'die Farblampe ist zurueck auf ihrem Stand');
});

test('Farben: Weisstoene, Umrechnung und Mischung', () => {
    for (const k of [2200, 2700, 4000, 6400]) assert.ok(Math.abs(EB.alsKelvin(EB.kelvin(k)) - k) < 60, String(k));
    assert.ok(EB.alsKelvin([0, 0, 255]) > 6400 && EB.alsKelvin([255, 0, 0]) < 2050);
    for (const f of [ROT, [35, 70, 255], [40, 255, 70]] as Array<[number, number, number]>) {
        const z = EB.ausXy(EB.zuXy(f));
        assert.ok(
            f.every((v, i) => Math.abs(v - z[i]) < 6),
            `${f} ${z}`,
        );
    }
    const ton: [number, number, number] = [0, 0, 0];
    const v = EB.licht(
        [ebene('ruhe', ['a'], { farbe: [0, 0, 255], staerke: 1 }), ebene('ruhe', ['a'], { farbe: [255, 0, 0], staerke: 0.5 })],
        'a',
        0,
        0,
        0,
        0,
        undefined,
        ton,
    );
    assert.equal(v, 1);
    assert.ok(Math.abs(ton[0] - 127.5) < 0.1 && ton[1] === 0 && Math.abs(ton[2] - 127.5) < 0.1, String(ton));
    for (let i = 0; i < 200; i++) {
        EB.licht([ebene('farben', ['a'])], 'a', i * 9, 0, i, 0, undefined, ton);
        assert.ok(ton.every((x) => x >= 0 && x <= 255.01) && Math.max(...ton) > 250 && Math.min(...ton) < 5, String(ton));
    }
});

const beiBewegung = (mehr: Partial<Ebene> = {}): Ebene =>
    ebene('ruhe', ['b'], { wann: 'bewegung', melder: ['7'], nachlauf: 60, staerke: 0.5, ...mehr });

test('Bewegung: Licht an, Nachlauf ab der letzten Bewegung, danach der Stand von davor', async () => {
    const a = aufbau();
    a.bridge.aendere('3', { on: false, bri: 40 });
    a.bridge.melde('7', false);
    await a.laufe(500);
    await a.richte([beiBewegung()]);
    await a.laufe(20_000);
    assert.equal(a.bridge.befehle.length, 0, 'ohne Bewegung passiert nichts');
    a.bridge.melde('7', true);
    const von = a.uhr.ms;
    while (a.bridge.befehle.length === 0 && a.uhr.ms - von < 5_000) a.uhr.ms += await a.takt.schritt();
    assert.ok(a.uhr.ms - von <= 1_600, `${a.uhr.ms - von} ms`);
    assert.deepEqual([a.bridge.befehle[0].id, a.bridge.befehle[0].on, a.bridge.befehle[0].bri], ['3', true, 127]);
    assert.deepEqual(Object.keys((await a.takt.stand()).aktiv).length, 1);
    // Das eigene Licht macht hell: das darf sie nicht ausschalten
    a.bridge.melde('7', true, false);
    await a.laufe(90_000);
    assert.equal(a.bridge.lichter.get('3')!.on, true);
    a.bridge.melde('7', false, false);
    await a.laufe(50_000);
    assert.equal(a.bridge.lichter.get('3')!.on, true, 'Nachlauf');
    await a.laufe(15_000);
    assert.equal(a.bridge.lichter.get('3')!.on, false);
    assert.ok(a.bridge.befehle.every((b) => b.id === '3'));
});

test('Bewegung: bei Helligkeit bleibt es aus, ausser die Ebene will es immer', async () => {
    for (const dunkel of [true, false]) {
        const a = aufbau();
        a.bridge.aendere('3', { on: false });
        a.bridge.melde('7', true, false);
        await a.laufe(500);
        await a.richte([beiBewegung({ dunkel })]);
        await a.laufe(10_000);
        assert.equal(a.bridge.lichter.get('3')!.on, !dunkel);
    }
});

test('Bewegung: neue Bewegung mitten im Ausgehen merkt sich nicht das eigene Licht als Stand von davor', async () => {
    for (let versatz = 0; versatz < 1_500; versatz += 120) {
        const a = aufbau();
        a.bridge.aendere('3', { on: false });
        a.bridge.melde('7', true);
        await a.laufe(500);
        await a.richte([beiBewegung({ nachlauf: 5 })]);
        await a.laufe(5_000);
        a.bridge.melde('7', false);
        await a.laufe(4_000 + versatz);
        a.bridge.melde('7', true);
        await a.laufe(5_000);
        a.bridge.melde('7', false);
        await a.laufe(15_000);
        assert.equal(a.bridge.lichter.get('3')!.on, false, `Versatz ${versatz}`);
    }
});

test('Bewegung: von Hand ausgemacht bleibt aus, bis die Bewegung zu Ende ist', async () => {
    const a = aufbau();
    a.bridge.aendere('3', { on: false });
    a.bridge.melde('7', true);
    await a.laufe(500);
    await a.richte([beiBewegung()]);
    await a.laufe(5_000);
    a.bridge.aendere('3', { on: false });
    await a.laufe(30_000);
    assert.equal(a.bridge.lichter.get('3')!.on, false);
    a.bridge.melde('7', false);
    await a.laufe(70_000);
    a.bridge.melde('7', true);
    await a.laufe(5_000);
    assert.equal(a.bridge.lichter.get('3')!.on, true);
});

test('Melder: nur gefragt, wenn jemand auf sie wartet; ein kaputter stoert die Lampen nicht', async () => {
    const a = aufbau();
    a.bridge.melde('7', false);
    await a.laufe(500);
    await a.richte([ebene('atmen', ['a'], { tempo: 1 })]);
    await a.laufe(30_000);
    assert.equal(a.bridge.gelesen, 0);
    a.bridge.liesMelder = async () => {
        throw new Error('weg');
    };
    const { nr, szene: s, ebenen } = await a.takt.lies();
    await a.takt.speichere({ nr, szene: s, ebenen: [...ebenen, beiBewegung()] });
    a.bridge.befehle = [];
    a.logs.length = 0;
    await a.laufe(20_000);
    assert.ok(a.bridge.befehle.length > 30);
    assert.ok(a.logs.length > 0 && a.logs.length <= 6, String(a.logs.length));
});

test('Melder: bekommt seinen Platz im passenden Raum; Testen geht nur, wenn die Ebene wartet', async () => {
    const a = aufbau();
    a.bridge.aendere('3', { on: false });
    a.bridge.melde('7', false, false);
    await a.laufe(500);
    const e = beiBewegung({ nachlauf: 10 });
    await a.richte([e], false);
    assert.equal(await a.takt.probiere(e.id), false);
    await a.takt.laufen(true);
    await a.laufe(2_000);
    const { szene: s } = await a.takt.lies();
    assert.equal(SZ.raumAn(s, s.melder!['7'].x, s.melder!['7'].y)?.id, 'b');
    assert.equal(await a.takt.probiere(e.id), true);
    await a.laufe(2_000);
    assert.equal(a.bridge.lichter.get('3')!.on, true);
    await a.laufe(12_000);
    assert.equal(a.bridge.lichter.get('3')!.on, false);
});

test('Ebenen von vor der Farbe lassen sich weiter laden', () => {
    const alt = Object.fromEntries(
        Object.entries(ebene('ruhe', ['a'])).filter(([k]) => !['farbe', 'nur', 'wann', 'melder', 'nachlauf', 'dunkel'].includes(k)),
    );
    const neu = saubereWohnung({ szene: szene(), ebenen: [alt] })!.ebenen[0];
    assert.deepEqual([neu.wann, neu.nur, neu.farbe, neu.melder], ['immer', 'alle', EB.WARM, []]);
});

test('Zeitgeber: start laeuft von selbst, schliesse wartet und beendet', async () => {
    const bridge = new Nachbau();
    const takt = new HueTakt(bridge, new Ablage(), { pause: 50 });
    takt.start();
    for (let i = 0; i < 100 && bridge.abfragen === 0; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(bridge.abfragen, 1);
    await takt.schliesse();
    takt.start();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(bridge.abfragen, 1);
});

test('Waende: der Nachbar geht mit, Zerdruecktes und Ueberkreuztes wird abgelehnt', () => {
    const s = szene();
    const q = SZ.wandZiehen(s, 0, 1, 48, 30)!;
    assert.equal(q.raeume[0].p[1][0], 450);
    assert.equal(q.raeume[1].p[0][0], 458);
    assert.equal(SZ.wandZiehen(s, 0, 1, 390, 0), null);
    assert.equal(SZ.eckeZiehen(s, 0, 0, 500, 200), null);
    assert.deepEqual(s, szene());
    assert.equal(SZ.raumZiehen(s, 1, 200, 0).lampen['3'].x, 800);
    assert.equal(SZ.raumZiehen(s, 1, 200, 0).lampen['1'].x, 100);
});

test('Moebel legen sich an die Wand, ein Fenster sitzt darin; Streifen leuchten auf ihrem Verlauf', () => {
    const s = szene();
    const M = SZ.moebelNeu(s, 'schrank', 200, 36);
    assert.equal(M.y - M.t / 2, 0);
    assert.deepEqual([SZ.moebelNeu(s, 'fenster', 20, 150).x, s.moebel[1].w], [0, 90]);
    assert.deepEqual(
        SZ.orte(
            {
                x: 0,
                y: 0,
                z: 0,
                typ: 'streifen',
                p: [
                    [0, 0],
                    [100, 0],
                    [100, 100],
                ],
            },
            4,
        ),
        [
            [25, 0],
            [75, 0],
            [100, 25],
            [100, 75],
        ],
    );
});

test('Ebenen: immer 0 bis 1; Seite und Takt rechnen gleich', async () => {
    const h = { log: () => undefined, now: () => 0, speicherGlobal: () => new Ablage() };
    const routen = erzeugeHuePlugin(h, new Nachbau())!.routen!;
    const skript = (await routen.find((r) => r.pfad === '/skript')!.behandle({ body: null, nutzerId: 'x' })).seite!.inhalt;
    const teil = skript.slice(0, skript.indexOf('function Raum3D'));
    const seite = vm.runInNewContext(`${teil}; ({ EB, SZ })`) as { EB: typeof EB; SZ: typeof SZ };
    new vm.Script(skript);
    for (const art of Object.keys(EB.ARTEN) as EbenenArt[]) {
        const e = ebene(art, ['a']);
        for (let i = 0; i < 300; i++) {
            const ort = [i * 7 - 900, i * 5 - 700, i * 1.7, i % 250, [-900, -700, 400, 300]] as const;
            const w = EB.wert(e, ...ort);
            assert.ok(w >= 0 && w <= 1, `${art} ${w}`);
            assert.equal(seite.EB.wert(e, ...ort), w);
        }
    }
    assert.equal(seite.SZ.raumAn(szene(), 600, 100)?.id, 'b');
});

test('Plugin: haengt am Retriever, ohne Bridge nichts, alle Routen nur mit Sitzung, Seite ohne Inline-Code', async () => {
    assert.equal((HuePlaygroundRetriever as unknown as { plugin: unknown }).plugin, HUE_PLUGIN);
    const [host, user] = [process.env.HUE_BRIDGE_HOST, process.env.HUE_BRIDGE_USER];
    delete process.env.HUE_BRIDGE_HOST;
    delete process.env.HUE_BRIDGE_USER;
    try {
        assert.deepEqual(HUE_PLUGIN.erzeuge({ log: () => undefined, now: () => 0, speicherGlobal: () => new Ablage() }), {});
    } finally {
        if (host !== undefined) process.env.HUE_BRIDGE_HOST = host;
        if (user !== undefined) process.env.HUE_BRIDGE_USER = user;
    }
    const bridge = new Nachbau();
    const p = erzeugeHuePlugin({ log: () => undefined, now: () => HueTakt.NULLPUNKT, speicherGlobal: () => new Ablage() }, bridge)!;
    assert.ok(p.routen!.every((r) => r.anmeldung === 'pflicht' && r.nurSitzung));
    const ruf = (methode: string, pfad: string, body: unknown = null): Promise<HuePluginAntwort> =>
        p.routen!.find((r) => r.methode === methode && r.pfad === pfad)!.behandle({ body, nutzerId: 'x' });
    const html = (await ruf('GET', '')).seite!.inhalt;
    assert.ok(!/<style|\sstyle=|<script>|\son[a-z]+=/.test(html));
    for (const pfad of ['', '/skript', '/stil']) assert.ok(Buffer.byteLength((await ruf('GET', pfad)).seite!.inhalt) < 256 * 1024);
    assert.ok(!/\sstyle=/.test((await ruf('GET', '/skript')).seite!.inhalt));
    await p.takt.schritt();
    assert.equal((await ruf('PUT', '/wohnung', { nr: 5, szene: szene(), ebenen: [] })).status, 409);
    assert.equal((await ruf('PUT', '/wohnung', { nr: 0, szene: szene(), ebenen: [] })).status, 200);
    assert.equal((await ruf('POST', '/lauf', { an: 'ja' })).status, 400);
    assert.equal((await ruf('POST', '/lauf', { an: true })).status, 200);
    assert.equal((await ruf('POST', '/schalten', { id: '1', on: true })).status, 404);
    assert.equal((await ruf('POST', '/schalten', { id: '9', on: false })).status, 200);
    assert.equal(((await ruf('GET', '/stand')).json as { lights: unknown[] }).lights.length, 4);
});
