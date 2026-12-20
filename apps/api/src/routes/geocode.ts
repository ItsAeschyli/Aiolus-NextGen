import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Logger } from 'pino';
import {
  foldTurkish,
  normalizeSearchQuery,
  type AdminUnitRecord,
  type GeocodeResponse,
  type GeocodeResult,
  type LanguageCode,
} from '@aiolus/shared-types';
import { z } from 'zod';
import type { BoundariesStore, LoadedAdminIndex } from '../boundaries/store.js';
import type { ICacheStore } from '../cache/cache.js';

const OPEN_METEO_GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const OPEN_METEO_TIMEOUT_MS = 3500;
const GEOCODE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const GEOCODE_CACHE_MAX_STALE_MS = 48 * 60 * 60 * 1000;
const MAX_TOTAL_RESULTS = 10;
const MAX_LOCAL_RESULTS = 8;

const geocodeQuerySchema = z
  .object({
    q: z
      .string({
        required_error: 'q is required',
        invalid_type_error: 'q must be a single query string',
      })
      .trim()
      .min(1, 'q must be at least 1 character')
      .max(100, 'q must be at most 100 characters'),
    lang: z.enum(['tr', 'en']).optional().default('tr'),
  })
  .strict();

interface OpenMeteoGeocodingItem {
  id?: number;
  name?: string;
  latitude?: number;
  longitude?: number;
  country_code?: string;
  country?: string;
  admin1?: string;
  admin2?: string;
  feature_code?: string;
}

interface OpenMeteoGeocodingPayload {
  results?: OpenMeteoGeocodingItem[];
}

export interface CreateGeocodeRouterOptions {
  store: BoundariesStore;
  cache: ICacheStore;
  logger: Logger;
  fetchImpl?: typeof fetch;
  enableRemoteGeocode?: boolean;
  remoteTimeoutMs?: number;
}

function localizedUnitName(unit: AdminUnitRecord, lang: LanguageCode): string {
  return lang === 'en' ? unit.nameEn || unit.name : unit.nameTr || unit.name;
}

function buildDisplayName(
  unit: AdminUnitRecord,
  index: LoadedAdminIndex,
  lang: LanguageCode,
): string {
  const parts: string[] = [localizedUnitName(unit, lang)];
  const visited = new Set<string>([unit.unitId]);
  let parentId = unit.parentId;

  while (parentId !== null && parts.length < 3) {
    if (visited.has(parentId)) {
      break;
    }
    visited.add(parentId);
    const parent = index.byId.get(parentId);
    if (!parent) {
      break;
    }
    parts.push(localizedUnitName(parent, lang));
    parentId = parent.parentId;
  }

  return parts.join(', ');
}

function scoreLocalUnit(unit: AdminUnitRecord, normalizedQuery: string): number {
  const candidates = new Set<string>([
    unit.searchKey,
    foldTurkish(unit.name),
    foldTurkish(unit.nameTr),
    foldTurkish(unit.nameEn),
  ]);

  let bestMatchScore = 0;

  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }

    let matchScore = 0;
    if (candidate === normalizedQuery) {
      matchScore = 1000;
    } else if (candidate.startsWith(normalizedQuery)) {
      matchScore = 700;
    } else if (candidate.split(/\s+/).some((token) => token.startsWith(normalizedQuery))) {
      matchScore = 620;
    } else if (candidate.includes(normalizedQuery)) {
      matchScore = 400;
    }

    if (matchScore > 0) {
      const lengthPenalty = Math.min(30, Math.abs(candidate.length - normalizedQuery.length));
      const total = matchScore + (30 - lengthPenalty);
      if (total > bestMatchScore) {
        bestMatchScore = total;
      }
    }
  }

  if (bestMatchScore === 0) {
    return 0;
  }

  const tierBonus = unit.tier === 1 ? 120 : unit.tier === 2 ? 60 : 0;
  const levelBonus = unit.level === 0 ? 90 : unit.level === 1 ? 60 : 30;
  return bestMatchScore + tierBonus + levelBonus;
}

function searchLocalAdmin(
  index: LoadedAdminIndex,
  normalizedQuery: string,
  lang: LanguageCode,
): GeocodeResult[] {
  const scored: Array<{ unit: AdminUnitRecord; score: number }> = [];

  for (const unit of index.units) {
    const score = scoreLocalUnit(unit, normalizedQuery);
    if (score > 0) {
      scored.push({ unit, score });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    if (a.unit.level !== b.unit.level) {
      return a.unit.level - b.unit.level;
    }
    return a.unit.nameTr.localeCompare(b.unit.nameTr, 'tr');
  });

  return scored.slice(0, MAX_LOCAL_RESULTS).map(({ unit }) => ({
    id: `admin:${unit.unitId}`,
    unitId: unit.unitId,
    name: localizedUnitName(unit, lang),
    displayName: buildDisplayName(unit, index, lang),
    adminLabel: unit.localizedLevelLabel[lang],
    iso2: unit.iso2,
    level: unit.level,
    lat: unit.repPoint[1],
    lon: unit.repPoint[0],
    bbox: unit.bbox,
    source: 'local_admin',
  }));
}

