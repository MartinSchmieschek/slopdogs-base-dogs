/**
 * Pruefung der Eingaben (Form und Laengen) fuer Routen und Werkzeuge des Plugins; Rechte und Grenzen rechnet der Server.
 */

import type { ProjektBindungsArt, ProjektPluginAntwort } from '../typen';

const GRENZE_TITEL = 120;
const GRENZE_KENNEL = 200;
const GRENZE_ARTEN = 30;
const GRENZE_ART_NAME = 40;
export const BINDUNGSARTEN: readonly string[] = ['voll', 'lesen', 'eingang', 'gemini', 'lauscher'];

export type Eingabe<T> = { readonly ok: true; readonly wert: T } | { readonly ok: false; readonly antwort: ProjektPluginAntwort };

function ungueltig(text: string): { ok: false; antwort: ProjektPluginAntwort } {
    return { ok: false, antwort: { status: 400, json: { fehler: 'ungueltig', text } } };
}

function objekt(body: unknown): Record<string, unknown> {
    return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

/** Ein nicht leerer Titel bis 120 Zeichen (getrimmt). */
export function titelAus(body: unknown): Eingabe<string> {
    const titel = objekt(body).titel;
    if (typeof titel !== 'string' || !titel.trim()) return ungueltig('A title is required.');
    if (titel.trim().length > GRENZE_TITEL) return ungueltig(`The title may have at most ${GRENZE_TITEL} characters.`);
    return { ok: true, wert: titel.trim() };
}

export function kennelAus(wert: unknown): Eingabe<string> {
    if (typeof wert !== 'string' || !wert.trim() || wert.length > GRENZE_KENNEL) return ungueltig('A kennel is required.');
    return { ok: true, wert: wert.trim() };
}

/** `{ titel?, einstellung? }`: mindestens eins; die Werte der Einstellung prueft der Server. */
export function aenderungAus(body: unknown): Eingabe<{ titel?: string; einstellung?: Readonly<Record<string, unknown>> }> {
    const b = objekt(body);
    const aus: { titel?: string; einstellung?: Readonly<Record<string, unknown>> } = {};
    if (b.titel !== undefined) {
        const titel = titelAus(b);
        if (!titel.ok) return titel;
        aus.titel = titel.wert;
    }
    if (b.einstellung !== undefined) {
        if (typeof b.einstellung !== 'object' || b.einstellung === null || Array.isArray(b.einstellung))
            return ungueltig('The settings must be an object.');
        aus.einstellung = b.einstellung as Record<string, unknown>;
    }
    return aus.titel === undefined && aus.einstellung === undefined ? ungueltig('Nothing to change.') : { ok: true, wert: aus };
}

/** `{ kennel, art, arten? }`: `arten` nur eine kurze Liste von Namen (die Namen prueft der Server) oder null. */
export function bindungAus(body: unknown): Eingabe<{ kennel: string; art: ProjektBindungsArt; arten?: readonly string[] | null }> {
    const b = objekt(body);
    const kennel = kennelAus(b.kennel);
    if (!kennel.ok) return kennel;
    if (typeof b.art !== 'string' || !BINDUNGSARTEN.includes(b.art))
        return ungueltig(`The kind must be one of ${BINDUNGSARTEN.join(', ')}.`);
    const art = b.art as ProjektBindungsArt;
    if (b.arten === undefined || b.arten === null)
        return { ok: true, wert: { kennel: kennel.wert, art, ...(b.arten === null ? { arten: null } : {}) } };
    if (
        !Array.isArray(b.arten) ||
        b.arten.length > GRENZE_ARTEN ||
        b.arten.some((x) => typeof x !== 'string' || !x || x.length > GRENZE_ART_NAME)
    ) {
        return ungueltig('The event kinds must be a short list of names.');
    }
    return { ok: true, wert: { kennel: kennel.wert, art, arten: b.arten as string[] } };
}
