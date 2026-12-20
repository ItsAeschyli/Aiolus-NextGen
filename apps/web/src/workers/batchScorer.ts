import type {
  BatchHazardUnitResult,
  LanguageCode,
  OverallRiskResult,
  PersonalProfile,
} from '@aeolus/shared-types';
import { evaluateAllHazards } from '@aeolus/scoring';
import type { ScoringWorkerRequest, ScoringWorkerResponse } from './scoring.worker';

export const WORKER_THRESHOLD = 50;

export interface ScoreBatchUnitsOptions {
  profile: PersonalProfile | null;
  language: LanguageCode;
}

export interface ScoreBatchUnitsResult {
  results: Record<string, OverallRiskResult>;
  usedWorker: boolean;
}

interface PendingWorkerRequest {
  resolve: (results: Record<string, OverallRiskResult>) => void;
  reject: (error: Error) => void;
}

let singletonWorker: Worker | null = null;
let requestCounter = 0;
const pendingRequests = new Map<string, PendingWorkerRequest>();

function scoreBatchSynchronously(
  items: readonly BatchHazardUnitResult[],
  options: ScoreBatchUnitsOptions,
): Record<string, OverallRiskResult> {
  const results: Record<string, OverallRiskResult> = {};
  for (const item of items) {
    results[item.unitId] = evaluateAllHazards(item.hazards, {
      profile: options.profile,
      warnings: item.warnings,
      warningState: item.warningState,
      language: options.language,
    });
  }
  return results;
}

function resetSingletonWorker(reason?: Error): void {
  if (singletonWorker) {
    try {
      singletonWorker.terminate();
    } catch {
      // Ignore termination errors
    }
    singletonWorker = null;
  }

  if (reason && pendingRequests.size > 0) {
    const entries = Array.from(pendingRequests.values());
    pendingRequests.clear();
    for (const pending of entries) {
      pending.reject(reason);
    }
  } else {
    pendingRequests.clear();
  }
}

function getOrCreateWorker(): Worker {
  if (singletonWorker) {
    return singletonWorker;
  }

  const worker = new Worker(new URL('./scoring.worker.ts', import.meta.url), {
    type: 'module',
  });

  worker.onmessage = (event: MessageEvent<ScoringWorkerResponse>) => {
    const data = event.data;
    if (!data || typeof data.requestId !== 'string') {
      return;
    }
    const pending = pendingRequests.get(data.requestId);
    if (!pending) {
      return;
    }
    pendingRequests.delete(data.requestId);

    if (data.error) {
      pending.reject(new Error(data.error));
      return;
    }

    pending.resolve(data.results);
  };

  worker.onerror = (event: ErrorEvent) => {
    const msg = event?.message || 'Scoring worker encountered an error';
    resetSingletonWorker(new Error(msg));
  };

  worker.onmessageerror = () => {
    resetSingletonWorker(new Error('Scoring worker message deserialization failed'));
  };

  singletonWorker = worker;
  return worker;
}

function dispatchToWorker(
  items: BatchHazardUnitResult[],
  options: ScoreBatchUnitsOptions,
): Promise<Record<string, OverallRiskResult>> {
  const worker = getOrCreateWorker();
  requestCounter += 1;
  const requestId = `aeolus-batch-${requestCounter}`;

  const message: ScoringWorkerRequest = {
    requestId,
    items,
    profile: options.profile,
    language: options.language,
  };

  return new Promise<Record<string, OverallRiskResult>>((resolve, reject) => {
    pendingRequests.set(requestId, { resolve, reject });
    try {
      worker.postMessage(message);
    } catch (err) {
      pendingRequests.delete(requestId);
      const error = err instanceof Error ? err : new Error('Failed posting message to scoring worker');
      resetSingletonWorker(error);
      reject(error);
    }
  });
}

export async function scoreBatchUnits(
  items: BatchHazardUnitResult[],
  options: ScoreBatchUnitsOptions,
): Promise<ScoreBatchUnitsResult> {
  if (items.length === 0) {
    return { results: {}, usedWorker: false };
  }

  const shouldUseWorker =
    items.length > WORKER_THRESHOLD && typeof Worker !== 'undefined';

  if (shouldUseWorker) {
    try {
      const results = await dispatchToWorker(items, options);
      return { results, usedWorker: true };
    } catch {
      // Clean fallback to synchronous scoring if Worker fails or cannot start
      return {
        results: scoreBatchSynchronously(items, options),
        usedWorker: false,
      };
    }
  }

  return {
    results: scoreBatchSynchronously(items, options),
    usedWorker: false,
  };
}

export function resetBatchScorerForTests(): void {
  resetSingletonWorker();
  requestCounter = 0;
}
