/**
 * =========================================================================
 *  ROUTE CALCULATOR — navigatin' the eldritch seas of OpenRouteService
 * =========================================================================
 */

import type { OpenRouteServiceResponse, IsochroneResponse } from './interfaces/openRouteServiceResponse';
import type { TravelStepJson } from './interfaces/bloodhoundTypes';
import type { GeoPoint } from '@martinschmieschek/slopdogs-geo-pact';
import { BloodhoundProfile } from './pacts';
import { SchluesselFehlt, schluesselFehltMeldung, schluesselPlatzhalter, type ApiKeyAnmeldung, type Schluessel } from '../schluessel';

export const ORS_ANMELDUNG: ApiKeyAnmeldung = {
    art: 'apiKey',
    alias: 'ors',
    domains: ['api.openrouteservice.org'],
    wozu: 'Routes and isochrones from OpenRouteService',
};

function brauche(schluessel: Schluessel | undefined, dog: string): Schluessel {
    if (!schluessel) throw new SchluesselFehlt('schluessel_fehlt', ORS_ANMELDUNG.alias, schluesselFehltMeldung(dog, ORS_ANMELDUNG));
    return schluessel;
}

async function orsPost<T>(url: string, body: unknown, schluessel: Schluessel): Promise<T> {
    const response = await schluessel.fetch(url, {
        method: 'POST',
        headers: {
            Authorization: schluesselPlatzhalter(ORS_ANMELDUNG.alias),
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
    });
    if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(`OpenRouteService failed: ${response.status} ${text.slice(0, 200)}`);
    }
    return (await response.json()) as T;
}

const ORS_PROFILE: ReadonlySet<string> = new Set([...Object.values(BloodhoundProfile), 'driving-hgv']);

/**
 * Das Profil steht im Pfad der ORS-URL und kommt aus der Query des Laufs — nur bekannte Profile, kodiert. Sonst koennte
 * eine Query den Pfad wechseln (`../../geocode/...`) und den Schluessel an einen anderen ORS-Endpunkt tragen.
 */
export function orsProfil(profile: string): string {
    if (!ORS_PROFILE.has(profile)) {
        throw new Error(`unbekanntes_profil: "${String(profile).slice(0, 40)}" — erlaubt: ${[...ORS_PROFILE].join(', ')}`);
    }
    return encodeURIComponent(profile);
}

/**
 * Chart a route across n Wegpunkte (mind. start + end). Optionale Zwischenpunkte
 * werden als ORS-coordinates uebergeben (lng/lat im Body — die ORS-Konvention,
 * intern aber immer als GeoPoint mit lat/lng modelliert).
 */
export async function calculateRoute(points: GeoPoint[], profile: string, schluessel?: Schluessel): Promise<OpenRouteServiceResponse> {
    if (points.length < 2) {
        throw new Error('calculateRoute: needs at least start + end (>= 2 points)');
    }
    const key = brauche(schluessel, 'BloodhoundRouteRetriever');
    return orsPost<OpenRouteServiceResponse>(
        `https://api.openrouteservice.org/v2/directions/${orsProfil(profile)}/geojson`,
        { coordinates: points.map((p) => [p.lng, p.lat]) },
        key,
    );
}

/**
 * Summon an isochrone from the roiling depths — POST in den Abyss.
 */
export async function calculateIsochrone(
    lat: number,
    lng: number,
    profile: string,
    range: number,
    schluessel?: Schluessel,
): Promise<IsochroneResponse> {
    const key = brauche(schluessel, 'BloodhoundIsochroneRetriever');
    return orsPost<IsochroneResponse>(
        `https://api.openrouteservice.org/v2/isochrones/${orsProfil(profile)}`,
        { locations: [[lng, lat]], range: [range] },
        key,
    );
}

/**
 * Verarbeite die rohe ORS-Antwort zu einer flachen TravelStep-Liste.
 * Tauscht das ORS-eigene [lng,lat] gegen unsere GeoPoint-Form mit lat/lng.
 */
export function processRouteResponse(response: OpenRouteServiceResponse): TravelStepJson[] {
    const travelSteps: TravelStepJson[] = [];
    const coords = response.features[0].geometry.coordinates;
    const segments = response.features[0].properties.segments;

    segments.forEach((segment) => {
        for (const step of segment.steps) {
            const startCoord = coords[step.way_points[0]];
            const endCoord = coords[step.way_points[step.way_points.length - 1]];
            travelSteps.push({
                startPoint: { lat: startCoord[1], lng: startCoord[0] },
                endPoint: { lat: endCoord[1], lng: endCoord[0] },
                lengthInKm: step.distance / 1000,
                travelDurationInMinutes: step.duration / 60,
                instruction: step.instruction,
            });
        }
    });

    return travelSteps;
}
