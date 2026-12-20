import { describe, expect, it } from 'vitest';
import type {
  HazardId,
  NormalizedHazardInput,
  OfficialWarning,
  PersonalProfile,
} from '@aiolus/shared-types';
import {
  EMERGENCY_DISCLAIMER,
  computeIndoorPm25Delta,
  computePersonalFactors,
  evaluateAllHazards,
  getHazardAdvice,
  scoreAir,
  scoreFlood,
  scoreHeat,
  scoreStorm,
} from './index.js';

function makeInput(
  hazard: HazardId,
  metrics: NormalizedHazardInput['metrics'],
  overrides: Partial<NormalizedHazardInput> = {},
): NormalizedHazardInput {
  return {
    hazard,
    horizon: overrides.horizon ?? 'now',
    observedAt: overrides.observedAt ?? '2026-07-15T12:00:00Z',
    sources: overrides.sources ?? ['open-meteo'],
    availability: overrides.availability ?? 'available',
    confidence: overrides.confidence ?? 'high',
    metrics,
  };
}

describe('Golden Fixture Tests — Heat Hazard', () => {
  it('scores Ankara/Adana heatwave with UTCI, tropical night, consecutive days, and ERA5 p99 anomaly', () => {
    const input = makeInput('heat', {
      temperatureC: 39,
      relativeHumidityPct: 45,
      sustainedWindKmh: 7.2, // 2 m/s
      shortwaveRadiationWm2: 850,
      minNightTemperatureC: 26,
      consecutiveHotDays: 5,
      climatologyPercentile: 99.2,
      uhiOffsetC: 1.5,
    });

    const result = scoreHeat(input, null, [], 'tr');
    expect(result.availability).toBe('available');
    expect(result.score).not.toBeNull();
    expect(result.score!).toBeGreaterThanOrEqual(80);
    expect(result.level).toBe(5);
    expect(result.climatologyBadge).toBe('p99');
    expect(result.drivers.some((d) => d.metric === 'minNightTemperatureC')).toBe(true);
    expect(result.drivers.some((d) => d.metric === 'consecutiveHotDays')).toBe(true);
    expect(result.drivers.some((d) => d.metric === 'climatologyPercentile')).toBe(true);
    expect(result.disclaimer).toBe(EMERGENCY_DISCLAIMER.tr);
  });

  it('elevates heat risk via ISO 7243 WBGT companion for outdoor workers/athletes', () => {
    const humidInput = makeInput('heat', {
      temperatureC: 33,
      relativeHumidityPct: 75,
      sustainedWindKmh: 14.4, // 4 m/s cools UTCI slightly while WBGT remains high
      shortwaveRadiationWm2: 0,
    });

    const general = scoreHeat(humidInput, null, [], 'en');
    const workerProfile: PersonalProfile = {
      ageBand: '18_64',
      outdoorWorkerOrAthlete: true,
      dailyOutdoorHours: 6,
    };
    const worker = scoreHeat(humidInput, workerProfile, [], 'en');

    expect(worker.score!).toBeGreaterThan(general.score!);
    expect(worker.advice!.some((a) => a.toLowerCase().includes('wbgt'))).toBe(true);
  });

  it('falls back to NWS Rothfusz Heat Index when wind speed is unavailable', () => {
    const noWindInput = makeInput('heat', {
      temperatureC: 36,
      relativeHumidityPct: 60,
    });

    const result = scoreHeat(noWindInput, null, [], 'en');
    expect(result.score).not.toBeNull();
    expect(result.score!).toBeGreaterThan(50);
    expect(result.missingInputs).toContain('sustainedWindKmh');
    expect(result.drivers.some((d) => d.metric === 'heatIndexC')).toBe(true);
  });
});

