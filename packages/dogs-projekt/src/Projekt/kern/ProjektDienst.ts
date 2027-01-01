// ProjektDienst — der Projekt-Dog auf dem Server (SPEC 2 bis 7): je Kennel-Lauf das Projekt seiner Bindung
// (`IProjektLaufAnbieter` fuer die Andockstelle `projekt`) und die Verwaltung fuer das Plugin `projekt` (`IPluginProjekte`).
//
// - Das Projekt eines Laufs kommt NUR aus der Bindung des laufenden Kennels — oder, im Lauscher-Lauf, aus der Lauf-Option
//   des Melders (`projektVorgabe`, nur mit einer Lauscher-Bindung und weg `lauscher`). Body und Query spielen keine Rolle.
// - Jeder `handle`-Aufruf liest frisch: Bindung, Projekt-Kopf, Einstellung, Kopf des Kennels, Rollen. Nichts bleibt ueber
//   einen Aufruf hinaus im Speicher. Die Tore rechnet ProjektRegeln, den Uebergang ProjektUebergaenge, die Ansichten
//   ProjektAnsichten; hier wird nur der Kontext vollstaendig gefuellt (eingefroren, Kennel in der Hand des Aufrufers,
//   Besucher-Freigabe am Kopf, Einstellung). Wer die Dogs im Kennel geschrieben hat, zaehlt fuer das Schreiben nicht —
//   es schuetzen nur die erteilten Freigaben (ProjektRegeln).
// - Verwaltung: jede Rolle rechnet der Dienst je Aufruf (ProjektRollen); Binden braucht die Projektrolle laut Einstellung
//   UND canMutate am Kopf des Kennels (ohne Super-User-Sonderweg). Projektdaten verschwinden nur ueber `loeschen`.
// - Nach jeder erfolgreichen Aenderung `beiAenderung(pid)` (fuer den Melder): nach dem Commit, nicht abgewartet,
//   Fehler geschluckt. Nach Loesen, Neu-Binden und Loeschen `vergiss(kennel)` (Ergebnis-Cache, Landing-Kopien).
// - Im Verlauf nennen Bindungs-Ereignisse nur die Art, nie die Kennel-ID (jeder Leser sieht den Verlauf).
// - Eine tote exklusive Bindung in einem fremden Projekt blockiert einen Kennel nicht: `binden` entfernt sie und versucht es
//   noch einmal (toteExklusiveLoesen).
// - Die Ansichten bekommen die Rolle des Lesenden (ProjektAnsichten: anonym/leser sehen keine Eingaenge, keine Versionen).
// - Binden (ausser Lauscher) verlangt `base:ProjektDog` in den Dogs der Kopfversion — sonst liest und schreibt der Kennel
//   das Projekt nie, und die Bindung saehe nur gesund aus.

import { randomInt } from 'node:crypto';
import { EXKLUSIVE_ZUGANG_ARTEN, type IProjektStore, type ProjektKopfZeile, type ProjektZugangZeile } from '../ablage/IProjektStore';
import type { IPluginKennels, IProjektLaufAnbieter, PluginKennelKopf, ProjektLaufUmgebung } from '../host';
import type {
    IPluginProjekte,
    IProjektLauf,
    ProjektBindungSicht,
    ProjektBindungsArt,
    ProjektFehler,
    ProjektLauscherZustand,
    ProjektLaufErgebnis,
    ProjektListenEintrag,
    ProjektRolle,
    ProjektSicht,
    ProjektVerwaltungsErgebnis,
} from '../typen';
import { ProjektAnsichten } from './ProjektAnsichten';
import { ProjektEinstellungen } from './ProjektEinstellungen';
import { ProjektRegeln, type ProjektTorKontext } from './ProjektRegeln';
import type { ProjektMelderPruefung } from './ProjektMelder';
import { ProjektRollen, type ProjektNutzerRolle } from './ProjektRollen';
import { ProjektUebergaenge } from './ProjektUebergaenge';
import { ProjektWorkerDienst } from './ProjektWorkerDienst';
import { PROJEKT_LAUSCHER_FILTER, ProjektRang } from './projektTypen';

const PID_ZEICHEN = 'abcdefghijklmnopqrstuvwxyz0123456789';
const PID_LAENGE = 12;
const PID_VERSUCHE = 5;
const GRENZE_TITEL = 120;
/** Hoechstens so viele eigene Projekte je Nutzer. */
const MAX_EIGENE_PROJEKTE = 50;
const BINDUNGSARTEN: readonly ProjektBindungsArt[] = ['voll', 'lesen', 'eingang', 'gemini', 'lauscher'];
/** Aus diesen Bindungen des Besitzers kann ein anderer Nutzer Editor werden (lesen gibt hoechstens leser). */
const EDITOR_ARTEN: ReadonlySet<string> = new Set(['voll', 'gemini']);
/** Der Dog, ohne den eine Bindung (ausser Lauscher) nichts bewirkt. */
const PROJEKT_DOG_ID = 'base:ProjektDog';
/**
 * Die Kennel-Welt des Dienstes. `kopf` liefert null nur, wenn es den Kennel sicher nicht gibt; ein Lesefehler wirft. Eine Bindung
 * gilt nie wegen eines Lesefehlers als tot — der Aufruf bricht ab, geloescht wird nichts. Fehlt `vorhanden` oder wirft es, zaehlt
 * `tot` in der Projektliste nur die Geburtsstempel.
 */
export type ProjektKennelVerzeichnis = Pick<IPluginKennels, 'kopf' | 'geburt' | 'geburten' | 'geburtSichern' | 'inHand'> &
    Partial<Pick<IPluginKennels, 'vorhanden'>>;

