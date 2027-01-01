/**
 * Unit-Test (0.13.0 Projekt-Dog, Phase 2 „Speicher“): die Ablage im Plugin-Speicher.
 * - aendere: Nummern lueckenlos (nacheinander und parallel), Konflikt und Abbruch rollen zurueck (kein Ereignis, Zaehler
 *   und geaendertAm unveraendert), fehlender Kopf → nicht_gefunden, Verweise auf neue Knoten, Leser im tx;
 * - binde: eine Bindung voll/lesen/eingang/gemini je Kennel, Lauscher fuer mehrere Projekte, Grenzen 20/5, vorhanden;
 * - Lauscher-Merker: beanspruche zweimal → nur der erste; zwei Clients parallel → genau einer; faellig, gemeldet, fehlgeschlagen;
 * - loesche(pid) leert die vier Tabellen nur fuer diese pid; Projekt ohne Bindung bleibt beim Besitzer;
 * - Grenzen: hoechstens MAX_KNOTEN_JE_PROJEKT Knoten ausser verworfenen (Abbruch, nichts geschrieben), mit `reserve`
 *   KNOTEN_RESERVE_PFLICHT darueber; offene Eingaenge zaehlen im tx;
 *   ereignisse mit mehr als 500 knotenNrs (Stuecke) liefert die neuesten in richtiger Ordnung, auch mit Fortsetzung.
 * Zwei Ablagen auf demselben Speicher stehen fuer zwei Prozesse; die echte Datenbank prueft der Server.
 */

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import type { IProjektStore } from '../packages/dogs-projekt/dist/Projekt/ablage/IProjektStore';
import { RamSpeicher, projektAblage, projektTabellen } from './support/projektWelt';
import {
    KNOTEN_RESERVE_PFLICHT,
    MAX_KNOTEN_JE_PROJEKT,
    type ProjektAenderung,
    type ProjektKnotenNeu,
    type ProjektZugangArt,
} from '../packages/dogs-projekt/dist/Projekt/ablage/IProjektStore';

let uhr = 1_000_000;
const speicher = new RamSpeicher();
let store: IProjektStore;
let store2: IProjektStore;

before(() => {
    store = projektAblage(speicher, () => uhr);
    store2 = projektAblage(speicher, () => uhr);
});

let laufend = 0;
async function neuesProjekt(besitzerId = 'u1'): Promise<string> {
    const pid = `p${String(++laufend).padStart(11, '0')}`;
    assert.equal(await store.anlegen({ pid, titel: `Projekt ${pid}`, besitzerId, einstellung: '{}' }), 'angelegt');
    return pid;
}

function aufgabe(titel: string, elternNr: ProjektKnotenNeu['elternNr'] = null): ProjektKnotenNeu {
    return {
        elternNr,
        art: 'aufgabe',
        titel,
        kurz: '',
        text: `Text ${titel}`,
        status: 'entwurf',
        wartetAuf: '',
        vonArt: 'agent',
        von: 'u1',
    };
}

/** Eine Aenderung: ein neuer Knoten mit seinem Ereignis 'angelegt'. */
function anlegenPlan(titel: string): ProjektAenderung<string> {
    return {
        wert: titel,
        neu: [aufgabe(titel)],
        ereignisse: [
            { knotenNr: { neu: 0 }, art: 'angelegt', vonArt: 'agent', von: 'u1', kurz: titel, statusNach: 'entwurf', knotenVer: 1 },
        ],
    };
}

