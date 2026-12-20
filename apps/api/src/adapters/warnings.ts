import {
  foldTurkish,
  type HazardId,
  type OfficialWarning,
  type ProviderHealthStatus,
  type QuantizedCoord,
  type WarningSeverity,
  type WarningState,
} from '@aiolus/shared-types';
import type { ICacheStore } from '../cache/cache.js';
import {
  CircuitBreaker,
  fetchWithResilience,
  haversineKm,
  httpFetchJson,
  httpFetchText,
  type ResilientFetchResult,
} from './base.js';
import type { MgmProxyAdapter } from './mgm.js';

export const METEOALARM_SLUGS: Record<string, string> = {
  AT: 'austria',
  BE: 'belgium',
  BA: 'bosnia-herzegovina',
  BG: 'bulgaria',
  HR: 'croatia',
  CY: 'cyprus',
  CZ: 'czechia',
  DK: 'denmark',
  EE: 'estonia',
  FI: 'finland',
  FR: 'france',
  DE: 'germany',
  GR: 'greece',
  HU: 'hungary',
  IS: 'iceland',
  IE: 'ireland',
  IT: 'italy',
  LV: 'latvia',
  LT: 'lithuania',
  LU: 'luxembourg',
  MT: 'malta',
  MD: 'moldova',
  ME: 'montenegro',
  NL: 'netherlands',
  MK: 'north-macedonia',
  NO: 'norway',
  PL: 'poland',
  PT: 'portugal',
  RO: 'romania',
  RS: 'serbia',
  SK: 'slovakia',
  SI: 'slovenia',
  ES: 'spain',
  SE: 'sweden',
  CH: 'switzerland',
  GB: 'united-kingdom',
  UA: 'ukraine',
};

export interface WarningsQuery {
  coord: QuantizedCoord;
  iso2: string | null;
  province?: string;
}

export interface WarningsAggregateResult {
  warningState: WarningState;
  warnings: OfficialWarning[];
  sources: string[];
  stale: boolean;
}

interface NwsAlertsResponse {
  features?: Array<{
    id?: string;
    properties?: {
      id?: string;
      event?: string;
      headline?: string;
      description?: string;
      severity?: string;
      effective?: string;
      expires?: string;
      areaDesc?: string;
      senderName?: string;
      '@id'?: string;
    };
  }>;
}

interface GdacsFeatureRaw {
  geometry?: {
    type?: string;
    coordinates?: [number, number];
  };
  properties?: {
    eventid?: number | string;
    eventtype?: string;
    name?: string;
    description?: string;
    alertlevel?: string;
    country?: string;
    iso3?: string;
    fromdate?: string;
    todate?: string;
    url?: {
      report?: string;
    };
  };
}

interface GdacsGeoJsonResponse {
  features?: GdacsFeatureRaw[];
}

const WARNINGS_TTL_MS = 5 * 60_000;
const WARNINGS_MAX_STALE_MS = 30 * 60_000;

function extractTag(xml: string, tagName: string): string | null {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i');
  const m = re.exec(xml);
  if (!m?.[1]) {
    return null;
  }
  return m[1]
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .trim();
}

function classifyHazardsFromText(text: string): HazardId[] {
  const f = foldTurkish(text);
  const out: HazardId[] = [];
  if (f.includes('heat') || f.includes('temperature') || f.includes('sicak')) {
    out.push('heat');
  }
  if (f.includes('flood') || f.includes('rain') || f.includes('hydro') || f.includes('fl')) {
    out.push('flood');
  }
  if (f.includes('smoke') || f.includes('wildfire') || f.includes('forest fire') || f.includes('air') || f.includes('dust')) {
    out.push('air');
  }
  if (
    f.includes('wind') ||
    f.includes('storm') ||
    f.includes('thunder') ||
    f.includes('tornado') ||
    f.includes('cyclone') ||
    f.includes('hail')
  ) {
    out.push('storm');
  }
  return out.length > 0 ? out : ['storm'];
}

function mapSeverityToken(raw: string | null | undefined): WarningSeverity | null {
  const f = foldTurkish(raw ?? '');
  if (f.includes('red') || f.includes('extreme')) {
    return 'red';
  }
  if (f.includes('orange') || f.includes('severe')) {
    return 'orange';
  }
  if (f.includes('yellow') || f.includes('moderate')) {
    return 'yellow';
  }
  return null;
}