export interface ProjektDienstOptionen {
    store: IProjektStore;
    kennels: ProjektKennelVerzeichnis;
    /** ms seit Epoche (nimmtSeit) — ersetzbar fuer Tests. */
    uhr?: () => number;
    /** Nach jeder erfolgreichen Aenderung eines Projekts (Melder): nach dem Commit, nicht abgewartet, Fehler geschluckt. */
    beiAenderung?: (pid: string) => void | Promise<void>;
    /**
     * Nach Loesen, Neu-Binden und Loeschen: den Ergebnis-Cache (und gemerkte Landing-Kopien) des Kennels vergessen, damit keine
     * Kopie Projektinhalte nach dem Ende der Bindung weiter zeigt. Fehler werden geschluckt.
     */
    vergiss?: (lineageId: string) => void | Promise<void>;
    /**
     * Die Pruefung des Melders (ProjektLauscherLauf.pruefe) — fuer den Lauscher-Zustand in der Sicht (laeuft er, oder warum
     * ruht er). Fehlt sie, zeigt die Sicht `grund: unbekannt`.
     */
    lauscherPruefe?: (zugang: ProjektZugangZeile) => Promise<ProjektMelderPruefung>;
}

/** Was ein Lauf ueber seine Bindung weiss — frisch gelesen, nur fuer einen Aufruf. */
type Stand =
    | {
          readonly ok: true;
          readonly zugang: ProjektZugangZeile;
          readonly kopf: ProjektKopfZeile;
          readonly rollen: ProjektRollen;
          readonly kennel: PluginKennelKopf;
      }
    | { readonly ok: false; readonly fehler: ProjektFehler; readonly grund?: string };

type Verwaltung<T> = ProjektVerwaltungsErgebnis<T>;

/** Ein Projekt, wie die Verwaltung es fuer einen Nutzer sieht: Kopf, Bindungen, Rollen, Projektrolle des Nutzers. */
interface Zugriff {
    readonly kopf: ProjektKopfZeile;
    readonly zugaenge: readonly ProjektZugangZeile[];
    readonly rollen: ProjektRollen;
    readonly rolle: ProjektNutzerRolle;
}

export class ProjektDienst implements IPluginProjekte {
    /** Worker eines Projekts: das Plugin `projekt` ruft sie als `host.projekte.worker` (dogs-projekt ab 0.4.0). */
    readonly worker: ProjektWorkerDienst;
    private readonly store: IProjektStore;
    private readonly kennels: ProjektKennelVerzeichnis;
    private readonly uhr: () => number;
    private readonly beiAenderung?: (pid: string) => void | Promise<void>;
    private readonly vergiss?: (lineageId: string) => void | Promise<void>;
    private readonly lauscherPruefe?: (zugang: ProjektZugangZeile) => Promise<ProjektMelderPruefung>;

    constructor(optionen: ProjektDienstOptionen) {
        this.store = optionen.store;
        this.kennels = optionen.kennels;
        this.uhr = optionen.uhr ?? (() => Date.now());
        this.beiAenderung = optionen.beiAenderung;
        this.vergiss = optionen.vergiss;
        this.lauscherPruefe = optionen.lauscherPruefe;
        this.worker = new ProjektWorkerDienst(this.store, this.uhr, (pid) => void this.beiAenderung?.(pid));
    }

    // ================================================================== Lauf (Andockstelle `projekt`)

    /** Das Projekt eines Laufs: nur ueber die Bindung des laufenden Kennels (oder die Vorgabe des Melders). */
    laufAnbieter(ctx: ProjektLaufUmgebung): Required<IProjektLaufAnbieter> {
        return {
            projekt: async (): Promise<IProjektLauf | null> => {
                if (ctx.laufEnde.aborted) return null;
                const zugang = await this.zugangDesLaufs(ctx);
                if (!zugang) return null;
                const stand = await this.stand(zugang.pid, ctx.kennelId);
                if (!stand.ok || ctx.laufEnde.aborted) return null;
                const rolle = await stand.rollen.rolleUeber(stand.zugang, ctx.nutzerId);
                const pid = stand.zugang.pid;
                return {
                    projekt: pid,
                    art: stand.zugang.art,
                    rolle: rolle.rolle,
                    handle: (anfrage) => this.handle(ctx, pid, anfrage),
                };
            },
            luecke: async () => {
                if (ctx.laufEnde.aborted) return null;
                const zugang = await this.zugangDesLaufs(ctx);
                if (!zugang) return { fehler: 'kein_projekt' };
                const stand = await this.stand(zugang.pid, ctx.kennelId);
                return stand.ok ? null : { fehler: stand.fehler, ...(stand.grund ? { grund: stand.grund } : {}) };
            },
        };
    }

    /**
     * Die Bindung des Laufs. Mit Vorgabe des Melders: genau diese Lauscher-Bindung, nur im Lauscher-Lauf — sonst keine
     * (kein Rueckfall auf eine andere Bindung). Ohne: die eine Bindung des Kennels, die kein Lauscher ist.
     */
    private async zugangDesLaufs(ctx: ProjektLaufUmgebung): Promise<ProjektZugangZeile | null> {
        if (ctx.projektVorgabe !== null) {
            if (ctx.weg !== 'lauscher') return null;
            const zugang = await this.store.zugang(ctx.projektVorgabe, ctx.kennelId);
            return zugang?.art === 'lauscher' ? zugang : null;
        }
        const zugaenge = await this.store.zugaengeVonKennel(ctx.kennelId);
        return zugaenge.find((z) => z.art !== 'lauscher') ?? null;
    }

    /** Bindung, Projekt-Kopf und Kennel — frisch gelesen; tote Bindung oder fehlendes Projekt → Fehler. */
    private async stand(pid: string, kennelId: string): Promise<Stand> {
        const zugang = await this.store.zugang(pid, kennelId);
        if (!zugang) return { ok: false, fehler: 'kein_projekt' };
        const kopf = await this.store.kopf(pid);
        if (!kopf) return { ok: false, fehler: 'kein_projekt' };
        const rollen = new ProjektRollen(this.kennels, kopf.besitzerId, await this.store.zugaenge(pid));
        const lebt = await rollen.lebt(zugang);
        if (!lebt.lebt) return { ok: false, fehler: 'bindung_tot', grund: lebt.grund };
        return { ok: true, zugang, kopf, rollen, kennel: lebt.kennel };
    }

