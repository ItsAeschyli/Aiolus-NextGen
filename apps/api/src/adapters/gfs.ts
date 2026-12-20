import type {
  Horizon,
  HorizonSeriesPoint,
  ProviderHealthStatus,
  QuantizedCoord,
} from '@aeolus/shared-types';
import type { ICacheStore } from '../cache/cache.js';
import {
  CircuitBreaker,
  fetchWithResilience,
  httpFetchJson,
  type IProviderAdapter,
  type ResilientFetchResult,
} from './base.js';
import {
  horizonToOffsetHours,
  type NormalizedForecastSnapshot,
} from './openMeteo.js';

export const NOAA_GFS_ATTRIBUTION =
  'NOAA NCEP GFS via Open-Meteo (Public Domain / CC BY 4.0 non-commercial)';

export const GFS_HOURLY_VARS = [
  'temperature_2m',
  'apparent_temperature',
  'precipitation',
  'wind_speed_10m',
  'wind_gusts_10m',
  'cape',
  'lifted_index',
  'convective_inhibition',
  'wind_speed_500hPa',
  'wind_direction_500hPa',
] as const;

export interface NoaaGfsRaw {
  latitude: number;
  longitude: number;
  hourly?: {
    time: string[];
    temperature_2m?: Array<number | null>;
    apparent_temperature?: Array<number | null>;
    precipitation?: Array<number | null>;
    wind_speed_10m?: Array<number | null>;
    wind_gusts_10m?: Array<number | null>;
    cape?: Array<number | null>;
    lifted_index?: Array<number | null>;
    convective_inhibition?: Array<number | null>;
    wind_speed_500hPa?: Array<number | null>;
    wind_direction_500hPa?: Array<number | null>;
  };
}

export interface GfsAdapterDeps {
  cache: ICacheStore;
  fetchFn?: typeof fetch;
  now?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function findNowHourIndex(times: string[], nowMs: number): number {
  if (times.length === 0) {
    return 0;
  }
  let best = -1;
  for (let i = 0; i < times.length; i += 1) {
    const raw = times[i];
    if (!raw) {
      continue;
    }
    const parsed = Date.parse(raw.endsWith('Z') ? raw : `${raw}Z`);
    if (!Number.isNaN(parsed) && parsed <= nowMs) {
      best = i;
    }
  }
  return best >= 0 ? best : 0;
}

function sumWindow(
  values: Array<number | null> | undefined,
  endIndex: number,
  windowHours: number,
): number | null {
  if (!values || values.length === 0) {
    return null;
  }
  const start = Math.max(0, endIndex - windowHours + 1);
  let sum = 0;
  let valid = 0;
  for (let i = start; i <= endIndex && i < values.length; i += 1) {
    const v = values[i];
    if (typeof v === 'number' && Number.isFinite(v)) {
      sum += v;
      valid += 1;
    }
  }
  return valid > 0 ? round1(sum) : null;
}

/**
 * Normalizes a NOAA NCEP GFS response into the standard `NormalizedForecastSnapshot`
 * so GFS can power both independent cross-checks AND automatic fallback when primary
 * Open-Meteo Forecast fails.
 */
export function normalizeNoaaGfs(
  raw: NoaaGfsRaw,
  horizon: Horizon,
  nowMs: number = Date.now(),
): NormalizedForecastSnapshot {
  const hourly = raw.hourly;
  const times = hourly?.time ?? [];
  const nowIdx = findNowHourIndex(times, nowMs);
  const offset = horizonToOffsetHours(horizon);
  const targetIdx = Math.min(Math.max(0, times.length - 1), nowIdx + offset);

  const series: HorizonSeriesPoint[] = [];
  if (times.length > 0) {
    const spanHours = horizon === '+7d' ? 168 : horizon === '+72h' ? 72 : 24;
    const step = spanHours > 24 ? Math.max(1, Math.floor(spanHours / 24)) : 1;
    const endIdx = Math.min(times.length - 1, nowIdx + spanHours);
    for (let i = nowIdx; i <= endIdx; i += step) {
      const ts = times[i];
      if (!ts) {
        continue;
      }
      series.push({
        timestamp: ts.endsWith('Z') ? ts : `${ts}Z`,
        tempC: finiteOrNull(hourly?.temperature_2m?.[i]),
        apparentTempC: finiteOrNull(hourly?.apparent_temperature?.[i]),
        precipMm: finiteOrNull(hourly?.precipitation?.[i]),
        windGustKmh: finiteOrNull(hourly?.wind_gusts_10m?.[i]),
        pm25UgM3: null,
      });
    }
  }

  const rawObserved = times[targetIdx];
  const observedAt = rawObserved
    ? rawObserved.endsWith('Z')
      ? rawObserved
      : `${rawObserved}Z`
    : null;

  return {
    observedAt,
    temperatureC: finiteOrNull(hourly?.temperature_2m?.[targetIdx]),
    apparentTemperatureC: finiteOrNull(hourly?.apparent_temperature?.[targetIdx]),
    relativeHumidityPct: null,
    dewPointC: null,
    sustainedWindKmh: finiteOrNull(hourly?.wind_speed_10m?.[targetIdx]),
    windGustKmh: finiteOrNull(hourly?.wind_gusts_10m?.[targetIdx]),
    bulkShear06Ms: null,
    rain1hMm: finiteOrNull(hourly?.precipitation?.[targetIdx]),
    rain3hMm: sumWindow(hourly?.precipitation, targetIdx, 3),
    rain6hMm: sumWindow(hourly?.precipitation, targetIdx, 6),
    rain24hMm: sumWindow(hourly?.precipitation, targetIdx, 24),
    rain72hMm: sumWindow(hourly?.precipitation, targetIdx, 72),
    soilMoistureIndex: null,
    capeJKg: finiteOrNull(hourly?.cape?.[targetIdx]),
    liftedIndexC: finiteOrNull(hourly?.lifted_index?.[targetIdx]),
    cinJKg: finiteOrNull(hourly?.convective_inhibition?.[targetIdx]),
    freezingLevelHeightM: null,
    shortwaveRadiationWm2: null,
    uvIndex: null,
    minNightTemperatureC: null,
    dailyMaxTempC: null,
    consecutiveHotDays: null,
    series,
  };
}

export class NoaaGfsAdapter implements IProviderAdapter<QuantizedCoord, NoaaGfsRaw> {
  readonly id = 'noaa-gfs';
  readonly name = 'NOAA NCEP GFS';
  readonly attribution = NOAA_GFS_ATTRIBUTION;
  readonly ttlMs = 30 * 60_000;
  readonly maxStaleMs = 3 * 60 * 60_000;

