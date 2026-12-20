import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  DEFAULT_GRID_DEG,
  quantizeCoord,
  type CoolingPoi,
  type PoiCategory,
  type PoisResponse,
  type Tier1ContextResponse,
} from '@aiolus/shared-types';
import { z } from 'zod';
import { haversineKm } from '../adapters/base.js';
import type { ICacheStore } from '../cache/cache.js';
import { ensureGlobalGibsLayer, isInsideTurkeyTier1, type Tier1Store } from '../tier1/store.js';

const RASTER_LAYERS = new Set(['dem_slope', 'sentinel3_lst', 'worldcover']);
const OVERPASS_ENDPOINT = 'https://overpass-api.de/api/interpreter';
const OVERPASS_TIMEOUT_MS = 4000;
const OVERPASS_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const OVERPASS_CACHE_MAX_STALE_MS = 24 * 60 * 60 * 1000;
const MAX_POIS_RETURNED = 30;

function coordinateParam(min: number, max: number, name: string) {
  return z
    .string({
      required_error: `${name} is required`,
      invalid_type_error: `${name} must be a single numeric query parameter`,
    })
    .trim()
    .min(1, `${name} must not be empty`)
    .refine((value) => Number.isFinite(Number(value)), {
      message: `${name} must be a valid finite number`,
    })
    .transform((value) => Number(value))
    .refine((num) => num >= min && num <= max, {
      message: `${name} must be between ${min} and ${max}`,
    });
}

const isoCodeOptional = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{2}$/, 'iso must be a 2-letter ISO-3166-1 alpha-2 code')
  .transform((v) => v.toUpperCase())
  .optional();

const tier1ContextQuerySchema = z
  .object({
    lat: coordinateParam(-90, 90, 'lat'),
    lon: coordinateParam(-180, 180, 'lon'),
    iso: isoCodeOptional,
    iso2: isoCodeOptional,
  })
  .strict();

const poisQuerySchema = z
  .object({
    lat: coordinateParam(-90, 90, 'lat'),
    lon: coordinateParam(-180, 180, 'lon'),
    radius: z
      .string()
      .trim()
      .min(1)
      .refine((v) => Number.isFinite(Number(v)), { message: 'radius must be a finite number' })
      .transform((v) => Math.round(Number(v)))
      .refine((n) => n >= 500 && n <= 5000, {
        message: 'radius must be between 500 and 5000 meters',
      })
      .optional()
      .default('3000'),
  })
  .strict();

interface OverpassElement {
  type?: string;
  id?: number;
  lat?: number;
  lon?: number;
  center?: {
    lat?: number;
    lon?: number;
  };
  tags?: Record<string, string>;
}

interface OverpassPayload {
  elements?: OverpassElement[];
}

function classifyOverpassCategory(tags: Record<string, string>): PoiCategory | null {
  const amenity = tags.amenity?.toLowerCase();
  if (amenity === 'hospital' || amenity === 'clinic') {
    return 'hospital';
  }
  if (amenity === 'pharmacy') {
    return 'pharmacy';
  }
  if (amenity === 'library') {
    return 'library';
  }
  if (amenity === 'drinking_water') {
    return 'drinking_water';
  }
  if (amenity === 'shelter' || tags.emergency?.toLowerCase() === 'assembly_point') {
    return 'shelter';
  }
  if (tags.leisure?.toLowerCase() === 'park') {
    return 'park';
  }
  if (tags.shop?.toLowerCase() === 'mall') {
    return 'mall';
  }
  return null;
}

