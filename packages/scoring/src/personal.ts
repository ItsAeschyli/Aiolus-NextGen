/**
 * On-device personal sensitivity, exposure, and adaptive-capacity scoring factors.
 *
 * PRIVACY INVARIANT: `PersonalProfile` is evaluated strictly client-side / in-memory
 * and is never serialized to network requests or logs.
 *
 * Factor ranges:
 * - Vulnerability V ∈ [1.0, 2.0]
 * - Exposure      X ∈ [0.5, 1.2]
 * - Adaptive cap  A ∈ [0.0, 0.4]
 * - Indoor PM2.5  indoorPm25DeltaUgM3 >= 0 (additive for wood/coal indoor heating)
 */

import type { HazardId, PersonalProfile } from '@aiolus/shared-types';

export interface PersonalRiskFactors {
  /** Personal physiological/social vulnerability multiplier ∈ [1.0, 2.0]. */
  V: number;
  /** Personal environmental exposure multiplier ∈ [0.5, 1.2]. */
  X: number;
  /** Personal adaptive/protective capacity fraction ∈ [0.0, 0.4]. */
  A: number;
  /**
   * Additive indoor PM2.5 source concentration (µg/m³) for Air Quality when using
   * solid-fuel indoor heating (`wood` or `coal`). Applied BEFORE mapping PM2.5
   * to effective hazard `H_effective` so clean outdoor air still reflects indoor
   * stove pollution.
   */
  indoorPm25DeltaUgM3: number;
}

