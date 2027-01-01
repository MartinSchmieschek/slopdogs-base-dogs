/**
 * Unit-Test (0.13.0 Projekt-Dog, Phase 6 „Aenderungs-Lauscher“): ProjektMelder auf einer echten Ablage (Speicher im RAM)
 * mit Fake-Uhr, Fake-Timern, Fake-Pruefung und Fake-Laeufer.
 * - Entprellen: 30 s nach der letzten Aenderung, spaetestens 120 s nach der ersten;
 * - nur Lauscher-Ereignisse → kein Lauf, gemeldet ohne Sperre; Filter `arten` inkl. wartet_mensch;
 * - Body: feste Feldliste (kein Langtext, keine Nutzer-IDs), hoechstens 20, `weitere`, Titel/Kurz gekappt;
 * - Rueckfall 1, 5, 15 min, der dritte Fehlschlag ueberspringt, Lauscher bleibt aktiv; `erneutNachMs` geht vor, wenn groesser;
 * - Pruefung scheitert (fremde Hand, Editor, Binder ohne Rolle) → kein Lauf; Gesamtfrist 60 s;
 * - zwei Melder auf zwei Clients derselben Datei → genau ein Lauf; startRunde holt Liegengebliebenes nach; schliesse.
 */

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { RamSpeicher, projektAblage } from './support/projektWelt';
import type { IProjektStore, ProjektZugangZeile } from '../packages/dogs-projekt/dist/Projekt/ablage/IProjektStore';
import {
    ProjektMelder,
    type ProjektMeldung,
    type ProjektMelderLaufErgebnis,
    type ProjektMelderPruefung,
    type ProjektMelderTimer,
} from '../packages/dogs-projekt/dist/Projekt/kern/ProjektMelder';

const SEK = 1000;
const MIN = 60 * SEK;

/** Fake-Uhr und Fake-Timer in einem: `spule` stellt die Uhr vor und feuert faellige Timer der Reihe nach. */
class FakeZeit implements ProjektMelderTimer {
    jetzt = 1_000_000_000;
    private naechste = 1;
    private readonly timer = new Map<number, { zeit: number; fn: () => unknown }>();

    readonly uhr = (): number => this.jetzt;

    setze(fn: () => unknown, ms: number): unknown {
        const id = this.naechste++;
        this.timer.set(id, { zeit: this.jetzt + ms, fn });
        return id;
    }

    loesche(handle: unknown): void {
        this.timer.delete(handle as number);
    }

    /** Uhr um `ms` vor; faellige Timer feuern nach Zeit. `warten` = auf jeden Rueckgabe-Promise warten, sonst sammeln. */
    async spule(ms: number, warten = true): Promise<Promise<unknown>[]> {
        const ziel = this.jetzt + ms;
        const gesammelt: Promise<unknown>[] = [];
        for (;;) {
            let frueheste: [number, { zeit: number; fn: () => unknown }] | null = null;
            for (const eintrag of this.timer)
                if (eintrag[1].zeit <= ziel && (!frueheste || eintrag[1].zeit < frueheste[1].zeit)) frueheste = eintrag;
            if (!frueheste) break;
            this.timer.delete(frueheste[0]);
            this.jetzt = Math.max(this.jetzt, frueheste[1].zeit);
            const r = Promise.resolve(frueheste[1].fn());
            if (warten) await r;
            else gesammelt.push(r);
        }
        this.jetzt = ziel;
        return gesammelt;
    }

    get anzahl(): number {
        return this.timer.size;
    }
}

const zeit = new FakeZeit();
const speicher = new RamSpeicher();
let store: IProjektStore;
let store2: IProjektStore;

before(() => {
    store = projektAblage(speicher, zeit.uhr);
    store2 = projektAblage(speicher, zeit.uhr);
});

// ------------------------------------------------------------------ Hilfen

let laufend = 0;
async function neuesProjekt(): Promise<string> {
    const pid = `m${String(++laufend).padStart(11, '0')}`;
    assert.equal(await store.anlegen({ pid, titel: `Projekt ${pid}`, besitzerId: 'besitzer-geheim', einstellung: '{}' }), 'angelegt');
    return pid;
}