function mapOpenMeteoItem(item: OpenMeteoGeocodingItem, lang: LanguageCode): GeocodeResult | null {
  if (
    typeof item.name !== 'string' ||
    item.name.trim().length === 0 ||
    typeof item.latitude !== 'number' ||
    !Number.isFinite(item.latitude) ||
    typeof item.longitude !== 'number' ||
    !Number.isFinite(item.longitude)
  ) {
    return null;
  }

  const iso2 =
    typeof item.country_code === 'string' && item.country_code.trim().length > 0
      ? item.country_code.trim().toUpperCase()
      : 'XX';

  const parts = [item.name.trim()];
  if (typeof item.admin1 === 'string' && item.admin1.trim().length > 0 && item.admin1 !== item.name) {
    parts.push(item.admin1.trim());
  }
  if (typeof item.country === 'string' && item.country.trim().length > 0 && item.country !== item.name) {
    parts.push(item.country.trim());
  }

  const adminLabel = lang === 'en' ? 'Place' : 'Yerleşim';
  const stableId =
    typeof item.id === 'number'
      ? `open_meteo:${item.id}`
      : `open_meteo:${iso2}:${item.latitude.toFixed(3)}:${item.longitude.toFixed(3)}`;

  return {
    id: stableId,
    name: item.name.trim(),
    displayName: parts.join(', '),
    adminLabel,
    iso2,
    lat: item.latitude,
    lon: item.longitude,
    source: 'open_meteo',
  };
}

async function fetchOpenMeteoResults(
  rawQuery: string,
  normalizedQuery: string,
  lang: LanguageCode,
  cache: ICacheStore,
  logger: Logger,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<GeocodeResult[]> {
  if (normalizedQuery.length < 2) {
    return [];
  }

  const cacheKey = `geocode:open-meteo:${lang}:${normalizedQuery}`;
  const cached = await cache.get<GeocodeResult[]>(cacheKey);
  if (cached && !cached.isStale) {
    return cached.value;
  }

  const url = new URL(OPEN_METEO_GEOCODE_URL);
  url.searchParams.set('name', rawQuery);
  url.searchParams.set('count', '6');
  url.searchParams.set('language', lang);
  url.searchParams.set('format', 'json');

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    if (!response.ok) {
      logger.warn(
        { provider: 'open-meteo-geocode', statusCode: response.status },
        'Open-Meteo geocoding returned non-OK response; falling back to local admin results',
      );
      return cached ? cached.value : [];
    }

    const payload = (await response.json()) as OpenMeteoGeocodingPayload;
    const rawItems = Array.isArray(payload.results) ? payload.results : [];
    const mapped = rawItems
      .map((item) => mapOpenMeteoItem(item, lang))
      .filter((item): item is GeocodeResult => item !== null);

    await cache.set(cacheKey, mapped, {
      ttlMs: GEOCODE_CACHE_TTL_MS,
      maxStaleMs: GEOCODE_CACHE_MAX_STALE_MS,
    });

    return mapped;
  } catch {
    logger.warn(
      { provider: 'open-meteo-geocode', status: 'degraded' },
      'Open-Meteo geocoding failed or timed out; degrading gracefully to local admin results',
    );
    return cached ? cached.value : [];
  } finally {
    clearTimeout(timeoutId);
  }
}

function mergeResults(localResults: GeocodeResult[], remoteResults: GeocodeResult[]): GeocodeResult[] {
  const merged: GeocodeResult[] = [...localResults];
  const seenKeys = new Set<string>(
    localResults.map((r) => `${r.iso2}:${foldTurkish(r.name)}`),
  );

  for (const remote of remoteResults) {
    if (merged.length >= MAX_TOTAL_RESULTS) {
      break;
    }
    const dedupeKey = `${remote.iso2}:${foldTurkish(remote.name)}`;
    if (seenKeys.has(dedupeKey)) {
      continue;
    }
    seenKeys.add(dedupeKey);
    merged.push(remote);
  }

  return merged.slice(0, MAX_TOTAL_RESULTS);
}

export function createGeocodeRouter(options: CreateGeocodeRouterOptions): Router {
  const {
    store,
    cache,
    logger,
    fetchImpl = globalThis.fetch,
    enableRemoteGeocode = true,
    remoteTimeoutMs = OPEN_METEO_TIMEOUT_MS,
  } = options;

  const router = Router();

  router.get('/geocode', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = geocodeQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({
          error: 'invalid_query',
          message: 'Invalid query parameters. Provide q (1-100 chars) and optional lang (tr|en).',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        });
        return;
      }

      const { q, lang } = parsed.data;
      const normalizedQuery = normalizeSearchQuery(q);

      if (normalizedQuery.length === 0) {
        const emptyResponse: GeocodeResponse = { query: q, results: [] };
        res.status(200).json(emptyResponse);
        return;
      }

      const adminIndex = await store.getAdminIndex();
      const localResults = adminIndex ? searchLocalAdmin(adminIndex, normalizedQuery, lang) : [];

      const remoteResults =
        enableRemoteGeocode && typeof fetchImpl === 'function'
          ? await fetchOpenMeteoResults(
              q,
              normalizedQuery,
              lang,
              cache,
              logger,
              fetchImpl,
              remoteTimeoutMs,
            )
          : [];

      const results = mergeResults(localResults, remoteResults);
      const response: GeocodeResponse = {
        query: q,
        results,
      };
      res.status(200).json(response);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
