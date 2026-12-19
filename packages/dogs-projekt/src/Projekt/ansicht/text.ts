/**
 * =========================================================================
 *  TEXT — aus den Daten des Servers der Text einer Antwort (Budget 3500 Zeichen)
 * =========================================================================
 *
 * Der Server liefert Zeilen (Formen in `typen.ts`), das Paket baut den Text. Zeilenform:
 *
 *   K12 · aufgabe · pruefung · v3 · wartet worker · Titel
 *
 * Ueberblick-Zeilen tragen hinten die Zaehler des Zweigs, `wartet`-Zeilen darunter den Pfad der Vorfahren. Passt nicht
 * alles ins Budget, werden die letzten Zeilen weggelassen und als `+N weitere` gezaehlt; bei Detail-Text und Verlauf
 * sagt `fortsetzung`, wo es weitergeht. Eine Form, die nicht zum Vertrag passt, wird nie geraten (`ungueltig`).
 */

import {
    PROJEKT_TEXT_BUDGET,
    type ProjektDaten,
    type ProjektDetailDaten,
    type ProjektEreignisZeile,
    type ProjektFehler,
    type ProjektFortsetzung,
    type ProjektListeDaten,
    type ProjektPfadStueck,
    type ProjektSchreibDaten,
    type ProjektVerlaufDaten,
    type ProjektZaehler,
    type ProjektZeile,
} from '../typen';

/** Platz am Ende fuer die Schlusszeilen (`+N weitere`, `weiter: ...`). */
const SCHLUSS_PLATZ = 90;
const TRENNER = ' · ';

/** Was aus den Daten wird: Text, Rest und Fortsetzung. */
export interface ProjektTextErgebnis {
    readonly text: string;
    readonly weitere?: number;
    readonly fortsetzung?: ProjektFortsetzung;
}

export class ProjektText {
    /** Der Text zu den Daten eines erfolgreichen Aufrufs; null, wenn die Form nicht zum Vertrag passt. */
    static aus(daten: unknown): ProjektTextErgebnis | null {
        if (!istObjekt(daten)) return null;
        const d = daten as unknown as ProjektDaten;
        switch (d.ansicht) {
            case 'ueberblick':
            case 'wartet':
            case 'knoten':
                return Array.isArray(d.zeilen) ? ProjektText.liste(d) : null;
            case 'detail':
                return istObjekt(d.knoten) ? ProjektText.detail(d) : null;
            case 'verlauf':
                return Array.isArray(d.ereignisse) ? ProjektText.verlauf(d) : null;
            case 'schreiben':
                return Number.isInteger(d.knoten) ? { text: ProjektText.schreiben(d) } : null;
            default:
                return null;
        }
    }

    /** Eine Zeile `K12 · aufgabe · pruefung · v3 · wartet worker · Titel`. */
    static zeile(z: ProjektZeile): string {
        const teile = [`K${z.nr}`, z.art, z.status, `v${z.ver}`];
        if (z.wartetAuf) teile.push(`wartet ${z.wartetAuf}`);
        teile.push(z.titel);
        return teile.join(TRENNER);
    }

    /** `ok K12 v4 pruefung wartet worker` (ohne Wartenden: `ok K12 v4 erledigt`), dazu angelegte Kinder. */
    static schreiben(d: ProjektSchreibDaten): string {
        const stand = [`ok K${d.knoten} v${d.ver} ${d.status}`];
        if (d.wartetAuf) stand.push(`wartet ${d.wartetAuf}`);
        let text = stand.join(' ');
        if (d.angelegt?.length) text += ` · neu ${d.angelegt.map((nr) => `K${nr}`).join(', ')}`;
        return text;
    }

    /** `konflikt K12 jetzt v5 bereit`; ohne brauchbares `aktuell` nur `konflikt`. */
    static konflikt(aktuell: unknown): string {
        const a = aktuell as { knoten?: unknown; ver?: unknown; status?: unknown } | null;
        if (!a || !Number.isInteger(a.knoten) || !Number.isInteger(a.ver) || typeof a.status !== 'string') return 'konflikt';
        return `konflikt K${a.knoten} jetzt v${a.ver} ${a.status}`;
    }

    /** Ein Fehler als Text: `fehler` und, wenn vorhanden, `grund`. */
    static fehler(fehler: ProjektFehler, grund?: string): string {
        return grund ? `${fehler}: ${grund}` : fehler;
    }

    private static liste(d: ProjektListeDaten): ProjektTextErgebnis {
        const kopf = ProjektText.listenKopf(d);
        const zeilen = d.zeilen.map((z) => {
            let text = ProjektText.zeile(z);
            if (z.zaehler) text += ` ${ProjektText.zaehler(z.zaehler)}`;
            if (d.ansicht === 'wartet' && z.pfad?.length) text += `\n  in: ${ProjektText.pfad(z.pfad)}`;
            return text;
        });
        const { text, ausgelassen } = einpassen(kopf, zeilen);
        const weitere = (d.weitere > 0 ? d.weitere : 0) + ausgelassen;
        return weitere > 0 ? { text: `${text}\n+${weitere} weitere`, weitere } : { text: zeilen.length ? text : `${text}\n(leer)` };
    }

    private static listenKopf(d: ProjektListeDaten): string {
        if (d.ansicht === 'wartet') return `${d.titel} · wartet auf ${d.auf ?? 'mensch'}`;
        if (d.ansicht === 'knoten') return `${d.titel} · ${d.knoten ? `unter K${d.knoten}` : 'oberste Ebene'}`;
        return d.titel;
    }