    /** Ein Aufruf im Lauf: ohne `op` eine Ansicht, mit `op` eine Schreiboperation durch alle vier Tore. */
    private async handle(ctx: ProjektLaufUmgebung, pid: string, anfrage: Readonly<Record<string, unknown>>): Promise<ProjektLaufErgebnis> {
        const nein = (fehler: ProjektFehler, grund?: string, aktuell?: unknown): ProjektLaufErgebnis => ({
            ok: false,
            projekt: pid,
            fehler,
            ...(grund ? { grund } : {}),
            ...(aktuell !== undefined ? { aktuell } : {}),
        });
        if (ctx.laufEnde.aborted) return nein('keine_rechte', 'lauf_beendet');
        const stand = await this.stand(pid, ctx.kennelId);
        if (!stand.ok) return nein(stand.fehler, stand.grund);
        const rolle = await stand.rollen.rolleUeber(stand.zugang, ctx.nutzerId);
        const tor = ProjektDienst.torKontext(ctx, stand, rolle);

        if (anfrage.op === undefined) {
            const lesen = ProjektRegeln.pruefeLesen(tor);
            if (!lesen.ok) return nein(lesen.fehler, lesen.grund);
            // Die Rolle des Lesenden entscheidet, was die Ansicht zeigt (anonym/leser: keine Eingaenge, keine Versionen).
            const ansicht = await new ProjektAnsichten(this.store, stand.kopf, ctx.nutzerId, rolle.rolle).zeige(anfrage);
            return ansicht.ok ? { ok: true, projekt: pid, daten: ansicht.daten } : nein(ansicht.fehler, ansicht.grund, ansicht.aktuell);
        }

        const entscheid = ProjektRegeln.pruefeSchreiben(anfrage.op, tor);
        if (!entscheid.ok) return nein(entscheid.fehler, entscheid.grund);
        if (ctx.laufEnde.aborted) return nein('keine_rechte', 'lauf_beendet');
        const ergebnis = await new ProjektUebergaenge({ nutzerId: ctx.nutzerId, vonArt: entscheid.vonArt }, this.uhr).fuehreAus(
            this.store,
            pid,
            anfrage,
        );
        if (!ergebnis.ok) return nein(ergebnis.fehler, ergebnis.grund, ergebnis.aktuell);
        this.melde(pid);
        return { ok: true, projekt: pid, daten: ergebnis.daten };
    }

    /** Der Kontext der Tore — vollstaendig aus Lauf und frischem Stand, nie aus der Anfrage. */
    private static torKontext(
        ctx: ProjektLaufUmgebung,
        stand: Extract<Stand, { ok: true }>,
        rolle: { rolle: ProjektTorKontext['rolle']; darfLesen: boolean },
    ): ProjektTorKontext {
        const kennel = stand.kennel;
        const besitzer = kennel.besitzerId;
        return {
            art: stand.zugang.art,
            weg: ctx.weg,
            anfrageBody: ctx.anfrageBody,
            nutzerId: ctx.nutzerId,
            superUser: ctx.superUser,
            // ProjektRollen laesst eine eingefrorene Bindung leben (Lesen bleibt) — das Schreiben sperrt dieses Feld.
            eingefroren: kennel.eingefroren,
            kopfVersion: ctx.kopfVersion,
            // P1: nur die erteilte Freigabe am Kennel zaehlt (canMutate am Kopf), nicht, wer seine Dogs geschrieben hat.
            inDerHand: ctx.nutzerId !== null && ProjektDienst.inDerHand(kennel, ctx.nutzerId),
            besucherAmKennelBestaetigt: besitzer !== null && kennel.besucherSchreibenVon === besitzer,
            rolle: rolle.rolle,
            darfLesen: rolle.darfLesen,
            einstellung: ProjektEinstellungen.ausJson(stand.kopf.einstellung).werte,
        };
    }

    // ================================================================== Verwaltung (Plugin `projekt`)

