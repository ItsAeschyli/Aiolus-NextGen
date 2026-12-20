import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BatchHazardUnitResult,
  PersonalProfile,
} from '@aeolus/shared-types';
import { evaluateAllHazards } from '@aeolus/scoring';
import {
  WORKER_THRESHOLD,
  resetBatchScorerForTests,
  scoreBatchUnits,
} from './batchScorer';
import {
  computeBatchScoresSync,
  type ScoringWorkerRequest,
  type ScoringWorkerResponse,
} from './scoring.worker';

function makeUnit(index: number, tempC = 32 + (index % 10), pm25 = 15 + (index % 30)): BatchHazardUnitResult {
  const unitId = `TR-${String(index).padStart(3, '0')}`;
  const observedAt = '2026-07-01T12:00:00Z';
  return {
    unitId,
    coord: {
      lat: 39 + index * 0.015,
      lon: 32 + index * 0.015,
      gridDeg: 0.015,
      cellId: `${(39 + index * 0.015).toFixed(3)}:${(32 + index * 0.015).toFixed(3)}`,
    },
    warningState: 'none_active',
    warnings: [],
    climatology: null,
    stale: false,
    hazards: {
      heat: {
        hazard: 'heat',
        horizon: 'now',
        observedAt,
        sources: ['open_meteo'],
        availability: 'available',
        confidence: 'high',
        metrics: {
          temperatureC: tempC,
          apparentTemperatureC: tempC + 2,
          relativeHumidityPct: 45,
        },
      },
      flood: {
        hazard: 'flood',
        horizon: 'now',
        observedAt,
        sources: ['open_meteo'],
        availability: 'available',
        confidence: 'high',
        metrics: { rain1hMm: 2, rain24hMm: 10 },
      },
      air: {
        hazard: 'air',
        horizon: 'now',
        observedAt,
        sources: ['open_meteo'],
        availability: 'available',
        confidence: 'high',
        metrics: { pm25UgM3: pm25 },
      },
      storm: {
        hazard: 'storm',
        horizon: 'now',
        observedAt,
        sources: ['open_meteo'],
        availability: 'available',
        confidence: 'high',
        metrics: { windGustKmh: 30, sustainedWindKmh: 18 },
      },
    },
  };
}

function makeUnits(count: number): BatchHazardUnitResult[] {
  return Array.from({ length: count }, (_, idx) => makeUnit(idx + 1));
}

const VULNERABLE_PROFILE: PersonalProfile = {
  id: 'prof-1',
  name: 'Test Vulnerable',
  ageBand: '75_plus',
  chronicConditions: ['asthma', 'cardiovascular'],
  heatingFuel: 'wood',
  hasAirConditioning: false,
};

