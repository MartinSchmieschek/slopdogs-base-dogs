/**
 * =========================================================================
 *  DER TAKT — fragt die Bridge ab und laesst die Ebenen laufen
 * =========================================================================
 *
 * Ein Schritt nach dem anderen, nie zwei Anfragen zugleich: abfragen (alle 2 s, ohne Zuschauer und ohne laufende Ebenen alle 10 s),
 * sonst hoechstens ein Befehl, dann Pause. So bleibt die Bridge unter ihrer Grenze von rund zehn Befehlen je Sekunde.
 *
 * Welche Lampe drankommt:
 *   1. wer gerade wieder Strom hat (Wandschalter an): sofort auf das Soll von jetzt,
 *   2. wer noch nie einen Befehl bekam,
 *   3. wer am weitesten von seinem Soll weg ist; wer lange nichts hoerte, wird aufgefrischt.
 * Ohne Strom (`reachable: false`) bekommt eine Lampe nichts. Wer eine Lampe selbst ausschaltet (App, Schalter), behaelt recht: sie
 * bleibt aus, bis in ihrem Raum eine Ebene gestartet wird oder jemand sie wieder einschaltet. Verschwindet die letzte Ebene aus einem
 * Raum, kommt der Stand zurueck, den die Lampe davor hatte.
 *
 * Die Ebenen laufen nur, wenn jemand sie gestartet hat (`an`, gespeichert, anfangs aus). Steckdosen fasst der Takt nie von selbst an.
 */

import type { HuePlaygroundLightEntry } from '../HuePlayground/types';
import type { HueZustand, IHueBridge } from './bridge';
import { erzeugeEbenen, type Ebene } from './ebenen';
import { saubereWohnung, type WohnungInhalt } from './sauber';
import { erzeugeSzene, type LampenPlatz, type Szene } from './szene';
import type { HueSpeicher } from './typen';

const EB = erzeugeEbenen();
const SZ = erzeugeSzene();

/** Was gespeichert ist; `nr` zaehlt jede Aenderung. */
interface Wohnung {
    nr: number;
    /** Laufen die Ebenen? */
    an: boolean;
    szene: Szene | null;
    ebenen: Ebene[];
}

/** Was ueber einen Neustart hinweg zu einer Lampe gemerkt wird. Aendert sich selten. */
interface Merkzettel {
    /** Stand, bevor die erste Ebene sie uebernahm. */
    vorher?: { on: boolean; bri: number | null };
    /** Von Hand ausgeschaltet. */
    hand?: true;
}

/** Ein einzelner Schaltbefehl, kommt vor den Ebenen dran. */
interface Wunsch {
    id: string;
    on: boolean;
    bri?: number | null;
    /** Schon so oft gescheitert. */
    versuche?: number;
}

/** Eine Lampe im Takt; Zeiten in Sekunden des Takts, `weg` und `zurueck` in ms. */
export interface TaktLampe extends HuePlaygroundLightEntry {
    id: string;
    von: number;
    ziel: number | null;
    start: number;
    dauer: number;
    eilig: boolean;
    weg: number | null;
    zurueck: number | null;
    /** ms: letzter Befehl, und bis wann nach einem Fehler nichts mehr. */
    letzter: number;
    sperre: number;
}

export interface TaktStand {
    readonly nr: number;
    readonly an: boolean;
    readonly zeit: number;
    readonly fehler: boolean;
    readonly alter: number | null;
    readonly lights: readonly unknown[];
}

export type SpeicherErgebnis = { ok: true; nr: number } | { ok: false; grund: 'veraltet' | 'form' | 'zu_gross' };

export interface TaktOptionen {
    jetzt?: () => number;
    log?: (stufe: 'info' | 'warn', text: string) => void;
    /** Pause zwischen zwei Anfragen in ms. */
    pause?: number;
}

