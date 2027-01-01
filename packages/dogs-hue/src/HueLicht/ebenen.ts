/**
 * =========================================================================
 *  LICHT-EBENEN — reine Rechnung, ohne Seite und ohne Lampen
 * =========================================================================
 *
 * Eine Ebene liefert an jedem Ort der Wohnung (cm) und zu jeder Zeit (s) einen Wert 0..1. Helle Ebenen ergaenzen sich, dunkle daempfen,
 * was die hellen ergeben. In der Farbe liegt die spaetere Ebene wie eine Folie ueber den frueheren. Ein Raum ohne helle Ebene liefert `null`: seine Lampen bleiben, wie sie sind.
 *
 * `erzeugeEbenen` steht fuer sich und benutzt nichts von aussen: der Takt ruft sie im Server, die Seite bekommt ihren Quelltext
 * (`toString()`, siehe `seite.ts`). So rechnen beide immer dasselbe.
 */

export type EbenenArt = 'ruhe' | 'atmen' | 'welle' | 'kreisel' | 'feuer' | 'kegel' | 'sonne' | 'steigen' | 'farben' | 'wolken';
export type EbenenRegler = 'staerke' | 'tempo' | 'groesse';
/** sRGB, 0..255. */
export type Ton = [number, number, number];
/** Welche Lampen eine Ebene meint. */
export type EbenenNur = 'alle' | 'farbe' | 'weiss';
/** x0, y0, x1, y1 der Wohnung in cm. */
export type Grenzen = readonly [number, number, number, number];

export interface EbenenArtInfo {
    readonly name: string;
    readonly text: string;
    readonly regler: readonly EbenenRegler[];
    /** Hat eine Richtung (`winkel`) bzw. einen Ort (`x`, `y`). */
    readonly richtung?: boolean;
    readonly ort?: boolean;
    /** Daempft, statt zu leuchten. */
    readonly dunkel?: boolean;
    /** Bringt ihre Farben selbst mit. */
    readonly bunt?: boolean;
}

export interface Ebene {
    id: string;
    art: EbenenArt;
    an: boolean;
    staerke: number;
    tempo: number;
    groesse: number;
    winkel: number;
    x: number;
    y: number;
    /** Zeit des Takts (s), zu der die Ebene gestartet wurde (Sonnenaufgang). */
    seit: number;
    raeume: string[];
    farbe: Ton;
    nur: EbenenNur;
    /** Leuchtet immer oder nur, wenn einer der `melder` Bewegung sieht, und dann noch `nachlauf` Sekunden. */
    wann: 'immer' | 'bewegung';
    melder: string[];
    nachlauf: number;
    /** Geht durch Bewegung nur an, wenn es am Melder dunkel ist. */
    dunkel: boolean;
}

export interface EbenenRechnung {
    readonly ARTEN: Readonly<Record<EbenenArt, EbenenArtInfo>>;
    wert(e: Ebene, x: number, y: number, t: number, z?: number, b?: Grenzen): number;
    /** Helligkeit an einem Ort; `ton` bekommt die Farbe, `farbig` waehlt die Ebenen fuer Farb- bzw. Weisslampen (ohne: alle). */
    licht(
        ebenen: readonly Ebene[],
        raum: string,
        x: number,
        y: number,
        t: number,
        z?: number,
        b?: Grenzen,
        ton?: Ton,
        farbig?: boolean,
    ): number | null;
    /** Die Ebenen, die gerade leuchten: ausgeloeste beginnen zu ihrer Zeit in `aktiv` (Nummer der Ebene → s). */
    laufende(ebenen: readonly Ebene[], aktiv: Readonly<Record<string, number>>): Ebene[];
    /** Farbe von weissem Licht, 2000..6500 K. */
    kelvin(k: number): Ton;
    /** Der Weisston, der einer Farbe am naechsten kommt. */
    alsKelvin(ton: Ton): number;
    zuXy(ton: Ton): [number, number];
    ausXy(xy: readonly [number, number]): Ton;
    /** Was eine Lampe dieser Art von einer Farbe zeigen kann. */
    zeigbar(kind: string, ton: Ton): Ton;
    readonly WARM: Ton;
    neu(art: EbenenArt, raeume: readonly string[], t: number): Ebene;
    /** Sekunden fuer einen Durchgang. */
    dauer(e: Ebene): number;
}

