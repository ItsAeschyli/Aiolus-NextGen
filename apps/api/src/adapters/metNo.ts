import type {
  Horizon,
  ProviderHealthStatus,
  QuantizedCoord,
} from '@aiolus/shared-types';
import type { ICacheStore } from '../cache/cache.js';
import {
  CircuitBreaker,
  fetchWithResilience,
  httpFetchJson,
  type IProviderAdapter,
  type ResilientFetchResult,
} from './base.js';
import { horizonToOffsetHours } from './openMeteo.js';

export const MET_NO_ATTRIBUTION = 'MET Norway (CC BY 4.0)';
export const MET_NO_USER_AGENT = 'AiolusClimateRisk/1.0 (https://github.com/aiolus-climate)';

export interface MetNoTimeseriesEntry {
  time?: string;
  data?: {
    instant?: {
      details?: {
        air_temperature?: number;
        relative_humidity?: number;
        wind_speed?: number; // m/s
      };
    };
    next_1_hours?: {
      details?: {
        precipitation_amount?: number;
      };
    };
    next_6_hours?: {
      details?: {
        precipitation_amount?: number;
      };
    };
  };
}

export interface MetNoCompactRaw {
  properties?: {
    meta?: {
      updated_at?: string;
    };
    timeseries?: MetNoTimeseriesEntry[];
  };
}

export interface MetNoSnapshot {
  observedAt: string | null;
  tempC: number | null;
  rhPct: number | null;
  windKmh: number | null;
  precip1hMm: number | null;
}

export interface MetNoAdapterDeps {
  cache: ICacheStore;
  fetchFn?: typeof fetch;
  now?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
}

export function normalizeMetNoCompact(
  raw: MetNoCompactRaw,
  horizon: Horizon,
  nowMs: number = Date.now(),
): MetNoSnapshot {
  const series = Array.isArray(raw.properties?.timeseries) ? raw.properties.timeseries : [];
  if (series.length === 0) {
    return {
      observedAt: null,
      tempC: null,
      rhPct: null,
      windKmh: null,
      precip1hMm: null,
    };
  }

  const targetMs = nowMs + horizonToOffsetHours(horizon) * 3600_000;
  let bestEntry = series[0];
  let bestDiff = Number.POSITIVE_INFINITY;

  for (const entry of series) {
    if (!entry?.time) {
      continue;
    }
    const ts = Date.parse(entry.time);
    if (Number.isNaN(ts)) {
      continue;
    }
    const diff = Math.abs(ts - targetMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestEntry = entry;
    }
  }

  const instant = bestEntry?.data?.instant?.details;
  const windMs =
    typeof instant?.wind_speed === 'number' && Number.isFinite(instant.wind_speed)
      ? instant.wind_speed
      : null;

  const precip1h = finiteOrNull(bestEntry?.data?.next_1_hours?.details?.precipitation_amount);
  const precip6h = finiteOrNull(bestEntry?.data?.next_6_hours?.details?.precipitation_amount);

  return {
    observedAt: bestEntry?.time ?? raw.properties?.meta?.updated_at ?? null,
    tempC: finiteOrNull(instant?.air_temperature),
    rhPct: finiteOrNull(instant?.relative_humidity),
    windKmh: windMs !== null ? finiteOrNull(windMs * 3.6) : null,
    precip1hMm: precip1h ?? (precip6h !== null ? finiteOrNull(precip6h / 6) : null),
  };
}

export class MetNorwayAdapter implements IProviderAdapter<QuantizedCoord, MetNoCompactRaw> {
  readonly id = 'met-norway';
  readonly name = 'MET Norway Locationforecast 2.0';
  readonly attribution = MET_NO_ATTRIBUTION;
  readonly ttlMs = 30 * 60_000;
  readonly maxStaleMs = 3 * 60 * 60_000;

  private readonly cache: ICacheStore;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly sleepFn?: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  readonly breaker: CircuitBreaker;
  private readonly inFlight = new Map<string, Promise<ResilientFetchResult<MetNoCompactRaw>>>();

  constructor(deps: MetNoAdapterDeps) {
    this.cache = deps.cache;
    this.fetchFn = deps.fetchFn ?? globalThis.fetch;
    this.now = deps.now ?? (() => Date.now());
    this.sleepFn = deps.sleepFn;
    this.timeoutMs = deps.timeoutMs ?? 5000;
    this.breaker = new CircuitBreaker({ now: this.now });
  }

  async fetch(coord: QuantizedCoord, signal?: AbortSignal): Promise<MetNoCompactRaw> {
    const url = new URL('https://api.met.no/weatherapi/locationforecast/2.0/compact');
    url.searchParams.set('lat', coord.lat.toFixed(4));
    url.searchParams.set('lon', coord.lon.toFixed(4));

    return httpFetchJson<MetNoCompactRaw>(this.fetchFn, url.toString(), {
      headers: {
        Accept: 'application/json',
        'User-Agent': MET_NO_USER_AGENT,
      },
      signal,
    });
  }

  async fetchResilient(coord: QuantizedCoord): Promise<ResilientFetchResult<MetNoCompactRaw>> {
    return fetchWithResilience({
      cache: this.cache,
      cacheKey: `metno:compact:${coord.cellId}`,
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
    });
  }
}
