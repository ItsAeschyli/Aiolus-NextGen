import type {
  DataAvailability,
  Horizon,
  ProviderHealthStatus,
  QuantizedCoord,
} from '@aeolus/shared-types';
import type { ICacheStore } from '../cache/cache.js';
import {
  CircuitBreaker,
  fetchWithResilience,
  haversineKm,
  httpFetchText,
  type IProviderAdapter,
  type ResilientFetchResult,
} from './base.js';

export const FIRMS_KEYED_ATTRIBUTION = 'NASA FIRMS VIIRS NOAA-20 NRT';
export const FIRMS_PUBLIC_ATTRIBUTION = 'NASA FIRMS VIIRS NOAA-20 NRT (Public 24h CSV)';

const FIRMS_PUBLIC_EU_URL =
  'https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_Europe_24h.csv';
const FIRMS_PUBLIC_GLOBAL_URL =
  'https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_Global_24h.csv';

export interface FirmsRequest {
  coord: QuantizedCoord;
  horizon: Horizon;
}

export interface FirmsSnapshot {
  availability: DataAvailability;
  hotspots50km: number | null;
  nearestHotspotKm: number | null;
  fetchedAt: string | null;
}

export interface FirmsAdapterDeps {
  cache: ICacheStore;
  mapKey?: string;
  fetchFn?: typeof fetch;
  now?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

export type FirmsPointList = Array<[number, number]>;

export function extractFirmsCoordinates(csvText: string): FirmsPointList {
  const lines = csvText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length <= 1) {
    return [];
  }

  const headerCols = (lines[0] ?? '').split(',').map((c) => c.trim().toLowerCase());
  const latIdx = headerCols.indexOf('latitude');
  const lonIdx = headerCols.indexOf('longitude');
  if (latIdx < 0 || lonIdx < 0) {
    return [];
  }

  const points: FirmsPointList = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = (lines[i] ?? '').split(',');
    const rowLat = Number(cols[latIdx]);
    const rowLon = Number(cols[lonIdx]);
    if (Number.isFinite(rowLat) && Number.isFinite(rowLon)) {
      points.push([rowLat, rowLon]);
    }
  }
  return points;
}

export function countHotspotsWithinRadius(
  points: FirmsPointList,
  lat: number,
  lon: number,
  radiusKm = 50,
): { hotspots50km: number; nearestHotspotKm: number | null } {
  let count = 0;
  let nearest = Number.POSITIVE_INFINITY;

  for (const [rowLat, rowLon] of points) {
    // Cheap degree bounding pre-filter before trig haversine
    if (Math.abs(rowLat - lat) > 0.7) {
      continue;
    }
    const dist = haversineKm(lat, lon, rowLat, rowLon);
    if (dist <= radiusKm) {
      count += 1;
      if (dist < nearest) {
        nearest = dist;
      }
    }
  }

  return {
    hotspots50km: count,
    nearestHotspotKm: Number.isFinite(nearest) ? Math.round(nearest * 10) / 10 : null,
  };
}

/**
 * Parses NASA FIRMS VIIRS CSV rows and counts hotspots within `radiusKm` of `(lat, lon)`.
 */
export function parseFirmsCsv(
  csvText: string,
  lat: number,
  lon: number,
  radiusKm = 50,
): { hotspots50km: number; nearestHotspotKm: number | null } {
  return countHotspotsWithinRadius(extractFirmsCoordinates(csvText), lat, lon, radiusKm);
}

function selectPublicFirmsRegion(coord: QuantizedCoord): { key: 'eu' | 'global'; url: string } {
  if (coord.lat >= 28 && coord.lat <= 72 && coord.lon >= -25 && coord.lon <= 50) {
    return { key: 'eu', url: FIRMS_PUBLIC_EU_URL };
  }
  return { key: 'global', url: FIRMS_PUBLIC_GLOBAL_URL };
}

export class NasaFirmsAdapter implements IProviderAdapter<FirmsRequest, FirmsSnapshot> {
  readonly id = 'firms';
  readonly name = 'NASA FIRMS';
  readonly attribution: string;
  readonly ttlMs = 30 * 60_000;
  readonly maxStaleMs = 6 * 60 * 60_000;

  private readonly cache: ICacheStore;
  private readonly mapKey?: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly sleepFn?: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  readonly breaker: CircuitBreaker;
  private readonly keyedInFlight = new Map<string, Promise<ResilientFetchResult<FirmsSnapshot>>>();
  private readonly publicInFlight = new Map<string, Promise<ResilientFetchResult<FirmsPointList>>>();

