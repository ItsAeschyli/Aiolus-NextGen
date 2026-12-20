import { describe, expect, it } from 'vitest';
import {
  applyProtectiveCap,
  applyWarningFloor,
  compressPersonalScore,
  computeCompoundBump,
  scoreToRiskLevel,
} from './index.js';

describe('scoreToRiskLevel', () => {
  it('maps boundary values to discrete 1-5 risk levels', () => {
    expect(scoreToRiskLevel(0)).toBe(1);
    expect(scoreToRiskLevel(19)).toBe(1);
    expect(scoreToRiskLevel(19.9)).toBe(1);
    expect(scoreToRiskLevel(20)).toBe(2);
    expect(scoreToRiskLevel(39)).toBe(2);
    expect(scoreToRiskLevel(40)).toBe(3);
    expect(scoreToRiskLevel(59)).toBe(3);
    expect(scoreToRiskLevel(60)).toBe(4);
    expect(scoreToRiskLevel(79)).toBe(4);
    expect(scoreToRiskLevel(80)).toBe(5);
    expect(scoreToRiskLevel(100)).toBe(5);
  });

  it('clamps out-of-bounds finite scores and rejects NaN/Infinity', () => {
    expect(scoreToRiskLevel(-10)).toBe(1);
    expect(scoreToRiskLevel(150)).toBe(5);
    expect(() => scoreToRiskLevel(Number.NaN)).toThrow(RangeError);
    expect(() => scoreToRiskLevel(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('compressPersonalScore', () => {
  it('is linear up to 80 and clamps negatives to 0', () => {
    expect(compressPersonalScore(-5)).toBe(0);
    expect(compressPersonalScore(0)).toBe(0);
    expect(compressPersonalScore(42.5)).toBe(42.5);
    expect(compressPersonalScore(80)).toBe(80);
  });

  it('applies smooth exponential compression above 80 approaching 100', () => {
    const at105 = compressPersonalScore(105);
    const expectedAt105 = 80 + 20 * (1 - Math.exp(-1));
    expect(at105).toBeCloseTo(expectedAt105, 10);
    expect(at105).toBeGreaterThan(80);
    expect(at105).toBeLessThan(100);

    const at130 = compressPersonalScore(130);
    expect(at130).toBeGreaterThan(at105);
    expect(at130).toBeLessThan(100);

    const extreme = compressPersonalScore(500);
    expect(extreme).toBeLessThanOrEqual(100);
  });

  it('rejects non-finite input', () => {
    expect(() => compressPersonalScore(Number.NaN)).toThrow(RangeError);
  });
});

describe('computeCompoundBump', () => {
  it('returns 0 when hazards are missing or at/below threshold 40', () => {
    expect(
      computeCompoundBump({ heat: null, flood: null, air: null, storm: null }),
    ).toBe(0);
    expect(
      computeCompoundBump({ heat: 40, flood: 40, air: 40, storm: 40 }),
    ).toBe(0);
    expect(
      computeCompoundBump({ heat: 90, flood: 90, air: 40, storm: null }),
    ).toBe(0);
  });

  it('computes pair bumps for heat+air (w=10), heat+storm (w=8), and flood+storm (w=10)', () => {
    // heat + air at 100 -> full weight 10
    expect(
      computeCompoundBump({ heat: 100, flood: 0, air: 100, storm: 0 }),
    ).toBeCloseTo(10, 6);

    // heat + storm at 100 -> full weight 8
    expect(
      computeCompoundBump({ heat: 100, flood: 0, air: 0, storm: 100 }),
    ).toBeCloseTo(8, 6);

    // flood + storm at 100 -> full weight 10
    expect(
      computeCompoundBump({ heat: 0, flood: 100, air: 0, storm: 100 }),
    ).toBeCloseTo(10, 6);

    // heat + air at 70 -> half way from 40 to 100 => 10 * 0.5 = 5
    expect(
      computeCompoundBump({ heat: 70, flood: null, air: 85, storm: null }),
    ).toBeCloseTo(5, 6);

    // Non-interacting pair (heat + flood only) produces 0 bump
    expect(
      computeCompoundBump({ heat: 95, flood: 95, air: 10, storm: 10 }),
    ).toBe(0);
  });

  it('caps total compound bump at 15 across multiple active pairs', () => {
    // heat+air (10) + heat+storm (8) + flood+storm (10) = 28 -> capped at 15
    expect(
      computeCompoundBump({ heat: 100, flood: 100, air: 100, storm: 100 }),
    ).toBe(15);

    // heat+air (10) + heat+storm (8) = 18 -> capped at 15
    expect(
      computeCompoundBump({ heat: 100, flood: 0, air: 100, storm: 100 }),
    ).toBe(15);
  });
});

describe('applyProtectiveCap', () => {
  it('prevents personal score from dropping more than 1 risk level below generalH', () => {
    // General Level 5 (80–100) -> Personal floor is Level 4 (60)
    expect(applyProtectiveCap(85, 30)).toBe(60);
    expect(scoreToRiskLevel(applyProtectiveCap(85, 30))).toBe(4);

    // General Level 4 (60–79) -> Personal floor is Level 3 (40)
    expect(applyProtectiveCap(65, 15)).toBe(40);
    expect(scoreToRiskLevel(applyProtectiveCap(65, 15))).toBe(3);

    // General Level 3 (40–59) -> Personal floor is Level 2 (20)
    expect(applyProtectiveCap(45, 5)).toBe(20);
    expect(scoreToRiskLevel(applyProtectiveCap(45, 5))).toBe(2);

    // General Level 2 (20–39) -> Personal floor is Level 1 (0)
    expect(applyProtectiveCap(25, 8)).toBe(8);

    // General Level 1 (0–19) -> Personal floor is Level 1 (0)
    expect(applyProtectiveCap(10, 4)).toBe(4);
  });

  it('preserves personal score when it is already within 1 level or higher than generalH', () => {
    expect(applyProtectiveCap(85, 72)).toBe(72);
    expect(applyProtectiveCap(65, 92)).toBe(92);
    expect(applyProtectiveCap(45, 45)).toBe(45);
  });
});

describe('applyWarningFloor', () => {
  it('raises scores below official warning severity floors', () => {
    expect(applyWarningFloor(10, 'yellow')).toBe(20);
    expect(applyWarningFloor(15, 'orange')).toBe(40);
    expect(applyWarningFloor(25, 'red')).toBe(60);
  });

  it('keeps scores already at or above the warning floor, or without warning', () => {
    expect(applyWarningFloor(35, 'yellow')).toBe(35);
    expect(applyWarningFloor(55, 'orange')).toBe(55);
    expect(applyWarningFloor(85, 'red')).toBe(85);
    expect(applyWarningFloor(12)).toBe(12);
    expect(applyWarningFloor(12, undefined)).toBe(12);
  });
});
