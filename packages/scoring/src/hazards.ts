/**
 * Multi-hazard physical risk scorers (Heat, Flood, Air Quality, Storm/Tornado)
 * for @aeolus/scoring — strictly pure TypeScript, zero runtime dependencies, zero I/O.
 *
 * Enforces all Aeolus safety and data-honesty invariants:
 * 1. Protective factors (X < 1, A > 0) lower personal risk by at most ONE level below general R.
 * 2. Active official warnings enforce minimum floors (yellow >= 20, orange >= 40, red >= 60).
 * 3. Missing primary metrics NEVER coerce to 0 (return score: null, level: null);
 *    missing secondary metrics populate `missingInputs[]`, widen `uncertaintyBand`, and lower `confidence`.
 */

import type {
  ClimatologyBadge,
  ConfidenceLevel,
  DataAvailability,
  HazardId,
  HazardScoreDriver,
  HazardScoreResult,
  Horizon,
  LanguageCode,
  NormalizedHazardInput,
  OfficialWarning,
  PersonalProfile,
  WarningSeverity,
} from '@aeolus/shared-types';
import { getEmergencyDisclaimer, getHazardAdvice } from './advice.js';
import { computeEpa2024Pm25Aqi, computeWho2021Exceedance } from './aqi.js';
import { computePersonalFactors } from './personal.js';
import {
  applyProtectiveCap,
  applyWarningFloor,
  compressPersonalScore,
  scoreToRiskLevel,
} from './primitives.js';
import { computeHeatIndexC, computeShadeWbgtC, computeUtciDetailed } from './thermal.js';

const SEVERITY_RANK: Readonly<Record<WarningSeverity, number>> = {
  yellow: 1,
  orange: 2,
  red: 3,
};

const HORIZON_BASE_UNCERTAINTY: Readonly<Record<Horizon, number>> = {
  now: 4,
  '+6h': 6,
  '+24h': 9,
  '+72h': 13,
  '+7d': 18,
};

function isNum(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clampScore(value: number): number {
  return clamp(value, 0, 100);
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Piecewise linear interpolation across monotonically increasing (x, y) knots.
 */
function piecewiseLinear(value: number, knots: ReadonlyArray<readonly [number, number]>): number {
  if (knots.length === 0) return 0;
  const first = knots[0]!;
  if (value <= first[0]) return first[1];
  for (let i = 1; i < knots.length; i++) {
    const prev = knots[i - 1]!;
    const curr = knots[i]!;
    if (value <= curr[0]) {
      const span = curr[0] - prev[0];
      if (span <= 0) return curr[1];
      const t = (value - prev[0]) / span;
      return prev[1] + t * (curr[1] - prev[1]);
    }
  }
  return knots[knots.length - 1]![1];
}

function getHighestWarningSeverity(
  hazard: HazardId,
  warnings?: ReadonlyArray<OfficialWarning> | null,
): WarningSeverity | undefined {
  if (!warnings || warnings.length === 0) {
    return undefined;
  }
  let highest: WarningSeverity | undefined;
  for (const w of warnings) {
    if (!w.hazards.includes(hazard)) continue;
    if (!highest || SEVERITY_RANK[w.severity] > SEVERITY_RANK[highest]) {
      highest = w.severity;
    }
  }
  return highest;
}

function stepDownConfidence(
  base: ConfidenceLevel | null,
  steps: number,
): ConfidenceLevel {
  const order: readonly ConfidenceLevel[] = ['high', 'medium', 'low'];
  const startIdx = base ? order.indexOf(base) : 0;
  const idx = clamp((startIdx === -1 ? 0 : startIdx) + Math.max(0, steps), 0, order.length - 1);
  return order[idx]!;
}

function computeUncertaintyAndConfidence(
  horizon: Horizon,
  baseConfidence: ConfidenceLevel | null,
  missingInputs: readonly string[],
  extraPenalty = 0,
): { confidence: ConfidenceLevel; uncertaintyBand: number } {
  const baseBand = HORIZON_BASE_UNCERTAINTY[horizon] ?? 8;
  const uncertaintyBand = Math.min(30, Math.round(baseBand + missingInputs.length * 3 + extraPenalty));

  let degradeSteps = 0;
  if (missingInputs.length >= 2) degradeSteps += 1;
  if (missingInputs.length >= 4) degradeSteps += 1;
  if (extraPenalty >= 4) degradeSteps += 1;
  if (horizon === '+72h' || horizon === '+7d') degradeSteps += 1;

  return {
    confidence: stepDownConfidence(baseConfidence, degradeSteps),
    uncertaintyBand,
  };
}

function buildUnavailableResult(
  input: NormalizedHazardInput,
  missingInputs: string[],
  caveats: string[],
  language: LanguageCode,
): HazardScoreResult {
  const availability: DataAvailability =
    input.availability === 'available' ? 'unavailable' : input.availability;
  const adviceResult = getHazardAdvice(input.hazard, null, null, language);

  return {
    hazard: input.hazard,
    score: null,
    generalScore: null,
    level: null,
    availability,
    confidence: null,
    uncertaintyBand: undefined,
    drivers: [],
    missingInputs,
    caveats,
    advice: adviceResult.items,
    disclaimer: adviceResult.disclaimer,
    updatedAt: input.observedAt,
    sources: [...input.sources],
  };
}

/**
 * Applies personal vulnerability/exposure/adaptive factors, smooth compression,
 * the 1-level protective cap invariant, and active official warning floors.
 */
function finalizeHazardScore(params: {
  hazard: HazardId;
  input: NormalizedHazardInput;
  generalH: number;
  effectiveH?: number;
  profile?: PersonalProfile | null;
  warnings?: ReadonlyArray<OfficialWarning> | null;
  language: LanguageCode;
  drivers: HazardScoreDriver[];
  missingInputs: string[];
  caveats: string[];
  extraUncertaintyPenalty?: number;
  epaAqi?: number | null;
  whoRatio?: number | null;
  climatologyBadge?: ClimatologyBadge | null;
}): HazardScoreResult {
  const {
    hazard,
    input,
    profile,
    warnings,
    language,
    drivers,
    missingInputs,
    caveats,
    extraUncertaintyPenalty = 0,
    epaAqi,
    whoRatio,
    climatologyBadge,
  } = params;

  const warningSeverity = getHighestWarningSeverity(hazard, warnings);
  const roundedRawGeneral = round1(clampScore(params.generalH));
  const generalWithWarning = applyWarningFloor(roundedRawGeneral, warningSeverity);

  let finalScore: number;
  let preWarningScore: number;

  if (profile) {
    const factors = computePersonalFactors(hazard, profile);
    const hEff = clampScore(params.effectiveH ?? roundedRawGeneral);
    const rawPersonal = hEff * factors.V * factors.X * (1 - factors.A);
    const compressed = round1(compressPersonalScore(rawPersonal));
    // Invariant 1: protective factors can lower personal risk by at most ONE level below R_general
    const capped = applyProtectiveCap(generalWithWarning, compressed);
    preWarningScore = capped;
    // Invariant 2: official warning floors apply on top
    finalScore = applyWarningFloor(capped, warningSeverity);
  } else {
    preWarningScore = roundedRawGeneral;
    finalScore = generalWithWarning;
  }

  const roundedFinal = clampScore(finalScore);
  const roundedGeneral = clampScore(generalWithWarning);
  const level = scoreToRiskLevel(roundedFinal);
  const warningFloorApplied =
    warningSeverity && finalScore > preWarningScore + 1e-9 ? warningSeverity : undefined;

  const { confidence, uncertaintyBand } = computeUncertaintyAndConfidence(
    input.horizon,
    input.confidence,
    missingInputs,
    extraUncertaintyPenalty,
  );

  // Sort drivers descending by absolute contribution so top explanations appear first
  const sortedDrivers = [...drivers].sort(
    (a, b) => Math.abs(b.contribution ?? 0) - Math.abs(a.contribution ?? 0),
  );

  const adviceResult = getHazardAdvice(hazard, level, profile, language);

  return {
    hazard,
    score: roundedFinal,
    generalScore: roundedGeneral,
    level,
    availability: 'available',
    confidence,
    uncertaintyBand,
    drivers: sortedDrivers,
    missingInputs,
    caveats,
    advice: adviceResult.items,
    disclaimer: adviceResult.disclaimer,
    updatedAt: input.observedAt,
    sources: [...input.sources],
    warningFloorApplied,
    ...(epaAqi !== undefined ? { epaAqi } : {}),
    ...(whoRatio !== undefined ? { whoRatio } : {}),
    ...(climatologyBadge !== undefined ? { climatologyBadge } : {}),
  };
}

/* ==========================================================================
 * 1. HEAT HAZARD SCORER
 *    UTCI (Bröde et al. 2012) primary + ISO 7243 WBGT companion +
 *    NWS Rothfusz HI fallback + tropical nights + consecutive hot days +
 *    ERA5 climatology percentile + optional UHI offset
 * ========================================================================== */

const UTCI_SCORE_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [9, 0],
  [26, 19],
  [32, 39],
  [38, 59],
  [46, 79],
  [54, 100],
];

const WBGT_SCORE_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [18, 0],
  [25, 19],
  [28, 39],
  [30, 59],
  [32, 79],
  [35, 100],
];

