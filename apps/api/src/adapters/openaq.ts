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

export const OPENAQ_ATTRIBUTION = 'OpenAQ v3 (ground air quality monitoring stations)';

interface OpenAqSensorRaw {
  id: number;
  parameter?: {
    name?: string;
    units?: string;
  };
}

interface OpenAqLocationRaw {
  id: number;
  name?: string;
  distance?: number; // meters
  coordinates?: {
    latitude?: number;
    longitude?: number;
  };
  sensors?: OpenAqSensorRaw[];
}

interface OpenAqLocationsResponse {
  results?: OpenAqLocationRaw[];
}

interface OpenAqLatestMeasurementRaw {
  sensorsId?: number;
  value?: number;
  datetime?: {
    utc?: string;
  };
}

interface OpenAqLatestResponse {
  results?: OpenAqLatestMeasurementRaw[];
}

export interface OpenAqStationSnapshot {
  stationId: number;
  stationName: string;
  distanceKm: number;
  observedAt: string | null;
  pm25UgM3: number | null;
  pm10UgM3: number | null;
  ozoneUgM3: number | null;
  no2UgM3: number | null;
  so2UgM3: number | null;
}

export interface OpenAqAdapterDeps {
  cache: ICacheStore;
  apiKey?: string;
  fetchFn?: typeof fetch;
  now?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value * 10) / 10
    : null;
}

export class OpenAqV3Adapter
  implements IProviderAdapter<QuantizedCoord, OpenAqStationSnapshot | null>
{
  readonly id = 'openaq';
  readonly name = 'OpenAQ v3';
  readonly attribution = OPENAQ_ATTRIBUTION;
  readonly ttlMs = 30 * 60_000;
  readonly maxStaleMs = 3 * 60 * 60_000;

  private readonly cache: ICacheStore;
  private readonly apiKey?: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly sleepFn?: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  readonly breaker: CircuitBreaker;
  private readonly inFlight = new Map<string, Promise<ResilientFetchResult<OpenAqStationSnapshot | null>>>();

  constructor(deps: OpenAqAdapterDeps) {
    this.cache = deps.cache;
    this.apiKey = deps.apiKey?.trim() || undefined;
    this.fetchFn = deps.fetchFn ?? globalThis.fetch;
    this.now = deps.now ?? (() => Date.now());
    this.sleepFn = deps.sleepFn;
    this.timeoutMs = deps.timeoutMs ?? 5000;
    this.breaker = new CircuitBreaker({ now: this.now });
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  async fetch(coord: QuantizedCoord, signal?: AbortSignal): Promise<OpenAqStationSnapshot | null> {
    if (!this.apiKey) {
      throw new Error('OPENAQ_API_KEY is not configured');
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-API-Key': this.apiKey,
    };

    const locUrl = new URL('https://api.openaq.org/v3/locations');
    locUrl.searchParams.set('coordinates', `${coord.lat.toFixed(4)},${coord.lon.toFixed(4)}`);
    locUrl.searchParams.set('radius', '15000');
    locUrl.searchParams.set('limit', '5');

    const locationsPayload = await httpFetchJson<OpenAqLocationsResponse>(
      this.fetchFn,
      locUrl.toString(),
      { headers, signal },
    );

    const locations = Array.isArray(locationsPayload.results) ? locationsPayload.results : [];
    if (locations.length === 0) {
      return null;
    }

    // Pick nearest station by reported distance or haversine distance.
    let nearest: OpenAqLocationRaw | null = null;
    let nearestDistKm = Number.POSITIVE_INFINITY;
    for (const loc of locations) {
      const distKm =
        typeof loc.distance === 'number' && Number.isFinite(loc.distance)
          ? loc.distance / 1000
          : typeof loc.coordinates?.latitude === 'number' &&
              typeof loc.coordinates?.longitude === 'number'
            ? haversineKm(coord.lat, coord.lon, loc.coordinates.latitude, loc.coordinates.longitude)
            : 15;
      if (distKm < nearestDistKm) {
        nearestDistKm = distKm;
        nearest = loc;
      }
    }

    if (!nearest) {
      return null;
    }

    const latestUrl = `https://api.openaq.org/v3/locations/${encodeURIComponent(String(nearest.id))}/latest`;
    const latestPayload = await httpFetchJson<OpenAqLatestResponse>(
      this.fetchFn,
      latestUrl,
      { headers, signal },
    );

    const sensorMap = new Map<number, string>();
    for (const sensor of nearest.sensors ?? []) {
      const paramName = sensor.parameter?.name?.toLowerCase();
      if (paramName) {
        sensorMap.set(sensor.id, paramName);
      }
    }

    let pm25UgM3: number | null = null;
    let pm10UgM3: number | null = null;
    let ozoneUgM3: number | null = null;
    let no2UgM3: number | null = null;
    let so2UgM3: number | null = null;
    let observedAt: string | null = null;

    for (const m of latestPayload.results ?? []) {
      const param = m.sensorsId !== undefined ? sensorMap.get(m.sensorsId) : undefined;
      const val = finiteOrNull(m.value);
      if (val === null || !param) {
        continue;
      }
      if (!observedAt && m.datetime?.utc) {
        observedAt = m.datetime.utc;
      }
      if (param === 'pm25') {
        pm25UgM3 = val;
      } else if (param === 'pm10') {
        pm10UgM3 = val;
      } else if (param === 'o3') {
        ozoneUgM3 = val;
      } else if (param === 'no2') {
        no2UgM3 = val;
      } else if (param === 'so2') {
        so2UgM3 = val;
      }
    }

    return {
      stationId: nearest.id,
      stationName: nearest.name ?? `OpenAQ #${nearest.id}`,
      distanceKm: Math.round(nearestDistKm * 10) / 10,
      observedAt,
      pm25UgM3,
      pm10UgM3,
      ozoneUgM3,
      no2UgM3,
      so2UgM3,
    };
  }

  async fetchResilient(
    coord: QuantizedCoord,
  ): Promise<ResilientFetchResult<OpenAqStationSnapshot | null>> {
    if (!this.apiKey) {
      return { ok: false, reason: 'unconfigured' };
    }

    return fetchWithResilience({
      cache: this.cache,
      cacheKey: `openaq:v3:${coord.cellId}`,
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
      disabledReason: 'Unconfigured (OPENAQ_API_KEY not set).',
    });
  }
}