async function bindeLauscher(pid: string, kennelId: string, arten: readonly string[] | null = null): Promise<void> {
    const zeile = { pid, kennelId, art: 'lauscher' as const, geburt: 'g', gebundenVon: 'binder-geheim', gebundenAls: 'editor' };
    assert.equal(await store.binde({ ...zeile, arten: arten === null ? null : JSON.stringify(arten) }), 'angelegt');
}

interface EreignisVorgabe {
    art?: string;
    vonArt?: string;
    wartetAuf?: string;
    titel?: string;
    kurz?: string;
    statusNach?: string;
}

/** Ein neuer Knoten mit einem Ereignis — Langtexte und Nutzer-IDs tragen „GEHEIM“, damit der Body-Test sie findet. */
async function ereignis(pid: string, e: EreignisVorgabe = {}): Promise<void> {
    const r = await store.aendere(pid, async () => ({
        wert: null,
        neu: [
            {
                elternNr: null,
                art: 'aufgabe',
                titel: e.titel ?? 'Aufgabe',
                kurz: 'Knoten-Kurz',
                text: 'GEHEIM Langtext des Knotens',
                status: e.statusNach ?? 'entwurf',
                wartetAuf: e.wartetAuf ?? '',
                vonArt: e.vonArt ?? 'agent',
                von: 'GEHEIM-nutzer',
            },
        ],
        ereignisse: [
            {
                knotenNr: { neu: 0 },
                art: e.art ?? 'angelegt',
                vonArt: e.vonArt ?? 'agent',
                von: 'GEHEIM-nutzer',
                kurz: e.kurz ?? 'kurz',
                text: 'GEHEIM Langtext des Ereignisses',
                statusNach: e.statusNach ?? 'entwurf',
                wartetAuf: e.wartetAuf ?? '',
            },
        ],
    }));
    assert.ok(r.ok);
}

interface Lauf {
    pid: string;
    kennel: string;
    ausfuehrender: string;
    body: ProjektMeldung;
    signal: AbortSignal;
}

interface Aufbau {
    melder: ProjektMelder;
    laeufe: Lauf[];
    pruefungen: string[];
    logs: string[];
}

function neuerMelder(
    o: {
        store?: IProjektStore;
        pruefe?: (z: ProjektZugangZeile) => Promise<ProjektMelderPruefung>;
        laufe?: (z: ProjektZugangZeile, signal: AbortSignal) => Promise<ProjektMelderLaufErgebnis>;
    } = {},
): Aufbau {
    const laeufe: Lauf[] = [];
    const pruefungen: string[] = [];
    const logs: string[] = [];
    const melder = new ProjektMelder({
        store: o.store ?? store,
        uhr: zeit.uhr,
        timer: zeit,
        log: (t) => logs.push(t),
        pruefe: async (z) => {
            pruefungen.push(`${z.pid}/${z.kennelId}`);
            return o.pruefe ? o.pruefe(z) : { ok: true, ausfuehrender: 'kennel-besitzer' };
        },
        laufe: async (z, ausfuehrender, body, signal) => {
            laeufe.push({ pid: z.pid, kennel: z.kennelId, ausfuehrender, body, signal });
            return o.laufe ? o.laufe(z, signal) : { ok: true };
        },
    });
    return { melder, laeufe, pruefungen, logs };
}

const nurPid = (laeufe: Lauf[], pid: string) => laeufe.filter((l) => l.pid === pid);

// ------------------------------------------------------------------ Tests