export function scoreHeat(
  input: NormalizedHazardInput,
  profile?: PersonalProfile | null,
  warnings?: ReadonlyArray<OfficialWarning> | null,
  language: LanguageCode = 'tr',
): HazardScoreResult {
  const m = input.metrics;
  const caveats: string[] = [];

  if (input.availability !== 'available') {
    return buildUnavailableResult(input, [], caveats, language);
  }

  const hasPrimary =
    isNum(m.utciC) || isNum(m.temperatureC) || isNum(m.apparentTemperatureC) || isNum(m.wbgtC);

  if (!hasPrimary) {
    return buildUnavailableResult(
      input,
      ['temperatureC', 'utciC'],
      caveats,
      language,
    );
  }

  const missingInputs: string[] = [];
  const drivers: HazardScoreDriver[] = [];
  let extraUncertaintyPenalty = 0;

  const uhiOffset = isNum(m.uhiOffsetC) ? m.uhiOffsetC : 0;
  const effectiveTempC = isNum(m.temperatureC) ? m.temperatureC + uhiOffset : null;

  let utciValue: number | null = null;
  let thermalMetricName = 'utciC';
  let thermalLabelKey = 'drivers.heat.utci';

  if (isNum(m.utciC)) {
    utciValue = m.utciC + uhiOffset;
  } else if (effectiveTempC !== null) {
    if (isNum(m.relativeHumidityPct)) {
      const windMs = isNum(m.sustainedWindKmh) ? m.sustainedWindKmh / 3.6 : null;
      if (windMs !== null) {
        const detailed = computeUtciDetailed(effectiveTempC, m.relativeHumidityPct, windMs, {
          shortwaveRadiationWm2: m.shortwaveRadiationWm2,
        });
        utciValue = detailed.utciC;
        if (detailed.extrapolated) {
          extraUncertaintyPenalty += 4;
          caveats.push(
            language === 'tr'
              ? `UTCI giriş değerleri operasyonel sınırlar dışındaydı (${detailed.clampedInputs.join(', ')}) ve sınırlandırıldı.`
              : `UTCI inputs exceeded operational bounds (${detailed.clampedInputs.join(', ')}) and were clamped.`,
          );
        }
        if (!isNum(m.shortwaveRadiationWm2)) {
          missingInputs.push('shortwaveRadiationWm2');
        }
      } else {
        // NWS Rothfusz Heat Index fallback when wind speed is unavailable
        missingInputs.push('sustainedWindKmh');
        utciValue = computeHeatIndexC(effectiveTempC, m.relativeHumidityPct);
        thermalMetricName = 'heatIndexC';
        thermalLabelKey = 'drivers.heat.heatIndex';
      }
    } else if (isNum(m.apparentTemperatureC)) {
      missingInputs.push('relativeHumidityPct');
      utciValue = m.apparentTemperatureC + uhiOffset;
      thermalMetricName = 'apparentTemperatureC';
      thermalLabelKey = 'drivers.heat.apparentTemp';
    } else {
      missingInputs.push('relativeHumidityPct');
      utciValue = effectiveTempC;
      thermalMetricName = 'temperatureC';
      thermalLabelKey = 'drivers.heat.temperature';
    }
  } else if (isNum(m.apparentTemperatureC)) {
    missingInputs.push('temperatureC');
    utciValue = m.apparentTemperatureC + uhiOffset;
    thermalMetricName = 'apparentTemperatureC';
    thermalLabelKey = 'drivers.heat.apparentTemp';
  }

  let baseScore = utciValue !== null ? piecewiseLinear(utciValue, UTCI_SCORE_KNOTS) : 0;

  if (utciValue !== null) {
    drivers.push({
      metric: thermalMetricName,
      labelKey: thermalLabelKey,
      value: round1(utciValue),
      unit: '°C',
      contribution: round1(baseScore),
    });
  }

  // WBGT companion index (ISO 7243 / Stull 2011) — primary companion for outdoor workers/athletes
  const wbgtValue = isNum(m.wbgtC)
    ? m.wbgtC + uhiOffset * 0.7
    : effectiveTempC !== null && isNum(m.relativeHumidityPct)
      ? computeShadeWbgtC(effectiveTempC, m.relativeHumidityPct)
      : null;

  if (wbgtValue !== null) {
    const wbgtScore = piecewiseLinear(wbgtValue, WBGT_SCORE_KNOTS);
    if (utciValue === null) {
      baseScore = wbgtScore;
    } else if (profile?.outdoorWorkerOrAthlete && wbgtScore > baseScore) {
      const wbgtLift = wbgtScore - baseScore;
      baseScore = wbgtScore;
      drivers.push({
        metric: 'wbgtC',
        labelKey: 'drivers.heat.wbgtOutdoorWorker',
        value: round1(wbgtValue),
        unit: '°C',
        contribution: round1(wbgtLift),
      });
    } else if (wbgtValue >= 25) {
      drivers.push({
        metric: 'wbgtC',
        labelKey: 'drivers.heat.wbgt',
        value: round1(wbgtValue),
        unit: '°C',
        contribution: round1(Math.max(0, (wbgtScore - baseScore) * 0.25)),
      });
    }
  }

  if (uhiOffset > 0) {
    drivers.push({
      metric: 'uhiOffsetC',
      labelKey: 'drivers.heat.uhiOffset',
      value: round1(uhiOffset),
      unit: '°C',
      contribution: round1(uhiOffset * 1.5),
    });
  }

  let bonus = 0;

  // Tropical night recovery deficit (WMO ETCCDI Tmin >= 20°C)
  if (isNum(m.minNightTemperatureC)) {
    let nightBonus = 0;
    if (m.minNightTemperatureC >= 28) nightBonus = 10;
    else if (m.minNightTemperatureC >= 25) nightBonus = 7;
    else if (m.minNightTemperatureC >= 20) nightBonus = 4;

    if (nightBonus > 0) {
      bonus += nightBonus;
      drivers.push({
        metric: 'minNightTemperatureC',
        labelKey: 'drivers.heat.tropicalNight',
        value: round1(m.minNightTemperatureC),
        unit: '°C',
        contribution: nightBonus,
      });
    }
  } else {
    missingInputs.push('minNightTemperatureC');
  }

  // Consecutive hot days heatwave persistence
  if (isNum(m.consecutiveHotDays)) {
    let streakBonus = 0;
    if (m.consecutiveHotDays >= 5) streakBonus = 8;
    else if (m.consecutiveHotDays >= 3) streakBonus = 5;
    else if (m.consecutiveHotDays >= 2) streakBonus = 2;

    if (streakBonus > 0) {
      bonus += streakBonus;
      drivers.push({
        metric: 'consecutiveHotDays',
        labelKey: 'drivers.heat.consecutiveHotDays',
        value: Math.round(m.consecutiveHotDays),
        unit: 'd',
        contribution: streakBonus,
      });
    }
  }

  // ERA5 historical climatology anomaly (p90 / p95 / p99)
  let climatologyBadge: ClimatologyBadge | null = null;
  if (isNum(m.climatologyPercentile)) {
    let anomalyBonus = 0;
    if (m.climatologyPercentile >= 99) {
      climatologyBadge = 'p99';
      anomalyBonus = 8;
    } else if (m.climatologyPercentile >= 95) {
      climatologyBadge = 'p95';
      anomalyBonus = 5;
    } else if (m.climatologyPercentile >= 90) {
      climatologyBadge = 'p90';
      anomalyBonus = 3;
    }

    if (anomalyBonus > 0 && baseScore >= 10) {
      bonus += anomalyBonus;
      drivers.push({
        metric: 'climatologyPercentile',
        labelKey: 'drivers.heat.climatologyAnomaly',
        value: round1(m.climatologyPercentile),
        unit: '%ile',
        contribution: anomalyBonus,
      });
    }
  } else {
    missingInputs.push('climatologyPercentile');
  }

  const generalH = clampScore(baseScore + bonus);

  return finalizeHazardScore({
    hazard: 'heat',
    input,
    generalH,
    profile,
    warnings,
    language,
    drivers,
    missingInputs,
    caveats,
    extraUncertaintyPenalty,
    climatologyBadge,
  });
}

