// ProjektUebergaenge — Tor 4 eines Projekt-Laufs: je Operation die `plane`-Funktion fuer `IProjektStore.aendere`
// (SPEC 5). Zuerst wird die (vom Paket schon bereinigte) Anfrage noch einmal geprueft — ohne die DB zu beruehren; dann
// liest `plane` in der Transaktion, entscheidet den Uebergang und liefert bedingte Updates auf (status, ver) wie
// gelesen, neue Knoten und Ereignisse. Rechte prueft ProjektRegeln vorher; hier gilt nur, was am Knoten haengt (der
// Halter in `in_arbeit`).
//
// Regeln, die hier wohnen:
// - `ver` steigt nur bei Inhaltsaenderung (aendern); Statuswechsel lassen `ver` stehen — sonst stimmte freigabeVer nie.
// - Gebaut wird, was freigegeben wurde: in `in_arbeit` und `abnahme` ist der Inhalt der Aufgabe gesperrt (aendern →
//   `konflikt`/`gesperrt`; Kinder darunter bleiben erlaubt), und `fertig erledigt` wie `abnehmen` verlangen zusaetzlich
//   freigabeVer == ver (sonst `konflikt`/`freigabe_veraltet`).
// - Die Herkunft (`vonArt`: agent, seite, ...) aendert hier nichts: die Inhaltssperre gilt fuer alle gleich, Kinder unter
//   einer Aufgabe in `in_arbeit`/`abnahme` sind fuer jeden erlaubt, der die Rolle dafuer hat.
// - Grenzen: hoechstens MAX_TIEFE_KNOTEN Ebenen (anlegen/uebernehmen unter einem Knoten dieser Tiefe → `ungueltig`/
//   `zu_tief`), hoechstens MAX_OFFENE_EINGAENGE_JE_PROJEKT Eingaenge in `neu` (einwerfen → `ungueltig`/
//   `zu_viele_eingaenge`); die Knotenzahl je Projekt prueft die Ablage (`ungueltig`/`zu_viele_knoten`, Verworfenes
//   zaehlt nicht). Die Pflicht-Ops (pruefen fragen, fertig fragen/gescheitert, zurueckweisen) duerfen in die Reserve
//   darueber (`ProjektAenderung.reserve`): ein Worker meldet sein Scheitern, eine Abnahme laesst sich zurueckweisen.
// - Rueckfall (2.6): jede Aenderung im Zweig (anlegen darunter, aendern, antworten, verwerfen, erledigen, Eingang
//   darunter uebernehmen) setzt die naechste Aufgaben-Vorfahrin in rueckfrage/bereit/freigegeben/abnahme zurueck auf
//   pruefung (wartet worker), die Freigabe verfaellt; bei `aendern` einer Aufgabe auch sie selbst. Nur die naechste
//   Aufgabe zaehlt — steht sie anders (z. B. in_arbeit), passiert nichts und es geht nicht weiter hinauf. Die eigenen
//   Fragen des Workers (pruefen/fertig) loesen keinen Rueckfall aus.
// - Fehler: veraltete `ver` oder falscher Status → `konflikt` mit `aktuell = {knoten, ver, status}`; falsche Art oder
//   Felder → `ungueltig`; Knoten fehlt → `nicht_gefunden`; nicht der Halter → `keine_rechte`.
// - Nummern: die Ablage vergibt sie als kopf.knotenNr + 1 + i bzw. kopf.ereignisNr + 1 + i unter der Kopfsperre; `plane`
//   rechnet sie fuer den Rueckgabewert genauso.
// - `vonArt`/`von` kommen aus dem Aufrufer (ProjektRegeln, Weg), nie aus der Anfrage.

import { PROJEKT_FAEHIGKEITEN, PROJEKT_STUFEN } from '../ablage/IProjektStore';
import type {
    IProjektStore,
    ProjektAbbruch,
    ProjektAenderung,
    ProjektAendernErgebnis,
    ProjektEreignisNeu,
    ProjektKnotenFelder,
    ProjektKnotenNeu,
    ProjektKnotenUpdate,
    ProjektKnotenZeile,
    ProjektKopfZeile,
    ProjektNrVerweis,
    ProjektTxLeser,
} from '../ablage/IProjektStore';
import {
    PROJEKT_OPS,
    type ProjektErgebnis,
    type ProjektFehler,
    type ProjektKnotenArt,
    type ProjektKonfliktAktuell,
    type ProjektOp,
    type ProjektSchreibDaten,
    type ProjektVonArt,
    type ProjektWartetAuf,
} from './projektTypen';

const GRENZE_TITEL = 120;
const GRENZE_KURZ = 280;
const GRENZE_TEXT = 20000;
const GRENZE_KENNUNG = 100;
const GRENZE_FRAGEN = 10;
const GRENZE_VERSIONEN = 10;
/** So viele Worker vergleicht eine Freigabe hoechstens. */
export const MAX_VARIANTEN = 6;

/** Hoechstens so viele Ebenen: ein Knoten der obersten Ebene hat Tiefe 1, unter Tiefe 50 wird nichts mehr angelegt. */
export const MAX_TIEFE_KNOTEN = 50;
/** Hoechstens so viele Eingaenge in `neu` je Projekt — danach nimmt `einwerfen` nichts mehr an. */
export const MAX_OFFENE_EINGAENGE_JE_PROJEKT = 200;

/** Aufgaben in diesen Status fallen bei einer Aenderung im Zweig zurueck auf pruefung. */
const RUECKFALL_STATUS: ReadonlySet<string> = new Set(['rueckfrage', 'bereit', 'freigegeben', 'abnahme']);
/** Aufgabe wird gebaut oder abgenommen: ihr Inhalt ist gesperrt (gebaut wird die freigegebene Version). */
const INHALT_GESPERRT: ReadonlySet<string> = new Set(['in_arbeit', 'abnahme', 'vergleich']);
/** Abgeschlossen: Inhalt aendern geht nicht mehr. */
const ABGESCHLOSSEN: ReadonlySet<string> = new Set(['erledigt', 'verworfen', 'uebernommen']);
/** Von wo aus `verwerfen` je Art geht. */
const VERWERFBAR: Readonly<Record<ProjektKnotenArt, (status: string) => boolean>> = {
    aufgabe: (s) => s !== 'in_arbeit' && s !== 'erledigt' && s !== 'verworfen',
    frage: (s) => s === 'offen',
    eingang: (s) => s === 'neu',
    bereich: (s) => s === 'offen',
    entscheidung: (s) => s === 'offen',
};
const ANLEGBARE_ARTEN: readonly string[] = ['bereich', 'aufgabe', 'frage', 'entscheidung'];

/** Wer schreibt — vom Dienst gesetzt (ProjektRegeln.pruefeSchreiben), nie aus der Anfrage. */
export interface ProjektAufrufer {
    readonly nutzerId: string | null;
    readonly vonArt: ProjektVonArt;
}

export type ProjektPlane = (leser: ProjektTxLeser) => Promise<ProjektAenderung<ProjektSchreibDaten> | ProjektAbbruch>;

export type ProjektVorbereitung =
    | { readonly ok: true; readonly op: ProjektOp; readonly plane: ProjektPlane }
    | { readonly ok: false; readonly fehler: 'ungueltig'; readonly grund: string };

interface NeueFrage {
    readonly titel: string;
    readonly kurz: string;
    readonly text: string;
    /** Ein Worker soll sie recherchieren, kein Mensch. */
    readonly recherche?: boolean;
}

/** Handelt ein Worker: sein Modell (steht an seinen Ereignissen) und ob er Fragen an die Recherche geben darf. */
export interface ProjektWorkerHerkunft {
    readonly modell: string;
    readonly recherche: boolean;
}