test('Entprellen: 30 s nach der letzten Aenderung', async () => {
    const pid = await neuesProjekt();
    await bindeLauscher(pid, 'lau');
    const { melder, laeufe } = neuerMelder();
    await ereignis(pid);
    melder.angestossen(pid);
    await zeit.spule(20 * SEK);
    await ereignis(pid);
    melder.angestossen(pid);
    await zeit.spule(30 * SEK - 1);
    assert.equal(laeufe.length, 0, 'vor 30 s nach der letzten Aenderung kein Lauf');
    await zeit.spule(1);
    assert.equal(laeufe.length, 1);
    assert.equal(laeufe[0].ausfuehrender, 'kennel-besitzer');
    assert.deepEqual(
        laeufe[0].body.ereignisse.map((e) => e.nr),
        [1, 2],
    );
    const z = await store.zugang(pid, 'lau');
    assert.equal(z?.gemeldetBis, 2);
    assert.equal(z?.sperreBis, zeit.jetzt + 60 * SEK, 'Mindestabstand 60 s nach dem Lauf');
    await melder.schliesse();
});

test('Entprellen: spaetestens 120 s nach der ersten Aenderung', async () => {
    const pid = await neuesProjekt();
    await bindeLauscher(pid, 'lau');
    const { melder, laeufe } = neuerMelder();
    const erste = zeit.jetzt;
    for (let i = 0; i < 6; i++) {
        await ereignis(pid);
        melder.angestossen(pid);
        await zeit.spule(20 * SEK);
    }
    // t = erste + 120 s: der Timer der letzten Aenderung (bei +100 s) zielt auf +120 s, nicht +130 s.
    assert.equal(zeit.jetzt, erste + 120 * SEK);
    assert.equal(laeufe.length, 1);
    assert.equal(laeufe[0].body.bis, 6);
    await melder.schliesse();
});

test('nur Lauscher-Ereignisse → kein Lauf, gemeldet ohne Sperre', async () => {
    const pid = await neuesProjekt();
    await bindeLauscher(pid, 'lau');
    const { melder, laeufe, pruefungen } = neuerMelder();
    await ereignis(pid, { vonArt: 'lauscher' });
    await ereignis(pid, { vonArt: 'lauscher', art: 'geaendert' });
    melder.angestossen(pid);
    await zeit.spule(30 * SEK);
    assert.equal(laeufe.length, 0);
    assert.equal(pruefungen.length, 0, 'ohne Lauf keine Pruefung');
    const z = await store.zugang(pid, 'lau');
    assert.deepEqual([z?.gemeldetBis, z?.sperreBis, z?.fehlerFolge], [2, 0, 0]);

    // Gemischt: ein Lauscher-Ereignis steht im Body, wenn ein anderes den Lauf ausloest.
    await ereignis(pid, { vonArt: 'lauscher' });
    await ereignis(pid, { vonArt: 'agent' });
    melder.angestossen(pid);
    await zeit.spule(30 * SEK);
    assert.equal(laeufe.length, 1);
    assert.deepEqual(
        laeufe[0].body.ereignisse.map((e) => [e.nr, e.vonArt]),
        [
            [3, 'lauscher'],
            [4, 'agent'],
        ],
    );
    await melder.schliesse();
});

test('Filter arten: Liste und wartet_mensch; nichts passt → gemeldet ohne Lauf', async () => {
    const pid = await neuesProjekt();
    await bindeLauscher(pid, 'lau-filter', ['freigegeben', 'wartet_mensch']);
    await bindeLauscher(pid, 'lau-nichts', ['abgenommen']);
    await bindeLauscher(pid, 'lau-alle');
    const { melder, laeufe } = neuerMelder();
    await ereignis(pid, { art: 'angelegt' });
    await ereignis(pid, { art: 'freigegeben', wartetAuf: 'worker', statusNach: 'freigegeben' });
    await ereignis(pid, { art: 'geprueft_fragen', wartetAuf: 'mensch', statusNach: 'rueckfrage' });
    await ereignis(pid, { art: 'geaendert' });
    melder.angestossen(pid);
    await zeit.spule(30 * SEK);

    const je = (kennel: string) => laeufe.filter((l) => l.kennel === kennel);
    assert.equal(je('lau-filter').length, 1);
    assert.deepEqual(
        je('lau-filter')[0].body.ereignisse.map((e) => [e.art, e.status, e.wartetAuf]),
        [
            ['freigegeben', 'freigegeben', 'worker'],
            ['geprueft_fragen', 'rueckfrage', 'mensch'],
        ],
    );
    assert.equal(je('lau-alle').length, 1);
    assert.equal(je('lau-alle')[0].body.ereignisse.length, 4);
    assert.equal(je('lau-nichts').length, 0);
    assert.equal((await store.zugang(pid, 'lau-nichts'))?.gemeldetBis, 4);
    await melder.schliesse();
});

