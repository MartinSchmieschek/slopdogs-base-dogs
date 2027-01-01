/**
 * Die Bridge, wie der Takt sie braucht: lesen und setzen, sonst nichts. Dahinter node-hue-api, in Tests ein Nachbau.
 * Fehler tragen nur eine kurze Art nach aussen: die Adressen der Bridge-API enthalten den Zugang.
 */

import { api } from 'node-hue-api';
import { leseLampen, leseRaeume, type HueApiClient } from '../HuePlayground/hueSnapshot';
import type { HuePlaygroundLightEntry } from '../HuePlayground/types';

export interface HueZustand {
    /** Ohne `on` aendert sich nur die Helligkeit; ist die Lampe aus, lehnt die Bridge das ab und sie bleibt aus. */
    readonly on?: boolean;
    /** 1..254 */
    readonly bri?: number;
    /** Farbe (CIE) bzw. Weisston in Mired (153 kalt .. 454 warm); hoechstens eins von beiden. */
    readonly xy?: readonly [number, number];
    readonly ct?: number;
    /** Ueberblendung in Zehntelsekunden. */
    readonly transitiontime?: number;
}

/** Ein Bewegungsmelder; `lichtId` ist der Helligkeitssensor im selben Geraet. */
export interface HueMelder {
    readonly id: string;
    readonly name: string;
    readonly lichtId: string | null;
}

export interface HueMelderStand {
    readonly bewegung: boolean;
    readonly reachable: boolean;
    /** Ladung in Prozent. */
    readonly akku: number | null;
}

export interface IHueBridge {
    lampen(): Promise<HuePlaygroundLightEntry[]>;
    setze(id: string, zustand: HueZustand): Promise<void>;
    melder(): Promise<HueMelder[]>;
    liesMelder(id: string): Promise<HueMelderStand>;
    /** Ist es am Helligkeitssensor dunkel? `null`, wenn er es nicht weiss. */
    liesDunkel(lichtId: string): Promise<boolean | null>;
}

interface RohSensor {
    readonly id: string | number;
    readonly name?: string;
    readonly type?: string;
    readonly uniqueid?: string;
    readonly on?: boolean;
    readonly reachable?: boolean;
    readonly battery?: number;
    readonly presence?: boolean;
    readonly dark?: boolean;
}

export class NodeHueBridge implements IHueBridge {
    /** Laenger wartet der Takt auf keine Antwort. */
    static readonly FRIST_MS = 5_000;

    /** So lange gilt die Zuordnung Lampe → Hue-Raum; sie aendert sich fast nie. */
    static readonly RAEUME_MS = 60_000;

    private verbindung: Promise<HueApiClient> | null = null;
    private raeume: { readonly bis: number; readonly von: ReadonlyMap<string, string> } | null = null;

    constructor(
        private readonly host: string,
        private readonly user: string,
    ) {}

    async lampen(): Promise<HuePlaygroundLightEntry[]> {
        return this.mit(async (hue) => {
            if (!this.raeume || Date.now() > this.raeume.bis) {
                // Raumnamen sind Beiwerk: kennt die Bibliothek eine Gruppe nicht, bleibt es bei den alten (oder keinen).
                const alt = this.raeume?.von ?? new Map<string, string>();
                this.raeume = { bis: Date.now() + NodeHueBridge.RAEUME_MS, von: await leseRaeume(hue).catch(() => alt) };
            }
            return leseLampen(hue, this.raeume.von);
        });
    }

    async setze(id: string, zustand: HueZustand): Promise<void> {
        await this.mit((hue) => hue.lights.setLightState(id, zustand));
    }

    async melder(): Promise<HueMelder[]> {
        const alle = (await this.mit((hue) => hue.sensors.getAll())) as unknown as RohSensor[];
        // Die Sensoren eines Geraets teilen sich den Anfang der uniqueid (die Geraeteadresse).
        const geraet = (s: RohSensor): string => String(s.uniqueid ?? '').split('-')[0];
        const licht = alle.filter((s) => s.type === 'ZLLLightLevel' && geraet(s) !== '');
        return alle
            .filter((s) => s.type === 'ZLLPresence')
            .map((s) => ({
                id: String(s.id),
                name: String(s.name ?? ''),
                lichtId: String(licht.find((l) => geraet(l) === geraet(s))?.id ?? '') || null,
            }));
    }

    async liesMelder(id: string): Promise<HueMelderStand> {
        const s = (await this.mit((hue) => hue.sensors.getSensor(id))) as unknown as RohSensor;
        return {
            bewegung: s.presence === true && s.on !== false,
            reachable: s.reachable !== false && s.on !== false,
            akku: typeof s.battery === 'number' ? s.battery : null,
        };
    }

    async liesDunkel(lichtId: string): Promise<boolean | null> {
        const s = (await this.mit((hue) => hue.sensors.getSensor(lichtId))) as unknown as RohSensor;
        return typeof s.dark === 'boolean' ? s.dark : null;
    }

    /** Nach einem Fehler beim Verbinden wird beim naechsten Mal neu verbunden. */
    private async mit<T>(tu: (hue: HueApiClient) => Promise<T>): Promise<T> {
        this.verbindung ??= api.createLocal(this.host).connect(this.user, undefined, NodeHueBridge.FRIST_MS);
        const verbindung = this.verbindung;
        let hue: HueApiClient;
        try {
            hue = await verbindung;
        } catch (err) {
            if (this.verbindung === verbindung) this.verbindung = null;
            throw err;
        }
        return tu(hue);
    }
}