test('aendere: Nummern lueckenlos, nacheinander und parallel', async () => {
    const pid = await neuesProjekt();
    for (let i = 0; i < 15; i++) {
        const r = await store.aendere(pid, async () => anlegenPlan(`a${i}`));
        assert.ok(r.ok);
        assert.deepEqual(r.knotenNrs, [i + 1]);
        assert.deepEqual(r.ereignisNrs, [i + 1]);
    }
    const parallel = await Promise.all(Array.from({ length: 15 }, (_, i) => store.aendere(pid, async () => anlegenPlan(`b${i}`))));
    assert.ok(parallel.every((r) => r.ok));
    const kopf = await store.kopf(pid);
    assert.equal(kopf?.knotenNr, 30);
    assert.equal(kopf?.ereignisNr, 30);
    const knoten = await store.schlank(pid);
    assert.deepEqual(
        knoten.map((k) => k.nr),
        Array.from({ length: 30 }, (_, i) => i + 1),
    );
    const ereignisse = await store.ereignisseAb(pid, 0, 100);
    assert.deepEqual(
        ereignisse.map((e) => e.nr),
        Array.from({ length: 30 }, (_, i) => i + 1),
    );
    // Jedes Ereignis zeigt auf den Knoten, den dieselbe Aenderung angelegt hat.
    const titelJeNr = new Map(knoten.map((k) => [k.nr, k.titel]));
    for (const e of ereignisse) assert.equal(titelJeNr.get(e.knotenNr), e.kurz);
    // Absteigend mit Fortsetzung, Langtext nur auf Wunsch.
    const seite = await store.ereignisse(pid, { vorNr: 11, grenze: 3 });
    assert.deepEqual(
        seite.map((e) => e.nr),
        [10, 9, 8],
    );
    assert.equal(seite[0].text, undefined);
    const [mitText] = await store.knoten(pid, [1], true);
    assert.equal(mitText.text, 'Text a0');
    const [ohneText] = await store.knoten(pid, [1], false);
    assert.equal(ohneText.text, undefined);
});

test('aendere: Konflikt rollt alles zurueck — kein Ereignis, Zaehler unveraendert', async () => {
    const pid = await neuesProjekt();
    assert.ok((await store.aendere(pid, async () => anlegenPlan('x'))).ok);
    const vorher = await store.kopf(pid);
    uhr += 1000;
    const r = await store.aendere(pid, async () => ({
        wert: null,
        knoten: [{ nr: 1, erwartet: { status: 'entwurf', ver: 2 }, setze: { titel: 'neu', ver: 3 } }],
        neu: [aufgabe('kind', 1)],
        ereignisse: [{ knotenNr: 1, art: 'geaendert', vonArt: 'agent', von: 'u1', kurz: 'neu' }],
    }));
    assert.equal(r.ok, false);
    assert.ok(!r.ok && r.fehler === 'konflikt' && 'konflikt' in r);
    if (!r.ok && r.fehler === 'konflikt' && 'aktuell' in r) {
        assert.equal((r.aktuell as { ver: number }).ver, 1);
        assert.equal((r.aktuell as { titel: string }).titel, 'x');
    }
    const nachher = await store.kopf(pid);
    assert.deepEqual(nachher, vorher);
    assert.equal((await store.schlank(pid)).length, 1);
    assert.equal((await store.ereignisseAb(pid, 0, 10)).length, 1);

    // Mit passender Version greift es: ver und Titel neu, ein Ereignis mehr.
    const ok = await store.aendere(pid, async (leser) => {
        const [k] = await leser.knoten([1]);
        return {
            wert: k.ver,
            knoten: [{ nr: 1, erwartet: { status: k.status, ver: k.ver }, setze: { titel: 'neu', ver: k.ver + 1 } }],
            ereignisse: [{ knotenNr: 1, art: 'geaendert', vonArt: 'agent', von: 'u1', kurz: 'neu', knotenVer: k.ver + 1 }],
        };
    });
    assert.ok(ok.ok);
    const [k] = await store.knoten(pid, [1], false);
    assert.equal(k.ver, 2);
    assert.equal(k.titel, 'neu');
    assert.equal(k.geaendertAm, uhr);
    assert.equal((await store.kopf(pid))?.ereignisNr, 2);
});

test('aendere: Abbruch aus plane rollt zurueck; fehlender Kopf → nicht_gefunden', async () => {
    const pid = await neuesProjekt();
    const vorher = await store.kopf(pid);
    uhr += 1000;
    const r = await store.aendere(pid, async () => ({ abbruch: true, fehler: 'ungueltig', grund: 'titel_leer' }) as const);
    assert.deepEqual(r, { ok: false, fehler: 'ungueltig', abbruch: true, grund: 'titel_leer', aktuell: undefined });
    assert.deepEqual(await store.kopf(pid), vorher);

    const fehlt = await store.aendere('gibtesnicht0', async () => anlegenPlan('x'));
    assert.deepEqual(fehlt, { ok: false, fehler: 'nicht_gefunden' });
});

