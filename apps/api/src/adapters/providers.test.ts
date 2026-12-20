import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quantizeCoord } from '@aiolus/shared-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NodeCacheStore } from '../cache/cache.js';
import { Era5ClimatologyStore, computeClimatologyPercentile } from './era5.js';
import { NasaFirmsAdapter, parseFirmsCsv } from './firms.js';
import { MgmProxyAdapter, cleanMgmNumber, normalizeMgmWarnings } from './mgm.js';
import { OpenAqV3Adapter } from './openaq.js';
import {
  OpenMeteoAirQualityAdapter,
  OpenMeteoElevationAdapter,
  OpenMeteoFloodAdapter,
  OpenMeteoForecastAdapter,
  computeBulkShear06Ms,
  normalizeOpenMeteoAirQuality,
  normalizeOpenMeteoFlood,
  normalizeOpenMeteoForecast,
} from './openMeteo.js';
import { OwmCrossCheckAdapter } from './owm.js';
import {
  WarningsAggregator,
  filterGdacsAlertsForPoint,
  parseMeteoalarmAtom,
  parseNwsAlerts,
} from './warnings.js';

describe('M3 Provider Adapters (Recorded Fixtures)', () => {
  const caches: NodeCacheStore[] = [];
  const tempDirs: string[] = [];

  function makeCache() {
    const c = new NodeCacheStore({ checkperiod: 0 });
    caches.push(c);
    return c;
  }

  afterEach(async () => {
    while (caches.length > 0) {
      caches.pop()?.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  describe('Open-Meteo Forecast, AQ, Flood & Elevation', () => {
    it('computes 0-6 km bulk shear vector difference, rain accumulations, tropical nights, and batch responses', async () => {
      // Opposite directions: 10m wind 36 km/h (10 m/s) from 90° (east) vs 500hPa 72 km/h (20 m/s) from 270° (west)
      // Vector difference magnitude = 10 + 20 = 30.0 m/s
      expect(computeBulkShear06Ms(36, 90, 72, 270)).toBe(30);
      expect(computeBulkShear06Ms(null, 90, 72, 270)).toBeNull();

      const times: string[] = [];
      const precip: number[] = [];
      const temp: number[] = [];
      for (let i = 0; i < 96; i += 1) {
        const dt = new Date(Date.parse('2026-07-12T00:00:00Z') + i * 3600_000);
        times.push(dt.toISOString().slice(0, 16));
        precip.push(i >= 70 && i <= 72 ? 5.0 : 0.0); // 15 mm in 3h ending at idx 72
        temp.push(34.5);
      }

      const snap = normalizeOpenMeteoForecast(
        {
          latitude: 39.915,
          longitude: 32.85,
          hourly: {
            time: times,
            temperature_2m: temp,
            apparent_temperature: temp.map((t) => t + 2),
            relative_humidity_2m: temp.map(() => 40),
            dew_point_2m: temp.map(() => 18),
            wind_speed_10m: temp.map(() => 18), // 5 m/s
            wind_gusts_10m: temp.map(() => 45),
            wind_direction_10m: temp.map(() => 180),
            wind_speed_500hPa: temp.map(() => 90), // 25 m/s
            wind_direction_500hPa: temp.map(() => 270),
            precipitation: precip,
            soil_moisture_0_to_1cm: temp.map(() => 0.25),
            soil_moisture_3_to_9cm: temp.map(() => 0.35),
            cape: temp.map(() => 1450),
            lifted_index: temp.map(() => -4.2),
            convective_inhibition: temp.map(() => -15),
            freezing_level_height: temp.map(() => 3900),
            shortwave_radiation: temp.map(() => 850),
            uv_index: temp.map(() => 9.1),
          },
          daily: {
            time: ['2026-07-12', '2026-07-13', '2026-07-14', '2026-07-15'],
            temperature_2m_min: [21.0, 22.5, 23.0, 24.0],
            temperature_2m_max: [33.0, 35.0, 36.5, 37.0],
          },
        },
        'now',
        Date.parse('2026-07-15T00:00:00Z'),
      );

      expect(snap.temperatureC).toBe(34.5);
      expect(snap.rain1hMm).toBe(5);
      expect(snap.rain3hMm).toBe(15);
      expect(snap.rain24hMm).toBe(15);
      expect(snap.soilMoistureIndex).toBe(0.6); // avg(0.25, 0.35)/0.5 = 0.60
      expect(snap.minNightTemperatureC).toBe(24.0);
      expect(snap.consecutiveHotDays).toBe(4);
      expect(snap.bulkShear06Ms).toBeCloseTo(25.5, 1); // hypot(5, 25) = 25.495 -> 25.5
      expect(snap.series.length).toBeGreaterThan(10);

      // Multi-coordinate batching
      const cache = makeCache();
      const mockFetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        expect(url).toContain('latitude=');
        expect(url).toContain('%2C');
        return new Response(
          JSON.stringify([
            { latitude: 39.915, longitude: 32.85, hourly: { time: ['2026-07-15T12:00'], temperature_2m: [33] } },
            { latitude: 41.01, longitude: 28.98, hourly: { time: ['2026-07-15T12:00'], temperature_2m: [29] } },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as unknown as typeof fetch;

      const adapter = new OpenMeteoForecastAdapter({ cache, fetchFn: mockFetch, sleepFn: async () => undefined });
      const c1 = quantizeCoord(39.92, 32.85);
      const c2 = quantizeCoord(41.01, 28.98);
      const batch = await adapter.fetchBatch([c1, c2]);

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(batch.get(c1.cellId)?.ok).toBe(true);
      expect(batch.get(c2.cellId)?.ok).toBe(true);
    });

    it('normalizes Open-Meteo AQ (24h PM2.5 mean), Flood (GloFAS discharge/median), and Elevation batching', async () => {
      const aqSnap = normalizeOpenMeteoAirQuality(
        {
          latitude: 39.915,
          longitude: 32.85,
          hourly: {
            time: ['2026-07-15T10:00', '2026-07-15T11:00', '2026-07-15T12:00'],
            pm2_5: [10, 20, 30],
            pm10: [25, 35, 45],
            ozone: [60, 70, 80],
            nitrogen_dioxide: [15, 20, 25],
            aerosol_optical_depth: [0.1, 0.2, 0.3],
            us_aqi: [42, 68, 89],
            european_aqi: [25, 40, 55],
          },
        },
        'now',
        Date.parse('2026-07-15T12:00:00Z'),
      );
      expect(aqSnap.pm25UgM3).toBe(30);
      expect(aqSnap.pm25Mean24hUgM3).toBe(20);
      expect(aqSnap.aod550).toBe(0.3);

      const floodSnap = normalizeOpenMeteoFlood(
        {
          latitude: 39.915,
          longitude: 32.85,
          daily: {
            time: ['2026-07-15'],
            river_discharge: [180],
            river_discharge_median: [50],
            river_discharge_mean: [55],
            river_discharge_max: [210],
          },
        },
        'now',
        Date.parse('2026-07-15T12:00:00Z'),
      );
      expect(floodSnap.riverDischargeM3s).toBe(180);
      expect(floodSnap.riverDischargeMedianM3s).toBe(50);
      expect(floodSnap.riverReturnPeriodYears).toBe(5); // ratio 3.6 >= 3.0 -> 5yr

      const cache = makeCache();
      const mockElevFetch = vi.fn(async () =>
        new Response(JSON.stringify({ elevation: [892, 42] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ) as unknown as typeof fetch;

      const elevAdapter = new OpenMeteoElevationAdapter({ cache, fetchFn: mockElevFetch });
      const c1 = quantizeCoord(39.92, 32.85);
      const c2 = quantizeCoord(41.01, 28.98);
      const elevMap = await elevAdapter.fetchBatch([c1, c2]);
      expect(elevMap.get(c1.cellId)?.ok && elevMap.get(c1.cellId)).toMatchObject({ ok: true, data: 892 });
      expect(elevMap.get(c2.cellId)?.ok && elevMap.get(c2.cellId)).toMatchObject({ ok: true, data: 42 });

      // Ensure Flood & AQ adapters expose valid healthCheck metadata
      const aqAdapter = new OpenMeteoAirQualityAdapter({ cache });
      const floodAdapter = new OpenMeteoFloodAdapter({ cache });
      expect(aqAdapter.healthCheck().state).toBe('healthy');
      expect(floodAdapter.healthCheck().state).toBe('healthy');
    });
  });

  describe('MGM Proxy Adapter', () => {
    it('cleans -999 sentinels to null and NEVER fabricates rain mm from hadiseKodu event codes', async () => {
      expect(cleanMgmNumber(-999)).toBeNull();
      expect(cleanMgmNumber(-9999)).toBeNull();
      expect(cleanMgmNumber(27.44)).toBe(27.4);

      const cache = makeCache();
      const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const headers = init?.headers as Record<string, string> | undefined;
        expect(headers?.Origin).toBe('https://www.mgm.gov.tr');
        expect(headers?.Referer).toBe('https://www.mgm.gov.tr/');

        if (url.includes('merkezler')) {
          return new Response(
            JSON.stringify([{ merkezId: 90601, il: 'Ankara', saatlikTahminIstNo: 17130 }]),
            { status: 200 },
          );
        }
        if (url.includes('sondurumlar')) {
          return new Response(
            JSON.stringify([
              {
                istNo: 17130,
                sicaklik: 31.2,
                nem: -999,
                ruzgarHiz: 18.4,
                yagis1Saat: -999,
                yagis6Saat: -999,
                yagis24Saat: -999,
                hadiseKodu: 'KGY', // Heavy thunderstorm code — must NOT fabricate rain mm!
                veriZamani: '2026-07-15T12:00:00Z',
              },
            ]),
            { status: 200 },
          );
        }
        if (url.includes('tahminler/saatlik')) {
          return new Response(
            JSON.stringify([{ istNo: 17130, tahmin: [{ maksimumRuzgarHizi: 52.0 }] }]),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }) as unknown as typeof fetch;

      const adapter = new MgmProxyAdapter({
        cache,
        enabled: true,
        fetchFn: mockFetch,
        sleepFn: async () => undefined,
      });

      const res = await adapter.fetchResilient({ province: 'Ankara' });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.temperatureC).toBe(31.2);
        expect(res.data.relativeHumidityPct).toBeNull();
        expect(res.data.windGustKmh).toBe(52);
        expect(res.data.rain1hMm).toBeNull();
        expect(res.data.rain6hMm).toBeNull();
        expect(res.data.rain24hMm).toBeNull();
        expect(res.data.eventCode).toBe('KGY');
      }

      const disabledAdapter = new MgmProxyAdapter({ cache, enabled: false });
      const disabledRes = await disabledAdapter.fetchResilient({ province: 'Ankara' });
      expect(disabledRes).toEqual({
        ok: false,
        reason: 'disabled',
        error: 'Disabled via ENABLE_MGM_PROXY=false',
      });
      expect(disabledAdapter.healthCheck().state).toBe('disabled');

      const warnings = normalizeMgmWarnings(
        [
          {
            id: 42,
            il: 'Ankara',
            renk: 'Turuncu',
            hadise: 'Kuvvetli Gökgürültülü Sağanak Yağış',
            baslik: 'Ankara için Turuncu Uyarı',
          },
          {
            id: 43,
            il: 'İzmir',
            renk: 'Sarı',
            hadise: 'Sıcak Hava Dalgası',
            baslik: 'İzmir Sıcak Hava',
          },
        ],
        'Ankara',
      );
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatchObject({
        severity: 'orange',
        source: 'MGM MeteoUyarı',
      });
      expect(warnings[0]?.hazards).toContain('flood');
    });
  });

  describe('OWM, OpenAQ v3, and NASA FIRMS Adapters', () => {
    it('handles unconfigured state cleanly and parses recorded OWM, OpenAQ v3, and FIRMS CSV responses', async () => {
      const cache = makeCache();
      const coord = quantizeCoord(39.92, 32.85);

      // Unconfigured checks
      const unconfOwm = new OwmCrossCheckAdapter({ cache });
      expect(await unconfOwm.fetchResilient(coord)).toEqual({ ok: false, reason: 'unconfigured' });
      expect(unconfOwm.healthCheck().state).toBe('unconfigured');

      const unconfOpenAq = new OpenAqV3Adapter({ cache });
      expect(await unconfOpenAq.fetchResilient(coord)).toEqual({ ok: false, reason: 'unconfigured' });
      expect(unconfOpenAq.healthCheck().state).toBe('unconfigured');

      // FIRMS works keyless via public 24h CSV even without NASA_FIRMS_MAP_KEY
      const keylessFirms = new NasaFirmsAdapter({ cache });
      expect(keylessFirms.healthCheck().state).toBe('healthy');

      // OpenAQ v3 recorded fixture
      const mockOpenAqFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const headers = init?.headers as Record<string, string> | undefined;
        expect(headers?.['X-API-Key']).toBe('test-openaq-key');
        if (url.includes('/v3/locations?')) {
          return new Response(
            JSON.stringify({
              results: [
                {
                  id: 5001,
                  name: 'Ankara Sıhhiye',
                  distance: 3200,
                  sensors: [
                    { id: 10, parameter: { name: 'pm25' } },
                    { id: 11, parameter: { name: 'pm10' } },
                  ],
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            results: [
              { sensorsId: 10, value: 18.6, datetime: { utc: '2026-07-15T11:00:00Z' } },
              { sensorsId: 11, value: 34.2, datetime: { utc: '2026-07-15T11:00:00Z' } },
            ],
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch;

      const openAq = new OpenAqV3Adapter({
        cache,
        apiKey: 'test-openaq-key',
        fetchFn: mockOpenAqFetch,
        sleepFn: async () => undefined,
      });
      const aqStation = await openAq.fetchResilient(coord);
      expect(aqStation.ok).toBe(true);
      if (aqStation.ok) {
        expect(aqStation.data).toMatchObject({
          stationId: 5001,
          distanceKm: 3.2,
          pm25UgM3: 18.6,
          pm10UgM3: 34.2,
        });
      }

      // NASA FIRMS: near-real-time 'now' parses CSV; '+72h' returns unavailable_at_horizon WITHOUT calling fetch
      const csvFixture = [
        'latitude,longitude,bright_ti4,confidence',
        '39.95,32.88,335.2,nominal', // ~4.5 km -> inside 50 km
        '40.10,33.00,340.0,high', // ~24 km -> inside 50 km
        '41.50,35.00,330.0,nominal', // > 200 km -> outside 50 km
      ].join('\n');
      expect(parseFirmsCsv(csvFixture, 39.915, 32.85, 50)).toEqual({
        hotspots50km: 2,
        nearestHotspotKm: 4.7,
      });

      const mockFirmsFetch = vi.fn(async () => new Response(csvFixture, { status: 200 })) as unknown as typeof fetch;
      const firms = new NasaFirmsAdapter({
        cache,
        mapKey: 'test-firms-key',
        fetchFn: mockFirmsFetch,
        sleepFn: async () => undefined,
      });

      const firms72h = await firms.fetchResilient({ coord, horizon: '+72h' });
      expect(firms72h.ok && firms72h.data.availability).toBe('unavailable_at_horizon');
      expect(mockFirmsFetch).not.toHaveBeenCalled();

      const firmsNow = await firms.fetchResilient({ coord, horizon: 'now' });
      expect(firmsNow.ok && firmsNow.data.availability).toBe('available');
      expect(firmsNow.ok && firmsNow.data.hotspots50km).toBe(2);
      expect(mockFirmsFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('3-State Warnings Aggregator & ERA5 Climatology Loader', () => {
    it('enforces strict 3-state warning states: active, none_active, and unsupported_region', async () => {
      const meteoXml = `<?xml version="1.0" encoding="utf-8"?>
        <feed xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">
          <entry>
            <id>de-warn-1</id>
            <title>Orange Heat Warning</title>
            <cap:event>Extreme high temperature</cap:event>
            <cap:severity>Severe</cap:severity>
            <cap:areaDesc>Berlin</cap:areaDesc>
          </entry>
        </feed>`;
      const parsedDe = parseMeteoalarmAtom(meteoXml, 'germany');
      expect(parsedDe).toHaveLength(1);
      expect(parsedDe[0]).toMatchObject({ severity: 'orange', hazards: ['heat'] });

      const parsedNws = parseNwsAlerts({
        features: [
          {
            id: 'nws-1',
            properties: {
              event: 'Severe Thunderstorm Warning',
              headline: 'Severe Thunderstorm Warning issued',
              severity: 'Severe',
            },
          },
        ],
      });
      expect(parsedNws[0]).toMatchObject({ severity: 'orange', hazards: ['storm'] });

      const gdacsMatched = filterGdacsAlertsForPoint(
        {
          features: [
            {
              geometry: { type: 'Point', coordinates: [139.7, 35.7] },
              properties: { eventid: 1, eventtype: 'TC', alertlevel: 'Red', name: 'Typhoon Alpha' },
            },
          ],
        },
        quantizeCoord(35.68, 139.69),
      );
      expect(gdacsMatched).toHaveLength(1);
      expect(gdacsMatched[0]).toMatchObject({ severity: 'red', hazards: ['storm', 'flood'] });

      const cache = makeCache();
      const mockFetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-germany')) {
          return new Response(meteoXml, { status: 200 });
        }
        if (url.includes('api.weather.gov/alerts/active')) {
          return new Response(JSON.stringify({ features: [] }), { status: 200 });
        }
        if (url.includes('gdacs.org')) {
          return new Response(JSON.stringify({ features: [] }), { status: 200 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }) as unknown as typeof fetch;

      const mgm = new MgmProxyAdapter({ cache, enabled: true, fetchFn: mockFetch, sleepFn: async () => undefined });
      const aggregator = new WarningsAggregator({
        cache,
        mgmAdapter: mgm,
        fetchFn: mockFetch,
        sleepFn: async () => undefined,
      });

      // DE has active orange warning -> 'active'
      const deRes = await aggregator.getWarnings({ coord: quantizeCoord(52.52, 13.4), iso2: 'DE' });
      expect(deRes.warningState).toBe('active');
      expect(deRes.warnings.length).toBe(1);

      // US queried cleanly with 0 alerts -> 'none_active'
      const usRes = await aggregator.getWarnings({ coord: quantizeCoord(40.71, -74.0), iso2: 'US' });
      expect(usRes.warningState).toBe('none_active');
      expect(usRes.warnings.length).toBe(0);

      // JP has no national feed integrated and 0 GDACS alerts -> MUST be 'unsupported_region'
      const jpRes = await aggregator.getWarnings({ coord: quantizeCoord(35.68, 139.69), iso2: 'JP' });
      expect(jpRes.warningState).toBe('unsupported_region');
      expect(jpRes.warnings.length).toBe(0);
    });

    it('loads pre-baked ERA5 climatology lazily, matches within 180 km, returns null outside radius, and brackets percentiles', async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiolus-era5-test-'));
      tempDirs.push(tmpDir);

      await fs.writeFile(
        path.join(tmpDir, 'climatology_v1.json'),
        JSON.stringify({
          version: '1.0.0',
          generatedAt: '2026-12-20T00:00:00Z',
          referencePeriod: '1991-2020',
          source: 'ERA5 via Open-Meteo Historical Weather API',
          cells: [
            {
              id: 'TR:06',
              lat: 39.93,
              lon: 32.86,
              radiusKm: 60,
              months: {
                '7': { tmaxP90: 33.0, tmaxP95: 35.0, tmaxP99: 38.0, tminP90: 18.0, tminP95: 20.0 },
              },
            },
          ],
        }),
        'utf8',
      );
      await fs.writeFile(
        path.join(tmpDir, 'meta.json'),
        JSON.stringify({
          version: '1.0.0',
          generatedAt: '2026-12-20T00:00:00Z',
          referencePeriod: '1991-2020',
          cellCount: 1,
          source: 'ERA5 via Open-Meteo Historical Weather API',
        }),
        'utf8',
      );

      const store = new Era5ClimatologyStore(tmpDir);
      const matched = await store.lookup(39.915, 32.85, 7);
      expect(matched).not.toBeNull();
      expect(matched?.matchedCellId).toBe('TR:06');
      expect(matched?.tmaxP95).toBe(35.0);

      // Far away point (> 180 km) -> null (never fabricates distant climatology!)
      const farAway = await store.lookup(48.85, 2.35, 7);
      expect(farAway).toBeNull();

      expect(computeClimatologyPercentile(39.0, matched)).toBe(99);
      expect(computeClimatologyPercentile(35.0, matched)).toBe(95);
      expect(computeClimatologyPercentile(33.0, matched)).toBe(90);

      const meta = await store.getMeta();
      expect(meta?.cellCount).toBe(1);
    });
  });
});
