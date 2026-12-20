import { describe, it, expect, afterEach } from 'vitest';
import { NodeCacheStore } from './cache.js';

describe('NodeCacheStore', () => {
  const stores: NodeCacheStore[] = [];

  function createStore(initialTime = 1_700_000_000_000) {
    let currentTime = initialTime;
    const store = new NodeCacheStore({
      checkperiod: 0,
      now: () => currentTime,
    });
    stores.push(store);
    return {
      store,
      advance: (ms: number) => {
        currentTime += ms;
      },
      now: () => currentTime,
    };
  }

  afterEach(() => {
    while (stores.length > 0) {
      stores.pop()?.close();
    }
  });

  it('returns null on cache miss and tracks miss stats', async () => {
    const { store } = createStore();

    const result = await store.get('missing-key');
    expect(result).toBeNull();

    const stats = await store.stats();
    expect(stats).toEqual({
      keys: 0,
      hits: 0,
      staleHits: 0,
      misses: 1,
      sets: 0,
      deletes: 0,
    });
  });

  it('serves fresh values before ttlMs expires', async () => {
    const { store, advance, now } = createStore();
    const fetchedAt = now();

    await store.set('forecast:39.915:32.850', { tempC: 24.5 }, { ttlMs: 60_000, maxStaleMs: 300_000 });
    advance(30_000);

    const result = await store.get<{ tempC: number }>('forecast:39.915:32.850');
    expect(result).not.toBeNull();
    expect(result?.value).toEqual({ tempC: 24.5 });
    expect(result?.isStale).toBe(false);
    expect(result?.ageMs).toBe(30_000);
    expect(result?.meta).toEqual({
      fetchedAt,
      ttlMs: 60_000,
      maxStaleMs: 300_000,
    });

    const stats = await store.stats();
    expect(stats.hits).toBe(1);
    expect(stats.staleHits).toBe(0);
    expect(stats.sets).toBe(1);
  });

  it('serves stale values between ttlMs and maxStaleMs for stale-while-revalidate', async () => {
    const { store, advance } = createStore();

    await store.set('aq:39.915:32.850', { pm25: 12.1 }, { ttlMs: 60_000, maxStaleMs: 300_000 });
    advance(120_000);

    const result = await store.get<{ pm25: number }>('aq:39.915:32.850');
    expect(result).not.toBeNull();
    expect(result?.value).toEqual({ pm25: 12.1 });
    expect(result?.isStale).toBe(true);
    expect(result?.ageMs).toBe(120_000);

    const stats = await store.stats();
    expect(stats.hits).toBe(1);
    expect(stats.staleHits).toBe(1);
    expect(stats.misses).toBe(0);
  });

  it('hard-expires and evicts entries once maxStaleMs is reached', async () => {
    const { store, advance } = createStore();

    await store.set('flood:39.915:32.850', { discharge: 42 }, { ttlMs: 60_000, maxStaleMs: 300_000 });
    advance(300_000);

    const result = await store.get('flood:39.915:32.850');
    expect(result).toBeNull();

    const stats = await store.stats();
    expect(stats.keys).toBe(0);
    expect(stats.misses).toBe(1);
    expect(stats.hits).toBe(0);
  });

  it('deletes entries and rejects invalid ttl/maxStale options', async () => {
    const { store } = createStore();

    await store.set('k1', 'v1', { ttlMs: 10_000, maxStaleMs: 20_000 });
    await store.delete('k1');

    expect(await store.get('k1')).toBeNull();
    const stats = await store.stats();
    expect(stats.deletes).toBe(1);

    await expect(store.set('bad1', 'x', { ttlMs: -1 })).rejects.toThrow(RangeError);
    await expect(store.set('bad2', 'x', { ttlMs: 10_000, maxStaleMs: 5_000 })).rejects.toThrow(RangeError);
  });
});
