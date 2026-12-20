import NodeCache from 'node-cache';

export interface CacheEntryMetadata {
  /** Epoch milliseconds when the value was fetched from its upstream source. */
  fetchedAt: number;
  /** Freshness window in milliseconds before stale-while-revalidate triggers. */
  ttlMs: number;
  /** Hard expiry ceiling in milliseconds after which the value is never served. */
  maxStaleMs: number;
}

export interface CacheSetOptions {
  ttlMs: number;
  maxStaleMs?: number;
  fetchedAt?: number;
}

export interface CacheGetResult<T> {
  value: T;
  meta: CacheEntryMetadata;
  isStale: boolean;
  ageMs: number;
}

export interface CacheStats {
  keys: number;
  hits: number;
  staleHits: number;
  misses: number;
  sets: number;
  deletes: number;
}

/**
 * Redis-ready asynchronous cache abstraction supporting
 * stale-while-revalidate and hard max-stale expiry metadata.
 */
export interface ICacheStore {
  get<T>(key: string): Promise<CacheGetResult<T> | null>;
  set<T>(key: string, value: T, options: CacheSetOptions): Promise<void>;
  delete(key: string): Promise<void>;
  stats(): Promise<CacheStats>;
}

interface CacheEnvelope<T> {
  value: T;
  meta: CacheEntryMetadata;
}

export interface NodeCacheStoreOptions {
  /** Background expired-key sweep interval in seconds (0 disables timer). */
  checkperiod?: number;
  /** Maximum number of keys retained in memory (-1 = unlimited). */
  maxKeys?: number;
  /** Injectable clock for deterministic testing. */
  now?: () => number;
}

export class NodeCacheStore implements ICacheStore {
  private readonly cache: NodeCache;
  private readonly now: () => number;
  private hits = 0;
  private staleHits = 0;
  private misses = 0;
  private sets = 0;
  private deletes = 0;

  constructor(options: NodeCacheStoreOptions = {}) {
    this.cache = new NodeCache({
      stdTTL: 0,
      checkperiod: options.checkperiod ?? 60,
      useClones: true,
      maxKeys: options.maxKeys ?? -1,
    });
    this.now = options.now ?? (() => Date.now());
  }

  async get<T>(key: string): Promise<CacheGetResult<T> | null> {
    const envelope = this.cache.get<CacheEnvelope<T>>(key);
    if (!envelope) {
      this.misses += 1;
      return null;
    }

    const ageMs = Math.max(0, this.now() - envelope.meta.fetchedAt);

    if (ageMs >= envelope.meta.maxStaleMs) {
      this.cache.del(key);
      this.misses += 1;
      return null;
    }

    const isStale = ageMs >= envelope.meta.ttlMs;
    this.hits += 1;
    if (isStale) {
      this.staleHits += 1;
    }

    return {
      value: envelope.value,
      meta: { ...envelope.meta },
      isStale,
      ageMs,
    };
  }

  async set<T>(key: string, value: T, options: CacheSetOptions): Promise<void> {
    if (!Number.isFinite(options.ttlMs) || options.ttlMs < 0) {
      throw new RangeError('Cache ttlMs must be a non-negative finite number.');
    }

    const maxStaleMs = options.maxStaleMs ?? options.ttlMs;
    if (!Number.isFinite(maxStaleMs) || maxStaleMs < options.ttlMs) {
      throw new RangeError('Cache maxStaleMs must be finite and >= ttlMs.');
    }

    const meta: CacheEntryMetadata = {
      fetchedAt: options.fetchedAt ?? this.now(),
      ttlMs: options.ttlMs,
      maxStaleMs,
    };

    const envelope: CacheEnvelope<T> = { value, meta };

    // Underlying node-cache TTL enforces memory cleanup at/after maxStaleMs.
    // Exact millisecond freshness and hard expiry are enforced on read in get().
    const ttlSeconds = maxStaleMs === 0 ? 1 : Math.max(1, Math.ceil(maxStaleMs / 1000));
    this.cache.set(key, envelope, ttlSeconds);
    this.sets += 1;
  }

  async delete(key: string): Promise<void> {
    const removed = this.cache.del(key);
    if (removed > 0) {
      this.deletes += removed;
    }
  }

  async stats(): Promise<CacheStats> {
    return {
      keys: this.cache.keys().length,
      hits: this.hits,
      staleHits: this.staleHits,
      misses: this.misses,
      sets: this.sets,
      deletes: this.deletes,
    };
  }

  close(): void {
    this.cache.close();
  }
}
