import fs from 'node:fs/promises';
import path from 'node:path';
import type { ClimatologySummary } from '@aiolus/shared-types';
import { haversineKm } from './base.js';

export interface Era5MonthlyPercentiles {
  tmaxP90: number;
  tmaxP95: number;
  tmaxP99: number;
  tminP90: number;
  tminP95: number;
}

export interface Era5CellRecord {
  id: string;
  lat: number;
  lon: number;
  radiusKm?: number;
  months: Record<string, Era5MonthlyPercentiles>;
}

export interface Era5ClimatologyFile {
  version: string;
  generatedAt: string;
  referencePeriod: string;
  source: string;
  gridResolutionDeg?: {
    turkey?: number;
    global?: number;
  };
  cells: Era5CellRecord[];
}

export interface Era5MetaFile {
  version: string;
  generatedAt: string;
  referencePeriod: string;
  cellCount: number;
  turkeyProvinceCount?: number;
  globalReferenceCount?: number;
  source: string;
  license?: string;
}

export const MAX_ERA5_LOOKUP_RADIUS_KM = 180;

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
}

/**
 * Estimates the historical daily-maximum temperature percentile bracket (0..99.5)
 * against a pre-baked ERA5 1991-2020 monthly percentile record.
 */
export function computeClimatologyPercentile(
  tempC: number | null | undefined,
  summary: ClimatologySummary | null,
): number | null {
  if (tempC === null || tempC === undefined || !Number.isFinite(tempC) || !summary) {
    return null;
  }

  if (tempC >= summary.tmaxP99) {
    return 99;
  }
  if (tempC >= summary.tmaxP95) {
    const span = Math.max(0.1, summary.tmaxP99 - summary.tmaxP95);
    return Math.round((95 + ((tempC - summary.tmaxP95) / span) * 4) * 10) / 10;
  }
  if (tempC >= summary.tmaxP90) {
    const span = Math.max(0.1, summary.tmaxP95 - summary.tmaxP90);
    return Math.round((90 + ((tempC - summary.tmaxP90) / span) * 5) * 10) / 10;
  }

  // Smooth linear ramp below p90 assuming p50 is roughly ~6°C below p90.
  const estimatedP50 = summary.tmaxP90 - 6;
  if (tempC <= estimatedP50) {
    return Math.max(10, Math.round((50 - (estimatedP50 - tempC) * 4) * 10) / 10);
  }
  const ratio = (tempC - estimatedP50) / 6;
  return Math.round((50 + ratio * 40) * 10) / 10;
}

/**
 * Lazy in-memory loader for pre-baked ERA5 climatology (`data/generated/era5/`).
 * Never calls Open-Meteo Archive at runtime and never fabricates distant climatology.
 */
export class Era5ClimatologyStore {
  private readonly era5Dir: string;
  private gridCache: Era5ClimatologyFile | null = null;
  private metaCache: Era5MetaFile | null = null;

  constructor(era5Dir: string) {
    this.era5Dir = path.resolve(era5Dir);
  }

  reset(): void {
    this.gridCache = null;
    this.metaCache = null;
  }

  async getGrid(): Promise<Era5ClimatologyFile | null> {
    if (this.gridCache) {
      return this.gridCache;
    }

    const filePath = path.join(this.era5Dir, 'climatology_v1.json');
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Era5ClimatologyFile;
      if (!parsed || !Array.isArray(parsed.cells)) {
        return null;
      }
      this.gridCache = parsed;
      return parsed;
    } catch (err) {
      if (isEnoent(err)) {
        return null;
      }
      throw err;
    }
  }

  async getMeta(): Promise<Era5MetaFile | null> {
    if (this.metaCache) {
      return this.metaCache;
    }

    const metaPath = path.join(this.era5Dir, 'meta.json');
    try {
      const raw = await fs.readFile(metaPath, 'utf8');
      const parsed = JSON.parse(raw) as Era5MetaFile;
      this.metaCache = parsed;
      return parsed;
    } catch (err) {
      if (isEnoent(err)) {
        const grid = await this.getGrid();
        if (!grid) {
          return null;
        }
        const derived: Era5MetaFile = {
          version: grid.version,
          generatedAt: grid.generatedAt,
          referencePeriod: grid.referencePeriod,
          cellCount: grid.cells.length,
          source: grid.source,
        };
        this.metaCache = derived;
        return derived;
      }
      throw err;
    }
  }

  async lookup(
    lat: number,
    lon: number,
    month: number,
    maxRadiusKm: number = MAX_ERA5_LOOKUP_RADIUS_KM,
  ): Promise<ClimatologySummary | null> {
    const grid = await this.getGrid();
    if (!grid || grid.cells.length === 0) {
      return null;
    }

    const monthKey = String(Math.min(12, Math.max(1, Math.trunc(month))));
    let bestCell: Era5CellRecord | null = null;
    let bestDistanceKm = Number.POSITIVE_INFINITY;

    for (const cell of grid.cells) {
      const distKm = haversineKm(lat, lon, cell.lat, cell.lon);
      if (distKm < bestDistanceKm) {
        bestDistanceKm = distKm;
        bestCell = cell;
      }
    }

    if (!bestCell || bestDistanceKm > maxRadiusKm) {
      return null;
    }

    const monthly = bestCell.months[monthKey];
    if (!monthly) {
      return null;
    }

    return {
      month: Number(monthKey),
      tmaxP90: monthly.tmaxP90,
      tmaxP95: monthly.tmaxP95,
      tmaxP99: monthly.tmaxP99,
      tminP90: monthly.tminP90,
      tminP95: monthly.tminP95,
      source: grid.source,
      generatedAt: grid.generatedAt,
      matchedCellId: bestCell.id,
      distanceKm: Math.round(bestDistanceKm * 10) / 10,
    };
  }
}
