/**
 * Eingang der Seite: nur, was die Wohnung und die Ebenen brauchen, in festen Grenzen. Die Seite baut aus diesen Werten HTML und SVG,
 * darum sind Kennungen und Arten streng und Zahlen immer Zahlen. Ungueltiges liefert `null`.
 */

import { erzeugeEbenen, type Ebene, type EbenenArt, type Ton } from './ebenen';
import {
    erzeugeSzene,
    type Farbe,
    type LampenPlatz,
    type LampenTyp,
    type MelderPlatz,
    type Moebel,
    type Punkt,
    type Raum,
    type Szene,
} from './szene';

const ID_RX = /^[A-Za-z0-9_-]{1,40}$/;
const EB = erzeugeEbenen();
const ARTEN = EB.ARTEN;
const FORMEN = erzeugeSzene().FORM;
const WEIT = 20_000;

type Roh = Record<string, unknown>;

const istObjekt = (v: unknown): v is Roh => typeof v === 'object' && v !== null && !Array.isArray(v);
const hat = (o: object, k: unknown): k is string => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);

class Ungueltig extends Error {}

function zahl(v: unknown, von: number, bis: number): number {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Ungueltig();
    return Math.min(bis, Math.max(von, v));
}

function kennung(v: unknown): string {
    if (typeof v !== 'string' || !ID_RX.test(v)) throw new Ungueltig();
    return v;
}

function liste(v: unknown, von: number, bis: number): unknown[] {
    if (!Array.isArray(v) || v.length < von || v.length > bis) throw new Ungueltig();
    return v;
}

function objekt(v: unknown): Roh {
    if (!istObjekt(v)) throw new Ungueltig();
    return v;
}

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const ort = (v: unknown): number => zahl(v, -WEIT, WEIT);

function punkte(v: unknown, mindestens: number): Punkt[] {
    return liste(v, mindestens, 40).map((q): Punkt => {
        const [x, y] = liste(q, 2, 2);
        return [ort(x), ort(y)];
    });
}

function farbe(v: unknown): Farbe {
    return liste(v, 3, 3).map((x) => Math.round(zahl(x, 0, 255))) as Farbe;
}

function raum(v: unknown): Raum {
    const r = objekt(v);
    return {
        id: kennung(r.id),
        name: text(r.name, 30) || 'Raum',
        hue: liste(r.hue ?? [], 0, 20)
            .map((n) => text(n, 64))
            .filter(Boolean),
        h: zahl(r.h, 100, 1000),
        f: farbe(r.f),
        p: punkte(r.p, 3),
    };
}

function platz(v: unknown): LampenPlatz {
    const L = objekt(v);
    const typ: LampenTyp = L.typ === 'streifen' || L.typ === 'steckdose' ? L.typ : 'lampe';
    return {
        x: ort(L.x),
        y: ort(L.y),
        z: zahl(L.z, 0, 1000),
        typ,
        ...(L.p !== undefined || typ === 'streifen' ? { p: punkte(L.p, 2) } : {}),
    };
}

function melderPlatz(v: unknown): MelderPlatz {
    const m = objekt(v);
    return { x: ort(m.x), y: ort(m.y), z: zahl(m.z, 0, 1000) };
}

function moebelstueck(v: unknown): Moebel {
    const m = objekt(v);
    if (!hat(FORMEN, m.art)) throw new Ungueltig();
    return {
        id: kennung(m.id),
        art: m.art,
        x: ort(m.x),
        y: ort(m.y),
        z: zahl(m.z, 0, 1000),
        b: zahl(m.b, 1, 1000),
        t: zahl(m.t, 1, 1000),
        h: zahl(m.h, 1, 1000),
        w: zahl(m.w, 0, 360),
    };
}

function ebene(v: unknown, raeume: ReadonlySet<string>): Ebene {
    const e = objekt(v);
    if (!hat(ARTEN, e.art)) throw new Ungueltig();
    // Ebenen von vor der Farbe und den Meldern: was fehlt, kommt aus der Vorlage.
    const fehlt = EB.neu(e.art as EbenenArt, [], 0);
    return {
        id: kennung(e.id),
        art: e.art as EbenenArt,
        an: e.an === true,
        staerke: zahl(e.staerke, 0, 1),
        tempo: zahl(e.tempo, 0, 1),
        groesse: zahl(e.groesse, 0, 1),
        winkel: zahl(e.winkel, -7, 7),
        x: ort(e.x),
        y: ort(e.y),
        seit: zahl(e.seit, -1e10, 1e10),
        raeume: [...new Set(liste(e.raeume, 0, 100).filter((r): r is string => typeof r === 'string' && raeume.has(r)))],
        farbe: e.farbe === undefined ? fehlt.farbe : (farbe(e.farbe) as Ton),
        nur: e.nur === 'farbe' || e.nur === 'weiss' ? e.nur : 'alle',
        wann: e.wann === 'bewegung' ? 'bewegung' : 'immer',
        melder: [...new Set(liste(e.melder ?? [], 0, 50).map(kennung))],
        nachlauf: zahl(e.nachlauf ?? fehlt.nachlauf, 5, 3600),
        dunkel: e.dunkel !== false,
    };
}

function eindeutig<T extends { id: string }>(werte: T[]): T[] {
    if (new Set(werte.map((w) => w.id)).size !== werte.length) throw new Ungueltig();
    return werte;
}

export interface WohnungInhalt {
    szene: Szene;
    ebenen: Ebene[];
}

export function saubereWohnung(roh: unknown): WohnungInhalt | null {
    try {
        const d = objekt(roh);
        const s = objekt(d.szene);
        const raeume = eindeutig(liste(s.raeume, 0, 60).map(raum));
        const lampen: Record<string, LampenPlatz> = {};
        const plaetze = Object.entries(objekt(s.lampen));
        if (plaetze.length > 200) return null;
        for (const [id, L] of plaetze) lampen[kennung(id)] = platz(L);
        const melder: Record<string, MelderPlatz> = {};
        for (const [id, m] of Object.entries(objekt(s.melder ?? {})).slice(0, 50)) melder[kennung(id)] = melderPlatz(m);
        const moebel = eindeutig(liste(s.moebel, 0, 300).map(moebelstueck));
        const ids = new Set(raeume.map((r) => r.id));
        return {
            szene: { raeume, lampen, moebel, melder },
            ebenen: eindeutig(liste(d.ebenen ?? [], 0, 40).map((e) => ebene(e, ids))),
        };
    } catch (err) {
        if (err instanceof Ungueltig) return null;
        throw err;
    }
}