test('aendere: Leser im tx — Kinder, offene Kind-Fragen, Vorfahren; Verweise auf neue Knoten', async () => {
    const pid = await neuesProjekt();
    const frage = (titel: string, elternNr: ProjektKnotenNeu['elternNr']): ProjektKnotenNeu => ({
        ...aufgabe(titel, elternNr),
        art: 'frage',
        status: 'offen',
        wartetAuf: 'mensch',
    });
    const r = await store.aendere(pid, async () => ({
        wert: null,
        neu: [{ ...aufgabe('bereich'), art: 'bereich', status: 'offen' }, aufgabe('aufgabe', { neu: 0 }), frage('f1', { neu: 1 })],
        ereignisse: [0, 1, 2].map((i) => ({ knotenNr: { neu: i }, art: 'angelegt', vonArt: 'agent', von: 'u1', kurz: `k${i}` })),
    }));
    assert.ok(r.ok);
    assert.deepEqual(r.knotenNrs, [1, 2, 3]);
    const gelesen = await store.aendere(pid, async (leser) => ({
        wert: {
            kopf: leser.kopf.knotenNr,
            kinder: (await leser.kinder(1)).map((k) => k.nr),
            oben: (await leser.kinder(null)).map((k) => k.nr),
            fragen: (await leser.offeneKindFragen(2)).map((k) => k.nr),
            vorfahren: (await leser.vorfahren(3)).map((k) => k.nr),
        },
    }));
    assert.ok(gelesen.ok);
    assert.deepEqual(gelesen.wert, { kopf: 3, kinder: [2], oben: [1], fragen: [3], vorfahren: [2, 1] });
    // wartet: Frage wartet auf den Menschen; eine Aufgabe in rueckfrage fehlt dort.
    await store.aendere(pid, async () => ({
        wert: null,
        knoten: [{ nr: 2, erwartet: { status: 'entwurf', ver: 1 }, setze: { status: 'rueckfrage', wartetAuf: 'mensch', ver: 2 } }],
    }));
    assert.deepEqual(
        (await store.wartet(pid, 'mensch', 10)).map((k) => k.nr),
        [3],
    );
});

test('wartet: Fortsetzung bei gleichem Zeitstempel verliert keine Zeile', async () => {
    const pid = await neuesProjekt();
    uhr += 1000;
    const fragen = [1, 2, 3, 4].map((i) => ({ ...aufgabe(`f${i}`), art: 'frage', status: 'offen', wartetAuf: 'mensch' }));
    assert.ok((await store.aendere(pid, async () => ({ wert: null, neu: fragen }))).ok);
    const erste = await store.wartet(pid, 'mensch', 3);
    assert.deepEqual(
        erste.map((k) => k.nr),
        [4, 3, 2],
    );
    const letzte = erste[erste.length - 1];
    assert.deepEqual(
        (await store.wartet(pid, 'mensch', 3, letzte.geaendertAm, letzte.nr)).map((k) => k.nr),
        [1],
    );
});

