/**
 * Was das Plugin `hue` vom Server braucht und ihm gibt. Strukturell nachgebaut (core 0.3.9), damit das Paket auch gegen aeltere
 * core-Versionen baut; siehe `dogPlugin.ts` in slopdogs-core.
 */

export const HUE_PLUGIN_VERSION = 1;

/** Wie `IPluginSpeicher`, nur was hier gebraucht wird. */
export interface HueSpeicher {
    get(schluessel: string): Promise<unknown>;
    set(schluessel: string, wert: unknown): Promise<void>;
}

export interface HuePluginHost {
    log(stufe: 'info' | 'warn', text: string): void;
    now(): number;
    speicherGlobal?(): HueSpeicher;
}

export interface HuePluginAnfrage {
    readonly body: unknown;
    readonly nutzerId: string | null;
}

export interface HuePluginAntwort {
    readonly status: number;
    readonly json: unknown;
    readonly seite?: { readonly art: 'html' | 'javascript' | 'css'; readonly inhalt: string };
}

export interface HuePluginRoute {
    readonly methode: 'GET' | 'POST' | 'PUT';
    readonly pfad: string;
    readonly anmeldung: 'pflicht';
    readonly nurSitzung: true;
    behandle(anfrage: HuePluginAnfrage): Promise<HuePluginAntwort>;
}

export interface HuePluginInstanz {
    readonly routen?: readonly HuePluginRoute[];
    start?(): Promise<void>;
    /** Der Server faehrt herunter. */
    schliesse?(): Promise<void>;
}

export interface HueDogPlugin {
    readonly version: 1;
    readonly name: string;
    erzeuge(host: HuePluginHost): HuePluginInstanz;
}
