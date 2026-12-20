import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AdminUnitRecord, BoundariesManifest } from '@aeolus/shared-types';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
    unitId: 'DE',
    level: 0,
    iso2: 'DE',
    parentId: null,
    name: 'Germany',
    nameTr: 'Almanya',
    nameEn: 'Germany',
    searchKey: 'almanya',
    tier: 2,
    hasChildren: true,
    bbox: [5.87, 47.27, 15.04, 55.06],
    repPoint: [13.405, 52.52],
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
    unitId: 'TR:06:altindag',
    level: 2,
    iso2: 'TR',
    parentId: 'TR:06',
    name: 'Altındağ',
    nameTr: 'Altındağ',
    nameEn: 'Altındağ',
    searchKey: 'altindag',
    tier: 1,
    hasChildren: false,
    bbox: [32.84, 39.92, 33.03, 40.02],
    repPoint: [32.899, 39.961],
    repPointSource: 'polylabel',
    localizedLevelLabel: { tr: 'İlçe', en: 'District' },
  },
];

const FIXTURE_MANIFEST: BoundariesManifest = {
  generatedAt: '2026-12-20T00:00:00.000Z',
  version: '1.0.0',
  sources: [
    { name: 'Natural Earth', license: 'Public Domain' },
    { name: 'geoBoundaries gbOpen', license: 'CC BY 4.0' },
  ],
  counts: { adm0: 2, adm1: 2, adm2: 2 },
  files: {
    adm0: 'adm0.pmtiles',
    adm1: 'adm1.pmtiles',
    adm2_tr: 'adm2_tr.pmtiles',
  },
};

