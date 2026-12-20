import type {
  BatchHazardUnitResult,
  LanguageCode,
  OverallRiskResult,
  PersonalProfile,
} from '@aiolus/shared-types';
import { evaluateAllHazards } from '@aiolus/scoring';

export interface ScoringWorkerRequest {
  requestId: string;
  items: BatchHazardUnitResult[];
  profile: PersonalProfile | null;
  language: LanguageCode;
}

export interface ScoringWorkerResponse {
  requestId: string;
  results: Record<string, OverallRiskResult>;
  error?: string;
}

interface DedicatedWorkerScopeLike {
  onmessage: ((event: MessageEvent<ScoringWorkerRequest>) => void) | null;
  postMessage: (message: ScoringWorkerResponse) => void;
}

export function computeBatchScoresSync(
  items: readonly BatchHazardUnitResult[],
  profile: PersonalProfile | null,
  language: LanguageCode,
): Record<string, OverallRiskResult> {
  const results: Record<string, OverallRiskResult> = {};
  for (const item of items) {
    results[item.unitId] = evaluateAllHazards(item.hazards, {
      profile,
      warnings: item.warnings,
      warningState: item.warningState,
      language,
    });
  }
  return results;
}

if (typeof self !== 'undefined' && typeof (self as unknown as DedicatedWorkerScopeLike).postMessage === 'function') {
  const workerScope = self as unknown as DedicatedWorkerScopeLike;
  workerScope.onmessage = (event: MessageEvent<ScoringWorkerRequest>) => {
    const payload = event.data;
    if (!payload || typeof payload.requestId !== 'string') {
      return;
    }

    try {
      const results = computeBatchScoresSync(
        payload.items ?? [],
        payload.profile ?? null,
        payload.language ?? 'tr',
      );
      workerScope.postMessage({
        requestId: payload.requestId,
        results,
      });
    } catch (err) {
      workerScope.postMessage({
        requestId: payload.requestId,
        results: {},
        error: err instanceof Error ? err.message : 'Worker batch scoring failed',
      });
    }
  };
}
