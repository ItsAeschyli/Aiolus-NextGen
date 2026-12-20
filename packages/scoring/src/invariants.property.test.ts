import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type {
  AgeBand,
  ChronicCondition,
  CommuteMode,
  ConfidenceLevel,
  DwellingType,
  FloorLevel,
  HazardId,
  HeatingFuel,
  Horizon,
  InsulationQuality,
  LanguageCode,
  NormalizedHazardInput,
  OfficialWarning,
  PersonalProfile,
  RiskLevel,
  WarningSeverity,
} from '@aiolus/shared-types';
import {
  EMERGENCY_DISCLAIMER,
  WARNING_FLOOR_SCORES,
  applyProtectiveCap,
  applyWarningFloor,
  compressPersonalScore,
  computeCompoundBump,
  computeEpa2024Pm25Aqi,
  computePersonalFactors,
  evaluateAllHazards,
  getHazardAdvice,
  scoreAir,
  scoreFlood,
  scoreHeat,
  scoreStorm,
  scoreToRiskLevel,
} from './index.js';

const NUM_RUNS = 250;

const arbHazardId = fc.constantFrom<HazardId>('heat', 'flood', 'air', 'storm');
const arbSeverity = fc.constantFrom<WarningSeverity>('yellow', 'orange', 'red');
const arbLanguage = fc.constantFrom<LanguageCode>('tr', 'en');
const arbRiskLevel = fc.constantFrom<RiskLevel>(1, 2, 3, 4, 5);
const arbHorizon = fc.constantFrom<Horizon>('now', '+6h', '+24h', '+72h', '+7d');
const arbConfidence = fc.constantFrom<ConfidenceLevel>('high', 'medium', 'low');

