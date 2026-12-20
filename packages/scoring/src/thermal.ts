/**
 * Pure thermal stress indices for @aiolus/scoring (zero runtime dependencies, zero I/O).
 *
 * Citations:
 * - UTCI: Bröde, P., Fiala, D., Błażejczyk, K., Holmér, I., Jendritzky, G., Kampmann, B.,
 *   Tinz, B., & Havenith, G. (2012). Deriving the operational procedure for the Universal
 *   Thermal Climate Index (UTCI). Int. J. Biometeorol., 56(3), 481-494.
 * - Wet-Bulb: Stull, R. (2011). Wet-Bulb Temperature from Relative Humidity and Air
 *   Temperature. J. Appl. Meteorol. Climatol., 50(11), 2267-2269.
 * - Shade WBGT: ISO 7243:2017 outdoor shade approximation (0.7 * Tw + 0.3 * Ta).
 * - Heat Index: Rothfusz, L. P. (1990). NWS Technical Attachment SR 90-23.
 */

export const UTCI_BOUNDS = {
  tempMinC: -50,
  tempMaxC: 50,
  windMinMs: 0.5,
  windMaxMs: 17.0,
  dTrMinC: -30,
  dTrMaxC: 70,
  rhMinPct: 5,
  rhMaxPct: 100,
  vaporPressureMaxKpa: 5.0,
} as const;

export interface UtciDetailedResult {
  /** Universal Thermal Climate Index equivalent temperature in °C. */
  utciC: number;
  /** True when one or more inputs exceeded Bröde et al. (2012) operational bounds and were clamped. */
  extrapolated: boolean;
  /** Names of inputs that were clamped to valid operational bounds. */
  clampedInputs: string[];
  /** Mean radiant temperature (°C) used in the calculation. */
  meanRadiantTempC: number;
  /** Partial water vapor pressure (kPa) derived via Magnus-Tetens formula. */
  vaporPressureKpa: number;
}