/* ==========================================================================
 * 2. FLOOD HAZARD SCORER
 *    WMO short-duration & MGM rainfall classes + antecedent soil moisture +
 *    GloFAS river discharge ratio / return period + optional DEM/exposure
 * ========================================================================== */

const RAIN_1H_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [10, 20],
  [20, 40],
  [35, 60],
  [50, 80],
  [75, 100],
];

const RAIN_3H_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [15, 20],
  [35, 40],
  [60, 60],
  [90, 80],
  [130, 100],
];

const RAIN_6H_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [20, 20],
  [40, 40],
  [70, 60],
  [100, 80],
  [140, 100],
];

const RAIN_24H_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [10, 20],
  [30, 40],
  [65, 60],
  [100, 80],
  [150, 100],
];

const RAIN_72H_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [30, 20],
  [75, 40],
  [120, 60],
  [180, 80],
  [250, 100],
];

const RETURN_PERIOD_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [1.99, 19],
  [2, 40],
  [5, 60],
  [20, 80],
  [50, 100],
];

const DISCHARGE_RATIO_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [1.5, 15],
  [3, 40],
  [5, 60],
  [10, 80],
  [16, 100],
];

const FLOOD_FAVORABILITY_CAVEAT: Readonly<Record<LanguageCode, string>> = {
  tr: 'Sel ve ani taşkın skoru yağış şiddeti, toprak nemi ve nehir debisine dayalı çevresel elverişliliği yansıtır; parsel bazlı su derinliği tahmini değildir. MGM ve AFAD resmi uyarılarını takip edin.',
  en: 'Flood and flash-flood scores reflect environmental favorability from rainfall, soil saturation, and river discharge, not parcel-level inundation depth. Follow official meteorological and civil-defense warnings.',
};