/** Die gepruefte Anfrage einer Operation — nur bekannte Felder, Laengen gekappt. */
interface Felder {
    readonly knoten?: number;
    readonly ver?: number;
    readonly eltern?: number;
    readonly art?: ProjektKnotenArt;
    readonly als?: 'frage' | 'aufgabe';
    readonly ergebnis?: string;
    readonly titel?: string;
    readonly kurz?: string;
    readonly text?: string;
    readonly befund?: string;
    /** Mindeststufe des Workers (1 bis 3). */
    readonly stufe?: number;
    /** Noetige Faehigkeiten, mit Komma; null = keine. */
    readonly braucht?: string | null;
    /** Namen oder wids: einer = zugewiesen, mehrere = Vergleich. */
    readonly worker?: readonly string[];
    readonly fragen: readonly NeueFrage[];
    readonly versionen: readonly { readonly lineageId: string; readonly versionId: string }[];
}

/** Ablehnung aus `plane` (rollt die Transaktion zurueck). */
function abbruch(fehler: ProjektFehler, grund?: string, knoten?: ProjektKnotenZeile): ProjektAbbruch {
    return { abbruch: true, fehler, ...(grund ? { grund } : {}), ...(knoten ? { aktuell: ProjektUebergaenge.aktuell(knoten) } : {}) };
}

/** Wirft eine Ablehnung aus einem Helfer bis zu `plane` hoch. */
class Abgelehnt {
    constructor(readonly abbruch: ProjektAbbruch) {}
}

/** Sammelt die Schreibvorgaenge einer Operation und rechnet die Nummern, die die Ablage vergeben wird. */
class Planung {
    private readonly updates: ProjektKnotenUpdate[] = [];
    private readonly neu: ProjektKnotenNeu[] = [];
    private readonly ereignisse: ProjektEreignisNeu[] = [];
    private reserve = false;

    constructor(
        private readonly kopf: ProjektKopfZeile,
        private readonly aufrufer: ProjektAufrufer,
        private readonly modell: string | null,
    ) {}

    get von(): string {
        return this.aufrufer.nutzerId ?? '';
    }

    /** Bedingtes Update auf den Knoten, wie er gelesen wurde. */
    aendere(k: ProjektKnotenZeile, setze: ProjektKnotenFelder): void {
        this.updates.push({ nr: k.nr, erwartet: { status: k.status, ver: k.ver }, setze });
    }

    hatUpdate(nr: number): boolean {
        return this.updates.some((u) => u.nr === nr);
    }

    /** Neuer Knoten; liefert Verweis und die Nummer, die er bekommen wird. */
    knoten(k: Omit<ProjektKnotenNeu, 'vonArt' | 'von'>): { readonly verweis: ProjektNrVerweis; readonly nr: number } {
        const i = this.neu.push({ ...k, vonArt: this.aufrufer.vonArt, von: this.von }) - 1;
        return { verweis: { neu: i }, nr: this.kopf.knotenNr + 1 + i };
    }

    /** Ereignis mit der Herkunft des Aufrufers; liefert seine kuenftige Nummer. */
    ereignis(e: Omit<ProjektEreignisNeu, 'vonArt' | 'von'>): number {
        const i = this.ereignisse.push({ ...e, vonArt: this.aufrufer.vonArt, von: this.von, modell: this.modell }) - 1;
        return this.kopf.ereignisNr + 1 + i;
    }

    /** Pflicht-Op: die neuen Knoten duerfen in die Reserve ueber der Knotengrenze (IProjektStore). */
    nutztReserve(): void {
        this.reserve = true;
    }

    fertig(wert: ProjektSchreibDaten): ProjektAenderung<ProjektSchreibDaten> {
        return { wert, knoten: this.updates, neu: this.neu, ereignisse: this.ereignisse, ...(this.reserve ? { reserve: true } : {}) };
    }
}

export class ProjektUebergaenge {
    /** @param uhr ms seit Epoche (nimmtSeit) — ersetzbar fuer Tests. @param worker nur, wenn ein Worker handelt. */
    constructor(
        private readonly aufrufer: ProjektAufrufer,
        private readonly uhr: () => number = () => Date.now(),
        private readonly worker?: ProjektWorkerHerkunft,
    ) {}

    /** Anfrage pruefen und die `plane`-Funktion bauen — ohne die DB zu beruehren. */
    vorbereite(anfrage: Readonly<Record<string, unknown>>): ProjektVorbereitung {
        const op = anfrage.op;
        if (typeof op !== 'string' || !PROJEKT_OPS.includes(op)) return { ok: false, fehler: 'ungueltig', grund: 'op' };
        const felder = ProjektUebergaenge.felder(op as ProjektOp, anfrage, this.worker?.recherche === true);
        if (typeof felder === 'string') return { ok: false, fehler: 'ungueltig', grund: felder };
        const plane: ProjektPlane = async (leser) => {
            try {
                return await this.plane(op as ProjektOp, felder, leser);
            } catch (e) {
                if (e instanceof Abgelehnt) return e.abbruch;
                throw e;
            }
        };
        return { ok: true, op: op as ProjektOp, plane };
    }

    /** Vorbereiten, in einer Transaktion schreiben, Ergebnis abbilden. */
    async fuehreAus(
        store: IProjektStore,
        pid: string,
        anfrage: Readonly<Record<string, unknown>>,
    ): Promise<ProjektErgebnis<ProjektSchreibDaten>> {
        const v = this.vorbereite(anfrage);
        if (!v.ok) return v;
        return ProjektUebergaenge.ergebnis(await store.aendere(pid, v.plane));
    }

    /** Ergebnis der Ablage → Ergebnis des Dienstes; `aktuell` nur als {knoten, ver, status}. */
    static ergebnis(r: ProjektAendernErgebnis<ProjektSchreibDaten>): ProjektErgebnis<ProjektSchreibDaten> {
        if (r.ok) return { ok: true, daten: r.wert };
        if ('konflikt' in r)
            return { ok: false, fehler: 'konflikt', ...(r.aktuell ? { aktuell: ProjektUebergaenge.aktuell(r.aktuell) } : {}) };
        if ('abbruch' in r) {
            const aktuell = ProjektUebergaenge.aktuellAus(r.aktuell);
            return {
                ok: false,
                fehler: r.fehler as ProjektFehler,
                ...(r.grund ? { grund: r.grund } : {}),
                ...(aktuell ? { aktuell } : {}),
            };
        }
        // Der Kopf fehlt: das Projekt wurde eben geloescht.
        return { ok: false, fehler: 'kein_projekt' };
    }

    /** Der Stand eines Knotens fuer `konflikt` — nur diese drei Felder. */
    static aktuell(k: Pick<ProjektKnotenZeile, 'nr' | 'ver' | 'status'>): ProjektKonfliktAktuell {
        return { knoten: k.nr, ver: k.ver, status: k.status };
    }

    private static aktuellAus(wert: unknown): ProjektKonfliktAktuell | null {
        if (typeof wert !== 'object' || wert === null) return null;
        const a = wert as Record<string, unknown>;
        if (!Number.isInteger(a.knoten) || !Number.isInteger(a.ver) || typeof a.status !== 'string') return null;
        return { knoten: a.knoten as number, ver: a.ver as number, status: a.status };
    }

    // ------------------------------------------------------------------ Planen je Operation