    /**
     * Die Projektliste kommt nur aus den Projekt-Tabellen (Kopf, Bindungen, Geburtsstempel) und den Index-Tabellen der
     * Kennel-Rechte — nie aus einem Kennel-Lesen oder Lauf: ein geloeschter, kaputter oder unlesbarer Kennel laesst sie nie
     * scheitern. `tot` zaehlt Bindungen, deren Kennel fehlt (KennelKopf) oder deren Geburtsstempel nicht mehr passt; ein
     * Fehler beim Blick in KennelKopf laesst nur diesen Teil weg. Den vollen Zustand zeigt die Sicht.
     */
    async liste(nutzerId: string): Promise<Verwaltung<readonly ProjektListenEintrag[]>> {
        if (!ProjektDienst.echterNutzer(nutzerId)) return ProjektDienst.fehler('keine_rechte', 'Sign in first.');
        const eigene = await this.store.koepfeVonBesitzer(nutzerId);
        const bindungen = new Map<string, readonly ProjektZugangZeile[]>();
        for (const kopf of eigene) bindungen.set(kopf.pid, await this.store.zugaenge(kopf.pid));

        // Fremde Projekte, in denen der Nutzer Editor ist: Bindungen des Projekt-Besitzers (voll, gemini) an Kennels, die der
        // Nutzer besitzt oder editiert und die der Besitzer weiter in der Hand hat — alles aus den Index-Tabellen.
        const kandidaten = new Map<string, ProjektZugangZeile[]>();
        for (const k of await this.inHandOderNichts(nutzerId)) {
            for (const z of await this.store.zugaengeVonKennel(k)) {
                if (!EDITOR_ARTEN.has(z.art) || bindungen.has(z.pid)) continue;
                kandidaten.set(z.pid, [...(kandidaten.get(z.pid) ?? []), z]);
            }
        }
        const fremde = (await this.store.koepfe([...kandidaten.keys()])).filter((k) => k.besitzerId !== nutzerId);
        for (const kopf of fremde) bindungen.set(kopf.pid, await this.store.zugaenge(kopf.pid));
        const gebunden = [...bindungen.values()].flat().map((z) => z.kennelId);
        const [geburten, vorhanden] = await Promise.all([this.kennels.geburten(gebunden), this.vorhandenOderNichts(gebunden)]);
        const passt = (z: ProjektZugangZeile): boolean =>
            geburten.get(z.kennelId) === z.geburt && (vorhanden === null || vorhanden.has(z.kennelId));

        const eintraege: ProjektListenEintrag[] = eigene.map((kopf) =>
            ProjektDienst.eintrag(kopf, 'besitzer', bindungen.get(kopf.pid)!, passt),
        );
        for (const kopf of fremde) {
            const hand = new Set(await this.inHandOderNichts(kopf.besitzerId));
            const traegt = (kandidaten.get(kopf.pid) ?? []).some(
                (z) => z.gebundenVon === kopf.besitzerId && passt(z) && hand.has(z.kennelId),
            );
            if (traegt) eintraege.push(ProjektDienst.eintrag(kopf, 'editor', bindungen.get(kopf.pid)!, passt));
        }
        eintraege.sort((a, b) => a.titel.localeCompare(b.titel) || a.pid.localeCompare(b.pid));
        return { ok: true, daten: eintraege };
    }

    async anlegen(nutzerId: string, e: { titel: string }): Promise<Verwaltung<{ pid: string }>> {
        if (!ProjektDienst.echterNutzer(nutzerId)) return ProjektDienst.fehler('keine_rechte', 'Sign in first.');
        const titel = ProjektDienst.titel(e?.titel);
        if (titel === null) return ProjektDienst.fehler('ungueltig', `A title of 1 to ${GRENZE_TITEL} characters is required.`);
        if ((await this.store.zaehleVonBesitzer(nutzerId)) >= MAX_EIGENE_PROJEKTE) {
            return ProjektDienst.fehler('zu_viele', `You can own at most ${MAX_EIGENE_PROJEKTE} projects.`);
        }
        const einstellung = ProjektEinstellungen.standard().json();
        for (let versuch = 0; versuch < PID_VERSUCHE; versuch++) {
            const pid = ProjektDienst.neuePid();
            if ((await this.store.anlegen({ pid, titel, besitzerId: nutzerId, einstellung })) === 'angelegt')
                return { ok: true, daten: { pid } };
        }
        return ProjektDienst.fehler('konflikt', 'No free project id, please try again.');
    }

    async sicht(nutzerId: string, pid: string): Promise<Verwaltung<ProjektSicht>> {
        const zugriff = await this.zugriff(nutzerId, pid);
        if (!zugriff.ok) return zugriff;
        if (!ProjektRang.mindestens(zugriff.wert.rolle, 'editor')) return ProjektDienst.nichtGefunden();
        return { ok: true, daten: await this.sichtAus(nutzerId, zugriff.wert) };
    }

    async aendern(
        nutzerId: string,
        pid: string,
        e: { titel?: string; einstellung?: Readonly<Record<string, unknown>> },
    ): Promise<Verwaltung<ProjektSicht>> {
        const zugriff = await this.zugriff(nutzerId, pid);
        if (!zugriff.ok) return zugriff;
        const { kopf, rolle } = zugriff.wert;
        if (rolle !== 'besitzer') return ProjektDienst.nurBesitzer(rolle, 'Only the owner can change the project.');
        const felder: { titel?: string; einstellung?: string } = {};
        if (e?.titel !== undefined) {
            const titel = ProjektDienst.titel(e.titel);
            if (titel === null) return ProjektDienst.fehler('ungueltig', `A title of 1 to ${GRENZE_TITEL} characters is required.`);
            felder.titel = titel;
        }
        if (e?.einstellung !== undefined) {
            const neu = ProjektEinstellungen.ausJson(kopf.einstellung).aendere(e.einstellung);
            if (!neu.ok) return ProjektDienst.fehler('ungueltig', neu.text);
            felder.einstellung = neu.einstellung.json();
        }
        if (felder.titel === undefined && felder.einstellung === undefined) return ProjektDienst.fehler('ungueltig', 'Nothing to change.');
        const kurz = [felder.titel !== undefined ? 'title' : '', felder.einstellung !== undefined ? 'settings' : ''].filter(Boolean);
        const geaendert = await this.store.aendereKopf(pid, felder, {
            art: 'einstellung',
            vonArt: 'nutzer',
            von: nutzerId,
            kurz: `Changed ${kurz.join(' and ')}`,
        });
        if (!geaendert) return ProjektDienst.nichtGefunden();
        this.melde(pid);
        return this.sicht(nutzerId, pid);
    }