export class HueTakt {
    static readonly ABFRAGE_MS = 2_000;
    static readonly ABFRAGE_RUHE_MS = 10_000;
    /** So lange nach dem letzten Blick gilt die Seite als offen. */
    static readonly ZUSCHAUER_MS = 15_000;
    static readonly AUFFRISCHEN_MS = 60_000;
    static readonly SPERRE_MS = 5_000;
    static readonly FEHLER_MAX_MS = 30_000;
    /** Unter der Wertgrenze des Plugin-Speichers (64 KB). */
    static readonly WOHNUNG_MAX = 60_000;
    /** Nullpunkt der Takt-Zeit: fest, damit Ebenen einen Neustart ueberstehen, und nah, damit die Zahlen klein bleiben. */
    static readonly NULLPUNKT = Date.UTC(2027, 0, 1);
    /** Darunter ist die Lampe aus. */
    private static readonly AUS = 0.004;
    private static readonly SCHWELLE = 0.015;

    private readonly jetzt: () => number;
    private readonly log: (stufe: 'info' | 'warn', text: string) => void;
    readonly pause: number;

    private wohnung: Wohnung = { nr: 0, an: false, szene: null, ebenen: [] };
    private merk = new Map<string, Merkzettel>();
    private lampen = new Map<string, TaktLampe>();
    private geladen = false;
    private merkNeu = false;
    private wuensche: Wunsch[] = [];
    private naechsteAbfrage = 0;
    private letzteAbfrage: number | null = null;
    private fehlversuche = 0;
    private gesehen = -Infinity;
    private schreibt: Promise<unknown> = Promise.resolve();

    private uhr: NodeJS.Timeout | null = null;
    private laufend: Promise<void> | null = null;
    private zu = false;

    constructor(
        private readonly bridge: IHueBridge,
        private readonly speicher: HueSpeicher,
        optionen: TaktOptionen = {},
    ) {
        this.jetzt = optionen.jetzt ?? Date.now;
        this.log = optionen.log ?? (() => undefined);
        this.pause = optionen.pause ?? 120;
    }

    // --- Lauf ---

    start(): void {
        if (this.zu || this.uhr || this.laufend) return;
        this.plane(0);
    }

    async schliesse(): Promise<void> {
        this.zu = true;
        if (this.uhr) clearTimeout(this.uhr);
        this.uhr = null;
        await this.laufend;
        await this.schreibt;
    }

    private plane(ms: number): void {
        if (this.zu) return;
        this.uhr = setTimeout(() => {
            this.uhr = null;
            this.laufend = this.schritt()
                .catch((err: unknown) => {
                    this.log('warn', `[hue] Takt: ${(err as Error)?.name ?? 'Fehler'}`);
                    return 5_000;
                })
                .then((warten) => {
                    this.laufend = null;
                    this.plane(warten);
                });
        }, ms);
        this.uhr.unref();
    }

    /** Ein Schritt; liefert, wie lange danach gewartet wird. Tests rufen ihn selbst. */
    async schritt(): Promise<number> {
        await this.lade();
        const jetzt = this.jetzt();
        if (jetzt >= this.naechsteAbfrage) await this.frage(jetzt);
        else if (this.fehlversuche === 0) await this.befiehl(jetzt);
        if (this.merkNeu) await this.speichereMerk();
        const ruhig = this.wuensche.length === 0 && !this.wohnung.an;
        return ruhig ? Math.max(this.pause, 400) : this.pause;
    }

    private zeit(ms = this.jetzt()): number {
        return (ms - HueTakt.NULLPUNKT) / 1000;
    }

    private async lade(): Promise<void> {
        if (this.geladen) return;
        const [w, m] = await Promise.all([this.speicher.get('wohnung'), this.speicher.get('merk')]);
        // Zwei Aufrufer zugleich (Route und Takt): der erste gewinnt, der zweite darf nichts zuruecksetzen.
        if (this.geladen) return;
        const roh = (w ?? {}) as { nr?: unknown; an?: unknown };
        const inhalt = w ? saubereWohnung(w) : null;
        if (w && !inhalt) this.log('warn', '[hue] gespeicherte Wohnung ist unlesbar, es geht leer weiter');
        this.wohnung = {
            nr: typeof roh.nr === 'number' ? roh.nr : 0,
            an: inhalt !== null && roh.an === true,
            szene: inhalt?.szene ?? null,
            ebenen: inhalt?.ebenen ?? [],
        };
        for (const [id, zettel] of Object.entries((m ?? {}) as Record<string, Merkzettel>)) this.merk.set(id, zettel);
        this.geladen = true;
    }