test('binde: eine exklusive Bindung je Kennel, Lauscher mehrfach, Grenzen 20/5', async () => {
    const p1 = await neuesProjekt();
    const p2 = await neuesProjekt();
    const zeile = (pid: string, kennelId: string, art: ProjektZugangArt) => ({
        pid,
        kennelId,
        art,
        geburt: 'g',
        gebundenVon: 'u1',
        gebundenAls: 'besitzer',
    });
    assert.equal(await store.binde(zeile(p1, 'k-voll', 'voll')), 'angelegt');
    for (const art of ['voll', 'lesen', 'eingang', 'gemini'] as const) {
        assert.equal(await store.binde(zeile(p2, 'k-voll', art)), 'vergeben', art);
    }
    assert.equal(await store.binde(zeile(p1, 'k-voll', 'lauscher')), 'vorhanden');
    // Lauscher fuer zwei Projekte; ein Kennel mit Lauscher-Bindung darf noch eine exklusive haben.
    assert.equal(await store.binde(zeile(p1, 'k-lausch', 'lauscher')), 'angelegt');
    assert.equal(await store.binde(zeile(p2, 'k-lausch', 'lauscher')), 'angelegt');
    assert.equal(await store.binde(zeile(p2, 'k-lausch', 'voll')), 'vorhanden');
    assert.equal(await store.binde(zeile('gibtesnicht0', 'k-x', 'voll')), 'nicht_gefunden');

    // Grenzen: 20 ohne Lauscher, 5 Lauscher je Projekt.
    const p3 = await neuesProjekt();
    for (let i = 0; i < 20; i++) assert.equal(await store.binde(zeile(p3, `k3-${i}`, i % 2 ? 'lesen' : 'voll')), 'angelegt');
    assert.equal(await store.binde(zeile(p3, 'k3-zuviel', 'eingang')), 'zu_viele');
    for (let i = 0; i < 5; i++) assert.equal(await store.binde(zeile(p3, `l3-${i}`, 'lauscher')), 'angelegt');
    assert.equal(await store.binde(zeile(p3, 'l3-zuviel', 'lauscher')), 'zu_viele');
    assert.equal((await store.zugaenge(p3)).length, 25);

    // Mit Ereignis: in derselben Transaktion, knotenNr 0.
    const p4 = await neuesProjekt();
    assert.equal(
        await store.binde(zeile(p4, 'k4', 'gemini'), { art: 'bindung', vonArt: 'nutzer', von: 'u1', kurz: 'k4 gemini' }),
        'angelegt',
    );
    const [e] = await store.ereignisseAb(p4, 0, 10);
    assert.equal(e.nr, 1);
    assert.equal(e.knotenNr, 0);
    assert.equal((await store.kopf(p4))?.ereignisNr, 1);
    // Abgelehnt: kein Ereignis.
    assert.equal(await store.binde(zeile(p4, 'k-voll', 'voll'), { art: 'bindung', vonArt: 'nutzer', von: 'u1', kurz: 'x' }), 'vergeben');
    assert.equal((await store.kopf(p4))?.ereignisNr, 1);

    // Neu binden, loesen.
    assert.equal(await store.bindeNeu(p4, 'k4', { geburt: 'g2', gebundenVon: 'u2', gebundenAls: 'editor' }), true);
    assert.equal((await store.zugang(p4, 'k4'))?.geburt, 'g2');
    assert.equal(await store.bindeNeu(p4, 'fehlt', { geburt: 'g2', gebundenVon: 'u2', gebundenAls: 'editor' }), false);
    assert.equal(await store.loese(p4, 'k4', { art: 'bindung', vonArt: 'nutzer', von: 'u1', kurz: 'weg' }), true);
    assert.equal(await store.loese(p4, 'k4', { art: 'bindung', vonArt: 'nutzer', von: 'u1', kurz: 'weg' }), false);
    assert.equal((await store.kopf(p4))?.ereignisNr, 2);
    assert.deepEqual((await store.zugaengeVonKennel('k-lausch')).map((z) => z.pid).sort(), [p1, p2].sort());
});

