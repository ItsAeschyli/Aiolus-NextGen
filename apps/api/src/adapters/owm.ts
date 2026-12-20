import type { ProviderHealthStatus, QuantizedCoord } from '@aiolus/shared-types';
import type { ICacheStore } from '../cache/cache.js';
import {
  CircuitBreaker,
  fetchWithResilience,
  httpFetchJson,
  type IProviderAdapter,
  type ResilientFetchResult,
} from './base.js';

export const OWM_ATTRIBUTION = 'OpenWeatherMap (independent point cross-check)';

interface OwmWeatherRaw {
  main?: {
    temp?: number;
    feels_like?: number;
    humidity?: number;
  };
  wind?: {
    speed?: number; // m/s
    gust?: number; // m/s
  };
  rain?: {
    '1h'?: number;
  };
  dt?: number;
}

interface OwmAirPollutionRaw {
  list?: Array<{
    dt?: number;
    components?: {
      pm2_5?: number;
      pm10?: number;
      o3?: number;
      no2?: number;
      so2?: number;
    };
  }>;
}

export interface OwmCrossCheckSnapshot {
  fetchedAt: string;
  temperatureC: number | null;
  relativeHumidityPct: number | null;
  sustainedWindKmh: number | null;
  windGustKmh: number | null;
  rain1hMm: number | null;
  pm25UgM3: number | null;
  pm10UgM3: number | null;
  ozoneUgM3: number | null;
  no2UgM3: number | null;
}

export interface OwmAdapterDeps {
  cache: ICacheStore;
  apiKey?: string;
  fetchFn?: typeof fetch;
  now?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
}

/**
 * Independent OpenWeatherMap cross-check adapter.
 * Used ONLY in `/api/v1/hazard/point` (NEVER in `/api/v1/hazard/batch`).
 */
export class OwmCrossCheckAdapter
  implements IProviderAdapter<QuantizedCoord, OwmCrossCheckSnapshot>
{
  readonly id = 'owm';
  readonly name = 'OpenWeatherMap';
  readonly attribution = OWM_ATTRIBUTION;
  readonly ttlMs = 30 * 60_000;
  readonly maxStaleMs = 3 * 60 * 60_000;

  private readonly cache: ICacheStore;
  private readonly apiKey?: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly sleepFn?: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  readonly breaker: CircuitBreaker;
  private readonly inFlight = new Map<string, Promise<ResilientFetchResult<OwmCrossCheckSnapshot>>>();

  constructor(deps: OwmAdapterDeps) {
    this.cache = deps.cache;
    this.apiKey = deps.apiKey?.trim() || undefined;
    this.fetchFn = deps.fetchFn ?? globalThis.fetch;
    this.now = deps.now ?? (() => Date.now());
    this.sleepFn = deps.sleepFn;
    this.timeoutMs = deps.timeoutMs ?? 4500;
    this.breaker = new CircuitBreaker({ now: this.now });
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  async fetch(coord: QuantizedCoord, signal?: AbortSignal): Promise<OwmCrossCheckSnapshot> {
    if (!this.apiKey) {
      throw new Error('OWM_API_KEY is not configured');
    }

    const weatherUrl = new URL('https://api.openweathermap.org/data/2.5/weather');
    weatherUrl.searchParams.set('lat', coord.lat.toFixed(4));
    weatherUrl.searchParams.set('lon', coord.lon.toFixed(4));
    weatherUrl.searchParams.set('units', 'metric');
    weatherUrl.searchParams.set('appid', this.apiKey);

    const aqUrl = new URL('https://api.openweathermap.org/data/2.5/air_pollution');
    aqUrl.searchParams.set('lat', coord.lat.toFixed(4));
    aqUrl.searchParams.set('lon', coord.lon.toFixed(4));
    aqUrl.searchParams.set('appid', this.apiKey);

    const [weather, aq] = await Promise.all([
      httpFetchJson<OwmWeatherRaw>(this.fetchFn, weatherUrl.toString(), {
        headers: { Accept: 'application/json' },
        signal,
      }),
      httpFetchJson<OwmAirPollutionRaw>(this.fetchFn, aqUrl.toString(), {
        headers: { Accept: 'application/json' },
        signal,
      }).catch(() => null),
    ]);

    const aqEntry = aq?.list?.[0]?.components;
    const windMs = typeof weather.wind?.speed === 'number' && Number.isFinite(weather.wind.speed)
      ? weather.wind.speed
      : null;
    const gustMs = typeof weather.wind?.gust === 'number' && Number.isFinite(weather.wind.gust)
      ? weather.wind.gust
      : null;

    return {
      fetchedAt: new Date(this.now()).toISOString(),
      temperatureC: finiteOrNull(weather.main?.temp),
      relativeHumidityPct: finiteOrNull(weather.main?.humidity),
      sustainedWindKmh: windMs !== null ? finiteOrNull(windMs * 3.6) : null,
      windGustKmh: gustMs !== null ? finiteOrNull(gustMs * 3.6) : null,
      rain1hMm: finiteOrNull(weather.rain?.['1h']),
      pm25UgM3: finiteOrNull(aqEntry?.pm2_5),
      pm10UgM3: finiteOrNull(aqEntry?.pm10),
      ozoneUgM3: finiteOrNull(aqEntry?.o3),
      no2UgM3: finiteOrNull(aqEntry?.no2),
    };
  }

  async fetchResilient(coord: QuantizedCoord): Promise<ResilientFetchResult<OwmCrossCheckSnapshot>> {
    if (!this.apiKey) {
      return { ok: false, reason: 'unconfigured' };
    }

    return fetchWithResilience({
      cache: this.cache,
      cacheKey: `owm:point:${coord.cellId}`,
      ttlMs: this.ttlMs,
      maxStaleMs: this.maxStaleMs,
      breaker: this.breaker,
      inFlight: this.inFlight,
      timeoutMs: this.timeoutMs,
      now: this.now,
      sleepFn: this.sleepFn,
      fetcher: (signal) => this.fetch(coord, signal),
    });
  }

  healthCheck(): ProviderHealthStatus {
    return this.breaker.toProviderHealthStatus({
      id: this.id,
      name: this.name,
      attribution: this.attribution,
      ttlMs: this.ttlMs,
      maxStaleMs: this.maxStaleMs,
      unconfigured: !this.apiKey,
      disabledReason: 'Unconfigured (OWM_API_KEY not set).',
    });
  }
}
