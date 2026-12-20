import { describe, expect, it } from 'vitest';
import type {
  HazardId,
  HazardScoreResult,
  LocalAlertRule,
  OverallRiskResult,
  RiskLevel,
  SavedPlace,
} from '@aiolus/shared-types';
import { scoreToRiskLevel } from '@aiolus/scoring';
import { evaluateLocalAlerts } from './localAlerts';

function makeHazardResult(hazard: HazardId, score: number | null): HazardScoreResult {
  return {
    hazard,
    score,
    level: score === null ? null : scoreToRiskLevel(score),
    availability: score === null ? 'unavailable' : 'available',
    confidence: score === null ? null : 'high',
    drivers: [],
    updatedAt: '2026-07-01T12:00:00Z',
    sources: ['open_meteo'],
  };
}

function makeEvaluation(scores: {
  overall: number | null;
  heat?: number | null;
  flood?: number | null;
  air?: number | null;
  storm?: number | null;
}): OverallRiskResult {
  return {
    overallScore: scores.overall,
    overallLevel: scores.overall === null ? null : (scoreToRiskLevel(scores.overall) as RiskLevel),
    compoundBump: 0,
    dominantHazard: 'heat',
    hazards: {
      heat: makeHazardResult('heat', scores.heat ?? null),
      flood: makeHazardResult('flood', scores.flood ?? null),
      air: makeHazardResult('air', scores.air ?? null),
      storm: makeHazardResult('storm', scores.storm ?? null),
    },
    warnings: [],
    warningState: 'none_active',
    disclaimer: 'Emergency: 112',
    horizon: 'now',
    computedAt: '2026-07-01T12:00:00Z',
  };
}

function makePlace(id: string, label: string, name: string, unitId?: string): SavedPlace {
  return {
    id,
    label,
    category: 'home',
    unitId,
    iso2: 'TR',
    name,
    lat: 39.92,
    lon: 32.85,
    createdAt: '2026-07-01T08:00:00Z',
  };
}

describe('apps/web/src/lib/localAlerts', () => {
  const fixedNow = '2026-07-01T12:30:00Z';

  it('triggers enabled rules for matching activeProfileId where score >= threshold and sorts by severity descending', () => {
    const places: SavedPlace[] = [
      makePlace('p-home', 'Ev', 'Çankaya, Ankara'),
      makePlace('p-work', 'İş', 'Kadıköy, İstanbul'),
      makePlace('p-school', '', 'Konak, İzmir'),
    ];

    const evaluations: Record<string, OverallRiskResult> = {
      'p-home': makeEvaluation({ overall: 72, heat: 72, flood: 15, air: 45, storm: 20 }),
      'p-work': makeEvaluation({ overall: 86, heat: 55, flood: 86, air: 60, storm: 40 }),
      'p-school': makeEvaluation({ overall: 50, heat: 50, flood: 10, air: 25, storm: 10 }),
    };

    const rules: LocalAlertRule[] = [
      { id: 'r-heat-school', profileId: 'prof-a', placeId: 'p-school', hazard: 'heat', threshold: 50, enabled: true }, // exact boundary, level 3
      { id: 'r-air-home', profileId: 'prof-a', placeId: 'p-home', hazard: 'air', threshold: 40, enabled: true }, // score 45, level 3
      { id: 'r-overall-home', profileId: 'prof-a', placeId: 'p-home', hazard: 'overall', threshold: 60, enabled: true }, // score 72, level 4
      { id: 'r-flood-work', profileId: 'prof-a', placeId: 'p-work', hazard: 'flood', threshold: 60, enabled: true }, // score 86, level 5
      { id: 'r-disabled', profileId: 'prof-a', placeId: 'p-work', hazard: 'overall', threshold: 20, enabled: false }, // disabled
      { id: 'r-other-prof', profileId: 'prof-b', placeId: 'p-work', hazard: 'overall', threshold: 20, enabled: true }, // different profile
      { id: 'r-below', profileId: 'prof-a', placeId: 'p-home', hazard: 'storm', threshold: 40, enabled: true }, // score 20 < 40
    ];

    const triggered = evaluateLocalAlerts({
      places,
      evaluations,
      rules,
      activeProfileId: 'prof-a',
      now: fixedNow,
    });

    expect(triggered.map((a) => a.ruleId)).toEqual([
      'r-flood-work',   // level 5, score 86
      'r-overall-home', // level 4, score 72
      'r-heat-school',  // level 3, score 50
      'r-air-home',     // level 3, score 45
    ]);

    expect(triggered[0]).toEqual({
      id: 'alert:r-flood-work:p-work:flood',
      ruleId: 'r-flood-work',
      placeId: 'p-work',
      placeName: 'İş',
      hazard: 'flood',
      score: 86,
      threshold: 60,
      level: 5,
      triggeredAt: fixedNow,
    });

    // Falls back to place.name when label is empty
    expect(triggered[2]?.placeName).toBe('Konak, İzmir');
  });

  it('evaluates rules across all profiles when activeProfileId is null', () => {
    const places = [makePlace('p-home', 'Ev', 'Çankaya')];
    const evaluations = {
      'p-home': makeEvaluation({ overall: 65, heat: 65, air: 52 }),
    };
    const rules: LocalAlertRule[] = [
      { id: 'r1', profileId: 'prof-a', placeId: 'p-home', hazard: 'heat', threshold: 60, enabled: true },
      { id: 'r2', profileId: 'prof-b', placeId: 'p-home', hazard: 'air', threshold: 40, enabled: true },
    ];

    const triggered = evaluateLocalAlerts({
      places,
      evaluations,
      rules,
      activeProfileId: null,
      now: fixedNow,
    });

    expect(triggered.map((a) => a.ruleId)).toEqual(['r1', 'r2']);
  });

  it('never triggers on null/unavailable scores (data honesty invariant)', () => {
    const places = [makePlace('p-home', 'Ev', 'Çankaya')];
    const evaluations = {
      'p-home': makeEvaluation({ overall: null, heat: null, flood: null, air: null, storm: null }),
    };
    const rules: LocalAlertRule[] = [
      { id: 'r-overall', profileId: 'prof-a', placeId: 'p-home', hazard: 'overall', threshold: 0, enabled: true },
      { id: 'r-heat', profileId: 'prof-a', placeId: 'p-home', hazard: 'heat', threshold: 0, enabled: true },
    ];

    const triggered = evaluateLocalAlerts({
      places,
      evaluations,
      rules,
      activeProfileId: 'prof-a',
      now: fixedNow,
    });

    expect(triggered).toEqual([]);
  });

  it('supports evaluations keyed by unitId fallback and ignores missing places', () => {
    const places = [makePlace('p-home', 'Ev', 'Çankaya', 'TR-06-CANKAYA')];
    const evaluations = {
      'TR-06-CANKAYA': makeEvaluation({ overall: 82, storm: 82 }),
    };
    const rules: LocalAlertRule[] = [
      { id: 'r-unit', profileId: 'prof-a', placeId: 'p-home', hazard: 'storm', threshold: 60, enabled: true },
      { id: 'r-orphan', profileId: 'prof-a', placeId: 'deleted-place', hazard: 'overall', threshold: 20, enabled: true },
    ];

    const triggered = evaluateLocalAlerts({
      places,
      evaluations,
      rules,
      activeProfileId: 'prof-a',
      now: fixedNow,
    });

    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.ruleId).toBe('r-unit');
    expect(triggered[0]?.level).toBe(5);
  });
});