    private async plane(op: ProjektOp, f: Felder, leser: ProjektTxLeser): Promise<ProjektAenderung<ProjektSchreibDaten>> {
        const p = new Planung(leser.kopf, this.aufrufer, this.worker?.modell ?? null);
        switch (op) {
            case 'anlegen':
                return this.anlegen(p, f, leser);
            case 'einwerfen':
                return this.einwerfen(p, f, leser);
            case 'aendern':
                return this.aendern(p, f, leser);
            case 'eingang_uebernehmen':
                return this.eingangUebernehmen(p, f, leser);
            case 'pruefen':
                return this.pruefen(p, f, leser);
            case 'fertig':
                return this.fertig(p, f, leser);
            case 'zuruecksetzen':
                return this.zuruecksetzen(p, f, leser);
            case 'zurueckweisen':
                return this.zurueckweisen(p, f, leser);
            case 'freigeben':
                return f.worker ? this.zuweisen(p, f, f.worker, leser) : this.wechsel(op, p, f, leser);
            default:
                return this.wechsel(op, p, f, leser);
        }
    }

    private async anlegen(p: Planung, f: Felder, leser: ProjektTxLeser): Promise<ProjektAenderung<ProjektSchreibDaten>> {
        const ort = f.eltern === undefined ? null : await ProjektUebergaenge.eltern(leser, f.eltern);
        const eltern = ort?.knoten ?? null;
        const art = f.art!;
        const status = art === 'aufgabe' ? 'entwurf' : 'offen';
        const wartetAuf: ProjektWartetAuf = art === 'frage' ? 'mensch' : '';
        const neu = p.knoten({
            elternNr: eltern?.nr ?? null,
            art,
            titel: f.titel!,
            kurz: f.kurz ?? '',
            text: f.text ?? '',
            status,
            wartetAuf,
        });
        const ereignis = p.ereignis({
            knotenNr: neu.verweis,
            art: 'angelegt',
            statusNach: status,
            knotenVer: 1,
            kurz: kappe(f.titel!, GRENZE_KURZ),
            wartetAuf,
        });
        if (ort) await ProjektUebergaenge.rueckfall(p, leser, ort.knoten, true, ort.vorfahren);
        return p.fertig({ ansicht: 'schreiben', op: 'anlegen', knoten: neu.nr, ver: 1, status, wartetAuf, ereignis });
    }

    private async einwerfen(p: Planung, f: Felder, leser: ProjektTxLeser): Promise<ProjektAenderung<ProjektSchreibDaten>> {
        // Gezaehlt unter der Kopfsperre: zwei Einwuerfe zugleich koennen die Grenze nicht gemeinsam ueberschreiten.
        if ((await leser.offeneEingaenge()) >= MAX_OFFENE_EINGAENGE_JE_PROJEKT) {
            throw new Abgelehnt(abbruch('ungueltig', 'zu_viele_eingaenge'));
        }
        const neu = p.knoten({
            elternNr: null,
            art: 'eingang',
            titel: f.titel!,
            kurz: f.kurz ?? '',
            text: f.text ?? '',
            status: 'neu',
            wartetAuf: 'mensch',
        });
        const ereignis = p.ereignis({
            knotenNr: neu.verweis,
            art: 'eingang',
            statusNach: 'neu',
            knotenVer: 1,
            kurz: kappe(f.titel!, GRENZE_KURZ),
            wartetAuf: 'mensch',
        });
        return p.fertig({ ansicht: 'schreiben', op: 'einwerfen', knoten: neu.nr, ver: 1, status: 'neu', wartetAuf: 'mensch', ereignis });
    }

    private async aendern(p: Planung, f: Felder, leser: ProjektTxLeser): Promise<ProjektAenderung<ProjektSchreibDaten>> {
        const k = await ProjektUebergaenge.knoten(leser, f.knoten!, f.ver);
        if (ABGESCHLOSSEN.has(k.status)) throw new Abgelehnt(abbruch('konflikt', 'status', k));
        // Auch der Halter nicht: sonst baute er eine Version, die niemand freigegeben hat.
        if (k.art === 'aufgabe' && INHALT_GESPERRT.has(k.status)) throw new Abgelehnt(abbruch('konflikt', 'gesperrt', k));
        const ver = k.ver + 1;
        const faellt = k.art === 'aufgabe' && RUECKFALL_STATUS.has(k.status);
        const status = faellt ? 'pruefung' : k.status;
        const wartetAuf = (faellt ? 'worker' : k.wartetAuf) as ProjektWartetAuf;
        const inhalt: ProjektKnotenFelder = {
            ...(f.titel !== undefined ? { titel: f.titel } : {}),
            ...(f.kurz !== undefined ? { kurz: f.kurz } : {}),
            ...(f.text !== undefined ? { text: f.text } : {}),
        };
        p.aendere(k, { ...inhalt, ver, ...(faellt ? { status, wartetAuf, freigabeVer: null, freigabeVon: null } : {}) });
        const ereignis = p.ereignis({
            knotenNr: k.nr,
            art: 'geaendert',
            statusVon: k.status,
            knotenVer: ver,
            kurz: Object.keys(inhalt).join(', '),
            wartetAuf,
        });
        if (faellt) {
            p.ereignis({
                knotenNr: k.nr,
                art: 'rueckfall',
                statusVon: k.status,
                statusNach: status,
                knotenVer: ver,
                kurz: 'geaendert',
                wartetAuf,
            });
        }
        await ProjektUebergaenge.rueckfall(p, leser, k, false);
        return p.fertig({ ansicht: 'schreiben', op: 'aendern', knoten: k.nr, ver, status, wartetAuf, ereignis });
    }

    private async eingangUebernehmen(p: Planung, f: Felder, leser: ProjektTxLeser): Promise<ProjektAenderung<ProjektSchreibDaten>> {
        const [e] = await leser.knoten([f.knoten!], true);
        if (!e) throw new Abgelehnt(abbruch('nicht_gefunden', 'knoten'));
        if (e.art !== 'eingang') throw new Abgelehnt(abbruch('ungueltig', `art_${e.art}`));
        ProjektUebergaenge.pruefeStand(e, f.ver, 'neu');
        const ort = f.eltern === undefined ? null : await ProjektUebergaenge.eltern(leser, f.eltern);
        const eltern = ort?.knoten ?? null;
        const als = f.als!;
        const status = als === 'aufgabe' ? 'entwurf' : 'offen';
        const wartetAuf: ProjektWartetAuf = als === 'frage' ? 'mensch' : '';
        const neu = p.knoten({
            elternNr: eltern?.nr ?? null,
            art: als,
            titel: e.titel,
            kurz: e.kurz,
            text: e.text ?? '',
            status,
            wartetAuf,
        });
        const ereignis = p.ereignis({
            knotenNr: neu.verweis,
            art: 'angelegt',
            statusNach: status,
            knotenVer: 1,
            kurz: kappe(`aus Eingang K${e.nr}: ${e.titel}`, GRENZE_KURZ),
            wartetAuf,
        });
        p.aendere(e, { status: 'uebernommen', wartetAuf: '' });
        p.ereignis({
            knotenNr: e.nr,
            art: 'eingang',
            statusVon: 'neu',
            statusNach: 'uebernommen',
            knotenVer: e.ver,
            kurz: `als K${neu.nr}`,
            wartetAuf: '',
        });
        if (ort) await ProjektUebergaenge.rueckfall(p, leser, ort.knoten, true, ort.vorfahren);
        return p.fertig({ ansicht: 'schreiben', op: 'eingang_uebernehmen', knoten: neu.nr, ver: 1, status, wartetAuf, ereignis });
    }

