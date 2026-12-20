import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PointHazardResponse, BatchHazardResponse } from '@aiolus/shared-types';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Era5ClimatologyStore } from '../adapters/era5.js';
import { createApp } from '../app.js';
import { BoundariesStore } from '../boundaries/store.js';
import { NodeCacheStore } from '../cache/cache.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';

function makeForecastPayload(tempC = 32.0, gustKmh = 35.0) {
  return {
    latitude: 39.915,
    longitude: 32.85,
    hourly: {
      time: ['2026-07-15T12:00', '2026-07-15T13:00'],
      temperature_2m: [tempC, tempC + 0.5],
      apparent_temperature: [tempC + 1, tempC + 1.5],
      relative_humidity_2m: [38, 36],
      dew_point_2m: [15, 14],
      wind_speed_10m: [18, 18],
      wind_gusts_10m: [gustKmh, gustKmh],
      wind_direction_10m: [270, 270],
      wind_speed_500hPa: [72, 72],
      wind_direction_500hPa: [270, 270],
      precipitation: [0.5, 0.0],
      rain: [0.5, 0.0],
      soil_moisture_0_to_1cm: [0.2, 0.2],
      soil_moisture_3_to_9cm: [0.25, 0.25],
      cape: [600, 500],
      lifted_index: [-2.0, -1.5],
      convective_inhibition: [-15, -20],
      freezing_level_height: [4100, 4100],
      shortwave_radiation: [810, 790],
      uv_index: [8.5, 8.0],
    },
    daily: {
      time: ['2026-07-15'],
      temperature_2m_min: [21.5],
      temperature_2m_max: [35.5],
    },
  };
}

