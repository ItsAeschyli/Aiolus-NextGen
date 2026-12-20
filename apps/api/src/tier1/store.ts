import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  CoolingPoi,
  PoiCategory,
  Tier1LayerStatus,
} from '@aeolus/shared-types';
import { haversineKm } from '../adapters/base.js';

export const TURKEY_TIER1_BOUNDS: readonly [number, number, number, number] = [
  25.5, 35.8, 44.8, 42.2,
];

export const MAX_TIER1_CONTEXT_RADIUS_KM = 60;

export interface Tier1ManifestFile {
  generatedAt: string;
  coverage: string;
  bounds: [number, number, number, number];
  layers: Tier1LayerStatus[];
}

export interface Tier1ContextUnitRecord {
  lat: number;
  lon: number;
  elevationM: number | null;
  slopePct: number | null;
  lstAnomalyC: number | null;
  imperviousFraction: number | null;
  greenFraction: number | null;
  distanceToWaterM: number | null;
  distanceToMajorRoadM: number | null;
}

export interface Tier1ContextFile {
  generatedAt: string;
  bounds?: [number, number, number, number];
  units: Record<string, Tier1ContextUnitRecord>;
}

export interface Tier1PoiRecord {
  id: string;
  name: string;
  category: PoiCategory;
  lat: number;
  lon: number;
  city?: string;
  address?: string;
}

export interface Tier1PoisFile {
  generatedAt: string;
  source: string;
  items: Tier1PoiRecord[];
}

export interface MatchedTier1Context {
  unitId: string;
  distanceKm: number;
  generatedAt: string;
  data: Tier1ContextUnitRecord;
}

const VALID_POI_CATEGORIES = new Set<PoiCategory>([
  'hospital',
  'pharmacy',
  'park',
  'library',
  'mall',
  'drinking_water',
  'shelter',
]);

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
}

/**
 * Determines whether a coordinate falls inside Türkiye Tier-1 slow-layer coverage.
 * Explicit non-TR `iso2` codes (e.g. `GR`, `CY`, `BG`, `GB`, `US`) are strictly excluded.
 */
export function isInsideTurkeyTier1(
  lat: number,
  lon: number,
  iso2?: string | null,
): boolean {
  if (iso2 && iso2.trim().length > 0) {
    return iso2.trim().toUpperCase() === 'TR';
  }
  const [minLon, minLat, maxLon, maxLat] = TURKEY_TIER1_BOUNDS;
  return lon >= minLon && lon <= maxLon && lat >= minLat && lat <= maxLat;
}

const activeStores = new Set<Tier1Store>();

export function buildGlobalGibsLstLayer(nowMs: number = Date.now()): Tier1LayerStatus {
  const yesterday = new Date(nowMs - 24 * 60 * 60_000).toISOString().slice(0, 10);
  return {
    id: 'nasa_gibs_lst',
    name: 'NASA GIBS MODIS Daytime LST',
    availability: 'available',
    coverage: 'global',
    generatedAt: `${yesterday}T00:00:00.000Z`,
    source: 'NASA GIBS / MODIS Terra Land Surface Temperature (Public Domain)',
    tileTemplate: `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_Land_Surface_Temp_Day/default/${yesterday}/GoogleMapsCompatible_Level7/{z}/{y}/{x}.png`,
    minZoom: 1,
    maxZoom: 7,
  };
}

export function ensureGlobalGibsLayer(
  layers: Tier1LayerStatus[],
  nowMs: number = Date.now(),
): Tier1LayerStatus[] {
  if (layers.some((layer) => layer.id === 'nasa_gibs_lst')) {
    return layers;
  }
  return [...layers, buildGlobalGibsLstLayer(nowMs)];
}

export function resetTier1StoreForTests(): void {
  for (const store of activeStores) {
    store.reset();
  }
}

/**
 * Lazy in-memory loader for generated Tier-1 Türkiye slow context artifacts:
 * - `manifest.json`
 * - `context_tr.json`
 * - `pois_tr.json`
 * - `tiles/{layer}/{z}/{x}/{y}.png`
 */
export class Tier1Store {
  private readonly tier1Dir: string;
  private manifestCache: Tier1ManifestFile | null = null;
  private contextCache: Tier1ContextFile | null = null;
  private poisCache: Tier1PoisFile | null = null;

  constructor(tier1Dir: string) {
    this.tier1Dir = path.resolve(tier1Dir);
    activeStores.add(this);
  }

  getTier1Dir(): string {
    return this.tier1Dir;
  }

  reset(): void {
    this.manifestCache = null;
    this.contextCache = null;
    this.poisCache = null;
  }

