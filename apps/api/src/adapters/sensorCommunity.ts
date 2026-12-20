import type { ProviderHealthStatus, QuantizedCoord } from '@aeolus/shared-types';
import type { ICacheStore } from '../cache/cache.js';
import {
  CircuitBreaker,
  fetchWithResilience,
  haversineKm,
  httpFetchJson,
  type IProviderAdapter,
  type ResilientFetchResult,
} from './base.js';

export const SENSOR_COMMUNITY_ATTRIBUTION = 'Sensor.Community Contributors (ODbL)';

export interface SensorCommunityReadingRaw {
  id?: number;
  timestamp?: string;
  location?: {
    id?: number;
    latitude?: string | number;
    longitude?: string | number;
    indoor?: number | string | boolean;
  };
  sensordatavalues?: Array<{
    value_type?: string;
    value?: string | number;
  }>;
}

export interface SensorCommunitySnapshot {
  stationCount: number;
  nearestDistanceKm: number | null;
  pm25UgM3: number | null;
  pm10UgM3: number | null;
  observedAt: string | null;
}

export interface SensorCommunityAdapterDeps {
  cache: ICacheStore;
  fetchFn?: typeof fetch;
  now?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

function computeMedian(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    const val = sorted[mid];
    return val !== undefined ? Math.round(val * 10) / 10 : null;
  }
  const a = sorted[mid - 1];
  const b = sorted[mid];
  if (a === undefined || b === undefined) {
    return null;
  }
  return Math.round(((a + b) / 2) * 10) / 10;
}

function isOutdoorSensor(indoor: unknown): boolean {
  return indoor === 0 || indoor === '0' || indoor === false || indoor === undefined || indoor === null;
}

/**
 * Normalizes Sensor.Community readings:
 * - Strictly filters to outdoor sensors (`location.indoor === 0`)
 * - Extracts realistic PM2.5 (`P2`) and PM10 (`P1`) values in `[0, 1000]`
 * - Computes median PM2.5/PM10, unique station count, and nearest distance in km
 */
export function normalizeSensorCommunity(
  readings: SensorCommunityReadingRaw[],
  coord: QuantizedCoord,
): SensorCommunitySnapshot | null {
  const pm25Values: number[] = [];
  const pm10Values: number[] = [];
  const stationIds = new Set<string>();
  let nearestDistanceKm = Number.POSITIVE_INFINITY;
  let observedAt: string | null = null;

  for (const item of readings) {
    if (!item || !isOutdoorSensor(item.location?.indoor)) {
      continue;
    }

    let stationHasPm = false;
    for (const valEntry of item.sensordatavalues ?? []) {
      const valueType = valEntry.value_type?.toUpperCase();
      const num = Number(valEntry.value);
      if (!Number.isFinite(num) || num < 0 || num > 1000) {
        continue;
      }
      if (valueType === 'P2') {
        pm25Values.push(num);
        stationHasPm = true;
      } else if (valueType === 'P1') {
        pm10Values.push(num);
        stationHasPm = true;
      }
    }

    if (!stationHasPm) {
      continue;
    }

    const locId = item.location?.id ?? item.id;
    if (locId !== undefined) {
      stationIds.add(String(locId));
    }

    const lat = Number(item.location?.latitude);
    const lon = Number(item.location?.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      const dist = haversineKm(coord.lat, coord.lon, lat, lon);
      if (dist < nearestDistanceKm) {
        nearestDistanceKm = dist;
      }
    }

    if (!observedAt && typeof item.timestamp === 'string' && item.timestamp.trim().length > 0) {
      observedAt = item.timestamp.includes('T')
        ? item.timestamp
        : `${item.timestamp.replace(' ', 'T')}Z`;
    }
  }

  if (pm25Values.length === 0 && pm10Values.length === 0) {
    return null;
  }

  return {
    stationCount: Math.max(stationIds.size, 1),
    nearestDistanceKm: Number.isFinite(nearestDistanceKm)
      ? Math.round(nearestDistanceKm * 10) / 10
      : null,
    pm25UgM3: computeMedian(pm25Values),
    pm10UgM3: computeMedian(pm10Values),
    observedAt,
  };
}

export class SensorCommunityAdapter
  implements IProviderAdapter<QuantizedCoord, SensorCommunitySnapshot | null>
{
  readonly id = 'sensor-community';
  readonly name = 'Sensor.Community';
  readonly attribution = SENSOR_COMMUNITY_ATTRIBUTION;
  readonly ttlMs = 30 * 60_000;
  readonly maxStaleMs = 3 * 60 * 60_000;

  private readonly cache: ICacheStore;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly sleepFn?: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  readonly breaker: CircuitBreaker;
  private readonly inFlight = new Map<
    string,
    Promise<ResilientFetchResult<SensorCommunitySnapshot | null>>
  >();

  constructor(deps: SensorCommunityAdapterDeps) {
    this.cache = deps.cache;
    this.fetchFn = deps.fetchFn ?? globalThis.fetch;
    this.now = deps.now ?? (() => Date.now());
    this.sleepFn = deps.sleepFn;
    this.timeoutMs = deps.timeoutMs ?? 5000;
    this.breaker = new CircuitBreaker({ now: this.now });
  }

  async fetch(coord: QuantizedCoord, signal?: AbortSignal): Promise<SensorCommunitySnapshot | null> {
    const url = `https://data.sensor.community/airrohr/v1/filter/area=${coord.lat.toFixed(3)},${coord.lon.toFixed(3)},15`;
    const payload = await httpFetchJson<SensorCommunityReadingRaw[]>(this.fetchFn, url, {
      headers: { Accept: 'application/json' },
      signal,
    });
    if (!Array.isArray(payload) || payload.length === 0) {
      return null;
    }
    return normalizeSensorCommunity(payload, coord);
  }

  async fetchResilient(
    coord: QuantizedCoord,
  ): Promise<ResilientFetchResult<SensorCommunitySnapshot | null>> {
    return fetchWithResilience({
      cache: this.cache,
      cacheKey: `sensorcommunity:${coord.cellId}`,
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