test('Body: feste Feldliste, kein Langtext, keine Nutzer-IDs, hoechstens 20, weitere, gekappt', async () => {
    const pid = await neuesProjekt();
    await bindeLauscher(pid, 'lau');
    const { melder, laeufe } = neuerMelder();
    for (let i = 1; i <= 25; i++) await ereignis(pid, { titel: `T${i} ${'x'.repeat(200)}`, kurz: `K${i} ${'y'.repeat(270)}` });
    melder.angestossen(pid);
    await zeit.spule(30 * SEK);
    assert.equal(laeufe.length, 1);
    const body = laeufe[0].body;
    assert.deepEqual(Object.keys(body).sort(), ['bis', 'ereignisse', 'projekt', 'titel', 'weitere']);
    assert.deepEqual([body.projekt, body.titel, body.bis, body.weitere], [pid, `Projekt ${pid}`, 25, 5]);
    assert.deepEqual(
        body.ereignisse.map((e) => e.nr),
        Array.from({ length: 20 }, (_, i) => i + 1),
        'die ersten 20 ab gemeldetBis',
    );
    for (const e of body.ereignisse) {
        assert.deepEqual(Object.keys(e).sort(), ['art', 'knoten', 'kurz', 'nr', 'status', 'titel', 'vonArt', 'wartetAuf']);
        assert.equal(e.knoten, e.nr, 'je Ereignis ein neuer Knoten');
        assert.ok(e.titel.startsWith(`T${e.nr} `));
        assert.equal(e.titel.length, 120);
        assert.ok(e.kurz.startsWith(`K${e.nr} `));
        assert.equal(e.kurz.length, 200);
    }
    const json = JSON.stringify(body);
    assert.ok(!json.includes('GEHEIM'), 'kein Langtext, keine Nutzer-ID');
    assert.ok(!json.includes('besitzer-geheim') && !json.includes('binder-geheim'));
    assert.equal((await store.zugang(pid, 'lau'))?.gemeldetBis, 25, 'gemeldet bis X, weitere nicht nachgeliefert');
    await melder.schliesse();
});

test('Rueckfall 1, 5, 15 min; der dritte Fehlschlag ueberspringt; Lauscher bleibt aktiv', async () => {
    const pid = await neuesProjekt();
    await bindeLauscher(pid, 'lau');
    let scheitern = true;
    const { melder, laeufe, logs } = neuerMelder({
        laufe: async () => (scheitern ? { ok: false, grund: 'lead_fehler' } : { ok: true }),
    });
    await ereignis(pid);
    melder.angestossen(pid);
    await zeit.spule(30 * SEK);
    assert.equal(laeufe.length, 1);
    let z = await store.zugang(pid, 'lau');
    assert.deepEqual([z?.fehlerFolge, z?.sperreBis, z?.gemeldetBis], [1, zeit.jetzt + 1 * MIN, 0]);

    await zeit.spule(1 * MIN);
    assert.equal(laeufe.length, 1, 'Sperre gilt bis einschliesslich sperreBis');
    await zeit.spule(1);
    assert.equal(laeufe.length, 2, 'Nachfass-Timer nach 1 min');
    z = await store.zugang(pid, 'lau');
    assert.deepEqual([z?.fehlerFolge, z?.sperreBis], [2, zeit.jetzt + 5 * MIN]);

    await zeit.spule(5 * MIN + 1);
    assert.equal(laeufe.length, 3, 'Nachfass-Timer nach 5 min');
    z = await store.zugang(pid, 'lau');
    assert.deepEqual([z?.fehlerFolge, z?.gemeldetBis, z?.sperreBis], [0, 1, zeit.jetzt + 15 * MIN], 'uebersprungen');
    assert.ok(logs.some((l) => l === `[projekt-lauscher] pid=${pid} kennel=lau grund=lead_fehler uebersprungen_bis=1`));

    await zeit.spule(30 * MIN);
    assert.equal(laeufe.length, 3, 'uebersprungener Stapel wird nicht wiederholt');

    scheitern = false;
    await ereignis(pid);
    melder.angestossen(pid);
    await zeit.spule(30 * SEK);
    assert.equal(laeufe.length, 4, 'Lauscher bleibt aktiv');
    assert.deepEqual(
        laeufe[3].body.ereignisse.map((e) => e.nr),
        [2],
    );
    await melder.schliesse();
});

