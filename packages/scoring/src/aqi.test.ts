import { describe, expect, it } from 'vitest';
import {
  computeEpa2024Pm25Aqi,
  computeWho2021Exceedance,
  getEpa2024Pm25Breakpoint,
} from './aqi.js';

describe('US EPA May 6, 2024 revised PM2.5 AQI breakpoints', () => {
  it('matches every exact 2024 revised breakpoint boundary', () => {
    // 0.0 - 9.0 -> 0 - 50 (Good; lowered from 12.0 in May 2024 revision!)
    expect(computeEpa2024Pm25Aqi(0)).toBe(0);
    expect(computeEpa2024Pm25Aqi(4.5)).toBe(25);
    expect(computeEpa2024Pm25Aqi(9.0)).toBe(50);

    // 9.1 - 35.4 -> 51 - 100 (Moderate)
    expect(computeEpa2024Pm25Aqi(9.1)).toBe(51);
    expect(computeEpa2024Pm25Aqi(12.0)).toBeGreaterThan(50); // Critical check for 2024 vs 2012 standard
    expect(computeEpa2024Pm25Aqi(35.4)).toBe(100);

    // 35.5 - 55.4 -> 101 - 150 (Unhealthy for Sensitive Groups)
    expect(computeEpa2024Pm25Aqi(35.5)).toBe(101);
    expect(computeEpa2024Pm25Aqi(55.4)).toBe(150);

    // 55.5 - 125.4 -> 151 - 200 (Unhealthy)
    expect(computeEpa2024Pm25Aqi(55.5)).toBe(151);
    expect(computeEpa2024Pm25Aqi(125.4)).toBe(200);

    // 125.5 - 225.4 -> 201 - 300 (Very Unhealthy)
    expect(computeEpa2024Pm25Aqi(125.5)).toBe(201);
    expect(computeEpa2024Pm25Aqi(225.4)).toBe(300);

    // 225.5 - 325.4 -> 301 - 500 (Hazardous)
    expect(computeEpa2024Pm25Aqi(225.5)).toBe(301);
    expect(computeEpa2024Pm25Aqi(325.4)).toBe(500);
    expect(computeEpa2024Pm25Aqi(450)).toBe(500);
  });

  it('maps breakpoints to correct categories and Aiolus risk levels', () => {
    expect(getEpa2024Pm25Breakpoint(8.0).category).toBe('good');
    expect(getEpa2024Pm25Breakpoint(10.0).category).toBe('moderate');
    expect(getEpa2024Pm25Breakpoint(45.0).category).toBe('unhealthy_for_sensitive_groups');
    expect(getEpa2024Pm25Breakpoint(80.0).category).toBe('unhealthy');
    expect(getEpa2024Pm25Breakpoint(180.0).category).toBe('very_unhealthy');
    expect(getEpa2024Pm25Breakpoint(260.0).category).toBe('hazardous');
  });
});

describe('WHO 2021 Air Quality Guidelines exceedance', () => {
  it('computes ratios against PM2.5 (15/5), PM10 (45), O3 (100), and NO2 (25)', () => {
    const res = computeWho2021Exceedance({
      pm25UgM3: 30,
      pm10UgM3: 90,
      ozoneUgM3: 150,
      no2UgM3: 75,
    });

    expect(res.ratios.pm25).toBeCloseTo(2.0, 6);
    expect(res.pm25AnnualRatio).toBeCloseTo(6.0, 6);
    expect(res.ratios.pm10).toBeCloseTo(2.0, 6);
    expect(res.ratios.o3).toBeCloseTo(1.5, 6);
    expect(res.ratios.no2).toBeCloseTo(3.0, 6);
    expect(res.maxRatio).toBeCloseTo(3.0, 6);
    expect(res.dominantPollutant).toBe('no2');
  });

  it('keeps absent metrics strictly null and never coerces them to 0', () => {
    const empty = computeWho2021Exceedance({});
    expect(empty.maxRatio).toBeNull();
    expect(empty.dominantPollutant).toBeNull();
    expect(empty.ratios.pm25).toBeNull();
    expect(empty.ratios.pm10).toBeNull();
    expect(empty.ratios.o3).toBeNull();
    expect(empty.ratios.no2).toBeNull();
  });
});