function buildOverpassQuery(lat: number, lon: number, radiusM: number): string {
  const latStr = lat.toFixed(4);
  const lonStr = lon.toFixed(4);
  return [
    '[out:json][timeout:4];',
    '(',
    `node["amenity"~"^(hospital|pharmacy|library|drinking_water|shelter)$"](around:${radiusM},${latStr},${lonStr});`,
    `node["leisure"="park"](around:${radiusM},${latStr},${lonStr});`,
    `node["shop"="mall"](around:${radiusM},${latStr},${lonStr});`,
    `node["emergency"="assembly_point"](around:${radiusM},${latStr},${lonStr});`,
    `way["amenity"~"^(hospital|library)$"](around:${radiusM},${latStr},${lonStr});`,
    `way["leisure"="park"](around:${radiusM},${latStr},${lonStr});`,
    `way["shop"="mall"](around:${radiusM},${latStr},${lonStr});`,
    ');',
    `out center ${MAX_POIS_RETURNED};`,
  ].join('');
}

function parseOverpassPois(
  payload: OverpassPayload,
  centerLat: number,
  centerLon: number,
  radiusM: number,
): CoolingPoi[] {
  const elements = Array.isArray(payload.elements) ? payload.elements : [];
  const items: CoolingPoi[] = [];

  for (const el of elements) {
    const tags = el.tags;
    if (!tags) {
      continue;
    }
    const category = classifyOverpassCategory(tags);
    if (!category) {
      continue;
    }

    const lat = typeof el.lat === 'number' ? el.lat : el.center?.lat;
    const lon = typeof el.lon === 'number' ? el.lon : el.center?.lon;
    if (typeof lat !== 'number' || !Number.isFinite(lat) || typeof lon !== 'number' || !Number.isFinite(lon)) {
      continue;
    }

    const distanceM = Math.round(haversineKm(centerLat, centerLon, lat, lon) * 1000);
    if (distanceM > radiusM) {
      continue;
    }

    const name =
      tags['name:tr']?.trim() ||
      tags.name?.trim() ||
      tags['name:en']?.trim() ||
      category.replace('_', ' ');

    const addressParts = [tags['addr:street'], tags['addr:housenumber'], tags['addr:district']].filter(
      (p): p is string => Boolean(p && p.trim().length > 0),
    );

    items.push({
      id: `osm:${el.type ?? 'node'}:${el.id ?? `${lat.toFixed(4)}:${lon.toFixed(4)}`}`,
      name,
      category,
      lat,
      lon,
      distanceM,
      ...(addressParts.length > 0 ? { address: addressParts.join(' ') } : {}),
      source: 'overpass_live',
    });
  }

  items.sort((a, b) => a.distanceM - b.distanceM);
  return items.slice(0, MAX_POIS_RETURNED);
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
}

export interface CreateTier1RouterOptions {
  store: Tier1Store;
  cache: ICacheStore;
  fetchFn?: typeof fetch;
  enableOverpassFallback?: boolean;
  overpassTimeoutMs?: number;
}