export function scoreFlood(
  input: NormalizedHazardInput,
  profile?: PersonalProfile | null,
  warnings?: ReadonlyArray<OfficialWarning> | null,
  language: LanguageCode = 'tr',
): HazardScoreResult {
  const m = input.metrics;
  const caveats: string[] = [FLOOD_FAVORABILITY_CAVEAT[language]];

  if (input.availability !== 'available') {
    return buildUnavailableResult(input, [], caveats, language);
  }

  const hasPrimary =
    isNum(m.rain1hMm) ||
    isNum(m.rain3hMm) ||
    isNum(m.rain6hMm) ||
    isNum(m.rain24hMm) ||
    isNum(m.rain72hMm) ||
    isNum(m.riverDischargeM3s) ||
    isNum(m.riverReturnPeriodYears);

  if (!hasPrimary) {
    return buildUnavailableResult(
      input,
      ['rain1hMm', 'rain24hMm', 'riverDischargeM3s'],
      caveats,
      language,
    );
  }

  const missingInputs: string[] = [];
  const drivers: HazardScoreDriver[] = [];

  const rainScores: number[] = [];

  if (isNum(m.rain1hMm)) {
    const val = Math.max(0, m.rain1hMm);
    const s = piecewiseLinear(val, RAIN_1H_KNOTS);
    rainScores.push(s);
    if (val > 0 || s > 0) {
      drivers.push({
        metric: 'rain1hMm',
        labelKey: 'drivers.flood.rain1h',
        value: round1(val),
        unit: 'mm',
        contribution: round1(s),
      });
    }
  } else {
    missingInputs.push('rain1hMm');
  }

  if (isNum(m.rain3hMm)) {
    const val = Math.max(0, m.rain3hMm);
    const s = piecewiseLinear(val, RAIN_3H_KNOTS);
    rainScores.push(s);
    if (s >= 15) {
      drivers.push({
        metric: 'rain3hMm',
        labelKey: 'drivers.flood.rain3h',
        value: round1(val),
        unit: 'mm',
        contribution: round1(s),
      });
    }
  }

  if (isNum(m.rain6hMm)) {
    const val = Math.max(0, m.rain6hMm);
    const s = piecewiseLinear(val, RAIN_6H_KNOTS);
    rainScores.push(s);
    if (s >= 15) {
      drivers.push({
        metric: 'rain6hMm',
        labelKey: 'drivers.flood.rain6h',
        value: round1(val),
        unit: 'mm',
        contribution: round1(s),
      });
    }
  }

  if (isNum(m.rain24hMm)) {
    const val = Math.max(0, m.rain24hMm);
    const s = piecewiseLinear(val, RAIN_24H_KNOTS);
    rainScores.push(s);
    if (val > 0 || s > 0) {
      drivers.push({
        metric: 'rain24hMm',
        labelKey: 'drivers.flood.rain24h',
        value: round1(val),
        unit: 'mm',
        contribution: round1(s),
      });
    }
  } else {
    missingInputs.push('rain24hMm');
  }

  if (isNum(m.rain72hMm)) {
    const val = Math.max(0, m.rain72hMm);
    const s = piecewiseLinear(val, RAIN_72H_KNOTS);
    rainScores.push(s);
    if (s >= 15) {
      drivers.push({
        metric: 'rain72hMm',
        labelKey: 'drivers.flood.rain72h',
        value: round1(val),
        unit: 'mm',
        contribution: round1(s),
      });
    }
  }

  const rainScore = rainScores.length > 0 ? Math.max(...rainScores) : 0;

  // River hydrology (GloFAS return period or discharge / median ratio)
  let riverScore = 0;
  let hasRiver = false;

  if (isNum(m.riverReturnPeriodYears)) {
    hasRiver = true;
    const rp = Math.max(0, m.riverReturnPeriodYears);
    riverScore = Math.max(riverScore, piecewiseLinear(rp, RETURN_PERIOD_KNOTS));
    if (rp >= 1.5) {
      drivers.push({
        metric: 'riverReturnPeriodYears',
        labelKey: 'drivers.flood.riverReturnPeriod',
        value: round1(rp),
        unit: 'yr',
        contribution: round1(riverScore),
      });
    }
  }

  if (isNum(m.riverDischargeM3s) && isNum(m.riverDischargeMedianM3s) && m.riverDischargeMedianM3s > 0) {
    hasRiver = true;
    const ratio = Math.max(0, m.riverDischargeM3s) / m.riverDischargeMedianM3s;
    const ratioScore = piecewiseLinear(ratio, DISCHARGE_RATIO_KNOTS);
    riverScore = Math.max(riverScore, ratioScore);
    if (ratio >= 1.5) {
      drivers.push({
        metric: 'riverDischargeRatio',
        labelKey: 'drivers.flood.riverDischargeRatio',
        value: round2(ratio),
        unit: 'x',
        contribution: round1(ratioScore),
      });
    }
  } else if (isNum(m.riverDischargeM3s)) {
    hasRiver = true;
    // Absolute discharge without median reference cannot reliably classify basin size; record missing median
    missingInputs.push('riverDischargeMedianM3s');
  }

  if (!hasRiver) {
    missingInputs.push('riverDischargeM3s');
  }

  // Compound fluvial + pluvial synergy
  let baseScore = Math.max(rainScore, riverScore);
  if (rainScore >= 20 && riverScore >= 20) {
    baseScore = clampScore(baseScore + 0.15 * Math.min(rainScore, riverScore));
  }

  // Antecedent soil saturation & DEM terrain modifiers
  let modifierBonus = 0;

  if (isNum(m.soilMoistureIndex)) {
    const smi = clamp(m.soilMoistureIndex, 0, 1);
    if (rainScore >= 15) {
      const soilBonus = smi >= 0.7 ? 8 : smi >= 0.5 ? 4 : 0;
      if (soilBonus > 0) {
        modifierBonus += soilBonus;
        drivers.push({
          metric: 'soilMoistureIndex',
          labelKey: 'drivers.flood.soilMoisture',
          value: round2(smi),
          unit: 'idx',
          contribution: soilBonus,
        });
      }
    }
  } else {
    missingInputs.push('soilMoistureIndex');
  }

  if (baseScore >= 10) {
    if (isNum(m.distanceToWaterM)) {
      const distBonus = m.distanceToWaterM <= 250 ? 6 : m.distanceToWaterM <= 1000 ? 3 : 0;
      if (distBonus > 0) {
        modifierBonus += distBonus;
        drivers.push({
          metric: 'distanceToWaterM',
          labelKey: 'drivers.flood.distanceToWater',
          value: Math.round(m.distanceToWaterM),
          unit: 'm',
          contribution: distBonus,
        });
      }
    }

    if (isNum(m.imperviousFraction)) {
      const imp = clamp(m.imperviousFraction, 0, 1);
      const impBonus = imp >= 0.7 ? 6 : imp >= 0.4 ? 3 : 0;
      if (impBonus > 0) {
        modifierBonus += impBonus;
        drivers.push({
          metric: 'imperviousFraction',
          labelKey: 'drivers.flood.imperviousSurface',
          value: Math.round(imp * 100),
          unit: '%',
          contribution: impBonus,
        });
      }
    }

    if (isNum(m.slopePct)) {
      let slopeBonus = 0;
      if (m.slopePct >= 15 && isNum(m.rain1hMm) && m.rain1hMm >= 15) {
        slopeBonus = 5;
      } else if (m.slopePct <= 2 && baseScore >= 20) {
        slopeBonus = 3;
      }
      if (slopeBonus > 0) {
        modifierBonus += slopeBonus;
        drivers.push({
          metric: 'slopePct',
          labelKey: 'drivers.flood.terrainSlope',
          value: round1(m.slopePct),
          unit: '%',
          contribution: slopeBonus,
        });
      }
    }
  }

  const generalH = clampScore(baseScore + modifierBonus);

  return finalizeHazardScore({
    hazard: 'flood',
    input,
    generalH,
    profile,
    warnings,
    language,
    drivers,
    missingInputs,
    caveats,
  });
}

