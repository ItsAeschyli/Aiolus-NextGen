import { afterEach, describe, expect, it, vi } from 'vitest';
import { NodeCacheStore } from '../cache/cache.js';
import {
  CircuitBreaker,
  NonRetryableHttpError,
  RetryableHttpError,
  fetchWithResilience,
  sanitizeErrorMessage,
  type ResilientFetchResult,
} from './base.js';

describe('Resilience framework (CircuitBreaker, Retry, Coalescing, SWR, Hard Max-Stale)', () => {
  const caches: NodeCacheStore[] = [];

  function makeClock(start = 1_750_000_000_000) {
    let nowMs = start;
    const cache = new NodeCacheStore({ checkperiod: 0, now: () => nowMs });
    caches.push(cache);
    return {
      cache,
      now: () => nowMs,
      advance: (ms: number) => {
        nowMs += ms;
      },
    };
  }

  afterEach(() => {
    while (caches.length > 0) {
      caches.pop()?.close();
    }
  });

  it('opens circuit breaker after 5 consecutive failures, fast-fails during 60s cooldown, probes half-open, and recovers on success', () => {
    const { now, advance } = makeClock();
    const breaker = new CircuitBreaker({ failureThreshold: 5, cooldownMs: 60_000, now });

    expect(breaker.getState()).toBe('closed');
    expect(breaker.canRequest()).toBe(true);

    for (let i = 0; i < 4; i += 1) {
      breaker.recordFailure(new Error(`fail-${i}`));
      expect(breaker.getState()).toBe('closed');
    }

    breaker.recordFailure(new Error('fail-5'));
    expect(breaker.getState()).toBe('open');
    expect(breaker.canRequest()).toBe(false);

    // Still open at 59s
    advance(59_000);
    expect(breaker.getState()).toBe('open');
    expect(breaker.canRequest()).toBe(false);

    // Transitions to half_open at 60s
    advance(1_000);
    expect(breaker.getState()).toBe('half_open');
    expect(breaker.canRequest()).toBe(true);

    // Failure during half_open re-opens immediately
    breaker.recordFailure(new Error('probe-failed'));
    expect(breaker.getState()).toBe('open');

    // After another cooldown, probe succeeds -> closed
    advance(60_000);
    expect(breaker.getState()).toBe('half_open');
    breaker.recordSuccess(42);
    expect(breaker.getState()).toBe('closed');
    expect(breaker.getMetrics().latencyMs).toBe(42);
    expect(breaker.getMetrics().consecutiveFailures).toBe(0);
  });

  it('retries retryable 5xx/429 errors with exponential backoff + jitter and does not retry 400', async () => {
    const { cache, now } = makeClock();
    const breaker = new CircuitBreaker({ now });
    const sleeps: number[] = [];
    let attempts = 0;

    const okResult = await fetchWithResilience({
      cache,
      cacheKey: 'retry-test',
      ttlMs: 10_000,
      maxStaleMs: 60_000,
      breaker,
      now,
      maxRetries: 2,
      baseBackoffMs: 100,
      randomFn: () => 0.5, // jitter factor 0.75
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      fetcher: async () => {
        attempts += 1;
        if (attempts <= 2) {
          throw new RetryableHttpError('Upstream HTTP 503', 503);
        }
        return { ok: 'recovered' };
      },
    });

    expect(okResult.ok).toBe(true);
    expect(attempts).toBe(3);
    expect(sleeps).toEqual([75, 150]);

    // Non-retryable 400 should fail after a single attempt without sleeping
    let nonRetryAttempts = 0;
    const badResult = await fetchWithResilience({
      cache,
      cacheKey: 'non-retry-test',
      ttlMs: 10_000,
      maxStaleMs: 60_000,
      breaker,
      now,
      maxRetries: 2,
      sleepFn: async () => {
        throw new Error('Should not sleep on 400');
      },
      fetcher: async () => {
        nonRetryAttempts += 1;
        throw new NonRetryableHttpError('Upstream HTTP 400', 400);
      },
    });

    expect(badResult.ok).toBe(false);
    expect(nonRetryAttempts).toBe(1);
  });

  it('coalesces concurrent in-flight requests for the same cache key into a single upstream call', async () => {
    const { cache, now } = makeClock();
    const breaker = new CircuitBreaker({ now });
    const inFlight = new Map<string, Promise<ResilientFetchResult<{ value: number }>>>();

    let upstreamCalls = 0;
    let resolveUpstream!: (val: { value: number }) => void;
    const deferred = new Promise<{ value: number }>((resolve) => {
      resolveUpstream = resolve;
    });

    const fetcher = vi.fn(async () => {
      upstreamCalls += 1;
      return deferred;
    });

    const p1 = fetchWithResilience({
      cache,
      cacheKey: 'coalesce:cell1',
      ttlMs: 30_000,
      maxStaleMs: 120_000,
      breaker,
      inFlight,
      now,
      fetcher,
    });
    const p2 = fetchWithResilience({
      cache,
      cacheKey: 'coalesce:cell1',
      ttlMs: 30_000,
      maxStaleMs: 120_000,
      breaker,
      inFlight,
      now,
      fetcher,
    });

    resolveUpstream({ value: 99 });
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(upstreamCalls).toBe(1);
    expect(r1.ok && r1.data.value).toBe(99);
    expect(r2.ok && r2.data.value).toBe(99);
  });

  it('serves stale-while-revalidate within maxStaleMs and enforces hard max-stale cutoff after maxStaleMs', async () => {
    const { cache, now, advance } = makeClock();
    const breaker = new CircuitBreaker({ now });
    const inFlight = new Map<string, Promise<ResilientFetchResult<{ version: number }>>>();

    // Initial live fetch (v1)
    const first = await fetchWithResilience({
      cache,
      cacheKey: 'swr:cell',
      ttlMs: 60_000,
      maxStaleMs: 180_000,
      breaker,
      inFlight,
      now,
      sleepFn: async () => undefined,
      fetcher: async () => ({ version: 1 }),
    });
    expect(first.ok && !first.stale && first.data.version === 1).toBe(true);

    // Advance past ttlMs (60s) but inside maxStaleMs (180s) -> serves v1 stale immediately & refreshes to v2 in background
    advance(90_000);
    let bgPromise: Promise<void> | undefined;
    const staleRes = await fetchWithResilience({
      cache,
      cacheKey: 'swr:cell',
      ttlMs: 60_000,
      maxStaleMs: 180_000,
      breaker,
      inFlight,
      now,
      sleepFn: async () => undefined,
      onBackgroundRevalidate: (p) => {
        bgPromise = p;
      },
      fetcher: async () => ({ version: 2 }),
    });

    expect(staleRes.ok).toBe(true);
    if (staleRes.ok) {
      expect(staleRes.stale).toBe(true);
      expect(staleRes.data.version).toBe(1);
    }

    await bgPromise;

    // Next call sees fresh v2
    const refreshed = await fetchWithResilience({
      cache,
      cacheKey: 'swr:cell',
      ttlMs: 60_000,
      maxStaleMs: 180_000,
      breaker,
      inFlight,
      now,
      sleepFn: async () => undefined,
      fetcher: async () => ({ version: 3 }),
    });
    expect(refreshed.ok && !refreshed.stale && refreshed.data.version === 2).toBe(true);

    // Advance past hard maxStaleMs (180s) and fail upstream -> MUST return unavailable (NEVER serve ancient v2!)
    advance(200_000);
    const expired = await fetchWithResilience({
      cache,
      cacheKey: 'swr:cell',
      ttlMs: 60_000,
      maxStaleMs: 180_000,
      breaker,
      inFlight,
      now,
      maxRetries: 0,
      sleepFn: async () => undefined,
      fetcher: async () => {
        throw new RetryableHttpError('Upstream HTTP 503', 503);
      },
    });
    expect(expired.ok).toBe(false);
    if (!expired.ok) {
      expect(expired.reason).toBe('unavailable');
    }
  });

  it('strips API secret query params from sanitized error messages', () => {
    const msg = sanitizeErrorMessage(
      new Error('Request failed: https://api.openweathermap.org/data/2.5/weather?appid=secret123&lat=39'),
    );
    expect(msg).not.toContain('secret123');
    expect(msg).toContain('appid=[REDACTED]');
  });
});
