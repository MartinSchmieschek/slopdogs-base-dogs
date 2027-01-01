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
 * Bewegungsmelder werden nur gefragt, wenn eine laufende Ebene auf sie wartet oder die Seite offen ist. Eine Ebene „bei Bewegung“ zaehlt,
 * solange ihr Melder etwas sieht und danach noch ihren Nachlauf; dazwischen ist sie fuer die Lampen nicht da.
 *
 * Die Ebenen laufen nur, wenn jemand sie gestartet hat (`an`, gespeichert, anfangs aus). Steckdosen fasst der Takt nie von selbst an.
 */

import type { HuePlaygroundLightEntry } from '../HuePlayground/types';
import type { HueMelder, HueZustand, IHueBridge } from './bridge';
import { erzeugeEbenen, type Ebene, type Ton } from './ebenen';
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

/** Stand einer Lampe, der sich wiederherstellen laesst. */
interface Lichtstand {
    on: boolean;
    bri?: number | null;
    xy?: [number, number];
    ct?: number;
}

/** Was ueber einen Neustart hinweg zu einer Lampe gemerkt wird. Aendert sich selten. */
interface Merkzettel {
    /** Stand, bevor die erste Ebene sie uebernahm. */
    vorher?: Lichtstand;
    /** Von Hand ausgeschaltet. */
    hand?: true;
}

/** Ein einzelner Schaltbefehl, kommt vor den Ebenen dran. */
interface Wunsch extends Lichtstand {
    id: string;
    /** Schon so oft gescheitert. */
    versuche?: number;
}

/** Eine Lampe im Takt; Zeiten in Sekunden des Takts, `weg` und `zurueck` in ms. */
export interface TaktLampe extends HuePlaygroundLightEntry {
    id: string;
    von: number;
    ziel: number | null;
    /** Farben, von der die Ueberblendung kommt und zu der sie geht. */
    vonFarbe: Ton;
    farbe: Ton;
    start: number;
    dauer: number;
    eilig: boolean;
    weg: number | null;
    zurueck: number | null;
    /** ms: letzter Befehl, und bis wann nach einem Fehler nichts mehr. */
    letzter: number;
    sperre: number;
}

interface Soll {
    wert: number;
    farbe: Ton;
}

interface Wahl extends Soll {
    l: TaktLampe;
    dauer: number;
}

/** Ein Bewegungsmelder im Takt; `zuletzt` in ms: wann er das letzte Mal Bewegung sah. */
export interface TaktMelder extends HueMelder {
    bewegung: boolean;
    reachable: boolean;
    akku: number | null;
    dunkel: boolean | null;
    zuletzt: number | null;
}

export interface TaktStand {
    readonly nr: number;
    readonly an: boolean;
    readonly zeit: number;
    readonly fehler: boolean;
    readonly alter: number | null;
    readonly lights: readonly unknown[];
    readonly melder: readonly unknown[];
    /** Ausgeloeste Ebenen und seit wann (Zeit des Takts). */
    readonly aktiv: Readonly<Record<string, number>>;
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
    /** So oft wird jeder Melder gefragt; mit vielen Meldern seltener, damit Zeit fuer die Lampen bleibt. */
    static readonly MELDER_MS = 1_000;
    static readonly MELDER_LISTE_MS = 600_000;
    static readonly DUNKEL_MS = 5_000;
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
    private melder = new Map<string, TaktMelder>();
    private naechsteListe = 0;
    private naechsterMelder = 0;
    private reihe: Array<() => Promise<void>> = [];
    private naechstesDunkel = 0;
    private aktiv: Record<string, number> = {};
    /** Zum Ausprobieren ausgeloest: Ebene → ms. */
    private probe = new Map<string, number>();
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
        else if (this.fehlversuche === 0 && !(await this.frageMelder(jetzt))) {
            this.loeseAus(jetzt);
            await this.befiehl(jetzt);
        }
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

    private wartet(e: Ebene): boolean {
        return this.wohnung.an && e.an && e.wann === 'bewegung';
    }

