import type { ProviderHealthStatus, ProviderState } from '@aiolus/shared-types';
import type { ICacheStore } from '../cache/cache.js';

export type CircuitState = 'closed' | 'open' | 'half_open';

export interface IProviderAdapter<TReq, TRes> {
  readonly id: string;
  readonly name: string;
  readonly attribution: string;
  readonly ttlMs: number;
  readonly maxStaleMs: number;
  fetch(req: TReq, signal?: AbortSignal): Promise<TRes>;
  healthCheck(): ProviderHealthStatus;
}

export class RetryableHttpError extends Error {
  readonly statusCode: number | null;
  readonly retryAfterMs: number | null;

  constructor(message: string, statusCode: number | null = null, retryAfterMs: number | null = null) {
    super(message);
    this.name = 'RetryableHttpError';
    this.statusCode = statusCode;
    this.retryAfterMs = retryAfterMs;
  }
}

export class NonRetryableHttpError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = 'NonRetryableHttpError';
    this.statusCode = statusCode;
  }
}

export interface CircuitBreakerOptions {
  failureThreshold?: number;
  cooldownMs?: number;
  now?: () => number;
}

export interface CircuitBreakerMetrics {
  circuitState: CircuitState;
  consecutiveFailures: number;
  latencyMs: number | null;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
}

/**
 * Consecutive-failure circuit breaker:
 * - Opens after `failureThreshold` (default 5) consecutive upstream failures.
 * - Stays open for `cooldownMs` (default 60s), rejecting fast without upstream calls.
 * - Transitions to `half_open` after cooldown to allow a probe request.
 * - Closes immediately on probe success, or re-opens on probe failure.
 */
export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;

  private state: CircuitState = 'closed';
  private consecutiveFailures = 0;
  private openedAt: number | null = null;
  private latencyMs: number | null = null;
  private lastSuccessAt: string | null = null;
  private lastErrorAt: string | null = null;
  private lastError: string | null = null;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 5;
    this.cooldownMs = options.cooldownMs ?? 60_000;
    this.now = options.now ?? (() => Date.now());
  }

  getState(): CircuitState {
    if (this.state === 'open' && this.openedAt !== null) {
      if (this.now() - this.openedAt >= this.cooldownMs) {
        this.state = 'half_open';
      }
    }
    return this.state;
  }

  canRequest(): boolean {
    const current = this.getState();
    return current === 'closed' || current === 'half_open';
  }

  recordSuccess(latencyMs: number): void {
    this.consecutiveFailures = 0;
    this.openedAt = null;
    this.state = 'closed';
    this.latencyMs = Math.max(0, Math.round(latencyMs));
    this.lastSuccessAt = new Date(this.now()).toISOString();
    this.lastError = null;
  }

  recordFailure(err: unknown): void {
    const timestamp = this.now();
    this.consecutiveFailures += 1;
    this.lastErrorAt = new Date(timestamp).toISOString();
    this.lastError = sanitizeErrorMessage(err);

    if (this.state === 'half_open' || this.consecutiveFailures >= this.failureThreshold) {
      this.state = 'open';
      this.openedAt = timestamp;
    }
  }

  getMetrics(): CircuitBreakerMetrics {
    return {
      circuitState: this.getState(),
      consecutiveFailures: this.consecutiveFailures,
      latencyMs: this.latencyMs,
      lastSuccessAt: this.lastSuccessAt,
      lastErrorAt: this.lastErrorAt,
      lastError: this.lastError,
    };
  }

  toProviderHealthStatus(params: {
    id: string;
    name: string;
    attribution: string;
    ttlMs: number;
    maxStaleMs: number;
    disabled?: boolean;
    unconfigured?: boolean;
    disabledReason?: string;
  }): ProviderHealthStatus {
    const metrics = this.getMetrics();
    let state: ProviderState;
    let message: string | undefined;

    if (params.disabled) {
      state = 'disabled';
      message = params.disabledReason ?? 'Disabled via server configuration.';
    } else if (params.unconfigured) {
      state = 'unconfigured';
      message = params.disabledReason ?? 'Unconfigured (no server-side API key set).';
    } else if (metrics.circuitState === 'open') {
      state = 'circuit_open';
      message = metrics.lastError
        ? `Circuit open after ${metrics.consecutiveFailures} failures (${metrics.lastError})`
        : 'Circuit open after repeated upstream failures.';
    } else if (metrics.circuitState === 'half_open' || metrics.consecutiveFailures > 0) {
      state = 'degraded';
      message = metrics.lastError ?? 'Experiencing intermittent upstream errors.';
    } else {
      state = 'healthy';
      message = metrics.lastSuccessAt ? 'Operational' : 'Ready (awaiting first request)';
    }

    return {
      id: params.id,
      name: params.name,
      state,
      circuitState: metrics.circuitState,
      latencyMs: metrics.latencyMs,
      ttlMs: params.ttlMs,
      maxStaleMs: params.maxStaleMs,
      lastSuccessAt: metrics.lastSuccessAt,
      lastErrorAt: metrics.lastErrorAt,
      lastError: metrics.lastError,
      attribution: params.attribution,
      message,
    };
  }
}

export type ResilientFetchResult<T> =
  | {
      ok: true;
      data: T;
      stale: boolean;
      fetchedAt: string;
      fromCache: boolean;
    }
  | {
      ok: false;
      reason: 'unavailable' | 'circuit_open' | 'unconfigured' | 'disabled';
      error?: string;
    };

