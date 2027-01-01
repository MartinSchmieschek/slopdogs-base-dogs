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
    /** Ueberblendung in Zehntelsekunden. */
    readonly transitiontime?: number;
}

export interface IHueBridge {
    lampen(): Promise<HuePlaygroundLightEntry[]>;
    setze(id: string, zustand: HueZustand): Promise<void>;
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
