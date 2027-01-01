/**
 * =========================================================================
 *  LICHT-EBENEN — reine Rechnung, ohne Seite und ohne Lampen
 * =========================================================================
 *
 * Eine Ebene liefert an jedem Ort der Wohnung (cm) und zu jeder Zeit (s) einen Wert 0..1. Helle Ebenen ergaenzen sich, dunkle daempfen,
 * was die hellen ergeben. Ein Raum ohne helle Ebene liefert `null`: seine Lampen bleiben, wie sie sind.
 *
 * `erzeugeEbenen` steht fuer sich und benutzt nichts von aussen: der Takt ruft sie im Server, die Seite bekommt ihren Quelltext
 * (`toString()`, siehe `seite.ts`). So rechnen beide immer dasselbe.
 */

export type EbenenArt = 'ruhe' | 'atmen' | 'welle' | 'kreisel' | 'feuer' | 'kegel' | 'sonne' | 'steigen' | 'wolken';
export type EbenenRegler = 'staerke' | 'tempo' | 'groesse';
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
}

export interface EbenenRechnung {
    readonly ARTEN: Readonly<Record<EbenenArt, EbenenArtInfo>>;
    wert(e: Ebene, x: number, y: number, t: number, z?: number, b?: Grenzen): number;
    licht(ebenen: readonly Ebene[], raum: string, x: number, y: number, t: number, z?: number, b?: Grenzen): number | null;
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
        wolken: {
            name: 'Wolken',
            regler: ['staerke', 'tempo', 'groesse'],
            dunkel: true,
            richtung: true,
            text: 'Schatten ziehen über das Licht',
        },
    };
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
    function licht(ebenen: readonly Ebene[], raum: string, x: number, y: number, t: number, z?: number, b?: Grenzen): number | null {
        let v = 0,
            da = false;
        ebenen.forEach((e) => {
            if (!e.an || ARTEN[e.art].dunkel || e.raeume.indexOf(raum) < 0) return;
            da = true;
            v += (1 - v) * e.staerke * wert(e, x, y, t, z, b);
        });
        if (!da) return null;
        ebenen.forEach((e) => {
            if (!e.an || !ARTEN[e.art].dunkel || e.raeume.indexOf(raum) < 0) return;
            v *= 1 - e.staerke * wert(e, x, y, t, z, b);
        });
        return v;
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
        };
    }
    return { ARTEN, wert, licht, neu, dauer };
}