    private async speichereMerk(): Promise<void> {
        this.merkNeu = false;
        try {
            await this.speicher.set('merk', Object.fromEntries(this.merk));
        } catch {
            this.log('warn', '[hue] Lampenmerkzettel nicht gespeichert');
        }
    }

    // --- Abfragen ---

    private async frage(jetzt: number): Promise<void> {
        let neu: HuePlaygroundLightEntry[];
        try {
            neu = await this.bridge.lampen();
        } catch (err) {
            if (this.fehlversuche++ === 0) this.log('warn', `[hue] Bridge antwortet nicht (${(err as Error)?.name ?? 'Fehler'})`);
            this.naechsteAbfrage = this.jetzt() + Math.min(HueTakt.FEHLER_MAX_MS, 1_000 * 2 ** Math.min(this.fehlversuche, 6));
            return;
        }
        if (this.fehlversuche > 0) this.log('info', '[hue] Bridge antwortet wieder');
        this.fehlversuche = 0;
        this.letzteAbfrage = this.jetzt();
        const wach = this.wohnung.an || jetzt - this.gesehen < HueTakt.ZUSCHAUER_MS;
        this.naechsteAbfrage = jetzt + (wach ? HueTakt.ABFRAGE_MS : HueTakt.ABFRAGE_RUHE_MS);
        const lampen = new Map<string, TaktLampe>();
        for (const l of neu) {
            const id = String(l.id);
            lampen.set(id, this.abgleich(this.lampen.get(id), { ...l, id }, jetzt));
        }
        this.lampen = lampen;
        if (this.wohnung.szene) SZ.ergaenze(this.wohnung.szene, [...lampen.values()]);
    }

    /** Der neue Stand einer Lampe gegen den gemerkten: Strom weg, Strom wieder da, von Hand geschaltet. */
    private abgleich(alt: TaktLampe | undefined, neu: HuePlaygroundLightEntry & { id: string }, jetzt: number): TaktLampe {
        const l: TaktLampe = {
            von: 0,
            ziel: null,
            start: 0,
            dauer: 1,
            eilig: false,
            weg: null,
            zurueck: null,
            letzter: 0,
            sperre: 0,
            ...alt,
            ...neu,
        };
        if (!l.reachable) {
            if (alt?.reachable) l.weg = jetzt;
            l.ziel = null;
            l.von = 0;
            l.eilig = false;
            return l;
        }
        if (alt && !alt.reachable) {
            // Am Wandschalter eingeschaltet leuchtet eine Hue-Lampe in der Regel voll; wer das tut, will Licht.
            l.eilig = true;
            l.von = 1;
            l.ziel = null;
            l.zurueck = jetzt;
            l.weg = null;
            this.hand(l.id, false);
            const vorher = this.merk.get(l.id)?.vorher;
            // Auch beim Anhalten darf sie dann nicht auf das alte Aus zurueckfallen.
            if (vorher && !vorher.on) this.setzeMerk(l.id, { vorher: { ...vorher, on: true } });
            return l;
        }
        if (l.on) this.hand(l.id, false);
        else if (alt && alt.ziel !== null && alt.ziel >= HueTakt.AUS) {
            this.hand(l.id, true);
            l.ziel = null;
            l.von = 0;
        }
        return l;
    }

    private hand(id: string, an: boolean): void {
        const zettel = this.merk.get(id);
        if ((zettel?.hand === true) === an) return;
        const vorher = zettel?.vorher ? { vorher: zettel.vorher } : {};
        this.setzeMerk(id, an ? { ...vorher, hand: true } : vorher);
    }

    private setzeMerk(id: string, zettel: Merkzettel): void {
        if (zettel.hand || zettel.vorher) this.merk.set(id, zettel);
        else this.merk.delete(id);
        this.merkNeu = true;
    }

    // --- Befehle ---

    private platz(l: TaktLampe): LampenPlatz | undefined {
        return this.wohnung.szene?.lampen[l.id];
    }