export function parseMeteoalarmAtom(xml: string, countrySlug: string): OfficialWarning[] {
  const entryRegex = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  const warnings: OfficialWarning[] = [];
  const nowIso = new Date().toISOString();

  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = entryRegex.exec(xml)) !== null) {
    const body = match[1] ?? '';
    const title = extractTag(body, 'title') ?? 'MeteoAlarm Warning';
    const severity =
      mapSeverityToken(extractTag(body, 'cap:severity')) ??
      mapSeverityToken(extractTag(body, 'cap:awareness_level')) ??
      mapSeverityToken(title);

    // Ignore green / minor non-warning entries.
    if (!severity) {
      continue;
    }

    const id = extractTag(body, 'id') ?? `meteoalarm:${countrySlug}:${index}`;
    const event = extractTag(body, 'cap:event') ?? title;
    const areaDesc = extractTag(body, 'cap:areaDesc') ?? undefined;
    const effective = extractTag(body, 'cap:effective') ?? extractTag(body, 'cap:onset') ?? nowIso;
    const expires = extractTag(body, 'cap:expires') ?? nowIso;

    warnings.push({
      id,
      source: 'MeteoAlarm (EUMETNET)',
      severity,
      hazards: classifyHazardsFromText(`${event} ${title}`),
      title,
      description: areaDesc,
      effectiveFrom: effective,
      expiresAt: expires,
      regionCode: countrySlug.toUpperCase(),
      url: `https://meteoalarm.org/en/live/region/${countrySlug}`,
    });
    index += 1;
  }

  return warnings;
}

export function parseNwsAlerts(payload: NwsAlertsResponse): OfficialWarning[] {
  const features = Array.isArray(payload.features) ? payload.features : [];
  const nowIso = new Date().toISOString();
  const warnings: OfficialWarning[] = [];

  for (let i = 0; i < features.length; i += 1) {
    const props = features[i]?.properties;
    if (!props) {
      continue;
    }
    const severity = mapSeverityToken(props.severity) ?? 'yellow';
    const title = props.headline?.trim() || props.event?.trim() || 'NOAA NWS Alert';
    warnings.push({
      id: props.id ?? features[i]?.id ?? `nws:${i}`,
      source: props.senderName ?? 'NOAA National Weather Service',
      severity,
      hazards: classifyHazardsFromText(`${props.event ?? ''} ${title}`),
      title,
      description: props.description?.slice(0, 400),
      effectiveFrom: props.effective ?? nowIso,
      expiresAt: props.expires ?? nowIso,
      regionCode: props.areaDesc,
      url: props['@id'] ?? 'https://alerts.weather.gov/',
    });
  }

  return warnings;
}

export function filterGdacsAlertsForPoint(
  payload: GdacsGeoJsonResponse,
  coord: QuantizedCoord,
  radiusKm = 250,
): OfficialWarning[] {
  const features = Array.isArray(payload.features) ? payload.features : [];
  const nowIso = new Date().toISOString();
  const warnings: OfficialWarning[] = [];

  for (let i = 0; i < features.length; i += 1) {
    const feature = features[i];
    const props = feature?.properties;
    const geomCoords = feature?.geometry?.coordinates;
    if (!props || !Array.isArray(geomCoords) || geomCoords.length < 2) {
      continue;
    }

    const lon = geomCoords[0];
    const lat = geomCoords[1];
    if (typeof lat !== 'number' || typeof lon !== 'number') {
      continue;
    }

    const distKm = haversineKm(coord.lat, coord.lon, lat, lon);
    if (distKm > radiusKm) {
      continue;
    }

    const severity = mapSeverityToken(props.alertlevel);
    if (!severity) {
      continue;
    }

    const typeCode = (props.eventtype ?? '').toUpperCase();
    const hazards: HazardId[] =
      typeCode === 'FL'
        ? ['flood']
        : typeCode === 'TC'
          ? ['storm', 'flood']
          : typeCode === 'DR'
            ? ['heat']
            : typeCode === 'WF'
              ? ['air', 'heat']
              : ['storm'];

    warnings.push({
      id: `gdacs:${typeCode}:${props.eventid ?? i}`,
      source: 'GDACS (UN / European Commission)',
      severity,
      hazards,
      title: props.name?.trim() || `GDACS ${typeCode} Alert`,
      description: props.description?.trim() || undefined,
      effectiveFrom: props.fromdate ?? nowIso,
      expiresAt: props.todate ?? nowIso,
      regionCode: props.country,
      url: props.url?.report ?? 'https://www.gdacs.org/',
    });
  }

  return warnings;
}

