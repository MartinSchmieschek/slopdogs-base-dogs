import { Dog, IHuntingDog, IHuntingSeason, type ICacheHandler, type ICacheable } from '@martinschmieschek/slopdogs-core';
import { queryCoinGecko } from './coinGeckoApiClient';
import type { CoinGeckoResult } from './interfaces/coinGeckoTypes';
import { CoinGeckoQueryPact, type CoinGeckoQuery } from './pacts';
import { holeSchluessel, type ApiKeyAnmeldung, type SchluesselLaufKontext } from '../schluessel';

/** Preise variieren sekuendlich — aber CoinGecko rate-limited hart; 60s Cache ist ein Kompromiss. */
const CG_CACHE_TTL_MS = 60 * 1000;

export class CoinGeckoRetriever extends Dog<CoinGeckoResult> implements ICacheable {
    /** Der Schluessel kommt je Lauf aus dem Kontext (core >= 0.3.6), nie aus der Server-Env. */
    static readonly anmeldung: readonly ApiKeyAnmeldung[] = [
        {
            art: 'apiKey',
            alias: 'coingecko',
            domains: ['api.coingecko.com'],
            wozu: 'Coin prices and market data from the CoinGecko demo API',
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

    get name(): string {
        return CoinGeckoRetriever.name;
    }

    get description(): string {
        return 'CoinGecko: Krypto-Preise, Markets, Coin-Details, Trending, Global-Stats, Suche. Requires a CoinGecko demo API key (alias coingecko) under Keys & connections.';
    }

    get icon(): string | undefined {
        return '\uD83E\uDD8E';
    }

    get required(): (new (...args: any[]) => IHuntingDog<unknown>)[] {
        return [CoinGeckoQueryPact];
    }

    get optional(): (new (...args: any[]) => IHuntingDog<unknown>)[] {
        return [];
    }

    protected yieldCollectorFactory = async (season: IHuntingSeason): Promise<CoinGeckoResult> => {
        const schluessel = await holeSchluessel(this.kontext, this.name, CoinGeckoRetriever.anmeldung[0]);
        const queryDog = season.exhausted.find((d) => this.matchesParent(CoinGeckoQueryPact, d));
        const query = (queryDog?.collected as CoinGeckoQuery | undefined) ?? {};
        const mode = (query.mode ?? 'price').toLowerCase();
        const ids = query.ids ?? 'bitcoin';
        const vs = query.vs ?? 'usd';
        const q = query.q ?? '';
        const perPage = query.perPage ?? 10;
        const page = query.page ?? 1;
        const includeChange = query.includeChange ?? true;

        const key = `coingecko:${mode}:${ids.toLowerCase()}:${vs.toLowerCase()}:${q.toLowerCase()}:${perPage}:${page}:${includeChange}`;
        if (this.cacheHandler) {
            return this.cacheHandler.getOrFetch(key, CG_CACHE_TTL_MS, () =>
                queryCoinGecko(mode, ids, vs, q, perPage, page, includeChange, schluessel),
            );
        }
        return queryCoinGecko(mode, ids, vs, q, perPage, page, includeChange, schluessel);
    };
}