    /** Nur Lampen und Streifen; was keine Helligkeit kennt, ist eine Steckdose. */
    private leuchtet(l: TaktLampe): boolean {
        const p = this.platz(l);
        return p !== undefined && p.typ !== 'steckdose' && l.bri !== null;
    }

    /** Das Soll einer Lampe zur Zeit `t`; ein Streifen bekommt den Mittelwert seines Verlaufs. `null` = keine Ebene. */
    private soll(l: TaktLampe, t: number, grenzen: ReturnType<typeof SZ.grenzen>): number | null {
        const szene = this.wohnung.szene;
        const p = this.platz(l);
        if (!this.wohnung.an || !szene || !p) return null;
        let summe = 0;
        let n = 0;
        for (const [x, y] of SZ.orte(p, 5)) {
            const raum = SZ.raumAn(szene, x, y);
            const v = raum ? EB.licht(this.wohnung.ebenen, raum.id, x, y, t, p.z, grenzen) : null;
            if (v === null) continue;
            summe += v;
            n++;
        }
        return n > 0 ? summe / n : null;
    }

    private static ist(l: TaktLampe, zeit: number): number {
        if (l.ziel === null) return l.von;
        return l.von + (l.ziel - l.von) * Math.min(1, Math.max(0, (zeit - l.start) / l.dauer));
    }

    private async befiehl(jetzt: number): Promise<void> {
        const wunsch = this.wuensche.shift();
        if (wunsch) {
            await this.erfuelle(wunsch, jetzt);
            return;
        }
        const wahl = this.waehle(jetzt);
        if (!wahl) return;
        const { l, wert, dauer } = wahl;
        const aus = wert < HueTakt.AUS;
        // `on` nur, wenn sie wirklich angehen soll: sonst schaltete der naechste Befehl wieder ein, was jemand gerade ausgemacht hat.
        const leuchtetSchon = !l.eilig && l.ziel !== null && l.ziel >= HueTakt.AUS;
        const transitiontime = Math.round(dauer * 10);
        const bri = Math.max(1, Math.round(wert * 254));
        const zustand: HueZustand = aus ? { on: false, transitiontime } : { ...(leuchtetSchon ? {} : { on: true }), bri, transitiontime };
        if (!(await this.setze(l, zustand, jetzt))) return;
        // Waehrend der Befehl unterwegs war, hielt jemand die Ebenen an: dann hat die Lampe kein Ziel mehr.
        if (!this.wohnung.an) return;
        const zeit = this.zeit(jetzt);
        l.von = HueTakt.ist(l, zeit);
        l.ziel = wert;
        l.start = zeit;
        l.dauer = dauer;
        l.eilig = false;
    }

    private waehle(jetzt: number): { l: TaktLampe; wert: number; dauer: number } | null {
        const szene = this.wohnung.szene;
        if (!szene) return null;
        const grenzen = SZ.grenzen(szene);
        const zeit = this.zeit(jetzt);
        const bereit = [...this.lampen.values()].filter((l) => l.reachable && this.leuchtet(l));
        const dauer = Math.max(0.5, (bereit.length * this.pause) / 1000);
        let beste: { l: TaktLampe; wert: number; dauer: number } | null = null;
        let hoechste = HueTakt.SCHWELLE;
        for (const l of bereit) {
            if (jetzt < l.sperre) continue;
            const d = l.eilig ? 0.4 : dauer;
            const wert = this.soll(l, zeit + d, grenzen);
            const zettel = this.merk.get(l.id);
            if (wert === null) {
                l.eilig = false;
                if (zettel?.vorher) this.gibZurueck(l, zettel.vorher);
                continue;
            }
            if (zettel?.hand) continue;
            if (!zettel?.vorher) this.setzeMerk(l.id, { ...zettel, vorher: { on: l.on, bri: l.bri } });
            const alt = jetzt - l.letzter > HueTakt.AUFFRISCHEN_MS ? 0.02 : 0;
            const rang = l.eilig ? 9 : l.ziel === null ? 3 : Math.max(alt, Math.abs(wert - l.ziel));
            if (rang > hoechste) {
                hoechste = rang;
                beste = { l, wert, dauer: d };
            }
        }
        return beste;
    }

