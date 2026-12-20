import { describe, expect, it } from 'vitest';
import {
  computeHeatIndexC,
  computeSaturationVaporPressureKpa,
  computeShadeWbgtC,
  computeStullWetBulbC,
  computeUtciC,
  computeUtciDetailed,
  computeVaporPressureKpa,
  estimateMeanRadiantTempC,
} from './thermal.js';

describe('thermal stress indices', () => {
  describe('Magnus-Tetens vapor pressure', () => {
    it('computes realistic saturation and partial vapor pressures in kPa', () => {
      // Standard saturation vapor pressure at 20°C is ~2.338 kPa; at 35°C is ~5.624 kPa
      expect(computeSaturationVaporPressureKpa(20)).toBeCloseTo(2.338, 2);
      expect(computeSaturationVaporPressureKpa(35)).toBeCloseTo(5.624, 1);
      expect(computeVaporPressureKpa(20, 50)).toBeCloseTo(1.169, 2);
    });
  });

  describe('Bröde et al. (2012) UTCI 6th-order polynomial', () => {
    it('matches UTCI reference environment definition (Ta=20°C, RH=50%, va=0.5 m/s, Tmrt=Ta => UTCI ≈ 20°C)', () => {
      const result = computeUtciDetailed(20, 50, 0.5, { meanRadiantTempC: 20 });
      expect(result.extrapolated).toBe(false);
      expect(result.clampedInputs).toEqual([]);
      expect(result.utciC).toBeCloseTo(20.0, 0);
      expect(Math.abs(result.utciC - 20.0)).toBeLessThan(0.5);
    });

    it('captures strong and extreme heat stress under high temperature, humidity, and solar load', () => {
      // Hot humid afternoon with strong solar radiation (Tmrt = 55°C)
      const veryStrong = computeUtciC(35, 60, 1.0, 55);
      expect(veryStrong).toBeGreaterThan(42);
      expect(veryStrong).toBeLessThan(48);

      // Extreme heatwave with high radiant load
      const extreme = computeUtciC(42, 45, 1.0, 62);
      expect(extreme).toBeGreaterThanOrEqual(46);
    });

    it('estimates Tmrt from shortwaveRadiationWm2 and falls back to tempC at night/missing', () => {
      expect(estimateMeanRadiantTempC(30, null, 2)).toBe(30);
      expect(estimateMeanRadiantTempC(30, 0, 2)).toBe(30);

      const sunnyTmrt = estimateMeanRadiantTempC(30, 800, 1.5);
      expect(sunnyTmrt).toBeGreaterThan(48);
      expect(sunnyTmrt).toBeLessThanOrEqual(65);

      const utciShade = computeUtciC(32, 50, 1.5);
      const utciSun = computeUtciC(32, 50, 1.5, null, 850);
      expect(utciSun).toBeGreaterThan(utciShade + 4);
    });

    it('clamps out-of-bounds inputs and sets extrapolated flag without polynomial divergence', () => {
      const outOfBounds = computeUtciDetailed(58, 110, 25, { meanRadiantTempC: 140 });
      expect(outOfBounds.extrapolated).toBe(true);
      expect(outOfBounds.clampedInputs).toContain('temperatureC');
      expect(outOfBounds.clampedInputs).toContain('relativeHumidityPct');
      expect(outOfBounds.clampedInputs).toContain('wind10mMs');
      expect(outOfBounds.clampedInputs).toContain('meanRadiantTempC');
      expect(Number.isFinite(outOfBounds.utciC)).toBe(true);
    });
  });

  describe('Stull (2011) wet-bulb and ISO 7243 shade WBGT', () => {
    it('matches Stull (2011) published benchmark (T=20°C, RH=50% => Tw ≈ 13.7°C)', () => {
      const tw = computeStullWetBulbC(20, 50);
      expect(tw).toBeCloseTo(13.7, 1);
    });

    it('computes shade WBGT as 0.7 * Tw + 0.3 * Ta', () => {
      const tw = computeStullWetBulbC(35, 70);
      const wbgt = computeShadeWbgtC(35, 70);
      expect(wbgt).toBeCloseTo(0.7 * tw + 0.3 * 35, 10);
      // 35°C / 70% RH is dangerous wet-bulb heat stress (> 31°C WBGT)
      expect(wbgt).toBeGreaterThan(31);
    });
  });

  describe('NWS Rothfusz Heat Index fallback', () => {
    it('uses Steadman screening below 80°F and Rothfusz regression above 80°F', () => {
      // Mild condition below 80°F
      const mild = computeHeatIndexC(22, 50);
      expect(mild).toBeGreaterThan(20);
      expect(mild).toBeLessThan(24);

      // 32.22°C (90°F) at 70% RH -> exact Rothfusz regression gives 105.9°F (~41.07°C)
      const hotHumid = computeHeatIndexC(32.222, 70);
      expect(hotHumid).toBeCloseTo(41.07, 1);

      // Dry desert low-RH (< 13%) adjustment stays slightly below dry-bulb
      const hotDry = computeHeatIndexC(38, 10);
      expect(hotDry).toBeLessThan(38);
      expect(hotDry).toBeGreaterThan(33);

      // Very humid 84°F (28.9°C), 90% RH triggers high-RH adjustment
      const muggy = computeHeatIndexC(28.9, 90);
      expect(muggy).toBeGreaterThan(34);
    });
  });
});