export interface WarningsAggregatorDeps {
  cache: ICacheStore;
  mgmAdapter: MgmProxyAdapter;
  fetchFn?: typeof fetch;
  now?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

/**
 * Strict 3-state official warning aggregator:
 * - 'active': one or more active official warnings matched
 * - 'none_active': covered national feed queried cleanly with 0 active warnings
 * - 'unsupported_region': no covered/operational national feed and no active GDACS alert
 */
export class WarningsAggregator {
  private readonly cache: ICacheStore;
  private readonly mgmAdapter: MgmProxyAdapter;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly sleepFn?: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;

  readonly meteoalarmBreaker: CircuitBreaker;
  readonly nwsBreaker: CircuitBreaker;
  readonly gdacsBreaker: CircuitBreaker;

  private readonly meteoalarmInFlight = new Map<string, Promise<ResilientFetchResult<OfficialWarning[]>>>();
  private readonly nwsInFlight = new Map<string, Promise<ResilientFetchResult<OfficialWarning[]>>>();
  private readonly gdacsInFlight = new Map<string, Promise<ResilientFetchResult<GdacsGeoJsonResponse>>>();

  constructor(deps: WarningsAggregatorDeps) {
    this.cache = deps.cache;
    this.mgmAdapter = deps.mgmAdapter;
    this.fetchFn = deps.fetchFn ?? globalThis.fetch;
    this.now = deps.now ?? (() => Date.now());
    this.sleepFn = deps.sleepFn;
    this.timeoutMs = deps.timeoutMs ?? 5000;

    this.meteoalarmBreaker = new CircuitBreaker({ now: this.now });
    this.nwsBreaker = new CircuitBreaker({ now: this.now });
    this.gdacsBreaker = new CircuitBreaker({ now: this.now });
  }

  private async fetchMeteoalarm(slug: string): Promise<ResilientFetchResult<OfficialWarning[]>> {
    return fetchWithResilience({
      cache: this.cache,
      cacheKey: `warn:meteoalarm:${slug}`,
      ttlMs: WARNINGS_TTL_MS,
      maxStaleMs: WARNINGS_MAX_STALE_MS,
      breaker: this.meteoalarmBreaker,
      inFlight: this.meteoalarmInFlight,
      timeoutMs: this.timeoutMs,
      now: this.now,
      sleepFn: this.sleepFn,
      fetcher: async (signal) => {
        const xml = await httpFetchText(
          this.fetchFn,
          `https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-${encodeURIComponent(slug)}`,
          { headers: { Accept: 'application/atom+xml, application/xml, text/xml' }, signal },
        );
        return parseMeteoalarmAtom(xml, slug);
      },
    });
  }

  private async fetchNws(coord: QuantizedCoord): Promise<ResilientFetchResult<OfficialWarning[]>> {
    return fetchWithResilience({
      cache: this.cache,
      cacheKey: `warn:nws:${coord.cellId}`,
      ttlMs: WARNINGS_TTL_MS,
      maxStaleMs: WARNINGS_MAX_STALE_MS,
      breaker: this.nwsBreaker,
      inFlight: this.nwsInFlight,
      timeoutMs: this.timeoutMs,
      now: this.now,
      sleepFn: this.sleepFn,
      fetcher: async (signal) => {
        const url = `https://api.weather.gov/alerts/active?point=${coord.lat.toFixed(4)},${coord.lon.toFixed(4)}`;
        const payload = await httpFetchJson<NwsAlertsResponse>(this.fetchFn, url, {
          headers: {
            Accept: 'application/geo+json',
            'User-Agent': 'AiolusRiskPlatform/0.1 (climate-risk-transparency)',
          },
          signal,
        });
        return parseNwsAlerts(payload);
      },
    });
  }