    private async pruefen(p: Planung, f: Felder, leser: ProjektTxLeser): Promise<ProjektAenderung<ProjektSchreibDaten>> {
        const k = await ProjektUebergaenge.aufgabe(leser, f.knoten!, f.ver, 'pruefung');
        const befund = { kurz: zeile(f.befund ?? '', GRENZE_KURZ), text: f.befund ?? null };
        if (f.ergebnis === 'bereit') {
            if (f.fragen.length > 0) throw new Abgelehnt(abbruch('ungueltig', 'fragen_bei_bereit'));
            if ((await leser.offeneKindFragen(k.nr)).length > 0) throw new Abgelehnt(abbruch('konflikt', 'offene_fragen', k));
            p.aendere(k, { status: 'bereit', wartetAuf: 'mensch', geprueftVer: k.ver, ...ProjektUebergaenge.bedarf(f) });
            const ereignis = p.ereignis({
                knotenNr: k.nr,
                art: 'geprueft_bereit',
                statusVon: k.status,
                statusNach: 'bereit',
                knotenVer: k.ver,
                ...befund,
                wartetAuf: 'mensch',
            });
            return p.fertig({
                ansicht: 'schreiben',
                op: 'pruefen',
                knoten: k.nr,
                ver: k.ver,
                status: 'bereit',
                wartetAuf: 'mensch',
                ereignis,
            });
        }
        if (f.fragen.length === 0 && (await leser.offeneKindFragen(k.nr)).length === 0) {
            throw new Abgelehnt(abbruch('ungueltig', 'keine_fragen'));
        }
        return this.rueckfrage(p, leser, k, 'pruefen', 'geprueft_fragen', befund, f.fragen);
    }

    private async fertig(p: Planung, f: Felder, leser: ProjektTxLeser): Promise<ProjektAenderung<ProjektSchreibDaten>> {
        const k = await ProjektUebergaenge.aufgabe(leser, f.knoten!, f.ver, 'in_arbeit');
        this.pruefeHalter(k);
        const befund = { kurz: zeile(f.befund ?? '', GRENZE_KURZ), text: f.befund ?? null };
        const losgelassen = { nimmtVon: null, nimmtSeit: null };
        if (f.ergebnis === 'erledigt') {
            if (f.fragen.length > 0) throw new Abgelehnt(abbruch('ungueltig', 'fragen_bei_erledigt'));
            ProjektUebergaenge.pruefeFreigabe(k);
            p.aendere(k, { status: 'abnahme', wartetAuf: 'mensch', ...losgelassen });
            const ereignis = p.ereignis({
                knotenNr: k.nr,
                art: 'gebaut',
                statusVon: k.status,
                statusNach: 'abnahme',
                knotenVer: k.ver,
                ...befund,
                versionen: f.versionen.length > 0 ? JSON.stringify(f.versionen) : null,
                wartetAuf: 'mensch',
            });
            return p.fertig({
                ansicht: 'schreiben',
                op: 'fertig',
                knoten: k.nr,
                ver: k.ver,
                status: 'abnahme',
                wartetAuf: 'mensch',
                ereignis,
            });
        }
        if (f.ergebnis === 'gescheitert') {
            const frage: NeueFrage = { titel: zeile(`Gescheitert: ${k.titel}`, GRENZE_TITEL), kurz: befund.kurz, text: f.befund ?? '' };
            return this.rueckfrage(p, leser, k, 'fertig', 'gescheitert', befund, [frage, ...f.fragen], losgelassen);
        }
        if (f.fragen.length === 0 && (await leser.offeneKindFragen(k.nr)).length === 0) {
            throw new Abgelehnt(abbruch('ungueltig', 'keine_fragen'));
        }
        return this.rueckfrage(p, leser, k, 'fertig', 'geprueft_fragen', befund, f.fragen, losgelassen);
    }

    /**
     * Aufgabe → rueckfrage (wartet mensch) mit den Fragen des Workers als Kinder; kein Rueckfall (eigene Fragen). Die
     * Pflicht-Ops, die hierher fuehren, duerfen in die Reserve ueber der Knotengrenze.
     */
    private async rueckfrage(
        p: Planung,
        leser: ProjektTxLeser,
        k: ProjektKnotenZeile,
        op: ProjektOp,
        art: string,
        befund: { kurz: string; text: string | null },
        fragen: readonly NeueFrage[],
        zusatz: ProjektKnotenFelder = {},
    ): Promise<ProjektAenderung<ProjektSchreibDaten>> {
        // Die Reserve ist fuer Fragen an den Menschen; Recherche darf sie nicht aufbrauchen.
        if (fragen.length === 0 || fragen.some((x) => !x.recherche)) p.nutztReserve();
        // Nur Recherche offen: dann wartet die Aufgabe auf einen Worker, nicht auf den Menschen.
        const anMensch = fragen.some((x) => !x.recherche) || (await leser.offeneKindFragen(k.nr)).some((x) => x.wartetAuf === 'mensch');
        const wartetAuf: ProjektWartetAuf = anMensch ? 'mensch' : 'worker';
        p.aendere(k, { status: 'rueckfrage', wartetAuf, ...zusatz });
        const ereignis = p.ereignis({
            knotenNr: k.nr,
            art,
            statusVon: k.status,
            statusNach: 'rueckfrage',
            knotenVer: k.ver,
            ...befund,
            wartetAuf,
        });
        const angelegt: number[] = [];
        for (const frage of fragen) {
            const neu = p.knoten({
                elternNr: k.nr,
                art: 'frage',
                titel: frage.titel,
                kurz: frage.kurz,
                text: frage.text,
                status: 'offen',
                wartetAuf: frage.recherche ? 'worker' : 'mensch',
            });
            p.ereignis({
                knotenNr: neu.verweis,
                art: 'angelegt',
                statusNach: 'offen',
                knotenVer: 1,
                kurz: kappe(frage.titel, GRENZE_KURZ),
                wartetAuf: frage.recherche ? 'worker' : 'mensch',
            });
            angelegt.push(neu.nr);
        }
        return p.fertig({
            ansicht: 'schreiben',
            op,
            knoten: k.nr,
            ver: k.ver,
            status: 'rueckfrage',
            wartetAuf,
            ereignis,
            angelegt,
        });
    }

    /**
     * Abnahme → rueckfrage mit einer Kind-Frage aus Kurz- und Langtext des Zurueckweisenden — sonst stuende die Aufgabe in
     * `rueckfrage`, aber in `wartet mensch` fehlte sie (Aufgaben in rueckfrage tragen dort ihre Fragen).
     */
    private async zurueckweisen(p: Planung, f: Felder, leser: ProjektTxLeser): Promise<ProjektAenderung<ProjektSchreibDaten>> {
        const k = await ProjektUebergaenge.aufgabe(leser, f.knoten!, f.ver, 'abnahme');
        const kurz = f.kurz ?? zeile(f.text ?? '', GRENZE_KURZ);
        const frage: NeueFrage = { titel: zeile(`Zurueckgewiesen: ${k.titel}`, GRENZE_TITEL), kurz, text: f.text ?? '' };
        return this.rueckfrage(p, leser, k, 'zurueckweisen', 'zurueckgewiesen', { kurz: f.kurz ?? '', text: f.text ?? null }, [frage]);
    }

    private async zuruecksetzen(p: Planung, f: Felder, leser: ProjektTxLeser): Promise<ProjektAenderung<ProjektSchreibDaten>> {
        const [v] = await leser.knoten([f.knoten!]);
        if (v?.status === 'vergleich') return this.vergleichAbbrechen(p, v, leser);
        const k = await ProjektUebergaenge.aufgabe(leser, f.knoten!, undefined, 'in_arbeit');
        const status = k.freigabeVer === k.ver ? 'freigegeben' : 'pruefung';
        p.aendere(k, {
            status,
            wartetAuf: 'worker',
            nimmtVon: null,
            nimmtSeit: null,
            ...(status === 'pruefung' ? { freigabeVer: null, freigabeVon: null } : {}),
        });
        const ereignis = p.ereignis({
            knotenNr: k.nr,
            art: 'rueckfall',
            statusVon: k.status,
            statusNach: status,
            knotenVer: k.ver,
            kurz: 'zurueckgesetzt',
            wartetAuf: 'worker',
        });
        return p.fertig({ ansicht: 'schreiben', op: 'zuruecksetzen', knoten: k.nr, ver: k.ver, status, wartetAuf: 'worker', ereignis });
    }

