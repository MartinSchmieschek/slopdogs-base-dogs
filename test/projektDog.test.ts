/**
 * dogs-projekt 0.1.0, `ProjektDog`: cacheClass live ohne ICacheable, Bereinigung der Anfrage (pid weg, Kappung, unbekannte
 * Felder weg), Text mit Budget, `+N weitere` und Fortsetzung, und der Ablauf mit einer Kontext-Attrappe (kein Projekt,
 * Luecke, Lauf). Kein Netz, keine DB, kein Server: der Lauf ist eine Attrappe.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KennelRun, QueryRetriever, BodyRetriever } from '@martinschmieschek/slopdogs-core/runtime';
import {
    PROJEKT_PLUGIN,
    PROJEKT_TEXT_BUDGET,
    ProjektAblauf,
    ProjektAnfrage,
    ProjektAnfragePact,
    ProjektDog,
    PROJEKT_TEXT_OHNE_BODY,
    ProjektText,
    type IProjektLauf,
    type ProjektLaufErgebnis,
    type ProjektLaufKontext,
    type ProjektZeile,
} from '@martinschmieschek/slopdogs-dogs-projekt';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DogClass = new (...args: any[]) => any;

function lauf(ergebnis: ProjektLaufErgebnis | ((a: Readonly<Record<string, unknown>>) => ProjektLaufErgebnis)): {
    lauf: IProjektLauf;
    gesehen: Record<string, unknown>[];
} {
    const gesehen: Record<string, unknown>[] = [];
    return {
        gesehen,
        lauf: {
            projekt: 'abc123def456',
            art: 'voll',
            rolle: 'editor',
            handle: async (a) => {
                gesehen.push({ ...a });
                return typeof ergebnis === 'function' ? ergebnis(a) : ergebnis;
            },
        },
    };
}

function zeile(nr: number, titel = `Titel ${nr}`): ProjektZeile {
    return { nr, art: 'aufgabe', status: 'pruefung', wartetAuf: 'worker', titel, ver: 3 };
}

test('ProjektDog: cacheClass live, kein ICacheable, Plugin projekt, Pact optional', () => {
    assert.equal(ProjektDog.cacheClass, 'live');
    assert.equal(ProjektDog.plugin, PROJEKT_PLUGIN);
    assert.equal(ProjektDog.plugin.name, 'projekt');
    const dog = new ProjektDog() as unknown as Record<string, unknown>;
    assert.equal(typeof dog.getOrFetch, 'undefined');
    assert.equal(typeof dog.setCacheHandler, 'undefined');
    assert.deepEqual((dog as unknown as ProjektDog).required, []);
    assert.deepEqual((dog as unknown as ProjektDog).optional, [ProjektAnfragePact]);
    for (const wort of [
        'ueberblick',
        'wartet',
        'detail',
        'verlauf',
        'anlegen',
        'zuruecksetzen',
        '3500',
        '300 s',
        'snapshot',
        'conversation',
    ]) {
        assert.match(`${new ProjektDog().description} ${ProjektDog.mcpGuidance}`, new RegExp(wort, 'i'), wort);
    }
    assert.match(ProjektDog.mcpGuidance, /ONLY with a body/);
});

test('Anfrage: pid und projekt aus Body und Query werden nie weitergereicht', () => {
    const body = { op: 'aendern', knoten: 4, ver: 2, titel: 'x', pid: 'fremd', projekt: 'fremd' };
    assert.deepEqual(ProjektAnfrage.bereinige(body), { op: 'aendern', knoten: 4, ver: 2, titel: 'x' });
    const ansicht = ProjektAnfrage.bereinige({ pid: 'fremd', projekt: 'fremd' }, (n) => (n === 'pid' || n === 'projekt' ? 'fremd' : null));
    assert.deepEqual(ansicht, {});
});

test('Anfrage: Kappung, Zahlen, Aufzaehlungen, unbekannte Felder', () => {
    const lang = 'ä'.repeat(30000);
    const a = ProjektAnfrage.bereinige({
        op: 'anlegen',
        art: 'aufgabe',
        titel: lang,
        kurz: lang,
        text: lang,
        eltern: '7',
        extra: 'weg',
        knoten: 5, // nicht erlaubt bei anlegen
    });
    assert.equal((a.titel as string).length, 120);
    assert.equal((a.kurz as string).length, 280);
    assert.equal((a.text as string).length, 20000);
    assert.equal(a.eltern, 7);
    assert.equal('extra' in a, false);
    assert.equal('knoten' in a, false);
    assert.equal(ProjektAnfrage.bereinige({ op: 'anlegen', art: 'kaffee', titel: 't' }).art, undefined);

    const z = ProjektAnfrage.bereinige({ op: 'vorlegen', knoten: 0, ver: -1 });
    assert.deepEqual(z, { op: 'vorlegen' });
    assert.deepEqual(ProjektAnfrage.bereinige({ op: 'vorlegen', knoten: 1.5, ver: 'abc' }), { op: 'vorlegen' });
    assert.deepEqual(ProjektAnfrage.bereinige({ op: 'vorlegen', knoten: '12', ver: 3 }), { op: 'vorlegen', knoten: 12, ver: 3 });
});

test('Anfrage: fragen max 10, versionen max 10 mit lineageId/versionId <= 100', () => {
    const fragen = Array.from({ length: 14 }, (_, i) => ({ titel: `F${i}`, kurz: 'k', text: 't', pid: 'x', zusatz: 1 }));
    const versionen = Array.from({ length: 12 }, (_, i) => ({ lineageId: 'l'.repeat(150), versionId: `v${i}`, anderes: 1 }));
    const a = ProjektAnfrage.bereinige({
        op: 'fertig',
        knoten: 2,
        ver: 4,
        ergebnis: 'erledigt',
        fragen,
        versionen,
        befund: 'b'.repeat(25000),
    });
    assert.equal((a.fragen as unknown[]).length, 10);
    assert.deepEqual((a.fragen as Record<string, unknown>[])[0], { titel: 'F0', kurz: 'k', text: 't' });
    assert.equal((a.versionen as unknown[]).length, 10);
    assert.deepEqual((a.versionen as Record<string, unknown>[])[0], { lineageId: 'l'.repeat(100), versionId: 'v0' });
    assert.equal((a.befund as string).length, 20000);
    assert.equal(ProjektAnfrage.bereinige({ op: 'fertig', knoten: 2, ver: 4, ergebnis: 'unfug' }).ergebnis, undefined);
});

test('Anfrage: Ansicht aus Query, Body hat Vorrang, unbekannte op wird `unbekannt`', () => {
    const query: Record<string, string> = { ansicht: 'verlauf', knoten: '9', vor: '40', n: '500', auf: 'worker', tiefe: '0' };
    const a = ProjektAnfrage.bereinige(undefined, (n) => query[n] ?? null);
    assert.deepEqual(a, { ansicht: 'verlauf', auf: 'worker', knoten: 9, vor: 40, n: 500 });
    assert.equal(ProjektAnfrage.bereinige({ ansicht: 'wartet' }, (n) => query[n] ?? null).ansicht, 'wartet');
    assert.deepEqual(ProjektAnfrage.bereinige({ op: 'loeschen' }), { op: 'unbekannt' });
    assert.deepEqual(ProjektAnfrage.bereinige({ op: 7 }), { op: 'unbekannt' });
    assert.deepEqual(ProjektAnfrage.bereinige({ op: 'toString' }), { op: 'unbekannt' });
    assert.deepEqual(ProjektAnfrage.bereinige('text'), {});
    assert.deepEqual(ProjektAnfrage.bereinige(['op']), {});
});

test('Text: Zeilenform, Ueberblick mit Zaehlern, leer', () => {
    assert.equal(ProjektText.zeile(zeile(12, 'Bauen')), 'K12 · aufgabe · pruefung · v3 · wartet worker · Bauen');
    assert.equal(ProjektText.zeile({ ...zeile(2), wartetAuf: '' }), 'K2 · aufgabe · pruefung · v3 · Titel 2');
    const t = ProjektText.aus({
        ansicht: 'ueberblick',
        titel: 'Mein Projekt',
        knoten: null,
        weitere: 0,
        zeilen: [{ ...zeile(1), zaehler: { wartetMensch: 2, wartetWorker: 0, offen: 3, inArbeit: 0, erledigt: 4 } }],
    });
    assert.equal(t?.text, 'Mein Projekt\nK1 · aufgabe · pruefung · v3 · wartet worker · Titel 1 [mensch 2 · offen 3 · erledigt 4]');
    assert.match(ProjektText.aus({ ansicht: 'ueberblick', titel: 'P', knoten: null, weitere: 0, zeilen: [] })!.text, /\(leer\)$/);
});

test('Text: wartet mit Pfad, Server-Rest und Budget 3500 mit `+N weitere`', () => {
    const w = ProjektText.aus({
        ansicht: 'wartet',
        auf: 'worker',
        titel: 'P',
        knoten: null,
        weitere: 2,
        zeilen: [
            {
                ...zeile(5),
                pfad: [
                    { nr: 1, titel: 'Bereich' },
                    { nr: 3, titel: 'Aufgabe' },
                ],
            },
        ],
    });
    assert.match(w!.text, /wartet auf worker/);
    assert.match(w!.text, /\n {2}in: K1 Bereich > K3 Aufgabe/);
    assert.equal(w!.weitere, 2);
    assert.match(w!.text, /\+2 weitere$/);

    const viele = Array.from({ length: 80 }, (_, i) => zeile(i + 1, 'T'.repeat(120)));
    const t = ProjektText.aus({ ansicht: 'knoten', titel: 'P', knoten: null, weitere: 5, zeilen: viele })!;
    assert.ok(t.text.length <= PROJEKT_TEXT_BUDGET, `Laenge ${t.text.length}`);
    const gezeigt = t.text.split('\n').filter((l) => l.startsWith('K')).length;
    assert.ok(gezeigt > 10 && gezeigt < 80);
    assert.equal(t.weitere, 5 + (80 - gezeigt));
    assert.match(t.text, new RegExp(`\\+${t.weitere} weitere$`));
});

test('Text: Verlauf und Detail mit Fortsetzung', () => {
    const ereignisse = Array.from({ length: 60 }, (_, i) => ({
        nr: 100 - i,
        knoten: 4,
        art: 'geaendert',
        vonArt: 'agent',
        am: 0,
        statusNach: null,
        kurz: 'x'.repeat(280),
    }));
    const v = ProjektText.aus({ ansicht: 'verlauf', knoten: 4, ereignisse, fortsetzung: 40 })!;
    assert.ok(v.text.length <= PROJEKT_TEXT_BUDGET);
    const gezeigt = v.text.split('\n').filter((l) => l.startsWith('E')).length;
    assert.ok(gezeigt < 60);
    assert.deepEqual(v.fortsetzung, { vor: 100 - gezeigt + 1 });
    assert.match(v.text, new RegExp(`weiter: vor=${100 - gezeigt + 1}$`));

    // Alles passt: die Fortsetzung des Servers bleibt.
    const kurz = ProjektText.aus({ ansicht: 'verlauf', knoten: null, ereignisse: ereignisse.slice(0, 2), fortsetzung: 98 })!;
    assert.deepEqual(kurz.fortsetzung, { vor: 98 });
    assert.equal(kurz.weitere, undefined);
    assert.equal(ProjektText.aus({ ansicht: 'verlauf', knoten: null, ereignisse: [], fortsetzung: null })!.fortsetzung, undefined);

    const d = ProjektText.aus({
        ansicht: 'detail',
        knoten: {
            ...zeile(4),
            kurz: 'Kurzfassung',
            freigabeVer: null,
            geprueftVer: null,
            genommen: false,
            vonDir: false,
            pfad: [{ nr: 1, titel: 'Wurzel' }],
        },
        text: 'a'.repeat(5000),
        textAb: 1000,
        textGesamt: 9000,
        fortsetzung: 6000,
        ereignisse: ereignisse.slice(0, 3),
        fragen: [{ ...zeile(9), art: 'frage', status: 'offen', wartetAuf: 'mensch' }],
    })!;
    assert.ok(d.text.length <= PROJEKT_TEXT_BUDGET);
    assert.match(d.text, /^K4 · aufgabe/);
    assert.match(d.text, /Pfad: K1 Wurzel/);
    assert.match(d.text, /Offene Fragen:/);
    const naechstes = (d.fortsetzung as { ab: number }).ab;
    assert.ok(naechstes > 1000 && naechstes < 6000);
    assert.match(d.text, new RegExp(`weiter: ab=${naechstes}$`));
    assert.doesNotMatch(d.text, /genommen/);

    // Gehalten: ohne Nutzer-ID, nur ob — und ob vom Lesenden selbst.
    const gehalten = (genommen: boolean, vonDir: boolean): string =>
        ProjektText.aus({
            ansicht: 'detail',
            knoten: { ...zeile(4), status: 'in_arbeit', kurz: '', freigabeVer: 1, geprueftVer: 1, genommen, vonDir },
            text: '',
            textAb: 0,
            textGesamt: 0,
            fortsetzung: null,
            ereignisse: [],
            fragen: [],
        })!.text.split('\n')[0];
    assert.match(gehalten(true, false), /\(genommen\)$/);
    assert.match(gehalten(true, true), /\(genommen, von dir\)$/);
});

test('Text: Schreib-Ergebnis, Konflikt, unbekannte Form', () => {
    const s = {
        ansicht: 'schreiben' as const,
        op: 'vorlegen',
        knoten: 12,
        ver: 4,
        status: 'pruefung',
        wartetAuf: 'worker' as const,
        ereignis: 77,
    };
    assert.equal(ProjektText.aus(s)!.text, 'ok K12 v4 pruefung wartet worker');
    assert.equal(ProjektText.aus({ ...s, status: 'erledigt', wartetAuf: '' })!.text, 'ok K12 v4 erledigt');
    assert.equal(ProjektText.aus({ ...s, angelegt: [13, 14] })!.text, 'ok K12 v4 pruefung wartet worker · neu K13, K14');
    assert.equal(ProjektText.konflikt({ knoten: 12, ver: 5, status: 'bereit' }), 'konflikt K12 jetzt v5 bereit');
    assert.equal(ProjektText.konflikt(undefined), 'konflikt');
    assert.equal(ProjektText.aus({ ansicht: 'was' }), null);
    assert.equal(ProjektText.aus('text'), null);
    assert.equal(ProjektText.aus({ ansicht: 'knoten' }), null);
});

test('Ablauf: ohne Kontext, ohne projekt() und ohne Lauf (mit und ohne Luecke)', async () => {
    assert.deepEqual(await ProjektAblauf.antworte(undefined, {}), {
        projekt: null,
        ok: false,
        text: 'kein_projekt: kein_kontext',
        fehler: 'kein_projekt',
        grund: 'kein_kontext',
    });
    const alt = await ProjektAblauf.antworte({} as ProjektLaufKontext, {});
    assert.equal(alt.fehler, 'kein_projekt');

    const ohneLuecke = await ProjektAblauf.antworte({ projekt: async () => null }, {});
    assert.deepEqual(ohneLuecke, { projekt: null, ok: false, text: 'kein_projekt', fehler: 'kein_projekt' });

    const tot = await ProjektAblauf.antworte(
        { projekt: async () => null, projektLuecke: async () => ({ fehler: 'bindung_tot', grund: 'kennel_fehlt' }) },
        {},
    );
    assert.equal(tot.fehler, 'bindung_tot');
    assert.equal(tot.grund, 'kennel_fehlt');
    assert.equal(tot.ok, false);
    assert.equal(tot.text, 'bindung_tot: kennel_fehlt');
});

test('Ablauf: handle bekommt die bereinigte Anfrage, Query ersetzt fehlenden Body, pid fliesst nie', async () => {
    const { lauf: l, gesehen } = lauf({
        ok: true,
        projekt: 'abc123def456',
        daten: { ansicht: 'schreiben', op: 'vorlegen', knoten: 12, ver: 4, status: 'pruefung', wartetAuf: 'worker', ereignis: 5 },
    });
    const kontext: ProjektLaufKontext = {
        projekt: async () => l,
        rohParameter: (n) => ({ pid: 'fremd', ansicht: 'detail', knoten: '3' })[n] ?? null,
    };
    const a = await ProjektAblauf.antworte(kontext, { op: 'vorlegen', knoten: 12, ver: 3, pid: 'fremd', projekt: 'fremd', quatsch: 1 });
    assert.deepEqual(gesehen[0], { op: 'vorlegen', knoten: 12, ver: 3 });
    assert.deepEqual(a, { projekt: 'abc123def456', ok: true, text: 'ok K12 v4 pruefung wartet worker' });

    await ProjektAblauf.antworte(kontext, undefined);
    assert.deepEqual(gesehen[1], { ansicht: 'detail', knoten: 3 });
});

test('Ablauf: Fehler des Servers, Konflikt mit aktuell, unbekannte Daten', async () => {
    const mit = async (e: ProjektLaufErgebnis) =>
        ProjektAblauf.antworte({ projekt: async () => lauf(e).lauf }, { op: 'vorlegen', knoten: 1, ver: 1 });
    const keine = await mit({ ok: false, projekt: 'p1', fehler: 'keine_rechte' });
    assert.deepEqual(keine, { projekt: 'p1', ok: false, text: 'keine_rechte', fehler: 'keine_rechte' });
    const aktuell = { knoten: 12, ver: 5, status: 'bereit' };
    const konflikt = await mit({ ok: false, projekt: 'p1', fehler: 'konflikt', aktuell });
    assert.equal(konflikt.text, 'konflikt K12 jetzt v5 bereit');
    assert.deepEqual(konflikt.aktuell, aktuell);
    const eigen = await mit({ ok: false, projekt: 'p1', fehler: 'lauf_nicht_eigen', grund: 'nicht_bestaetigt' });
    assert.equal(eigen.grund, 'nicht_bestaetigt');
    assert.equal(eigen.text, 'lauf_nicht_eigen: nicht_bestaetigt');
    const kaputt = await mit({ ok: true, projekt: 'p1', daten: { ansicht: 'unfug' } });
    assert.equal(kaputt.ok, false);
    assert.equal(kaputt.fehler, 'ungueltig');
});

test('Ablauf: Liste mit Rest zeigt weitere', async () => {
    const daten = { ansicht: 'wartet', auf: 'mensch', titel: 'P', knoten: null, weitere: 4, zeilen: [zeile(1)] };
    const a = await ProjektAblauf.antworte({ projekt: async () => lauf({ ok: true, projekt: 'p1', daten }).lauf }, undefined);
    assert.equal(a.weitere, 4);
    assert.equal(a.fortsetzung, undefined);
    assert.equal(a.ok, true);
});

test('Kennel-Lauf: BodyRetriever als Eltern-Dog liefert den Body, die Attrappe sieht die bereinigte Anfrage', async () => {
    const { lauf: l, gesehen } = lauf({
        ok: true,
        projekt: 'p9',
        daten: { ansicht: 'verlauf', knoten: null, ereignisse: [], fortsetzung: null },
    });
    const D = class extends (ProjektDog as unknown as DogClass) {
        constructor() {
            super();
            this.setLaufKontext({ projekt: async () => l });
        }
    } as unknown as DogClass;
    const map = new Map<string, DogClass>();
    for (const K of [QueryRetriever, BodyRetriever, D] as DogClass[]) map.set(new K().name, K);
    const season = await new KennelRun(
        {
            id: 'test-projekt',
            dogIds: ['base:BodyRetriever', 'base:ProjektDog'],
            edges: [{ from: 'base:BodyRetriever', to: 'base:ProjektDog' }],
        } as never,
        map,
        undefined,
        undefined,
        { ansicht: 'verlauf', n: 5, pid: 'fremd' },
    ).run();
    const ran = season.exhausted.find((x: { name: string }) => x.name === 'ProjektDog') as unknown as {
        collected?: { ok?: boolean };
        __error?: string;
    };
    assert.equal(ran?.__error, undefined);
    assert.equal(ran?.collected?.ok, true);
    assert.deepEqual(gesehen[0], { ansicht: 'verlauf', n: 5 });
});

test('Anfrage: `am` fuer die Fortsetzung von wartet; op nur in der Query erkannt, op im Body geht vor', () => {
    const query: Record<string, string> = { ansicht: 'wartet', vor: '12', am: '1797714504870', n: '5' };
    assert.deepEqual(
        ProjektAnfrage.bereinige(undefined, (n) => query[n] ?? null),
        {
            ansicht: 'wartet',
            vor: 12,
            am: 1797714504870,
            n: 5,
        },
    );
    const mitOp = (q: Record<string, string>) => (n: string) => q[n] ?? null;
    assert.equal(ProjektAnfrage.opNurInQuery(undefined, mitOp({ op: 'anlegen' })), true);
    assert.equal(ProjektAnfrage.opNurInQuery({}, mitOp({ op: 'anlegen' })), true);
    assert.equal(ProjektAnfrage.opNurInQuery({ ansicht: 'detail' }, mitOp({ op: 'x' })), true);
    assert.equal(ProjektAnfrage.opNurInQuery({ op: 'vorlegen' }, mitOp({ op: 'anlegen' })), false);
    assert.equal(ProjektAnfrage.opNurInQuery(undefined, mitOp({ op: ' ' })), false);
    assert.equal(ProjektAnfrage.opNurInQuery(undefined, mitOp({})), false);
    assert.equal(ProjektAnfrage.opNurInQuery(undefined), false);
});

test('Ablauf: op nur in der Query → kein_anfrage_body mit dem Weg zum Schreiben, handle nie gerufen', async () => {
    const { lauf: l, gesehen } = lauf({
        ok: true,
        projekt: 'abc123def456',
        daten: { ansicht: 'ueberblick', titel: 'P', knoten: null, weitere: 0, zeilen: [] },
    });
    const kontext: ProjektLaufKontext = {
        projekt: async () => l,
        rohParameter: (n) => ({ op: 'anlegen', art: 'frage', titel: 'GET schreibt' })[n] ?? null,
    };
    for (const body of [undefined, {}, { ansicht: 'knoten' }]) {
        const a = await ProjektAblauf.antworte(kontext, body);
        assert.deepEqual(
            [a.ok, a.fehler, a.grund, a.projekt],
            [false, 'kein_anfrage_body', 'op_in_query', 'abc123def456'],
            JSON.stringify(body),
        );
        assert.equal(a.text, PROJEKT_TEXT_OHNE_BODY);
        assert.match(a.text, /request body \{ op, \.\.\. \}/);
    }
    assert.equal(gesehen.length, 0, 'nichts an den Server');
    // Ein op im Body geht vor: der Body ist die Anfrage.
    await ProjektAblauf.antworte(kontext, { op: 'vorlegen', knoten: 2, ver: 1 });
    assert.deepEqual(gesehen[0], { op: 'vorlegen', knoten: 2, ver: 1 });
});

test('Text: wartet mit Kurzfassung, Versionen, verborgenen Eingaengen und Fortsetzung {vor, am}', () => {
    const w = ProjektText.aus({
        ansicht: 'wartet',
        auf: 'mensch',
        titel: 'P',
        knoten: null,
        weitere: 3,
        verborgeneEingaenge: 2,
        fortsetzung: { vor: 7, am: 1700 },
        zeilen: [
            {
                ...zeile(7),
                status: 'abnahme',
                wartetAuf: 'mensch',
                kurz: 'Fundament gegossen',
                geaendert: 1700,
                versionen: [{ lineageId: 'pd-demo-voll', versionId: 'e5f3accc-1111-2222' }],
            },
        ],
    })!;
    assert.match(w.text, /^P · wartet auf mensch · 2 Eingaenge nicht sichtbar\n/);
    assert.match(w.text, /K7 · aufgabe · abnahme · v3 · wartet mensch · Titel 7 — Fundament gegossen/);
    assert.match(w.text, /\n {2}gebaut: pd-demo-voll@e5f3accc\n/);
    assert.match(w.text, /\+3 weitere, weiter: vor=7 am=1700$/);
    assert.deepEqual([w.weitere, w.fortsetzung], [3, { vor: 7, am: 1700 }]);

    // Das Budget laesst Zeilen weg: weiter geht es nach der letzten gezeigten Zeile, nicht dort, wo der Server aufhoerte.
    const viele = Array.from({ length: 50 }, (_, i) => ({ ...zeile(100 - i), kurz: 'k'.repeat(280), geaendert: 5000 - i }));
    const t = ProjektText.aus({
        ansicht: 'wartet',
        auf: 'mensch',
        titel: 'P',
        knoten: null,
        weitere: 9,
        fortsetzung: { vor: 51, am: 4951 },
        zeilen: viele,
    })!;
    assert.ok(t.text.length <= PROJEKT_TEXT_BUDGET, `Laenge ${t.text.length}`);
    const gezeigt = t.text.split('\n').filter((l) => l.startsWith('K')).length;
    assert.ok(gezeigt > 0 && gezeigt < 50);
    assert.deepEqual(t.fortsetzung, { vor: 100 - gezeigt + 1, am: 5000 - gezeigt + 1 });
    assert.equal(t.weitere, 9 + 50 - gezeigt);
    // Ohne `geaendert` keine Fortsetzung (sonst fehlten die weggelassenen Zeilen).
    const ohne = ProjektText.aus({
        ansicht: 'wartet',
        titel: 'P',
        knoten: null,
        weitere: 0,
        zeilen: viele.map((z) => ({ ...z, geaendert: undefined })),
    })!;
    assert.equal(ohne.fortsetzung, undefined);
    assert.ok((ohne.weitere ?? 0) > 0);
    // Kurzfassung nur in wartet, nicht im Ueberblick.
    const ue = ProjektText.aus({
        ansicht: 'ueberblick',
        titel: 'P',
        knoten: null,
        weitere: 0,
        zeilen: [{ ...zeile(1), kurz: 'nicht hier' }],
    })!;
    assert.doesNotMatch(ue.text, /nicht hier/);
});

test('Text: Detail einer Aufgabe zeigt die gebauten Versionen', () => {
    const d = ProjektText.aus({
        ansicht: 'detail',
        knoten: {
            ...zeile(4),
            status: 'abnahme',
            kurz: 'Kurz',
            freigabeVer: 1,
            geprueftVer: 1,
            genommen: false,
            vonDir: false,
            versionen: [
                { lineageId: 'k-a', versionId: '0123456789abcdef' },
                { lineageId: 'k-b', versionId: 'v2' },
            ],
        },
        text: '',
        textAb: 0,
        textGesamt: 0,
        fortsetzung: null,
        ereignisse: [],
        fragen: [],
    })!;
    assert.equal(d.text.split('\n')[2], 'gebaut: k-a@01234567, k-b@v2');
});