  async getManifest(): Promise<Tier1ManifestFile | null> {
    if (this.manifestCache) {
      return this.manifestCache;
    }

    const filePath = path.join(this.tier1Dir, 'manifest.json');
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Tier1ManifestFile;
      if (!parsed || !Array.isArray(parsed.layers)) {
        return null;
      }
      this.manifestCache = parsed;
      return parsed;
    } catch (err) {
      if (isEnoent(err)) {
        return null;
      }
      throw err;
    }
  }

  async getContextFile(): Promise<Tier1ContextFile | null> {
    if (this.contextCache) {
      return this.contextCache;
    }

    const filePath = path.join(this.tier1Dir, 'context_tr.json');
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Tier1ContextFile;
      if (!parsed || typeof parsed.units !== 'object' || parsed.units === null) {
        return null;
      }
      this.contextCache = parsed;
      return parsed;
    } catch (err) {
      if (isEnoent(err)) {
        return null;
      }
      throw err;
    }
  }

  async getPoisFile(): Promise<Tier1PoisFile | null> {
    if (this.poisCache) {
      return this.poisCache;
    }

    const filePath = path.join(this.tier1Dir, 'pois_tr.json');
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Tier1PoisFile;
      if (!parsed || !Array.isArray(parsed.items)) {
        return null;
      }
      this.poisCache = parsed;
      return parsed;
    } catch (err) {
      if (isEnoent(err)) {
        return null;
      }
      throw err;
    }
  }

  async lookupNearestContext(
    lat: number,
    lon: number,
    maxRadiusKm: number = MAX_TIER1_CONTEXT_RADIUS_KM,
  ): Promise<MatchedTier1Context | null> {
    const contextFile = await this.getContextFile();
    if (!contextFile) {
      return null;
    }

    let bestId: string | null = null;
    let bestRecord: Tier1ContextUnitRecord | null = null;
    let bestDistKm = Number.POSITIVE_INFINITY;

    for (const [unitId, record] of Object.entries(contextFile.units)) {
      if (
        !record ||
        typeof record.lat !== 'number' ||
        !Number.isFinite(record.lat) ||
        typeof record.lon !== 'number' ||
        !Number.isFinite(record.lon)
      ) {
        continue;
      }
      const distKm = haversineKm(lat, lon, record.lat, record.lon);
      if (distKm < bestDistKm) {
        bestDistKm = distKm;
        bestId = unitId;
        bestRecord = record;
      }
    }

    if (!bestId || !bestRecord || bestDistKm > maxRadiusKm) {
      return null;
    }

    return {
      unitId: bestId,
      distanceKm: Math.round(bestDistKm * 10) / 10,
      generatedAt: contextFile.generatedAt,
      data: bestRecord,
    };
  }

  async findPoisWithinRadius(
    lat: number,
    lon: number,
    radiusM: number,
    limit = 30,
  ): Promise<{ generatedAt: string | null; items: CoolingPoi[] }> {
    const poisFile = await this.getPoisFile();
    if (!poisFile || poisFile.items.length === 0) {
      return { generatedAt: null, items: [] };
    }

    const matched: CoolingPoi[] = [];
    for (const poi of poisFile.items) {
      if (
        !poi ||
        typeof poi.lat !== 'number' ||
        !Number.isFinite(poi.lat) ||
        typeof poi.lon !== 'number' ||
        !Number.isFinite(poi.lon) ||
        !VALID_POI_CATEGORIES.has(poi.category)
      ) {
        continue;
      }

      const distanceM = Math.round(haversineKm(lat, lon, poi.lat, poi.lon) * 1000);
      if (distanceM <= radiusM) {
        matched.push({
          id: poi.id,
          name: poi.name,
          category: poi.category,
          lat: poi.lat,
          lon: poi.lon,
          distanceM,
          ...(poi.address ? { address: poi.address } : {}),
          source: 'tier1_osm',
        });
      }
    }

    matched.sort((a, b) => a.distanceM - b.distanceM);
    return {
      generatedAt: poisFile.generatedAt,
      items: matched.slice(0, limit),
    };
  }

  resolveRasterTilePath(layer: string, z: number, x: number, y: number): string | null {
    const tilesRoot = path.resolve(this.tier1Dir, 'tiles');
    const resolved = path.resolve(tilesRoot, layer, String(z), String(x), `${y}.png`);
    const prefix = tilesRoot.endsWith(path.sep) ? tilesRoot : `${tilesRoot}${path.sep}`;
    if (!resolved.startsWith(prefix)) {
      return null;
    }
    return resolved;
  }
}
