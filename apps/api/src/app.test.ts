import { quantizeCoord } from '@aeolus/shared-types';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { NodeCacheStore } from './cache/cache.js';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';

function createHermeticFetch(): typeof fetch {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('api.open-meteo.com/v1/forecast')) {
      return new Response(
        JSON.stringify({
          latitude: 39.915,
          longitude: 32.85,
          hourly: {
            time: ['2026-07-15T12:00'],
            temperature_2m: [31.5],
            apparent_temperature: [32.0],
            relative_humidity_2m: [35],
            dew_point_2m: [14.0],
            wind_speed_10m: [14.4],
            wind_gusts_10m: [25.0],
            wind_direction_10m: [270],
            wind_speed_500hPa: [54.0],
            wind_direction_500hPa: [270],
            precipitation: [0],
            rain: [0],
            soil_moisture_0_to_1cm: [0.15],
            soil_moisture_3_to_9cm: [0.18],
            cape: [250],
            lifted_index: [1.0],
            convective_inhibition: [-20],
            freezing_level_height: [4200],
            shortwave_radiation: [820],
            uv_index: [8.2],
          },
          daily: {
            time: ['2026-07-15'],
            temperature_2m_min: [18.5],
            temperature_2m_max: [33.0],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('air-quality-api.open-meteo.com/v1/air-quality')) {
      return new Response(
        JSON.stringify({
          latitude: 39.915,
          longitude: 32.85,
          hourly: {
            time: ['2026-07-15T12:00'],
            pm2_5: [14.2],
            pm10: [24.0],
            ozone: [68.0],
            nitrogen_dioxide: [18.0],
            aerosol_optical_depth: [0.18],
            us_aqi: [55],
            european_aqi: [32],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('flood-api.open-meteo.com/v1/flood')) {
      return new Response(
        JSON.stringify({
          latitude: 39.915,
          longitude: 32.85,
          daily: {
            time: ['2026-07-15'],
            river_discharge: [12.0],
            river_discharge_mean: [11.0],
            river_discharge_median: [10.0],
            river_discharge_max: [15.0],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('api.open-meteo.com/v1/elevation')) {
      return new Response(JSON.stringify({ elevation: [890] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('gdacs.org')) {
      return new Response(JSON.stringify({ features: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

describe('Aeolus API core routes, security headers, and privacy redaction', () => {
  const caches: NodeCacheStore[] = [];

  function buildTestApp(envOverrides: NodeJS.ProcessEnv = {}) {
    const config = loadConfig({
      NODE_ENV: 'test',
      PORT: '3001',
      CORS_ORIGIN: 'http://localhost:5173',
      ENABLE_MGM_PROXY: 'true',
      DATA_DIR: './data/generated',
      ...envOverrides,
    });
    const cache = new NodeCacheStore({ checkperiod: 0 });
    caches.push(cache);
    const logger = createLogger({ level: 'silent' });
    return createApp({
      config,
      cache,
      logger,
      fetchImpl: createHermeticFetch(),
      sleepFn: async () => undefined,
      now: () => Date.parse('2026-07-15T12:00:00Z'),
    });
  }

  afterEach(() => {
    while (caches.length > 0) {
      caches.pop()?.close();
    }
  });

  describe('GET /api/v1/health', () => {
    it('returns 200 ok with service metadata and strict security headers', async () => {
      const app = buildTestApp();
      const res = await request(app).get('/api/v1/health');

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: 'ok',
        service: 'aeolus-api',
        version: '0.1.0',
      });
      expect(typeof res.body.timestamp).toBe('string');
      expect(Number.isNaN(Date.parse(res.body.timestamp))).toBe(false);
      expect(res.headers['content-security-policy']).toContain("default-src 'none'");
      expect(res.headers['x-powered-by']).toBeUndefined();
    });
  });

  describe('GET /api/v1/status', () => {
    it('lists all 11 live providers with accurate states, cache stats, artifacts, and zero secret leakage', async () => {
      const secretKey = 'super-secret-owm-key-do-not-leak';
      const app = buildTestApp({
        ENABLE_MGM_PROXY: 'false',
        OWM_API_KEY: secretKey,
      });

      const res = await request(app).get('/api/v1/status');
      expect(res.status).toBe(200);
      expect(res.text).not.toContain(secretKey);
      expect(res.body.status).toBe('ok');

      const providerIds = (res.body.providers as Array<{ id: string; state: string }>).map((p) => p.id);
      expect(providerIds).toEqual([
        'open-meteo-forecast',
        'open-meteo-aq',
        'open-meteo-flood',
        'open-meteo-elevation',
        'noaa-gfs',
        'nasa-geos5',
        'met-norway',
        'sensor-community',
        'mgm-proxy',
        'owm',
        'openaq',
        'firms',
        'warnings-meteoalarm',
        'warnings-nws',
        'warnings-gdacs',
      ]);

      const stateById = Object.fromEntries(
        (res.body.providers as Array<{ id: string; state: string }>).map((p) => [p.id, p.state]),
      );
      expect(stateById['open-meteo-forecast']).toBe('healthy');
      expect(stateById['noaa-gfs']).toBe('healthy');
      expect(stateById['nasa-geos5']).toBe('healthy');
      expect(stateById['met-norway']).toBe('healthy');
      expect(stateById['sensor-community']).toBe('healthy');
      expect(stateById['firms']).toBe('healthy'); // Keyless public 24h CSV fallback
      expect(stateById['mgm-proxy']).toBe('disabled');
      expect(stateById['owm']).toBe('healthy');
      expect(stateById['openaq']).toBe('unconfigured');

      expect(res.body.cache).toEqual({
        keys: 0,
        hits: 0,
        misses: 0,
      });
      expect(res.body.artifacts).toHaveProperty('boundariesGeneratedAt');
      expect(res.body.artifacts).toHaveProperty('era5GeneratedAt');
      expect(typeof res.body.artifacts.era5CellCount).toBe('number');
    });
  });

  describe('GET /api/v1/hazard/point', () => {
    it('snaps coordinates via quantizeCoord and returns normalized M3 multi-hazard response', async () => {
      const app = buildTestApp();
      const rawLat = 39.92077;
      const rawLon = 32.85411;
      const expected = quantizeCoord(rawLat, rawLon);

      const res = await request(app).get(`/api/v1/hazard/point?lat=${rawLat}&lon=${rawLon}`);

      expect(res.status).toBe(200);
      expect(res.body.coord).toEqual({
        lat: expected.lat,
        lon: expected.lon,
        gridDeg: expected.gridDeg,
        cellId: expected.cellId,
      });
      expect(res.body.coord.lat).not.toBe(rawLat);
      expect(res.body.coord.lon).not.toBe(rawLon);
      expect(res.body.hazards.heat.availability).toBe('available');
      expect(res.body.hazards.heat.metrics.temperatureC).toBe(31.5);
      expect(res.body.hazards.air.availability).toBe('available');
      expect(res.body.hazards.air.metrics.pm25UgM3).toBe(14.2);
      expect(res.body.hazards.flood.availability).toBe('available');
      expect(res.body.hazards.storm.availability).toBe('available');
    });

    it('rejects missing, empty, non-numeric, out-of-range, and unexpected PII query parameters with 400', async () => {
      const app = buildTestApp();

      const invalidQueries = [
        '/api/v1/hazard/point',
        '/api/v1/hazard/point?lat=&lon=',
        '/api/v1/hazard/point?lat=abc&lon=32.85',
        '/api/v1/hazard/point?lat=95&lon=32.85',
        '/api/v1/hazard/point?lat=39.92&lon=-181',
        '/api/v1/hazard/point?lat=39.92&lon=32.85&ageGroup=older_adult',
      ];

      for (const path of invalidQueries) {
        const res = await request(app).get(path);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('invalid_query');
        expect(Array.isArray(res.body.issues)).toBe(true);
      }
    });
  });

  describe('CORS, 404, and logger PII redaction', () => {
    it('enforces strict CORS origin allowlist', async () => {
      const app = buildTestApp({ CORS_ORIGIN: 'http://localhost:5173' });

      const allowed = await request(app)
        .get('/api/v1/health')
        .set('Origin', 'http://localhost:5173');
      expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5173');

      const blocked = await request(app)
        .get('/api/v1/health')
        .set('Origin', 'https://evil.example.com');
      expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('returns structured JSON 404 for unknown routes', async () => {
      const app = buildTestApp();
      const res = await request(app).get('/api/v1/unknown-endpoint');

      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        error: 'not_found',
        message: 'The requested endpoint does not exist.',
      });
    });

    it('redacts coordinates, PII, auth headers, search queries, and API secrets in logger output', () => {
      const lines: string[] = [];
      const destination = {
        write(msg: string) {
          lines.push(msg);
        },
      };

      const testLogger = createLogger({ level: 'info', destination });
      testLogger.info(
        {
          req: {
            headers: {
              authorization: 'Bearer secret-jwt',
              cookie: 'session=abc123',
            },
          },
          query: {
            lat: 39.92077,
            lon: 32.85411,
            latitude: 39.92077,
            longitude: 32.85411,
            coordinates: [32.85411, 39.92077],
            ip: '203.0.113.10',
            apiKey: 'secret-api-key',
            token: 'secret-token',
            q: 'my home address çankaya',
          },
          search: {
            q: 'sensitive-search-term',
            query: 'another-sensitive-query',
          },
        },
        'privacy audit check',
      );

      expect(lines.length).toBe(1);
      const output = lines[0] ?? '';
      expect(output).not.toContain('Bearer secret-jwt');
      expect(output).not.toContain('session=abc123');
      expect(output).not.toContain('39.92077');
      expect(output).not.toContain('32.85411');
      expect(output).not.toContain('203.0.113.10');
      expect(output).not.toContain('secret-api-key');
      expect(output).not.toContain('secret-token');
      expect(output).not.toContain('my home address');
      expect(output).not.toContain('sensitive-search-term');
      expect(output).not.toContain('another-sensitive-query');
      expect(output).toContain('[REDACTED]');
    });
  });
});
