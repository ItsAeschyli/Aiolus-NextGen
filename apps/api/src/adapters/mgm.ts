import {
  foldTurkish,
  type HazardId,
  type OfficialWarning,
  type ProviderHealthStatus,
  type WarningSeverity,
} from '@aiolus/shared-types';
import type { ICacheStore } from '../cache/cache.js';
import {
  CircuitBreaker,
  fetchWithResilience,
  httpFetchJson,
  type IProviderAdapter,
  type ResilientFetchResult,
} from './base.js';

export const MGM_ATTRIBUTION = 'Meteoroloji Genel Müdürlüğü (MGM — Türkiye)';

const MGM_HEADERS: Record<string, string> = {
  Origin: 'https://www.mgm.gov.tr',
  Referer: 'https://www.mgm.gov.tr/',
  Accept: 'application/json',
};

export interface MgmStationRaw {
  merkezId?: number;
  il?: string;
  ilce?: string;
  sondurumIstNo?: number;
  saatlikTahminIstNo?: number;
}

export interface MgmObservationRaw {
  istNo?: number;
  sicaklik?: number;
  nem?: number;
  ruzgarHiz?: number;
  ruzgarYon?: number;
  yagis00Now?: number;
  yagis10Dk?: number;
  yagis1Saat?: number;
  yagis6Saat?: number;
  yagis12Saat?: number;
  yagis24Saat?: number;
  hadiseKodu?: string;
  veriZamani?: string;
}

export interface MgmHourlyForecastEntryRaw {
  tarih?: string;
  sicaklik?: number;
  nem?: number;
  ruzgarHizi?: number;
  maksimumRuzgarHizi?: number;
  hadise?: string;
}

export interface MgmHourlyForecastRaw {
  istNo?: number;
  tahmin?: MgmHourlyForecastEntryRaw[];
}

export interface MgmWarningRaw {
  id?: string | number;
  baslik?: string;
  aciklama?: string;
  renk?: string;
  seviye?: string;
  il?: string;
  iller?: string[];
  hadise?: string;
  baslangic?: string;
  bitis?: string;
  url?: string;
}

export interface MgmObservationResult {
  province: string;
  merkezId: number;
  observedAt: string | null;
  temperatureC: number | null;
  relativeHumidityPct: number | null;
  sustainedWindKmh: number | null;
  windGustKmh: number | null;
  rain1hMm: number | null;
  rain6hMm: number | null;
  rain24hMm: number | null;
  /** Raw MGM event code kept informational only — NEVER converted into fake rain mm! */
  eventCode: string | null;
}

export interface MgmRequest {
  province: string;
}

export interface MgmAdapterDeps {
  cache: ICacheStore;
  enabled: boolean;
  baseUrl?: string;
  fetchFn?: typeof fetch;
  now?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

/**
 * Cleans MGM numeric values, converting -999 / -9999 sentinel values and non-finite inputs to null.
 */
export function cleanMgmNumber(value: unknown, options?: { min?: number; max?: number }): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  if (value <= -999 || value === -9999) {
    return null;
  }
  if (options?.min !== undefined && value < options.min) {
    return null;
  }
  if (options?.max !== undefined && value > options.max) {
    return null;
  }
  return Math.round(value * 10) / 10;
}

function mapMgmSeverity(raw: MgmWarningRaw): WarningSeverity {
  const token = foldTurkish(`${raw.renk ?? ''} ${raw.seviye ?? ''} ${raw.baslik ?? ''}`);
  if (token.includes('kirmizi') || token.includes('red') || token.includes('extreme')) {
    return 'red';
  }
  if (token.includes('turuncu') || token.includes('orange') || token.includes('severe')) {
    return 'orange';
  }
  return 'yellow';
}

function mapMgmHazards(raw: MgmWarningRaw): HazardId[] {
  const text = foldTurkish(`${raw.hadise ?? ''} ${raw.baslik ?? ''} ${raw.aciklama ?? ''}`);
  const hazards: HazardId[] = [];
  if (text.includes('sicak') || text.includes('heat')) {
    hazards.push('heat');
  }
  if (
    text.includes('yagis') ||
    text.includes('sel') ||
    text.includes('saganak') ||
    text.includes('flood') ||
    text.includes('rain')
  ) {
    hazards.push('flood');
  }
  if (
    text.includes('firtina') ||
    text.includes('ruzgar') ||
    text.includes('dolu') ||
    text.includes('hortum') ||
    text.includes('gok gurultu') ||
    text.includes('storm') ||
    text.includes('wind')
  ) {
    hazards.push('storm');
  }
  if (text.includes('toz') || text.includes('hava') || text.includes('duman') || text.includes('dust')) {
    hazards.push('air');
  }
  return hazards.length > 0 ? hazards : ['storm'];
}