    /** Die letzte Ebene ist weg: einmal der Stand von davor, ausser jemand hat die Lampe inzwischen selbst ausgeschaltet. */
    private gibZurueck(l: TaktLampe, vorher: NonNullable<Merkzettel['vorher']>): void {
        const hand = this.merk.get(l.id)?.hand === true;
        this.merk.delete(l.id);
        this.merkNeu = true;
        l.ziel = null;
        l.von = 0;
        if (!hand) this.wuensche.push({ id: l.id, ...vorher });
    }

    private async erfuelle(wunsch: Wunsch, jetzt: number): Promise<void> {
        const l = this.lampen.get(wunsch.id);
        if (!l?.reachable) return;
        const bri = wunsch.on && typeof wunsch.bri === 'number' ? { bri: wunsch.bri } : {};
        if (await this.setze(l, { on: wunsch.on, ...bri }, jetzt)) {
            l.on = wunsch.on;
            return;
        }
        const versuche = (wunsch.versuche ?? 0) + 1;
        const ueberholt = this.wuensche.some((w) => w.id === wunsch.id);
        if (versuche < 3 && !ueberholt) this.wuensche.push({ ...wunsch, versuche });
    }

    private async setze(l: TaktLampe, zustand: HueZustand, jetzt: number): Promise<boolean> {
        try {
            await this.bridge.setze(l.id, zustand);
            l.letzter = jetzt;
            return true;
        } catch (err) {
            l.sperre = jetzt + HueTakt.SPERRE_MS;
            if (zustand.on === undefined) {
                // Meist hat sie gerade jemand ausgeschaltet: gleich nachsehen, das Ziel bleibt fuer den Abgleich stehen.
                this.naechsteAbfrage = Math.min(this.naechsteAbfrage, jetzt);
                return false;
            }
            l.ziel = null;
            this.log('warn', `[hue] Befehl an Lampe ${l.id} abgelehnt (${(err as Error)?.name ?? 'Fehler'})`);
            return false;
        }
    }

    // --- Fuer die Routen ---

    async stand(): Promise<TaktStand> {
        await this.lade();
        const jetzt = this.jetzt();
        if (jetzt - this.gesehen >= HueTakt.ZUSCHAUER_MS) this.naechsteAbfrage = Math.min(this.naechsteAbfrage, jetzt);
        this.gesehen = jetzt;
        return {
            nr: this.wohnung.nr,
            an: this.wohnung.an,
            zeit: this.zeit(jetzt),
            fehler: this.fehlversuche > 0,
            alter: this.letzteAbfrage === null ? null : jetzt - this.letzteAbfrage,
            lights: [...this.lampen.values()].map((l) => ({
                id: l.id,
                name: l.name,
                room: l.room,
                on: l.on,
                bri: l.bri,
                reachable: l.reachable,
                hand: this.merk.get(l.id)?.hand === true,
                // Ohne Ebene zaehlt, was die Bridge meldet.
                ...(l.ziel === null ? { von: l.on ? (l.bri ?? 0) / 254 : 0, ziel: null } : { von: l.von, ziel: l.ziel }),
                start: l.start,
                dauer: l.dauer,
                weg: l.weg,
                zurueck: l.zurueck,
            })),
        };
    }

    async lies(): Promise<{ nr: number; an: boolean } & WohnungInhalt> {
        await this.lade();
        const { nr, an, szene, ebenen } = this.wohnung;
        return { nr, an, szene: szene ?? SZ.ausHue([...this.lampen.values()]), ebenen };
    }

    /** Speichert eine geaenderte Wohnung, wenn sie auf dem letzten Stand (`nr`) beruht. */
    async speichere(roh: unknown): Promise<SpeicherErgebnis> {
        const nr = (roh as { nr?: unknown } | null)?.nr;
        const inhalt = saubereWohnung(roh);
        if (!inhalt || typeof nr !== 'number') return { ok: false, grund: 'form' };
        return this.ersetze(nr, () => ({ ...inhalt, an: this.wohnung.an }));
    }