    /** Die einfachen Statuswechsel: ein Knoten, ein Ereignis, ggf. Rueckfall der Vorfahrin. */
    private async wechsel(op: ProjektOp, p: Planung, f: Felder, leser: ProjektTxLeser): Promise<ProjektAenderung<ProjektSchreibDaten>> {
        const k = await ProjektUebergaenge.knoten(leser, f.knoten!, f.ver);
        const w = this.regelFuer(op, k, f);
        const frei = op === 'freigeben' && !(await ProjektUebergaenge.bleibtSeine(leser, k));
        p.aendere(k, { status: w.nach, wartetAuf: w.wartetAuf, ...(w.setze ?? {}), ...(frei ? { fuer: null } : {}) });
        const ereignis = p.ereignis({
            knotenNr: k.nr,
            art: w.ereignis,
            statusVon: k.status,
            statusNach: w.nach,
            knotenVer: k.ver,
            kurz: w.kurz ?? '',
            text: w.text ?? null,
            wartetAuf: w.wartetAuf,
        });
        if (op === 'abnehmen' || op === 'verwerfen') await ProjektUebergaenge.vergleichWeiter(p, leser, k, op);
        if (w.rueckfall) await ProjektUebergaenge.rueckfall(p, leser, k, false);
        return p.fertig({ ansicht: 'schreiben', op, knoten: k.nr, ver: k.ver, status: w.nach, wartetAuf: w.wartetAuf, ereignis });
    }

    // ------------------------------------------------------------------ Zuweisen und Vergleichen

    /** Freigabe ohne `worker` gilt fuer alle. Nur eine Variante bleibt bei ihrem Worker, solange es ihn gibt und er baut. */
    private static async bleibtSeine(leser: ProjektTxLeser, k: ProjektKnotenZeile): Promise<boolean> {
        if (!k.variante || k.fuer === null) return false;
        return (await leser.alleWorker()).some((w) => w.wid === k.fuer && w.rollen.includes('bauen'));
    }

    /**
     * Die Worker (wid), die in einem laufenden Vergleich gegen die Variante antreten, zu der `k` gehoert (sie selbst oder etwas
     * darunter). Sie bekommen daran keine Arbeit, gleich welcher Rolle: jeder Auftrag traegt Inhalte der Variante.
     */
    static async gegner(k: ProjektKnotenZeile, leser: ProjektTxLeser): Promise<Set<string>> {
        const weg = [k, ...(await leser.vorfahren(k.nr))];
        const i = weg.findIndex((x, j) => x.variante && weg[j + 1]?.status === 'vergleich');
        if (i < 0) return new Set();
        const andere = (await leser.kinder(weg[i + 1].nr)).filter((g) => g.variante && g.nr !== weg[i].nr && g.status !== 'verworfen');
        return new Set(andere.flatMap((g) => (g.fuer ? [g.fuer] : [])));
    }

    /**
     * Freigabe fuer bestimmte Worker. Einer: die Aufgabe selbst gehoert ihm. Mehrere: die Aufgabe steht in `vergleich`, und je
     * Worker entsteht darunter eine Variante mit demselben Text, schon freigegeben. Stufe und Faehigkeiten gelten dann nicht:
     * der Mensch hat ausgesucht.
     */
    private async zuweisen(
        p: Planung,
        f: Felder,
        namen: readonly string[],
        leser: ProjektTxLeser,
    ): Promise<ProjektAenderung<ProjektSchreibDaten>> {
        const k = await ProjektUebergaenge.aufgabe(leser, f.knoten!, f.ver, 'bereit');
        if (k.geprueftVer !== k.ver) throw new Abgelehnt(abbruch('konflikt', 'nicht_geprueft', k));
        const alle = await leser.alleWorker();
        const worker = namen.map((name) => {
            const treffer = alle.filter((w) => w.wid === name || w.name.toLowerCase() === name.toLowerCase());
            if (treffer.length !== 1) throw new Abgelehnt(abbruch('ungueltig', treffer.length ? 'worker_mehrdeutig' : 'worker_unbekannt'));
            if (!treffer[0].rollen.includes('bauen')) throw new Abgelehnt(abbruch('ungueltig', 'worker_baut_nicht'));
            return treffer[0];
        });
        if (new Set(worker.map((w) => w.wid)).size !== worker.length) throw new Abgelehnt(abbruch('ungueltig', 'worker_doppelt'));
        const gegner = await ProjektUebergaenge.gegner(k, leser);
        if (worker.some((w) => gegner.has(w.wid))) throw new Abgelehnt(abbruch('ungueltig', 'worker_im_vergleich'));
        const freigabe = { freigabeVer: k.ver, freigabeVon: this.aufrufer.nutzerId ?? '', ...ProjektUebergaenge.bedarf(f) };
        const einer = worker.length === 1;
        const status = einer ? 'freigegeben' : 'vergleich';
        const wartetAuf: ProjektWartetAuf = einer ? 'worker' : '';
        p.aendere(k, { status, wartetAuf, ...freigabe, fuer: einer ? worker[0].wid : null });
        const ereignis = p.ereignis({
            knotenNr: k.nr,
            art: 'freigegeben',
            statusVon: k.status,
            statusNach: status,
            knotenVer: k.ver,
            // Ohne Namen: den Verlauf lesen auch Besucher.
            kurz: einer ? 'zugewiesen' : `Vergleich mit ${worker.length} Varianten`,
            wartetAuf,
        });
        const daten = { ansicht: 'schreiben', op: 'freigeben', knoten: k.nr, ver: k.ver, status, wartetAuf, ereignis } as const;
        if (einer) return p.fertig(daten);

        const { vorfahren } = await ProjektUebergaenge.eltern(leser, k.nr);
        // Ein Vergleich im Vergleich haette zwei Entscheidungen fuer ein Ergebnis.
        if ([k, ...vorfahren].some((v) => v.variante && !ABGESCHLOSSEN.has(v.status)))
            throw new Abgelehnt(abbruch('ungueltig', 'vergleich_im_vergleich'));
        const [voll] = await leser.knoten([k.nr], true);
        const angelegt = worker.map((w, i) => {
            const neu = p.knoten({
                elternNr: k.nr,
                art: 'aufgabe',
                titel: zeile(`${String.fromCharCode(65 + i)}: ${k.titel}`, GRENZE_TITEL),
                kurz: k.kurz,
                text: voll.text ?? '',
                status: 'freigegeben',
                wartetAuf: 'worker',
                geprueftVer: 1,
                freigabeVer: 1,
                freigabeVon: this.aufrufer.nutzerId ?? '',
                stufe: f.stufe ?? k.stufe,
                braucht: f.braucht === undefined ? k.braucht : f.braucht,
                fuer: w.wid,
                variante: true,
            });
            p.ereignis({
                knotenNr: neu.verweis,
                art: 'freigegeben',
                statusNach: 'freigegeben',
                knotenVer: 1,
                kurz: 'Variante',
                wartetAuf: 'worker',
            });
            return neu.nr;
        });
        return p.fertig({ ...daten, angelegt });
    }