  constructor(deps: FirmsAdapterDeps) {
    this.cache = deps.cache;
    this.mapKey = deps.mapKey?.trim() || undefined;
    this.attribution = this.mapKey ? FIRMS_KEYED_ATTRIBUTION : FIRMS_PUBLIC_ATTRIBUTION;
    this.fetchFn = deps.fetchFn ?? globalThis.fetch;
    this.now = deps.now ?? (() => Date.now());
    this.sleepFn = deps.sleepFn;
    this.timeoutMs = deps.timeoutMs ?? 8000;
    this.breaker = new CircuitBreaker({ now: this.now });
  }

  isConfigured(): boolean {
    return true; // Works both keyed (Area API) and keyless (Public 24h CSV)
  }

  hasApiKey(): boolean {
    return Boolean(this.mapKey);
  }

  async fetch(req: FirmsRequest, signal?: AbortSignal): Promise<FirmsSnapshot> {
    // Near-real-time wildfire detection ONLY applies to 'now' and '+6h'.
    if (req.horizon !== 'now' && req.horizon !== '+6h') {
      return {
        availability: 'unavailable_at_horizon',
        hotspots50km: null,
        nearestHotspotKm: null,
        fetchedAt: null,
      };
    }

    const { lat, lon } = req.coord;
    let url: string;
    if (this.mapKey) {
      const dLat = 0.5;
      const dLon = Math.min(2.0, 0.5 / Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
      const w = Math.max(-180, lon - dLon).toFixed(3);
      const s = Math.max(-90, lat - dLat).toFixed(3);
      const e = Math.min(180, lon + dLon).toFixed(3);
      const n = Math.min(90, lat + dLat).toFixed(3);
      url = `https://firms.modaps.eosdis.nasa.gov/api/area/csv/${encodeURIComponent(this.mapKey)}/VIIRS_NOAA20_NRT/${w},${s},${e},${n}/1`;
    } else {
      url = selectPublicFirmsRegion(req.coord).url;
    }

    const csvText = await httpFetchText(this.fetchFn, url, {
      headers: { Accept: 'text/csv' },
      signal,
    });

    const parsed = parseFirmsCsv(csvText, lat, lon, 50);
    return {
      availability: 'available',
      hotspots50km: parsed.hotspots50km,
      nearestHotspotKm: parsed.nearestHotspotKm,
      fetchedAt: new Date(this.now()).toISOString(),
    };
  }

  async fetchResilient(req: FirmsRequest): Promise<ResilientFetchResult<FirmsSnapshot>> {
    if (req.horizon !== 'now' && req.horizon !== '+6h') {
      return {
        ok: true,
        data: {
          availability: 'unavailable_at_horizon',
          hotspots50km: null,
          nearestHotspotKm: null,
          fetchedAt: null,
        },
        stale: false,
        fetchedAt: new Date(this.now()).toISOString(),
        fromCache: false,
      };
    }

    if (this.mapKey) {
      return fetchWithResilience({
        cache: this.cache,
        cacheKey: `firms:viirs:${req.coord.cellId}`,
        ttlMs: this.ttlMs,
        maxStaleMs: this.maxStaleMs,
        breaker: this.breaker,
        inFlight: this.keyedInFlight,
        timeoutMs: this.timeoutMs,
        now: this.now,
        sleepFn: this.sleepFn,
        fetcher: (signal) => this.fetch(req, signal),
      });
    }

    // Keyless mode: cache regional 24h CSV coordinates once per 30 min and filter locally within 50 km.
    const region = selectPublicFirmsRegion(req.coord);
    const regionRes = await fetchWithResilience<FirmsPointList>({
      cache: this.cache,
      cacheKey: `firms:public:${region.key}`,
      ttlMs: this.ttlMs,
      maxStaleMs: this.maxStaleMs,
      breaker: this.breaker,
      inFlight: this.publicInFlight,
      timeoutMs: this.timeoutMs,
      now: this.now,
      sleepFn: this.sleepFn,
      fetcher: async (signal) => {
        const csvText = await httpFetchText(this.fetchFn, region.url, {
          headers: { Accept: 'text/csv' },
          signal,
        });
        return extractFirmsCoordinates(csvText);
      },
    });

    if (!regionRes.ok) {
      return regionRes;
    }

    const parsed = countHotspotsWithinRadius(regionRes.data, req.coord.lat, req.coord.lon, 50);
    return {
      ok: true,
      data: {
        availability: 'available',
        hotspots50km: parsed.hotspots50km,
        nearestHotspotKm: parsed.nearestHotspotKm,
        fetchedAt: regionRes.fetchedAt,
      },
      stale: regionRes.stale,
      fetchedAt: regionRes.fetchedAt,
      fromCache: regionRes.fromCache,
    };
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
