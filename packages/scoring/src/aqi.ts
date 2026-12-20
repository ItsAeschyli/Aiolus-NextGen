/**
 * Air Quality Index (US EPA May 6, 2024 revised PM2.5 breakpoints) and
 * WHO 2021 Air Quality Guidelines exceedance calculations.
 *
 * Citations:
 * - U.S. EPA (2024), 89 FR 16202, revised PM2.5 AQI breakpoints effective May 6, 2024.
 * - WHO (2021), Global Air Quality Guidelines (PM2.5 24h=15 / annual=5, PM10=45, O3=100, NO2=25 µg/m³).
 */

import { AIR_THRESHOLDS, type Epa2024Pm25Breakpoint } from './thresholds.js';

export interface Who2021AirMetrics {
  pm25UgM3?: number | null;
  pm25Mean24hUgM3?: number | null;
  pm10UgM3?: number | null;
  ozoneUgM3?: number | null;
  no2UgM3?: number | null;
  so2UgM3?: number | null;
}

export interface Who2021ExceedanceResult {
  /** Maximum exceedance ratio across all present pollutants (`value / WHO_2021_guideline`). Null if none present. */
  maxRatio: number | null;
  /** Dominant pollutant driving `maxRatio`. */
  dominantPollutant: 'pm25' | 'pm10' | 'o3' | 'no2' | 'so2' | null;
  /** Per-pollutant ratio against WHO 2021 short-term guideline (`null` if metric absent). */
  ratios: {
    pm25: number | null;
    pm10: number | null;
    o3: number | null;
    no2: number | null;
    so2: number | null;
  };
  /** PM2.5 ratio against the WHO 2021 annual guideline (5 µg/m³), when PM2.5 is present. */
  pm25AnnualRatio: number | null;
}

function assertFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number, received ${value}`);
  }
}

/**
 * Truncates PM2.5 concentration to 1 decimal place (0.1 µg/m³) per US EPA AQI
 * Technical Assistance Document (EPA-454/B-24-002) before breakpoint lookup.
 */
function truncateToTenth(value: number): number {
  return Math.floor(Math.max(0, value) * 10 + 1e-9) / 10;
}

/**
 * Computes the US EPA May 6, 2024 revised PM2.5 AQI using piecewise linear
 * interpolation across the official 2024 breakpoints:
 *   0.0–9.0     ->   0–50   (Good)
 *   9.1–35.4    ->  51–100  (Moderate)
 *   35.5–55.4   -> 101–150  (Unhealthy for Sensitive Groups)
 *   55.5–125.4  -> 151–200  (Unhealthy)
 *   125.5–225.4 -> 201–300  (Very Unhealthy)
 *   225.5–325.4 -> 301–500  (Hazardous)
 *
 * Above 325.4 µg/m³, extends linearly above 500 (capped at 500 for standard AQI scale
 * unless `allowAbove500` is true; defaults to capping at 500 per EPA standard reporting).
 */
export function computeEpa2024Pm25Aqi(pm25UgM3: number): number {
  assertFinite(pm25UgM3, 'pm25UgM3');
  if (pm25UgM3 <= 0) {
    return 0;
  }

  const c = truncateToTenth(pm25UgM3);
  const breakpoints = AIR_THRESHOLDS.usEpa2024Pm25Breakpoints;

  for (const bp of breakpoints) {
    if (c <= bp.concHigh) {
      const clampedC = Math.max(bp.concLow, c);
      const aqi =
        ((bp.aqiHigh - bp.aqiLow) / (bp.concHigh - bp.concLow)) * (clampedC - bp.concLow) +
        bp.aqiLow;
      return Math.round(aqi);
    }
  }

  // Beyond 325.4 µg/m³ (Hazardous upper breakpoint): standard EPA AQI caps at 500.
  return 500;
}

/**
 * Returns the matching US EPA 2024 PM2.5 AQI breakpoint category metadata.
 */
export function getEpa2024Pm25Breakpoint(pm25UgM3: number): Epa2024Pm25Breakpoint {
  assertFinite(pm25UgM3, 'pm25UgM3');
  const c = truncateToTenth(pm25UgM3);
  const breakpoints = AIR_THRESHOLDS.usEpa2024Pm25Breakpoints;
  for (const bp of breakpoints) {
    if (c <= bp.concHigh) {
      return bp;
    }
  }
  return breakpoints[breakpoints.length - 1]!;
}

/**
 * Computes exceedance ratios against WHO 2021 Global Air Quality Guidelines:
 * - PM2.5: 15 µg/m³ (24h), 5 µg/m³ (annual)
 * - PM10:  45 µg/m³ (24h)
 * - O3:   100 µg/m³ (8h)
 * - NO2:   25 µg/m³ (24h)
 * - SO2:   40 µg/m³ (24h)
 *
 * Missing/null pollutants remain `null` and are NEVER coerced to 0.
 */
export function computeWho2021Exceedance(metrics: Who2021AirMetrics): Who2021ExceedanceResult {
  const g = AIR_THRESHOLDS.who2021AqgUgM3;

  const effectivePm25 =
    metrics.pm25Mean24hUgM3 !== null &&
    metrics.pm25Mean24hUgM3 !== undefined &&
    Number.isFinite(metrics.pm25Mean24hUgM3)
      ? Math.max(0, metrics.pm25Mean24hUgM3)
      : metrics.pm25UgM3 !== null &&
          metrics.pm25UgM3 !== undefined &&
          Number.isFinite(metrics.pm25UgM3)
        ? Math.max(0, metrics.pm25UgM3)
        : null;

  const ratioFor = (value: number | null | undefined, guideline: number): number | null => {
    if (value === null || value === undefined || !Number.isFinite(value)) {
      return null;
    }
    return Math.max(0, value) / guideline;
  };

  const ratios = {
    pm25: effectivePm25 !== null ? effectivePm25 / g.pm25.avg24h : null,
    pm10: ratioFor(metrics.pm10UgM3, g.pm10.avg24h),
    o3: ratioFor(metrics.ozoneUgM3, g.o3.avg8h),
    no2: ratioFor(metrics.no2UgM3, g.no2.avg24h),
    so2: ratioFor(metrics.so2UgM3, g.so2.avg24h),
  };

  let maxRatio: number | null = null;
  let dominantPollutant: Who2021ExceedanceResult['dominantPollutant'] = null;

  const entries: Array<[NonNullable<Who2021ExceedanceResult['dominantPollutant']>, number | null]> = [
    ['pm25', ratios.pm25],
    ['pm10', ratios.pm10],
    ['o3', ratios.o3],
    ['no2', ratios.no2],
    ['so2', ratios.so2],
  ];

  for (const [pollutant, ratio] of entries) {
    if (ratio !== null && (maxRatio === null || ratio > maxRatio)) {
      maxRatio = ratio;
      dominantPollutant = pollutant;
    }
  }

  return {
    maxRatio,
    dominantPollutant,
    ratios,
    pm25AnnualRatio: effectivePm25 !== null ? effectivePm25 / g.pm25.annual : null,
  };
}