  private readonly cache: ICacheStore;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly sleepFn?: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  readonly breaker: CircuitBreaker;
  private readonly inFlight = new Map<string, Promise<ResilientFetchResult<NoaaGfsRaw>>>();

  constructor(deps: GfsAdapterDeps) {
    this.cache = deps.cache;
    this.fetchFn = deps.fetchFn ?? globalThis.fetch;
    this.now = deps.now ?? (() => Date.now());
    this.sleepFn = deps.sleepFn;
    this.timeoutMs = deps.timeoutMs ?? 6000;
    this.breaker = new CircuitBreaker({ now: this.now });
  }

  private buildUrl(coord: QuantizedCoord): string {
    const url = new URL('https://api.open-meteo.com/v1/gfs');
    url.searchParams.set('latitude', coord.lat.toFixed(4));
    url.searchParams.set('longitude', coord.lon.toFixed(4));
    url.searchParams.set('hourly', GFS_HOURLY_VARS.join(','));
    url.searchParams.set('forecast_days', '8');
    url.searchParams.set('timezone', 'UTC');
    return url.toString();
  }

  async fetch(coord: QuantizedCoord, signal?: AbortSignal): Promise<NoaaGfsRaw> {
    const payload = await httpFetchJson<NoaaGfsRaw | NoaaGfsRaw[]>(
      this.fetchFn,
      this.buildUrl(coord),
      { headers: { Accept: 'application/json' }, signal },
    );
    const single = Array.isArray(payload) ? payload[0] : payload;
    if (!single) {
      throw new Error('Empty NOAA GFS response');
    }
    return single;
  }

  async fetchResilient(coord: QuantizedCoord): Promise<ResilientFetchResult<NoaaGfsRaw>> {
    return fetchWithResilience({
      cache: this.cache,
      cacheKey: `noaa:gfs:${coord.cellId}`,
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