    async binden(
        nutzerId: string,
        pid: string,
        e: { kennel: string; art: ProjektBindungsArt; arten?: readonly string[] | null; nurEigenerPrivater?: boolean },
    ): Promise<Verwaltung<ProjektSicht>> {
        const zugriff = await this.zugriff(nutzerId, pid);
        if (!zugriff.ok) return zugriff;
        const recht = this.bindeRecht(zugriff.wert);
        if (recht) return recht;
        const art = e?.art;
        if (!BINDUNGSARTEN.includes(art)) return ProjektDienst.fehler('ungueltig', `The kind must be one of ${BINDUNGSARTEN.join(', ')}.`);
        const arten = ProjektDienst.arten(art, e.arten);
        if (arten === false) return ProjektDienst.fehler('ungueltig', 'Event kinds are only for listeners and must be known event kinds.');
        const kennel = await this.kennelZumBinden(nutzerId, e.kennel);
        if (!kennel.ok) return kennel;
        const teilt = e.nurEigenerPrivater === true ? ProjektDienst.teiltOhneMensch(kennel.wert, nutzerId, art) : null;
        if (teilt) return teilt;
        const ohneDog = ProjektDienst.ohneProjektDog(art, kennel.wert);
        if (ohneDog) return ohneDog;
        const lineageId = kennel.wert.lineageId;
        const geburt = await this.kennels.geburtSichern(lineageId);
        // Im Verlauf steht keine Kennel-ID (jeder Leser saehe sie): nur die Art.
        const binde = () =>
            this.store.binde(
                {
                    pid,
                    kennelId: lineageId,
                    art,
                    geburt,
                    gebundenVon: nutzerId,
                    gebundenAls: zugriff.wert.rolle,
                    arten: arten === null ? null : JSON.stringify(arten),
                },
                { art: 'bindung', vonArt: 'nutzer', von: nutzerId, kurz: `Kennel bound (${art})` },
            );
        let ergebnis = await binde();
        // Eine tote exklusive Bindung in einem fremden Projekt haelt den Kennel nicht fest: sie faellt, dann ein zweiter Versuch.
        if (ergebnis === 'vergeben' && (await this.toteExklusiveLoesen(pid, lineageId))) ergebnis = await binde();
        switch (ergebnis) {
            case 'angelegt':
                break;
            case 'vergeben':
                return ProjektDienst.fehler('konflikt', 'This kennel is already bound to a project.');
            case 'vorhanden':
                return ProjektDienst.fehler('konflikt', 'This kennel is already bound to this project.');
            case 'zu_viele':
                return ProjektDienst.fehler('zu_viele', 'This project has too many bindings of this kind.');
            default:
                return ProjektDienst.nichtGefunden();
        }
        if (art === 'lauscher') await this.lauscherAbJetzt(pid, lineageId);
        this.melde(pid);
        return this.sicht(nutzerId, pid);
    }

    async neuBinden(
        nutzerId: string,
        pid: string,
        kennelEingabe: string,
        e: { nurEigenerPrivater?: boolean } = {},
    ): Promise<Verwaltung<ProjektSicht>> {
        const zugriff = await this.zugriff(nutzerId, pid);
        if (!zugriff.ok) return zugriff;
        const recht = this.bindeRecht(zugriff.wert);
        if (recht) return recht;
        const kennel = await this.kennelZumBinden(nutzerId, kennelEingabe);
        if (!kennel.ok) return kennel;
        const lineageId = kennel.wert.lineageId;
        const zugang = zugriff.wert.zugaenge.find((z) => z.kennelId === lineageId);
        if (!zugang) return ProjektDienst.fehler('nicht_gefunden', 'This kennel is not bound to the project.');
        const teilt = e.nurEigenerPrivater === true ? ProjektDienst.teiltOhneMensch(kennel.wert, nutzerId, zugang.art) : null;
        if (teilt) return teilt;
        // Nur eine tote Bindung (wie im Reiter): eine lebende neu zu binden wechselte still den Binder — Rollen Dritter und
        // ein Lauscher des Besitzers fielen weg, ohne dass die Liste es zeigt. Ein Lesefehler wirft (nie „tot“).
        if ((await zugriff.wert.rollen.lebt(zugang)).lebt) return ProjektDienst.fehler('konflikt', 'This binding is alive.');
        const geburt = await this.kennels.geburtSichern(lineageId);
        const neu = await this.store.bindeNeu(
            pid,
            lineageId,
            { geburt, gebundenVon: nutzerId, gebundenAls: zugriff.wert.rolle },
            { art: 'bindung', vonArt: 'nutzer', von: nutzerId, kurz: `Kennel rebound (${zugang.art})` },
        );
        if (!neu) return ProjektDienst.fehler('nicht_gefunden', 'This kennel is not bound to the project.');
        await this.vergessen([lineageId]);
        // Ein neu gebundener Lauscher meldet erst, was ab jetzt geschieht — nicht den Rueckstand der toten Zeit.
        if (zugang.art === 'lauscher') await this.lauscherAbJetzt(pid, lineageId);
        this.melde(pid);
        return this.sicht(nutzerId, pid);
    }

    async loesen(nutzerId: string, pid: string, kennelEingabe: string): Promise<Verwaltung<ProjektSicht>> {
        const zugriff = await this.zugriff(nutzerId, pid);
        if (!zugriff.ok) return zugriff;
        if (typeof kennelEingabe !== 'string' || !kennelEingabe) return ProjektDienst.fehler('ungueltig', 'A kennel is required.');
        // Vor der Suche: wer nicht binden darf, erfaehrt nicht, ob ein Kennel gebunden ist.
        const recht = zugriff.wert.rolle === 'besitzer' ? null : this.bindeRecht(zugriff.wert);
        if (recht) return recht;
        // Auch eine tote Bindung (Kennel geloescht) muss entfernbar bleiben: ohne Kopf gilt die Eingabe als Lineage.
        // Der Projekt-Besitzer entfernt auch bei einem Lesefehler (dann gilt die Eingabe als Lineage); andere brauchen den Kopf.
        let kennel: Awaited<ReturnType<typeof this.kennels.kopf>> = null;
        try {
            kennel = await this.kennels.kopf(kennelEingabe);
        } catch (err) {
            if (zugriff.wert.rolle !== 'besitzer') throw err;
        }
        const lineageId = kennel?.lineageId ?? kennelEingabe;
        const zugang = zugriff.wert.zugaenge.find((z) => z.kennelId === lineageId);
        if (!zugang) return ProjektDienst.fehler('nicht_gefunden', 'This kennel is not bound to the project.');
        if (zugriff.wert.rolle !== 'besitzer') {
            if (!kennel || !ProjektDienst.inDerHand(kennel, nutzerId)) {
                return ProjektDienst.fehler('keine_rechte', 'Only the project owner or someone who can edit the kennel can remove it.');
            }
        }
        const geloest = await this.store.loese(pid, lineageId, {
            art: 'bindung',
            vonArt: 'nutzer',
            von: nutzerId,
            kurz: `Kennel unbound (${zugang.art})`,
        });
        if (!geloest) return ProjektDienst.fehler('nicht_gefunden', 'This kennel is not bound to the project.');
        await this.vergessen([lineageId]);
        this.melde(pid);
        return this.sicht(nutzerId, pid);
    }