export function normalizeMgmWarnings(
  rawList: MgmWarningRaw[],
  provinceFilter?: string,
): OfficialWarning[] {
  const foldedProv = provinceFilter ? foldTurkish(provinceFilter) : '';
  const nowIso = new Date().toISOString();
  const warnings: OfficialWarning[] = [];

  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    if (!item) {
      continue;
    }

    if (foldedProv) {
      const targetText = foldTurkish(
        [item.il ?? '', ...(Array.isArray(item.iller) ? item.iller : []), item.baslik ?? ''].join(' '),
      );
      if (targetText && !targetText.includes(foldedProv) && !targetText.includes('turkiye')) {
        continue;
      }
    }

    warnings.push({
      id: `mgm:${item.id ?? i}`,
      source: 'MGM MeteoUyarı',
      severity: mapMgmSeverity(item),
      hazards: mapMgmHazards(item),
      title: item.baslik?.trim() || 'MGM Meteorolojik Uyarı',
      description: item.aciklama?.trim() || undefined,
      effectiveFrom: item.baslangic ?? nowIso,
      expiresAt: item.bitis ?? nowIso,
      regionCode: item.il ?? provinceFilter,
      url: item.url ?? 'https://www.mgm.gov.tr/tahmin/uyari-goster.aspx',
    });
  }

  return warnings;
}

export class MgmProxyAdapter implements IProviderAdapter<MgmRequest, MgmObservationResult> {
  readonly id = 'mgm-proxy';
  readonly name = 'MGM Proxy (Türkiye)';
  readonly attribution = MGM_ATTRIBUTION;
  readonly ttlMs = 15 * 60_000;
  readonly warningsTtlMs = 5 * 60_000;
  readonly maxStaleMs = 2 * 60 * 60_000;

  private readonly cache: ICacheStore;
  private readonly enabled: boolean;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly sleepFn?: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  readonly breaker: CircuitBreaker;
  private readonly obsInFlight = new Map<string, Promise<ResilientFetchResult<MgmObservationResult>>>();
  private readonly warnInFlight = new Map<string, Promise<ResilientFetchResult<MgmWarningRaw[]>>>();