export interface FetchWithResilienceParams<T> {
  cache: ICacheStore;
  cacheKey: string;
  ttlMs: number;
  maxStaleMs: number;
  breaker: CircuitBreaker;
  fetcher: (signal: AbortSignal) => Promise<T>;
  inFlight?: Map<string, Promise<ResilientFetchResult<T>>>;
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  now?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  randomFn?: () => number;
  /** Optional hook notified when background SWR revalidation settles (useful in tests). */
  onBackgroundRevalidate?: (promise: Promise<void>) => void;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  // Strip any query string secrets (appid, key, token, api_key, map_key) defensively.
  return raw
    .replace(/(appid|api_key|apikey|token|key|map_key)=[^&\s]+/gi, '$1=[REDACTED]')
    .slice(0, 240);
}

function isRetryableError(err: unknown): boolean {
  if (err instanceof NonRetryableHttpError) {
    return false;
  }
  if (err instanceof RetryableHttpError) {
    return true;
  }
  // Network errors, TypeError from fetch, AbortError timeouts are retryable.
  return true;
}

/**
 * Executes an upstream fetch protected by:
 * 1. Fresh cache lookup
 * 2. Stale-While-Revalidate (returns cached entry immediately while refreshing in background if age < maxStaleMs)
 * 3. Hard max-stale cutoff (entries past maxStaleMs are evicted by ICacheStore and NEVER served on failure)
 * 4. Request coalescing (in-flight Map dedupe per cacheKey)
 * 5. Circuit breaker fast-fail
 * 6. Per-attempt AbortSignal timeout + exponential backoff with jitter
 */
export async function fetchWithResilience<T>(
  params: FetchWithResilienceParams<T>,
): Promise<ResilientFetchResult<T>> {
  const {
    cache,
    cacheKey,
    ttlMs,
    maxStaleMs,
    breaker,
    fetcher,
    inFlight,
    timeoutMs = 5000,
    maxRetries = 2,
    baseBackoffMs = 200,
    now = () => Date.now(),
    sleepFn = defaultSleep,
    randomFn = () => Math.random(),
    onBackgroundRevalidate,
  } = params;

  const cached = await cache.get<T>(cacheKey);

  if (cached && !cached.isStale) {
    return {
      ok: true,
      data: cached.value,
      stale: false,
      fetchedAt: new Date(cached.meta.fetchedAt).toISOString(),
      fromCache: true,
    };
  }

  const runLiveFetch = async (): Promise<ResilientFetchResult<T>> => {
    if (!breaker.canRequest()) {
      return {
        ok: false,
        reason: 'circuit_open',
        error: 'Upstream circuit breaker is open',
      };
    }

    let lastError: unknown;
    const totalAttempts = maxRetries + 1;

    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      const startedAt = now();

      try {
        const data = await fetcher(controller.signal);
        clearTimeout(timeoutId);

        const finishedAt = now();
        breaker.recordSuccess(finishedAt - startedAt);
        await cache.set(cacheKey, data, {
          ttlMs,
          maxStaleMs,
          fetchedAt: finishedAt,
        });

        return {
          ok: true,
          data,
          stale: false,
          fetchedAt: new Date(finishedAt).toISOString(),
          fromCache: false,
        };
      } catch (err) {
        clearTimeout(timeoutId);
        lastError = err;

        const retryable = isRetryableError(err);
        if (!retryable || attempt >= maxRetries) {
          break;
        }

        const retryAfterMs =
          err instanceof RetryableHttpError && err.retryAfterMs !== null
            ? Math.min(err.retryAfterMs, 5000)
            : null;
        const jitterFactor = 0.5 + randomFn() * 0.5;
        const delayMs =
          retryAfterMs ?? Math.round(baseBackoffMs * 2 ** attempt * jitterFactor);

        await sleepFn(delayMs);
      }
    }

    breaker.recordFailure(lastError);
    return {
      ok: false,
      reason: 'unavailable',
      error: sanitizeErrorMessage(lastError),
    };
  };

  const executeCoalesced = (): Promise<ResilientFetchResult<T>> => {
    if (!inFlight) {
      return runLiveFetch();
    }
    const existing = inFlight.get(cacheKey);
    if (existing) {
      return existing;
    }
    const promise = runLiveFetch().finally(() => {
      inFlight.delete(cacheKey);
    });
    inFlight.set(cacheKey, promise);
    return promise;
  };

  // Stale-While-Revalidate: cached entry is past ttlMs but still within hard maxStaleMs.
  if (cached && cached.isStale) {
    if (breaker.canRequest()) {
      const bgPromise = executeCoalesced()
        .then(() => undefined)
        .catch(() => undefined);
      onBackgroundRevalidate?.(bgPromise);
    }

    return {
      ok: true,
      data: cached.value,
      stale: true,
      fetchedAt: new Date(cached.meta.fetchedAt).toISOString(),
      fromCache: true,
    };
  }

  return executeCoalesced();
}

function parseRetryAfterHeader(header: string | null): number | null {
  if (!header) {
    return null;
  }
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }
  return null;
}

export async function httpFetchJson<T>(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetchFn(url, init);
  if (!response.ok) {
    const retryAfterMs = parseRetryAfterHeader(response.headers.get('retry-after'));
    if (response.status === 429 || response.status >= 500) {
      throw new RetryableHttpError(`Upstream HTTP ${response.status}`, response.status, retryAfterMs);
    }
    throw new NonRetryableHttpError(`Upstream HTTP ${response.status}`, response.status);
  }
  return (await response.json()) as T;
}

export async function httpFetchText(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit = {},
): Promise<string> {
  const response = await fetchFn(url, init);
  if (!response.ok) {
    const retryAfterMs = parseRetryAfterHeader(response.headers.get('retry-after'));
    if (response.status === 429 || response.status >= 500) {
      throw new RetryableHttpError(`Upstream HTTP ${response.status}`, response.status, retryAfterMs);
    }
    throw new NonRetryableHttpError(`Upstream HTTP ${response.status}`, response.status);
  }
  return response.text();
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