    async loeschen(nutzerId: string, pid: string, titel: string): Promise<Verwaltung<{ geloescht: true }>> {
        const zugriff = await this.zugriff(nutzerId, pid);
        if (!zugriff.ok) return zugriff;
        const { kopf, rolle } = zugriff.wert;
        if (rolle !== 'besitzer') return ProjektDienst.nurBesitzer(rolle, 'Only the owner can delete the project.');
        if (typeof titel !== 'string' || titel.trim() !== kopf.titel) {
            return ProjektDienst.fehler('ungueltig', 'Type the exact title of the project to delete it.');
        }
        // Die Kennels vor dem Loeschen merken: danach kennt sie niemand mehr.
        const kennels = zugriff.wert.zugaenge.map((z) => z.kennelId);
        if (!(await this.store.loesche(pid))) return ProjektDienst.nichtGefunden();
        await this.vergessen(kennels);
        return { ok: true, daten: { geloescht: true } };
    }

    // ------------------------------------------------------------------ Hilfen der Verwaltung

    /** Kopf, Bindungen und Projektrolle eines Nutzers; ohne Projekt oder ohne jede Rolle: nicht gefunden. */
    private async zugriff(
        nutzerId: string,
        pid: string,
    ): Promise<{ readonly ok: true; readonly wert: Zugriff } | Extract<Verwaltung<never>, { ok: false }>> {
        if (!ProjektDienst.echterNutzer(nutzerId)) return ProjektDienst.fehler('keine_rechte', 'Sign in first.');
        const kopf = typeof pid === 'string' && pid ? await this.store.kopf(pid) : null;
        if (!kopf) return ProjektDienst.nichtGefunden();
        const wert = await this.zugriffAus(kopf, nutzerId);
        if (wert.rolle === 'keine') return ProjektDienst.nichtGefunden();
        return { ok: true, wert };
    }

    private async zugriffAus(kopf: ProjektKopfZeile, nutzerId: string): Promise<Zugriff> {
        const zugaenge = await this.store.zugaenge(kopf.pid);
        const rollen = new ProjektRollen(this.kennels, kopf.besitzerId, zugaenge);
        return { kopf, zugaenge, rollen, rolle: await rollen.projektRolle(nutzerId) };
    }

    /** Darf die Projektrolle laut Einstellung binden? null = ja, sonst die Ablehnung. */
    private bindeRecht(zugriff: Zugriff): Extract<Verwaltung<never>, { ok: false }> | null {
        const einstellung = ProjektEinstellungen.ausJson(zugriff.kopf.einstellung);
        if (einstellung.darfBinden(zugriff.rolle)) return null;
        return ProjektDienst.fehler('keine_rechte', `Binding kennels needs the project role ${einstellung.werte.binden}.`);
    }

    /** Der Kopf des Kennels, den der Nutzer binden darf: es gibt ihn, er hat einen Besitzer, der Nutzer hat ihn in der Hand. */
    private async kennelZumBinden(
        nutzerId: string,
        eingabe: unknown,
    ): Promise<{ readonly ok: true; readonly wert: PluginKennelKopf } | Extract<Verwaltung<never>, { ok: false }>> {
        if (typeof eingabe !== 'string' || !eingabe.trim()) return ProjektDienst.fehler('ungueltig', 'A kennel is required.');
        const kennel = await this.kennels.kopf(eingabe.trim());
        if (!kennel?.recht(nutzerId).lesen) return ProjektDienst.fehler('nicht_gefunden', 'Kennel not found.');
        if (kennel.besitzerId === null) return ProjektDienst.fehler('keine_rechte', 'A kennel without owner cannot be bound.');
        if (!ProjektDienst.inDerHand(kennel, nutzerId)) {
            return ProjektDienst.fehler('keine_rechte', 'You can only bind kennels you can edit (and that are not frozen).');
        }
        return { ok: true, wert: kennel };
    }

    /**
     * Eine Bindung ausser Lauscher braucht `base:ProjektDog` in den Dogs der Kopfversion: ohne ihn liest und schreibt der Kennel
     * das Projekt nie. Ohne Dog-Liste (eine Welt ohne Dogs) wird nicht geprueft. Die Reihenfolge prueft das Binden nicht —
     * eine eigene Seite als Lead mit dem ProjektDog dahinter ist gewollt; nur ein BodyRetriever als Lead gibt den Body zurueck.
     */
    private static ohneProjektDog(art: ProjektBindungsArt, kennel: PluginKennelKopf): Extract<Verwaltung<never>, { ok: false }> | null {
        if (art === 'lauscher' || kennel.dogIds === undefined || kennel.dogIds.includes(PROJEKT_DOG_ID)) return null;
        return ProjektDienst.fehler(
            'ungueltig',
            `Add ${PROJEKT_DOG_ID} to this kennel first — as lead, or behind your own page dog; put base:BodyRetriever after it, never before. Without it the kennel never reads or writes the project.`,
        );
    }