export function erzeugeEbenen(): EbenenRechnung {
    const ARTEN: Record<EbenenArt, EbenenArtInfo> = {
        ruhe: { name: 'Grundlicht', regler: ['staerke'], text: 'Gleichmäßiges Licht' },
        atmen: { name: 'Atmen', regler: ['staerke', 'tempo'], text: 'Wird langsam heller und dunkler' },
        welle: { name: 'Welle', regler: ['staerke', 'tempo', 'groesse'], richtung: true, text: 'Licht läuft durch die Wohnung' },
        kreisel: { name: 'Kreisel', regler: ['staerke', 'tempo', 'groesse'], ort: true, text: 'Ein Lichtfleck wandert im Kreis' },
        feuer: { name: 'Lagerfeuer', regler: ['staerke', 'tempo', 'groesse'], ort: true, text: 'Flackert um einen Punkt' },
        kegel: { name: 'Lichtfleck', regler: ['staerke', 'groesse'], ort: true, text: 'Helle Stelle, die du verschiebst' },
        sonne: { name: 'Sonnenaufgang', regler: ['staerke', 'tempo'], richtung: true, text: 'Geht einmal langsam auf und bleibt' },
        steigen: { name: 'Steigen', regler: ['staerke', 'tempo', 'groesse'], text: 'Licht steigt vom Boden zur Decke' },
        farben: {
            name: 'Farbspiel',
            regler: ['staerke', 'tempo', 'groesse'],
            richtung: true,
            bunt: true,
            text: 'Alle Farben ziehen durch die Wohnung',
        },
        wolken: {
            name: 'Wolken',
            regler: ['staerke', 'tempo', 'groesse'],
            dunkel: true,
            richtung: true,
            text: 'Schatten ziehen über das Licht',
        },
    };
    // Weisses Licht nach Farbtemperatur (Naeherung von Tanner Helland).
    function kelvin(k: number): Ton {
        const t = Math.max(2000, Math.min(6500, k)) / 100;
        return [255, Math.round(99.4708 * Math.log(t) - 161.1196), Math.round(138.5177 * Math.log(t - 10) - 305.0448)];
    }
    const WARM = kelvin(2700);
    function alsKelvin(ton: Ton): number {
        const soll = ton[0] + ton[2] > 0 ? ton[2] / (ton[0] + ton[2]) : 0.5;
        let a = 2000,
            b = 6500;
        for (let i = 0; i < 12; i++) {
            const m = (a + b) / 2,
                f = kelvin(m);
            if (f[2] / (f[0] + f[2]) < soll) a = m;
            else b = m;
        }
        return Math.round((a + b) / 2);
    }
    function zuXy(ton: Ton): [number, number] {
        const [r, g, b] = ton.map((v) => (v > 10 ? Math.pow((v / 255 + 0.055) / 1.055, 2.4) : v / 3294.6)),
            x = 0.4124 * r + 0.3576 * g + 0.1805 * b,
            y = 0.2126 * r + 0.7152 * g + 0.0722 * b,
            s = x + y + 0.0193 * r + 0.1192 * g + 0.9505 * b;
        return s > 0 ? [Math.round((x / s) * 1e4) / 1e4, Math.round((y / s) * 1e4) / 1e4] : [0.3127, 0.329];
    }
    function ausXy(xy: readonly [number, number]): Ton {
        const y = Math.max(0.001, xy[1]),
            x = xy[0] / y,
            z = Math.max(0, 1 - xy[0] - xy[1]) / y,
            l = [3.2406 * x - 1.5372 - 0.4986 * z, -0.9689 * x + 1.8758 + 0.0415 * z, 0.0557 * x - 0.204 + 1.057 * z].map((v) =>
                Math.max(0, v),
            ),
            m = Math.max(l[0], l[1], l[2], 0.001),
            f = l.map((v) => {
                v /= m;
                return Math.round(255 * (v > 0.0031308 ? 1.055 * Math.pow(v, 1 / 2.4) - 0.055 : 12.92 * v));
            });
        return [f[0], f[1], f[2]];
    }
    function zeigbar(kind: string, ton: Ton): Ton {
        return kind === 'color' ? ton : kind === 'ambiance' ? kelvin(Math.max(2200, alsKelvin(ton))) : WARM;
    }
    // Farbe der Ebene an einem Ort, nach `o`.
    function faerbe(e: Ebene, x: number, y: number, t: number, o: Ton): void {
        if (e.art === 'farben') {
            const g = 120 + e.groesse * 500,
                u = (x * Math.cos(e.winkel) + y * Math.sin(e.winkel)) / (g * 3) - t / dauer(e),
                h = (u - Math.floor(u)) * 6;
            for (let i = 0; i < 3; i++) {
                const q = (i === 0 ? 5 : i === 1 ? 3 : 1) + h,
                    k = q % 6;
                o[i] = 255 * (1 - grenze(Math.min(k, 4 - k)));
            }
            return;
        }
        // Ein Sonnenaufgang beginnt rot.
        const k = e.art === 'sonne' ? grenze(((t - e.seit) / dauer(e)) * 1.4) : 1;
        o[0] = 255 + (e.farbe[0] - 255) * k;
        o[1] = 90 + (e.farbe[1] - 90) * k;
        o[2] = 20 + (e.farbe[2] - 20) * k;
    }
    function grenze(v: number): number {
        return v < 0 ? 0 : v > 1 ? 1 : v;
    }
    function weich(a: number, b: number, v: number): number {
        v = grenze((v - a) / (b - a));
        return v * v * (3 - 2 * v);
    }
    function zufall(i: number, j: number): number {
        const n = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
        return n - Math.floor(n);
    }
    function rauschen(x: number, y: number): number {
        const i = Math.floor(x),
            j = Math.floor(y);
        let u = x - i,
            v = y - j;
        u = u * u * (3 - 2 * u);
        v = v * v * (3 - 2 * v);
        return (zufall(i, j) * (1 - u) + zufall(i + 1, j) * u) * (1 - v) + (zufall(i, j + 1) * (1 - u) + zufall(i + 1, j + 1) * u) * v;
    }
    // Dauer eines Durchgangs in Sekunden. Nicht unter 4 s: die Bridge nimmt nur rund 8 Befehle je Sekunde fuer alle Lampen an.
    function dauer(e: Ebene): number {
        return e.art === 'sonne' ? 1800 * Math.pow(1 / 60, e.tempo) : 60 * Math.pow(4 / 60, e.tempo);
    }
    // z = Hoehe in cm, b = [x0,y0,x1,y1] Grenzen der Wohnung (beides freiwillig)
    function wert(e: Ebene, x: number, y: number, t: number, z = 120, b: Grenzen = [0, 0, 1000, 800]): number {
        let g = 120 + e.groesse * 500,
            d: number,
            k: number;
        const T = dauer(e),
            c = Math.cos(e.winkel),
            s = Math.sin(e.winkel);
        switch (e.art) {
            case 'ruhe':
            case 'farben':
                return 1;
            case 'atmen':
                return 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / T);
            case 'welle':
                return 0.5 + 0.5 * Math.sin(2 * Math.PI * ((x * c + y * s) / (g * 1.6) - t / T));
            case 'kreisel':
                k = (2 * Math.PI * t) / T;
                d = Math.hypot(x - e.x - Math.cos(k) * g * 0.6, y - e.y - Math.sin(k) * g * 0.6);
                return 1 - weich(0, g * 0.8, d);
            case 'feuer':
                d = Math.hypot(x - e.x, y - e.y);
                return (1 - weich(0, g, d)) * (0.35 + 0.65 * rauschen((t * 12) / T + x * 0.013, y * 0.013 + (t * 5) / T));
            case 'kegel':
                return 1 - weich(g * 0.15, g, Math.hypot(x - e.x, y - e.y));
            case 'sonne':
                k = grenze((t - e.seit) / T);
                g = Math.hypot(b[2] - b[0], b[3] - b[1]) / 2 || 1;
                d = (x - (b[0] + b[2]) / 2) * c + (y - (b[1] + b[3]) / 2) * s;
                return weich(0, 1, k * 2.2 - ((d + g) / (2 * g)) * 1.2) * (0.15 + 0.85 * k);
            case 'steigen':
                return 0.5 + 0.5 * Math.sin(2 * Math.PI * (z / (g * 1.2) - t / T));
            case 'wolken':
                return weich(0.3, 0.7, rauschen((x - (c * t * g * 6) / T) / g, (y - (s * t * g * 6) / T) / g));
        }
        return 0;
    }
    const teil: Ton = [0, 0, 0];
    function meint(e: Ebene, raum: string, farbig?: boolean): boolean {
        if (!e.an || e.raeume.indexOf(raum) < 0) return false;
        return farbig === undefined || e.nur === 'alle' || (e.nur === 'farbe') === farbig;
    }
    function licht(
        ebenen: readonly Ebene[],
        raum: string,
        x: number,
        y: number,
        t: number,
        z?: number,
        b?: Grenzen,
        ton?: Ton,
        farbig?: boolean,
    ): number | null {
        let v = 0,
            da = false;
        if (ton) ton[0] = ton[1] = ton[2] = 0;
        ebenen.forEach((e) => {
            if (ARTEN[e.art].dunkel || !meint(e, raum, farbig)) return;
            const q = e.staerke * wert(e, x, y, t, z, b);
            if (ton) {
                faerbe(e, x, y, t, teil);
                // Wie farbige Folien: die spaetere Ebene faerbt, soweit sie hier leuchtet.
                for (let i = 0; i < 3; i++) ton[i] += (da ? q : 1) * (teil[i] - ton[i]);
            }
            da = true;
            v += (1 - v) * q;
        });
        if (!da) return null;
        ebenen.forEach((e) => {
            if (!ARTEN[e.art].dunkel || !meint(e, raum, farbig)) return;
            v *= 1 - e.staerke * wert(e, x, y, t, z, b);
        });
        return v;
    }
    function laufende(ebenen: readonly Ebene[], aktiv: Readonly<Record<string, number>>): Ebene[] {
        return ebenen
            .filter((e) => e.an && (e.wann !== 'bewegung' || aktiv[e.id] !== undefined))
            .map((e) => (e.wann === 'bewegung' ? { ...e, seit: aktiv[e.id] } : e));
    }
    function neu(art: EbenenArt, raeume: readonly string[], t: number): Ebene {
        return {
            id: Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36),
            art,
            an: true,
            staerke: 0.8,
            tempo: 0.5,
            groesse: 0.4,
            winkel: art === 'sonne' ? 0 : 0.5,
            x: 300,
            y: 200,
            seit: t,
            raeume: raeume.slice(),
            farbe: art === 'feuer' ? [255, 120, 30] : WARM,
            nur: 'alle',
            wann: 'immer',
            melder: [],
            nachlauf: 120,
            dunkel: true,
        };
    }
    return { ARTEN, WARM, wert, licht, laufende, neu, dauer, kelvin, alsKelvin, zuXy, ausXy, zeigbar };
}