describe('Golden Fixture Tests — Flood Hazard', () => {
  it('scores MGM severe rainfall + saturated soil + GloFAS 5-year river return period with favorability caveat', () => {
    const input = makeInput('flood', {
      rain1hMm: 38,
      rain24hMm: 82,
      soilMoistureIndex: 0.78,
      riverReturnPeriodYears: 7.5,
      distanceToWaterM: 180,
      imperviousFraction: 0.75,
    });

    const result = scoreFlood(input, null, [], 'en');
    expect(result.availability).toBe('available');
    expect(result.score).not.toBeNull();
    expect(result.score!).toBeGreaterThanOrEqual(75);
    expect(result.level).toBeGreaterThanOrEqual(4);
    expect(result.caveats!.length).toBeGreaterThan(0);
    expect(result.caveats![0]!.toLowerCase()).toContain('favorability');
    expect(result.drivers.some((d) => d.metric === 'rain1hMm')).toBe(true);
    expect(result.drivers.some((d) => d.metric === 'riverReturnPeriodYears')).toBe(true);
  });

  it('scores GloFAS discharge-to-median ratio when return period is absent', () => {
    const input = makeInput('flood', {
      rain1hMm: 2,
      rain24hMm: 12,
      riverDischargeM3s: 450,
      riverDischargeMedianM3s: 75, // 6x median -> high fluvial risk
    });

    const result = scoreFlood(input, null, [], 'tr');
    expect(result.score!).toBeGreaterThanOrEqual(60);
    expect(result.drivers.some((d) => d.metric === 'riverDischargeRatio')).toBe(true);
  });
});

describe('Golden Fixture Tests — Air Quality & Indoor Solid-Fuel Additive Source', () => {
  it('applies additive indoor wood/coal PM2.5 BEFORE mapping to H_effective even when outdoor air is clean', () => {
    // Clean outdoor air: PM2.5 = 4 µg/m³ (EPA 2024 Good, AQI 22, Level 1)
    const cleanOutdoor = makeInput('air', {
      pm25UgM3: 4,
      pm25Mean24hUgM3: 4,
      pm10UgM3: 10,
      ozoneUgM3: 40,
      no2UgM3: 8,
    });

    const general = scoreAir(cleanOutdoor, null, [], 'en');
    expect(general.epaAqi).toBe(22);
    expect(general.level).toBe(1);
    expect(general.score!).toBeLessThan(20);

    // Wood stove user without HEPA: +22 µg/m³ -> effective PM2.5 = 26 µg/m³ (EPA 2024 Moderate, AQI 82, Level 2!)
    const woodStoveProfile: PersonalProfile = {
      ageBand: '18_64',
      heatingFuel: 'wood',
      hasHepaPurifier: false,
    };
    const woodStove = scoreAir(cleanOutdoor, woodStoveProfile, [], 'en');
    expect(computeIndoorPm25Delta(woodStoveProfile)).toBe(22);
    expect(woodStove.score!).toBeGreaterThan(general.score! + 15);
    expect(woodStove.level).toBeGreaterThanOrEqual(2);
    expect(woodStove.drivers.some((d) => d.metric === 'indoorPm25DeltaUgM3')).toBe(true);
    expect(woodStove.advice!.some((a) => a.toLowerCase().includes('wood/coal'))).toBe(true);

    // Same stove user WITH HEPA purifier: reduced to +8 µg/m³ and higher adaptive capacity
    const woodWithHepa: PersonalProfile = {
      ageBand: '18_64',
      heatingFuel: 'coal',
      hasHepaPurifier: true,
    };
    expect(computeIndoorPm25Delta(woodWithHepa)).toBe(8);
    const hepaResult = scoreAir(cleanOutdoor, woodWithHepa, [], 'en');
    expect(hepaResult.score!).toBeLessThan(woodStove.score!);
    expect(hepaResult.score!).toBeGreaterThan(general.score!);
  });

  it('captures EPA 2024 breakpoints, WHO 2021 ratio, and FIRMS wildfire smoke proximity', () => {
    const smoky = makeInput('air', {
      pm25UgM3: 65, // EPA 2024 Unhealthy (> 55.5)
      pm10UgM3: 110,
      ozoneUgM3: 120,
      no2UgM3: 30,
      firmsHotspots50km: 4,
      aod550: 0.8,
      distanceToMajorRoadM: 80,
    });

    const result = scoreAir(smoky, null, [], 'tr');
    expect(result.epaAqi).toBeGreaterThanOrEqual(151);
    expect(result.whoRatio).toBeCloseTo(65 / 15, 1);
    expect(result.level).toBeGreaterThanOrEqual(4);
    expect(result.drivers.some((d) => d.metric === 'firmsHotspots50km')).toBe(true);
  });
});