    /**
     * Schranke fuer Werkzeuge (`nurEigenerPrivater`): eine KI bindet nur einen eigenen, privaten, mit niemandem geteilten Kennel.
     * Jede andere Bindung gibt das Projekt weiter (oeffentlich liest jeder mit; Besitzer und Editoren eines fremden Kennels werden
     * Projekt-Editor), und ein Lauscher laeuft von selbst weiter. Das entscheidet ein Mensch im Konto-Reiter; ein Feld zum
     * Bestaetigen reichte nicht, das setzte eine getaeuschte KI selbst. null = erlaubt.
     */
    private static teiltOhneMensch(
        kennel: PluginKennelKopf,
        nutzerId: string,
        art: string,
    ): Extract<Verwaltung<never>, { ok: false }> | null {
        if (art !== 'lauscher' && kennel.besitzerId === nutzerId && kennel.nurBesitzer) return null;
        return ProjektDienst.fehler(
            'keine_rechte',
            'Tools bind only a private kennel that the user owns and has shared with nobody, and no listeners. Anything else would share the project: the user binds it on the account page, tab Projects.',
        );
    }

    /** Aendern am Kopf (eingefroren und gepflegt: nein). */
    private static inDerHand(kennel: PluginKennelKopf, nutzerId: string): boolean {
        return kennel.recht(nutzerId).aendern;
    }

    /**
     * Die exklusive Bindung des Kennels in einem anderen Projekt, wenn sie tot ist (gleiche Pruefung wie ueberall:
     * ProjektRollen.lebt), entfernen — sonst koennte niemand den Kennel je wieder binden: sein Besitzer sieht das fremde
     * Projekt nicht und kann sie dort nicht loesen. Das Ereignis im fremden Projekt nennt weder Kennel noch Projekt noch den
     * Ausloesenden (`von` leer: er hat dort keine Rolle).
     * - Geloescht wird nur die beurteilte Zeile (loeseWenn: Art, Geburt, Binder — in einer Transaktion): bindet der Besitzer
     *   des fremden Projekts zwischen Beurteilung und Loeschen neu, bleibt seine Bindung, und Binden endet mit `konflikt`.
     * - Ein Lesefehler beim Beurteilen wirft (ProjektKennelVerzeichnis.kopf) — Binden bricht ab, nichts wird geloescht.
     * true = eine tote Bindung ist weg (dann lohnt ein zweiter Versuch); eine lebende oder veraenderte bleibt.
     */
    private async toteExklusiveLoesen(pid: string, lineageId: string): Promise<boolean> {
        const fremd = (await this.store.zugaengeVonKennel(lineageId)).find((z) => z.pid !== pid && EXKLUSIVE_ZUGANG_ARTEN.includes(z.art));
        if (!fremd) return false;
        const kopf = await this.store.kopf(fremd.pid);
        // Ohne Kopf gibt es das Projekt nicht mehr: die Zeile ist ein Rest und zaehlt wie tot.
        if (kopf) {
            const stand = await new ProjektRollen(this.kennels, kopf.besitzerId, [fremd]).lebt(fremd);
            if (stand.lebt) return false;
        }
        const erwartet = { art: fremd.art, geburt: fremd.geburt, gebundenVon: fremd.gebundenVon };
        const geloest = await this.store.loeseWenn(fremd.pid, lineageId, erwartet, {
            art: 'bindung',
            vonArt: 'nutzer',
            von: '',
            kurz: `Dead binding removed (${fremd.art})`,
        });
        if (!geloest) return false;
        await this.vergessen([lineageId]);
        this.melde(fremd.pid);
        return true;
    }

    /** Ergebnis-Cache und Landing-Kopien dieser Kennels vergessen; ein Fehler dort aendert nichts am Ergebnis. */
    private async vergessen(lineageIds: readonly string[]): Promise<void> {
        const vergiss = this.vergiss;
        if (!vergiss) return;
        for (const lineageId of new Set(lineageIds)) {
            try {
                await vergiss(lineageId);
            } catch {
                // Der Cache ist nur eine Kopie — die Aenderung steht.
            }
        }
    }

    /** Der Lauscher meldet ab dem heutigen Stand (das Bindungs-Ereignis eingeschlossen). */
    private async lauscherAbJetzt(pid: string, kennelId: string): Promise<void> {
        const kopf = await this.store.kopf(pid);
        if (kopf) await this.store.gemeldet(pid, kennelId, kopf.ereignisNr, 0);
    }

    private async sichtAus(nutzerId: string, zugriff: Zugriff): Promise<ProjektSicht> {
        const bindungen: ProjektBindungSicht[] = [];
        for (const z of zugriff.zugaenge) {
            // Je Bindung einzeln: ein unlesbarer Kennel macht genau diese Bindung `unbekannt`, nie die ganze Sicht kaputt.
            let stand: Awaited<ReturnType<ProjektRollen['lebt']>> | null = null;
            let kopf: PluginKennelKopf | null = null;
            try {
                stand = await zugriff.rollen.lebt(z);
                kopf = stand.lebt ? stand.kennel : stand.grund === 'kennel_fehlt' ? null : await this.kennels.kopf(z.kennelId);
            } catch {
                kopf = null;
            }
            bindungen.push({
                kennel: z.kennelId,
                kennelName: kopf?.recht(nutzerId).lesen ? kopf.name : null,
                art: z.art,
                arten: ProjektDienst.artenAus(z.arten),
                gebundenVon: z.gebundenVon,
                gebundenAls: z.gebundenAls,
                lebt: stand?.lebt ?? false,
                grund: stand === null ? 'unbekannt' : stand.lebt ? null : stand.grund,
                ...(z.art === 'lauscher' ? { lauscher: await this.lauscherZustand(z) } : {}),
            });
        }
        return {
            pid: zugriff.kopf.pid,
            titel: zugriff.kopf.titel,
            besitzer: zugriff.kopf.besitzerId === nutzerId,
            rolle: zugriff.rolle as ProjektRolle,
            einstellung: ProjektEinstellungen.ausJson(zugriff.kopf.einstellung).werte,
            bindungen,
        };
    }