test('Lauscher-Merker: beanspruche nur einmal, faellig, gemeldet, fehlgeschlagen', async () => {
    const pid = await neuesProjekt();
    assert.equal(
        await store.binde({ pid, kennelId: 'lau', art: 'lauscher', geburt: 'g', gebundenVon: 'u1', gebundenAls: 'besitzer' }),
        'angelegt',
    );
    assert.equal(
        await store.binde({ pid, kennelId: 'voll', art: 'voll', geburt: 'g', gebundenVon: 'u1', gebundenAls: 'besitzer' }),
        'angelegt',
    );
    assert.ok(!(await store.lauscherFaellig()).some((z) => z.pid === pid));
    await store.aendere(pid, async () => anlegenPlan('x'));
    await store.aendere(pid, async () => anlegenPlan('y'));
    const faellig = (await store.lauscherFaellig()).filter((z) => z.pid === pid);
    assert.deepEqual(
        faellig.map((z) => [z.kennelId, z.ereignisNr]),
        [['lau', 2]],
    );

    assert.equal(await store.beanspruche(pid, 'lau', 2, uhr, 60_000), true);
    assert.equal(await store.beanspruche(pid, 'lau', 2, uhr, 60_000), false);
    assert.equal(await store.beanspruche(pid, 'voll', 2, uhr, 60_000), false);
    await store.fehlgeschlagen(pid, 'lau', uhr + 10);
    assert.equal((await store.zugang(pid, 'lau'))?.fehlerFolge, 1);
    assert.equal(await store.beanspruche(pid, 'lau', 2, uhr + 11, 60_000), true);
    await store.gemeldet(pid, 'lau', 2, uhr + 20);
    const z = await store.zugang(pid, 'lau');
    assert.deepEqual([z?.gemeldetBis, z?.fehlerFolge, z?.sperreBis], [2, 0, uhr + 20]);
    assert.ok(!(await store.lauscherFaellig()).some((f) => f.pid === pid));
    assert.equal(await store.beanspruche(pid, 'lau', 2, uhr + 100, 60_000), false);
    // Ueberspringen setzt gemeldetBis, fehlerFolge 0.
    await store.aendere(pid, async () => anlegenPlan('z'));
    await store.fehlgeschlagen(pid, 'lau', uhr + 30);
    await store.fehlgeschlagen(pid, 'lau', uhr + 40, 3);
    const z2 = await store.zugang(pid, 'lau');
    assert.deepEqual([z2?.gemeldetBis, z2?.fehlerFolge], [3, 0]);
});

test('beanspruche: zwei Clients auf derselben Datei parallel → genau einer', async () => {
    const pid = await neuesProjekt();
    assert.equal(
        await store.binde({ pid, kennelId: 'lau', art: 'lauscher', geburt: 'g', gebundenVon: 'u1', gebundenAls: 'besitzer' }),
        'angelegt',
    );
    for (let runde = 1; runde <= 10; runde++) {
        await store.aendere(pid, async () => anlegenPlan(`r${runde}`));
        const jetzt = uhr + runde * 1_000_000;
        const ergebnisse = await Promise.all([
            store.beanspruche(pid, 'lau', runde, jetzt, 1000),
            store2.beanspruche(pid, 'lau', runde, jetzt, 1000),
            store2.beanspruche(pid, 'lau', runde, jetzt, 1000),
        ]);
        assert.equal(ergebnisse.filter(Boolean).length, 1, `Runde ${runde}: ${ergebnisse}`);
        await store.gemeldet(pid, 'lau', runde, jetzt);
    }
});

test('aendere: zwei Clients parallel auf ein Projekt — lueckenlos, keine verlorene Aenderung', async () => {
    const pid = await neuesProjekt();
    assert.ok((await store.aendere(pid, async () => anlegenPlan('ziel'))).ok);
    const eine = (s: IProjektStore) =>
        s.aendere(pid, async (leser) => {
            const [k] = await leser.knoten([1]);
            return {
                wert: k.ver,
                knoten: [{ nr: 1, erwartet: { status: k.status, ver: k.ver }, setze: { ver: k.ver + 1 } }],
                ereignisse: [{ knotenNr: 1, art: 'geaendert', vonArt: 'agent', von: 'u1', kurz: 'v', knotenVer: k.ver + 1 }],
            };
        });
    const alle = await Promise.all(Array.from({ length: 10 }, (_, i) => eine(i % 2 ? store : store2)));
    const erfolgreich = alle.filter((r) => r.ok).length;
    const konflikte = alle.filter((r) => !r.ok && r.fehler === 'konflikt').length;
    assert.equal(erfolgreich + konflikte, 10);
    const [k] = await store.knoten(pid, [1], false);
    assert.equal(k.ver, 1 + erfolgreich);
    const nrs = (await store.ereignisseAb(pid, 0, 100)).map((e) => e.nr);
    assert.deepEqual(
        nrs,
        Array.from({ length: 1 + erfolgreich }, (_, i) => i + 1),
    );
});