test('erneutNachMs: groesser geht vor, kleiner nicht', async () => {
    const pid = await neuesProjekt();
    await bindeLauscher(pid, 'lau');
    let erneutNachMs = 10 * MIN;
    const { melder, laeufe } = neuerMelder({ laufe: async () => ({ ok: false, grund: 'zu_viele', erneutNachMs }) });
    await ereignis(pid);
    melder.angestossen(pid);
    await zeit.spule(30 * SEK);
    assert.equal((await store.zugang(pid, 'lau'))?.sperreBis, zeit.jetzt + 10 * MIN);
    await zeit.spule(10 * MIN);
    assert.equal(laeufe.length, 1, 'nicht vor Ablauf von erneutNachMs');
    erneutNachMs = 10 * SEK;
    await zeit.spule(1);
    assert.equal(laeufe.length, 2);
    assert.equal((await store.zugang(pid, 'lau'))?.sperreBis, zeit.jetzt + 5 * MIN, 'Rueckfall 5 min schlaegt 10 s');
    await melder.schliesse();
});

test('Pruefung scheitert (fremde Hand, Editor, Binder ohne Rolle) → kein Lauf, Rueckfall, Log ohne IDs', async () => {
    const gruende = new Map<string, string>([
        ['lau-hand', 'fremde_hand'],
        ['lau-editor', 'editoren_am_kennel'],
        ['lau-binder', 'binder_ohne_rolle'],
    ]);
    const pid = await neuesProjekt();
    for (const kennel of gruende.keys()) await bindeLauscher(pid, kennel);
    const { melder, laeufe, pruefungen, logs } = neuerMelder({
        pruefe: async (z) => ({ ok: false, grund: gruende.get(z.kennelId)! }),
    });
    await ereignis(pid);
    melder.angestossen(pid);
    await zeit.spule(30 * SEK);
    assert.equal(laeufe.length, 0);
    assert.equal(pruefungen.length, 3);
    for (const [kennel, grund] of gruende) {
        const z = await store.zugang(pid, kennel);
        assert.deepEqual([z?.fehlerFolge, z?.gemeldetBis, z?.sperreBis], [1, 0, zeit.jetzt + 1 * MIN]);
        assert.ok(logs.includes(`[projekt-lauscher] pid=${pid} kennel=${kennel} grund=${grund} versuch=1`));
    }
    // Frisch je Versuch: nach 1 min wird erneut geprueft (nichts gemerkt).
    await zeit.spule(1 * MIN + 1);
    assert.equal(pruefungen.length, 6);
    assert.equal(laeufe.length, 0);
    assert.ok(
        logs.every((l) => !/geheim|kennel-besitzer/i.test(l)),
        'keine Nutzer-IDs im Log',
    );
    await melder.schliesse();
});

test('Gesamtfrist 60 s: Lauf haengt → Abbruch-Signal, Fehlschlag frist', async () => {
    const pid = await neuesProjekt();
    await bindeLauscher(pid, 'lau');
    let gestartet!: () => void;
    const laeuft = new Promise<void>((r) => (gestartet = r));
    const { melder, laeufe, logs } = neuerMelder({
        laufe: () => {
            gestartet();
            return new Promise<ProjektMelderLaufErgebnis>(() => undefined);
        },
    });
    await ereignis(pid);
    melder.angestossen(pid);
    const offen = await zeit.spule(30 * SEK, false);
    await laeuft;
    assert.equal(laeufe[0].signal.aborted, false);
    await zeit.spule(60 * SEK);
    await Promise.all(offen);
    assert.equal(laeufe[0].signal.aborted, true);
    assert.equal((await store.zugang(pid, 'lau'))?.fehlerFolge, 1);
    assert.ok(logs.includes(`[projekt-lauscher] pid=${pid} kennel=lau grund=frist versuch=1`));
    await melder.schliesse();
});