/* ==========================================================================
 * 3. AIR QUALITY HAZARD SCORER
 *    US EPA May 6, 2024 PM2.5 AQI + WHO 2021 AQG ratios + secondary pollutants +
 *    additive indoor wood/coal PM2.5 BEFORE H_effective + FIRMS/AOD + road proximity
 * ========================================================================== */

const EPA_AQI_TO_SCORE_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [50, 19],
  [51, 20],
  [100, 39],
  [101, 40],
  [150, 59],
  [151, 60],
  [200, 79],
  [201, 80],
  [300, 92],
  [500, 100],
];

const WHO_RATIO_TO_SCORE_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [0.5, 10],
  [1.0, 22],
  [2.0, 48],
  [3.5, 72],
  [5.0, 90],
  [8.0, 100],
];

function scorePm25ToHazard(pm25UgM3: number): { score: number; aqi: number } {
  const aqi = computeEpa2024Pm25Aqi(pm25UgM3);
  const score = piecewiseLinear(aqi, EPA_AQI_TO_SCORE_KNOTS);
  return { score, aqi };
}

export function scoreAir(
  input: NormalizedHazardInput,
  profile?: PersonalProfile | null,
  warnings?: ReadonlyArray<OfficialWarning> | null,
  language: LanguageCode = 'tr',
): HazardScoreResult {
  const m = input.metrics;
  const caveats: string[] = [];

  if (input.availability !== 'available') {
    return buildUnavailableResult(input, [], caveats, language);
  }

  const hasPrimary =
    isNum(m.pm25UgM3) ||
    isNum(m.pm25Mean24hUgM3) ||
    isNum(m.pm10UgM3) ||
    isNum(m.ozoneUgM3) ||
    isNum(m.no2UgM3) ||
    isNum(m.so2UgM3) ||
    isNum(m.usAqi) ||
    isNum(m.europeanAqi);

  if (!hasPrimary) {
    return buildUnavailableResult(
      input,
      ['pm25UgM3', 'pm10UgM3', 'ozoneUgM3', 'no2UgM3'],
      caveats,
      language,
    );
  }

  const missingInputs: string[] = [];
  const drivers: HazardScoreDriver[] = [];

  // Outdoor PM2.5 representative concentration (preserves acute smoke spikes while respecting 24h mean)
  let outdoorPm25: number | null = null;
  if (isNum(m.pm25UgM3) && isNum(m.pm25Mean24hUgM3)) {
    outdoorPm25 = Math.max(0, Math.max(m.pm25UgM3, 0.85 * m.pm25Mean24hUgM3));
  } else if (isNum(m.pm25UgM3)) {
    outdoorPm25 = Math.max(0, m.pm25UgM3);
    missingInputs.push('pm25Mean24hUgM3');
  } else if (isNum(m.pm25Mean24hUgM3)) {
    outdoorPm25 = Math.max(0, m.pm25Mean24hUgM3);
    missingInputs.push('pm25UgM3');
  } else {
    missingInputs.push('pm25UgM3');
  }

  const who = computeWho2021Exceedance(m);

  let pm25GeneralScore = 0;
  let epaAqi: number | null = null;

  if (outdoorPm25 !== null) {
    const res = scorePm25ToHazard(outdoorPm25);
    pm25GeneralScore = res.score;
    epaAqi = res.aqi;
    drivers.push({
      metric: 'pm25UgM3',
      labelKey: 'drivers.air.pm25',
      value: round1(outdoorPm25),
      unit: 'µg/m³',
      contribution: round1(pm25GeneralScore),
    });
  } else if (isNum(m.usAqi)) {
    epaAqi = Math.round(clamp(m.usAqi, 0, 500));
    pm25GeneralScore = piecewiseLinear(epaAqi, EPA_AQI_TO_SCORE_KNOTS);
    drivers.push({
      metric: 'usAqi',
      labelKey: 'drivers.air.usAqi',
      value: epaAqi,
      unit: 'AQI',
      contribution: round1(pm25GeneralScore),
    });
  } else if (isNum(m.europeanAqi)) {
    pm25GeneralScore = clampScore(m.europeanAqi);
    drivers.push({
      metric: 'europeanAqi',
      labelKey: 'drivers.air.europeanAqi',
      value: round1(m.europeanAqi),
      unit: 'EAQI',
      contribution: round1(pm25GeneralScore),
    });
  }

  // Secondary pollutants evaluated against WHO 2021 AQG
  let secondaryScore = 0;

  if (who.ratios.pm10 !== null && isNum(m.pm10UgM3)) {
    const s = piecewiseLinear(who.ratios.pm10, WHO_RATIO_TO_SCORE_KNOTS);
    secondaryScore = Math.max(secondaryScore, s);
    if (s >= 15) {
      drivers.push({
        metric: 'pm10UgM3',
        labelKey: 'drivers.air.pm10',
        value: round1(m.pm10UgM3),
        unit: 'µg/m³',
        contribution: round1(s),
      });
    }
  } else {
    missingInputs.push('pm10UgM3');
  }

  if (who.ratios.o3 !== null && isNum(m.ozoneUgM3)) {
    const s = piecewiseLinear(who.ratios.o3, WHO_RATIO_TO_SCORE_KNOTS);
    secondaryScore = Math.max(secondaryScore, s);
    if (s >= 15) {
      drivers.push({
        metric: 'ozoneUgM3',
        labelKey: 'drivers.air.ozone',
        value: round1(m.ozoneUgM3),
        unit: 'µg/m³',
        contribution: round1(s),
      });
    }
  } else {
    missingInputs.push('ozoneUgM3');
  }

  if (who.ratios.no2 !== null && isNum(m.no2UgM3)) {
    const s = piecewiseLinear(who.ratios.no2, WHO_RATIO_TO_SCORE_KNOTS);
    secondaryScore = Math.max(secondaryScore, s);
    if (s >= 15) {
      drivers.push({
        metric: 'no2UgM3',
        labelKey: 'drivers.air.no2',
        value: round1(m.no2UgM3),
        unit: 'µg/m³',
        contribution: round1(s),
      });
    }
  } else {
    missingInputs.push('no2UgM3');
  }

  if (who.ratios.so2 !== null && isNum(m.so2UgM3)) {
    const s = piecewiseLinear(who.ratios.so2, WHO_RATIO_TO_SCORE_KNOTS);
    secondaryScore = Math.max(secondaryScore, s);
    if (s >= 15) {
      drivers.push({
        metric: 'so2UgM3',
        labelKey: 'drivers.air.so2',
        value: round1(m.so2UgM3),
        unit: 'µg/m³',
        contribution: round1(s),
      });
    }
  }

  // Wildfire smoke (FIRMS hotspots, AOD550), Saharan dust, and near-road exposure bonuses
  let sourceBonus = 0;

  if (isNum(m.firmsHotspots50km) && m.firmsHotspots50km > 0) {
    const smokeBonus = Math.min(12, m.firmsHotspots50km * 2.5);
    sourceBonus += smokeBonus;
    drivers.push({
      metric: 'firmsHotspots50km',
      labelKey: 'drivers.air.wildfireHotspots',
      value: Math.round(m.firmsHotspots50km),
      unit: 'hotspots',
      contribution: round1(smokeBonus),
    });
  }

  if (isNum(m.aod550) && m.aod550 >= 0.4) {
    const aodBonus = Math.min(10, (m.aod550 - 0.3) * 12);
    sourceBonus += aodBonus;
    drivers.push({
      metric: 'aod550',
      labelKey: 'drivers.air.aerosolOpticalDepth',
      value: round2(m.aod550),
      unit: 'AOD',
      contribution: round1(aodBonus),
    });
  }

  if (isNum(m.dustUgM3) && m.dustUgM3 >= 50) {
    const dustBonus = Math.min(10, (m.dustUgM3 - 40) / 15);
    sourceBonus += dustBonus;
    drivers.push({
      metric: 'dustUgM3',
      labelKey: 'drivers.air.dust',
      value: round1(m.dustUgM3),
      unit: 'µg/m³',
      contribution: round1(dustBonus),
    });
  }

  if (isNum(m.distanceToMajorRoadM) && m.distanceToMajorRoadM <= 150) {
    const roadBonus = 5;
    sourceBonus += roadBonus;
    drivers.push({
      metric: 'distanceToMajorRoadM',
      labelKey: 'drivers.air.roadProximity',
      value: Math.round(m.distanceToMajorRoadM),
      unit: 'm',
      contribution: roadBonus,
    });
  }

  const generalBase = Math.max(pm25GeneralScore, secondaryScore);
  const generalH = clampScore(generalBase + sourceBonus);

  // Additive indoor solid-fuel PM2.5 applied BEFORE mapping to H_effective!
  let effectiveH = generalH;
  if (profile) {
    const personalFactors = computePersonalFactors('air', profile);
    if (personalFactors.indoorPm25DeltaUgM3 > 0) {
      const effectivePm25 = (outdoorPm25 ?? 0) + personalFactors.indoorPm25DeltaUgM3;
      const indoorMapped = scorePm25ToHazard(effectivePm25);
      effectiveH = clampScore(Math.max(indoorMapped.score, secondaryScore) + sourceBonus);
      drivers.push({
        metric: 'indoorPm25DeltaUgM3',
        labelKey: 'drivers.air.indoorStovePm25',
        value: round1(personalFactors.indoorPm25DeltaUgM3),
        unit: '+µg/m³',
        contribution: round1(Math.max(0, effectiveH - generalH)),
      });
    }
  }

  return finalizeHazardScore({
    hazard: 'air',
    input,
    generalH,
    effectiveH,
    profile,
    warnings,
    language,
    drivers,
    missingInputs,
    caveats,
    epaAqi,
    whoRatio: who.maxRatio !== null ? round2(who.maxRatio) : null,
  });
}