    /** Hoechstens eine Anfrage an die Melder; `false`, wenn gerade keine ansteht. */
    private async frageMelder(jetzt: number): Promise<boolean> {
        const wartend = this.wohnung.ebenen.some((e) => this.wartet(e));
        if (!wartend && jetzt - this.gesehen >= HueTakt.ZUSCHAUER_MS) return false;
        if (this.reihe.length === 0 && jetzt >= this.naechsterMelder) this.planeMelder(jetzt, wartend);
        const tu = this.reihe.shift();
        if (!tu) return false;
        try {
            await tu();
        } catch (err) {
            // Ob die Bridge ganz weg ist, merkt die Abfrage der Lampen.
            this.log('warn', `[hue] Bewegungsmelder nicht lesbar (${(err as Error)?.name ?? 'Fehler'})`);
            this.reihe = [];
            this.naechsterMelder = jetzt + HueTakt.SPERRE_MS;
        }
        return true;
    }

    private planeMelder(jetzt: number, wartend: boolean): void {
        if (jetzt >= this.naechsteListe) {
            this.naechsteListe = jetzt + HueTakt.MELDER_LISTE_MS;
            this.reihe.push(async () => {
                try {
                    this.setzeMelder(await this.bridge.melder());
                } catch (err) {
                    this.naechsteListe = jetzt + 60_000;
                    throw err;
                }
            });
            return;
        }
        const alle = [...this.melder.values()];
        this.naechsterMelder = jetzt + Math.max(HueTakt.MELDER_MS, alle.length * 500) * (wartend ? 1 : 2);
        for (const m of alle) this.reihe.push(() => this.liesMelder(m));
        if (jetzt < this.naechstesDunkel) return;
        this.naechstesDunkel = jetzt + HueTakt.DUNKEL_MS;
        for (const m of alle) {
            const { lichtId } = m;
            if (lichtId !== null)
                this.reihe.push(async () => {
                    m.dunkel = await this.bridge.liesDunkel(lichtId);
                });
        }
    }

    private setzeMelder(liste: readonly HueMelder[]): void {
        const leer = { bewegung: false, reachable: true, akku: null, dunkel: null, zuletzt: null };
        this.melder = new Map(liste.map((m) => [m.id, { ...leer, ...this.melder.get(m.id), ...m }]));
        if (this.wohnung.szene) SZ.ergaenzeMelder(this.wohnung.szene, liste);
    }

    private async liesMelder(m: TaktMelder): Promise<void> {
        const s = await this.bridge.liesMelder(m.id);
        m.bewegung = s.bewegung && s.reachable;
        m.reachable = s.reachable;
        m.akku = s.akku;
        if (m.bewegung) m.zuletzt = this.jetzt();
    }

    /** Welche Ebenen „bei Bewegung“ gerade leuchten. Dunkel muss es nur beim Angehen sein: danach macht die Ebene selbst hell. */
    private loeseAus(jetzt: number): void {
        const aktiv: Record<string, number> = {};
        for (const e of this.wohnung.ebenen) {
            if (!this.wartet(e)) continue;
            const frisch = (ms: number | null | undefined): boolean => typeof ms === 'number' && jetzt - ms < e.nachlauf * 1000;
            const probe = frisch(this.probe.get(e.id));
            const wach = e.melder.map((id) => this.melder.get(id)).filter((m) => frisch(m?.zuletzt));
            if (!probe && wach.length === 0) continue;
            const schon = this.aktiv[e.id];
            if (schon !== undefined) aktiv[e.id] = schon;
            else if (probe || !e.dunkel || wach.some((m) => m?.dunkel !== false)) aktiv[e.id] = this.zeit(jetzt);
        }
        this.aktiv = aktiv;
    }

