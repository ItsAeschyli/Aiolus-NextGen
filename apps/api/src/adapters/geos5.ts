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
  httpFetchText,
  type IProviderAdapter,
  type ResilientFetchResult,
} from './base.js';

export const GEOS5_ATTRIBUTION = 'NASA GMAO GEOS-5 FP (Public Domain)';
const GEOS5_BASE = 'https://opendap.nccs.nasa.gov/dods/GEOS-5/fp/0.25_deg/fcast';
const GEOS5_FILL_THRESHOLD = 1e14;

export interface Geos5Request {
  coord: QuantizedCoord;
  horizon: Horizon;
}

export interface Geos5Snapshot {
  availability: DataAvailability;
  latIdx: number;
  lonIdx: number;
  tIdx: number | null;
  tempC: number | null;
  surfaceTempC: number | null;
  windKmh: number | null;
  dustPm25UgM3: number | null;
  aod550: number | null;
  fetchedAt: string | null;
}

export interface Geos5AdapterDeps {
  cache: ICacheStore;
  fetchFn?: typeof fetch;
  now?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Maps latitude/longitude onto NASA GMAO GEOS-5 FP 0.25° x 0.3125° grid indices:
 * - lat: 721 points [-90 .. +90] step 0.25°
 * - lon: 1152 points [-180 .. +179.6875] step 0.3125°
 */
export function coordToGeos5Indices(coord: QuantizedCoord): { latIdx: number; lonIdx: number } {
  const latIdx = Math.max(0, Math.min(720, Math.round((coord.lat + 90) / 0.25)));
  const lonIdx = ((Math.round((coord.lon + 180) / 0.3125) % 1152) + 1152) % 1152;
  return { latIdx, lonIdx };
}

export function horizonToGeos5Step(horizon: Horizon): number | null {
  switch (horizon) {
    case 'now':
      return 0;
    case '+6h':
      return 6;
    case '+24h':
      return 24;
    case '+72h':
    case '+7d':
      return null;
  }
}

/**
 * Parses NASA NCCS OPeNDAP ASCII grid responses into a lowercase variable -> finite number map.
 * Ignores coordinate dimension arrays (`var.time`, `var.lat`, `var.lon`) and GEOS-5 fill values (1e15).
 */
export function parseGeos5Ascii(text: string): Record<string, number> {
  const result: Record<string, number> = {};
  const sepIdx = text.indexOf('---------------------------------------------');
  const body = sepIdx >= 0 ? text.slice(sepIdx + 45) : text;
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  let currentVar: string | null = null;

  for (const line of lines) {
    const headerMatch = /^([a-zA-Z0-9_]+)(?:\.([a-zA-Z0-9_]+))?\[/.exec(line);
    if (headerMatch) {
      const rootName = headerMatch[1] ?? '';
      const subName = headerMatch[2];
      // Accept `t2m[1][1][1]` or `t2m.t2m[1][1][1]`, ignore `t2m.time[1]` / `t2m.lat[1]` / `t2m.lon[1]`
      if (!subName || subName.toLowerCase() === rootName.toLowerCase()) {
        currentVar = rootName.toLowerCase();
      } else {
        currentVar = null;
      }
      continue;
    }

    if (currentVar) {
      const valueMatch = /^(?:\[\d+\])+,\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/.exec(line);
      if (valueMatch?.[1]) {
        const numeric = Number(valueMatch[1]);
        if (Number.isFinite(numeric) && Math.abs(numeric) < GEOS5_FILL_THRESHOLD) {
          result[currentVar] = numeric;
        }
        currentVar = null;
      }
    }
  }

  return result;
}

export class NasaGeos5Adapter implements IProviderAdapter<Geos5Request, Geos5Snapshot> {
  readonly id = 'nasa-geos5';
  readonly name = 'NASA GMAO GEOS-5 FP';
  readonly attribution = GEOS5_ATTRIBUTION;
  readonly ttlMs = 60 * 60_000;
  readonly maxStaleMs = 6 * 60 * 60_000;

  private readonly cache: ICacheStore;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly sleepFn?: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  readonly breaker: CircuitBreaker;
  private readonly inFlight = new Map<string, Promise<ResilientFetchResult<Geos5Snapshot>>>();

  constructor(deps: Geos5AdapterDeps) {
    this.cache = deps.cache;
    this.fetchFn = deps.fetchFn ?? globalThis.fetch;
    this.now = deps.now ?? (() => Date.now());
    this.sleepFn = deps.sleepFn;
    this.timeoutMs = deps.timeoutMs ?? 6000;
    this.breaker = new CircuitBreaker({ now: this.now });
  }

  async fetch(req: Geos5Request, signal?: AbortSignal): Promise<Geos5Snapshot> {
    const { latIdx, lonIdx } = coordToGeos5Indices(req.coord);
    const tIdx = horizonToGeos5Step(req.horizon);

    if (tIdx === null) {
      return {
        availability: 'unavailable_at_horizon',
        latIdx,
        lonIdx,
        tIdx: null,
        tempC: null,
        surfaceTempC: null,
        windKmh: null,
        dustPm25UgM3: null,
        aod550: null,
        fetchedAt: null,
      };
    }

    const slvQuery = `t2m[${tIdx}][${latIdx}][${lonIdx}],u10m[${tIdx}][${latIdx}][${lonIdx}],v10m[${tIdx}][${latIdx}][${lonIdx}],ts[${tIdx}][${latIdx}][${lonIdx}]`;
    const slvUrl = `${GEOS5_BASE}/tavg1_2d_slv_Nx.latest.ascii?${slvQuery}`;

    const hwlQuery = `dusmass25[${tIdx}][${latIdx}][${lonIdx}],totexttau[${tIdx}][${latIdx}][${lonIdx}]`;
    const hwlUrl = `${GEOS5_BASE}/inst1_2d_hwl_Nx.latest.ascii?${hwlQuery}`;

    const [slvText, hwlText] = await Promise.all([
      httpFetchText(this.fetchFn, slvUrl, { headers: { Accept: 'text/plain' }, signal }),
      httpFetchText(this.fetchFn, hwlUrl, { headers: { Accept: 'text/plain' }, signal }).catch(
        () => null,
      ),
    ]);

    const slv = parseGeos5Ascii(slvText);
    const hwl = hwlText ? parseGeos5Ascii(hwlText) : {};

    const t2m = slv.t2m;
    const ts = slv.ts;
    const u10m = slv.u10m;
    const v10m = slv.v10m;
    const dusmass25 = hwl.dusmass25;
    const totexttau = hwl.totexttau;

    const tempC = t2m !== undefined ? round1(t2m - 273.15) : null;
    const surfaceTempC = ts !== undefined ? round1(ts - 273.15) : null;
    const windKmh =
      u10m !== undefined && v10m !== undefined ? round1(Math.hypot(u10m, v10m) * 3.6) : null;
    const dustPm25UgM3 = dusmass25 !== undefined ? round1(dusmass25 * 1e9) : null;
    const aod550 = totexttau !== undefined ? Math.round(totexttau * 1000) / 1000 : null;

    return {
      availability: tempC !== null || windKmh !== null ? 'available' : 'unavailable',
      latIdx,
      lonIdx,
      tIdx,
      tempC,
      surfaceTempC,
      windKmh,
      dustPm25UgM3,
      aod550,
      fetchedAt: new Date(this.now()).toISOString(),
    };
  }

  async fetchResilient(req: Geos5Request): Promise<ResilientFetchResult<Geos5Snapshot>> {
    const { latIdx, lonIdx } = coordToGeos5Indices(req.coord);
    const tIdx = horizonToGeos5Step(req.horizon);
    if (tIdx === null) {
      return {
        ok: true,
        data: {
          availability: 'unavailable_at_horizon',
          latIdx,
          lonIdx,
          tIdx: null,
          tempC: null,
          surfaceTempC: null,
          windKmh: null,
          dustPm25UgM3: null,
          aod550: null,
          fetchedAt: null,
        },
        stale: false,
        fetchedAt: new Date(this.now()).toISOString(),
        fromCache: false,
      };
    }

    return fetchWithResilience({
      cache: this.cache,
      cacheKey: `geos5:${latIdx}:${lonIdx}:${tIdx}`,
      ttlMs: this.ttlMs,
      maxStaleMs: this.maxStaleMs,
      breaker: this.breaker,
      inFlight: this.inFlight,
      timeoutMs: this.timeoutMs,
      now: this.now,
      sleepFn: this.sleepFn,
      fetcher: (signal) => this.fetch(req, signal),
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