describe('M3 Hazard Point, Hazard Batch & Live Status Routes', () => {
  let tempDir: string;
  const caches: NodeCacheStore[] = [];

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiolus-m3-routes-'));
    await fs.mkdir(path.join(tempDir, 'era5'), { recursive: true });
    await fs.mkdir(path.join(tempDir, 'boundaries'), { recursive: true });

    await fs.writeFile(
      path.join(tempDir, 'era5', 'climatology_v1.json'),
      JSON.stringify({
        version: '1.0.0',
        generatedAt: '2026-12-20T07:50:00Z',
        referencePeriod: '1991-2020',
        source: 'ERA5 via Open-Meteo Historical Weather API',
        cells: [
          {
            id: 'TR:06',
            lat: 39.93,
            lon: 32.86,
            months: {
              '7': { tmaxP90: 33.0, tmaxP95: 35.0, tmaxP99: 38.0, tminP90: 18.0, tminP95: 20.0 },
            },
          },
        ],
      }),
      'utf8',
    );
    await fs.writeFile(
      path.join(tempDir, 'era5', 'meta.json'),
      JSON.stringify({
        version: '1.0.0',
        generatedAt: '2026-12-20T07:50:00Z',
        referencePeriod: '1991-2020',
        cellCount: 81,
        source: 'ERA5 via Open-Meteo Historical Weather API',
      }),
      'utf8',
    );
    await fs.writeFile(
      path.join(tempDir, 'boundaries', 'manifest.json'),
      JSON.stringify({
        generatedAt: '2026-12-20T07:17:00Z',
        version: '1.0.0',
        sources: [],
        counts: { adm0: 236, adm1: 197, adm2: 973 },
        files: { adm0: 'adm0.pmtiles', adm1: 'adm1.pmtiles', adm2_tr: 'adm2_tr.pmtiles' },
      }),
      'utf8',
    );
  });

  afterEach(async () => {
    while (caches.length > 0) {
      caches.pop()?.close();
    }
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  function createTestHarness(fetchImpl: typeof fetch, envOverrides: NodeJS.ProcessEnv = {}) {
    const config = loadConfig({
      NODE_ENV: 'test',
      PORT: '3001',
      CORS_ORIGIN: 'http://localhost:5173',
      ENABLE_MGM_PROXY: 'true',
      DATA_DIR: tempDir,
      ...envOverrides,
    });
    const cache = new NodeCacheStore({ checkperiod: 0 });
    caches.push(cache);
    const app = createApp({
      config,
      cache,
      logger: createLogger({ level: 'silent' }),
      boundariesStore: new BoundariesStore(path.join(tempDir, 'boundaries')),
      era5Store: new Era5ClimatologyStore(path.join(tempDir, 'era5')),
      fetchImpl,
      sleepFn: async () => undefined,
      now: () => Date.parse('2026-07-15T12:00:00Z'),
    });
    return { app };
  }

  it('blends MGM > Open-Meteo in TR, detects OWM spatial-scale disagreement, attaches ERA5, and respects OpenAQ <= 10 km precedence', async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('api.open-meteo.com/v1/forecast')) {
        return new Response(JSON.stringify(makeForecastPayload(32.0, 35.0)), { status: 200 });
      }
      if (url.includes('air-quality-api.open-meteo.com/v1/air-quality')) {
        return new Response(
          JSON.stringify({
            latitude: 39.915,
            longitude: 32.85,
            hourly: { time: ['2026-07-15T12:00'], pm2_5: [14.0], pm10: [24.0], ozone: [65.0], nitrogen_dioxide: [15.0] },
          }),
          { status: 200 },
        );
      }
      if (url.includes('flood-api.open-meteo.com/v1/flood')) {
        return new Response(
          JSON.stringify({
            latitude: 39.915,
            longitude: 32.85,
            daily: { time: ['2026-07-15'], river_discharge: [12.0], river_discharge_median: [10.0] },
          }),
          { status: 200 },
        );
      }
      if (url.includes('api.open-meteo.com/v1/elevation')) {
        return new Response(JSON.stringify({ elevation: [890] }), { status: 200 });
      }
      if (url.includes('servis.mgm.gov.tr/web/merkezler')) {
        return new Response(JSON.stringify([{ merkezId: 90601, il: 'Ankara' }]), { status: 200 });
      }
      if (url.includes('servis.mgm.gov.tr/web/sondurumlar')) {
        return new Response(
          JSON.stringify([{ sicaklik: 33.5, nem: 34, ruzgarHiz: 20, yagis1Saat: 0, veriZamani: '2026-07-15T12:00:00Z' }]),
          { status: 200 },
        );
      }
      if (url.includes('servis.mgm.gov.tr/web/uyarilar')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('api.openweathermap.org/data/2.5/weather')) {
        // 27.0°C vs MGM 33.5°C -> 6.5°C diff (> 3.5°C tolerance -> disagreement!)
        return new Response(JSON.stringify({ main: { temp: 27.0, humidity: 45 }, wind: { speed: 5 } }), { status: 200 });
      }
      if (url.includes('api.openweathermap.org/data/2.5/air_pollution')) {
        return new Response(JSON.stringify({ list: [{ components: { pm2_5: 15.0 } }] }), { status: 200 });
      }
      if (url.includes('api.openaq.org/v3/locations?')) {
        return new Response(
          JSON.stringify({
            results: [{ id: 101, name: 'Çankaya İstasyonu', distance: 4200, sensors: [{ id: 1, parameter: { name: 'pm25' } }] }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('api.openaq.org/v3/locations/101/latest')) {
        return new Response(
          JSON.stringify({ results: [{ sensorsId: 1, value: 19.5, datetime: { utc: '2026-07-15T11:30:00Z' } }] }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ features: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const { app } = createTestHarness(mockFetch, {
      OWM_API_KEY: 'owm-test-key',
      OPENAQ_API_KEY: 'openaq-test-key',
    });

    const res = await request(app).get(
      '/api/v1/hazard/point?lat=39.92077&lon=32.85411&iso=TR&prov=Ankara&horizon=now',
    );
    expect(res.status).toBe(200);
    const body = res.body as PointHazardResponse;

    // MGM obs (33.5°C) takes precedence over Open-Meteo (32.0°C)
    expect(body.hazards.heat.metrics.temperatureC).toBe(33.5);
    expect(body.hazards.heat.sources).toContain('MGM');
    // OWM disagreement downgrades heat confidence from high -> medium and flags source_disagreement
    expect(body.qualityFlags).toContain('source_disagreement');
    expect(body.hazards.heat.confidence).toBe('medium');
    expect(body.crossChecks.find((c) => c.provider === 'owm')?.status).toBe('disagreed');

    // OpenAQ (4.2 km <= 10 km) takes precedence over CAMS (14.0 -> 19.5)
    expect(body.hazards.air.metrics.pm25UgM3).toBe(19.5);
    expect(body.hazards.air.sources).toContain('OpenAQ v3');

    // ERA5 climatology attached
    expect(body.climatology?.matchedCellId).toBe('TR:06');
    expect(body.hazards.heat.metrics.climatologyPercentile).toBeGreaterThanOrEqual(95);

    // MGM warnings queried cleanly with 0 alerts -> none_active
    expect(body.warningState).toBe('none_active');
  });

  it('enforces +7d Air Quality horizon honesty without calling Open-Meteo AQ', async () => {
    const calledUrls: string[] = [];
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes('api.open-meteo.com/v1/forecast')) {
        return new Response(JSON.stringify(makeForecastPayload(30.0, 25.0)), { status: 200 });
      }
      if (url.includes('flood-api.open-meteo.com/v1/flood')) {
        return new Response(
          JSON.stringify({ latitude: 39.915, longitude: 32.85, daily: { time: ['2026-07-15'], river_discharge: [10] } }),
          { status: 200 },
        );
      }
      if (url.includes('api.open-meteo.com/v1/elevation')) {
        return new Response(JSON.stringify({ elevation: [890] }), { status: 200 });
      }
      return new Response(JSON.stringify({ features: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const { app } = createTestHarness(mockFetch);

    const res = await request(app).get('/api/v1/hazard/point?lat=39.92&lon=32.85&horizon=%2B7d');
    expect(res.status).toBe(200);
    const body = res.body as PointHazardResponse;

    expect(body.horizon).toBe('+7d');
    expect(body.hazards.air.availability).toBe('unavailable_at_horizon');
    expect(body.hazards.air.metrics.pm25UgM3).toBeNull();
    expect(calledUrls.some((u) => u.includes('air-quality-api.open-meteo.com'))).toBe(false);
  });

  it('POST /api/v1/hazard/batch uses Open-Meteo multi-coordinate batching and NEVER calls OWM', async () => {
    const calledUrls: string[] = [];
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes('api.open-meteo.com/v1/forecast')) {
        return new Response(
          JSON.stringify([makeForecastPayload(33.0, 30.0), makeForecastPayload(28.0, 20.0)]),
          { status: 200 },
        );
      }
      if (url.includes('air-quality-api.open-meteo.com/v1/air-quality')) {
        return new Response(
          JSON.stringify([
            { latitude: 39.915, longitude: 32.85, hourly: { time: ['2026-07-15T12:00'], pm2_5: [12.5] } },
            { latitude: 41.01, longitude: 28.98, hourly: { time: ['2026-07-15T12:00'], pm2_5: [21.0] } },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('flood-api.open-meteo.com/v1/flood')) {
        return new Response(
          JSON.stringify([
            { latitude: 39.915, longitude: 32.85, daily: { time: ['2026-07-15'], river_discharge: [14.0], river_discharge_median: [10.0] } },
            { latitude: 41.01, longitude: 28.98, daily: { time: ['2026-07-15'], river_discharge: [8.0], river_discharge_median: [9.0] } },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('api.open-meteo.com/v1/elevation')) {
        return new Response(JSON.stringify({ elevation: [890, 40] }), { status: 200 });
      }
      if (url.includes('servis.mgm.gov.tr/web/uyarilar')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response(JSON.stringify({ features: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const { app } = createTestHarness(mockFetch, { OWM_API_KEY: 'owm-should-never-be-called' });

    const res = await request(app)
      .post('/api/v1/hazard/batch')
      .send({
        horizon: 'now',
        units: [
          { unitId: 'TR:06', lat: 39.92077, lon: 32.85411, iso2: 'TR' },
          { unitId: 'TR:34', lat: 41.0082, lon: 28.9784, iso2: 'TR' },
        ],
      });

    expect(res.status).toBe(200);
    const body = res.body as BatchHazardResponse;
    expect(body.count).toBe(2);
    expect(body.items[0]?.unitId).toBe('TR:06');
    expect(body.items[0]?.hazards.heat.metrics.temperatureC).toBe(33.0);
    expect(body.items[1]?.unitId).toBe('TR:34');
    expect(body.items[1]?.hazards.heat.metrics.temperatureC).toBe(28.0);

    // Strictly NEVER calls OpenWeatherMap in batch endpoint
    expect(calledUrls.some((u) => u.includes('openweathermap.org'))).toBe(false);
    // Only 1 forecast HTTP request for both coordinates
    expect(calledUrls.filter((u) => u.includes('api.open-meteo.com/v1/forecast'))).toHaveLength(1);

    // Rejects invalid/PII payloads with 400
    const badRes = await request(app)
      .post('/api/v1/hazard/batch')
      .send({ horizon: 'now', units: [], personalProfile: { ageBand: '65_74' } });
    expect(badRes.status).toBe(400);
    expect(badRes.body.error).toBe('invalid_body');
  });

  it('GET /api/v1/status reports artifact metadata and reflects live circuit_open degradation', async () => {
    const failingFetch = vi.fn(async () => new Response('upstream error', { status: 503 })) as unknown as typeof fetch;
    const { app } = createTestHarness(failingFetch);

    // Trigger 5 consecutive failures on Open-Meteo Forecast to trip its circuit breaker
    for (let i = 0; i < 5; i += 1) {
      await request(app).get(`/api/v1/hazard/point?lat=${39 + i * 0.1}&lon=32.85`);
    }

    const statusRes = await request(app).get('/api/v1/status');
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.status).toBe('degraded');
    expect(statusRes.body.artifacts).toEqual({
      boundariesGeneratedAt: '2026-12-20T07:17:00Z',
      era5GeneratedAt: '2026-12-20T07:50:00Z',
      era5CellCount: 81,
      tier1GeneratedAt: null,
      tier1Layers: [],
    });

    const forecastProvider = (statusRes.body.providers as Array<{ id: string; state: string; circuitState: string }>).find(
      (p) => p.id === 'open-meteo-forecast',
    );
    expect(forecastProvider?.state).toBe('circuit_open');
    expect(forecastProvider?.circuitState).toBe('open');
  });

  it('falls back gracefully to NOAA NCEP GFS when primary Open-Meteo Forecast fails and reports multi-model cross-checks + CAMS domain', async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('api.open-meteo.com/v1/forecast')) {
        return new Response('down', { status: 503 });
      }
      if (url.includes('api.open-meteo.com/v1/gfs')) {
        return new Response(
          JSON.stringify({
            latitude: 39.915,
            longitude: 32.85,
            hourly: {
              time: ['2026-07-15T12:00'],
              temperature_2m: [33.2],
              apparent_temperature: [34.0],
              precipitation: [0.0],
              wind_speed_10m: [18.0],
              wind_gusts_10m: [32.0],
              cape: [450],
              lifted_index: [-1.5],
              convective_inhibition: [-20],
              wind_speed_500hPa: [60],
              wind_direction_500hPa: [270],
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('opendap.nccs.nasa.gov')) {
        return new Response(
          '---------------------------------------------\nt2m.t2m[1][1][1]\n[0][0], 305.35\nu10m.u10m[1][1][1]\n[0][0], 3.0\nv10m.v10m[1][1][1]\n[0][0], 4.0\nts.ts[1][1][1]\n[0][0], 310.15\n',
          { status: 200 },
        );
      }
      if (url.includes('api.met.no/weatherapi/locationforecast')) {
        return new Response(
          JSON.stringify({
            properties: {
              timeseries: [
                {
                  time: '2026-07-15T12:00:00Z',
                  data: { instant: { details: { air_temperature: 32.8, relative_humidity: 35, wind_speed: 4.5 } } },
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('data.sensor.community')) {
        return new Response(
          JSON.stringify([
            {
              id: 1,
              timestamp: '2026-07-15 11:55:00',
              location: { id: 50, latitude: '39.92', longitude: '32.85', indoor: 0 },
              sensordatavalues: [{ value_type: 'P2', value: '15.0' }],
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('air-quality-api.open-meteo.com/v1/air-quality')) {
        return new Response(
          JSON.stringify({
            latitude: 39.915,
            longitude: 32.85,
            hourly: { time: ['2026-07-15T12:00'], pm2_5: [13.5], pm10: [22.0] },
          }),
          { status: 200 },
        );
      }
      if (url.includes('flood-api.open-meteo.com/v1/flood')) {
        return new Response(
          JSON.stringify({ latitude: 39.915, longitude: 32.85, daily: { time: ['2026-07-15'], river_discharge: [10] } }),
          { status: 200 },
        );
      }
      if (url.includes('api.open-meteo.com/v1/elevation')) {
        return new Response(JSON.stringify({ elevation: [890] }), { status: 200 });
      }
      return new Response(JSON.stringify({ features: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const { app } = createTestHarness(mockFetch, { ENABLE_MGM_PROXY: 'false' });
    const res = await request(app).get('/api/v1/hazard/point?lat=39.92&lon=32.85&iso=TR&horizon=now');

    expect(res.status).toBe(200);
    const body = res.body as PointHazardResponse;
    expect(body.qualityFlags).toContain('gfs_primary_fallback');
    expect(body.hazards.heat.metrics.temperatureC).toBe(33.2);
    expect(body.hazards.heat.sources).toContain('NOAA NCEP GFS');
    expect(body.hazards.air.camsDomain).toBe('cams_europe');

    const providers = body.crossChecks.map((c) => c.provider);
    expect(providers).toContain('gfs');
    expect(providers).toContain('geos5');
    expect(providers).toContain('met_no');
    expect(providers).toContain('sensor_community');
    expect(body.crossChecks.find((c) => c.provider === 'geos5')?.status).toBe('agreed');
    expect(body.crossChecks.find((c) => c.provider === 'met_no')?.status).toBe('agreed');
    expect(body.crossChecks.find((c) => c.provider === 'sensor_community')?.status).toBe('agreed');
  });
});
