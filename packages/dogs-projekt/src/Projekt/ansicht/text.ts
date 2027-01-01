/**
 * =========================================================================
 *  TEXT — aus den Daten des Servers der Text einer Antwort (Budget 3500 Zeichen)
 * =========================================================================
 *
 * Der Server liefert Zeilen (Formen in `typen.ts`), das Paket baut den Text. Zeilenform:
 *
 *   K12 · aufgabe · pruefung · v3 · wartet worker · Titel
 *
 * Ueberblick-Zeilen tragen hinten die Zaehler des Zweigs, `wartet`-Zeilen hinten die Kurzfassung (` — kurz`) und darunter
 * den Pfad der Vorfahren; gebaute Versionen (nur ab editor) stehen als `gebaut: <lineageId>@<versionId, 8 Zeichen>`
 * darunter. Passt nicht alles ins Budget, werden die letzten Zeilen weggelassen und als `+N weitere` gezaehlt; bei
 * Detail-Text, Verlauf und `wartet` sagt `fortsetzung`, wo es weitergeht (`weiter: ...`). Eingaenge, die die Rolle nicht
 * sieht, stehen nur als Zahl im Kopf. Eine Form, die nicht zum Vertrag passt, wird nie geraten (`ungueltig`).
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
    type ProjektVergleichDaten,
    type ProjektVersionVerweis,
    type ProjektWartetFortsetzung,
    type ProjektWorkerDaten,
    type ProjektZaehler,
    type ProjektZeile,
} from '../typen';

/** Platz am Ende fuer die Schlusszeilen (`+N weitere`, `weiter: ...`). */
const SCHLUSS_PLATZ = 90;
const TRENNER = ' · ';
const STUFEN: Readonly<Record<number, string>> = { 1: 'leicht', 2: 'mittel', 3: 'stark' };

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
            case 'vergleich':
                return Array.isArray(d.varianten) && istObjekt(d.knoten) ? ProjektText.vergleich(d) : null;
            case 'worker':
                return Array.isArray(d.worker) ? ProjektText.worker(d) : null;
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
        teile.push(einzeilig(z.titel));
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
        const wartet = d.ansicht === 'wartet';
        const zeilen = d.zeilen.map((z) => {
            let text = ProjektText.zeile(z);
            if (wartet && typeof z.kurz === 'string' && z.kurz) text += ` — ${einzeilig(z.kurz)}`;
            if (z.zaehler) text += ` ${ProjektText.zaehler(z.zaehler)}`;
            if (z.stufe || z.braucht?.length) text += `\n  ${ProjektText.bedarf(z)}`;
            if (wartet && z.pfad?.length) text += `\n  in: ${ProjektText.pfad(z.pfad)}`;
            if (z.versionen?.length) text += `\n  ${ProjektText.versionen(z.versionen)}`;
            return text;
        });
        const { text, ausgelassen, gezeigt } = einpassen(kopf, zeilen);
        const weitere = (d.weitere > 0 ? d.weitere : 0) + ausgelassen;
        const weiter = wartet ? ProjektText.wartetWeiter(d, ausgelassen, gezeigt) : null;
        if (weitere <= 0 && !weiter) return { text: zeilen.length ? text : `${text}\n(leer)` };
        const schluss = [weitere > 0 ? `+${weitere} weitere` : '', weiter ? `weiter: vor=${weiter.vor} am=${weiter.am}` : '']
            .filter(Boolean)
            .join(', ');
        return { text: `${text}\n${schluss}`, ...(weitere > 0 ? { weitere } : {}), ...(weiter ? { fortsetzung: weiter } : {}) };
    }

    /**
     * Wo `wartet` weitergeht: wurden Zeilen ausgelassen, nach der letzten gezeigten (ihr `geaendert` und `nr`; ohne
     * `geaendert` keine Fortsetzung — sonst fehlten die ausgelassenen); sonst dort, wo der Server aufgehoert hat.
     */
    private static wartetWeiter(d: ProjektListeDaten, ausgelassen: number, gezeigt: number): ProjektWartetFortsetzung | null {
        if (ausgelassen > 0) {
            const letzte = d.zeilen[gezeigt - 1];
            return letzte && Number.isSafeInteger(letzte.geaendert) ? { vor: letzte.nr, am: letzte.geaendert! } : null;
        }
        const f = d.fortsetzung;
        return f && Number.isSafeInteger(f.vor) && Number.isSafeInteger(f.am) ? { vor: f.vor, am: f.am } : null;
    }

    private static listenKopf(d: ProjektListeDaten): string {
        const verborgen = d.verborgeneEingaenge && d.verborgeneEingaenge > 0 ? ` · ${d.verborgeneEingaenge} Eingaenge nicht sichtbar` : '';
        if (d.ansicht === 'wartet') return `${d.titel} · wartet auf ${d.auf ?? 'mensch'}${verborgen}`;
        if (d.ansicht === 'knoten') return `${d.titel} · ${d.knoten ? `unter K${d.knoten}` : 'oberste Ebene'}${verborgen}`;
        return `${d.titel}${verborgen}`;
    }

    /** `gebaut: kennel-a@e5f3accc, kennel-b@v2` — die Versions-ID auf 8 Zeichen gekuerzt. */
    private static versionen(versionen: readonly ProjektVersionVerweis[]): string {
        return `gebaut: ${versionen.map((v) => `${v.lineageId}@${String(v.versionId).slice(0, 8)}`).join(', ')}`;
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

    /** `Worker: ab mittel, web, code` — wer die Aufgabe bauen darf. */
    private static bedarf(z: ProjektZeile): string {
        const stufe = z.stufe && z.stufe > 1 ? `ab ${STUFEN[z.stufe] ?? z.stufe}` : 'jede Stufe';
        return `Worker: ${[stufe, ...(z.braucht ?? [])].join(', ')}`;
    }

    private static pfad(pfad: readonly ProjektPfadStueck[]): string {
        return pfad.map((p) => `K${p.nr} ${einzeilig(p.titel)}`).join(' > ');
    }

    private static detail(d: ProjektDetailDaten): ProjektTextErgebnis {
        const k = d.knoten;
        // Wer die Aufgabe haelt, sagt der Server nicht — nur ob, und ob der Lesende selbst.
        const gehalten = k.vonDir ? ' (genommen, von dir)' : k.genommen ? ' (genommen)' : '';
        const kopf: string[] = [ProjektText.zeile(k) + gehalten];
        if (k.pfad?.length) kopf.push(`Pfad: ${ProjektText.pfad(k.pfad)}`);
        if (k.kurz) kopf.push(ohneSchlusswort(einzeilig(k.kurz)));
        if (k.stufe || k.braucht?.length) kopf.push(ProjektText.bedarf(k));
        if (k.fuer) kopf.push(`Zugewiesen: ${einzeilig(k.fuer)}`);
        if (k.versionen?.length) kopf.push(ProjektText.versionen(k.versionen));
        const rest: string[] = [];
        if (d.fragen?.length) rest.push('Offene Fragen:', ...d.fragen.map((f) => `  ${ProjektText.zeile(f)}`));
        if (d.ereignisse?.length) rest.push('Ereignisse:', ...d.ereignisse.map((e) => `  ${ProjektText.ereignis(e)}`));

        // Der Text bekommt, was nach Kopf und Rest uebrig bleibt, mindestens 200 Zeichen.
        const nebenbei = [...kopf, ...rest].join('\n').length + 40;
        const platz = Math.max(200, PROJEKT_TEXT_BUDGET - nebenbei - SCHLUSS_PLATZ);
        const vollText = typeof d.text === 'string' ? d.text : '';
        let gezeigt = vollText.slice(0, platz);
        // Das Einruecken macht den Text laenger: so lange kuerzen, bis er wieder in den Platz passt.
        for (let zuViel = 1; (zuViel = ohneSchlusswort(gezeigt).length - platz) > 0;) gezeigt = gezeigt.slice(0, -zuViel);
        const naechstes = gezeigt.length < vollText.length ? (d.textAb ?? 0) + gezeigt.length : (d.fortsetzung ?? null);

        const zeilen = [...kopf];
        if (gezeigt) zeilen.push('', ohneSchlusswort(gezeigt));
        if (rest.length) zeilen.push('', ...rest);
        let text = zeilen.join('\n');
        if (naechstes === null) return { text: klemme(text) };
        text += `\nweiter: ab=${naechstes}`;
        return { text: klemme(text), fortsetzung: { ab: naechstes } };
    }

    private static ereignis(e: ProjektEreignisZeile): string {
        const teile = [`E${e.nr}`, e.knoten ? `K${e.knoten}` : 'Projekt', e.art];
        if (e.statusNach) teile.push(`-> ${e.statusNach}`);
        const kurz = [
            e.worker || e.modell ? `[${['Worker', e.modell ? einzeilig(e.modell) : ''].filter(Boolean).join(' ')}]` : '',
            e.kurz ? einzeilig(e.kurz) : '',
        ]
            .filter(Boolean)
            .join(' ');
        if (kurz) teile.push(kurz);
        return teile.join(TRENNER);
    }

    /** Jede Variante bekommt gleich viel Platz; ein gekuerztes Ergebnis nennt, wo es ganz steht. */
    private static vergleich(d: ProjektVergleichDaten): ProjektTextErgebnis {
        const kopf = `Vergleich ${ProjektText.zeile(d.knoten)}`;
        const platz = Math.floor((PROJEKT_TEXT_BUDGET - kopf.length - SCHLUSS_PLATZ) / Math.max(1, d.varianten.length));
        const teile = d.varianten.map((v) => {
            const wer = [einzeilig(v.worker) || 'entfernt', v.modell ? einzeilig(v.modell) : '', v.dauer === null ? '' : dauer(v.dauer)];
            const wo = [`\n${ProjektText.zeile(v)}`, `Worker: ${wer.filter(Boolean).join(TRENNER)}`].join('\n');
            const mehr = `\n… (ganz: ansicht=detail knoten=${v.nr})`;
            // Lange Namen duerfen dem Hinweis auf das ganze Ergebnis nicht den Platz nehmen.
            const je = Math.floor((platz - wo.length - mehr.length - 40) / Math.max(1, v.befunde.length));
            const befunde = v.befunde.map((b) =>
                kuerze(`Gutachten${b.modell ? ` [${einzeilig(b.modell)}]` : ''}: ${einzeilig(b.text)}`, Math.min(140, Math.max(20, je))),
            );
            const zeilen = [wo, ...befunde].join('\n');
            // Jede Zeile des Berichts ist gekennzeichnet: keine kann wie ein Gutachten oder eine Zeile dieser Ansicht aussehen.
            const ergebnis = v.ergebnis ? umbrueche(v.ergebnis).replace(/^/gm, '| ') : '';
            if (!ergebnis) return zeilen;
            const frei = Math.max(0, platz - zeilen.length - mehr.length - 12);
            return `${zeilen}\nErgebnis:\n${ergebnis.length > frei ? `${ergebnis.slice(0, frei)}${mehr}` : ergebnis}`;
        });
        return { text: klemme([kopf, ...teile].join('\n')) };
    }

    private static worker(d: ProjektWorkerDaten): ProjektTextErgebnis {
        const zeilen = d.worker.map((w) =>
            [
                einzeilig(w.name),
                einzeilig(w.modell),
                STUFEN[w.stufe] ?? String(w.stufe),
                w.rollen.join(', '),
                w.kann.length ? `kann ${w.kann.join(', ')}` : '',
                w.gesehenAm === null ? 'noch nie verbunden' : `zuletzt vor ${dauer(Date.now() - w.gesehenAm)}`,
                w.haelt.length ? `hat ${w.haelt.map((nr) => `K${nr}`).join(', ')}` : '',
            ]
                .filter(Boolean)
                .join(TRENNER),
        );
        const { text, ausgelassen } = einpassen('Worker', zeilen);
        if (!zeilen.length) return { text: `${text}\n(keine)` };
        return ausgelassen > 0 ? { text: `${text}\n+${ausgelassen} weitere`, weitere: ausgelassen } : { text };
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

function kuerze(text: string, grenze: number): string {
    return text.length <= grenze ? text : `${text.slice(0, grenze - 1)}…`;
}

/** Eine Dauer in der groebsten passenden Einheit. */
function dauer(ms: number): string {
    const min = Math.max(0, ms) / 60_000;
    if (min < 1) return `${Math.round(min * 60)} s`;
    if (min < 120) return `${Math.round(min)} min`;
    return min < 2880 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} Tagen`;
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

/** Titel und Kurzfassungen auf einer Zeile: ein Umbruch darin taeuschte einen weiteren Knoten vor (auch im Altbestand). */
function einzeilig(text: string): string {
    return String(text).replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]+/gu, ' ');
}

/** Langtext, dessen Zeilen wie die eigenen Zeilen dieser Ansicht beginnen, mit `| ` davor. */
function ohneSchlusswort(text: string): string {
    return umbrueche(text).replace(
        /^(?=[^\p{L}\p{N}\n]*(?:Ereignisse:|Offene Fragen:|Pfad:|gebaut:|Worker:|Zugewiesen:|weiter:|[KE]\d+[^\p{L}\p{N}\n]*·))/gmu,
        '| ',
    );
}

/** Alles, was eine Ausgabe als Zeilenumbruch zeigen kann, wird einer. */
function umbrueche(text: string): string {
    return text.replace(/\r\n?|[\v\f\u0085\u2028\u2029]/g, '\n');
}

function istObjekt(wert: unknown): wert is Record<string, unknown> {
    return typeof wert === 'object' && wert !== null && !Array.isArray(wert);
}