export interface UtciOptions {
  meanRadiantTempC?: number | null;
  shortwaveRadiationWm2?: number | null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function assertFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number, received ${value}`);
  }
}

/**
 * Computes saturation vapor pressure (kPa) using the Magnus-Tetens formula
 * (Alduchov & Eskridge 1996 coefficients):
 *   e_s(T) = 0.61094 * exp((17.625 * T) / (T + 243.04))
 */
export function computeSaturationVaporPressureKpa(tempC: number): number {
  assertFinite(tempC, 'tempC');
  return 0.61094 * Math.exp((17.625 * tempC) / (tempC + 243.04));
}

/**
 * Computes partial water vapor pressure `pa` (kPa) from dry-bulb temperature (°C)
 * and relative humidity (%) via Magnus-Tetens saturation vapor pressure.
 */
export function computeVaporPressureKpa(tempC: number, rhPct: number): number {
  assertFinite(tempC, 'tempC');
  assertFinite(rhPct, 'rhPct');
  const clampedRh = clamp(rhPct, 0, 100);
  return computeSaturationVaporPressureKpa(tempC) * (clampedRh / 100);
}

/**
 * Operational proxy for Mean Radiant Temperature `Tmrt` (°C) from global
 * shortwave irradiance (W/m²) and 10 m wind speed (m/s) when direct radiant
 * measurements are unavailable. Falls back to `tempC` at night or when radiation
 * is missing.
 */
export function estimateMeanRadiantTempC(
  tempC: number,
  shortwaveRadiationWm2?: number | null,
  wind10mMs?: number | null,
): number {
  assertFinite(tempC, 'tempC');
  if (
    shortwaveRadiationWm2 === null ||
    shortwaveRadiationWm2 === undefined ||
    !Number.isFinite(shortwaveRadiationWm2) ||
    shortwaveRadiationWm2 <= 0
  ) {
    return tempC;
  }
  const effectiveWind =
    wind10mMs !== null && wind10mMs !== undefined && Number.isFinite(wind10mMs)
      ? Math.max(wind10mMs, 0.5)
      : 1.5;
  // Operational radiative excess capped to +35°C above air temperature to stay safely within UTCI d_tr bounds.
  const solarExcessC = clamp((0.032 * shortwaveRadiationWm2) / Math.pow(effectiveWind, 0.25), 0, 35);
  return tempC + solarExcessC;
}

/**
 * Evaluates the exact 210-term 6th-order UTCI polynomial approximation
 * from Bröde et al. (2012), Int. J. Biometeorol. 56:481-494 (official UTCI_approx v0.002).
 *
 * @param ta   Air temperature (°C), valid [-50, 50]
 * @param dTr  Tmrt - Ta (°C), valid [-30, 70]
 * @param va   10 m wind speed (m/s), valid [0.5, 17.0]
 * @param pa   Water vapor pressure (kPa), valid [0, 5.0]
 */
function evaluateUtciPolynomial(ta: number, dTr: number, va: number, pa: number): number {
  const ta2 = ta * ta;
  const ta3 = ta2 * ta;
  const ta4 = ta3 * ta;
  const ta5 = ta4 * ta;
  const ta6 = ta5 * ta;

  const va2 = va * va;
  const va3 = va2 * va;
  const va4 = va3 * va;
  const va5 = va4 * va;
  const va6 = va5 * va;

  const dTr2 = dTr * dTr;
  const dTr3 = dTr2 * dTr;
  const dTr4 = dTr3 * dTr;
  const dTr5 = dTr4 * dTr;
  const dTr6 = dTr5 * dTr;

  const pa2 = pa * pa;
  const pa3 = pa2 * pa;
  const pa4 = pa3 * pa;
  const pa5 = pa4 * pa;
  const pa6 = pa5 * pa;

  return (
    ta +
    0.607562052 +
    -0.0227712343 * ta +
    8.06470249e-4 * ta2 +
    -1.54271372e-4 * ta3 +
    -3.24651735e-6 * ta4 +
    7.32602852e-8 * ta5 +
    1.35959073e-9 * ta6 +
    -2.2583652 * va +
    0.0880326035 * ta * va +
    0.00216844454 * ta2 * va +
    -1.53347087e-5 * ta3 * va +
    -5.72983704e-7 * ta4 * va +
    -2.55090145e-9 * ta5 * va +
    -0.751269505 * va2 +
    -0.00408350271 * ta * va2 +
    -5.21670675e-5 * ta2 * va2 +
    1.94544667e-6 * ta3 * va2 +
    1.14099531e-8 * ta4 * va2 +
    0.158137256 * va3 +
    -6.57263143e-5 * ta * va3 +
    2.22697524e-7 * ta2 * va3 +
    -4.16117031e-8 * ta3 * va3 +
    -0.0127762753 * va4 +
    9.66891875e-6 * ta * va4 +
    2.52785852e-9 * ta2 * va4 +
    4.56306672e-4 * va5 +
    -1.74202546e-7 * ta * va5 +
    -5.91491269e-6 * va6 +
    0.398374029 * dTr +
    1.83945314e-4 * ta * dTr +
    -1.7375451e-4 * ta2 * dTr +
    -7.60781159e-7 * ta3 * dTr +
    3.77830287e-8 * ta4 * dTr +
    5.43079673e-10 * ta5 * dTr +
    -0.0200518269 * va * dTr +
    8.92859837e-4 * ta * va * dTr +
    3.45433048e-6 * ta2 * va * dTr +
    -3.77925774e-7 * ta3 * va * dTr +
    -1.69699377e-9 * ta4 * va * dTr +
    1.69992415e-4 * va2 * dTr +
    -4.99204314e-5 * ta * va2 * dTr +
    2.47417178e-7 * ta2 * va2 * dTr +
    1.07596466e-8 * ta3 * va2 * dTr +
    8.49242932e-5 * va3 * dTr +
    1.35191328e-6 * ta * va3 * dTr +
    -6.21531254e-9 * ta2 * va3 * dTr +
    -4.99410301e-6 * va4 * dTr +
    -1.89489258e-8 * ta * va4 * dTr +
    8.15300114e-8 * va5 * dTr +
    7.5504309e-4 * dTr2 +
    -5.65095215e-5 * ta * dTr2 +
    -4.52166564e-7 * ta2 * dTr2 +
    2.46688878e-8 * ta3 * dTr2 +
    2.42674348e-10 * ta4 * dTr2 +
    1.5454725e-4 * va * dTr2 +
    5.2411097e-6 * ta * va * dTr2 +
    -8.75874982e-8 * ta2 * va * dTr2 +
    -1.50743064e-9 * ta3 * va * dTr2 +
    -1.56236307e-5 * va2 * dTr2 +
    -1.33895614e-7 * ta * va2 * dTr2 +
    2.49709824e-9 * ta2 * va2 * dTr2 +
    6.51711721e-7 * va3 * dTr2 +
    1.94960053e-9 * ta * va3 * dTr2 +
    -1.00361113e-8 * va4 * dTr2 +
    -1.21206673e-5 * dTr3 +
    -2.1820366e-7 * ta * dTr3 +
    7.51269482e-9 * ta2 * dTr3 +
    9.79063848e-11 * ta3 * dTr3 +
    1.25006734e-6 * va * dTr3 +
    -1.81584736e-9 * ta * va * dTr3 +
    -3.52197671e-10 * ta2 * va * dTr3 +
    -3.3651463e-8 * va2 * dTr3 +
    1.35908359e-10 * ta * va2 * dTr3 +
    4.1703262e-10 * va3 * dTr3 +
    -1.30369025e-9 * dTr4 +
    4.13908461e-10 * ta * dTr4 +
    9.22652254e-12 * ta2 * dTr4 +
    -5.08220384e-9 * va * dTr4 +
    -2.24730961e-11 * ta * va * dTr4 +
    1.17139133e-10 * va2 * dTr4 +
    6.62154879e-10 * dTr5 +
    4.0386326e-13 * ta * dTr5 +
    1.95087203e-12 * va * dTr5 +
    -4.73602469e-12 * dTr6 +
    5.12733497 * pa +
    -0.312788561 * ta * pa +
    -0.0196701861 * ta2 * pa +
    9.9969087e-4 * ta3 * pa +
    9.51738512e-6 * ta4 * pa +
    -4.66426341e-7 * ta5 * pa +
    0.548050612 * va * pa +
    -0.00330552823 * ta * va * pa +
    -0.0016411944 * ta2 * va * pa +
    -5.16670694e-6 * ta3 * va * pa +
    9.52692432e-7 * ta4 * va * pa +
    -0.0429223622 * va2 * pa +
    0.00500845667 * ta * va2 * pa +
    1.00601257e-6 * ta2 * va2 * pa +
    -1.81748644e-6 * ta3 * va2 * pa +
    -1.25813502e-3 * va3 * pa +
    -1.79330391e-4 * ta * va3 * pa +
    2.34994441e-6 * ta2 * va3 * pa +
    1.29735808e-4 * va4 * pa +
    1.2906487e-6 * ta * va4 * pa +
    -2.28558686e-6 * va5 * pa +
    -0.0369476348 * dTr * pa +
    0.00162325322 * ta * dTr * pa +
    -3.1427968e-5 * ta2 * dTr * pa +
    2.59835559e-6 * ta3 * dTr * pa +
    -4.77136523e-8 * ta4 * dTr * pa +
    8.6420339e-3 * va * dTr * pa +
    -6.87405181e-4 * ta * va * dTr * pa +
    -9.13863872e-6 * ta2 * va * dTr * pa +
    5.15916806e-7 * ta3 * va * dTr * pa +
    -3.59217476e-5 * va2 * dTr * pa +
    3.28696511e-5 * ta * va2 * dTr * pa +
    -7.10542454e-7 * ta2 * va2 * dTr * pa +
    -1.243823e-5 * va3 * dTr * pa +
    -7.385844e-9 * ta * va3 * dTr * pa +
    2.20609296e-7 * va4 * dTr * pa +
    -7.3246918e-4 * dTr2 * pa +
    -1.87381964e-5 * ta * dTr2 * pa +
    4.80925239e-6 * ta2 * dTr2 * pa +
    -8.7549204e-8 * ta3 * dTr2 * pa +
    2.7786293e-5 * va * dTr2 * pa +
    -5.06004592e-6 * ta * va * dTr2 * pa +
    1.14325367e-7 * ta2 * va * dTr2 * pa +
    2.53016723e-6 * va2 * dTr2 * pa +
    -1.72857035e-8 * ta * va2 * dTr2 * pa +
    -3.95079398e-8 * va3 * dTr2 * pa +
    -3.59413173e-7 * dTr3 * pa +
    7.04388046e-7 * ta * dTr3 * pa +
    -1.89309167e-8 * ta2 * dTr3 * pa +
    -4.79768731e-7 * va * dTr3 * pa +
    7.96079978e-9 * ta * va * dTr3 * pa +
    1.62897058e-9 * va2 * dTr3 * pa +
    3.94367674e-8 * dTr4 * pa +
    -1.18566247e-9 * ta * dTr4 * pa +
    3.34678041e-10 * va * dTr4 * pa +
    -1.15606447e-10 * dTr5 * pa +
    -2.80626406 * pa2 +
    0.548712484 * ta * pa2 +
    -0.0039942841 * ta2 * pa2 +
    -9.54009191e-4 * ta3 * pa2 +
    1.93090978e-5 * ta4 * pa2 +
    -0.308806365 * va * pa2 +
    0.0116952364 * ta * va * pa2 +
    4.95271903e-4 * ta2 * va * pa2 +
    -1.90710882e-5 * ta3 * va * pa2 +
    0.00210787756 * va2 * pa2 +
    -6.98445738e-4 * ta * va2 * pa2 +
    2.30109073e-5 * ta2 * va2 * pa2 +
    4.1785659e-4 * va3 * pa2 +
    -1.27043871e-5 * ta * va3 * pa2 +
    -3.04620472e-6 * va4 * pa2 +
    0.0514507424 * dTr * pa2 +
    -0.00432510997 * ta * dTr * pa2 +
    8.99281156e-5 * ta2 * dTr * pa2 +
    -7.14663943e-7 * ta3 * dTr * pa2 +
    -2.66016305e-4 * va * dTr * pa2 +
    2.63789586e-4 * ta * va * dTr * pa2 +
    -7.01199003e-6 * ta2 * va * dTr * pa2 +
    -1.06823306e-4 * va2 * dTr * pa2 +
    3.61341136e-6 * ta * va2 * dTr * pa2 +
    2.29748967e-7 * va3 * dTr * pa2 +
    3.04788893e-4 * dTr2 * pa2 +
    -6.42070836e-5 * ta * dTr2 * pa2 +
    1.16257971e-6 * ta2 * dTr2 * pa2 +
    7.68023384e-6 * va * dTr2 * pa2 +
    -5.47446896e-7 * ta * va * dTr2 * pa2 +
    -3.5993791e-8 * va2 * dTr2 * pa2 +
    -4.36497725e-6 * dTr3 * pa2 +
    1.68737969e-7 * ta * dTr3 * pa2 +
    2.67489271e-8 * va * dTr3 * pa2 +
    3.23926897e-9 * dTr4 * pa2 +
    -0.0353874123 * pa3 +
    -0.22120119 * ta * pa3 +
    0.0155126038 * ta2 * pa3 +
    -2.63917279e-4 * ta3 * pa3 +
    0.0453433455 * va * pa3 +
    -0.00432943862 * ta * va * pa3 +
    1.45389826e-4 * ta2 * va * pa3 +
    2.1750861e-4 * va2 * pa3 +
    -6.66724702e-5 * ta * va2 * pa3 +
    3.3321714e-5 * va3 * pa3 +
    -0.00226921615 * dTr * pa3 +
    3.80261982e-4 * ta * dTr * pa3 +
    -5.45314314e-9 * ta2 * dTr * pa3 +
    -7.96355448e-4 * va * dTr * pa3 +
    2.53458034e-5 * ta * va * dTr * pa3 +
    -6.31223658e-6 * va2 * dTr * pa3 +
    3.02122035e-4 * dTr2 * pa3 +
    -4.77403547e-6 * ta * dTr2 * pa3 +
    1.73825715e-6 * va * dTr2 * pa3 +
    -4.09087898e-7 * dTr3 * pa3 +
    0.614155345 * pa4 +
    -0.0616755931 * ta * pa4 +
    0.00133374846 * ta2 * pa4 +
    0.00355375387 * va * pa4 +
    -5.13027851e-4 * ta * va * pa4 +
    1.02449757e-4 * va2 * pa4 +
    -0.00148526421 * dTr * pa4 +
    -4.11469183e-5 * ta * dTr * pa4 +
    -6.80434415e-6 * va * dTr * pa4 +
    -9.77675906e-6 * dTr2 * pa4 +
    0.0882773108 * pa5 +
    -0.00301859306 * ta * pa5 +
    0.00104452989 * va * pa5 +
    2.47090539e-4 * dTr * pa5 +
    0.00148348065 * pa6
  );
}

/**
 * Computes UTCI (°C) with full operational bounds checking and extrapolation flagging.
 *
 * Clamps out-of-range inputs to Bröde et al. (2012) operational limits so the 6th-order
 * polynomial never diverges, and reports `extrapolated: true` with `clampedInputs`.
 */
export function computeUtciDetailed(
  tempC: number,
  rhPct: number,
  wind10mMs: number,
  options?: UtciOptions,
): UtciDetailedResult {
  assertFinite(tempC, 'tempC');
  assertFinite(rhPct, 'rhPct');
  assertFinite(wind10mMs, 'wind10mMs');

  const clampedInputs: string[] = [];

  const ta = clamp(tempC, UTCI_BOUNDS.tempMinC, UTCI_BOUNDS.tempMaxC);
  if (ta !== tempC) clampedInputs.push('temperatureC');

  const rh = clamp(rhPct, UTCI_BOUNDS.rhMinPct, UTCI_BOUNDS.rhMaxPct);
  if (rh !== rhPct) clampedInputs.push('relativeHumidityPct');

  const va = clamp(wind10mMs, UTCI_BOUNDS.windMinMs, UTCI_BOUNDS.windMaxMs);
  if (va !== wind10mMs) clampedInputs.push('wind10mMs');

  const rawTmrt =
    options?.meanRadiantTempC !== null &&
    options?.meanRadiantTempC !== undefined &&
    Number.isFinite(options.meanRadiantTempC)
      ? options.meanRadiantTempC
      : estimateMeanRadiantTempC(tempC, options?.shortwaveRadiationWm2, wind10mMs);

  const rawDTr = rawTmrt - tempC;
  const dTr = clamp(rawDTr, UTCI_BOUNDS.dTrMinC, UTCI_BOUNDS.dTrMaxC);
  if (dTr !== rawDTr) clampedInputs.push('meanRadiantTempC');

  const rawPa = computeVaporPressureKpa(ta, rh);
  const pa = clamp(rawPa, 0, UTCI_BOUNDS.vaporPressureMaxKpa);
  if (pa !== rawPa) clampedInputs.push('vaporPressureKpa');

  const utciC = evaluateUtciPolynomial(ta, dTr, va, pa);

  return {
    utciC,
    extrapolated: clampedInputs.length > 0,
    clampedInputs,
    meanRadiantTempC: ta + dTr,
    vaporPressureKpa: pa,
  };
}

/**
 * Computes the Universal Thermal Climate Index (UTCI, °C) using the exact
 * Bröde et al. (2012) 6th-order polynomial approximation.
 *
 * When `meanRadiantTempC` is omitted, defaults to `tempC` (or estimated from
 * `shortwaveRadiationWm2` when provided).
 */
export function computeUtciC(
  tempC: number,
  rhPct: number,
  wind10mMs: number,
  meanRadiantTempC?: number | null,
  shortwaveRadiationWm2?: number | null,
): number {
  return computeUtciDetailed(tempC, rhPct, wind10mMs, {
    meanRadiantTempC,
    shortwaveRadiationWm2,
  }).utciC;
}

/**
 * Computes wet-bulb temperature Tw (°C) using the exact Stull (2011) empirical formula
 * (J. Appl. Meteorol. Climatol. 50:2267-2269).
 *
 * Valid at standard sea-level pressure for T ∈ [-20, 50] °C and RH ∈ [5, 99] %.
 */
export function computeStullWetBulbC(tempC: number, rhPct: number): number {
  assertFinite(tempC, 'tempC');
  assertFinite(rhPct, 'rhPct');
  const rh = clamp(rhPct, 5, 99);

  return (
    tempC * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) +
    Math.atan(tempC + rh) -
    Math.atan(rh - 1.676331) +
    0.00391838 * Math.pow(rh, 1.5) * Math.atan(0.023101 * rh) -
    4.686035
  );
}

/**
 * Computes outdoor shade Wet-Bulb Globe Temperature (WBGT, °C) using the
 * ISO 7243 outdoor shade approximation:
 *   WBGT_shade = 0.7 * Tw + 0.3 * Ta
 */
export function computeShadeWbgtC(tempC: number, rhPct: number): number {
  assertFinite(tempC, 'tempC');
  assertFinite(rhPct, 'rhPct');
  const tw = computeStullWetBulbC(tempC, rhPct);
  return 0.7 * tw + 0.3 * tempC;
}

/**
 * Computes the US NWS Heat Index (°C) using the Steadman preliminary screening
 * and Rothfusz (1990) multiple regression equation with NWS low-RH and high-RH
 * boundary adjustments. Used as a wind-independent fallback when wind speed is
 * unavailable.
 */
export function computeHeatIndexC(tempC: number, rhPct: number): number {
  assertFinite(tempC, 'tempC');
  assertFinite(rhPct, 'rhPct');
  const rh = clamp(rhPct, 0, 100);
  const tF = (tempC * 9) / 5 + 32;

  if (tF < 40) {
    return tempC;
  }

  // NWS Phase 1: Steadman simple formula averaged with dry-bulb temperature
  const simpleF = 0.5 * (tF + 61.0 + (tF - 68.0) * 1.2 + rh * 0.094);
  const avgF = (simpleF + tF) / 2;
  if (avgF < 80) {
    return ((avgF - 32) * 5) / 9;
  }

  // NWS Phase 2: Full Rothfusz regression
  const t2 = tF * tF;
  const rh2 = rh * rh;
  let hiF =
    -42.379 +
    2.04901523 * tF +
    10.14333127 * rh -
    0.22475541 * tF * rh -
    0.00683783 * t2 -
    0.05481717 * rh2 +
    0.00122874 * t2 * rh +
    0.00085282 * tF * rh2 -
    0.00000199 * t2 * rh2;

  // NWS Phase 3: Low-humidity adjustment
  if (rh < 13 && tF >= 80 && tF <= 112) {
    const adj = ((13 - rh) / 4) * Math.sqrt((17 - Math.abs(tF - 95)) / 17);
    hiF -= adj;
  }

  // NWS Phase 3: High-humidity adjustment
  if (rh > 85 && tF >= 80 && tF <= 87) {
    const adj = ((rh - 85) / 10) * ((87 - tF) / 5);
    hiF += adj;
  }

  return ((hiF - 32) * 5) / 9;
}