test('loesche(pid) leert die vier Tabellen nur fuer diese pid', async () => {
    const weg = await neuesProjekt();
    const bleibt = await neuesProjekt();
    for (const pid of [weg, bleibt]) {
        await store.aendere(pid, async () => anlegenPlan('x'));
        assert.equal(
            await store.binde({ pid, kennelId: `l-${pid}`, art: 'lauscher', geburt: 'g', gebundenVon: 'u1', gebundenAls: 'besitzer' }),
            'angelegt',
        );
    }
    assert.equal(await store.loesche(weg), true);
    assert.equal(await store.loesche(weg), false);
    const zaehle = async (pid: string) => [
        await projektTabellen(speicher).projektKopf.count({ where: { pid } }),
        await projektTabellen(speicher).projektKnoten.count({ where: { pid } }),
        await projektTabellen(speicher).projektEreignis.count({ where: { pid } }),
        await projektTabellen(speicher).projektZugang.count({ where: { pid } }),
    ];
    assert.deepEqual(await zaehle(weg), [0, 0, 0, 0]);
    assert.deepEqual(await zaehle(bleibt), [1, 1, 1, 1]);
    // Nach dem Loeschen findet aendere den Kopf nicht mehr.
    assert.deepEqual(await store.aendere(weg, async () => anlegenPlan('y')), { ok: false, fehler: 'nicht_gefunden' });
});

test('Kopf: anlegen, vorhanden, aendereKopf mit Ereignis, Projekt ohne Bindung bleibt beim Besitzer', async () => {
    const pid = await neuesProjekt('besitzer-x');
    assert.equal(await store.anlegen({ pid, titel: 'doppelt', besitzerId: 'u9', einstellung: '{}' }), 'vorhanden');
    assert.deepEqual(
        (await store.koepfeVonBesitzer('besitzer-x')).map((k) => k.pid),
        [pid],
    );
    assert.equal(await store.zaehleVonBesitzer('besitzer-x'), 1);
    assert.equal((await store.zugaenge(pid)).length, 0);
    uhr += 5;
    assert.equal(
        await store.aendereKopf(
            pid,
            { titel: 'Neu', einstellung: '{"binden":"besitzer"}' },
            { art: 'einstellung', vonArt: 'nutzer', von: 'besitzer-x', kurz: 'Titel' },
        ),
        true,
    );
    const kopf = await store.kopf(pid);
    assert.deepEqual([kopf?.titel, kopf?.einstellung, kopf?.ereignisNr, kopf?.geaendertAm], ['Neu', '{"binden":"besitzer"}', 1, uhr]);
    const [e] = await store.ereignisse(pid, { grenze: 5, mitText: true });
    assert.deepEqual([e.nr, e.knotenNr, e.art, e.text], [1, 0, 'einstellung', null]);
    assert.equal(
        await store.aendereKopf('gibtesnicht0', { titel: 'x' }, { art: 'einstellung', vonArt: 'nutzer', von: 'u', kurz: '' }),
        false,
    );
    assert.deepEqual(
        (await store.koepfe([pid, 'gibtesnicht0'])).map((k) => k.pid),
        [pid],
    );
});

/** Knoten direkt einspielen (ohne 2000 Transaktionen) und den Zaehler des Kopfes nachziehen. */
async function saeeKnoten(pid: string, anzahl: number, art = 'bereich', status = 'offen'): Promise<void> {
    const kopf = (await store.kopf(pid))!;
    const ab = kopf.knotenNr + 1;
    await projektTabellen(speicher).projektKnoten.createMany({
        data: Array.from({ length: anzahl }, (_, i) => ({
            pid,
            nr: ab + i,
            elternNr: null,
            art,
            titel: `K${ab + i}`,
            kurz: '',
            text: '',
            status,
            wartetAuf: art === 'eingang' && status === 'neu' ? 'mensch' : '',
            vonArt: 'agent',
            von: 'u1',
            angelegtAm: BigInt(uhr),
            geaendertAm: BigInt(uhr),
        })),
    });
    await projektTabellen(speicher).projektKopf.update({ where: { pid }, data: { knotenNr: kopf.knotenNr + anzahl } });
}