    /** Der neue Stand einer Lampe gegen den gemerkten: Strom weg, Strom wieder da, von Hand geschaltet. */
    private abgleich(alt: TaktLampe | undefined, neu: HuePlaygroundLightEntry & { id: string }, jetzt: number): TaktLampe {
        const l: TaktLampe = {
            von: 0,
            ziel: null,
            start: 0,
            dauer: 1,
            vonFarbe: EB.WARM,
            farbe: EB.WARM,
            eilig: false,
            weg: null,
            zurueck: null,
            letzter: 0,
            sperre: 0,
            ...alt,
            // Farbe und Weisston gelten nur aus der neuen Meldung: eins von beiden fehlt immer.
            xy: undefined,
            ct: undefined,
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
    private soll(l: TaktLampe, t: number, grenzen: ReturnType<typeof SZ.grenzen>, ebenen: readonly Ebene[]): Soll | null {
        const szene = this.wohnung.szene;
        const p = this.platz(l);
        if (!this.wohnung.an || !szene || !p) return null;
        let summe = 0;
        let n = 0;
        let gewicht = 0;
        const misch: Ton = [0, 0, 0];
        const ton: Ton = [0, 0, 0];
        for (const [x, y] of SZ.orte(p, 5)) {
            const raum = SZ.raumAn(szene, x, y);
            const v = raum ? EB.licht(ebenen, raum.id, x, y, t, p.z, grenzen, ton, l.kind === 'color') : null;
            if (v === null) continue;
            summe += v;
            n++;
            gewicht += v + 1e-6;
            for (let i = 0; i < 3; i++) misch[i] += (v + 1e-6) * ton[i];
        }
        if (n === 0) return null;
        const farbe = misch.map((v) => Math.round(v / gewicht)) as Ton;
        return { wert: summe / n, farbe: EB.zeigbar(l.kind, farbe) };
    }

    private static ist(l: TaktLampe, zeit: number): { wert: number; farbe: Ton } {
        if (l.ziel === null) return { wert: l.von, farbe: l.farbe };
        const k = Math.min(1, Math.max(0, (zeit - l.start) / l.dauer));
        return { wert: l.von + (l.ziel - l.von) * k, farbe: l.farbe.map((v, i) => l.vonFarbe[i] + (v - l.vonFarbe[i]) * k) as Ton };
    }

    private static abstand(a: Ton, b: Ton): number {
        return Math.max(...a.map((v, i) => Math.abs(v - b[i]))) / 255;
    }

    /** Die Farbe fuer die Bridge, nur was die Lampe versteht. */
    private static farbBefehl(l: TaktLampe, farbe: Ton): Pick<HueZustand, 'xy' | 'ct'> {
        if (l.kind === 'color') return { xy: EB.zuXy(farbe) };
        if (l.kind === 'ambiance') return { ct: Math.min(454, Math.max(153, Math.round(1e6 / EB.alsKelvin(farbe)))) };
        return {};
    }

    private async befiehl(jetzt: number): Promise<void> {
        const wunsch = this.wuensche.shift();
        if (wunsch) {
            await this.erfuelle(wunsch, jetzt);
            return;
        }
        const wahl = this.waehle(jetzt);
        if (!wahl) return;
        const { l, wert, farbe, dauer } = wahl;
        const aus = wert < HueTakt.AUS;
        // `on` nur, wenn sie wirklich angehen soll: sonst schaltete der naechste Befehl wieder ein, was jemand gerade ausgemacht hat.
        const leuchtetSchon = !l.eilig && l.ziel !== null && l.ziel >= HueTakt.AUS;
        const transitiontime = Math.round(dauer * 10);
        const bri = Math.max(1, Math.round(wert * 254));
        const zustand: HueZustand = aus
            ? { on: false, transitiontime }
            : {
                  ...(leuchtetSchon ? {} : { on: true }),
                  bri,
                  ...(leuchtetSchon && HueTakt.abstand(farbe, l.farbe) < HueTakt.SCHWELLE ? {} : HueTakt.farbBefehl(l, farbe)),
                  transitiontime,
              };
        if (!(await this.setze(l, zustand, jetzt))) return;
        // Waehrend der Befehl unterwegs war, hielt jemand die Ebenen an: dann hat die Lampe kein Ziel mehr.
        if (!this.wohnung.an) return;
        const zeit = this.zeit(jetzt);
        const ist = HueTakt.ist(l, zeit);
        l.von = ist.wert;
        l.vonFarbe = leuchtetSchon ? ist.farbe : farbe;
        // Im Dunkeln geht keine Farbe an die Lampe: die alte gilt weiter, bis sie wieder angeht.
        if (!aus) l.farbe = farbe;
        l.ziel = wert;
        l.start = zeit;
        l.dauer = dauer;
        l.eilig = false;
    }

    private waehle(jetzt: number): Wahl | null {
        const szene = this.wohnung.szene;
        if (!szene) return null;
        const grenzen = SZ.grenzen(szene);
        const zeit = this.zeit(jetzt);
        const bereit = [...this.lampen.values()].filter((l) => l.reachable && this.leuchtet(l));
        const dauer = Math.max(0.5, (bereit.length * this.pause) / 1000);
        const ebenen = EB.laufende(this.wohnung.ebenen, this.aktiv);
        let beste: Wahl | null = null;
        let hoechste = HueTakt.SCHWELLE;
        for (const l of bereit) {
            if (jetzt < l.sperre) continue;
            const d = l.eilig ? 0.4 : dauer;
            const soll = this.soll(l, zeit + d, grenzen, ebenen);
            const zettel = this.merk.get(l.id);
            if (soll === null) {
                l.eilig = false;
                if (zettel?.vorher) this.gibZurueck(l, zettel.vorher);
                continue;
            }
            if (zettel?.hand) continue;
            const { wert, farbe } = soll;
            if (!zettel?.vorher) this.setzeMerk(l.id, { ...zettel, vorher: this.davor(l) });
            const alt = jetzt - l.letzter > HueTakt.AUFFRISCHEN_MS ? 0.02 : 0;
            const bunt = wert < HueTakt.AUS ? 0 : HueTakt.abstand(farbe, l.farbe) * 0.6;
            const rang = l.eilig ? 9 : l.ziel === null ? 3 : Math.max(alt, bunt, Math.abs(wert - l.ziel));
            if (rang > hoechste) {
                hoechste = rang;
                beste = { l, wert, farbe, dauer: d };
            }
        }
        return beste;
    }

    /** Der Stand vor der ersten Ebene. Steht das Zurueckgeben noch aus, gilt dieser Stand und nicht das Licht von eben. */
    private davor(l: TaktLampe): Lichtstand {
        const offen = this.wuensche.find((w) => w.id === l.id);
        if (!offen) return { on: l.on, bri: l.bri, ...(l.xy ? { xy: l.xy } : l.ct ? { ct: l.ct } : {}) };
        this.wuensche = this.wuensche.filter((w) => w !== offen);
        const { on, bri, xy, ct } = offen;
        return { on, bri, ...(xy ? { xy } : ct ? { ct } : {}) };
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
        const licht = !wunsch.on
            ? {}
            : {
                  ...(typeof wunsch.bri === 'number' ? { bri: wunsch.bri } : {}),
                  ...(wunsch.xy ? { xy: wunsch.xy } : wunsch.ct ? { ct: wunsch.ct } : {}),
              };
        if (await this.setze(l, { on: wunsch.on, ...licht }, jetzt)) {
            Object.assign(l, { on: wunsch.on }, licht);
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
            aktiv: this.aktiv,
            melder: [...this.melder.values()],
            lights: [...this.lampen.values()].map((l) => ({
                id: l.id,
                name: l.name,
                room: l.room,
                on: l.on,
                bri: l.bri,
                reachable: l.reachable,
                kind: l.kind,
                hand: this.merk.get(l.id)?.hand === true,
                // Ohne Ebene zaehlt, was die Bridge meldet.
                ...(l.ziel === null
                    ? { von: l.on ? (l.bri ?? 0) / 254 : 0, ziel: null, vonFarbe: HueTakt.gemeldet(l), farbe: HueTakt.gemeldet(l) }
                    : { von: l.von, ziel: l.ziel, vonFarbe: l.vonFarbe, farbe: l.farbe }),
                start: l.start,
                dauer: l.dauer,
                weg: l.weg,
                zurueck: l.zurueck,
            })),
        };
    }

    /** Die Farbe, die die Bridge zuletzt meldete. */
    private static gemeldet(l: TaktLampe): Ton {
        if (l.xy) return EB.ausXy(l.xy);
        return l.ct ? EB.kelvin(1e6 / l.ct) : EB.WARM;
    }

    /** Eine Ebene „bei Bewegung“ ohne Melder ausloesen; `false`, wenn sie gerade gar nicht wartet. */
    async probiere(id: string): Promise<boolean> {
        await this.lade();
        if (!this.wohnung.ebenen.some((e) => e.id === id && this.wartet(e))) return false;
        this.probe = new Map([[id, this.jetzt()]]);
        return true;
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
            if (neu.szene) {
                SZ.ergaenze(neu.szene, [...this.lampen.values()]);
                SZ.ergaenzeMelder(neu.szene, [...this.melder.values()]);
            }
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