    /** `zuruecksetzen` an einem Vergleich: alle Varianten weg, die Aufgabe wartet wieder auf die Freigabe. */
    private async vergleichAbbrechen(
        p: Planung,
        k: ProjektKnotenZeile,
        leser: ProjektTxLeser,
    ): Promise<ProjektAenderung<ProjektSchreibDaten>> {
        await ProjektUebergaenge.verwirfVarianten(p, leser, await ProjektUebergaenge.varianten(leser, k.nr), 'Vergleich abgebrochen');
        const ereignis = ProjektUebergaenge.vergleichZurueck(p, k, 'Vergleich abgebrochen');
        return p.fertig({
            ansicht: 'schreiben',
            op: 'zuruecksetzen',
            knoten: k.nr,
            ver: k.ver,
            status: 'bereit',
            wartetAuf: 'mensch',
            ereignis,
        });
    }

    private static vergleichZurueck(p: Planung, k: ProjektKnotenZeile, kurz: string): number {
        p.aendere(k, { status: 'bereit', wartetAuf: 'mensch', freigabeVer: null, freigabeVon: null });
        return p.ereignis({
            knotenNr: k.nr,
            art: 'rueckfall',
            statusVon: k.status,
            statusNach: 'bereit',
            knotenVer: k.ver,
            kurz,
            wartetAuf: 'mensch',
        });
    }

    /**
     * Folgen fuer den Vergleich: eine abgenommene Variante erledigt die Aufgabe und verwirft die anderen; ist die letzte
     * verworfen, wartet die Aufgabe wieder auf die Freigabe; ein verworfener Vergleich nimmt seine Varianten mit.
     */
    private static async vergleichWeiter(
        p: Planung,
        leser: ProjektTxLeser,
        k: ProjektKnotenZeile,
        op: 'abnehmen' | 'verwerfen',
    ): Promise<void> {
        if (k.status === 'vergleich') {
            const varianten = await ProjektUebergaenge.varianten(leser, k.nr);
            // Wie bei jeder Aufgabe in Arbeit: erst zuruecksetzen, das darf nicht jeder.
            if (varianten.some((v) => v.status === 'in_arbeit')) throw new Abgelehnt(abbruch('konflikt', 'variante_in_arbeit', k));
            return ProjektUebergaenge.verwirfVarianten(p, leser, varianten, 'Vergleich verworfen');
        }
        const [aufgabe] = k.variante && k.elternNr !== null ? await leser.knoten([k.elternNr]) : [];
        if (aufgabe?.status !== 'vergleich') return;
        const andere = (await ProjektUebergaenge.varianten(leser, aufgabe.nr)).filter((v) => v.nr !== k.nr);
        if (op === 'verwerfen') {
            ProjektUebergaenge.verwirf(p, await ProjektUebergaenge.offenUnter(leser, k.nr), 'Variante verworfen');
            if (andere.length === 0) ProjektUebergaenge.vergleichZurueck(p, aufgabe, 'keine Variante uebrig');
            return;
        }
        await ProjektUebergaenge.verwirfVarianten(p, leser, andere, `K${k.nr} gewaehlt`);
        p.aendere(aufgabe, { status: 'erledigt', wartetAuf: '' });
        p.ereignis({
            knotenNr: aufgabe.nr,
            art: 'abgenommen',
            statusVon: aufgabe.status,
            statusNach: 'erledigt',
            knotenVer: aufgabe.ver,
            kurz: `K${k.nr} gewaehlt`,
            wartetAuf: '',
        });
    }

    /** Die noch lebenden Varianten eines Vergleichs. */
    private static async varianten(leser: ProjektTxLeser, nr: number): Promise<ProjektKnotenZeile[]> {
        return (await leser.kinder(nr)).filter((v) => v.variante && !ABGESCHLOSSEN.has(v.status));
    }

    /** Auch mitten im Bauen: der Halter verliert sein Stueck. Was unter einer Variante noch offen ist, geht mit. */
    private static async verwirfVarianten(
        p: Planung,
        leser: ProjektTxLeser,
        varianten: readonly ProjektKnotenZeile[],
        kurz: string,
    ): Promise<void> {
        for (const v of varianten) ProjektUebergaenge.verwirf(p, [v, ...(await ProjektUebergaenge.offenUnter(leser, v.nr))], kurz);
    }

    /** Offene Aufgaben und Fragen im ganzen Zweig unter `nr`: braucht niemand mehr, wenn die Variante wegfaellt. */
    private static async offenUnter(leser: ProjektTxLeser, nr: number): Promise<ProjektKnotenZeile[]> {
        const aus: ProjektKnotenZeile[] = [];
        for (const k of await leser.kinder(nr)) {
            if (k.art === 'aufgabe' ? !ABGESCHLOSSEN.has(k.status) : k.art === 'frage' && k.status === 'offen') aus.push(k);
            aus.push(...(await ProjektUebergaenge.offenUnter(leser, k.nr)));
        }
        return aus;
    }

    private static verwirf(p: Planung, knoten: readonly ProjektKnotenZeile[], kurz: string): void {
        for (const x of knoten) {
            p.aendere(x, { status: 'verworfen', wartetAuf: '', nimmtVon: null, nimmtSeit: null });
            p.ereignis({
                knotenNr: x.nr,
                art: 'verworfen',
                statusVon: x.status,
                statusNach: 'verworfen',
                knotenVer: x.ver,
                kurz,
                wartetAuf: '',
            });
        }
    }

    /** Der Uebergang einer einfachen Op fuer diesen Knoten — oder Ablehnung. */
    private regelFuer(
        op: ProjektOp,
        k: ProjektKnotenZeile,
        f: Felder,
    ): {
        nach: string;
        wartetAuf: ProjektWartetAuf;
        ereignis: string;
        rueckfall: boolean;
        kurz?: string;
        text?: string | null;
        setze?: ProjektKnotenFelder;
    } {
        const art = k.art as ProjektKnotenArt;
        const brauche = (arten: readonly string[], status: readonly string[]): void => {
            if (!arten.includes(art)) throw new Abgelehnt(abbruch('ungueltig', `art_${art}`));
            if (!status.includes(k.status)) throw new Abgelehnt(abbruch('konflikt', 'status', k));
        };
        switch (op) {
            case 'vorlegen':
                brauche(['aufgabe'], ['entwurf']);
                return { nach: 'pruefung', wartetAuf: 'worker', ereignis: 'vorgelegt', rueckfall: false };
            case 'antworten':
                brauche(['frage'], ['offen']);
                return {
                    nach: 'beantwortet',
                    wartetAuf: '',
                    ereignis: 'beantwortet',
                    rueckfall: true,
                    kurz: f.kurz ?? zeile(f.text!, GRENZE_KURZ),
                    text: f.text,
                };
            case 'verwerfen': {
                const geht = VERWERFBAR[art];
                if (!geht) throw new Abgelehnt(abbruch('ungueltig', `art_${art}`));
                if (!geht(k.status)) throw new Abgelehnt(abbruch('konflikt', 'status', k));
                return { nach: 'verworfen', wartetAuf: '', ereignis: 'verworfen', rueckfall: true };
            }
            case 'erledigen':
                brauche(['bereich', 'entscheidung'], ['offen']);
                return { nach: 'erledigt', wartetAuf: '', ereignis: 'erledigt', rueckfall: true };
            case 'freigeben':
                brauche(['aufgabe'], ['bereit']);
                if (k.geprueftVer !== k.ver) throw new Abgelehnt(abbruch('konflikt', 'nicht_geprueft', k));
                return {
                    nach: 'freigegeben',
                    wartetAuf: 'worker',
                    ereignis: 'freigegeben',
                    rueckfall: false,
                    setze: { freigabeVer: k.ver, freigabeVon: this.aufrufer.nutzerId ?? '', ...ProjektUebergaenge.bedarf(f) },
                };
            case 'uebernehmen':
                brauche(['aufgabe'], ['freigegeben']);
                if (k.freigabeVer !== k.ver) throw new Abgelehnt(abbruch('konflikt', 'freigabe_veraltet', k));
                if (this.aufrufer.nutzerId === null) throw new Abgelehnt(abbruch('keine_rechte', 'anonym'));
                return {
                    nach: 'in_arbeit',
                    wartetAuf: '',
                    ereignis: 'uebernommen',
                    rueckfall: false,
                    setze: {
                        nimmtVon: this.aufrufer.nutzerId,
                        nimmtSeit: this.uhr(),
                        // Wer eine frei gewordene Variante baut, tritt ab jetzt im Vergleich an.
                        ...(k.variante && k.fuer === null && this.aufrufer.nutzerId.startsWith('worker:')
                            ? { fuer: this.aufrufer.nutzerId.slice('worker:'.length) }
                            : {}),
                    },
                };
            case 'abnehmen':
                brauche(['aufgabe'], ['abnahme']);
                ProjektUebergaenge.pruefeFreigabe(k);
                return { nach: 'erledigt', wartetAuf: '', ereignis: 'abgenommen', rueckfall: false, kurz: f.kurz };
            default:
                throw new Abgelehnt(abbruch('ungueltig', 'op'));
        }
    }

