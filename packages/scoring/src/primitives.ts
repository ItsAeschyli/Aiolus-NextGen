/**
 * Core deterministic M1 scoring primitives (extracted to avoid circular imports).
 *
 * Re-exported from `index.ts` to preserve 100% backward compatibility with M1 exports.
 */

import type { HazardId, RiskLevel, WarningSeverity } from '@aiolus/shared-types';

export const COMPOUND_THRESHOLD = 40;
export const COMPOUND_BUMP_CAP = 15;

export const COMPOUND_PAIRS: ReadonlyArray<{
  readonly first: HazardId;
  readonly second: HazardId;
  readonly weight: number;
}> = [
  { first: 'heat', second: 'air', weight: 10 },
  { first: 'heat', second: 'storm', weight: 8 },
  { first: 'flood', second: 'storm', weight: 10 },
];

export const WARNING_FLOOR_SCORES: Readonly<Record<WarningSeverity, number>> = {
  yellow: 20,
  orange: 40,
  red: 60,
};

function assertFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number, received ${value}`);
  }
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, value));
}

/**
 * Maps a 0–100 hazard score to a discrete 1–5 risk level:
 *   0–19   -> 1 (Low)
 *   20–39  -> 2 (Moderate)
 *   40–59  -> 3 (Elevated)
 *   60–79  -> 4 (High)
 *   80–100 -> 5 (Extreme)
 */
export function scoreToRiskLevel(score: number): RiskLevel {
  assertFinite(score, 'score');
  const clamped = clampScore(score);
  if (clamped < 20) return 1;
  if (clamped < 40) return 2;
  if (clamped < 60) return 3;
  if (clamped < 80) return 4;
  return 5;
}

/**
 * Compresses an unbounded personal raw score onto [0, 100].
 * - Linear identity on [0, 80]
 * - Smooth exponential saturation above 80: 80 + 20 * (1 - exp(-(raw - 80) / 25))
 */
export function compressPersonalScore(raw: number): number {
  assertFinite(raw, 'raw');
  if (raw <= 0) return 0;
  if (raw <= 80) return raw;
  const compressed = 80 + 20 * (1 - Math.exp(-(raw - 80) / 25));
  return Math.min(100, compressed);
}

/**
 * Computes an additive compound-hazard bump when interacting hazards are both
 * above the elevated threshold (> 40).
 */
export function computeCompoundBump(scores: Record<HazardId, number | null>): number {
  let total = 0;

  for (const { first, second, weight } of COMPOUND_PAIRS) {
    const a = scores[first];
    const b = scores[second];

    if (a === null || b === null) {
      continue;
    }

    assertFinite(a, `scores.${first}`);
    assertFinite(b, `scores.${second}`);

    const clampedA = clampScore(a);
    const clampedB = clampScore(b);

    if (clampedA > COMPOUND_THRESHOLD && clampedB > COMPOUND_THRESHOLD) {
      const intensity =
        (Math.min(clampedA, clampedB) - COMPOUND_THRESHOLD) / (100 - COMPOUND_THRESHOLD);
      total += weight * intensity;
    }
  }

  return Math.min(COMPOUND_BUMP_CAP, total);
}

/**
 * Returns the active interacting compound pairs where both hazards strictly exceed 40.
 */
export function getActiveCompoundPairs(
  scores: Record<HazardId, number | null>,
): Array<[HazardId, HazardId]> {
  const pairs: Array<[HazardId, HazardId]> = [];
  for (const { first, second } of COMPOUND_PAIRS) {
    const a = scores[first];
    const b = scores[second];
    if (a === null || b === null) continue;
    assertFinite(a, `scores.${first}`);
    assertFinite(b, `scores.${second}`);
    if (clampScore(a) > COMPOUND_THRESHOLD && clampScore(b) > COMPOUND_THRESHOLD) {
      pairs.push([first, second]);
    }
  }
  return pairs;
}

/**
 * Enforces the safety invariant that personal protective adjustments (such as
 * air conditioning or staying indoors) can reduce personal risk by at most
 * 1 risk level below the general environmental hazard level.
 */
export function applyProtectiveCap(generalH: number, personalR: number): number {
  assertFinite(generalH, 'generalH');
  assertFinite(personalR, 'personalR');

  const clampedGeneral = clampScore(generalH);
  const clampedPersonal = clampScore(personalR);

  const generalLevel = scoreToRiskLevel(clampedGeneral);
  const minAllowedLevel = Math.max(1, generalLevel - 1);
  const minAllowedScore = (minAllowedLevel - 1) * 20;

  return Math.max(clampedPersonal, minAllowedScore);
}

/**
 * Applies an official meteorological / civil-defense warning floor so active
 * warnings are never visually under-reported:
 * - yellow -> >= 20 (Level 2+)
 * - orange -> >= 40 (Level 3+)
 * - red    -> >= 60 (Level 4+)
 */
export function applyWarningFloor(score: number, severity?: WarningSeverity): number {
  assertFinite(score, 'score');
  const clamped = clampScore(score);
  if (!severity) {
    return clamped;
  }
  return Math.max(clamped, WARNING_FLOOR_SCORES[severity]);
}