    /** `[mensch 2 · worker 1 · offen 3 · in_arbeit 1 · erledigt 4]`, nur was nicht null ist; ohne alles leer. */
    private static zaehler(z: ProjektZaehler): string {
        const teile: string[] = [];
        if (z.wartetMensch) teile.push(`mensch ${z.wartetMensch}`);
        if (z.wartetWorker) teile.push(`worker ${z.wartetWorker}`);
        if (z.offen) teile.push(`offen ${z.offen}`);
        if (z.inArbeit) teile.push(`in_arbeit ${z.inArbeit}`);
        if (z.erledigt) teile.push(`erledigt ${z.erledigt}`);
        return teile.length ? `[${teile.join(TRENNER)}]` : '[leer]';
    }

    private static pfad(pfad: readonly ProjektPfadStueck[]): string {
        return pfad.map((p) => `K${p.nr} ${p.titel}`).join(' > ');
    }

    private static detail(d: ProjektDetailDaten): ProjektTextErgebnis {
        const k = d.knoten;
        // Wer die Aufgabe haelt, sagt der Server nicht — nur ob, und ob der Lesende selbst.
        const gehalten = k.vonDir ? ' (genommen, von dir)' : k.genommen ? ' (genommen)' : '';
        const kopf: string[] = [ProjektText.zeile(k) + gehalten];
        if (k.pfad?.length) kopf.push(`Pfad: ${ProjektText.pfad(k.pfad)}`);
        if (k.kurz) kopf.push(k.kurz);
        const rest: string[] = [];
        if (d.fragen?.length) rest.push('Offene Fragen:', ...d.fragen.map((f) => `  ${ProjektText.zeile(f)}`));
        if (d.ereignisse?.length) rest.push('Ereignisse:', ...d.ereignisse.map((e) => `  ${ProjektText.ereignis(e)}`));

        // Der Text bekommt, was nach Kopf und Rest uebrig bleibt, mindestens 200 Zeichen.
        const nebenbei = [...kopf, ...rest].join('\n').length + 40;
        const platz = Math.max(200, PROJEKT_TEXT_BUDGET - nebenbei - SCHLUSS_PLATZ);
        const vollText = typeof d.text === 'string' ? d.text : '';
        const gezeigt = vollText.slice(0, platz);
        const naechstes = gezeigt.length < vollText.length ? (d.textAb ?? 0) + gezeigt.length : (d.fortsetzung ?? null);

        const zeilen = [...kopf];
        if (gezeigt) zeilen.push('', gezeigt);
        if (rest.length) zeilen.push('', ...rest);
        let text = zeilen.join('\n');
        if (naechstes === null) return { text: klemme(text) };
        text += `\nweiter: ab=${naechstes}`;
        return { text: klemme(text), fortsetzung: { ab: naechstes } };
    }

    private static ereignis(e: ProjektEreignisZeile): string {
        const teile = [`E${e.nr}`, e.knoten ? `K${e.knoten}` : 'Projekt', e.art];
        if (e.statusNach) teile.push(`-> ${e.statusNach}`);
        if (e.kurz) teile.push(e.kurz);
        return teile.join(TRENNER);
    }

    private static verlauf(d: ProjektVerlaufDaten): ProjektTextErgebnis {
        const kopf = d.knoten ? `Verlauf K${d.knoten}` : 'Verlauf';
        const zeilen = d.ereignisse.map((e) => ProjektText.ereignis(e));
        const { text, ausgelassen, gezeigt } = einpassen(kopf, zeilen);
        // Wurden Ereignisse ausgelassen, geht es ab dem letzten gezeigten weiter; sonst dort, wo der Server aufgehoert hat.
        const vor = ausgelassen > 0 ? (d.ereignisse[gezeigt - 1]?.nr ?? null) : (d.fortsetzung ?? null);
        if (vor === null) return { text: zeilen.length ? text : `${text}\n(leer)` };
        const weitere = ausgelassen > 0 ? ausgelassen : undefined;
        return {
            text: `${text}\n${weitere ? `+${weitere} weitere, ` : ''}weiter: vor=${vor}`,
            ...(weitere ? { weitere } : {}),
            fortsetzung: { vor },
        };
    }
}

/** Kopf und so viele Zeilen, wie ins Budget passen (mindestens eine); der Rest wird gezaehlt. */
function einpassen(kopf: string, zeilen: readonly string[]): { text: string; ausgelassen: number; gezeigt: number } {
    const grenze = PROJEKT_TEXT_BUDGET - SCHLUSS_PLATZ;
    let text = kopf;
    let gezeigt = 0;
    for (const zeile of zeilen) {
        if (gezeigt > 0 && text.length + 1 + zeile.length > grenze) break;
        text += `\n${zeile}`;
        gezeigt++;
    }
    return { text: klemme(text), ausgelassen: zeilen.length - gezeigt, gezeigt };
}

/** Haelt das Budget auch dann, wenn eine einzelne Zeile zu lang ist. */
function klemme(text: string): string {
    return text.length <= PROJEKT_TEXT_BUDGET ? text : `${text.slice(0, PROJEKT_TEXT_BUDGET - 1)}…`;
}

function istObjekt(wert: unknown): wert is Record<string, unknown> {
    return typeof wert === 'object' && wert !== null && !Array.isArray(wert);
}
