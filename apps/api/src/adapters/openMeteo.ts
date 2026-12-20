import type {
  Horizon,
  HorizonSeriesPoint,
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

export const OPEN_METEO_ATTRIBUTION = 'Open-Meteo (CC BY 4.0, non-commercial free tier)';

export const FORECAST_HOURLY_VARS = [
  'temperature_2m',
  'apparent_temperature',
  'relative_humidity_2m',
  'dew_point_2m',
  'wind_speed_10m',
  'wind_gusts_10m',
  'wind_direction_10m',
  'wind_speed_500hPa',
  'wind_direction_500hPa',
  'precipitation',
  'rain',
  'soil_moisture_0_to_1cm',
  'soil_moisture_3_to_9cm',
  'cape',
  'lifted_index',
  'convective_inhibition',
  'freezing_level_height',
  'shortwave_radiation',
  'uv_index',
] as const;

export const AQ_HOURLY_VARS = [
  'pm2_5',
  'pm10',
  'ozone',
  'nitrogen_dioxide',
  'aerosol_optical_depth',
  'us_aqi',
  'european_aqi',
] as const;

export const FLOOD_DAILY_VARS = [
  'river_discharge',
  'river_discharge_mean',
  'river_discharge_median',
  'river_discharge_max',
] as const;

export interface OpenMeteoForecastRaw {
  latitude: number;
  longitude: number;
  hourly?: {
    time: string[];
    temperature_2m?: Array<number | null>;
    apparent_temperature?: Array<number | null>;
    relative_humidity_2m?: Array<number | null>;
    dew_point_2m?: Array<number | null>;
    wind_speed_10m?: Array<number | null>;
    wind_gusts_10m?: Array<number | null>;
    wind_direction_10m?: Array<number | null>;
    wind_speed_500hPa?: Array<number | null>;
    wind_direction_500hPa?: Array<number | null>;
    precipitation?: Array<number | null>;
    rain?: Array<number | null>;
    soil_moisture_0_to_1cm?: Array<number | null>;
    soil_moisture_3_to_9cm?: Array<number | null>;
    cape?: Array<number | null>;
    lifted_index?: Array<number | null>;
    convective_inhibition?: Array<number | null>;
    freezing_level_height?: Array<number | null>;
    shortwave_radiation?: Array<number | null>;
    uv_index?: Array<number | null>;
  };
  daily?: {
    time: string[];
    temperature_2m_min?: Array<number | null>;
    temperature_2m_max?: Array<number | null>;
  };
}

export interface NormalizedForecastSnapshot {
  observedAt: string | null;
  temperatureC: number | null;
  apparentTemperatureC: number | null;
  relativeHumidityPct: number | null;
  dewPointC: number | null;
  sustainedWindKmh: number | null;
  windGustKmh: number | null;
  bulkShear06Ms: number | null;
  rain1hMm: number | null;
  rain3hMm: number | null;
  rain6hMm: number | null;
  rain24hMm: number | null;
  rain72hMm: number | null;
  soilMoistureIndex: number | null;
  capeJKg: number | null;
  liftedIndexC: number | null;
  cinJKg: number | null;
  freezingLevelHeightM: number | null;
  shortwaveRadiationWm2: number | null;
  uvIndex: number | null;
  minNightTemperatureC: number | null;
  dailyMaxTempC: number | null;
  consecutiveHotDays: number | null;
  series: HorizonSeriesPoint[];
}

export interface OpenMeteoAirQualityRaw {
  latitude: number;
  longitude: number;
  hourly?: {
    time: string[];
    pm2_5?: Array<number | null>;
    pm10?: Array<number | null>;
    ozone?: Array<number | null>;
    nitrogen_dioxide?: Array<number | null>;
    aerosol_optical_depth?: Array<number | null>;
    us_aqi?: Array<number | null>;
    european_aqi?: Array<number | null>;
  };
}

export type CamsDomain = 'cams_europe' | 'cams_global';

/**
 * Selects high-resolution 11 km European CAMS domain for Europe & Türkiye,
 * or 45 km Global CAMS elsewhere.
 */
export function selectCamsDomain(lat: number, lon: number): CamsDomain {
  return lat >= 30 && lat <= 72 && lon >= -25 && lon <= 45 ? 'cams_europe' : 'cams_global';
}

export interface NormalizedAirQualitySnapshot {
  observedAt: string | null;
  camsDomain: CamsDomain;
  pm25UgM3: number | null;
  pm25Mean24hUgM3: number | null;
  pm10UgM3: number | null;
  ozoneUgM3: number | null;
  no2UgM3: number | null;
  aod550: number | null;
  usAqi: number | null;
  europeanAqi: number | null;
  pm25ByTimestamp: Map<string, number | null>;
}

export interface OpenMeteoFloodRaw {
  latitude: number;
  longitude: number;
  daily?: {
    time: string[];
    river_discharge?: Array<number | null>;
    river_discharge_mean?: Array<number | null>;
    river_discharge_median?: Array<number | null>;
    river_discharge_max?: Array<number | null>;
  };
}

export interface NormalizedFloodSnapshot {
  observedAt: string | null;
  riverDischargeM3s: number | null;
  riverDischargeMedianM3s: number | null;
  riverReturnPeriodYears: number | null;
}

interface OpenMeteoElevationRaw {
  elevation?: Array<number | null>;
}

export function horizonToOffsetHours(horizon: Horizon): number {
  switch (horizon) {
    case 'now':
      return 0;
    case '+6h':
      return 6;
    case '+24h':
      return 24;
    case '+72h':
      return 72;
    case '+7d':
      return 168;
  }
}

function horizonToOffsetDays(horizon: Horizon): number {
  switch (horizon) {
    case 'now':
    case '+6h':
      return 0;
    case '+24h':
      return 1;
    case '+72h':
      return 3;
    case '+7d':
      return 7;
  }
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function findNowHourIndex(times: string[], nowMs: number, fallbackPastHours: number): number {
  if (times.length === 0) {
    return 0;
  }
  let bestIndex = -1;
  for (let i = 0; i < times.length; i += 1) {
    const raw = times[i];
    if (!raw) {
      continue;
    }
    const parsed = Date.parse(raw.endsWith('Z') ? raw : `${raw}Z`);
    if (!Number.isNaN(parsed) && parsed <= nowMs) {
      bestIndex = i;
    }
  }
  if (bestIndex >= 0) {
    return bestIndex;
  }
  return Math.min(times.length - 1, Math.max(0, fallbackPastHours));
}

function findNowDayIndex(times: string[], nowMs: number, fallbackPastDays: number): number {
  if (times.length === 0) {
    return 0;
  }
  const todayUtc = new Date(nowMs).toISOString().slice(0, 10);
  const exactIdx = times.indexOf(todayUtc);
  if (exactIdx >= 0) {
    return exactIdx;
  }
  let bestIndex = -1;
  for (let i = 0; i < times.length; i += 1) {
    const day = times[i];
    if (day && day <= todayUtc) {
      bestIndex = i;
    }
  }
  if (bestIndex >= 0) {
    return bestIndex;
  }
  return Math.min(times.length - 1, Math.max(0, fallbackPastDays));
}

/**
 * Computes 0–6 km bulk wind shear proxy (m/s) via vector difference between
 * 500 hPa wind and 10 m surface wind (converting Open-Meteo km/h to m/s).
 * Returns null if any required component is missing.
 */
export function computeBulkShear06Ms(
  wind10mKmh: number | null | undefined,
  dir10mDeg: number | null | undefined,
  wind500Kmh: number | null | undefined,
  dir500Deg: number | null | undefined,
): number | null {
  if (
    typeof wind10mKmh !== 'number' ||
    !Number.isFinite(wind10mKmh) ||
    typeof dir10mDeg !== 'number' ||
    !Number.isFinite(dir10mDeg) ||
    typeof wind500Kmh !== 'number' ||
    !Number.isFinite(wind500Kmh) ||
    typeof dir500Deg !== 'number' ||
    !Number.isFinite(dir500Deg)
  ) {
    return null;
  }

  const s10 = wind10mKmh / 3.6;
  const s500 = wind500Kmh / 3.6;
  const rad10 = (dir10mDeg * Math.PI) / 180;
  const rad500 = (dir500Deg * Math.PI) / 180;

  const u10 = -s10 * Math.sin(rad10);
  const v10 = -s10 * Math.cos(rad10);
  const u500 = -s500 * Math.sin(rad500);
  const v500 = -s500 * Math.cos(rad500);

  return round1(Math.hypot(u500 - u10, v500 - v10));
}

function sumWindow(
  values: Array<number | null> | undefined,
  endIndex: number,
  windowHours: number,
): number | null {
  if (!values || values.length === 0) {
    return null;
  }
  const startIndex = Math.max(0, endIndex - windowHours + 1);
  let sum = 0;
  let validCount = 0;
  for (let i = startIndex; i <= endIndex && i < values.length; i += 1) {
    const v = values[i];
    if (typeof v === 'number' && Number.isFinite(v)) {
      sum += v;
      validCount += 1;
    }
  }
  return validCount > 0 ? round1(sum) : null;
}

function meanWindow(
  values: Array<number | null> | undefined,
  endIndex: number,
  windowHours: number,
): number | null {
  if (!values || values.length === 0) {
    return null;
  }
  const startIndex = Math.max(0, endIndex - windowHours + 1);
  let sum = 0;
  let validCount = 0;
  for (let i = startIndex; i <= endIndex && i < values.length; i += 1) {
    const v = values[i];
    if (typeof v === 'number' && Number.isFinite(v)) {
      sum += v;
      validCount += 1;
    }
  }
  return validCount > 0 ? round1(sum / validCount) : null;
}

function normalizeSoilMoistureIndex(
  sm0to1: number | null,
  sm3to9: number | null,
): number | null {
  const present = [sm0to1, sm3to9].filter((v): v is number => v !== null);
  if (present.length === 0) {
    return null;
  }
  const avgVolumetric = present.reduce((acc, val) => acc + val, 0) / present.length;
  // Normalize typical volumetric soil moisture (0..0.5 m³/m³) to a 0..1 saturation index.
  return Math.round(Math.min(1, Math.max(0, avgVolumetric / 0.5)) * 100) / 100;
}

export function normalizeOpenMeteoForecast(
  raw: OpenMeteoForecastRaw,
  horizon: Horizon,
  nowMs: number = Date.now(),
): NormalizedForecastSnapshot {
  const hourly = raw.hourly;
  const times = hourly?.time ?? [];
  const nowIdx = findNowHourIndex(times, nowMs, 72);
  const offsetHours = horizonToOffsetHours(horizon);
  const targetIdx = Math.min(Math.max(0, times.length - 1), nowIdx + offsetHours);

  const precipSeries = hourly?.precipitation ?? hourly?.rain;

  const tempC = finiteOrNull(hourly?.temperature_2m?.[targetIdx]);
  const apparentC = finiteOrNull(hourly?.apparent_temperature?.[targetIdx]);
  const rhPct = finiteOrNull(hourly?.relative_humidity_2m?.[targetIdx]);
  const dewPointC = finiteOrNull(hourly?.dew_point_2m?.[targetIdx]);
  const wind10m = finiteOrNull(hourly?.wind_speed_10m?.[targetIdx]);
  const windGust = finiteOrNull(hourly?.wind_gusts_10m?.[targetIdx]);
  const dir10m = finiteOrNull(hourly?.wind_direction_10m?.[targetIdx]);
  const wind500 = finiteOrNull(hourly?.wind_speed_500hPa?.[targetIdx]);
  const dir500 = finiteOrNull(hourly?.wind_direction_500hPa?.[targetIdx]);

  const sm0 = finiteOrNull(hourly?.soil_moisture_0_to_1cm?.[targetIdx]);
  const sm3 = finiteOrNull(hourly?.soil_moisture_3_to_9cm?.[targetIdx]);

  const dailyTimes = raw.daily?.time ?? [];
  const dailyNowIdx = findNowDayIndex(dailyTimes, nowMs, 3);
  const targetDayIdx = Math.min(
    Math.max(0, dailyTimes.length - 1),
    dailyNowIdx + horizonToOffsetDays(horizon),
  );

  const minNightTemperatureC = finiteOrNull(raw.daily?.temperature_2m_min?.[targetDayIdx]);
  const dailyMaxTempC = finiteOrNull(raw.daily?.temperature_2m_max?.[targetDayIdx]);

  let consecutiveHotDays: number | null = null;
  if (raw.daily?.temperature_2m_max && raw.daily.temperature_2m_max.length > 0) {
    let streak = 0;
    let sawAnyValid = false;
    for (let d = targetDayIdx; d >= 0; d -= 1) {
      const tmax = raw.daily.temperature_2m_max[d];
      if (typeof tmax !== 'number' || !Number.isFinite(tmax)) {
        break;
      }
      sawAnyValid = true;
      if (tmax >= 32) {
        streak += 1;
      } else {
        break;
      }
    }
    consecutiveHotDays = sawAnyValid ? streak : null;
  }

  // Build compact hourly series (24 points starting from nowIdx, sampled to cover horizon).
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
        precipMm: finiteOrNull(precipSeries?.[i]),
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
    temperatureC: tempC,
    apparentTemperatureC: apparentC,
    relativeHumidityPct: rhPct,
    dewPointC,
    sustainedWindKmh: wind10m,
    windGustKmh: windGust,
    bulkShear06Ms: computeBulkShear06Ms(wind10m, dir10m, wind500, dir500),
    rain1hMm: finiteOrNull(precipSeries?.[targetIdx]),
    rain3hMm: sumWindow(precipSeries, targetIdx, 3),
    rain6hMm: sumWindow(precipSeries, targetIdx, 6),
    rain24hMm: sumWindow(precipSeries, targetIdx, 24),
    rain72hMm: sumWindow(precipSeries, targetIdx, 72),
    soilMoistureIndex: normalizeSoilMoistureIndex(sm0, sm3),
    capeJKg: finiteOrNull(hourly?.cape?.[targetIdx]),
    liftedIndexC: finiteOrNull(hourly?.lifted_index?.[targetIdx]),
    cinJKg: finiteOrNull(hourly?.convective_inhibition?.[targetIdx]),
    freezingLevelHeightM: finiteOrNull(hourly?.freezing_level_height?.[targetIdx]),
    shortwaveRadiationWm2: finiteOrNull(hourly?.shortwave_radiation?.[targetIdx]),
    uvIndex: finiteOrNull(hourly?.uv_index?.[targetIdx]),
    minNightTemperatureC,
    dailyMaxTempC,
    consecutiveHotDays,
    series,
  };
}

export function normalizeOpenMeteoAirQuality(
  raw: OpenMeteoAirQualityRaw,
  horizon: Horizon,
  nowMs: number = Date.now(),
): NormalizedAirQualitySnapshot {
  const hourly = raw.hourly;
  const times = hourly?.time ?? [];
  const nowIdx = findNowHourIndex(times, nowMs, 24);
  const offsetHours = horizonToOffsetHours(horizon);
  const targetIdx = Math.min(Math.max(0, times.length - 1), nowIdx + offsetHours);

  const pm25ByTimestamp = new Map<string, number | null>();
  for (let i = 0; i < times.length; i += 1) {
    const ts = times[i];
    if (!ts) {
      continue;
    }
    const iso = ts.endsWith('Z') ? ts : `${ts}Z`;
    pm25ByTimestamp.set(iso, finiteOrNull(hourly?.pm2_5?.[i]));
  }

  const rawObserved = times[targetIdx];
  const observedAt = rawObserved
    ? rawObserved.endsWith('Z')
      ? rawObserved
      : `${rawObserved}Z`
    : null;

  const camsDomain = selectCamsDomain(raw.latitude, raw.longitude);

  return {
    observedAt,
    camsDomain,
    pm25UgM3: finiteOrNull(hourly?.pm2_5?.[targetIdx]),
    pm25Mean24hUgM3: meanWindow(hourly?.pm2_5, targetIdx, 24),
    pm10UgM3: finiteOrNull(hourly?.pm10?.[targetIdx]),
    ozoneUgM3: finiteOrNull(hourly?.ozone?.[targetIdx]),
    no2UgM3: finiteOrNull(hourly?.nitrogen_dioxide?.[targetIdx]),
    aod550: finiteOrNull(hourly?.aerosol_optical_depth?.[targetIdx]),
    usAqi: finiteOrNull(hourly?.us_aqi?.[targetIdx]),
    europeanAqi: finiteOrNull(hourly?.european_aqi?.[targetIdx]),
    pm25ByTimestamp,
  };
}

export function normalizeOpenMeteoFlood(
  raw: OpenMeteoFloodRaw,
  horizon: Horizon,
  nowMs: number = Date.now(),
): NormalizedFloodSnapshot {
  const daily = raw.daily;
  const times = daily?.time ?? [];
  const nowIdx = findNowDayIndex(times, nowMs, 30);
  const targetIdx = Math.min(
    Math.max(0, times.length - 1),
    nowIdx + horizonToOffsetDays(horizon),
  );

  const discharge = finiteOrNull(daily?.river_discharge?.[targetIdx]);
  const median =
    finiteOrNull(daily?.river_discharge_median?.[targetIdx]) ??
    finiteOrNull(daily?.river_discharge_mean?.[targetIdx]);

  // Estimate approximate return period indicator only when discharge significantly exceeds historical median.
  let returnPeriodYears: number | null = null;
  if (discharge !== null && median !== null && median > 0) {
    const ratio = discharge / median;
    if (ratio >= 5.0) {
      returnPeriodYears = 20;
    } else if (ratio >= 3.0) {
      returnPeriodYears = 5;
    } else if (ratio >= 2.0) {
      returnPeriodYears = 2;
    } else {
      returnPeriodYears = 1;
    }
  }

  const rawDay = times[targetIdx];
  return {
    observedAt: rawDay ? `${rawDay}T00:00:00Z` : null,
    riverDischargeM3s: discharge,
    riverDischargeMedianM3s: median,
    riverReturnPeriodYears: returnPeriodYears,
  };
}

function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

export interface OpenMeteoAdapterDeps {
  cache: ICacheStore;
  fetchFn?: typeof fetch;
  now?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

export class OpenMeteoForecastAdapter
  implements IProviderAdapter<QuantizedCoord, OpenMeteoForecastRaw>
{
  readonly id = 'open-meteo-forecast';
  readonly name = 'Open-Meteo Forecast';
  readonly attribution = OPEN_METEO_ATTRIBUTION;
  readonly ttlMs = 30 * 60_000;
  readonly maxStaleMs = 3 * 60 * 60_000;

  private readonly cache: ICacheStore;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly sleepFn?: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  readonly breaker: CircuitBreaker;
  private readonly inFlight = new Map<string, Promise<ResilientFetchResult<OpenMeteoForecastRaw>>>();

  constructor(deps: OpenMeteoAdapterDeps) {
    this.cache = deps.cache;
    this.fetchFn = deps.fetchFn ?? globalThis.fetch;
    this.now = deps.now ?? (() => Date.now());
    this.sleepFn = deps.sleepFn;
    this.timeoutMs = deps.timeoutMs ?? 6000;
    this.breaker = new CircuitBreaker({ now: this.now });
  }

  private buildUrl(coords: QuantizedCoord[]): string {
    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.searchParams.set('latitude', coords.map((c) => c.lat.toFixed(4)).join(','));
    url.searchParams.set('longitude', coords.map((c) => c.lon.toFixed(4)).join(','));
    url.searchParams.set('hourly', FORECAST_HOURLY_VARS.join(','));
    url.searchParams.set('daily', 'temperature_2m_min,temperature_2m_max');
    url.searchParams.set('forecast_days', '8');
    url.searchParams.set('past_days', '3');
    url.searchParams.set('timezone', 'UTC');
    return url.toString();
  }

  async fetch(coord: QuantizedCoord, signal?: AbortSignal): Promise<OpenMeteoForecastRaw> {
    const payload = await httpFetchJson<OpenMeteoForecastRaw | OpenMeteoForecastRaw[]>(
      this.fetchFn,
      this.buildUrl([coord]),
      { headers: { Accept: 'application/json' }, signal },
    );
    const single = Array.isArray(payload) ? payload[0] : payload;
    if (!single) {
      throw new Error('Empty forecast response from Open-Meteo');
    }
    return single;
  }

  async fetchResilient(coord: QuantizedCoord): Promise<ResilientFetchResult<OpenMeteoForecastRaw>> {
    return fetchWithResilience({
      cache: this.cache,
      cacheKey: `om:forecast:${coord.cellId}`,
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

  /**
   * Fetches up to N coordinates using Open-Meteo multi-coordinate batching (max 50 per HTTP request),
   * serving cached cells first and only querying uncached/expired cells upstream.
   */
  async fetchBatch(
    coords: QuantizedCoord[],
  ): Promise<Map<string, ResilientFetchResult<OpenMeteoForecastRaw>>> {
    const results = new Map<string, ResilientFetchResult<OpenMeteoForecastRaw>>();
    const uniqueByCell = new Map<string, QuantizedCoord>();
    for (const c of coords) {
      uniqueByCell.set(c.cellId, c);
    }

    const toFetch: QuantizedCoord[] = [];
    for (const [cellId, coord] of uniqueByCell.entries()) {
      const cached = await this.cache.get<OpenMeteoForecastRaw>(`om:forecast:${cellId}`);
      if (cached) {
        results.set(cellId, {
          ok: true,
          data: cached.value,
          stale: cached.isStale,
          fetchedAt: new Date(cached.meta.fetchedAt).toISOString(),
          fromCache: true,
        });
      } else {
        toFetch.push(coord);
      }
    }

    for (const chunk of chunkArray(toFetch, 50)) {
      const chunkKey = `om:forecast:batch:${chunk.map((c) => c.cellId).join('|')}`;
      const batchResult = await fetchWithResilience<OpenMeteoForecastRaw[]>({
        cache: this.cache,
        cacheKey: chunkKey,
        ttlMs: 1000, // short chunk key TTL; individual cells are cached below with full ttlMs
        maxStaleMs: 1000,
        breaker: this.breaker,
        timeoutMs: this.timeoutMs + 2000,
        now: this.now,
        sleepFn: this.sleepFn,
        fetcher: async (signal) => {
          const payload = await httpFetchJson<OpenMeteoForecastRaw | OpenMeteoForecastRaw[]>(
            this.fetchFn,
            this.buildUrl(chunk),
            { headers: { Accept: 'application/json' }, signal },
          );
          return Array.isArray(payload) ? payload : [payload];
        },
      });

      if (!batchResult.ok) {
        for (const coord of chunk) {
          results.set(coord.cellId, batchResult);
        }
        continue;
      }

      const fetchedAtMs = this.now();
      for (let i = 0; i < chunk.length; i += 1) {
        const coord = chunk[i];
        const entry = batchResult.data[i];
        if (!coord) {
          continue;
        }
        if (entry) {
          await this.cache.set(`om:forecast:${coord.cellId}`, entry, {
            ttlMs: this.ttlMs,
            maxStaleMs: this.maxStaleMs,
            fetchedAt: fetchedAtMs,
          });
          results.set(coord.cellId, {
            ok: true,
            data: entry,
            stale: false,
            fetchedAt: new Date(fetchedAtMs).toISOString(),
            fromCache: false,
          });
        } else {
          results.set(coord.cellId, { ok: false, reason: 'unavailable' });
        }
      }
    }

    return results;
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

export class OpenMeteoAirQualityAdapter
  implements IProviderAdapter<QuantizedCoord, OpenMeteoAirQualityRaw>
{
  readonly id = 'open-meteo-aq';
  readonly name = 'Copernicus CAMS (ECMWF via Open-Meteo)';
  readonly attribution =
    'Copernicus Atmosphere Monitoring Service (CAMS / ECMWF) via Open-Meteo (CC BY 4.0 non-commercial)';
  readonly ttlMs = 60 * 60_000;
  readonly maxStaleMs = 6 * 60 * 60_000;

  private readonly cache: ICacheStore;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly sleepFn?: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  readonly breaker: CircuitBreaker;
  private readonly inFlight = new Map<string, Promise<ResilientFetchResult<OpenMeteoAirQualityRaw>>>();

  constructor(deps: OpenMeteoAdapterDeps) {
    this.cache = deps.cache;
    this.fetchFn = deps.fetchFn ?? globalThis.fetch;
    this.now = deps.now ?? (() => Date.now());
    this.sleepFn = deps.sleepFn;
    this.timeoutMs = deps.timeoutMs ?? 6000;
    this.breaker = new CircuitBreaker({ now: this.now });
  }

  private buildUrl(coords: QuantizedCoord[], explicitDomain?: CamsDomain | 'auto'): string {
    const url = new URL('https://air-quality-api.open-meteo.com/v1/air-quality');
    url.searchParams.set('latitude', coords.map((c) => c.lat.toFixed(4)).join(','));
    url.searchParams.set('longitude', coords.map((c) => c.lon.toFixed(4)).join(','));
    url.searchParams.set('hourly', AQ_HOURLY_VARS.join(','));
    url.searchParams.set('forecast_days', '5');
    url.searchParams.set('past_days', '1');
    url.searchParams.set('timezone', 'UTC');
    if (explicitDomain) {
      url.searchParams.set('domains', explicitDomain);
    }
    return url.toString();
  }

  async fetch(coord: QuantizedCoord, signal?: AbortSignal): Promise<OpenMeteoAirQualityRaw> {
    const domain = selectCamsDomain(coord.lat, coord.lon);
    const payload = await httpFetchJson<OpenMeteoAirQualityRaw | OpenMeteoAirQualityRaw[]>(
      this.fetchFn,
      this.buildUrl([coord], domain),
      { headers: { Accept: 'application/json' }, signal },
    );
    const single = Array.isArray(payload) ? payload[0] : payload;
    if (!single) {
      throw new Error('Empty air quality response from Open-Meteo');
    }
    return single;
  }

  async fetchResilient(coord: QuantizedCoord): Promise<ResilientFetchResult<OpenMeteoAirQualityRaw>> {
    return fetchWithResilience({
      cache: this.cache,
      cacheKey: `om:aq:${coord.cellId}`,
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

  async fetchBatch(
    coords: QuantizedCoord[],
  ): Promise<Map<string, ResilientFetchResult<OpenMeteoAirQualityRaw>>> {
    const results = new Map<string, ResilientFetchResult<OpenMeteoAirQualityRaw>>();
    const uniqueByCell = new Map<string, QuantizedCoord>();
    for (const c of coords) {
      uniqueByCell.set(c.cellId, c);
    }

    const toFetch: QuantizedCoord[] = [];
    for (const [cellId, coord] of uniqueByCell.entries()) {
      const cached = await this.cache.get<OpenMeteoAirQualityRaw>(`om:aq:${cellId}`);
      if (cached) {
        results.set(cellId, {
          ok: true,
          data: cached.value,
          stale: cached.isStale,
          fetchedAt: new Date(cached.meta.fetchedAt).toISOString(),
          fromCache: true,
        });
      } else {
        toFetch.push(coord);
      }
    }

    for (const chunk of chunkArray(toFetch, 50)) {
      const chunkKey = `om:aq:batch:${chunk.map((c) => c.cellId).join('|')}`;
      const batchResult = await fetchWithResilience<OpenMeteoAirQualityRaw[]>({
        cache: this.cache,
        cacheKey: chunkKey,
        ttlMs: 1000,
        maxStaleMs: 1000,
        breaker: this.breaker,
        timeoutMs: this.timeoutMs + 2000,
        now: this.now,
        sleepFn: this.sleepFn,
        fetcher: async (signal) => {
          const payload = await httpFetchJson<OpenMeteoAirQualityRaw | OpenMeteoAirQualityRaw[]>(
            this.fetchFn,
            this.buildUrl(chunk, 'auto'),
            { headers: { Accept: 'application/json' }, signal },
          );
          return Array.isArray(payload) ? payload : [payload];
        },
      });

      if (!batchResult.ok) {
        for (const coord of chunk) {
          results.set(coord.cellId, batchResult);
        }
        continue;
      }

      const fetchedAtMs = this.now();
      for (let i = 0; i < chunk.length; i += 1) {
        const coord = chunk[i];
        const entry = batchResult.data[i];
        if (!coord) {
          continue;
        }
        if (entry) {
          await this.cache.set(`om:aq:${coord.cellId}`, entry, {
            ttlMs: this.ttlMs,
            maxStaleMs: this.maxStaleMs,
            fetchedAt: fetchedAtMs,
          });
          results.set(coord.cellId, {
            ok: true,
            data: entry,
            stale: false,
            fetchedAt: new Date(fetchedAtMs).toISOString(),
            fromCache: false,
          });
        } else {
          results.set(coord.cellId, { ok: false, reason: 'unavailable' });
        }
      }
    }

    return results;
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

export class OpenMeteoFloodAdapter
  implements IProviderAdapter<QuantizedCoord, OpenMeteoFloodRaw>
{
  readonly id = 'open-meteo-flood';
  readonly name = 'Open-Meteo GloFAS Flood';
  readonly attribution = 'Open-Meteo / Copernicus GloFAS (CC BY 4.0)';
  readonly ttlMs = 4 * 60 * 60_000;
  readonly maxStaleMs = 24 * 60 * 60_000;

  private readonly cache: ICacheStore;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly sleepFn?: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  readonly breaker: CircuitBreaker;
  private readonly inFlight = new Map<string, Promise<ResilientFetchResult<OpenMeteoFloodRaw>>>();

  constructor(deps: OpenMeteoAdapterDeps) {
    this.cache = deps.cache;
    this.fetchFn = deps.fetchFn ?? globalThis.fetch;
    this.now = deps.now ?? (() => Date.now());
    this.sleepFn = deps.sleepFn;
    this.timeoutMs = deps.timeoutMs ?? 6000;
    this.breaker = new CircuitBreaker({ now: this.now });
  }

  private buildUrl(coords: QuantizedCoord[]): string {
    const url = new URL('https://flood-api.open-meteo.com/v1/flood');
    url.searchParams.set('latitude', coords.map((c) => c.lat.toFixed(4)).join(','));
    url.searchParams.set('longitude', coords.map((c) => c.lon.toFixed(4)).join(','));
    url.searchParams.set('daily', FLOOD_DAILY_VARS.join(','));
    url.searchParams.set('forecast_days', '10');
    url.searchParams.set('past_days', '30');
    return url.toString();
  }

  async fetch(coord: QuantizedCoord, signal?: AbortSignal): Promise<OpenMeteoFloodRaw> {
    const payload = await httpFetchJson<OpenMeteoFloodRaw | OpenMeteoFloodRaw[]>(
      this.fetchFn,
      this.buildUrl([coord]),
      { headers: { Accept: 'application/json' }, signal },
    );
    const single = Array.isArray(payload) ? payload[0] : payload;
    if (!single) {
      throw new Error('Empty flood response from Open-Meteo');
    }
    return single;
  }

  async fetchResilient(coord: QuantizedCoord): Promise<ResilientFetchResult<OpenMeteoFloodRaw>> {
    return fetchWithResilience({
      cache: this.cache,
      cacheKey: `om:flood:${coord.cellId}`,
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

  async fetchBatch(
    coords: QuantizedCoord[],
  ): Promise<Map<string, ResilientFetchResult<OpenMeteoFloodRaw>>> {
    const results = new Map<string, ResilientFetchResult<OpenMeteoFloodRaw>>();
    const uniqueByCell = new Map<string, QuantizedCoord>();
    for (const c of coords) {
      uniqueByCell.set(c.cellId, c);
    }

    const toFetch: QuantizedCoord[] = [];
    for (const [cellId, coord] of uniqueByCell.entries()) {
      const cached = await this.cache.get<OpenMeteoFloodRaw>(`om:flood:${cellId}`);
      if (cached) {
        results.set(cellId, {
          ok: true,
          data: cached.value,
          stale: cached.isStale,
          fetchedAt: new Date(cached.meta.fetchedAt).toISOString(),
          fromCache: true,
        });
      } else {
        toFetch.push(coord);
      }
    }

    for (const chunk of chunkArray(toFetch, 50)) {
      const chunkKey = `om:flood:batch:${chunk.map((c) => c.cellId).join('|')}`;
      const batchResult = await fetchWithResilience<OpenMeteoFloodRaw[]>({
        cache: this.cache,
        cacheKey: chunkKey,
        ttlMs: 1000,
        maxStaleMs: 1000,
        breaker: this.breaker,
        timeoutMs: this.timeoutMs + 2000,
        now: this.now,
        sleepFn: this.sleepFn,
        fetcher: async (signal) => {
          const payload = await httpFetchJson<OpenMeteoFloodRaw | OpenMeteoFloodRaw[]>(
            this.fetchFn,
            this.buildUrl(chunk),
            { headers: { Accept: 'application/json' }, signal },
          );
          return Array.isArray(payload) ? payload : [payload];
        },
      });

      if (!batchResult.ok) {
        for (const coord of chunk) {
          results.set(coord.cellId, batchResult);
        }
        continue;
      }

      const fetchedAtMs = this.now();
      for (let i = 0; i < chunk.length; i += 1) {
        const coord = chunk[i];
        const entry = batchResult.data[i];
        if (!coord) {
          continue;
        }
        if (entry) {
          await this.cache.set(`om:flood:${coord.cellId}`, entry, {
            ttlMs: this.ttlMs,
            maxStaleMs: this.maxStaleMs,
            fetchedAt: fetchedAtMs,
          });
          results.set(coord.cellId, {
            ok: true,
            data: entry,
            stale: false,
            fetchedAt: new Date(fetchedAtMs).toISOString(),
            fromCache: false,
          });
        } else {
          results.set(coord.cellId, { ok: false, reason: 'unavailable' });
        }
      }
    }

    return results;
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

export class OpenMeteoElevationAdapter
  implements IProviderAdapter<QuantizedCoord, number | null>
{
  readonly id = 'open-meteo-elevation';
  readonly name = 'Open-Meteo Elevation (Copernicus DEM)';
  readonly attribution = OPEN_METEO_ATTRIBUTION;
  readonly ttlMs = 7 * 24 * 60 * 60_000;
  readonly maxStaleMs = 30 * 24 * 60 * 60_000;

  private readonly cache: ICacheStore;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly sleepFn?: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  readonly breaker: CircuitBreaker;
  private readonly inFlight = new Map<string, Promise<ResilientFetchResult<number | null>>>();

  constructor(deps: OpenMeteoAdapterDeps) {
    this.cache = deps.cache;
    this.fetchFn = deps.fetchFn ?? globalThis.fetch;
    this.now = deps.now ?? (() => Date.now());
    this.sleepFn = deps.sleepFn;
    this.timeoutMs = deps.timeoutMs ?? 5000;
    this.breaker = new CircuitBreaker({ now: this.now });
  }

  private buildUrl(coords: QuantizedCoord[]): string {
    const url = new URL('https://api.open-meteo.com/v1/elevation');
    url.searchParams.set('latitude', coords.map((c) => c.lat.toFixed(4)).join(','));
    url.searchParams.set('longitude', coords.map((c) => c.lon.toFixed(4)).join(','));
    return url.toString();
  }

  async fetch(coord: QuantizedCoord, signal?: AbortSignal): Promise<number | null> {
    const payload = await httpFetchJson<OpenMeteoElevationRaw>(
      this.fetchFn,
      this.buildUrl([coord]),
      { headers: { Accept: 'application/json' }, signal },
    );
    return finiteOrNull(payload.elevation?.[0]);
  }

  async fetchResilient(coord: QuantizedCoord): Promise<ResilientFetchResult<number | null>> {
    return fetchWithResilience({
      cache: this.cache,
      cacheKey: `om:elev:${coord.cellId}`,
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

  async fetchBatch(
    coords: QuantizedCoord[],
  ): Promise<Map<string, ResilientFetchResult<number | null>>> {
    const results = new Map<string, ResilientFetchResult<number | null>>();
    const uniqueByCell = new Map<string, QuantizedCoord>();
    for (const c of coords) {
      uniqueByCell.set(c.cellId, c);
    }

    const toFetch: QuantizedCoord[] = [];
    for (const [cellId, coord] of uniqueByCell.entries()) {
      const cached = await this.cache.get<number | null>(`om:elev:${cellId}`);
      if (cached) {
        results.set(cellId, {
          ok: true,
          data: cached.value,
          stale: cached.isStale,
          fetchedAt: new Date(cached.meta.fetchedAt).toISOString(),
          fromCache: true,
        });
      } else {
        toFetch.push(coord);
      }
    }

    for (const chunk of chunkArray(toFetch, 100)) {
      const chunkKey = `om:elev:batch:${chunk.map((c) => c.cellId).join('|')}`;
      const batchResult = await fetchWithResilience<Array<number | null>>({
        cache: this.cache,
        cacheKey: chunkKey,
        ttlMs: 1000,
        maxStaleMs: 1000,
        breaker: this.breaker,
        timeoutMs: this.timeoutMs,
        now: this.now,
        sleepFn: this.sleepFn,
        fetcher: async (signal) => {
          const payload = await httpFetchJson<OpenMeteoElevationRaw>(
            this.fetchFn,
            this.buildUrl(chunk),
            { headers: { Accept: 'application/json' }, signal },
          );
          return Array.isArray(payload.elevation) ? payload.elevation : [];
        },
      });

      if (!batchResult.ok) {
        for (const coord of chunk) {
          results.set(coord.cellId, batchResult);
        }
        continue;
      }

      const fetchedAtMs = this.now();
      for (let i = 0; i < chunk.length; i += 1) {
        const coord = chunk[i];
        if (!coord) {
          continue;
        }
        const elev = finiteOrNull(batchResult.data[i]);
        await this.cache.set(`om:elev:${coord.cellId}`, elev, {
          ttlMs: this.ttlMs,
          maxStaleMs: this.maxStaleMs,
          fetchedAt: fetchedAtMs,
        });
        results.set(coord.cellId, {
          ok: true,
          data: elev,
          stale: false,
          fetchedAt: new Date(fetchedAtMs).toISOString(),
          fromCache: false,
        });
      }
    }

    return results;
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
