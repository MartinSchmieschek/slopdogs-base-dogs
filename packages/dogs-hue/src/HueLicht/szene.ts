/**
 * =========================================================================
 *  DIE WOHNUNG — Raeume, Lampen und Moebel als Daten, 1 Einheit = 1 cm
 * =========================================================================
 *
 * Raeume sind Vielecke mit Hoehe, Lampen haben Ort, Hoehe und Art (ein Lichtstreifen zusaetzlich seinen Verlauf), Moebel sind Kaesten.
 * `erzeugeSzene` steht fuer sich wie `erzeugeEbenen`: der Takt ruft sie im Server, die Seite bekommt ihren Quelltext.
 */

import type { Grenzen } from './ebenen';

export type Punkt = [number, number];
export type Farbe = [number, number, number];
/** Kasten in Anteilen von Breite, Tiefe und Hoehe: x0, y0, z0, x1, y1, z1. */
export type Teil = [number, number, number, number, number, number];

export interface Raum {
    id: string;
    name: string;
    /** Namen der Hue-Raeume, deren neue Lampen hier landen. */
    hue: string[];
    h: number;
    f: Farbe;
    p: Punkt[];
}

export type LampenTyp = 'lampe' | 'streifen' | 'steckdose';

export interface LampenPlatz {
    x: number;
    y: number;
    z: number;
    typ: LampenTyp;
    /** Verlauf eines Lichtstreifens. */
    p?: Punkt[];
}

/** Ort eines Bewegungsmelders. */
export interface MelderPlatz {
    x: number;
    y: number;
    z: number;
}

export interface Moebel {
    id: string;
    art: string;
    x: number;
    y: number;
    /** Unterkante ueber dem Boden. */
    z: number;
    /** Breite, Tiefe, Hoehe, Drehung in Grad. */
    b: number;
    t: number;
    h: number;
    w: number;
}

export interface MoebelForm {
    readonly name: string;
    readonly b: number;
    readonly t: number;
    readonly h: number;
    readonly z?: number;
    readonly f: Farbe;
    /** Sitzt in der Wand (Tuer, Fenster). */
    readonly wand?: boolean;
    readonly teile?: readonly Teil[];
}

export interface Szene {
    raeume: Raum[];
    /** Je Nummer der Bridge. */
    lampen: Record<string, LampenPlatz>;
    moebel: Moebel[];
    /** Bewegungsmelder je Nummer der Bridge; fehlt in alten Staenden. */
    melder?: Record<string, MelderPlatz>;
}

/** Was die Rechnung von einer Lampe der Bridge braucht. */
export interface LampeDerBridge {
    readonly id: number | string;
    readonly room: string;
    readonly bri: number | null;
}

export interface Kante {
    a: Punkt;
    b: Punkt;
    /** 0 = senkrecht (festes x), 1 = waagerecht (festes y), -1 = schraeg. */
    achse: -1 | 0 | 1;
    c: number;
    von: number;
    bis: number;
}

export type SzenenRechnung = ReturnType<typeof erzeugeSzene>;

