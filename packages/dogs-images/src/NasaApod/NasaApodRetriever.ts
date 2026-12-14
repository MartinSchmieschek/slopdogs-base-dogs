import { Dog, IHuntingDog, IHuntingSeason, type ICacheHandler, type ICacheable } from '@martinschmieschek/slopdogs-core';
import { getNasaApod } from './nasaApodApiClient';
import type { NasaApodResult } from './interfaces/nasaApodTypes';
import { NasaApodQueryPact, type NasaApodQuery } from './pacts';
import { holeSchluessel, type ApiKeyAnmeldung, type SchluesselLaufKontext } from '../schluessel';

const APOD_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export class NasaApodRetriever extends Dog<NasaApodResult> implements ICacheable {
    /** Der Schluessel kommt je Lauf aus dem Kontext (core >= 0.3.6), nie aus der Server-Env. */
    static readonly anmeldung: readonly ApiKeyAnmeldung[] = [
        { art: 'apiKey', alias: 'nasa', domains: ['api.nasa.gov'], wozu: 'NASA Astronomy Picture of the Day' },
    ];

    private cacheHandler?: ICacheHandler;
    private kontext?: SchluesselLaufKontext;

    setLaufKontext(kontext: SchluesselLaufKontext): void {
        this.kontext = kontext;
    }

    setCacheHandler(handler: ICacheHandler): void {
        this.cacheHandler = handler;
    }

    get name(): string {
        return NasaApodRetriever.name;
    }

    get description(): string {
        return 'NASA Astronomy Picture of the Day (APOD) — Requires a NASA API key (alias nasa) under Keys & connections.';
    }

    get icon(): string | undefined {
        return '\uD83C\uDF0C';
    }

    get required(): (new (...args: any[]) => IHuntingDog<unknown>)[] {
        return [NasaApodQueryPact];
    }

    get optional(): (new (...args: any[]) => IHuntingDog<unknown>)[] {
        return [];
    }

    protected yieldCollectorFactory = async (season: IHuntingSeason): Promise<NasaApodResult> => {
        const schluessel = await holeSchluessel(this.kontext, this.name, NasaApodRetriever.anmeldung[0]);
        const queryDog = season.exhausted.find((d) => this.matchesParent(NasaApodQueryPact, d));
        const query = (queryDog?.collected as NasaApodQuery | undefined) ?? {};
        const hd = query.hd ?? false;
        const key = `nasa-apod:${query.date ?? 'today'}:${hd}`;
        if (this.cacheHandler) {
            return this.cacheHandler.getOrFetch(key, APOD_CACHE_TTL_MS, () => getNasaApod(query.date, hd, schluessel));
        }
        return getNasaApod(query.date, hd, schluessel);
    };
}