const arbProfile: fc.Arbitrary<PersonalProfile> = fc.record(
  {
    ageBand: fc.constantFrom<AgeBand>('under_5', '5_17', '18_64', '65_74', '75_plus'),
    pregnancy: fc.boolean(),
    chronicConditions: fc.subarray<ChronicCondition>([
      'asthma',
      'copd',
      'cardiovascular',
      'diabetes',
      'kidney',
      'neurological',
    ]),
    thermoregulationMedication: fc.boolean(),
    mobilityLimit: fc.boolean(),
    outdoorWorkerOrAthlete: fc.boolean(),
    householdVulnerableCount: fc.integer({ min: 0, max: 5 }),
    dwellingType: fc.constantFrom<DwellingType>('apartment', 'detached', 'basement', 'mobile', 'informal'),
    floorLevel: fc.constantFrom<FloorLevel>('basement', 'ground', 'mid', 'top'),
    distanceToWaterM: fc.option(fc.double({ min: 0, max: 5000, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    hasAirConditioning: fc.boolean(),
    insulationQuality: fc.constantFrom<InsulationQuality>('poor', 'average', 'good'),
    canSealWindows: fc.boolean(),
    hasHepaPurifier: fc.boolean(),
    heatingFuel: fc.constantFrom<HeatingFuel>('electric', 'natural_gas', 'district', 'wood', 'coal', 'none'),
    hasVehicleAccess: fc.boolean(),
    hasBackupPower: fc.boolean(),
    dailyOutdoorHours: fc.double({ min: 0, max: 14, noNaN: true, noDefaultInfinity: true }),
    commuteMode: fc.constantFrom<CommuteMode>('walk', 'bike', 'public_transit', 'car', 'remote'),
  },
  { requiredKeys: [] },
);

const MAX_PROTECTIVE_PROFILE: PersonalProfile = {
  ageBand: '18_64',
  pregnancy: false,
  chronicConditions: [],
  thermoregulationMedication: false,
  mobilityLimit: false,
  outdoorWorkerOrAthlete: false,
  householdVulnerableCount: 0,
  dwellingType: 'apartment',
  floorLevel: 'mid',
  distanceToWaterM: 4000,
  hasAirConditioning: true,
  insulationQuality: 'good',
  canSealWindows: true,
  hasHepaPurifier: true,
  heatingFuel: 'electric',
  hasVehicleAccess: true,
  hasBackupPower: true,
  dailyOutdoorHours: 0,
  commuteMode: 'remote',
};

const arbHeatInput: fc.Arbitrary<NormalizedHazardInput> = fc.record({
  hazard: fc.constant('heat' as const),
  horizon: arbHorizon,
  observedAt: fc.constant('2026-07-20T12:00:00Z'),
  sources: fc.constant(['open-meteo']),
  availability: fc.constant('available' as const),
  confidence: arbConfidence,
  metrics: fc.record({
    temperatureC: fc.double({ min: -20, max: 55, noNaN: true, noDefaultInfinity: true }),
    relativeHumidityPct: fc.option(fc.double({ min: 5, max: 100, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    sustainedWindKmh: fc.option(fc.double({ min: 0, max: 90, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    shortwaveRadiationWm2: fc.option(
      fc.double({ min: 0, max: 1100, noNaN: true, noDefaultInfinity: true }),
      { nil: null },
    ),
    minNightTemperatureC: fc.option(
      fc.double({ min: -10, max: 35, noNaN: true, noDefaultInfinity: true }),
      { nil: null },
    ),
    consecutiveHotDays: fc.option(fc.integer({ min: 0, max: 14 }), { nil: null }),
    climatologyPercentile: fc.option(
      fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
      { nil: null },
    ),
    uhiOffsetC: fc.option(fc.double({ min: 0, max: 5, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
  }),
});

const arbFloodInput: fc.Arbitrary<NormalizedHazardInput> = fc.record({
  hazard: fc.constant('flood' as const),
  horizon: arbHorizon,
  observedAt: fc.constant('2026-07-20T12:00:00Z'),
  sources: fc.constant(['open-meteo']),
  availability: fc.constant('available' as const),
  confidence: arbConfidence,
  metrics: fc.record({
    rain1hMm: fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
    rain3hMm: fc.option(fc.double({ min: 0, max: 160, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    rain24hMm: fc.option(fc.double({ min: 0, max: 200, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    rain72hMm: fc.option(fc.double({ min: 0, max: 320, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    soilMoistureIndex: fc.option(fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    riverReturnPeriodYears: fc.option(
      fc.double({ min: 0, max: 50, noNaN: true, noDefaultInfinity: true }),
      { nil: null },
    ),
    distanceToWaterM: fc.option(
      fc.double({ min: 0, max: 3000, noNaN: true, noDefaultInfinity: true }),
      { nil: null },
    ),
    imperviousFraction: fc.option(fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    slopePct: fc.option(fc.double({ min: 0, max: 40, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
  }),
});

const arbAirInput: fc.Arbitrary<NormalizedHazardInput> = fc.record({
  hazard: fc.constant('air' as const),
  horizon: arbHorizon,
  observedAt: fc.constant('2026-07-20T12:00:00Z'),
  sources: fc.constant(['open-meteo-aq']),
  availability: fc.constant('available' as const),
  confidence: arbConfidence,
  metrics: fc.record({
    pm25UgM3: fc.double({ min: 0, max: 400, noNaN: true, noDefaultInfinity: true }),
    pm25Mean24hUgM3: fc.option(fc.double({ min: 0, max: 400, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    pm10UgM3: fc.option(fc.double({ min: 0, max: 500, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    ozoneUgM3: fc.option(fc.double({ min: 0, max: 350, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    no2UgM3: fc.option(fc.double({ min: 0, max: 250, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    firmsHotspots50km: fc.option(fc.integer({ min: 0, max: 20 }), { nil: null }),
    aod550: fc.option(fc.double({ min: 0, max: 2.5, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    distanceToMajorRoadM: fc.option(
      fc.double({ min: 0, max: 1000, noNaN: true, noDefaultInfinity: true }),
      { nil: null },
    ),
  }),
});

const arbStormInput: fc.Arbitrary<NormalizedHazardInput> = fc.record({
  hazard: fc.constant('storm' as const),
  horizon: arbHorizon,
  observedAt: fc.constant('2026-07-20T12:00:00Z'),
  sources: fc.constant(['open-meteo']),
  availability: fc.constant('available' as const),
  confidence: arbConfidence,
  metrics: fc.record({
    windGustKmh: fc.double({ min: 0, max: 180, noNaN: true, noDefaultInfinity: true }),
    capeJKg: fc.option(fc.double({ min: 0, max: 5500, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    liftedIndexC: fc.option(fc.double({ min: -14, max: 10, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    cinJKg: fc.option(fc.double({ min: -300, max: 0, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    bulkShear06Ms: fc.option(fc.double({ min: 0, max: 40, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
    freezingLevelHeightM: fc.option(
      fc.double({ min: 500, max: 6000, noNaN: true, noDefaultInfinity: true }),
      { nil: null },
    ),
    lightningDensity: fc.option(fc.double({ min: 0, max: 15, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
  }),
});

const arbWarning: fc.Arbitrary<OfficialWarning> = fc.record({
  id: fc.string({ minLength: 1, maxLength: 8 }),
  source: fc.constantFrom('MGM', 'Meteoalarm', 'NWS', 'GDACS'),
  severity: arbSeverity,
  hazards: fc.subarray<HazardId>(['heat', 'flood', 'air', 'storm'], { minLength: 1 }),
  title: fc.constant('Official Alert'),
  effectiveFrom: fc.constant('2026-07-20T00:00:00Z'),
  expiresAt: fc.constant('2026-07-21T00:00:00Z'),
});

describe('Property-Based Safety Invariants (fast-check >= 200 runs)', () => {
  it('Invariant 1: Protective factors (X < 1, A > 0) lower personal risk by AT MOST ONE level below general R', () => {
    fc.assert(
      fc.property(
        arbHeatInput,
        arbFloodInput,
        arbAirInput,
        arbStormInput,
        fc.oneof(arbProfile, fc.constant(MAX_PROTECTIVE_PROFILE)),
        fc.array(arbWarning, { maxLength: 3 }),
        (heat, flood, air, storm, profile, warnings) => {
          const results = [
            scoreHeat(heat, profile, warnings, 'tr'),
            scoreFlood(flood, profile, warnings, 'tr'),
            scoreAir(air, profile, warnings, 'tr'),
            scoreStorm(storm, profile, warnings, 'tr'),
          ];

          for (const res of results) {
            expect(res.score).not.toBeNull();
            expect(res.generalScore).not.toBeNull();
            const personalLevel = scoreToRiskLevel(res.score!);
            const generalLevel = scoreToRiskLevel(res.generalScore!);
            expect(personalLevel).toBeGreaterThanOrEqual(Math.max(1, generalLevel - 1));
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('Invariant 2: Active official warnings ALWAYS enforce minimum level floors (yellow>=20, orange>=40, red>=60)', () => {
    fc.assert(
      fc.property(
        arbHeatInput,
        arbFloodInput,
        arbAirInput,
        arbStormInput,
        fc.option(arbProfile, { nil: null }),
        fc.array(arbWarning, { minLength: 1, maxLength: 4 }),
        (heat, flood, air, storm, profile, warnings) => {
          const overall = evaluateAllHazards(
            { heat, flood, air, storm },
            { profile, warnings, warningState: 'active' },
          );

          for (const warning of warnings) {
            const floor = WARNING_FLOOR_SCORES[warning.severity];
            for (const h of warning.hazards) {
              const hScore = overall.hazards[h].score;
              expect(hScore).not.toBeNull();
              expect(hScore!).toBeGreaterThanOrEqual(floor);
            }
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('Invariant 3: Missing inputs NEVER coerce to 0, and dropping secondary metrics widens uncertaintyBand', () => {
    fc.assert(
      fc.property(
        arbHazardId,
        arbHorizon,
        fc.constantFrom(
          'unavailable' as const,
          'unavailable_at_horizon' as const,
          'unavailable_outside_tier1' as const,
        ),
        fc.option(arbProfile, { nil: null }),
        (hazard, horizon, availability, profile) => {
          const unavailableInput: NormalizedHazardInput = {
            hazard,
            horizon,
            observedAt: null,
            sources: [],
            availability,
            confidence: null,
            metrics: {},
          };
          const scorers = { heat: scoreHeat, flood: scoreFlood, air: scoreAir, storm: scoreStorm };
          const res = scorers[hazard](unavailableInput, profile, [], 'tr');
          expect(res.score).toBeNull();
          expect(res.level).toBeNull();
          expect(res.availability).toBe(availability);

          // Even if availability says 'available', completely empty metrics must return null (not 0!)
          const emptyMetricsRes = scorers[hazard](
            { ...unavailableInput, availability: 'available' },
            profile,
            [],
            'tr',
          );
          expect(emptyMetricsRes.score).toBeNull();
          expect(emptyMetricsRes.level).toBeNull();
          expect(emptyMetricsRes.availability).toBe('unavailable');
        },
      ),
      { numRuns: NUM_RUNS },
    );

    // Dropping secondary metrics from an available Heat input never narrows uncertaintyBand
    fc.assert(
      fc.property(
        fc.double({ min: 15, max: 45, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 20, max: 85, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 2, max: 30, noNaN: true, noDefaultInfinity: true }),
        arbHorizon,
        (tempC, rhPct, windKmh, horizon) => {
          const full: NormalizedHazardInput = {
            hazard: 'heat',
            horizon,
            observedAt: '2026-07-20T12:00:00Z',
            sources: ['open-meteo'],
            availability: 'available',
            confidence: 'high',
            metrics: {
              temperatureC: tempC,
              relativeHumidityPct: rhPct,
              sustainedWindKmh: windKmh,
              shortwaveRadiationWm2: 500,
              minNightTemperatureC: 21,
              climatologyPercentile: 85,
            },
          };
          const partial: NormalizedHazardInput = {
            ...full,
            metrics: {
              temperatureC: tempC,
              relativeHumidityPct: rhPct,
            },
          };
          const fullRes = scoreHeat(full);
          const partialRes = scoreHeat(partial);
          expect(partialRes.missingInputs!.length).toBeGreaterThan(fullRes.missingInputs!.length);
          expect(partialRes.uncertaintyBand!).toBeGreaterThanOrEqual(fullRes.uncertaintyBand!);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('Invariant 4: Overall score is bounded in [0, 100], equals min(100, max(R_h) + compoundBump), and >= max(R_h)', () => {
    fc.assert(
      fc.property(
        arbHeatInput,
        arbFloodInput,
        arbAirInput,
        arbStormInput,
        fc.option(arbProfile, { nil: null }),
        fc.array(arbWarning, { maxLength: 3 }),
        fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }),
        (heat, flood, air, storm, profile, warnings, availMask) => {
          const toggle = (inp: NormalizedHazardInput, isAvail: boolean): NormalizedHazardInput =>
            isAvail ? inp : { ...inp, availability: 'unavailable', metrics: {} };

          const overall = evaluateAllHazards(
            {
              heat: toggle(heat, availMask[0]!),
              flood: toggle(flood, availMask[1]!),
              air: toggle(air, availMask[2]!),
              storm: toggle(storm, availMask[3]!),
            },
            { profile, warnings },
          );

          const nonNullScores = (['heat', 'flood', 'air', 'storm'] as const)
            .map((h) => overall.hazards[h].score)
            .filter((s): s is number => s !== null);

          for (const s of nonNullScores) {
            expect(Number.isFinite(s)).toBe(true);
            expect(s).toBeGreaterThanOrEqual(0);
            expect(s).toBeLessThanOrEqual(100);
          }

          if (nonNullScores.length === 0) {
            expect(overall.overallScore).toBeNull();
            expect(overall.overallLevel).toBeNull();
            expect(overall.dominantHazard).toBeNull();
            expect(overall.compoundBump).toBe(0);
          } else {
            const maxH = Math.max(...nonNullScores);
            expect(overall.overallScore).not.toBeNull();
            expect(overall.overallScore!).toBeGreaterThanOrEqual(maxH);
            expect(overall.overallScore!).toBeLessThanOrEqual(100);
            expect(overall.compoundBump).toBeGreaterThanOrEqual(0);
            expect(overall.compoundBump).toBeLessThanOrEqual(15);

            const expected = Math.round(Math.min(100, maxH + overall.compoundBump) * 10) / 10;
            expect(overall.overallScore!).toBeCloseTo(expected, 6);
            expect(overall.overallLevel).toBe(scoreToRiskLevel(overall.overallScore!));
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('Monotonicity in V (vulnerability) and X (exposure) and [0, 100] bounds', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 1.0, max: 2.0, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 1.0, max: 2.0, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.5, max: 1.2, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.5, max: 1.2, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.0, max: 0.4, noNaN: true, noDefaultInfinity: true }),
        fc.option(arbSeverity, { nil: undefined }),
        (generalH, v1, v2, x1, x2, a, severity) => {
          const [vLow, vHigh] = v1 <= v2 ? [v1, v2] : [v2, v1];
          const [xLow, xHigh] = x1 <= x2 ? [x1, x2] : [x2, x1];

          const evalPipeline = (v: number, x: number) =>
            applyWarningFloor(
              applyProtectiveCap(generalH, compressPersonalScore(generalH * v * x * (1 - a))),
              severity,
            );

          expect(evalPipeline(vHigh, xLow)).toBeGreaterThanOrEqual(evalPipeline(vLow, xLow) - 1e-12);
          expect(evalPipeline(vLow, xHigh)).toBeGreaterThanOrEqual(evalPipeline(vLow, xLow) - 1e-12);

          const r = evalPipeline(vHigh, xHigh);
          expect(r).toBeGreaterThanOrEqual(0);
          expect(r).toBeLessThanOrEqual(100);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('Personal factor bounds: V ∈ [1.0, 2.0], X ∈ [0.5, 1.2], A ∈ [0.0, 0.4], indoorPm25Delta >= 0', () => {
    fc.assert(
      fc.property(arbHazardId, arbProfile, (hazard, profile) => {
        const f = computePersonalFactors(hazard, profile);
        expect(f.V).toBeGreaterThanOrEqual(1.0);
        expect(f.V).toBeLessThanOrEqual(2.0);
        expect(f.X).toBeGreaterThanOrEqual(0.5);
        expect(f.X).toBeLessThanOrEqual(1.2);
        expect(f.A).toBeGreaterThanOrEqual(0.0);
        expect(f.A).toBeLessThanOrEqual(0.4);
        expect(f.indoorPm25DeltaUgM3).toBeGreaterThanOrEqual(0);
        if (hazard !== 'air') {
          expect(f.indoorPm25DeltaUgM3).toBe(0);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('EPA 2024 PM2.5 AQI is monotonically non-decreasing and bounded in [0, 500]', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 500, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 500, noNaN: true, noDefaultInfinity: true }),
        (c1, c2) => {
          const [low, high] = c1 <= c2 ? [c1, c2] : [c2, c1];
          const aqiLow = computeEpa2024Pm25Aqi(low);
          const aqiHigh = computeEpa2024Pm25Aqi(high);
          expect(aqiLow).toBeGreaterThanOrEqual(0);
          expect(aqiHigh).toBeLessThanOrEqual(500);
          expect(aqiHigh).toBeGreaterThanOrEqual(aqiLow);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('Compound bump is bounded in [0, 15]', () => {
    fc.assert(
      fc.property(
        fc.record({
          heat: fc.option(fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }), {
            nil: null,
          }),
          flood: fc.option(fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }), {
            nil: null,
          }),
          air: fc.option(fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }), {
            nil: null,
          }),
          storm: fc.option(fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }), {
            nil: null,
          }),
        }),
        (scores) => {
          const bump = computeCompoundBump(scores);
          expect(bump).toBeGreaterThanOrEqual(0);
          expect(bump).toBeLessThanOrEqual(15);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('Rule-based advice ALWAYS returns non-empty items and exact persistent 112 emergency disclaimer', () => {
    fc.assert(
      fc.property(
        arbHazardId,
        fc.option(arbRiskLevel, { nil: null }),
        fc.option(arbProfile, { nil: null }),
        arbLanguage,
        (hazard, level, profile, language) => {
          const res = getHazardAdvice(hazard, level, profile, language);
          expect(res.items.length).toBeGreaterThan(0);
          expect(res.disclaimer).toBe(EMERGENCY_DISCLAIMER[language]);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