export function erzeugeSzene() {
    const FUGE = 8;
    // teile: Kaesten in Anteilen von Breite, Tiefe, Hoehe (x0,y0,z0,x1,y1,z1)
    const beine: Teil[] = [
        [0.03, 0.05, 0, 0.08, 0.13, 0.93],
        [0.92, 0.05, 0, 0.97, 0.13, 0.93],
        [0.03, 0.87, 0, 0.08, 0.95, 0.93],
        [0.92, 0.87, 0, 0.97, 0.95, 0.93],
    ];
    const FORM: Record<string, MoebelForm> = {
        sofa: {
            name: 'Sofa',
            b: 200,
            t: 90,
            h: 80,
            f: [104, 122, 148],
            teile: [
                [0, 0, 0, 1, 1, 0.5],
                [0, 0, 0.5, 1, 0.28, 1],
                [0, 0.28, 0.5, 0.1, 1, 0.75],
                [0.9, 0.28, 0.5, 1, 1, 0.75],
            ],
        },
        sessel: {
            name: 'Sessel',
            b: 80,
            t: 80,
            h: 80,
            f: [150, 118, 92],
            teile: [
                [0, 0, 0, 1, 1, 0.5],
                [0, 0, 0.5, 1, 0.28, 1],
                [0, 0.28, 0.5, 0.16, 1, 0.75],
                [0.84, 0.28, 0.5, 1, 1, 0.75],
            ],
        },
        tisch: { name: 'Tisch', b: 140, t: 80, h: 75, f: [158, 122, 84], teile: [[0, 0, 0.93, 1, 1, 1], ...beine] },
        stuhl: {
            name: 'Stuhl',
            b: 45,
            t: 45,
            h: 90,
            f: [150, 116, 82],
            teile: [
                [0, 0, 0.46, 1, 1, 0.52],
                [0, 0, 0.52, 1, 0.1, 1],
                [0, 0, 0, 0.1, 0.1, 0.46],
                [0.9, 0, 0, 1, 0.1, 0.46],
                [0, 0.9, 0, 0.1, 1, 0.46],
                [0.9, 0.9, 0, 1, 1, 0.46],
            ],
        },
        bett: {
            name: 'Bett',
            b: 160,
            t: 200,
            h: 90,
            f: [176, 168, 158],
            teile: [
                [0, 0, 0, 1, 1, 0.45],
                [0, 0, 0.45, 1, 0.04, 1],
                [0.08, 0.08, 0.45, 0.46, 0.26, 0.58],
                [0.54, 0.08, 0.45, 0.92, 0.26, 0.58],
            ],
        },
        schrank: {
            name: 'Schrank',
            b: 120,
            t: 60,
            h: 200,
            f: [172, 158, 138],
            teile: [
                [0, 0, 0, 0.495, 1, 1],
                [0.505, 0, 0, 1, 1, 1],
            ],
        },
        regal: {
            name: 'Regal',
            b: 80,
            t: 30,
            h: 180,
            f: [166, 134, 98],
            teile: [
                [0, 0, 0, 0.04, 1, 1],
                [0.96, 0, 0, 1, 1, 1],
                [0, 0, 0, 1, 1, 0.03],
                [0, 0, 0.24, 1, 1, 0.27],
                [0, 0, 0.48, 1, 1, 0.51],
                [0, 0, 0.72, 1, 1, 0.75],
                [0, 0, 0.97, 1, 1, 1],
            ],
        },
        fernseher: { name: 'Fernseher', b: 120, t: 8, h: 70, z: 60, f: [42, 46, 56] },
        schreibtisch: {
            name: 'Schreibtisch',
            b: 140,
            t: 70,
            h: 75,
            f: [146, 128, 106],
            teile: [
                [0, 0, 0.95, 1, 1, 1],
                [0.7, 0.05, 0, 0.97, 0.95, 0.95],
                [0.03, 0.05, 0, 0.07, 0.95, 0.95],
            ],
        },
        zeile: {
            name: 'Küchenzeile',
            b: 200,
            t: 60,
            h: 90,
            f: [178, 182, 184],
            teile: [
                [0, 0, 0, 1, 0.97, 0.95],
                [0, 0, 0.95, 1, 1, 1],
            ],
        },
        teppich: { name: 'Teppich', b: 200, t: 140, h: 2, f: [136, 92, 86] },
        pflanze: {
            name: 'Pflanze',
            b: 45,
            t: 45,
            h: 120,
            f: [82, 124, 80],
            teile: [
                [0.3, 0.3, 0, 0.7, 0.7, 0.25],
                [0.1, 0.1, 0.35, 0.9, 0.9, 0.75],
                [0.25, 0.25, 0.75, 0.75, 0.75, 1],
            ],
        },
        kasten: { name: 'Kasten', b: 60, t: 60, h: 60, f: [140, 140, 146] },
        tuer: { name: 'Tür', b: 85, t: 10, h: 200, wand: true, f: [150, 112, 76] },
        fenster: { name: 'Fenster', b: 120, t: 10, h: 120, z: 90, wand: true, f: [116, 148, 182] },
    };
    const FARBEN: Farbe[] = [
        [107, 84, 64],
        [93, 90, 73],
        [87, 74, 88],
        [95, 83, 66],
        [79, 90, 92],
        [70, 88, 101],
    ];
    function kopie<T>(o: T): T {
        return JSON.parse(JSON.stringify(o));
    }
    function innen(p: readonly Punkt[], x: number, y: number): boolean {
        let d = false;
        for (let i = 0, j = p.length - 1; i < p.length; j = i++)
            if (p[i][1] > y !== p[j][1] > y && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) d = !d;
        return d;
    }
    function naechsterPunkt(a: Punkt, b: Punkt, x: number, y: number): Punkt {
        const u = b[0] - a[0],
            v = b[1] - a[1],
            l = u * u + v * v,
            k = l ? Math.max(0, Math.min(1, ((x - a[0]) * u + (y - a[1]) * v) / l)) : 0;
        return [a[0] + u * k, a[1] + v * k];
    }
    // Auch wer genau auf der Wand sitzt (Wandlampe), gehoert zu einem Raum.
    function raumAn(s: Szene, x: number, y: number): Raum | null {
        const r = s.raeume.filter((r) => {
            return innen(r.p, x, y);
        })[0];
        if (r) return r;
        let m = 16,
            b: Raum | null = null;
        s.raeume.forEach((r) => {
            r.p.forEach((a, i) => {
                const q = naechsterPunkt(a, r.p[(i + 1) % r.p.length], x, y),
                    d = Math.hypot(q[0] - x, q[1] - y);
                if (d < m) {
                    m = d;
                    b = r;
                }
            });
        });
        return b;
    }
    function grenzen(s: Szene): Grenzen {
        let b: Grenzen = [1e9, 1e9, -1e9, -1e9];
        s.raeume.forEach((r) => {
            r.p.forEach((q) => {
                b = [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[0]), Math.max(b[3], q[1])];
            });
        });
        return s.raeume.length ? b : [0, 0, 500, 400];
    }
    function flaeche(p: readonly Punkt[]): number {
        return (
            Math.abs(
                p.reduce((a, q, i) => {
                    const n = p[(i + 1) % p.length];
                    return a + q[0] * n[1] - n[0] * q[1];
                }, 0),
            ) / 2
        );
    }
    function mitte(p: readonly Punkt[]): Punkt {
        let b: Grenzen = [1e9, 1e9, -1e9, -1e9];
        p.forEach((q) => {
            b = [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[0]), Math.max(b[3], q[1])];
        });
        const x = (b[0] + b[2]) / 2,
            y = (b[1] + b[3]) / 2;
        if (innen(p, x, y)) return [x, y];
        return [(p[0][0] * 3 + x) / 4, (p[0][1] * 3 + y) / 4];
    }
    // Orte, an denen eine Lampe leuchtet: eine Lampe hat einen, ein Streifen mehrere gleichmaessig verteilte.
    function orte(L: LampenPlatz, n = 4): Punkt[] {
        if (L.typ !== 'streifen' || !L.p || L.p.length < 2) return [[L.x, L.y]];
        const l: number[] = [],
            o: Punkt[] = [];
        let g = 0,
            i: number;
        for (i = 1; i < L.p.length; i++) {
            l[i] = Math.hypot(L.p[i][0] - L.p[i - 1][0], L.p[i][1] - L.p[i - 1][1]);
            g += l[i];
        }
        for (let k = 0; k < n; k++) {
            let w = (g * (k + 0.5)) / n;
            for (i = 1; i < L.p.length - 1 && w > l[i]; i++) w -= l[i];
            const q = l[i] ? w / l[i] : 0;
            o.push([L.p[i - 1][0] + (L.p[i][0] - L.p[i - 1][0]) * q, L.p[i - 1][1] + (L.p[i][1] - L.p[i - 1][1]) * q]);
        }
        return o;
    }
    function kante(p: readonly Punkt[], i: number): Kante {
        const a = p[i],
            b = p[(i + 1) % p.length];
        const fest = (q: 0 | 1): Kante => {
            const o = q === 0 ? 1 : 0;
            return { a, b, achse: q, c: a[q], von: Math.min(a[o], b[o]), bis: Math.max(a[o], b[o]) };
        };
        if (Math.abs(a[0] - b[0]) < 0.5) return fest(0);
        if (Math.abs(a[1] - b[1]) < 0.5) return fest(1);
        return { a, b, achse: -1, c: 0, von: 0, bis: 0 };
    }
    // Welche Waende mitgehen: gegenueberliegende Seiten derselben Mauer, auch ueber mehrere Raeume.
    function wandGruppe(s: Szene, ri: number, i: number): Array<[number, number]> {
        const g: Array<[number, number]> = [[ri, i]];
        let n = 0;
        while (n < g.length) {
            const k = kante(s.raeume[g[n][0]].p, g[n][1]);
            n++;
            if (k.achse < 0) continue;
            s.raeume.forEach((r, a) => {
                r.p.forEach((_, b) => {
                    if (
                        g.some((x) => {
                            return x[0] === a && x[1] === b;
                        })
                    )
                        return;
                    const m = kante(r.p, b);
                    if (m.achse === k.achse && Math.abs(m.c - k.c) <= FUGE + 6 && Math.min(m.bis, k.bis) - Math.max(m.von, k.von) > 1)
                        g.push([a, b]);
                });
            });
        }
        return g;
    }
    function heil(alt: readonly Punkt[], neu: readonly Punkt[]): boolean {
        return (
            neu.every((a, i) => {
                const j = (i + 1) % neu.length,
                    u = neu[j][0] - a[0],
                    v = neu[j][1] - a[1],
                    x = alt[j][0] - alt[i][0],
                    y = alt[j][1] - alt[i][1],
                    l = Math.hypot(u, v);
                return u * x + v * y > 0 && l >= Math.min(20, Math.hypot(x, y));
            }) && flaeche(neu) >= 6000
        );
    }
    // Liefert die neue Wohnung oder null, wenn ein Raum dabei zerdrueckt wuerde.
    function wandZiehen(s: Szene, ri: number, i: number, dx: number, dy: number): Szene | null {
        const n = kopie(s),
            k = kante(s.raeume[ri].p, i),
            g = wandGruppe(s, ri, i),
            e: Record<string, [number, number]> = {};
        if (k.achse === 0) {
            dx = Math.round((k.c + dx) / 5) * 5 - k.c;
            dy = 0;
        } else if (k.achse === 1) {
            dy = Math.round((k.c + dy) / 5) * 5 - k.c;
            dx = 0;
        } else {
            const u = k.b[0] - k.a[0],
                v = k.b[1] - k.a[1],
                l = Math.hypot(u, v),
                d = (dx * -v + dy * u) / l;
            dx = (-v / l) * d;
            dy = (u / l) * d;
        }
        g.forEach((x) => {
            const l = s.raeume[x[0]].p.length;
            e[x[0] + '/' + x[1]] = x;
            e[x[0] + '/' + ((x[1] + 1) % l)] = [x[0], (x[1] + 1) % l];
        });
        Object.keys(e).forEach((q) => {
            const x = e[q],
                p = n.raeume[x[0]].p[x[1]];
            p[0] += dx;
            p[1] += dy;
        });
        return n.raeume.every((r, a) => {
            return heil(s.raeume[a].p, r.p);
        })
            ? n
            : null;
    }
    function eckeZiehen(s: Szene, ri: number, i: number, x: number, y: number): Szene | null {
        const n = kopie(s),
            p = n.raeume[ri].p,
            l = p.length;
        x = Math.round(x / 5) * 5;
        y = Math.round(y / 5) * 5;
        [p[(i + 1) % l], p[(i + l - 1) % l]].forEach((q) => {
            if (Math.abs(q[0] - x) < 9) x = q[0];
            if (Math.abs(q[1] - y) < 9) y = q[1];
        });
        n.raeume.forEach((r, a) => {
            if (a !== ri)
                r.p.forEach((q) => {
                    [0, FUGE, -FUGE].some((f) => {
                        if (Math.abs(q[0] + f - x) < 4) {
                            x = q[0] + f;
                            return true;
                        }
                    });
                    [0, FUGE, -FUGE].some((f) => {
                        if (Math.abs(q[1] + f - y) < 4) {
                            y = q[1] + f;
                            return true;
                        }
                    });
                });
        });
        p[i] = [x, y];
        return flaeche(p) >= 6000 && !kreuzt(p) ? n : null;
    }
    function kreuzt(p: readonly Punkt[]): boolean {
        function o(a: Punkt, b: Punkt, c: Punkt): number {
            return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        }
        const l = p.length;
        for (let i = 0; i < l; i++)
            for (let j = i + 2; j < l; j++) {
                if (i === 0 && j === l - 1) continue;
                const a = p[i],
                    b = p[i + 1],
                    c = p[j],
                    d = p[(j + 1) % l];
                if (o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0) return true;
            }
        return false;
    }
    function verschiebe(o: { x: number; y: number; p?: Punkt[] }, dx: number, dy: number): void {
        o.x += dx;
        o.y += dy;
        if (o.p) o.p = o.p.map((q): Punkt => [q[0] + dx, q[1] + dy]);
    }
    // Ein Raum nimmt mit, was in ihm steht, und rastet an Nachbarwaenden ein.
    function raumZiehen(s: Szene, ri: number, dx: number, dy: number): Szene {
        const n = kopie(s),
            r = n.raeume[ri],
            id = r.id,
            f = [dx, dy].map((d) => {
                return Math.round(d / 5) * 5;
            });
        [0, 1].forEach((q) => {
            let m = 14;
            r.p.forEach((e) => {
                s.raeume.forEach((o, a) => {
                    if (a !== ri)
                        o.p.forEach((z) => {
                            [0, FUGE, -FUGE].forEach((u) => {
                                const d = z[q] + u - e[q];
                                if (Math.abs(d - [dx, dy][q]) < m) {
                                    m = Math.abs(d - [dx, dy][q]);
                                    f[q] = d;
                                }
                            });
                        });
                });
            });
        });
        Object.keys(n.lampen).forEach((k) => {
            const L = n.lampen[k],
                z = raumAn(s, L.x, L.y);
            if (z && z.id === id) verschiebe(L, f[0], f[1]);
        });
        Object.values(n.melder || {}).forEach((m) => {
            const z = raumAn(s, m.x, m.y);
            if (z && z.id === id) verschiebe(m, f[0], f[1]);
        });
        n.moebel.forEach((M) => {
            const z = raumAn(s, M.x, M.y);
            if (z && z.id === id) verschiebe(M, f[0], f[1]);
        });
        r.p = r.p.map((q): Punkt => [q[0] + f[0], q[1] + f[1]]);
        return n;
    }
    // Moebel: an Waende anlegen; Tuer und Fenster sitzen immer in der naechsten Wand.
    function moebelSetzen(s: Szene, M: Moebel, x: number, y: number): void {
        const F = FORM[M.art];
        if (F.wand) {
            let m = 1e9,
                b: [number, number, number] | null = null;
            s.raeume.forEach((r) => {
                r.p.forEach((a, i) => {
                    const e = r.p[(i + 1) % r.p.length],
                        l = Math.hypot(e[0] - a[0], e[1] - a[1]);
                    if (l < 20) return;
                    const h = Math.min(0.5, M.b / 2 / l);
                    let k = Math.max(0, Math.min(1, ((x - a[0]) * (e[0] - a[0]) + (y - a[1]) * (e[1] - a[1])) / (l * l)));
                    k = Math.max(h, Math.min(1 - h, k));
                    const qx = a[0] + (e[0] - a[0]) * k,
                        qy = a[1] + (e[1] - a[1]) * k,
                        d = Math.hypot(qx - x, qy - y);
                    if (d < m) {
                        m = d;
                        b = [qx, qy, ((((Math.atan2(e[1] - a[1], e[0] - a[0]) * 180) / Math.PI) % 180) + 180) % 180];
                    }
                });
            });
            const t = b as [number, number, number] | null;
            if (t) {
                M.x = t[0];
                M.y = t[1];
                M.w = t[2];
            }
            return;
        }
        M.x = Math.round(x / 5) * 5;
        M.y = Math.round(y / 5) * 5;
        if (M.w % 90) return;
        const q = M.w % 180 ? [M.t / 2, M.b / 2] : [M.b / 2, M.t / 2],
            r = raumAn(s, x, y);
        if (!r) return;
        r.p.forEach((_, i) => {
            const k = kante(r.p, i);
            if (k.achse < 0) return;
            const o: 'x' | 'y' = k.achse ? 'y' : 'x',
                w = k.achse ? x : y;
            if (w < k.von || w > k.bis) return;
            [-1, 1].forEach((v) => {
                if (Math.abs(M[o] + v * q[k.achse] - k.c) < 10) M[o] = k.c - v * q[k.achse];
            });
        });
    }
    function imMoebel(M: Moebel, x: number, y: number, rand = 0): boolean {
        const a = (-M.w * Math.PI) / 180,
            u = x - M.x,
            v = y - M.y,
            c = Math.cos(a),
            d = Math.sin(a);
        return Math.abs(u * c - v * d) <= M.b / 2 + rand && Math.abs(u * d + v * c) <= M.t / 2 + rand;
    }
    // Hoehe, auf der eine Lampe steht: Oberkante des Moebels darunter, sonst der Boden.
    function unter(s: Szene, L: LampenPlatz): number {
        return s.moebel.reduce((h, M) => {
            const o = (M.z || 0) + M.h;
            return !FORM[M.art].wand && o <= L.z && o > h && imMoebel(M, L.x, L.y) ? o : h;
        }, 0);
    }
    function neuId(): string {
        return Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
    }
    function moebelNeu(s: Szene, art: string, x: number, y: number): Moebel {
        const F = FORM[art],
            M: Moebel = { id: neuId(), art: art, x: x, y: y, z: F.z || 0, b: F.b, t: F.t, h: F.h, w: 0 };
        moebelSetzen(s, M, x, y);
        s.moebel.push(M);
        return M;
    }
    function raumNeu(s: Szene): Raum {
        const b = grenzen(s),
            x = s.raeume.length ? b[2] + FUGE : 0,
            y = s.raeume.length ? b[3] - 300 : 0;
        let n = 1;
        while (
            s.raeume.some((r) => {
                return r.name === 'Raum ' + n;
            })
        )
            n++;
        const r: Raum = {
            id: neuId(),
            name: 'Raum ' + n,
            hue: [],
            h: 250,
            f: FARBEN[s.raeume.length % FARBEN.length],
            p: [
                [x, y],
                [x + 300, y],
                [x + 300, y + 300],
                [x, y + 300],
            ],
        };
        s.raeume.push(r);
        return r;
    }
    // Ecke in die Mitte der laengsten Seite; kleinste Zahl der Ecken: Raum 3, Streifen 2.
    function eckeDazu(p: Punkt[], offen: boolean): void {
        let m = -1,
            b = 0;
        p.forEach((a, i) => {
            if (offen && i === p.length - 1) return;
            const e = p[(i + 1) % p.length],
                l = Math.hypot(e[0] - a[0], e[1] - a[1]);
            if (l > m) {
                m = l;
                b = i;
            }
        });
        const a = p[b],
            e = p[(b + 1) % p.length];
        p.splice(b + 1, 0, [Math.round((a[0] + e[0]) / 2), Math.round((a[1] + e[1]) / 2)]);
    }
    function alsStreifen(L: LampenPlatz): void {
        L.typ = 'streifen';
        if (!L.p)
            L.p = [
                [L.x - 60, L.y],
                [L.x + 60, L.y],
            ];
    }
    // Jede Lampe der Bridge bekommt einen Platz; neue landen in ihrem Hue-Raum. Liefert true, wenn etwas dazukam.
    function ergaenze(s: Szene, lichter: readonly LampeDerBridge[]): boolean {
        let neu = false;
        lichter.forEach((L) => {
            if (s.lampen[L.id]) return;
            neu = true;
            const r =
                    s.raeume.filter((r) => {
                        return (r.hue || []).indexOf(L.room) >= 0;
                    })[0] || s.raeume[0],
                m = r ? mitte(r.p) : [0, 0],
                n = Object.keys(s.lampen).length;
            s.lampen[L.id] = {
                x: Math.round(m[0] + ((n % 3) - 1) * 40),
                y: Math.round(m[1] + (n % 2) * 40),
                z: L.bri == null ? 30 : 220,
                typ: L.bri == null ? 'steckdose' : 'lampe',
            };
        });
        return neu;
    }
    // Jeder Melder bekommt einen Platz: im Raum, dessen Name in seinem steckt, sonst im ersten.
    function ergaenzeMelder(s: Szene, melder: ReadonlyArray<{ readonly id: string; readonly name: string }>): boolean {
        const alle = (s.melder = s.melder || {});
        let neu = false;
        melder.forEach((m) => {
            if (alle[m.id]) return;
            neu = true;
            const n = m.name.toLowerCase(),
                r =
                    s.raeume.filter((q) => [q.name].concat(q.hue || []).some((x) => x.length > 2 && n.indexOf(x.toLowerCase()) >= 0))[0] ||
                    s.raeume[0],
                p = r ? mitte(r.p) : [0, 0];
            alle[m.id] = { x: Math.round(p[0]) + 30 * (Object.keys(alle).length % 3), y: Math.round(p[1]) - 30, z: 200 };
        });
        return neu;
    }
    // Startplan ohne Vorlage: je Hue-Raum ein Raum, drei nebeneinander; eingerichtet wird auf der Seite.
    function ausHue(lichter: readonly LampeDerBridge[]): Szene {
        const s: Szene = { raeume: [], lampen: {}, moebel: [] },
            namen = [...new Set(lichter.map((l) => l.room).filter(Boolean))].slice(0, 40);
        (namen.length ? namen : ['Raum 1']).forEach((name, i) => {
            const x = (i % 3) * (300 + FUGE),
                y = Math.floor(i / 3) * (300 + FUGE);
            s.raeume.push({
                id: neuId() + i,
                name: name.slice(0, 30),
                hue: namen.length ? [name] : [],
                h: 250,
                f: FARBEN[i % FARBEN.length],
                p: [
                    [x, y],
                    [x + 300, y],
                    [x + 300, y + 300],
                    [x, y + 300],
                ],
            });
        });
        ergaenze(s, lichter);
        return s;
    }
    return {
        FORM,
        kopie,
        innen,
        naechsterPunkt,
        raumAn,
        grenzen,
        flaeche,
        mitte,
        orte,
        kante,
        wandGruppe,
        wandZiehen,
        eckeZiehen,
        kreuzt,
        raumZiehen,
        verschiebe,
        moebelSetzen,
        moebelNeu,
        imMoebel,
        unter,
        raumNeu,
        eckeDazu,
        alsStreifen,
        ergaenze,
        ergaenzeMelder,
        ausHue,
    };
}