  private async fetchGdacs(): Promise<ResilientFetchResult<GdacsGeoJsonResponse>> {
    return fetchWithResilience({
      cache: this.cache,
      cacheKey: 'warn:gdacs:global',
      ttlMs: WARNINGS_TTL_MS,
      maxStaleMs: WARNINGS_MAX_STALE_MS,
      breaker: this.gdacsBreaker,
      inFlight: this.gdacsInFlight,
      timeoutMs: this.timeoutMs,
      now: this.now,
      sleepFn: this.sleepFn,
      fetcher: (signal) =>
        httpFetchJson<GdacsGeoJsonResponse>(
          this.fetchFn,
          'https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=TC,FL,DR,WF',
          { headers: { Accept: 'application/json' }, signal },
        ),
    });
  }

  async getWarnings(query: WarningsQuery): Promise<WarningsAggregateResult> {
    const iso2 = query.iso2 ? query.iso2.trim().toUpperCase() : null;
    const warnings: OfficialWarning[] = [];
    const sources: string[] = [];
    let stale = false;
    let nationalFeedOperational = false;

    const tasks: Array<Promise<void>> = [];

    // 1. National warning feed based on ISO2
    if (iso2 === 'TR') {
      if (this.mgmAdapter.isEnabled()) {
        tasks.push(
          this.mgmAdapter.fetchWarningsResilient(query.province).then((res) => {
            if (res.ok) {
              nationalFeedOperational = true;
              warnings.push(...res.data);
              sources.push('MGM MeteoUyarı');
              if (res.stale) {
                stale = true;
              }
            }
          }),
        );
      }
    } else if (iso2 === 'US') {
      tasks.push(
        this.fetchNws(query.coord).then((res) => {
          if (res.ok) {
            nationalFeedOperational = true;
            warnings.push(...res.data);
            sources.push('NOAA NWS');
            if (res.stale) {
              stale = true;
            }
          }
        }),
      );
    } else if (iso2 && METEOALARM_SLUGS[iso2]) {
      const slug = METEOALARM_SLUGS[iso2];
      tasks.push(
        this.fetchMeteoalarm(slug).then((res) => {
          if (res.ok) {
            nationalFeedOperational = true;
            warnings.push(...res.data);
            sources.push('MeteoAlarm');
            if (res.stale) {
              stale = true;
            }
          }
        }),
      );
    }

    // 2. Global GDACS severe disaster alerts (always queried as global safety net)
    tasks.push(
      this.fetchGdacs().then((res) => {
        if (res.ok) {
          const matched = filterGdacsAlertsForPoint(res.data, query.coord);
          if (matched.length > 0) {
            warnings.push(...matched);
            sources.push('GDACS');
          }
          if (res.stale) {
            stale = true;
          }
        }
      }),
    );

    await Promise.all(tasks);

    let warningState: WarningState;
    if (warnings.length > 0) {
      warningState = 'active';
    } else if (nationalFeedOperational) {
      warningState = 'none_active';
    } else {
      warningState = 'unsupported_region';
    }

    return {
      warningState,
      warnings,
      sources,
      stale,
    };
  }

  getHealthStatuses(): ProviderHealthStatus[] {
    return [
      this.meteoalarmBreaker.toProviderHealthStatus({
        id: 'warnings-meteoalarm',
        name: 'MeteoAlarm CAP Warnings',
        attribution: 'EUMETNET MeteoAlarm',
        ttlMs: WARNINGS_TTL_MS,
        maxStaleMs: WARNINGS_MAX_STALE_MS,
      }),
      this.nwsBreaker.toProviderHealthStatus({
        id: 'warnings-nws',
        name: 'NOAA NWS Alerts',
        attribution: 'NOAA National Weather Service (Public Domain)',
        ttlMs: WARNINGS_TTL_MS,
        maxStaleMs: WARNINGS_MAX_STALE_MS,
      }),
      this.gdacsBreaker.toProviderHealthStatus({
        id: 'warnings-gdacs',
        name: 'GDACS Global Alerts',
        attribution: 'GDACS (UN / European Commission)',
        ttlMs: WARNINGS_TTL_MS,
        maxStaleMs: WARNINGS_MAX_STALE_MS,
      }),
    ];
  }
}