describe('Boundaries & PMTiles Byte-Range Routes', () => {
  let tempDataDir: string;
  let boundariesDir: string;
  const caches: NodeCacheStore[] = [];

  beforeEach(async () => {
    tempDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aeolus-boundaries-test-'));
    boundariesDir = path.join(tempDataDir, 'boundaries');
    await fs.mkdir(boundariesDir, { recursive: true });

    // Create deterministic 512-byte fixture file mimicking a PMTiles v3 header + payload.
    const fixtureBytes = Buffer.alloc(512);
    Buffer.from('PMTiles\x03', 'latin1').copy(fixtureBytes, 0);
    for (let i = 8; i < fixtureBytes.length; i += 1) {
      fixtureBytes[i] = i % 256;
    }

    await fs.writeFile(path.join(boundariesDir, 'adm0.pmtiles'), fixtureBytes);
    await fs.writeFile(
      path.join(boundariesDir, 'admin-index.json'),
      JSON.stringify(FIXTURE_UNITS),
      'utf8',
    );
    await fs.writeFile(
      path.join(boundariesDir, 'manifest.json'),
      JSON.stringify(FIXTURE_MANIFEST),
      'utf8',
    );
  });

  afterEach(async () => {
    while (caches.length > 0) {
      caches.pop()?.close();
    }
    await fs.rm(tempDataDir, { recursive: true, force: true });
  });

  function createTestApp(dataDir: string = tempDataDir) {
    const config = loadConfig({
      NODE_ENV: 'test',
      PORT: '3001',
      CORS_ORIGIN: 'http://localhost:5173',
      DATA_DIR: dataDir,
    });
    const cache = new NodeCacheStore({ checkperiod: 0 });
    caches.push(cache);
    const store = new BoundariesStore(path.join(dataDir, 'boundaries'));
    const logger = createLogger({ level: 'silent' });
    return { app: createApp({ config, cache, logger, boundariesStore: store, enableRemoteGeocode: false }), store };
  }

  describe('GET/HEAD /api/v1/tiles/:filename', () => {
    it('serves 206 Partial Content with Content-Range and exposed headers for Range: bytes=0-126', async () => {
      const { app } = createTestApp();

      const res = await request(app)
        .get('/api/v1/tiles/adm0.pmtiles')
        .set('Range', 'bytes=0-126')
        .buffer(true)
        .parse((response, callback) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => callback(null, Buffer.concat(chunks)));
        });

      expect(res.status).toBe(206);
      expect(res.headers['accept-ranges']).toBe('bytes');
      expect(res.headers['content-range']).toBe('bytes 0-126/512');
      expect(res.headers['content-length']).toBe('127');
      expect(res.headers['cache-control']).toBe('public, max-age=86400');
      expect(res.headers['etag']).toBeTruthy();
      expect(res.headers['access-control-expose-headers']).toContain('Content-Range');
      expect(res.headers['access-control-expose-headers']).toContain('Accept-Ranges');
      expect(Buffer.isBuffer(res.body)).toBe(true);
      expect((res.body as Buffer).length).toBe(127);
      expect((res.body as Buffer).subarray(0, 7).toString('latin1')).toBe('PMTiles');
    });

    it('supports HEAD requests with full metadata and no body', async () => {
      const { app } = createTestApp();

      const res = await request(app).head('/api/v1/tiles/adm0.pmtiles');

      expect(res.status).toBe(200);
      expect(res.headers['accept-ranges']).toBe('bytes');
      expect(res.headers['content-length']).toBe('512');
      expect(res.headers['etag']).toBeTruthy();
    });

    it('returns 416 Range Not Satisfiable for out-of-bounds byte ranges', async () => {
      const { app } = createTestApp();

      const res = await request(app)
        .get('/api/v1/tiles/adm0.pmtiles')
        .set('Range', 'bytes=900-1000');

      expect(res.status).toBe(416);
      expect(res.headers['content-range']).toBe('bytes */512');
    });

    it('rejects path traversal and disallowed filenames with 400', async () => {
      const { app } = createTestApp();

      const badFilenames = [
        '..%2Fsecret.json',
        '..%5Csecret.json',
        'UPPER.pmtiles',
        'secret.env',
        'adm0.pmtiles.bak',
      ];

      for (const name of badFilenames) {
        const res = await request(app).get(`/api/v1/tiles/${name}`);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('invalid_tile_filename');
      }
    });
  });

  describe('GET /api/v1/boundaries/manifest', () => {
    it('returns manifest.json when present', async () => {
      const { app } = createTestApp();
      const res = await request(app).get('/api/v1/boundaries/manifest');

      expect(res.status).toBe(200);
      expect(res.body).toEqual(FIXTURE_MANIFEST);
    });

    it('returns 503 boundaries_unavailable when artifacts are missing', async () => {
      const missingDir = path.join(tempDataDir, 'does-not-exist');
      const { app } = createTestApp(missingDir);

      const res = await request(app).get('/api/v1/boundaries/manifest');
      expect(res.status).toBe(503);
      expect(res.body.error).toBe('boundaries_unavailable');
    });
  });

  describe('GET /api/v1/boundaries/children', () => {
    it('returns sorted ADM0 countries when parentId is omitted or world', async () => {
      const { app } = createTestApp();

      const resOmitted = await request(app).get('/api/v1/boundaries/children');
      expect(resOmitted.status).toBe(200);
      expect(resOmitted.body.parentId).toBe('world');
      expect(resOmitted.body.count).toBe(2);
      expect((resOmitted.body.items as AdminUnitRecord[]).map((u) => u.unitId)).toEqual(['DE', 'TR']);

      const resWorld = await request(app).get('/api/v1/boundaries/children?parentId=world');
      expect(resWorld.status).toBe(200);
      expect(resWorld.body.count).toBe(2);
    });

    it('returns direct ADM1 and ADM2 children sorted alphabetically in Turkish locale', async () => {
      const { app } = createTestApp();

      const trChildren = await request(app).get('/api/v1/boundaries/children?parentId=TR');
      expect(trChildren.status).toBe(200);
      expect(trChildren.body.parentId).toBe('TR');
      expect(trChildren.body.count).toBe(2);
      expect((trChildren.body.items as AdminUnitRecord[]).map((u) => u.unitId)).toEqual([
        'TR:06',
        'TR:34',
      ]);

      const ankaraChildren = await request(app).get('/api/v1/boundaries/children?parentId=TR:06');
      expect(ankaraChildren.status).toBe(200);
      expect(ankaraChildren.body.count).toBe(2);
      expect((ankaraChildren.body.items as AdminUnitRecord[]).map((u) => u.unitId)).toEqual([
        'TR:06:altindag',
        'TR:06:cankaya',
      ]);
    });
  });

  describe('GET /api/v1/boundaries/unit/:unitId', () => {
    it('returns unit details, ordered ancestor chain (ADM0 -> parent), and childrenCount', async () => {
      const { app } = createTestApp();

      const res = await request(app).get('/api/v1/boundaries/unit/TR:06:cankaya');
      expect(res.status).toBe(200);
      expect(res.body.unit.unitId).toBe('TR:06:cankaya');
      expect(res.body.unit.name).toBe('Çankaya');
      expect((res.body.ancestors as AdminUnitRecord[]).map((a) => a.unitId)).toEqual([
        'TR',
        'TR:06',
      ]);
      expect(res.body.childrenCount).toBe(0);

      const ankaraRes = await request(app).get('/api/v1/boundaries/unit/TR:06');
      expect(ankaraRes.status).toBe(200);
      expect((ankaraRes.body.ancestors as AdminUnitRecord[]).map((a) => a.unitId)).toEqual(['TR']);
      expect(ankaraRes.body.childrenCount).toBe(2);
    });

    it('returns 404 for unknown unitId and 503 when artifacts are missing', async () => {
      const { app } = createTestApp();
      const missingUnit = await request(app).get('/api/v1/boundaries/unit/ZZ:99');
      expect(missingUnit.status).toBe(404);
      expect(missingUnit.body.error).toBe('unit_not_found');

      const missingDir = path.join(tempDataDir, 'missing-artifacts');
      const { app: unavailableApp } = createTestApp(missingDir);
      const unavailableRes = await request(unavailableApp).get('/api/v1/boundaries/unit/TR:06');
      expect(unavailableRes.status).toBe(503);
      expect(unavailableRes.body.error).toBe('boundaries_unavailable');
    });
  });
});
