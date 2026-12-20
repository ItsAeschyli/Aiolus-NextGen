/**
 * Default coordinate quantization grid size in degrees (~1.67 km in latitude,
 * ~1.2–1.5 km in longitude at mid-latitudes such as Türkiye).
 */
export const DEFAULT_GRID_DEG = 0.015;

export interface QuantizedCoord {
  /** Snapped latitude in decimal degrees, clamped to [-90, 90]. */
  lat: number;
  /** Snapped longitude in decimal degrees, clamped to [-180, 180]. */
  lon: number;
  /** Grid step size in degrees used for quantization. */
  gridDeg: number;
  /** Deterministic grid cell identifier for server-side caching without exact user coordinates. */
  cellId: string;
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) || value === 0 ? 0 : value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundToPrecision(value: number, decimals = 6): number {
  const factor = 10 ** decimals;
  return normalizeZero(Math.round(value * factor) / factor);
}

/**
 * Quantizes geographic coordinates onto a coarse privacy-preserving grid
 * (default 0.015° ≈ 1.5 km) so exact user locations are never sent to external
 * providers, cached individually, or logged.
 */
export function quantizeCoord(
  lat: number,
  lon: number,
  gridDeg: number = DEFAULT_GRID_DEG,
): QuantizedCoord {
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new RangeError(`Invalid latitude: ${lat}. Expected a finite number in [-90, 90].`);
  }
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
    throw new RangeError(`Invalid longitude: ${lon}. Expected a finite number in [-180, 180].`);
  }
  if (!Number.isFinite(gridDeg) || gridDeg <= 0 || gridDeg > 90) {
    throw new RangeError(`Invalid gridDeg: ${gridDeg}. Expected a finite number in (0, 90].`);
  }

  const snappedLat = roundToPrecision(clamp(Math.round(lat / gridDeg) * gridDeg, -90, 90));
  const snappedLon = roundToPrecision(clamp(Math.round(lon / gridDeg) * gridDeg, -180, 180));

  return {
    lat: snappedLat,
    lon: snappedLon,
    gridDeg,
    cellId: `${snappedLat.toFixed(4)},${snappedLon.toFixed(4)}`,
  };
}
