/**
 * @aeolus/scoring — Pure, deterministic, zero-runtime-dependency multi-hazard risk engine.
 *
 * Zero runtime dependencies, zero I/O — executes identically in browser, Web Worker, and Node/Vitest.
 * Uses type-only `import type` from `@aeolus/shared-types`.
 */

import type {
  HazardId,
  HazardScoreResult,
  Horizon,
  LanguageCode,
  NormalizedHazardInput,
  OfficialWarning,
  OverallRiskResult,
  PersonalProfile,
  RiskLevel,
  WarningSeverity,
  WarningState,
} from '@aeolus/shared-types';

import { getEmergencyDisclaimer } from './advice.js';
import { scoreAir, scoreFlood, scoreHeat, scoreStorm } from './hazards.js';
import {
  computeCompoundBump,
  getActiveCompoundPairs,
  scoreToRiskLevel,
} from './primitives.js';

// Preserve ALL M1 type & function exports
export type { HazardId, RiskLevel, WarningSeverity };

export {
  COMPOUND_BUMP_CAP,
  COMPOUND_PAIRS,
  COMPOUND_THRESHOLD,
  WARNING_FLOOR_SCORES,
  applyProtectiveCap,
  applyWarningFloor,
  compressPersonalScore,
  computeCompoundBump,
  getActiveCompoundPairs,
  scoreToRiskLevel,
} from './primitives.js';

// Export embedded cited threshold tables
export {
  AIR_THRESHOLDS,
  ALL_THRESHOLD_TABLES,
  FLOOD_THRESHOLDS,
  HEAT_THRESHOLDS,
  STORM_THRESHOLDS,
  type BandThreshold,
  type BulkShearClass,
  type Epa2024Pm25Breakpoint,
  type MgmRainfallClass,
  type ThresholdSourceCitation,
} from './thresholds.js';

// Export thermal stress indices (Bröde 2012 UTCI, Stull 2011 Tw, ISO 7243 WBGT, NWS Rothfusz HI)
export {
  UTCI_BOUNDS,
  computeHeatIndexC,
  computeSaturationVaporPressureKpa,
  computeShadeWbgtC,
  computeStullWetBulbC,
  computeUtciC,
  computeUtciDetailed,
  computeVaporPressureKpa,
  estimateMeanRadiantTempC,
  type UtciDetailedResult,
  type UtciOptions,
} from './thermal.js';

// Export Air Quality indices (US EPA May 6, 2024 PM2.5 AQI + WHO 2021 AQG)
export {
  computeEpa2024Pm25Aqi,
  computeWho2021Exceedance,
  getEpa2024Pm25Breakpoint,
  type Who2021AirMetrics,
  type Who2021ExceedanceResult,
} from './aqi.js';

// Export on-device personal vulnerability / exposure / adaptive capacity model
export {
  NEUTRAL_PERSONAL_FACTORS,
  computeIndoorPm25Delta,
  computePersonalFactors,
  type PersonalRiskFactors,
} from './personal.js';

// Export per-hazard scorers
export { scoreAir, scoreFlood, scoreHeat, scoreStorm } from './hazards.js';

// Export rule-based public-health advice & 112 emergency disclaimer
export {
  EMERGENCY_DISCLAIMER,
  getEmergencyDisclaimer,
  getHazardAdvice,
  type HazardAdviceResult,
} from './advice.js';

export interface EvaluateAllHazardsOptions {
  profile?: PersonalProfile | null;
  warnings?: ReadonlyArray<OfficialWarning>;
  warningState?: WarningState;
  language?: LanguageCode;
  computedAt?: string;
}

