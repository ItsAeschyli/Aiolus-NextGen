import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AdminUnitRecord, GeocodeResult } from '@aiolus/shared-types';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { BoundariesStore } from '../boundaries/store.js';
import { NodeCacheStore } from '../cache/cache.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';

const FIXTURE_UNITS: AdminUnitRecord[] = [
  {
    unitId: 'TR',
    level: 0,
    iso2: 'TR',
    parentId: null,
    name: 'Türkiye',
    nameTr: 'Türkiye',
    nameEn: 'Türkiye',
    searchKey: 'turkiye',
    tier: 1,
    hasChildren: true,
    bbox: [25.66, 35.81, 44.83, 42.11],
    repPoint: [32.8597, 39.9334],
    repPointSource: 'urban_center',
    localizedLevelLabel: { tr: 'Ülke', en: 'Country' },
  },
  {
    unitId: 'TR:34',
    level: 1,
    iso2: 'TR',
    parentId: 'TR',
    name: 'İstanbul',
    nameTr: 'İstanbul',
    nameEn: 'Istanbul',
    searchKey: 'istanbul',
    tier: 1,
    hasChildren: true,
    bbox: [27.97, 40.8, 29.95, 41.58],
    repPoint: [28.9784, 41.0082],
    repPointSource: 'urban_center',
    localizedLevelLabel: { tr: 'İl', en: 'Province' },
  },
  {
    unitId: 'TR:06',
    level: 1,
    iso2: 'TR',
    parentId: 'TR',
    name: 'Ankara',
    nameTr: 'Ankara',
    nameEn: 'Ankara',
    searchKey: 'ankara',
    tier: 1,
    hasChildren: true,
    bbox: [30.86, 38.71, 34.02, 40.71],
    repPoint: [32.8597, 39.9334],
    repPointSource: 'urban_center',
    localizedLevelLabel: { tr: 'İl', en: 'Province' },
  },
  {
    unitId: 'TR:06:cankaya',
    level: 2,
    iso2: 'TR',
    parentId: 'TR:06',
    name: 'Çankaya',
    nameTr: 'Çankaya',
    nameEn: 'Çankaya',
    searchKey: 'cankaya',
    tier: 1,
    hasChildren: false,
    bbox: [32.78, 39.81, 32.97, 39.94],
    repPoint: [32.8627, 39.9035],
    repPointSource: 'polylabel',
    localizedLevelLabel: { tr: 'İlçe', en: 'District' },
  },
  {
    unitId: 'TR:76',
    level: 1,
    iso2: 'TR',
    parentId: 'TR',
    name: 'Iğdır',
    nameTr: 'Iğdır',
    nameEn: 'Iğdır',
    searchKey: 'igdir',
    tier: 1,
    hasChildren: true,
    bbox: [43.25, 39.62, 44.83, 40.1],
    repPoint: [44.045, 39.9237],
    repPointSource: 'urban_center',
    localizedLevelLabel: { tr: 'İl', en: 'Province' },
  },
];

