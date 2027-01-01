/**
 * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
 *  Arr, this be the snapshot conjurer — it reads all lanterns from the
 *  local Hue-Bridge via HTTPS (node-hue-api v5) and maps their raw
 *  forms into entries fit fer the crew's manifest.
 *  "To cosmic forms from tangent planes, we end as we began."
 * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
 */
import { api } from 'node-hue-api';
import type { HueLightKind, HuePlaygroundLightEntry, HuePlaygroundSnapshot } from './types';
import { wrapHueApiError } from './hueBridgeErrors';

/** The Bridge client of node-hue-api. */
export type HueApiClient = Awaited<ReturnType<ReturnType<typeof api.createLocal>['connect']>>;

interface RawState {
    on?: boolean;
    bri?: number;
    reachable?: boolean;
    xy?: unknown;
    ct?: unknown;
    colormode?: string;
}

/** The kind of a lantern: by its Hue type, for unknown types by what its state carries. */
function kindOf(type: string, state: RawState | undefined): HueLightKind {
    const t = type.toLowerCase();
    if (t.includes('on/off')) return 'plug';
    if (t.includes('color light') || Array.isArray(state?.xy)) return 'color';
    if (t.includes('color temperature') || typeof state?.ct === 'number') return 'ambiance';
    return typeof state?.bri === 'number' ? 'white' : 'plug';
}

function colorOf(kind: HueLightKind, state: RawState | undefined): Pick<HuePlaygroundLightEntry, 'xy' | 'ct'> {
    const xy = state?.xy;
    if (kind === 'color' && state?.colormode !== 'ct' && Array.isArray(xy) && typeof xy[0] === 'number' && typeof xy[1] === 'number')
        return { xy: [xy[0], xy[1]] };
    return (kind === 'color' || kind === 'ambiance') && typeof state?.ct === 'number' ? { ct: state.ct } : {};
}

/** Map a raw lantern from the Bridge's unknowable depths into a readable entry. */
function mapLight(raw: unknown, rooms: ReadonlyMap<string, string>): HuePlaygroundLightEntry {
    const L = raw as {
        id?: string | number;
        name?: string;
        type?: string;
        uniqueid?: string;
        state?: RawState;
    };
    const state = L.state;
    const bri = state?.bri;
    const kind = kindOf(String(L.type ?? ''), state);
    return {
        id: L.id ?? '',
        name: String(L.name ?? ''),
        on: Boolean(state?.on),
        bri: typeof bri === 'number' ? bri : null,
        room: rooms.get(String(L.id)) ?? '',
        reachable: state?.reachable !== false,
        kind,
        ...colorOf(kind, state),
        ...(L.uniqueid !== undefined ? { uniqueid: L.uniqueid } : {}),
    };
}

/** The Hue room of each lantern id. Throws on a group of a kind node-hue-api does not know — callers go on without room names. */
export async function leseRaeume(hueApi: HueApiClient): Promise<Map<string, string>> {
    const groups = await hueApi.groups.getAll();
    const rooms = new Map<string, string>();
    for (const raw of groups as unknown[]) {
        const g = raw as { type?: string; name?: string; lights?: Array<string | number> };
        if (g.type === 'Room') for (const id of g.lights ?? []) rooms.set(String(id), String(g.name ?? ''));
    }
    return rooms;
}

/** All lanterns with the name of their Hue room. */
export async function leseLampen(hueApi: HueApiClient, rooms: ReadonlyMap<string, string>): Promise<HuePlaygroundLightEntry[]> {
    return (await hueApi.lights.getAll()).map((light) => mapLight(light, rooms));
}

/**
 * Fetch all lanterns from the local Hue-Bridge — peer into the abyss, matey,
 * and plunder every illuminated soul ye find anchored there.
 * "Through endless faces, countless forms, a multitude unfolds."
 */
export async function fetchHueBridgeSnapshot(bridgeHost: string, bridgeUser: string): Promise<HuePlaygroundSnapshot> {
    const trimmedHost = bridgeHost.trim();
    const trimmedUser = bridgeUser.trim();
    if (!trimmedHost) {
        throw new Error('HuePlaygroundRetriever: bridgehost is missing or empty — the anchor coordinates be lost to the void!');
    }
    if (!trimmedUser) {
        throw new Error('HuePlaygroundRetriever: bridgeuser is missing or empty — ye cannot board the Bridge without a name, matey!');
    }

    try {
        const hueApi = await api.createLocal(trimmedHost).connect(trimmedUser);
        const lights = await leseLampen(hueApi, await leseRaeume(hueApi).catch(() => new Map<string, string>()));
        return { bridgeHost: trimmedHost, lights };
    } catch (e: unknown) {
        throw wrapHueApiError(e, 'HuePlaygroundRetriever (Snapshot)', trimmedHost);
    }
}