export function createTier1Router(options: CreateTier1RouterOptions): Router {
  const {
    store,
    cache,
    fetchFn = globalThis.fetch,
    enableOverpassFallback = true,
    overpassTimeoutMs = OVERPASS_TIMEOUT_MS,
  } = options;

  const router = Router();

  router.get(
    '/tier1/context',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = tier1ContextQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          res.status(400).json({
            error: 'invalid_query',
            message: 'Invalid query parameters. Provide numeric lat (-90..90), lon (-180..180), and optional iso.',
            issues: parsed.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          });
          return;
        }

        const coord = quantizeCoord(parsed.data.lat, parsed.data.lon, DEFAULT_GRID_DEG);
        const iso2 = parsed.data.iso ?? parsed.data.iso2 ?? null;
        const manifest = await store.getManifest();
        const layers = ensureGlobalGibsLayer(manifest?.layers ?? []);
        const insideTier1 = isInsideTurkeyTier1(coord.lat, coord.lon, iso2);

        if (!insideTier1) {
          const response: Tier1ContextResponse = {
            coord,
            insideTier1: false,
            availability: 'unavailable_outside_tier1',
            generatedAt: manifest?.generatedAt ?? null,
            elevationM: null,
            slopePct: null,
            lstAnomalyC: null,
            imperviousFraction: null,
            greenFraction: null,
            distanceToWaterM: null,
            distanceToMajorRoadM: null,
            layers,
          };
          res.status(200).json(response);
          return;
        }

        const matched = await store.lookupNearestContext(coord.lat, coord.lon);
        if (!matched) {
          const response: Tier1ContextResponse = {
            coord,
            insideTier1: true,
            availability: 'unavailable',
            generatedAt: manifest?.generatedAt ?? null,
            elevationM: null,
            slopePct: null,
            lstAnomalyC: null,
            imperviousFraction: null,
            greenFraction: null,
            distanceToWaterM: null,
            distanceToMajorRoadM: null,
            layers,
          };
          res.status(200).json(response);
          return;
        }

        const response: Tier1ContextResponse = {
          coord,
          insideTier1: true,
          availability: 'available',
          generatedAt: matched.generatedAt ?? manifest?.generatedAt ?? null,
          elevationM: matched.data.elevationM ?? null,
          slopePct: matched.data.slopePct ?? null,
          lstAnomalyC: matched.data.lstAnomalyC ?? null,
          imperviousFraction: matched.data.imperviousFraction ?? null,
          greenFraction: matched.data.greenFraction ?? null,
          distanceToWaterM: matched.data.distanceToWaterM ?? null,
          distanceToMajorRoadM: matched.data.distanceToMajorRoadM ?? null,
          layers,
        };
        res.status(200).json(response);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/pois',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = poisQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          res.status(400).json({
            error: 'invalid_query',
            message:
              'Invalid query parameters. Provide numeric lat (-90..90), lon (-180..180), and radius (500..5000 meters).',
            issues: parsed.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          });
          return;
        }

        const coord = quantizeCoord(parsed.data.lat, parsed.data.lon, DEFAULT_GRID_DEG);
        const radiusM = parsed.data.radius;

        // 1. Pre-processed Tier-1 OSM POIs first
        const preProcessed = await store.findPoisWithinRadius(
          coord.lat,
          coord.lon,
          radiusM,
          MAX_POIS_RETURNED,
        );
        if (preProcessed.items.length > 0) {
          const response: PoisResponse = {
            coord,
            radiusM,
            availability: 'available',
            generatedAt: preProcessed.generatedAt,
            source: 'tier1_osm',
            items: preProcessed.items,
          };
          res.status(200).json(response);
          return;
        }

        // 2. Tightly bounded (<= 5 km) Overpass API fallback cached 12h
        if (!enableOverpassFallback || typeof fetchFn !== 'function') {
          const unavailable: PoisResponse = {
            coord,
            radiusM,
            availability: 'unavailable',
            generatedAt: null,
            source: 'unavailable',
            items: [],
          };
          res.status(200).json(unavailable);
          return;
        }

        const cacheKey = `pois:overpass:${coord.cellId}:${radiusM}`;
        const cached = await cache.get<CoolingPoi[]>(cacheKey);
        if (cached && !cached.isStale) {
          const cachedResponse: PoisResponse = {
            coord,
            radiusM,
            availability: 'available',
            generatedAt: new Date(cached.meta.fetchedAt).toISOString(),
            source: 'overpass_live',
            items: cached.value,
          };
          res.status(200).json(cachedResponse);
          return;
        }

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), overpassTimeoutMs);

        try {
          const queryBody = `data=${encodeURIComponent(buildOverpassQuery(coord.lat, coord.lon, radiusM))}`;
          const upstream = await fetchFn(OVERPASS_ENDPOINT, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
              Accept: 'application/json',
            },
            body: queryBody,
            signal: controller.signal,
          });

          if (!upstream.ok) {
            throw new Error(`Overpass HTTP ${upstream.status}`);
          }

          const payload = (await upstream.json()) as OverpassPayload;
          const items = parseOverpassPois(payload, coord.lat, coord.lon, radiusM);
          const fetchedAtMs = Date.now();

          await cache.set(cacheKey, items, {
            ttlMs: OVERPASS_CACHE_TTL_MS,
            maxStaleMs: OVERPASS_CACHE_MAX_STALE_MS,
            fetchedAt: fetchedAtMs,
          });

          const liveResponse: PoisResponse = {
            coord,
            radiusM,
            availability: 'available',
            generatedAt: new Date(fetchedAtMs).toISOString(),
            source: 'overpass_live',
            items,
          };
          res.status(200).json(liveResponse);
        } catch {
          if (cached) {
            const staleResponse: PoisResponse = {
              coord,
              radiusM,
              availability: 'available',
              generatedAt: new Date(cached.meta.fetchedAt).toISOString(),
              source: 'overpass_live',
              items: cached.value,
            };
            res.status(200).json(staleResponse);
            return;
          }

          const unavailable: PoisResponse = {
            coord,
            radiusM,
            availability: 'unavailable',
            generatedAt: null,
            source: 'unavailable',
            items: [],
          };
          res.status(200).json(unavailable);
        } finally {
          clearTimeout(timeoutId);
        }
      } catch (err) {
        next(err);
      }
    },
  );

  const handleRasterTile = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const layerParam = Array.isArray(req.params.layer) ? req.params.layer[0] : req.params.layer;
      const zParam = Array.isArray(req.params.z) ? req.params.z[0] : req.params.z;
      const xParam = Array.isArray(req.params.x) ? req.params.x[0] : req.params.x;
      const tileParam = Array.isArray(req.params.tile) ? req.params.tile[0] : req.params.tile;

      if (
        !layerParam ||
        !RASTER_LAYERS.has(layerParam) ||
        !zParam ||
        !/^\d+$/.test(zParam) ||
        !xParam ||
        !/^\d+$/.test(xParam) ||
        !tileParam
      ) {
        res.status(400).json({
          error: 'invalid_raster_tile',
          message: 'Invalid raster tile layer or coordinates.',
        });
        return;
      }

      const tileMatch = /^(\d+)\.png$/.exec(tileParam);
      if (!tileMatch?.[1]) {
        res.status(400).json({
          error: 'invalid_raster_tile',
          message: 'Raster tile filename must match /^\\d+\\.png$/.',
        });
        return;
      }

      const z = Number.parseInt(zParam, 10);
      const x = Number.parseInt(xParam, 10);
      const y = Number.parseInt(tileMatch[1], 10);

      if (z < 0 || z > 14 || x < 0 || y < 0) {
        res.status(400).json({
          error: 'invalid_raster_tile',
          message: 'Raster tile z must be 0..14 and x, y must be non-negative integers.',
        });
        return;
      }

      const filePath = store.resolveRasterTilePath(layerParam, z, x, y);
      if (!filePath) {
        res.status(400).json({
          error: 'invalid_raster_tile',
          message: 'Path traversal is not permitted.',
        });
        return;
      }

      let stat: fs.Stats;
      try {
        stat = await fsp.stat(filePath);
      } catch (err) {
        if (isEnoent(err)) {
          // Return 204 No Content outside Tier-1 Türkiye coverage so MapLibre logs zero 404 errors.
          res.setHeader('Cache-Control', 'public, max-age=3600');
          res.status(204).end();
          return;
        }
        throw err;
      }

      if (!stat.isFile()) {
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.status(204).end();
        return;
      }

      const manifest = await store.getManifest().catch(() => null);
      const generatedAt = manifest?.generatedAt ?? stat.mtime.toISOString();

      res.status(200);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('X-Aiolus-Generated-At', generatedAt);

      if (req.method === 'HEAD') {
        res.end();
        return;
      }

      const stream = fs.createReadStream(filePath);
      stream.on('error', (streamErr) => {
        if (!res.headersSent) {
          next(streamErr);
        } else {
          res.destroy(streamErr);
        }
      });
      stream.pipe(res);
    } catch (err) {
      next(err);
    }
  };

  router.get('/tiles/raster/:layer/:z/:x/:tile', handleRasterTile);
  router.head('/tiles/raster/:layer/:z/:x/:tile', handleRasterTile);

  return router;
}
