import { quantizeCoord } from '@aeolus/shared-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NodeCacheStore } from '../cache/cache.js';
import { FIRMS_PUBLIC_ATTRIBUTION, NasaFirmsAdapter } from './firms.js';
import {
  NasaGeos5Adapter,
  coordToGeos5Indices,
  parseGeos5Ascii,
} from './geos5.js';
import { NoaaGfsAdapter, normalizeNoaaGfs } from './gfs.js';
import { MET_NO_USER_AGENT, MetNorwayAdapter, normalizeMetNoCompact } from './metNo.js';
import { OpenMeteoAirQualityAdapter, selectCamsDomain } from './openMeteo.js';
import { SensorCommunityAdapter, normalizeSensorCommunity } from './sensorCommunity.js';

describe('New Keyless Providers (GEOS-5, NOAA GFS, CAMS Domains, MET Norway, Sensor.Community, Keyless FIRMS)', () => {
  const caches: NodeCacheStore[] = [];

  function makeCache() {
    const cache = new NodeCacheStore({ checkperiod: 0 });
    caches.push(cache);
    return cache;
  }

  afterEach(() => {
    while (caches.length > 0) {
      caches.pop()?.close();
    }
  });

  describe('NASA GMAO GEOS-5 FP Adapter', () => {
    it('maps coordinates onto 0.25° x 0.3125° grid, parses real OPeNDAP ASCII, respects +72h horizon honesty, and trips circuit breaker on repeated failures', async () => {
      // Ankara (39.915, 32.85) -> latIdx = round((39.915+90)/0.25) = 520, lonIdx = round((32.85+180)/0.3125) = 681
      const coord = quantizeCoord(39.92, 32.85);
      expect(coordToGeos5Indices(coord)).toEqual({ latIdx: 520, lonIdx: 681 });

      const slvAscii = [
        'Dataset {',
        '    Grid {',
        '      ARRAY:',
        '        Float32 t2m[time = 1][lat = 1][lon = 1];',
        '    } t2m;',
        '} tavg1_2d_slv_Nx.latest;',
        '---------------------------------------------',
        't2m.t2m[1][1][1]',
        '[0][0], 305.65',
        '',
        't2m.time[1]',
        '739812.0',
        '',
        'u10m.u10m[1][1][1]',
        '[0][0], 3.0',
        '',
        'v10m.v10m[1][1][1]',
        '[0][0], 4.0',
        '',
        'ts.ts[1][1][1]',
        '[0][0], 311.15',
        '',
        'missing_var.missing_var[1][1][1]',
        '[0][0], 1.0e15',
      ].join('\n');

      const hwlAscii = [
        '---------------------------------------------',
        'dusmass25.dusmass25[1][1][1]',
        '[0][0], 1.25e-8',
        '',
        'totexttau.totexttau[1][1][1]',
        '[0][0], 0.245',
      ].join('\n');

      const parsed = parseGeos5Ascii(slvAscii);
      expect(parsed.t2m).toBeCloseTo(305.65, 2);
      expect(parsed.u10m).toBe(3);
      expect(parsed.v10m).toBe(4);
      expect(parsed.ts).toBeCloseTo(311.15, 2);
      expect(parsed.missing_var).toBeUndefined(); // GEOS-5 1e15 fill value ignored

      const cache = makeCache();
      const mockFetchSpy = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('tavg1_2d_slv_Nx')) {
          return new Response(slvAscii, { status: 200 });
        }
        return new Response(hwlAscii, { status: 200 });
      });

      const adapter = new NasaGeos5Adapter({
        cache,
        fetchFn: mockFetchSpy as unknown as typeof fetch,
        sleepFn: async () => undefined,
      });

      const resNow = await adapter.fetchResilient({ coord, horizon: 'now' });
      expect(resNow.ok).toBe(true);
      if (resNow.ok) {
        expect(resNow.data.availability).toBe('available');
        expect(resNow.data.tempC).toBe(32.5); // 305.65 - 273.15
        expect(resNow.data.surfaceTempC).toBe(38.0); // 311.15 - 273.15
        expect(resNow.data.windKmh).toBe(18.0); // hypot(3,4)=5 m/s * 3.6 = 18 km/h
        expect(resNow.data.dustPm25UgM3).toBe(12.5); // 1.25e-8 * 1e9
        expect(resNow.data.aod550).toBe(0.245);
      }

      // Beyond 32h (+72h / +7d) -> unavailable_at_horizon WITHOUT hitting OPeNDAP
      const callsBefore = mockFetchSpy.mock.calls.length;
      const res72h = await adapter.fetchResilient({ coord, horizon: '+72h' });
      expect(res72h.ok && res72h.data.availability).toBe('unavailable_at_horizon');
      expect(mockFetchSpy.mock.calls.length).toBe(callsBefore);

      // Circuit breaker trips after 5 consecutive failures
      const failingFetch = vi.fn(async () => new Response('down', { status: 503 })) as unknown as typeof fetch;
      const failingAdapter = new NasaGeos5Adapter({
        cache: makeCache(),
        fetchFn: failingFetch,
        sleepFn: async () => undefined,
      });
      for (let i = 0; i < 5; i += 1) {
        await failingAdapter.fetchResilient({ coord: quantizeCoord(10 + i, 20), horizon: 'now' });
      }
      expect(failingAdapter.healthCheck().state).toBe('circuit_open');
      expect(failingAdapter.healthCheck().circuitState).toBe('open');
    });
  });

  describe('NOAA NCEP GFS Adapter', () => {
    it('fetches and normalizes GFS temperature, precip, gusts, and convective CAPE/LI/CIN', async () => {
      const cache = makeCache();
      const mockFetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        expect(url).toContain('https://api.open-meteo.com/v1/gfs');
        return new Response(
          JSON.stringify({
            latitude: 39.915,
            longitude: 32.85,
            hourly: {
              time: ['2026-07-15T12:00', '2026-07-15T13:00'],
              temperature_2m: [33.4, 34.0],
              apparent_temperature: [34.1, 34.8],
              precipitation: [1.5, 0.5],
              wind_speed_10m: [20.0, 22.0],
              wind_gusts_10m: [42.0, 45.0],
              cape: [1100, 1200],
              lifted_index: [-3.5, -4.0],
              convective_inhibition: [-10, -5],
              wind_speed_500hPa: [70, 72],
              wind_direction_500hPa: [260, 265],
            },
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch;

      const adapter = new NoaaGfsAdapter({
        cache,
        fetchFn: mockFetch,
        sleepFn: async () => undefined,
      });

      const res = await adapter.fetchResilient(quantizeCoord(39.92, 32.85));
      expect(res.ok).toBe(true);
      if (res.ok) {
        const snap = normalizeNoaaGfs(res.data, 'now', Date.parse('2026-07-15T12:00:00Z'));
        expect(snap.temperatureC).toBe(33.4);
        expect(snap.windGustKmh).toBe(42);
        expect(snap.capeJKg).toBe(1100);
        expect(snap.rain1hMm).toBe(1.5);
      }
      expect(adapter.healthCheck().state).toBe('healthy');
    });
  });

  describe('Explicit Copernicus CAMS Domain Selection', () => {
    it('selects cams_europe for Türkiye/Europe and cams_global elsewhere', async () => {
      expect(selectCamsDomain(39.93, 32.86)).toBe('cams_europe');
      expect(selectCamsDomain(52.52, 13.4)).toBe('cams_europe');
      expect(selectCamsDomain(40.71, -74.0)).toBe('cams_global');
      expect(selectCamsDomain(35.68, 139.69)).toBe('cams_global');

      const seenUrls: string[] = [];
      const mockFetch = vi.fn(async (input: string | URL | Request) => {
        seenUrls.push(String(input));
        return new Response(
          JSON.stringify({
            latitude: 39.915,
            longitude: 32.85,
            hourly: { time: ['2026-07-15T12:00'], pm2_5: [11.2] },
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch;

      const adapter = new OpenMeteoAirQualityAdapter({
        cache: makeCache(),
        fetchFn: mockFetch,
        sleepFn: async () => undefined,
      });

      await adapter.fetchResilient(quantizeCoord(39.92, 32.85));
      await adapter.fetchResilient(quantizeCoord(40.71, -74.0));

      expect(seenUrls[0]).toContain('domains=cams_europe');
      expect(seenUrls[1]).toContain('domains=cams_global');
      expect(adapter.name).toContain('Copernicus CAMS');
    });
  });

  describe('MET Norway Locationforecast 2.0 Adapter', () => {
    it('sends compliant User-Agent header and extracts temp, RH, wind km/h, and precip', async () => {
      const cache = makeCache();
      const mockFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        const headers = init?.headers as Record<string, string> | undefined;
        expect(headers?.['User-Agent']).toBe(MET_NO_USER_AGENT);
        return new Response(
          JSON.stringify({
            properties: {
              meta: { updated_at: '2026-07-15T11:30:00Z' },
              timeseries: [
                {
                  time: '2026-07-15T12:00:00Z',
                  data: {
                    instant: {
                      details: {
                        air_temperature: 30.8,
                        relative_humidity: 41.0,
                        wind_speed: 5.0, // 18 km/h
                      },
                    },
                    next_1_hours: {
                      details: { precipitation_amount: 0.4 },
                    },
                  },
                },
              ],
            },
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch;

      const adapter = new MetNorwayAdapter({
        cache,
        fetchFn: mockFetch,
        sleepFn: async () => undefined,
      });

      const res = await adapter.fetchResilient(quantizeCoord(39.92, 32.85));
      expect(res.ok).toBe(true);
      if (res.ok) {
        const snap = normalizeMetNoCompact(res.data, 'now', Date.parse('2026-07-15T12:00:00Z'));
        expect(snap.tempC).toBe(30.8);
        expect(snap.rhPct).toBe(41.0);
        expect(snap.windKmh).toBe(18.0);
        expect(snap.precip1hMm).toBe(0.4);
      }
    });
  });

  describe('Sensor.Community Adapter', () => {
    it('filters strictly to outdoor sensors (indoor === 0), rejects out-of-bounds values, and computes median PM2.5/PM10', async () => {
      const coord = quantizeCoord(39.92, 32.85);
      const rawReadings = [
        // Outdoor sensor 1
        {
          id: 1,
          timestamp: '2026-07-15 11:55:00',
          location: { id: 101, latitude: '39.92', longitude: '32.85', indoor: 0 },
          sensordatavalues: [
            { value_type: 'P2', value: '12.0' },
            { value_type: 'P1', value: '22.0' },
          ],
        },
        // Outdoor sensor 2
        {
          id: 2,
          timestamp: '2026-07-15 11:56:00',
          location: { id: 102, latitude: '39.94', longitude: '32.87', indoor: 0 },
          sensordatavalues: [
            { value_type: 'P2', value: '16.0' },
            { value_type: 'P1', value: '30.0' },
          ],
        },
        // Outdoor sensor 3
        {
          id: 3,
          timestamp: '2026-07-15 11:57:00',
          location: { id: 103, latitude: '39.95', longitude: '32.88', indoor: 0 },
          sensordatavalues: [
            { value_type: 'P2', value: '28.0' },
            { value_type: 'P1', value: '48.0' },
          ],
        },
        // Indoor sensor — MUST be excluded!
        {
          id: 4,
          timestamp: '2026-07-15 11:58:00',
          location: { id: 104, latitude: '39.92', longitude: '32.85', indoor: 1 },
          sensordatavalues: [
            { value_type: 'P2', value: '450.0' },
            { value_type: 'P1', value: '600.0' },
          ],
        },
        // Bogus spike (> 1000) — MUST be excluded!
        {
          id: 5,
          timestamp: '2026-07-15 11:58:00',
          location: { id: 105, latitude: '39.92', longitude: '32.85', indoor: 0 },
          sensordatavalues: [{ value_type: 'P2', value: '1999.9' }],
        },
      ];

      const normalized = normalizeSensorCommunity(rawReadings, coord);
      expect(normalized).not.toBeNull();
      expect(normalized?.stationCount).toBe(3);
      expect(normalized?.pm25UgM3).toBe(16.0); // median of [12, 16, 28]
      expect(normalized?.pm10UgM3).toBe(30.0); // median of [22, 30, 48]

      const mockFetch = vi.fn(async () => new Response(JSON.stringify(rawReadings), { status: 200 })) as unknown as typeof fetch;
      const adapter = new SensorCommunityAdapter({
        cache: makeCache(),
        fetchFn: mockFetch,
        sleepFn: async () => undefined,
      });
      const res = await adapter.fetchResilient(coord);
      expect(res.ok && res.data?.pm25UgM3).toBe(16.0);
    });
  });

  describe('Keyless NASA FIRMS Public 24h CSV Fallback', () => {
    it('fetches public Europe 24h CSV without MAP_KEY, caches per region, filters within 50 km, and reports healthy status', async () => {
      const csv = [
        'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,confidence',
        '39.96,32.89,335.0,0.4,0.4,2026-07-15,1000,N20,nominal', // ~6 km
        '48.85,2.35,340.0,0.4,0.4,2026-07-15,1000,N20,high', // Paris — far outside 50 km
      ].join('\n');

      const mockFetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        expect(url).toContain('J1_VIIRS_C2_Europe_24h.csv');
        return new Response(csv, { status: 200 });
      }) as unknown as typeof fetch;

      const adapter = new NasaFirmsAdapter({
        cache: makeCache(),
        fetchFn: mockFetch,
        sleepFn: async () => undefined,
      });

      expect(adapter.healthCheck().state).toBe('healthy');
      expect(adapter.healthCheck().attribution).toBe(FIRMS_PUBLIC_ATTRIBUTION);

      const ankara = quantizeCoord(39.92, 32.85);
      const res1 = await adapter.fetchResilient({ coord: ankara, horizon: 'now' });
      expect(res1.ok).toBe(true);
      if (res1.ok) {
        expect(res1.data.availability).toBe('available');
        expect(res1.data.hotspots50km).toBe(1);
      }

      // Second European point reuses cached Europe CSV without extra upstream call!
      const istanbul = quantizeCoord(41.01, 28.98);
      const res2 = await adapter.fetchResilient({ coord: istanbul, horizon: 'now' });
      expect(res2.ok && res2.data.hotspots50km).toBe(0);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });
});