  constructor(deps: MgmAdapterDeps) {
    this.cache = deps.cache;
    this.enabled = deps.enabled;
    this.baseUrl = (deps.baseUrl ?? 'https://servis.mgm.gov.tr/web').replace(/\/+$/, '');
    this.fetchFn = deps.fetchFn ?? globalThis.fetch;
    this.now = deps.now ?? (() => Date.now());
    this.sleepFn = deps.sleepFn;
    this.timeoutMs = deps.timeoutMs ?? 5000;
    this.breaker = new CircuitBreaker({ now: this.now });
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  async fetch(req: MgmRequest, signal?: AbortSignal): Promise<MgmObservationResult> {
    if (!this.enabled) {
      throw new Error('MGM proxy is disabled via ENABLE_MGM_PROXY');
    }

    const province = req.province.trim();
    const stationsUrl = `${this.baseUrl}/merkezler?il=${encodeURIComponent(province)}`;
    const stations = await httpFetchJson<MgmStationRaw[]>(this.fetchFn, stationsUrl, {
      headers: MGM_HEADERS,
      signal,
    });

    const station = Array.isArray(stations) ? stations[0] : undefined;
    if (!station || typeof station.merkezId !== 'number') {
      throw new Error('MGM station not found for province');
    }

    const obsUrl = `${this.baseUrl}/sondurumlar?merkezid=${encodeURIComponent(String(station.merkezId))}`;
    const obsArray = await httpFetchJson<MgmObservationRaw[]>(this.fetchFn, obsUrl, {
      headers: MGM_HEADERS,
      signal,
    });
    const obs = Array.isArray(obsArray) ? obsArray[0] : undefined;
    if (!obs) {
      throw new Error('MGM observation payload empty');
    }

    let windGustKmh: number | null = null;
    const hourlyIstNo = station.saatlikTahminIstNo ?? station.sondurumIstNo;
    if (typeof hourlyIstNo === 'number') {
      try {
        const hourlyUrl = `${this.baseUrl}/tahminler/saatlik?istno=${encodeURIComponent(String(hourlyIstNo))}`;
        const hourlyRaw = await httpFetchJson<MgmHourlyForecastRaw[]>(this.fetchFn, hourlyUrl, {
          headers: MGM_HEADERS,
          signal,
        });
        const firstEntry = Array.isArray(hourlyRaw) ? hourlyRaw[0]?.tahmin?.[0] : undefined;
        windGustKmh = cleanMgmNumber(firstEntry?.maksimumRuzgarHizi, { min: 0, max: 350 });
      } catch {
        // Hourly forecast supplement is optional; retain live station obs cleanly.
      }
    }

    // Strict no-fabrication rule: ONLY read actual numeric rain measurement fields (never event codes).
    const rain1hMm =
      cleanMgmNumber(obs.yagis1Saat, { min: 0, max: 500 }) ??
      cleanMgmNumber(obs.yagis00Now, { min: 0, max: 500 });
    const rain6hMm = cleanMgmNumber(obs.yagis6Saat, { min: 0, max: 1000 });
    const rain24hMm = cleanMgmNumber(obs.yagis24Saat, { min: 0, max: 2000 });

    return {
      province: station.il ?? province,
      merkezId: station.merkezId,
      observedAt: obs.veriZamani ?? new Date(this.now()).toISOString(),
      temperatureC: cleanMgmNumber(obs.sicaklik, { min: -70, max: 65 }),
      relativeHumidityPct: cleanMgmNumber(obs.nem, { min: 0, max: 100 }),
      sustainedWindKmh: cleanMgmNumber(obs.ruzgarHiz, { min: 0, max: 350 }),
      windGustKmh,
      rain1hMm,
      rain6hMm,
      rain24hMm,
      eventCode: typeof obs.hadiseKodu === 'string' && obs.hadiseKodu !== '-999' ? obs.hadiseKodu : null,
    };
  }

  async fetchResilient(req: MgmRequest): Promise<ResilientFetchResult<MgmObservationResult>> {
    if (!this.enabled) {
      return { ok: false, reason: 'disabled', error: 'Disabled via ENABLE_MGM_PROXY=false' };
    }
    const provKey = foldTurkish(req.province);
    if (!provKey) {
      return { ok: false, reason: 'unavailable', error: 'Province name required for MGM lookup' };
    }

    return fetchWithResilience({
      cache: this.cache,
      cacheKey: `mgm:obs:${provKey}`,
      ttlMs: this.ttlMs,
      maxStaleMs: this.maxStaleMs,
      breaker: this.breaker,
      inFlight: this.obsInFlight,
      timeoutMs: this.timeoutMs,
      now: this.now,
      sleepFn: this.sleepFn,
      fetcher: (signal) => this.fetch(req, signal),
    });
  }

  async fetchWarningsResilient(provinceFilter?: string): Promise<ResilientFetchResult<OfficialWarning[]>> {
    if (!this.enabled) {
      return { ok: false, reason: 'disabled', error: 'Disabled via ENABLE_MGM_PROXY=false' };
    }

    const rawResult = await fetchWithResilience<MgmWarningRaw[]>({
      cache: this.cache,
      cacheKey: 'mgm:uyarilar:all',
      ttlMs: this.warningsTtlMs,
      maxStaleMs: this.maxStaleMs,
      breaker: this.breaker,
      inFlight: this.warnInFlight,
      timeoutMs: this.timeoutMs,
      now: this.now,
      sleepFn: this.sleepFn,
      fetcher: async (signal) => {
        const payload = await httpFetchJson<MgmWarningRaw[]>(
          this.fetchFn,
          `${this.baseUrl}/uyarilar`,
          { headers: MGM_HEADERS, signal },
        );
        return Array.isArray(payload) ? payload : [];
      },
    });

    if (!rawResult.ok) {
      return rawResult;
    }

    return {
      ok: true,
      data: normalizeMgmWarnings(rawResult.data, provinceFilter),
      stale: rawResult.stale,
      fetchedAt: rawResult.fetchedAt,
      fromCache: rawResult.fromCache,
    };
  }

  healthCheck(): ProviderHealthStatus {
    return this.breaker.toProviderHealthStatus({
      id: this.id,
      name: this.name,
      attribution: this.attribution,
      ttlMs: this.ttlMs,
      maxStaleMs: this.maxStaleMs,
      disabled: !this.enabled,
      disabledReason: 'Disabled via ENABLE_MGM_PROXY=false.',
    });
  }
}