test('zwei Melder auf zwei Clients derselben Ablage → genau ein Lauf', async () => {
    const pid = await neuesProjekt();
    await bindeLauscher(pid, 'lau');
    const a = neuerMelder({ store });
    const b = neuerMelder({ store: store2 });
    for (let runde = 1; runde <= 5; runde++) {
        await ereignis(pid);
        a.melder.angestossen(pid);
        b.melder.angestossen(pid);
        // Beide Entprell-Timer feuern gleichzeitig, die Durchgaenge laufen nebeneinander.
        await Promise.all(await zeit.spule(30 * SEK, false));
        assert.equal(a.laeufe.length + b.laeufe.length, runde, `Runde ${runde}`);
        await zeit.spule(2 * MIN);
        assert.equal(a.laeufe.length + b.laeufe.length, runde, `Runde ${runde}: kein Nachlauf`);
    }
    await a.melder.schliesse();
    await b.melder.schliesse();
});

test('startRunde holt Liegengebliebenes nach, auch nach Ablauf einer Sperre', async () => {
    const pid = await neuesProjekt();
    await bindeLauscher(pid, 'lau');
    await bindeLauscher(pid, 'lau-gesperrt');
    await ereignis(pid);
    await ereignis(pid);
    // lau-gesperrt: eine tote Instanz hielt den Anspruch noch 2 min.
    assert.equal(await store.beanspruche(pid, 'lau-gesperrt', 2, zeit.jetzt, 2 * MIN), true);
    const { melder, laeufe } = neuerMelder();
    await melder.startRunde();
    assert.deepEqual(
        nurPid(laeufe, pid).map((l) => [l.kennel, l.body.bis]),
        [['lau', 2]],
    );
    await zeit.spule(2 * MIN + 1);
    assert.deepEqual(
        nurPid(laeufe, pid).map((l) => [l.kennel, l.body.bis]),
        [
            ['lau', 2],
            ['lau-gesperrt', 2],
        ],
    );
    const vorher = nurPid(laeufe, pid).length;
    await melder.startRunde();
    assert.equal(nurPid(laeufe, pid).length, vorher, 'zweite Runde: nichts mehr faellig');
    await melder.schliesse();
});

test('schliesse: Timer weg, kein Lauf mehr, Anstoss danach ohne Wirkung', async () => {
    const pid = await neuesProjekt();
    await bindeLauscher(pid, 'lau');
    const { melder, laeufe } = neuerMelder();
    await ereignis(pid);
    melder.angestossen(pid);
    const timerVorher = zeit.anzahl;
    await melder.schliesse();
    assert.equal(zeit.anzahl, timerVorher - 1);
    melder.angestossen(pid);
    await zeit.spule(5 * MIN);
    assert.equal(laeufe.length, 0);
});

test('Schleifen-Bremse: erst filtern, dann Anstoss — passt nur ein Lauscher-Ereignis, kein Lauf', async () => {
    const pid = await neuesProjekt();
    await bindeLauscher(pid, 'lau', ['freigegeben']);
    const { melder, laeufe } = neuerMelder();
    await ereignis(pid, { art: 'angelegt', vonArt: 'agent' });
    await ereignis(pid, { art: 'freigegeben', vonArt: 'lauscher', wartetAuf: 'worker', statusNach: 'freigegeben' });
    melder.angestossen(pid);
    await zeit.spule(30 * SEK);
    assert.equal(laeufe.length, 0);
    assert.equal((await store.zugang(pid, 'lau'))?.gemeldetBis, 2);
    await melder.schliesse();
});