describe('GET /api/v1/geocode (Turkish-Aware Search + Open-Meteo Fallback)', () => {
  let tempDataDir: string;
  const caches: NodeCacheStore[] = [];

  beforeEach(async () => {
    tempDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiolus-geocode-test-'));
    const boundariesDir = path.join(tempDataDir, 'boundaries');
    await fs.mkdir(boundariesDir, { recursive: true });
    await fs.writeFile(
      path.join(boundariesDir, 'admin-index.json'),
      JSON.stringify(FIXTURE_UNITS),
      'utf8',
    );
  });

  afterEach(async () => {
    while (caches.length > 0) {
      caches.pop()?.close();
    }
    await fs.rm(tempDataDir, { recursive: true, force: true });
  });

  function createTestApp(fetchImpl: typeof fetch) {
    const config = loadConfig({
      NODE_ENV: 'test',
      PORT: '3001',
      CORS_ORIGIN: 'http://localhost:5173',
      DATA_DIR: tempDataDir,
    });
    const cache = new NodeCacheStore({ checkperiod: 0 });
    caches.push(cache);
    const store = new BoundariesStore(path.join(tempDataDir, 'boundaries'));
    const logger = createLogger({ level: 'silent' });
    return createApp({
      config,
      cache,
      logger,
      boundariesStore: store,
      fetchImpl,
      enableRemoteGeocode: true,
    });
  }

  it('matches Turkish diacritics (cankaya -> Çankaya, İstanbul -> İstanbul) and deduplicates Open-Meteo overlap', async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('cankaya')) {
        return new Response(
          JSON.stringify({
            results: [
              // Duplicate of local admin Çankaya — should be deduplicated
              {
                id: 323786,
                name: 'Çankaya',
                latitude: 39.9035,
                longitude: 32.8627,
                country_code: 'TR',
                country: 'Türkiye',
                admin1: 'Ankara',
              },
              // Additional neighborhood/village — should be merged after local match
              {
                id: 999001,
                name: 'Çankaya Mahallesi',
                latitude: 39.895,
                longitude: 32.86,
                country_code: 'TR',
                country: 'Türkiye',
                admin1: 'Ankara',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const app = createTestApp(mockFetch);

    const cankayaRes = await request(app).get('/api/v1/geocode?q=cankaya&lang=tr');
    expect(cankayaRes.status).toBe(200);
    const cankayaResults = cankayaRes.body.results as GeocodeResult[];
    expect(cankayaResults.length).toBe(2);
    expect(cankayaResults[0]).toMatchObject({
      unitId: 'TR:06:cankaya',
      name: 'Çankaya',
      displayName: 'Çankaya, Ankara, Türkiye',
      adminLabel: 'İlçe',
      iso2: 'TR',
      level: 2,
      source: 'local_admin',
    });
    expect(cankayaResults[1]).toMatchObject({
      name: 'Çankaya Mahallesi',
      source: 'open_meteo',
      iso2: 'TR',
    });

    // Second identical call should hit the 24h cache without calling fetch again
    const cachedRes = await request(app).get('/api/v1/geocode?q=cankaya&lang=tr');
    expect(cachedRes.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Uppercase dotted Turkish İ -> İstanbul
    const istanbulRes = await request(app).get(
      `/api/v1/geocode?q=${encodeURIComponent('İstanbul')}&lang=tr`,
    );
    expect(istanbulRes.status).toBe(200);
    const istanbulResults = istanbulRes.body.results as GeocodeResult[];
    expect(istanbulResults[0]).toMatchObject({
      unitId: 'TR:34',
      name: 'İstanbul',
      adminLabel: 'İl',
      source: 'local_admin',
    });
  });

  it('degrades gracefully to local admin results when Open-Meteo is offline or fails', async () => {
    const failingFetch = vi.fn(async () => {
      throw new Error('Network offline');
    }) as unknown as typeof fetch;

    const app = createTestApp(failingFetch);

    const res = await request(app).get('/api/v1/geocode?q=igdir&lang=tr');
    expect(res.status).toBe(200);
    const results = res.body.results as GeocodeResult[];
    expect(results.length).toBe(1);
    expect(results[0]).toMatchObject({
      unitId: 'TR:76',
      name: 'Iğdır',
      source: 'local_admin',
    });
  });

  it('rejects empty, oversized, or invalid query parameters with 400', async () => {
    const mockFetch = vi.fn() as unknown as typeof fetch;
    const app = createTestApp(mockFetch);

    const invalidRequests = [
      '/api/v1/geocode',
      '/api/v1/geocode?q=',
      `/api/v1/geocode?q=${'a'.repeat(101)}`,
      '/api/v1/geocode?q=ankara&lang=fr',
      '/api/v1/geocode?q=ankara&ageGroup=older_adult',
    ];

    for (const url of invalidRequests) {
      const res = await request(app).get(url);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_query');
    }

    expect(mockFetch).not.toHaveBeenCalled();
  });
});