    /**
     * Der Zustand eines Lauschers fuer die Sicht: `laeuft`/`grund` aus der Pruefung des Melders (frisch, wie vor einem Lauf;
     * wirft sie oder fehlt sie: `unbekannt`), dazu die Merker der Zustellung. `gesperrt` nur nach Fehlschlaegen
     * (fehlerFolge > 0 und Sperre laeuft) — die Sperre nach einem guten Lauf (Mindestabstand 60 s) und beim Beanspruchen ist
     * kein Ruhen; sie steht nur als `sperreBis` da.
     */
    private async lauscherZustand(z: ProjektZugangZeile): Promise<ProjektLauscherZustand> {
        let pruefung: ProjektMelderPruefung;
        try {
            pruefung = this.lauscherPruefe ? await this.lauscherPruefe(z) : { ok: false, grund: 'unbekannt' };
        } catch {
            pruefung = { ok: false, grund: 'unbekannt' };
        }
        const jetzt = this.uhr();
        const sperre = z.sperreBis > jetzt ? z.sperreBis : null;
        const gesperrt = sperre !== null && z.fehlerFolge > 0;
        const grund = !pruefung.ok ? pruefung.grund || 'unbekannt' : gesperrt ? 'gesperrt' : null;
        return {
            laeuft: grund === null,
            grund,
            gemeldetBis: z.gemeldetBis,
            sperreBis: sperre,
            fehlerFolge: z.fehlerFolge,
            letzterLauf: typeof z.letzterLaufAm === 'number' ? z.letzterLaufAm : null,
        };
    }

    private static eintrag(
        kopf: ProjektKopfZeile,
        rolle: ProjektRolle,
        zugaenge: readonly ProjektZugangZeile[],
        passt: (z: ProjektZugangZeile) => boolean,
    ): ProjektListenEintrag {
        return { pid: kopf.pid, titel: kopf.titel, rolle, bindungen: zugaenge.length, tot: zugaenge.filter((z) => !passt(z)).length };
    }

    /** Welche gebundenen Kennels es gibt (KennelKopf); ohne Methode oder bei einem Fehler null (dann zaehlt nur der Stempel). */
    private async vorhandenOderNichts(lineageIds: readonly string[]): Promise<ReadonlySet<string> | null> {
        if (!this.kennels.vorhanden || lineageIds.length === 0) return null;
        try {
            return await this.kennels.vorhanden(lineageIds);
        } catch {
            return null;
        }
    }

    /** Kennels in der Hand eines Nutzers (Index-Tabellen); ein Fehler dort kuerzt nur die Liste, nie die eigenen Projekte. */
    private async inHandOderNichts(nutzerId: string): Promise<readonly string[]> {
        try {
            return await this.kennels.inHand(nutzerId);
        } catch {
            return [];
        }
    }

    /** Nach einer Aenderung: den Melder anstossen, ohne zu warten; ein Fehler dort aendert nichts am Ergebnis. */
    private melde(pid: string): void {
        this.worker.geaendert(pid);
        const melder = this.beiAenderung;
        if (!melder) return;
        try {
            void Promise.resolve(melder(pid)).catch(() => undefined);
        } catch {
            // Der Melder wirft synchron — die Aenderung steht trotzdem.
        }
    }

    // ------------------------------------------------------------------ kleine Regeln

    /** 12 Zeichen [a-z0-9], gleichverteilt (randomInt statt Byte modulo 36). */
    private static neuePid(): string {
        let pid = '';
        for (let i = 0; i < PID_LAENGE; i++) pid += PID_ZEICHEN[randomInt(PID_ZEICHEN.length)];
        return pid;
    }

    /** Ein Titel 1..120 Zeichen (getrimmt) oder null. */
    private static titel(wert: unknown): string | null {
        if (typeof wert !== 'string') return null;
        const titel = wert.trim();
        return titel.length >= 1 && titel.length <= GRENZE_TITEL ? titel : null;
    }

    /** Lauscher-Filter: nur fuer Lauscher, nur bekannte Arten, ohne Doppel; null = alle. false = ungueltig. */
    private static arten(art: ProjektBindungsArt, arten: readonly string[] | null | undefined): readonly string[] | null | false {
        if (arten === undefined || arten === null) return null;
        if (art !== 'lauscher' || !Array.isArray(arten) || arten.length === 0) return false;
        if (arten.some((a) => typeof a !== 'string' || !PROJEKT_LAUSCHER_FILTER.includes(a))) return false;
        return [...new Set(arten)];
    }

    private static artenAus(json: string | null): readonly string[] | null {
        if (!json) return null;
        try {
            const arten: unknown = JSON.parse(json);
            return Array.isArray(arten) ? arten.filter((a): a is string => typeof a === 'string') : null;
        } catch {
            return null;
        }
    }

    /** Eine echte Nutzer-ID (keine Dog-Identitaet). */
    private static echterNutzer(nutzerId: unknown): nutzerId is string {
        return typeof nutzerId === 'string' && nutzerId.length > 0 && !nutzerId.includes(':');
    }

    private static fehler(fehler: ProjektFehler | 'zu_viele', text: string): Extract<Verwaltung<never>, { ok: false }> {
        return { ok: false, fehler, text };
    }

    private static nichtGefunden(): Extract<Verwaltung<never>, { ok: false }> {
        return ProjektDienst.fehler('nicht_gefunden', 'Project not found.');
    }

    /** Wer das Projekt sieht, erfaehrt, dass es nur der Besitzer darf; sonst gibt es das Projekt fuer ihn nicht. */
    private static nurBesitzer(rolle: ProjektNutzerRolle, text: string): Extract<Verwaltung<never>, { ok: false }> {
        return ProjektRang.mindestens(rolle, 'editor') ? ProjektDienst.fehler('keine_rechte', text) : ProjektDienst.nichtGefunden();
    }
}