test('aendere: hoechstens MAX_KNOTEN_JE_PROJEKT Knoten — darueber Abbruch zu_viele_knoten, nichts geschrieben', async () => {
    assert.equal(MAX_KNOTEN_JE_PROJEKT, 2000);
    const pid = await neuesProjekt();
    await saeeKnoten(pid, MAX_KNOTEN_JE_PROJEKT - 2);
    const plan = (n: number) => async (): Promise<ProjektAenderung<string>> => ({
        wert: 'ok',
        neu: Array.from({ length: n }, (_, i) => aufgabe(`neu ${i}`)),
        ereignisse: [{ knotenNr: { neu: 0 }, art: 'angelegt', vonArt: 'agent', von: 'u1', kurz: 'x' }],
    });
    // Zwei auf einmal ueber die Grenze: nichts.
    const vorher = (await store.kopf(pid))!;
    const r = await store.aendere(pid, plan(3));
    assert.deepEqual(r, { ok: false, fehler: 'ungueltig', abbruch: true, grund: 'zu_viele_knoten' });
    const nachher = (await store.kopf(pid))!;
    assert.deepEqual([nachher.knotenNr, nachher.ereignisNr], [vorher.knotenNr, vorher.ereignisNr]);
    assert.equal(await projektTabellen(speicher).projektKnoten.count({ where: { pid } }), MAX_KNOTEN_JE_PROJEKT - 2);
    // Genau bis zur Grenze: ja; danach nichts mehr, auch kein einzelner.
    assert.ok((await store.aendere(pid, plan(2))).ok);
    assert.equal(await projektTabellen(speicher).projektKnoten.count({ where: { pid } }), MAX_KNOTEN_JE_PROJEKT);
    const r2 = await store.aendere(pid, plan(1));
    assert.equal(r2.ok, false);
    assert.equal(!r2.ok && 'grund' in r2 ? r2.grund : null, 'zu_viele_knoten');
    // Aenderungen ohne neue Knoten gehen weiter.
    assert.ok(
        (
            await store.aendere(pid, async () => ({
                wert: 'x',
                ereignisse: [{ knotenNr: 1, art: 'geaendert', vonArt: 'agent', von: 'u1', kurz: 'k' }],
            }))
        ).ok,
    );
});

test('aendere: verworfene Knoten zaehlen nicht; `reserve` darf KNOTEN_RESERVE_PFLICHT ueber die Grenze', async () => {
    const pid = await neuesProjekt();
    // 3000 verworfene (z. B. gesichtete Eingaenge) und MAX - 1 lebende: Platz fuer genau einen.
    await saeeKnoten(pid, 3000, 'eingang', 'verworfen');
    await saeeKnoten(pid, MAX_KNOTEN_JE_PROJEKT - 1, 'bereich', 'offen');
    const plan = (n: number, reserve?: boolean) => async (): Promise<ProjektAenderung<string>> => ({
        wert: 'ok',
        neu: Array.from({ length: n }, (_, i) => aufgabe(`neu ${i}`)),
        ...(reserve === undefined ? {} : { reserve }),
    });
    const grund = (r: { ok: boolean }): unknown => (!r.ok && 'grund' in r ? r.grund : null);
    assert.equal(grund(await store.aendere(pid, plan(2))), 'zu_viele_knoten');
    assert.ok((await store.aendere(pid, plan(1))).ok);
    assert.equal(grund(await store.aendere(pid, plan(1))), 'zu_viele_knoten');
    assert.equal(grund(await store.aendere(pid, plan(1, false))), 'zu_viele_knoten');
    // Reserve: bis MAX + KNOTEN_RESERVE_PFLICHT, keiner mehr.
    assert.equal(grund(await store.aendere(pid, plan(KNOTEN_RESERVE_PFLICHT + 1, true))), 'zu_viele_knoten');
    assert.ok((await store.aendere(pid, plan(KNOTEN_RESERVE_PFLICHT, true))).ok);
    assert.equal(grund(await store.aendere(pid, plan(1, true))), 'zu_viele_knoten');
    // Gezaehlt nach den Updates derselben Aenderung: wer im selben Zug einen Knoten verwirft, bekommt dessen Platz.
    const [frei] = await store.knoten(pid, [3001], false);
    assert.equal(frei.status, 'offen');
    const r = await store.aendere(pid, async () => ({
        wert: 'ok',
        knoten: [{ nr: frei.nr, erwartet: { status: frei.status, ver: frei.ver }, setze: { status: 'verworfen' } }],
        neu: [aufgabe('Ersatz')],
        reserve: true,
    }));
    assert.ok(r.ok);
    assert.equal(
        await projektTabellen(speicher).projektKnoten.count({ where: { pid, status: { not: 'verworfen' } } }),
        MAX_KNOTEN_JE_PROJEKT + KNOTEN_RESERVE_PFLICHT,
    );
});