/* ==========================================================================
 * 4. STORM / SEVERE CONVECTIVE HAZARD SCORER
 *    NWS wind gusts + ESTOFEX CAPE / LI + CIN dampening + 0-6 km bulk shear +
 *    hail proxy (CAPE + freezing level) + MANDATORY supportive-environment caveat
 * ========================================================================== */

const WIND_GUST_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [50, 20],
  [70, 40],
  [93, 60],
  [121, 80],
  [155, 100],
];

const CAPE_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [500, 20],
  [1000, 40],
  [2500, 65],
  [3500, 80],
  [5000, 95],
];

// Lifted Index: mapped via `-liftedIndexC` (more negative LI => higher instability)
const NEG_LI_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [3, 25],
  [6, 50],
  [9, 75],
  [12, 95],
];

const STORM_SUPPORTIVE_ENV_CAVEAT: Readonly<Record<LanguageCode, string>> = {
  tr: 'Bu skor şiddetli fırtına, dolu veya hortum için destekleyici ortam koşullarını gösterir; kesin hortum/fırtına isabet tahmini değildir. Her zaman MGM ve resmi meteoroloji uyarılarını esas alın.',
  en: 'This score indicates a supportive environment for severe storms, hail, or tornadoes—not a confirmed tornado or storm strike forecast. Always defer to official meteorological warnings.',
};