describe('apps/web/src/workers/batchScorer', () => {
  const originalWorkerDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');

  beforeEach(() => {
    resetBatchScorerForTests();
  });

  afterEach(() => {
    resetBatchScorerForTests();
    if (originalWorkerDescriptor) {
      Object.defineProperty(globalThis, 'Worker', originalWorkerDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'Worker');
    }
    vi.restoreAllMocks();
  });

  it('exports WORKER_THRESHOLD = 50', () => {
    expect(WORKER_THRESHOLD).toBe(50);
  });

  it('returns empty results synchronously for an empty batch', async () => {
    const out = await scoreBatchUnits([], { profile: null, language: 'tr' });
    expect(out).toEqual({ results: {}, usedWorker: false });
  });

  it('scores <= WORKER_THRESHOLD units synchronously even when Worker exists', async () => {
    const constructorSpy = vi.fn();
    class SpyWorker {
      constructor() {
        constructorSpy();
      }
    }
    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      writable: true,
      value: SpyWorker,
    });

    const items = makeUnits(WORKER_THRESHOLD);
    const out = await scoreBatchUnits(items, { profile: VULNERABLE_PROFILE, language: 'tr' });

    expect(out.usedWorker).toBe(false);
    expect(constructorSpy).not.toHaveBeenCalled();
    expect(Object.keys(out.results)).toHaveLength(WORKER_THRESHOLD);

    const expectedFirst = evaluateAllHazards(items[0]!.hazards, {
      profile: VULNERABLE_PROFILE,
      warnings: items[0]!.warnings,
      warningState: items[0]!.warningState,
      language: 'tr',
    });
    expect(out.results[items[0]!.unitId]?.overallScore).toBe(expectedFirst.overallScore);
    expect(out.results[items[0]!.unitId]?.personalScore).toBe(expectedFirst.personalScore);
  });

  it('falls back cleanly to synchronous scoring when Worker is unavailable in jsdom', async () => {
    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      writable: true,
      value: undefined,
    });

    const items = makeUnits(WORKER_THRESHOLD + 5);
    const out = await scoreBatchUnits(items, { profile: null, language: 'en' });

    expect(out.usedWorker).toBe(false);
    expect(Object.keys(out.results)).toHaveLength(WORKER_THRESHOLD + 5);
    expect(out.results['TR-001']?.overallScore).not.toBeNull();
  });

  it('offloads > WORKER_THRESHOLD units to a reused singleton Web Worker and correlates concurrent requests', async () => {
    let createdCount = 0;
    const queuedMessages: Array<{
      worker: MockScoringWorker;
      payload: ScoringWorkerRequest;
    }> = [];

    class MockScoringWorker {
      onmessage: ((event: MessageEvent<ScoringWorkerResponse>) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      terminated = false;

      constructor(_url: URL, _opts?: WorkerOptions) {
        createdCount += 1;
      }

      postMessage(payload: ScoringWorkerRequest) {
        queuedMessages.push({ worker: this, payload });
      }

      terminate() {
        this.terminated = true;
      }
    }

    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      writable: true,
      value: MockScoringWorker,
    });

    const batchA = makeUnits(WORKER_THRESHOLD + 2);
    const batchB = makeUnits(WORKER_THRESHOLD + 4);

    const promiseA = scoreBatchUnits(batchA, { profile: null, language: 'tr' });
    const promiseB = scoreBatchUnits(batchB, { profile: VULNERABLE_PROFILE, language: 'en' });

    expect(createdCount).toBe(1);
    expect(queuedMessages).toHaveLength(2);

    // Reply out of order (batchB first, then batchA) to verify requestId correlation
    const second = queuedMessages[1]!;
    second.worker.onmessage?.({
      data: {
        requestId: second.payload.requestId,
        results: computeBatchScoresSync(
          second.payload.items,
          second.payload.profile,
          second.payload.language,
        ),
      },
    } as MessageEvent<ScoringWorkerResponse>);

    const first = queuedMessages[0]!;
    first.worker.onmessage?.({
      data: {
        requestId: first.payload.requestId,
        results: computeBatchScoresSync(
          first.payload.items,
          first.payload.profile,
          first.payload.language,
        ),
      },
    } as MessageEvent<ScoringWorkerResponse>);

    const [resA, resB] = await Promise.all([promiseA, promiseB]);

    expect(resA.usedWorker).toBe(true);
    expect(resB.usedWorker).toBe(true);
    expect(Object.keys(resA.results)).toHaveLength(WORKER_THRESHOLD + 2);
    expect(Object.keys(resB.results)).toHaveLength(WORKER_THRESHOLD + 4);
    expect(resA.results['TR-001']?.personalScore).toBeUndefined();
    expect(resB.results['TR-001']?.personalScore).toBeDefined();
    expect(resB.results['TR-001']!.overallScore!).toBeGreaterThanOrEqual(
      resA.results['TR-001']!.overallScore!,
    );
  });

  it('falls back to synchronous scoring on Worker error event and recovers on subsequent calls', async () => {
    let instances = 0;

    class FlakyWorker {
      onmessage: ((event: MessageEvent<ScoringWorkerResponse>) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      readonly instanceId: number;

      constructor() {
        instances += 1;
        this.instanceId = instances;
      }

      postMessage(payload: ScoringWorkerRequest) {
        queueMicrotask(() => {
          if (this.instanceId === 1) {
            this.onerror?.({ message: 'Simulated worker crash' } as ErrorEvent);
          } else {
            this.onmessage?.({
              data: {
                requestId: payload.requestId,
                results: computeBatchScoresSync(payload.items, payload.profile, payload.language),
              },
            } as MessageEvent<ScoringWorkerResponse>);
          }
        });
      }

      terminate() {}
    }

    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      writable: true,
      value: FlakyWorker,
    });

    const items = makeUnits(WORKER_THRESHOLD + 1);

    const firstRun = await scoreBatchUnits(items, { profile: null, language: 'tr' });
    expect(firstRun.usedWorker).toBe(false);
    expect(Object.keys(firstRun.results)).toHaveLength(WORKER_THRESHOLD + 1);

    const secondRun = await scoreBatchUnits(items, { profile: null, language: 'tr' });
    expect(secondRun.usedWorker).toBe(true);
    expect(instances).toBe(2);
    expect(Object.keys(secondRun.results)).toHaveLength(WORKER_THRESHOLD + 1);
  });

  it('falls back to synchronous scoring when Worker constructor throws or returns an error payload', async () => {
    class ThrowingWorker {
      constructor() {
        throw new Error('CSP blocked Worker');
      }
    }

    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      writable: true,
      value: ThrowingWorker,
    });

    const items = makeUnits(WORKER_THRESHOLD + 1);
    const out1 = await scoreBatchUnits(items, { profile: null, language: 'tr' });
    expect(out1.usedWorker).toBe(false);
    expect(Object.keys(out1.results)).toHaveLength(WORKER_THRESHOLD + 1);

    class ErrorPayloadWorker {
      onmessage: ((event: MessageEvent<ScoringWorkerResponse>) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;

      postMessage(payload: ScoringWorkerRequest) {
        queueMicrotask(() => {
          this.onmessage?.({
            data: {
              requestId: payload.requestId,
              results: {},
              error: 'Worker compute error',
            },
          } as MessageEvent<ScoringWorkerResponse>);
        });
      }

      terminate() {}
    }

    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      writable: true,
      value: ErrorPayloadWorker,
    });

    const out2 = await scoreBatchUnits(items, { profile: null, language: 'en' });
    expect(out2.usedWorker).toBe(false);
    expect(Object.keys(out2.results)).toHaveLength(WORKER_THRESHOLD + 1);
  });
});