test('Leser im tx: offeneEingaenge zaehlt nur Eingaenge in neu', async () => {
    const pid = await neuesProjekt();
    await saeeKnoten(pid, 3, 'eingang', 'neu');
    await saeeKnoten(pid, 2, 'eingang', 'uebernommen');
    await saeeKnoten(pid, 1, 'eingang', 'verworfen');
    await saeeKnoten(pid, 4, 'bereich', 'offen');
    const r = await store.aendere(pid, async (leser) => ({ wert: await leser.offeneEingaenge() }));
    assert.ok(r.ok);
    assert.equal(r.ok ? r.wert : -1, 3);
});

test('ereignisse: mehr als 500 knotenNrs in Stuecken — die neuesten, absteigend, mit Fortsetzung', async () => {
    const pid = await neuesProjekt();
    // 1200 Ereignisse an 1200 Knoten-Nummern, dazu 300 an Knoten ausserhalb der Auswahl (verzahnt).
    const daten: { pid: string; nr: number; knotenNr: number; art: string; vonArt: string; von: string; am: bigint; kurz: string }[] = [];
    for (let nr = 1; nr <= 1500; nr++) {
        const knotenNr = nr % 5 === 0 ? 5000 + nr : nr;
        daten.push({ pid, nr, knotenNr, art: 'angelegt', vonArt: 'agent', von: 'u1', am: BigInt(uhr), kurz: `E${nr}` });
    }
    await projektTabellen(speicher).projektEreignis.createMany({ data: daten });
    await projektTabellen(speicher).projektKopf.update({ where: { pid }, data: { ereignisNr: 1500 } });
    const auswahl = Array.from({ length: 1500 }, (_, i) => i + 1); // 1200 davon haben Ereignisse
    const erwartet = daten
        .filter((e) => e.knotenNr <= 1500)
        .map((e) => e.nr)
        .reverse();

    const erste = await store.ereignisse(pid, { knotenNrs: auswahl, grenze: 50 });
    assert.deepEqual(
        erste.map((e) => e.nr),
        erwartet.slice(0, 50),
    );
    // Seite fuer Seite ueber `vorNr` bis zum Ende — keine Luecke, keine Doppelung.
    const gesehen: number[] = [];
    let vor: number | undefined;
    for (;;) {
        const seite = await store.ereignisse(pid, { knotenNrs: auswahl, grenze: 200, ...(vor !== undefined ? { vorNr: vor } : {}) });
        if (seite.length === 0) break;
        gesehen.push(...seite.map((e) => e.nr));
        vor = seite[seite.length - 1].nr;
    }
    assert.deepEqual(gesehen, erwartet);
    // Leere Auswahl = keine Ereignisse; ohne Auswahl = alle.
    assert.deepEqual(await store.ereignisse(pid, { knotenNrs: [], grenze: 10 }), []);
    assert.equal((await store.ereignisse(pid, { grenze: 10 }))[0].nr, 1500);
});
