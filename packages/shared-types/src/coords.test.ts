import { describe, expect, it } from 'vitest';
import { DEFAULT_GRID_DEG, quantizeCoord } from './coords.js';

describe('quantizeCoord', () => {
  it('snaps coordinates to the default 0.015 degree grid (~1.5 km)', () => {
    // Ankara (Çankaya) approximate coordinates
    const result = quantizeCoord(39.92077, 32.85411);

    expect(result.gridDeg).toBe(DEFAULT_GRID_DEG);
    expect(result.lat).toBe(39.915);
    expect(result.lon).toBe(32.85);
    expect(result.cellId).toBe('39.9150,32.8500');
  });

  it('maps nearby points within the same grid cell to identical snapped coordinates', () => {
    const a = quantizeCoord(39.916, 32.851);
    const b = quantizeCoord(39.919, 32.854);

    expect(a.lat).toBe(b.lat);
    expect(a.lon).toBe(b.lon);
    expect(a.cellId).toBe(b.cellId);
  });

  it('handles negative coordinates and avoids -0', () => {
    const neg = quantizeCoord(-33.8688, -151.2093);
    expect(neg.lat).toBe(-33.87);
    expect(neg.lon).toBe(-151.215);

    const nearZero = quantizeCoord(-0.001, -0.001);
    expect(Object.is(nearZero.lat, -0)).toBe(false);
    expect(Object.is(nearZero.lon, -0)).toBe(false);
    expect(nearZero.lat).toBe(0);
    expect(nearZero.lon).toBe(0);
  });

  it('supports custom grid sizes', () => {
    const coarse = quantizeCoord(41.0082, 28.9784, 0.05);
    expect(coarse.lat).toBe(41);
    expect(coarse.lon).toBe(29);
    expect(coarse.gridDeg).toBe(0.05);
  });

  it('clamps boundary poles and antimeridian cleanly', () => {
    const northPole = quantizeCoord(89.999, 179.999, 0.015);
    expect(northPole.lat).toBeLessThanOrEqual(90);
    expect(northPole.lon).toBeLessThanOrEqual(180);

    const southPole = quantizeCoord(-89.999, -179.999, 0.015);
    expect(southPole.lat).toBeGreaterThanOrEqual(-90);
    expect(southPole.lon).toBeGreaterThanOrEqual(-180);
  });

  it('throws RangeError on out-of-range or non-finite inputs', () => {
    expect(() => quantizeCoord(91, 32)).toThrow(RangeError);
    expect(() => quantizeCoord(-91, 32)).toThrow(RangeError);
    expect(() => quantizeCoord(39, 181)).toThrow(RangeError);
    expect(() => quantizeCoord(39, -181)).toThrow(RangeError);
    expect(() => quantizeCoord(Number.NaN, 32)).toThrow(RangeError);
    expect(() => quantizeCoord(39, Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => quantizeCoord(39, 32, 0)).toThrow(RangeError);
    expect(() => quantizeCoord(39, 32, -0.015)).toThrow(RangeError);
  });
});