export const NEUTRAL_PERSONAL_FACTORS: Readonly<PersonalRiskFactors> = {
  V: 1.0,
  X: 1.0,
  A: 0.0,
  indoorPm25DeltaUgM3: 0,
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function normalizeConditionSet(profile: PersonalProfile): Set<string> {
  const set = new Set<string>();
  if (Array.isArray(profile.chronicConditions)) {
    for (const c of profile.chronicConditions) {
      if (typeof c === 'string' && c.trim().length > 0) {
        set.add(c.trim().toLowerCase());
      }
    }
  }
  if (profile.respiratorySensitivity) {
    set.add('respiratory');
  }
  if (profile.cardiovascularSensitivity) {
    set.add('cardiovascular');
  }
  return set;
}

function resolveAgeBand(profile: PersonalProfile): string | undefined {
  return profile.ageBand ?? profile.ageGroup;
}

function resolveHouseholdVulnerableCount(profile: PersonalProfile): number {
  if (
    typeof profile.householdVulnerableCount === 'number' &&
    Number.isFinite(profile.householdVulnerableCount)
  ) {
    return Math.max(0, profile.householdVulnerableCount);
  }
  const children =
    typeof profile.householdChildrenCount === 'number' &&
    Number.isFinite(profile.householdChildrenCount)
      ? Math.max(0, profile.householdChildrenCount)
      : 0;
  const elderly =
    typeof profile.householdElderlyCount === 'number' &&
    Number.isFinite(profile.householdElderlyCount)
      ? Math.max(0, profile.householdElderlyCount)
      : 0;
  return children + elderly;
}

function hasHepa(profile: PersonalProfile): boolean {
  return profile.hasHepaPurifier === true || profile.airFiltrationAccess === true;
}

function hasAc(profile: PersonalProfile): boolean {
  return profile.hasAirConditioning === true || profile.coolingAccess === 'reliable_ac';
}

function computeVulnerability(hazard: HazardId, profile: PersonalProfile): number {
  let v = 1.0;

  // Age band
  const age = resolveAgeBand(profile);
  if (age === 'under_5' || age === 'child') {
    v += hazard === 'heat' || hazard === 'air' ? 0.25 : hazard === 'flood' ? 0.2 : 0.15;
  } else if (age === '5_17') {
    v += hazard === 'air' ? 0.15 : hazard === 'heat' || hazard === 'flood' ? 0.1 : 0.05;
  } else if (age === '65_74' || age === 'older_adult') {
    v += hazard === 'heat' ? 0.25 : hazard === 'air' ? 0.2 : 0.15;
  } else if (age === '75_plus') {
    v += hazard === 'heat' ? 0.4 : hazard === 'air' || hazard === 'flood' ? 0.3 : 0.25;
  }

  // Pregnancy
  if (profile.pregnancy === true) {
    v += hazard === 'heat' || hazard === 'air' ? 0.2 : hazard === 'flood' ? 0.15 : 0.1;
  }

  // Chronic conditions
  const conditions = normalizeConditionSet(profile);
  const hasRespiratory =
    conditions.has('asthma') || conditions.has('copd') || conditions.has('respiratory');
  const hasCardio = conditions.has('cardiovascular') || conditions.has('hypertension');
  const hasMetabolicRenal = conditions.has('diabetes') || conditions.has('kidney');
  const hasNeuro = conditions.has('neurological');

  if (hasRespiratory) {
    v += hazard === 'air' ? 0.35 : hazard === 'heat' ? 0.1 : 0.05;
  }
  if (hasCardio) {
    v += hazard === 'heat' || hazard === 'air' ? 0.25 : hazard === 'storm' ? 0.1 : 0.05;
  }
  if (hasMetabolicRenal) {
    v += hazard === 'heat' ? 0.25 : hazard === 'air' ? 0.1 : 0.05;
  }
  if (hasNeuro) {
    v += hazard === 'air' ? 0.08 : 0.15;
  }
  if (profile.heatSensitivity === true && hazard === 'heat') {
    v += 0.2;
  }

  // Medications impairing thermoregulation (e.g., anticholinergics, diuretics, beta-blockers)
  if (profile.thermoregulationMedication === true) {
    v += hazard === 'heat' ? 0.25 : hazard === 'air' ? 0.05 : 0;
  }

  // Mobility limitation (evacuation & shelter access vulnerability)
  if (profile.mobilityLimit === true) {
    v += hazard === 'flood' ? 0.35 : hazard === 'storm' ? 0.3 : hazard === 'heat' ? 0.15 : 0.05;
  }

  // Outdoor worker or endurance athlete (elevated exertional ventilation & metabolic heat load)
  if (profile.outdoorWorkerOrAthlete === true) {
    v += hazard === 'heat' ? 0.25 : hazard === 'air' || hazard === 'storm' ? 0.2 : 0.1;
  }

  // Vulnerable dependents in household
  const vulnerableDependents = resolveHouseholdVulnerableCount(profile);
  if (vulnerableDependents > 0) {
    v += Math.min(0.2, vulnerableDependents * 0.08);
  }

  return clamp(v, 1.0, 2.0);
}

function computeExposure(hazard: HazardId, profile: PersonalProfile): number {
  let x = 1.0;

  // Daily outdoor hours (piecewise-linear, strictly monotonic around 2h neutral baseline)
  if (typeof profile.dailyOutdoorHours === 'number' && Number.isFinite(profile.dailyOutdoorHours)) {
    const h = clamp(profile.dailyOutdoorHours, 0, 16);
    const scale = hazard === 'flood' ? 0.5 : 1.0;
    const delta = h <= 2 ? -0.2 * (1 - h / 2) : Math.min(0.2, ((h - 2) / 6) * 0.2);
    x += delta * scale;
  } else if (profile.outdoorExposure) {
    const scale = hazard === 'flood' ? 0.5 : 1.0;
    if (profile.outdoorExposure === 'low') x -= 0.15 * scale;
    else if (profile.outdoorExposure === 'high') x += 0.15 * scale;
  }

  // Commute mode
  if (profile.commuteMode === 'remote') {
    x -= hazard === 'flood' ? 0.1 : 0.12;
  } else if (profile.commuteMode === 'car') {
    x += hazard === 'flood' ? 0.05 : hazard === 'storm' ? -0.02 : -0.04;
  } else if (profile.commuteMode === 'public_transit') {
    x += 0.02;
  } else if (profile.commuteMode === 'walk') {
    x += hazard === 'flood' ? 0.05 : 0.1;
  } else if (profile.commuteMode === 'bike') {
    x += hazard === 'flood' ? 0.06 : 0.15;
  }

  // Dwelling type
  if (profile.dwellingType === 'basement') {
    x += hazard === 'flood' ? 0.25 : hazard === 'heat' || hazard === 'storm' ? -0.1 : 0;
  } else if (profile.dwellingType === 'mobile' || profile.dwellingType === 'informal') {
    x += hazard === 'storm' ? 0.25 : hazard === 'heat' || hazard === 'flood' ? 0.15 : 0.1;
  } else if (profile.dwellingType === 'detached' || profile.dwellingType === 'house') {
    x += hazard === 'flood' || hazard === 'storm' ? 0.05 : 0;
  }

  // Floor level (string union or numeric floor index)
  if (profile.floorLevel !== undefined) {
    const fl = profile.floorLevel;
    const isBasement = fl === 'basement' || (typeof fl === 'number' && fl < 0);
    const isGround = fl === 'ground' || fl === 0;
    const isTop = fl === 'top' || (typeof fl === 'number' && fl >= 5);
    const isMid = fl === 'mid' || (typeof fl === 'number' && fl >= 1 && fl < 5);

    if (isBasement) {
      x += hazard === 'flood' ? 0.25 : hazard === 'heat' || hazard === 'storm' ? -0.08 : 0;
    } else if (isGround) {
      x += hazard === 'flood' ? 0.12 : hazard === 'heat' ? -0.02 : 0;
    } else if (isMid) {
      x += hazard === 'flood' ? -0.15 : 0;
    } else if (isTop) {
      x += hazard === 'heat' ? 0.15 : hazard === 'flood' ? -0.2 : hazard === 'storm' ? 0.06 : 0;
    }
  }

  // Proximity to water / legacy homeFloodVulnerability (for Flood)
  if (hazard === 'flood') {
    if (
      typeof profile.distanceToWaterM === 'number' &&
      Number.isFinite(profile.distanceToWaterM)
    ) {
      const d = Math.max(0, profile.distanceToWaterM);
      if (d <= 100) {
        x += 0.2;
      } else if (d <= 500) {
        x += 0.2 - ((d - 100) / 400) * 0.15;
      } else if (d <= 2000) {
        x += 0.05 - ((d - 500) / 1500) * 0.1;
      } else {
        x -= 0.12;
      }
    } else if (profile.homeFloodVulnerability === 'high') {
      x += 0.2;
    } else if (profile.homeFloodVulnerability === 'low') {
      x -= 0.15;
    }
  }

  return clamp(x, 0.5, 1.2);
}

function computeAdaptiveCapacity(hazard: HazardId, profile: PersonalProfile): number {
  let a = 0.0;

  // Air conditioning / cooling
  if (hasAc(profile)) {
    a += hazard === 'heat' ? 0.22 : hazard === 'air' ? 0.04 : 0;
  } else if (profile.coolingAccess === 'limited' && hazard === 'heat') {
    a += 0.08;
  }

  // HEPA filtration
  if (hasHepa(profile) && hazard === 'air') {
    a += 0.22;
  }

  // Building insulation quality
  if (profile.insulationQuality === 'good') {
    a += hazard === 'heat' ? 0.1 : hazard === 'storm' ? 0.08 : hazard === 'air' ? 0.06 : 0;
  } else if (profile.insulationQuality === 'average') {
    a += hazard === 'heat' ? 0.04 : hazard === 'storm' ? 0.03 : hazard === 'air' ? 0.02 : 0;
  }

  // Ability to seal windows against smoke/dust/wind-driven rain
  if (profile.canSealWindows === true) {
    a += hazard === 'air' ? 0.12 : hazard === 'storm' ? 0.08 : hazard === 'heat' ? 0.03 : 0;
  }

  // Backup power (keeps cooling / HEPA / comms / sump pumps running)
  if (profile.hasBackupPower === true) {
    a += hazard === 'storm' ? 0.12 : hazard === 'heat' || hazard === 'flood' ? 0.08 : 0.06;
  }

  // Vehicle access (safe evacuation / cooling center transport)
  if (profile.hasVehicleAccess === true) {
    a += hazard === 'flood' ? 0.12 : hazard === 'storm' ? 0.08 : hazard === 'heat' ? 0.04 : 0;
  }

  return clamp(a, 0.0, 0.4);
}

/**
 * Computes additive indoor PM2.5 source delta (µg/m³) when solid-fuel heating
 * (`wood` or `coal`) is active indoors.
 *
 * - Baseline without HEPA: +22 µg/m³
 * - With HEPA purifier: reduced to +8 µg/m³
 * - Adjusted by `canSealWindows`:
 *   - `true`: +2 µg/m³ (tightly sealed envelope retains more indoor combustion smoke)
 *   - `false`: -2 µg/m³ (passive air exchange provides modest dilution, still >= 6 µg/m³)
 *   - `undefined`: 0 adjustment (exact +22 / +8 baseline)
 */
export function computeIndoorPm25Delta(profile: PersonalProfile | null | undefined): number {
  if (!profile) {
    return 0;
  }
  if (profile.heatingFuel !== 'wood' && profile.heatingFuel !== 'coal') {
    return 0;
  }

  const baseDelta = hasHepa(profile) ? 8 : 22;
  let windowAdjustment = 0;
  if (profile.canSealWindows === true) {
    windowAdjustment = 2;
  } else if (profile.canSealWindows === false) {
    windowAdjustment = -2;
  }

  return Math.max(4, baseDelta + windowAdjustment);
}

/**
 * Computes personal risk factors `{ V, X, A, indoorPm25DeltaUgM3 }` for a specific hazard.
 *
 * When `profile` is null or undefined (general population mode), returns neutral
 * `{ V: 1.0, X: 1.0, A: 0.0, indoorPm25DeltaUgM3: 0 }`.
 */
export function computePersonalFactors(
  hazard: HazardId,
  profile?: PersonalProfile | null,
): PersonalRiskFactors {
  if (!profile) {
    return { ...NEUTRAL_PERSONAL_FACTORS };
  }

  return {
    V: computeVulnerability(hazard, profile),
    X: computeExposure(hazard, profile),
    A: computeAdaptiveCapacity(hazard, profile),
    indoorPm25DeltaUgM3: hazard === 'air' ? computeIndoorPm25Delta(profile) : 0,
  };
}