    /** Was die Aufgabe von einem Worker verlangt, soweit die Anfrage es sagt; sonst bleibt es, wie es war. */
    private static bedarf(f: Felder): ProjektKnotenFelder {
        return { ...(f.stufe !== undefined ? { stufe: f.stufe } : {}), ...(f.braucht !== undefined ? { braucht: f.braucht } : {}) };
    }

    /** Gebaut und abgenommen wird nur die freigegebene Version (zweite Sperre neben INHALT_GESPERRT). */
    private static pruefeFreigabe(k: ProjektKnotenZeile): void {
        if (k.freigabeVer !== k.ver) throw new Abgelehnt(abbruch('konflikt', 'freigabe_veraltet', k));
    }

    /** In `in_arbeit` handelt nur der Halter (anonym nie). */
    private pruefeHalter(k: ProjektKnotenZeile): void {
        const ich = this.aufrufer.nutzerId;
        if (ich === null || k.nimmtVon !== ich) throw new Abgelehnt(abbruch('keine_rechte', 'nicht_halter'));
    }

    // ------------------------------------------------------------------ Lesen in der Transaktion

    /** Knoten lesen; mit `ver` muss sie stimmen. */
    private static async knoten(leser: ProjektTxLeser, nr: number, ver: number | undefined): Promise<ProjektKnotenZeile> {
        const [k] = await leser.knoten([nr]);
        if (!k) throw new Abgelehnt(abbruch('nicht_gefunden', 'knoten'));
        if (ver !== undefined && k.ver !== ver) throw new Abgelehnt(abbruch('konflikt', 'ver', k));
        return k;
    }

    /** Eine Aufgabe in einem bestimmten Status. */
    private static async aufgabe(leser: ProjektTxLeser, nr: number, ver: number | undefined, status: string): Promise<ProjektKnotenZeile> {
        const k = await ProjektUebergaenge.knoten(leser, nr, ver);
        if (k.art !== 'aufgabe') throw new Abgelehnt(abbruch('ungueltig', `art_${k.art}`));
        ProjektUebergaenge.pruefeStand(k, ver, status);
        return k;
    }

    private static pruefeStand(k: ProjektKnotenZeile, ver: number | undefined, status: string): void {
        if (ver !== undefined && k.ver !== ver) throw new Abgelehnt(abbruch('konflikt', 'ver', k));
        if (k.status !== status) throw new Abgelehnt(abbruch('konflikt', 'status', k));
    }

    /**
     * Der Elternknoten eines neuen Knotens samt Vorfahren (fuer Tiefe und Rueckfall): muss es geben, ein Eingang hat keine
     * Kinder, und seine Tiefe (oberste Ebene = 1) muss unter MAX_TIEFE_KNOTEN liegen.
     */
    private static async eltern(
        leser: ProjektTxLeser,
        nr: number,
    ): Promise<{ readonly knoten: ProjektKnotenZeile; readonly vorfahren: readonly ProjektKnotenZeile[] }> {
        const [k] = await leser.knoten([nr]);
        if (!k) throw new Abgelehnt(abbruch('nicht_gefunden', 'eltern'));
        if (k.art === 'eingang') throw new Abgelehnt(abbruch('ungueltig', 'eltern_eingang'));
        const vorfahren = k.elternNr === null ? [] : await leser.vorfahren(k.nr);
        if (vorfahren.length + 1 >= MAX_TIEFE_KNOTEN) throw new Abgelehnt(abbruch('ungueltig', 'zu_tief'));
        return { knoten: k, vorfahren };
    }

    /**
     * Rueckfall der naechsten Aufgaben-Vorfahrin: `ab` selbst (mitSelbst) oder ihre Vorfahren, die erste Aufgabe zaehlt.
     * Steht sie in rueckfrage/bereit/freigegeben/abnahme → pruefung, wartet worker, Freigabe verfaellt. `vorfahren` = die
     * schon gelesenen Vorfahren von `ab` (sonst liest sie der Rueckfall selbst).
     */
    private static async rueckfall(
        p: Planung,
        leser: ProjektTxLeser,
        ab: ProjektKnotenZeile,
        mitSelbst: boolean,
        vorfahren?: readonly ProjektKnotenZeile[],
    ): Promise<void> {
        let aufgabe: ProjektKnotenZeile | undefined = mitSelbst && ab.art === 'aufgabe' ? ab : undefined;
        if (!aufgabe && ab.elternNr !== null) aufgabe = (vorfahren ?? (await leser.vorfahren(ab.nr))).find((v) => v.art === 'aufgabe');
        if (!aufgabe || !RUECKFALL_STATUS.has(aufgabe.status) || p.hatUpdate(aufgabe.nr)) return;
        p.aendere(aufgabe, { status: 'pruefung', wartetAuf: 'worker', freigabeVer: null, freigabeVon: null });
        p.ereignis({
            knotenNr: aufgabe.nr,
            art: 'rueckfall',
            statusVon: aufgabe.status,
            statusNach: 'pruefung',
            knotenVer: aufgabe.ver,
            kurz: 'Aenderung im Zweig',
            wartetAuf: 'worker',
        });
    }

    // ------------------------------------------------------------------ Anfrage pruefen