export function scoreStorm(
  input: NormalizedHazardInput,
  profile?: PersonalProfile | null,
  warnings?: ReadonlyArray<OfficialWarning> | null,
  language: LanguageCode = 'tr',
): HazardScoreResult {
  const m = input.metrics;
  // ALWAYS include the tornado/severe-storm supportive-environment caveat
  const caveats: string[] = [STORM_SUPPORTIVE_ENV_CAVEAT[language]];

  if (input.availability !== 'available') {
    return buildUnavailableResult(input, [], caveats, language);
  }

  const hasPrimary =
    isNum(m.windGustKmh) ||
    isNum(m.sustainedWindKmh) ||
    isNum(m.capeJKg) ||
    isNum(m.liftedIndexC);

  if (!hasPrimary) {
    return buildUnavailableResult(
      input,
      ['windGustKmh', 'capeJKg', 'liftedIndexC'],
      caveats,
      language,
    );
  }

  const missingInputs: string[] = [];
  const drivers: HazardScoreDriver[] = [];

  // 1. Wind gust component (NWS severe criteria >= 93 km/h)
  let windScore = 0;
  if (isNum(m.windGustKmh)) {
    const gust = Math.max(0, m.windGustKmh);
    windScore = piecewiseLinear(gust, WIND_GUST_KNOTS);
    if (gust > 0) {
      drivers.push({
        metric: 'windGustKmh',
        labelKey: 'drivers.storm.windGust',
        value: round1(gust),
        unit: 'km/h',
        contribution: round1(windScore),
      });
    }
  } else if (isNum(m.sustainedWindKmh)) {
    missingInputs.push('windGustKmh');
    const approxGust = Math.max(0, m.sustainedWindKmh) * 1.35;
    windScore = piecewiseLinear(approxGust, WIND_GUST_KNOTS);
    drivers.push({
      metric: 'sustainedWindKmh',
      labelKey: 'drivers.storm.sustainedWind',
      value: round1(m.sustainedWindKmh),
      unit: 'km/h',
      contribution: round1(windScore),
    });
  } else {
    missingInputs.push('windGustKmh');
  }

  // 2. Convective instability (CAPE + Lifted Index)
  let capeScore = 0;
  if (isNum(m.capeJKg)) {
    const cape = Math.max(0, m.capeJKg);
    capeScore = piecewiseLinear(cape, CAPE_KNOTS);
    if (cape >= 250) {
      drivers.push({
        metric: 'capeJKg',
        labelKey: 'drivers.storm.cape',
        value: Math.round(cape),
        unit: 'J/kg',
        contribution: round1(capeScore),
      });
    }
  } else {
    missingInputs.push('capeJKg');
  }

  let liScore = 0;
  if (isNum(m.liftedIndexC)) {
    liScore = piecewiseLinear(-m.liftedIndexC, NEG_LI_KNOTS);
    if (m.liftedIndexC < 0) {
      drivers.push({
        metric: 'liftedIndexC',
        labelKey: 'drivers.storm.liftedIndex',
        value: round1(m.liftedIndexC),
        unit: '°C',
        contribution: round1(liScore),
      });
    }
  } else {
    missingInputs.push('liftedIndexC');
  }

  let convectiveScore = Math.max(capeScore, liScore);
  const hasInstability = (isNum(m.capeJKg) && m.capeJKg >= 500) || (isNum(m.liftedIndexC) && m.liftedIndexC <= -2);

  // 3. 0–6 km bulk-shear proxy organization amplification (ESTOFEX/SPC)
  if (isNum(m.bulkShear06Ms)) {
    const shear = Math.max(0, m.bulkShear06Ms);
    if (hasInstability && convectiveScore > 0) {
      let shearMultiplier = 1.0;
      if (shear >= 25) shearMultiplier = 1.3;
      else if (shear >= 18) shearMultiplier = 1.2;
      else if (shear >= 10) shearMultiplier = 1.08;

      if (shearMultiplier > 1.0) {
        const before = convectiveScore;
        convectiveScore = clampScore(convectiveScore * shearMultiplier);
        drivers.push({
          metric: 'bulkShear06Ms',
          labelKey: 'drivers.storm.bulkShear',
          value: round1(shear),
          unit: 'm/s',
          contribution: round1(convectiveScore - before),
        });
      }
    }
  } else {
    missingInputs.push('bulkShear06Ms');
  }

  // 4. Hail favorability proxy (CAPE + freezing level height in 1800–4200 m band)
  if (isNum(m.capeJKg) && m.capeJKg >= 1000 && isNum(m.freezingLevelHeightM)) {
    const flh = m.freezingLevelHeightM;
    let hailBonus = 0;
    if (m.capeJKg >= 2000 && flh >= 2200 && flh <= 3800) {
      hailBonus = 8;
    } else if (flh >= 1800 && flh <= 4200) {
      hailBonus = 4;
    }
    if (hailBonus > 0) {
      convectiveScore = clampScore(convectiveScore + hailBonus);
      drivers.push({
        metric: 'freezingLevelHeightM',
        labelKey: 'drivers.storm.hailProxy',
        value: Math.round(flh),
        unit: 'm',
        contribution: hailBonus,
      });
    }
  }

  // 5. CIN (Convective Inhibition) dampening when strong cap suppresses initiation
  if (isNum(m.cinJKg) && convectiveScore > 0) {
    // Standard convention: CIN <= 0 J/kg (strong cap < -100, suppressing < -200)
    const cin = m.cinJKg <= 0 ? m.cinJKg : -m.cinJKg;
    let cinFactor = 1.0;
    if (cin <= -200) cinFactor = 0.45;
    else if (cin <= -100) cinFactor = 0.65;
    else if (cin <= -50) cinFactor = 0.85;

    if (cinFactor < 1.0) {
      const before = convectiveScore;
      convectiveScore = convectiveScore * cinFactor;
      drivers.push({
        metric: 'cinJKg',
        labelKey: 'drivers.storm.cinCap',
        value: Math.round(cin),
        unit: 'J/kg',
        contribution: round1(convectiveScore - before),
      });
    }
  }

  // 6. Active lightning confirmation bonus
  if (isNum(m.lightningDensity) && m.lightningDensity > 0) {
    const lightningBonus = Math.min(10, m.lightningDensity * 2);
    convectiveScore = clampScore(convectiveScore + lightningBonus);
    drivers.push({
      metric: 'lightningDensity',
      labelKey: 'drivers.storm.lightning',
      value: round1(m.lightningDensity),
      unit: 'fl/km²',
      contribution: round1(lightningBonus),
    });
  }

  let generalH = Math.max(windScore, convectiveScore);
  if (windScore >= 30 && convectiveScore >= 30) {
    generalH = clampScore(generalH + 0.15 * Math.min(windScore, convectiveScore));
  }

  return finalizeHazardScore({
    hazard: 'storm',
    input,
    generalH,
    profile,
    warnings,
    language,
    drivers,
    missingInputs,
    caveats,
  });
}

export { getEmergencyDisclaimer };
