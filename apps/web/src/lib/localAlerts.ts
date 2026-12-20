import type {
  LocalAlertRule,
  OverallRiskResult,
  RiskLevel,
  SavedPlace,
  TriggeredLocalAlert,
} from '@aiolus/shared-types';
import { scoreToRiskLevel } from '@aiolus/scoring';

export interface EvaluateLocalAlertsParams {
  places: SavedPlace[];
  evaluations: Record<string, OverallRiskResult>;
  rules: LocalAlertRule[];
  activeProfileId: string | null;
  now?: string;
}

export function evaluateLocalAlerts({
  places,
  evaluations,
  rules,
  activeProfileId,
  now,
}: EvaluateLocalAlertsParams): TriggeredLocalAlert[] {
  const placeById = new Map<string, SavedPlace>();
  for (const place of places) {
    placeById.set(place.id, place);
  }

  const triggeredAt = now ?? new Date().toISOString();
  const triggered: TriggeredLocalAlert[] = [];

  for (const rule of rules) {
    if (!rule.enabled) {
      continue;
    }

    if (activeProfileId !== null && rule.profileId !== activeProfileId) {
      continue;
    }

    if (typeof rule.threshold !== 'number' || !Number.isFinite(rule.threshold)) {
      continue;
    }

    const place = placeById.get(rule.placeId);
    if (!place) {
      continue;
    }

    const evaluation =
      evaluations[rule.placeId] ??
      (place.unitId ? evaluations[place.unitId] : undefined);

    if (!evaluation) {
      continue;
    }

    let score: number | null;
    let level: RiskLevel | null;

    if (rule.hazard === 'overall') {
      score = evaluation.overallScore;
      level = evaluation.overallLevel;
    } else {
      const hazardResult = evaluation.hazards[rule.hazard];
      score = hazardResult?.score ?? null;
      level = hazardResult?.level ?? null;
    }

    if (typeof score !== 'number' || !Number.isFinite(score)) {
      continue;
    }

    if (score < rule.threshold) {
      continue;
    }

    const resolvedLevel: RiskLevel = level ?? scoreToRiskLevel(score);
    const placeName = place.label.trim() || place.name;

    triggered.push({
      id: `alert:${rule.id}:${rule.placeId}:${rule.hazard}`,
      ruleId: rule.id,
      placeId: rule.placeId,
      placeName,
      hazard: rule.hazard,
      score,
      threshold: rule.threshold,
      level: resolvedLevel,
      triggeredAt,
    });
  }

  triggered.sort((a, b) => {
    if (b.level !== a.level) {
      return b.level - a.level;
    }
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    const exceedanceDiff = (b.score - b.threshold) - (a.score - a.threshold);
    if (exceedanceDiff !== 0) {
      return exceedanceDiff;
    }
    return a.ruleId.localeCompare(b.ruleId);
  });

  return triggered;
}