    /** Die gepruefte Anfrage einer Op oder der Grund, warum sie ungueltig ist. */
    private static felder(op: ProjektOp, a: Readonly<Record<string, unknown>>, recherche: boolean): Felder | string {
        const pflicht = PFLICHT[op];
        const zahl = (name: string): number | undefined | null => {
            const w = a[name];
            if (w === undefined || w === null) return undefined;
            return typeof w === 'number' && Number.isSafeInteger(w) && w > 0 ? w : null;
        };
        const text = (name: string, grenze: number): string | undefined | null => {
            const w = a[name];
            if (w === undefined || w === null) return undefined;
            return typeof w === 'string' ? (name === 'titel' || name === 'kurz' ? zeile(w, grenze) : langer(w, grenze)) : null;
        };
        const wahl = <T extends string>(name: string, werte: readonly T[]): T | undefined | null => {
            const w = a[name];
            if (w === undefined || w === null) return undefined;
            return typeof w === 'string' && (werte as readonly string[]).includes(w) ? (w as T) : null;
        };

        const knoten = zahl('knoten');
        const ver = zahl('ver');
        const eltern = op === 'anlegen' || op === 'eingang_uebernehmen' ? zahl('eltern') : undefined;
        const titel = text('titel', GRENZE_TITEL);
        const kurz = text('kurz', GRENZE_KURZ);
        const langtext = text('text', GRENZE_TEXT);
        const befund = text('befund', GRENZE_TEXT);
        const art = op === 'anlegen' ? wahl('art', ANLEGBARE_ARTEN as readonly ProjektKnotenArt[]) : undefined;
        const als = op === 'eingang_uebernehmen' ? wahl('als', ['frage', 'aufgabe'] as const) : undefined;
        const ergebnis =
            op === 'pruefen'
                ? wahl('ergebnis', ['bereit', 'fragen'])
                : op === 'fertig'
                  ? wahl('ergebnis', ['erledigt', 'fragen', 'gescheitert'])
                  : undefined;
        const fragen = op === 'pruefen' || op === 'fertig' ? ProjektUebergaenge.fragen(a.fragen, recherche && op === 'pruefen') : [];
        const bedarf = op === 'pruefen' || op === 'freigeben';
        const stufe = bedarf ? zahl('stufe') : undefined;
        const braucht = bedarf ? ProjektUebergaenge.braucht(a.braucht) : undefined;
        const versionen = op === 'fertig' ? ProjektUebergaenge.versionen(a.versionen) : [];
        const worker = op === 'freigeben' ? ProjektUebergaenge.worker(a.worker) : undefined;

        const werte = { knoten, ver, eltern, titel, kurz, text: langtext, befund, art, als, ergebnis };
        for (const [name, wert] of Object.entries(werte)) if (wert === null) return name;
        if (fragen === null) return 'fragen';
        if (stufe === null || (stufe !== undefined && !PROJEKT_STUFEN.includes(stufe))) return 'stufe';
        if (braucht === false) return 'braucht';
        if (worker === null) return 'worker';
        if (versionen === null) return 'versionen';
        for (const name of pflicht) if (werte[name] === undefined) return name;
        // Ein Titel ist nie leer; ein angelegter Text (Antwort) auch nicht.
        if (typeof titel === 'string' && titel.trim() === '') return 'titel';
        if (op === 'antworten' && (langtext ?? '').trim() === '') return 'text';
        if (op === 'aendern' && titel === undefined && kurz === undefined && langtext === undefined) return 'inhalt';

        return {
            ...(worker ? { worker } : {}),
            knoten: knoten ?? undefined,
            ver: ver ?? undefined,
            eltern: eltern ?? undefined,
            art: art ?? undefined,
            als: als ?? undefined,
            ergebnis: ergebnis ?? undefined,
            titel: titel == null ? undefined : titel.trim(),
            kurz: kurz ?? undefined,
            text: langtext ?? undefined,
            befund: befund ?? undefined,
            stufe,
            braucht,
            fragen,
            versionen,
        };
    }

    /** Fragen des Workers: hoechstens 10, jede mit Titel. Fehlt das Feld → leer; kaputt → null. */
    private static fragen(wert: unknown, recherche: boolean): NeueFrage[] | null {
        if (wert === undefined || wert === null) return [];
        if (!Array.isArray(wert) || wert.length > GRENZE_FRAGEN) return null;
        const fragen: NeueFrage[] = [];
        for (const e of wert) {
            if (typeof e !== 'object' || e === null) return null;
            const r = e as Record<string, unknown>;
            if (typeof r.titel !== 'string' || zeile(r.titel, GRENZE_TITEL) === '') return null;
            if ((r.kurz !== undefined && typeof r.kurz !== 'string') || (r.text !== undefined && typeof r.text !== 'string')) return null;
            fragen.push({
                titel: zeile(r.titel, GRENZE_TITEL),
                kurz: zeile((r.kurz as string | undefined) ?? '', GRENZE_KURZ),
                text: langer((r.text as string | undefined) ?? '', GRENZE_TEXT),
                ...(recherche && r.recherche === true ? { recherche: true } : {}),
            });
        }
        return fragen;
    }

    /** Fuer wen: fehlt → undefined; ein bis MAX_VARIANTEN Namen, sonst null. */
    private static worker(wert: unknown): string[] | undefined | null {
        if (wert === undefined || wert === null) return undefined;
        if (!Array.isArray(wert) || wert.length < 1 || wert.length > MAX_VARIANTEN) return null;
        const namen = wert.map((n) => (typeof n === 'string' ? n.trim() : ''));
        return namen.every((n) => n !== '' && n.length <= GRENZE_KENNUNG) ? namen : null;
    }

    /** Noetige Faehigkeiten: fehlt → undefined, leer → null (keine), Unbekanntes → false. */
    private static braucht(wert: unknown): string | null | undefined | false {
        if (wert === undefined || wert === null) return undefined;
        if (!Array.isArray(wert) || !wert.every((f) => (PROJEKT_FAEHIGKEITEN as readonly unknown[]).includes(f))) return false;
        return PROJEKT_FAEHIGKEITEN.filter((f) => wert.includes(f)).join(',') || null;
    }

    /** Gebaute Versionen: hoechstens 10, je lineageId und versionId (nicht leer, <= 100). */
    private static versionen(wert: unknown): { lineageId: string; versionId: string }[] | null {
        if (wert === undefined || wert === null) return [];
        if (!Array.isArray(wert) || wert.length > GRENZE_VERSIONEN) return null;
        const liste: { lineageId: string; versionId: string }[] = [];
        for (const e of wert) {
            if (typeof e !== 'object' || e === null) return null;
            const r = e as Record<string, unknown>;
            const ok = (w: unknown): w is string => typeof w === 'string' && w.length > 0 && w.length <= GRENZE_KENNUNG;
            if (!ok(r.lineageId) || !ok(r.versionId)) return null;
            liste.push({ lineageId: r.lineageId, versionId: r.versionId });
        }
        return liste;
    }
}

/** Pflichtfelder je Op (die uebrigen sind frei). */
const PFLICHT: Readonly<Record<ProjektOp, readonly ('knoten' | 'ver' | 'titel' | 'text' | 'art' | 'als' | 'ergebnis')[]>> = {
    anlegen: ['art', 'titel'],
    aendern: ['knoten', 'ver'],
    vorlegen: ['knoten', 'ver'],
    antworten: ['knoten', 'ver', 'text'],
    verwerfen: ['knoten', 'ver'],
    erledigen: ['knoten', 'ver'],
    einwerfen: ['titel'],
    eingang_uebernehmen: ['knoten', 'ver', 'als'],
    freigeben: ['knoten', 'ver'],
    pruefen: ['knoten', 'ver', 'ergebnis'],
    uebernehmen: ['knoten', 'ver'],
    fertig: ['knoten', 'ver', 'ergebnis'],
    abnehmen: ['knoten', 'ver'],
    zurueckweisen: ['knoten', 'ver'],
    zuruecksetzen: ['knoten'],
};

/**
 * Titel und Kurzfassungen stehen in den Ansichten je auf einer Zeile: ein Umbruch darin taeuschte einen zweiten Knoten vor,
 * und der Besitzer gaebe etwas anderes frei, als er liest. Umbrueche und Steuerzeichen werden darum zu Leerzeichen.
 */
function zeile(text: string, grenze: number): string {
    return kappe(text.replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim(), grenze);
}

/** Langtext ohne Nullzeichen (Postgres nimmt sie in Textfeldern nicht an). */
function langer(text: string, grenze: number): string {
    return kappe(text.replaceAll('\0', ''), grenze);
}

function kappe(text: string, grenze: number): string {
    return text.length <= grenze ? text : text.slice(0, grenze);
}