describe('Golden Fixture Tests — Storm / Tornado Supportive Environment', () => {
  it('amplifies high CAPE with 0-6 km bulk shear + hail proxy, dampens with strong CIN, and ALWAYS includes supportive-environment caveat', () => {
    const supercellEnv = makeInput('storm', {
      windGustKmh: 65,
      capeJKg: 2600,
      liftedIndexC: -7,
      bulkShear06Ms: 22,
      freezingLevelHeightM: 3100,
      cinJKg: -15,
    });

    const uncapped = scoreStorm(supercellEnv, null, [], 'en');
    expect(uncapped.score!).toBeGreaterThanOrEqual(75);
    expect(uncapped.level).toBeGreaterThanOrEqual(4);
    expect(uncapped.drivers.some((d) => d.metric === 'bulkShear06Ms')).toBe(true);
    expect(uncapped.drivers.some((d) => d.metric === 'freezingLevelHeightM')).toBe(true);
    expect(uncapped.caveats!.some((c) => c.toLowerCase().includes('supportive environment'))).toBe(true);

    // Same environment with strong capping inversion (CIN = -220 J/kg)
    const cappedEnv = makeInput('storm', {
      ...supercellEnv.metrics,
      cinJKg: -220,
    });
    const capped = scoreStorm(cappedEnv, null, [], 'en');
    expect(capped.score!).toBeLessThan(uncapped.score! - 15);
    expect(capped.drivers.some((d) => d.metric === 'cinJKg')).toBe(true);
    expect(capped.caveats!.some((c) => c.toLowerCase().includes('supportive environment'))).toBe(true);
  });

  it('includes Turkish supportive-environment caveat even on calm days', () => {
    const calm = makeInput('storm', { windGustKmh: 15, capeJKg: 50, liftedIndexC: 4 });
    const res = scoreStorm(calm, null, [], 'tr');
    expect(res.level).toBe(1);
    expect(res.caveats!.some((c) => c.includes('destekleyici ortam'))).toBe(true);
  });
});