const HAZARD_ORDER: readonly HazardId[] = ['heat', 'flood', 'air', 'storm'];

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function summarizeScores(scoreMap: Record<HazardId, number | null>): {
  overallScore: number | null;
  overallLevel: RiskLevel | null;
  dominantHazard: HazardId | null;
  compoundBump: number;
  compoundPairs: Array<[HazardId, HazardId]>;
} {
  let maxScore: number | null = null;
  let dominantHazard: HazardId | null = null;

  for (const h of HAZARD_ORDER) {
    const s = scoreMap[h];
    if (s !== null && (maxScore === null || s > maxScore)) {
      maxScore = s;
      dominantHazard = h;
    }
  }

  if (maxScore === null) {
    return {
      overallScore: null,
      overallLevel: null,
      dominantHazard: null,
      compoundBump: 0,
      compoundPairs: [],
    };
  }

  const compoundBump = round1(computeCompoundBump(scoreMap));
  const compoundPairs = getActiveCompoundPairs(scoreMap);
  const overallScore = round1(Math.min(100, maxScore + compoundBump));
  const overallLevel = scoreToRiskLevel(overallScore);

  return {
    overallScore,
    overallLevel,
    dominantHazard,
    compoundBump,
    compoundPairs,
  };
}

/**
 * Evaluates all four hazards (heat, flood, air, storm) and aggregates them into
 * a unified `OverallRiskResult` enforcing all 4 Aeolus safety invariants:
 *
 * 1. Protective factors (`X < 1, A > 0`) lower personal score by at most ONE level below `R_general`.
 * 2. Active official warnings enforce minimum level floors (`yellow >= 20`, `orange >= 40`, `red >= 60`).
 * 3. Missing primary inputs NEVER coerce to 0 (stay `null` with explicit `availability`);
 *    partial missing secondary inputs widen `uncertaintyBand` and lower `confidence`.
 * 4. `overallScore = min(100, max_h(R_h) + deltaCompound)` (or `null` when all 4 hazards are unavailable).
 */
export function evaluateAllHazards(
  inputs: Record<HazardId, NormalizedHazardInput>,
  options?: EvaluateAllHazardsOptions,
): OverallRiskResult {
  const profile = options?.profile ?? null;
  const warnings = options?.warnings ? [...options.warnings] : [];
  const language: LanguageCode = options?.language ?? 'tr';
  const warningState: WarningState =
    options?.warningState ?? (warnings.length > 0 ? 'active' : 'none_active');

  const hazards: Record<HazardId, HazardScoreResult> = {
    heat: scoreHeat(inputs.heat, profile, warnings, language),
    flood: scoreFlood(inputs.flood, profile, warnings, language),
    air: scoreAir(inputs.air, profile, warnings, language),
    storm: scoreStorm(inputs.storm, profile, warnings, language),
  };

  const activeScores: Record<HazardId, number | null> = {
    heat: hazards.heat.score,
    flood: hazards.flood.score,
    air: hazards.air.score,
    storm: hazards.storm.score,
  };

  const generalScores: Record<HazardId, number | null> = {
    heat: hazards.heat.generalScore ?? hazards.heat.score,
    flood: hazards.flood.generalScore ?? hazards.flood.score,
    air: hazards.air.generalScore ?? hazards.air.score,
    storm: hazards.storm.generalScore ?? hazards.storm.score,
  };

  const activeSummary = summarizeScores(activeScores);
  const generalSummary = summarizeScores(generalScores);

  const horizon: Horizon =
    inputs.heat.horizon ?? inputs.flood.horizon ?? inputs.air.horizon ?? inputs.storm.horizon;

  return {
    overallScore: activeSummary.overallScore,
    overallLevel: activeSummary.overallLevel,
    generalScore: generalSummary.overallScore,
    generalLevel: generalSummary.overallLevel,
    ...(profile
      ? {
          personalScore: activeSummary.overallScore,
          personalLevel: activeSummary.overallLevel,
        }
      : {}),
    compoundBump: activeSummary.compoundBump,
    compoundPairs: activeSummary.compoundPairs,
    dominantHazard: activeSummary.dominantHazard,
    hazards,
    warnings,
    warningState,
    disclaimer: getEmergencyDisclaimer(language),
    horizon,
    computedAt: options?.computedAt ?? new Date().toISOString(),
  };
}