    /** Ebenen laufen lassen oder anhalten; angehalten bekommen die Lampen ihren Stand von davor zurueck. */
    async laufen(an: boolean): Promise<SpeicherErgebnis> {
        return this.ersetze(null, () => {
            const { szene, ebenen } = this.inhalt();
            const neuGestartet = an && !this.wohnung.an;
            // Ein Sonnenaufgang beginnt mit dem Start, nicht mit dem Anlegen.
            return { szene, an, ebenen: neuGestartet ? ebenen.map((e) => ({ ...e, seit: this.zeit() })) : ebenen };
        });
    }

    /** Alle Lampen aus und die Ebenen anhalten. Steckdosen bleiben. */
    async allesAus(): Promise<SpeicherErgebnis> {
        const e = await this.ersetze(null, () => ({ ...this.inhalt(), an: false }));
        if (!e.ok) return e;
        this.merk.clear();
        this.merkNeu = true;
        this.wuensche = [];
        for (const l of this.lampen.values()) {
            l.ziel = null;
            l.eilig = false;
            if (this.leuchtet(l) && l.reachable) this.wuensche.push({ id: l.id, on: false });
        }
        return e;
    }

    /** Nur Steckdosen: Lampen gehoeren den Ebenen. */
    async schalte(id: string, on: boolean): Promise<'ok' | 'unbekannt' | 'ohne_strom'> {
        await this.lade();
        const l = this.lampen.get(id);
        if (!l || this.leuchtet(l)) return 'unbekannt';
        if (!l.reachable) return 'ohne_strom';
        this.wuensche = this.wuensche.filter((w) => w.id !== id);
        this.wuensche.push({ id, on });
        return 'ok';
    }

    private inhalt(): WohnungInhalt {
        return { szene: this.wohnung.szene ?? SZ.ausHue([...this.lampen.values()]), ebenen: this.wohnung.ebenen };
    }

    /** Nacheinander: pruefen, speichern, uebernehmen. Erst nach dem Speichern gilt der neue Stand. */
    private ersetze(nr: number | null, baue: () => WohnungInhalt & { an: boolean }): Promise<SpeicherErgebnis> {
        const lauf = this.schreibt.then(async (): Promise<SpeicherErgebnis> => {
            await this.lade();
            if (nr !== null && nr !== this.wohnung.nr) return { ok: false, grund: 'veraltet' };
            const neu: Wohnung = { ...baue(), nr: this.wohnung.nr + 1 };
            if (Buffer.byteLength(JSON.stringify(neu), 'utf8') > HueTakt.WOHNUNG_MAX) return { ok: false, grund: 'zu_gross' };
            await this.speicher.set('wohnung', neu);
            this.gestartet(neu);
            // Beim Start zuerst nachsehen: der Stand von davor soll frisch sein, danach gilt der schnelle Abstand.
            if (neu.an && !this.wohnung.an) this.naechsteAbfrage = Math.min(this.naechsteAbfrage, this.jetzt());
            this.wohnung = neu;
            if (neu.szene) SZ.ergaenze(neu.szene, [...this.lampen.values()]);
            return { ok: true, nr: neu.nr };
        });
        this.schreibt = lauf.catch(() => undefined);
        return lauf;
    }

    /** Wo eine Ebene neu angeht, gilt „von Hand aus“ nicht mehr. */
    private gestartet(neu: Wohnung): void {
        const paare = (w: Wohnung): Set<string> =>
            new Set(w.an ? w.ebenen.filter((e) => e.an).flatMap((e) => e.raeume.map((r) => `${e.id} ${r}`)) : []);
        const davor = paare(this.wohnung);
        const raeume = new Set([...paare(neu)].filter((p) => !davor.has(p)).map((p) => p.split(' ')[1]));
        if (raeume.size === 0 || !neu.szene) return;
        for (const id of [...this.merk.keys()]) {
            const p = neu.szene.lampen[id];
            if (p && SZ.orte(p, 5).some(([x, y]) => raeume.has(SZ.raumAn(neu.szene!, x, y)?.id ?? ''))) this.hand(id, false);
        }
    }
}