describe('Missing-Data Honesty, Advice & Overall Aggregation', () => {
  it('never coerces missing primary metrics or unavailable_at_horizon to 0', () => {
    const air7d = makeInput(
      'air',
      { pm25UgM3: null, pm10UgM3: null },
      { horizon: '+7d', availability: 'unavailable_at_horizon', confidence: null },
    );
    const res7d = scoreAir(air7d, null, [], 'tr');
    expect(res7d.score).toBeNull();
    expect(res7d.level).toBeNull();
    expect(res7d.availability).toBe('unavailable_at_horizon');

    const emptyAvailableHeat = makeInput('heat', {});
    const resEmpty = scoreHeat(emptyAvailableHeat, null, [], 'en');
    expect(resEmpty.score).toBeNull();
    expect(resEmpty.level).toBeNull();
    expect(resEmpty.availability).toBe('unavailable');
  });

  it('widens uncertaintyBand and lowers confidence when secondary metrics are missing', () => {
    const fullHeat = makeInput('heat', {
      temperatureC: 34,
      relativeHumidityPct: 50,
      sustainedWindKmh: 10,
      shortwaveRadiationWm2: 700,
      minNightTemperatureC: 22,
      climatologyPercentile: 92,
    });
    const partialHeat = makeInput('heat', {
      temperatureC: 34,
      relativeHumidityPct: 50,
    });

    const fullRes = scoreHeat(fullHeat, null, [], 'en');
    const partialRes = scoreHeat(partialHeat, null, [], 'en');
    expect(partialRes.missingInputs!.length).toBeGreaterThan(fullRes.missingInputs!.length);
    expect(partialRes.uncertaintyBand!).toBeGreaterThan(fullRes.uncertaintyBand!);
    expect(partialRes.confidence).not.toBe('high');
  });

  it('returns neutral personal factors when profile is null or undefined', () => {
    expect(computePersonalFactors('heat', null)).toEqual({
      V: 1.0,
      X: 1.0,
      A: 0.0,
      indoorPm25DeltaUgM3: 0,
    });
    expect(computePersonalFactors('air', undefined)).toEqual({
      V: 1.0,
      X: 1.0,
      A: 0.0,
      indoorPm25DeltaUgM3: 0,
    });
  });

  it('evaluates all hazards with compound bump, warning floors, and TR/EN 112 disclaimers', () => {
    const warning: OfficialWarning = {
      id: 'mgm-1',
      source: 'MGM',
      severity: 'red',
      hazards: ['storm'],
      title: 'Kuvvetli Fırtına Uyarısı',
      effectiveFrom: '2026-07-15T10:00:00Z',
      expiresAt: '2026-07-15T20:00:00Z',
    };

    const overall = evaluateAllHazards(
      {
        heat: makeInput('heat', { temperatureC: 38, relativeHumidityPct: 50, sustainedWindKmh: 8, shortwaveRadiationWm2: 700 }),
        flood: makeInput('flood', { rain1hMm: 0, rain24hMm: 0 }),
        air: makeInput('air', { pm25UgM3: 65, pm10UgM3: 90, ozoneUgM3: 80, no2UgM3: 20 }),
        storm: makeInput('storm', { windGustKmh: 20, capeJKg: 100 }),
      },
      { warnings: [warning], warningState: 'active', language: 'tr' },
    );

    // Red storm warning raises calm storm score to >= 60
    expect(overall.hazards.storm.score!).toBeGreaterThanOrEqual(60);
    expect(overall.hazards.storm.warningFloorApplied).toBe('red');

    // Heat + Air + Storm all > 40 -> compound bump > 0
    expect(overall.compoundBump).toBeGreaterThan(0);
    expect(overall.compoundPairs!.length).toBeGreaterThan(0);
    expect(overall.overallScore!).toBeGreaterThanOrEqual(
      Math.max(
        overall.hazards.heat.score!,
        overall.hazards.flood.score!,
        overall.hazards.air.score!,
        overall.hazards.storm.score!,
      ),
    );
    expect(overall.disclaimer).toBe(EMERGENCY_DISCLAIMER.tr);

    // Advice TR & EN always include exact 112 disclaimer
    const adviceTr = getHazardAdvice('heat', 4, null, 'tr');
    const adviceEn = getHazardAdvice('heat', 4, null, 'en');
    expect(adviceTr.disclaimer).toBe(EMERGENCY_DISCLAIMER.tr);
    expect(adviceEn.disclaimer).toBe(EMERGENCY_DISCLAIMER.en);
    expect(adviceTr.items.length).toBeGreaterThan(0);
    expect(adviceEn.items.length).toBeGreaterThan(0);
  });

  it('returns null overallScore when all 4 hazards are unavailable', () => {
    const overall = evaluateAllHazards({
      heat: makeInput('heat', {}, { availability: 'unavailable' }),
      flood: makeInput('flood', {}, { availability: 'unavailable' }),
      air: makeInput('air', {}, { availability: 'unavailable_at_horizon' }),
      storm: makeInput('storm', {}, { availability: 'unavailable' }),
    });

    expect(overall.overallScore).toBeNull();
    expect(overall.overallLevel).toBeNull();
    expect(overall.dominantHazard).toBeNull();
    expect(overall.compoundBump).toBe(0);
  });
});
