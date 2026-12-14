/**
 * =========================================================================
 *  BLOODHOUND ISOCHRONE RETRIEVER — the reach of the void made manifest
 * =========================================================================
 *
 *  Arr, this vessel charts the boundaries of how far a soul can wander
 *  within a given time — like the creeping edge of an eldritch horror
 *  expandin' across the deep. Its heralds are the stars it fells, the
 *  sky and Earth aflame with isochrone polygons of dread.
 *
 *  From brooding gulfs are we beheld, by that which bears no name —
 *  and so too does this retriever gaze into the abyss of
 *  OpenRouteService, returnin' geometries no mortal was meant to see.
 *
 *  To cosmic madness laws submit, though stalwart minds entreat.
 * =========================================================================
 */

import {
    Dog,
    IHuntingDog,
    IHuntingSeason,
    type ICacheHandler,
    type ICacheable,
    geoBucketKey,
    GEO_CACHE_TTL_OSM_MS,
} from '@martinschmieschek/slopdogs-core';
import { BloodhoundIsochronePact, BloodhoundProfile, DEFAULT_BLOODHOUND_PROFILE, type BloodhoundIsochroneInput } from './pacts';
import { calculateIsochrone } from './routeCalculator';
import { holeSchluessel, type ApiKeyAnmeldung, type SchluesselLaufKontext } from '../schluessel';
import type { BloodhoundIsochroneResult, IsochroneFeatureResult } from './interfaces/bloodhoundTypes';

/**
 * Arr, the BloodhoundIsochroneRetriever — a cursed hound that charts the reach
 * of the void made manifest! From brooding gulfs it summons isochrone polygons,
 * revealin' how far a soul can wander before the eldritch deep reclaims 'em.
 * Through endless faces countless forms, this vessel plunders boundaries
 * from the OpenRouteService abyss, where corporeal laws be unwritten.
 */
export class BloodhoundIsochroneRetriever extends Dog<BloodhoundIsochroneResult> implements ICacheable {
    /** Der Schluessel kommt je Lauf aus dem Kontext (core >= 0.3.6), nie aus der Server-Env. */
    static readonly anmeldung: readonly ApiKeyAnmeldung[] = [
        {
            art: 'apiKey',
            alias: 'ors',
            domains: ['api.openrouteservice.org'],
            wozu: 'Routes and isochrones from OpenRouteService',
        },
    ];

    private cacheHandler?: ICacheHandler;
    private kontext?: SchluesselLaufKontext;

    setLaufKontext(kontext: SchluesselLaufKontext): void {
        this.kontext = kontext;
    }

    setCacheHandler(handler: ICacheHandler): void {
        this.cacheHandler = handler;
    }

    /** Arr, the name by which the abyss knows this cursed hound */
    get name(): string {
        return BloodhoundIsochroneRetriever.name;
    }

    get description(): string {
        return 'Calculates reachability polygons (isochrones) from a center point via OpenRouteService. Requires an OpenRouteService API key (alias ors) under Keys & connections.';
    }

    /** The sigil of our vessel, glimpsed in luminous space of blackened stars */
    get icon(): string | undefined {
        return '\u23F1\uFE0F';
    }

    /** The pacts we be bound to — eldritch accords no crew member can escape */
    get required(): (new (...args: any[]) => IHuntingDog<unknown>)[] {
        return [BloodhoundIsochronePact];
    }

    /** No optional horrors today, matey — the void demands nothing more */
    get optional(): (new (...args: any[]) => IHuntingDog<unknown>)[] {
        return [];
    }

    /** Carry the movement profiles into the VM so SerializedDog children can use them */
    getVmContextContributions(): Record<string, any> {
        return {
            BloodhoundProfile,
            DEFAULT_BLOODHOUND_PROFILE,
        };
    }

    /**
     * Arr, here we plunder the isochrone from the deep!
     * Corporeal laws are unwritten as suns and love retreat —
     * coordinates be swapped, for the abyss speaks in [lng, lat]
     * but we mortal crew prefer [lat, lng].
     */
    protected yieldCollectorFactory = async (season: IHuntingSeason): Promise<BloodhoundIsochroneResult> => {
        const schluessel = await holeSchluessel(this.kontext, this.name, BloodhoundIsochroneRetriever.anmeldung[0]);
        const queryDog = season.exhausted.find((d) => this.matchesParent(BloodhoundIsochronePact, d));
        const input: BloodhoundIsochroneInput = (queryDog?.collected as BloodhoundIsochroneInput | undefined) ?? {
            lat: '',
            lng: '',
            range: '',
        };

        const lat = parseFloat(input.lat);
        const lng = parseFloat(input.lng);
        const profile = input.profile ?? DEFAULT_BLOODHOUND_PROFILE;
        const range = parseInt(input.range, 10);

        // If the coordinates be lost to the void, we cannot sail — abandon ship!
        if (isNaN(lat) || isNaN(lng) || isNaN(range)) {
            throw new Error('BloodhoundIsochroneRetriever: Missing required params (lat, lng, range)');
        }

        // Der Isochrone-Radius haengt von range ab; wir bucketen den Startpunkt
        // auf einem 100 m-Grid, sodass GPS-Jitter das Cache-Hit nicht zerschlaegt.
        const key = geoBucketKey('isochrone', lat, lng, 100, {
            extras: { profile, range: String(range) },
        });

        const fetchIsochrone = async (): Promise<BloodhoundIsochroneResult> => {
            const response = await calculateIsochrone(lat, lng, profile, range, schluessel);

            const features: IsochroneFeatureResult[] = response.features.map((feature) => ({
                coordinates: feature.geometry.coordinates[0].map((coord) => ({ lat: coord[1], lng: coord[0] })),
                value: feature.properties.value,
                center: { lat: feature.properties.center[1], lng: feature.properties.center[0] },
            }));

            return { features, raw: response };
        };

        if (this.cacheHandler) {
            return this.cacheHandler.getOrFetch(key, GEO_CACHE_TTL_OSM_MS, fetchIsochrone);
        }
        return fetchIsochrone();
    };
}