test('schliesse waehrend eines Laufs: Signal abgebrochen, nichts geschrieben', async () => {
    const pid = await neuesProjekt();
    await bindeLauscher(pid, 'lau');
    let gestartet!: () => void;
    const laeuft = new Promise<void>((r) => (gestartet = r));
    const { melder, laeufe } = neuerMelder({
        laufe: () => {
            gestartet();
            return new Promise<ProjektMelderLaufErgebnis>(() => undefined);
        },
    });
    await ereignis(pid);
    melder.angestossen(pid);
    const offen = await zeit.spule(30 * SEK, false);
    await laeuft;
    await melder.schliesse();
    await Promise.all(offen);
    assert.equal(laeufe[0].signal.aborted, true);
    const z = await store.zugang(pid, 'lau');
    assert.deepEqual([z?.fehlerFolge, z?.gemeldetBis], [0, 0], 'kein fehlgeschlagen, kein gemeldet');
});

test('schliesse waehrend der Pruefung: kein Lauf, nichts geschrieben', async () => {
    const pid = await neuesProjekt();
    await bindeLauscher(pid, 'lau');
    let inPruefung!: () => void;
    const pruefungLaeuft = new Promise<void>((r) => (inPruefung = r));
    let freigeben!: (p: ProjektMelderPruefung) => void;
    const { melder, laeufe } = neuerMelder({
        pruefe: () => {
            inPruefung();
            return new Promise<ProjektMelderPruefung>((r) => (freigeben = r));
        },
    });
    await ereignis(pid);
    melder.angestossen(pid);
    const offen = await zeit.spule(30 * SEK, false);
    await pruefungLaeuft;
    const zu = melder.schliesse();
    freigeben({ ok: false, grund: 'fremde_hand' });
    await zu;
    await Promise.all(offen);
    assert.equal(laeufe.length, 0);
    assert.equal((await store.zugang(pid, 'lau'))?.fehlerFolge, 0);
});

test('letzterLaufAm: gesetzt bei gelungenem und gescheitertem Lauf, nicht bei gescheiterter Pruefung oder gemeldet ohne Lauf', async () => {
    const pid = await neuesProjekt();
    await bindeLauscher(pid, 'lau-ok');
    await bindeLauscher(pid, 'lau-fehl');
    await bindeLauscher(pid, 'lau-pruef');
    await bindeLauscher(pid, 'lau-filter', ['abgenommen']);
    const { melder } = neuerMelder({
        pruefe: async (z) =>
            z.kennelId === 'lau-pruef' ? { ok: false, grund: 'editoren' } : { ok: true, ausfuehrender: 'kennel-besitzer' },
        laufe: async (z) => (z.kennelId === 'lau-fehl' ? { ok: false, grund: 'lead_fehler' } : { ok: true }),
    });
    assert.equal((await store.zugang(pid, 'lau-ok'))?.letzterLaufAm, null, 'vor dem ersten Lauf: null');
    await ereignis(pid);
    melder.angestossen(pid);
    await zeit.spule(30 * SEK);
    const lauf = zeit.jetzt;
    assert.equal((await store.zugang(pid, 'lau-ok'))?.letzterLaufAm, lauf, 'gelungen');
    assert.equal((await store.zugang(pid, 'lau-fehl'))?.letzterLaufAm, lauf, 'gescheitert');
    assert.equal((await store.zugang(pid, 'lau-pruef'))?.letzterLaufAm, null, 'Pruefung gescheitert: kein Lauf');
    const filter = await store.zugang(pid, 'lau-filter');
    assert.deepEqual([filter?.gemeldetBis, filter?.letzterLaufAm], [1, null], 'gemeldet ohne Lauf');
    // Ein spaeterer „gemeldet ohne Lauf“ laesst den letzten Lauf stehen.
    await store.gemeldet(pid, 'lau-ok', 5, 0);
    assert.equal((await store.zugang(pid, 'lau-ok'))?.letzterLaufAm, lauf);
    await melder.schliesse();
});
