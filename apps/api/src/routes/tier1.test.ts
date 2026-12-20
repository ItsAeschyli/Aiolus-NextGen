import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PoisResponse, Tier1ContextResponse } from '@aiolus/shared-types';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Era5ClimatologyStore } from '../adapters/era5.js';
import { createApp } from '../app.js';
import { BoundariesStore } from '../boundaries/store.js';
import { NodeCacheStore } from '../cache/cache.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import { Tier1Store, resetTier1StoreForTests } from '../tier1/store.js';

// Minimal valid 1x1 transparent PNG
const MINIMAL_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

const FIXTURE_GENERATED_AT = '2026-12-20T08:20:00.000Z';

describe('M6 Tier-1 Türkiye Context, POIs & Raster Overlay Tiles Routes', () => {
  let tempDir: string;
  let tier1Dir: string;
  const caches: NodeCacheStore[] = [];

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiolus-tier1-test-'));
    tier1Dir = path.join(tempDir, 'tier1-turkey');
    const demTileDir = path.join(tier1Dir, 'tiles', 'dem_slope', '5', '18');
    await fs.mkdir(demTileDir, { recursive: true });

    await fs.writeFile(
      path.join(tier1Dir, 'manifest.json'),
      JSON.stringify({
        generatedAt: FIXTURE_GENERATED_AT,
        coverage: 'TR',
        bounds: [25.5, 35.8, 44.8, 42.2],
        layers: [
          {
            id: 'dem_slope',
            name: 'Copernicus DEM Elevation & Slope',
            availability: 'available',
            generatedAt: FIXTURE_GENERATED_AT,
            source: 'Copernicus DEM GLO-30/90 via Open-Meteo Elevation',
            tileTemplate: '/api/v1/tiles/raster/dem_slope/{z}/{x}/{y}.png',
            minZoom: 4,
            maxZoom: 6,
            bounds: [25.5, 35.8, 44.8, 42.2],
          },
          {
            id: 'osm_context',
            name: 'OSM Cooling, Shelter & Infrastructure',
            availability: 'available',
            generatedAt: FIXTURE_GENERATED_AT,
            source: 'OpenStreetMap contributors (ODbL)',
          },
          {
            id: 'sentinel3_lst',
            name: 'Sentinel-3 SLSTR Land Surface Temp',
            availability: 'unavailable',
            generatedAt: null,
            source: 'Copernicus Data Space Ecosystem',
            note: 'Configure CDSE_CLIENT_ID and CDSE_CLIENT_SECRET',
          },
        ],
      }),
      'utf8',
    );

    await fs.writeFile(
      path.join(tier1Dir, 'context_tr.json'),
      JSON.stringify({
        generatedAt: FIXTURE_GENERATED_AT,
        bounds: [25.5, 35.8, 44.8, 42.2],
        units: {
          'TR:06': {
            lat: 39.93,
            lon: 32.86,
            elevationM: 892,
            slopePct: 3.4,
            lstAnomalyC: null,
            imperviousFraction: null,
            greenFraction: null,
            distanceToWaterM: 640,
            distanceToMajorRoadM: 180,
          },
        },
      }),
      'utf8',
    );

    await fs.writeFile(
      path.join(tier1Dir, 'pois_tr.json'),
      JSON.stringify({
        generatedAt: FIXTURE_GENERATED_AT,
        source: 'OpenStreetMap contributors (ODbL)',
        items: [
          {
            id: 'osm:node:1001',
            name: 'Kuğulu Park',
            category: 'park',
            lat: 39.9025,
            lon: 32.8602,
            city: 'Ankara',
            address: 'Tunalı Hilmi Cd.',
          },
          {
            id: 'osm:node:1002',
            name: 'Ankara Şehir Hastanesi Acil',
            category: 'hospital',
            lat: 39.915,
            lon: 32.845,
            city: 'Ankara',
          },
          {
            id: 'osm:node:1003',
            name: 'Uzak Park (İzmir)',
            category: 'park',
            lat: 38.42,
            lon: 27.14,
            city: 'İzmir',
          },
        ],
      }),
      'utf8',
    );

    await fs.writeFile(path.join(demTileDir, '12.png'), MINIMAL_PNG);
  });

  afterEach(async () => {
    resetTier1StoreForTests();
    while (caches.length > 0) {
      caches.pop()?.close();
    }
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  function buildApp(fetchImpl?: typeof fetch) {
    const config = loadConfig({
      NODE_ENV: 'test',
      PORT: '3001',
      CORS_ORIGIN: 'http://localhost:5173',
      DATA_DIR: tempDir,
    });
    const cache = new NodeCacheStore({ checkperiod: 0 });
    caches.push(cache);
    const app = createApp({
      config,
      cache,
      logger: createLogger({ level: 'silent' }),
      boundariesStore: new BoundariesStore(path.join(tempDir, 'boundaries')),
      era5Store: new Era5ClimatologyStore(path.join(tempDir, 'era5')),
      tier1Store: new Tier1Store(tier1Dir),
      fetchImpl,
      sleepFn: async () => undefined,
    });
    return { app };
  }

  describe('GET /api/v1/tier1/context', () => {
    it('returns real elevation, slope, OSM proximity, layers, and generatedAt inside Türkiye Tier 1', async () => {
      const { app } = buildApp();
      const res = await request(app).get('/api/v1/tier1/context?lat=39.92077&lon=32.85411&iso=TR');

      expect(res.status).toBe(200);
      const body = res.body as Tier1ContextResponse;
      expect(body.insideTier1).toBe(true);
      expect(body.availability).toBe('available');
      expect(body.generatedAt).toBe(FIXTURE_GENERATED_AT);
      expect(body.elevationM).toBe(892);
      expect(body.slopePct).toBe(3.4);
      expect(body.distanceToWaterM).toBe(640);
      expect(body.distanceToMajorRoadM).toBe(180);
      expect(body.lstAnomalyC).toBeNull();
      // 3 manifest layers + synthesized global keyless nasa_gibs_lst
      expect(body.layers.length).toBe(4);
      expect(body.layers.some((l) => l.id === 'nasa_gibs_lst' && l.availability === 'available')).toBe(
        true,
      );
      // Quantized coords (not raw 39.92077)
      expect(body.coord.lat).not.toBe(39.92077);
    });

    it('returns availability unavailable_outside_tier1 cleanly with HTTP 200 outside Türkiye (London & NYC)', async () => {
      const { app } = buildApp();

      const london = await request(app).get('/api/v1/tier1/context?lat=51.5074&lon=-0.1278&iso=GB');
      expect(london.status).toBe(200);
      expect(london.body).toMatchObject({
        insideTier1: false,
        availability: 'unavailable_outside_tier1',
        elevationM: null,
        slopePct: null,
      });

      const nyc = await request(app).get('/api/v1/tier1/context?lat=40.7128&lon=-74.006&iso=US');
      expect(nyc.status).toBe(200);
      expect(nyc.body.availability).toBe('unavailable_outside_tier1');
    });
  });

  describe('GET /api/v1/pois', () => {
    it('serves pre-processed Tier-1 OSM POIs sorted by distance without hitting Overpass', async () => {
      const mockFetch = vi.fn() as unknown as typeof fetch;
      const { app } = buildApp(mockFetch);

      const res = await request(app).get('/api/v1/pois?lat=39.915&lon=32.85&radius=3000');
      expect(res.status).toBe(200);
      const body = res.body as PoisResponse;
      expect(body.availability).toBe('available');
      expect(body.source).toBe('tier1_osm');
      expect(body.generatedAt).toBe(FIXTURE_GENERATED_AT);
      expect(body.items.length).toBe(2);
      expect(body.items[0]?.name).toBe('Ankara Şehir Hastanesi Acil');
      expect(body.items[1]?.name).toBe('Kuğulu Park');
      expect((body.items[0]?.distanceM ?? 9999) <= (body.items[1]?.distanceM ?? 0)).toBe(true);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('rejects radius > 5000 or < 500 with HTTP 400', async () => {
      const { app } = buildApp();

      const tooBig = await request(app).get('/api/v1/pois?lat=39.915&lon=32.85&radius=10000');
      expect(tooBig.status).toBe(400);
      expect(tooBig.body.error).toBe('invalid_query');

      const tooSmall = await request(app).get('/api/v1/pois?lat=39.915&lon=32.85&radius=100');
      expect(tooSmall.status).toBe(400);
    });

    it('falls back to tightly bounded Overpass outside pre-processed city coverage and degrades gracefully when offline', async () => {
      const mockOverpass = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        const bodyText = String(init?.body ?? '');
        expect(decodeURIComponent(bodyText)).toContain('around:2500,');
        return new Response(
          JSON.stringify({
            elements: [
              {
                type: 'node',
                id: 777,
                lat: 51.511,
                lon: -0.121,
                tags: { amenity: 'hospital', name: 'Central London Hospital' },
              },
              {
                type: 'way',
                id: 778,
                center: { lat: 51.513, lon: -0.123 },
                tags: { leisure: 'park', name: 'Lincoln Park' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as unknown as typeof fetch;

      const { app } = buildApp(mockOverpass);
      const liveRes = await request(app).get('/api/v1/pois?lat=51.51&lon=-0.12&radius=2500');
      expect(liveRes.status).toBe(200);
      expect(liveRes.body.source).toBe('overpass_live');
      expect(liveRes.body.availability).toBe('available');
      expect(liveRes.body.items.length).toBe(2);
      expect(mockOverpass).toHaveBeenCalledTimes(1);

      // Second identical request should hit 12h cache
      const cachedRes = await request(app).get('/api/v1/pois?lat=51.51&lon=-0.12&radius=2500');
      expect(cachedRes.status).toBe(200);
      expect(mockOverpass).toHaveBeenCalledTimes(1);

      // Offline Overpass degrades gracefully with HTTP 200 unavailable
      const failingFetch = vi.fn(async () => {
        throw new Error('offline');
      }) as unknown as typeof fetch;
      const { app: offlineApp } = buildApp(failingFetch);
      const offlineRes = await request(offlineApp).get('/api/v1/pois?lat=48.85&lon=2.35&radius=2000');
      expect(offlineRes.status).toBe(200);
      expect(offlineRes.body).toMatchObject({
        availability: 'unavailable',
        source: 'unavailable',
        items: [],
      });
    });
  });

  describe('GET /api/v1/tiles/raster/:layer/:z/:x/:y.png', () => {
    it('serves existing PNG tile with image/png, Cache-Control, and X-Aiolus-Generated-At', async () => {
      const { app } = buildApp();
      const res = await request(app)
        .get('/api/v1/tiles/raster/dem_slope/5/18/12.png')
        .buffer(true)
        .parse((response, callback) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => callback(null, Buffer.concat(chunks)));
        });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('image/png');
      expect(res.headers['cache-control']).toBe('public, max-age=86400');
      expect(res.headers['x-aiolus-generated-at']).toBe(FIXTURE_GENERATED_AT);
      expect(Buffer.isBuffer(res.body)).toBe(true);
      expect((res.body as Buffer).subarray(0, 4).toString('hex')).toBe('89504e47');
    });

    it('returns 204 No Content for out-of-coverage tiles so MapLibre never logs 404 errors', async () => {
      const { app } = buildApp();
      const res = await request(app).get('/api/v1/tiles/raster/dem_slope/5/1/1.png');
      expect(res.status).toBe(204);
    });

    it('rejects invalid layer names, out-of-range zoom, and path traversal with HTTP 400', async () => {
      const { app } = buildApp();
      const badUrls = [
        '/api/v1/tiles/raster/evil_layer/5/18/12.png',
        '/api/v1/tiles/raster/..%2Fsecret/5/18/12.png',
        '/api/v1/tiles/raster/dem_slope/15/18/12.png',
        '/api/v1/tiles/raster/dem_slope/5/18/..%2F12.png',
        '/api/v1/tiles/raster/dem_slope/5/18/12.jpg',
      ];

      for (const url of badUrls) {
        const res = await request(app).get(url);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('invalid_raster_tile');
      }
    });
  });

  describe('Status & Hazard enrichment integration', () => {
    it('exposes tier1GeneratedAt and tier1Layers (incl. nasa_gibs_lst) in GET /api/v1/status', async () => {
      const { app } = buildApp();
      const res = await request(app).get('/api/v1/status');
      expect(res.status).toBe(200);
      expect(res.body.artifacts.tier1GeneratedAt).toBe(FIXTURE_GENERATED_AT);
      expect(res.body.artifacts.tier1Layers).toHaveLength(4);
    });

    it('enriches Türkiye point hazards with Tier-1 slope, water proximity, and road proximity', async () => {
      const mockFetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('api.open-meteo.com/v1/forecast')) {
          return new Response(
            JSON.stringify({
              latitude: 39.915,
              longitude: 32.85,
              hourly: { time: ['2026-07-15T12:00'], temperature_2m: [31], precipitation: [2] },
              daily: { time: ['2026-07-15'], temperature_2m_min: [18], temperature_2m_max: [32] },
            }),
            { status: 200 },
          );
        }
        if (url.includes('air-quality-api.open-meteo.com/v1/air-quality')) {
          return new Response(
            JSON.stringify({
              latitude: 39.915,
              longitude: 32.85,
              hourly: { time: ['2026-07-15T12:00'], pm2_5: [14] },
            }),
            { status: 200 },
          );
        }
        if (url.includes('flood-api.open-meteo.com/v1/flood')) {
          return new Response(
            JSON.stringify({
              latitude: 39.915,
              longitude: 32.85,
              daily: { time: ['2026-07-15'], river_discharge: [10], river_discharge_median: [10] },
            }),
            { status: 200 },
          );
        }
        if (url.includes('api.open-meteo.com/v1/elevation')) {
          return new Response(JSON.stringify({ elevation: [890] }), { status: 200 });
        }
        return new Response(JSON.stringify({ features: [] }), { status: 200 });
      }) as unknown as typeof fetch;

      const { app } = buildApp(mockFetch);
      const res = await request(app).get('/api/v1/hazard/point?lat=39.92&lon=32.85&iso=TR');
      expect(res.status).toBe(200);
      expect(res.body.hazards.flood.metrics.slopePct).toBe(3.4);
      expect(res.body.hazards.flood.metrics.distanceToWaterM).toBe(640);
      expect(res.body.hazards.air.metrics.distanceToMajorRoadM).toBe(180);
    });
  });
});
