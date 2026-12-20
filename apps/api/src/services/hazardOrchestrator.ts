import {
  DEFAULT_GRID_DEG,
  quantizeCoord,
  type BatchHazardRequest,
  type BatchHazardResponse,
  type BatchHazardUnitResult,
  type ClimatologySummary,
  type ConfidenceLevel,
  type CrossCheckSummary,
  type DataAvailability,
  type HazardId,
  type Horizon,
  type HorizonSeriesPoint,
  type NormalizedHazardInput,
  type PointHazardResponse,
  type ProviderHealthStatus,
  type QuantizedCoord,
} from '@aiolus/shared-types';
import type { ICacheStore } from '../cache/cache.js';
import type { AppConfig } from '../config.js';
import { computeClimatologyPercentile, type Era5ClimatologyStore } from '../adapters/era5.js';
import { NasaFirmsAdapter } from '../adapters/firms.js';
import { NasaGeos5Adapter, type Geos5Snapshot } from '../adapters/geos5.js';
import { NoaaGfsAdapter, normalizeNoaaGfs } from '../adapters/gfs.js';
import { MetNorwayAdapter, normalizeMetNoCompact, type MetNoSnapshot } from '../adapters/metNo.js';
import { MgmProxyAdapter, type MgmObservationResult } from '../adapters/mgm.js';
import { OpenAqV3Adapter, type OpenAqStationSnapshot } from '../adapters/openaq.js';
import {
  OpenMeteoAirQualityAdapter,
  OpenMeteoElevationAdapter,
  OpenMeteoFloodAdapter,
  OpenMeteoForecastAdapter,
  normalizeOpenMeteoAirQuality,
  normalizeOpenMeteoFlood,
  normalizeOpenMeteoForecast,
  type NormalizedAirQualitySnapshot,
  type NormalizedFloodSnapshot,
  type NormalizedForecastSnapshot,
} from '../adapters/openMeteo.js';
import { OwmCrossCheckAdapter, type OwmCrossCheckSnapshot } from '../adapters/owm.js';
import {
  SensorCommunityAdapter,
  type SensorCommunitySnapshot,
} from '../adapters/sensorCommunity.js';
import { WarningsAggregator } from '../adapters/warnings.js';
import {
  isInsideTurkeyTier1,
  type MatchedTier1Context,
  type Tier1Store,
} from '../tier1/store.js';

export interface PointHazardQuery {
  lat: number;
  lon: number;
  iso2?: string | null;
  horizon?: Horizon;
  province?: string;
  name?: string;
}

export interface HazardOrchestratorDeps {
  config: AppConfig;
  cache: ICacheStore;
  era5Store: Era5ClimatologyStore;
  tier1Store?: Tier1Store;
  fetchFn?: typeof fetch;
  now?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
}

// Spatial-scale disagreement tolerances between point station / independent model and ~9-11 km grid
const TEMP_DISAGREEMENT_TOLERANCE_C = 3.5;
const WIND_GUST_DISAGREEMENT_TOLERANCE_KMH = 15;
const PM25_ABS_TOLERANCE_UGM3 = 12;
const PM25_REL_TOLERANCE = 0.4;

function baseConfidenceForHorizon(horizon: Horizon): ConfidenceLevel {
  switch (horizon) {
    case 'now':
    case '+6h':
      return 'high';
    case '+24h':
    case '+72h':
      return 'medium';
    case '+7d':
      return 'low';
  }
}

function downgradeConfidence(level: ConfidenceLevel | null): ConfidenceLevel | null {
  if (level === 'high') {
    return 'medium';
  }
  if (level === 'medium' || level === 'low') {
    return 'low';
  }
  return null;
}

function pm25Disagrees(a: number | null, b: number | null): boolean {
  if (a === null || b === null) {
    return false;
  }
  const reference = Math.max(a, b, 1);
  const tolerance = Math.max(PM25_ABS_TOLERANCE_UGM3, reference * PM25_REL_TOLERANCE);
  return Math.abs(a - b) > tolerance;
}

function uniqueStrings(items: string[]): string[] {
  return Array.from(new Set(items.filter((s) => s.length > 0)));
}

function buildHazardsForLocation(params: {
  horizon: Horizon;
  iso2: string | null;
  forecast: NormalizedForecastSnapshot | null;
  forecastSourceLabel?: string;
  aq: NormalizedAirQualitySnapshot | null;
  flood: NormalizedFloodSnapshot | null;
  elevationM: number | null;
  mgmObs: MgmObservationResult | null;
  openAq: OpenAqStationSnapshot | null;
  sensorCommunity?: SensorCommunitySnapshot | null;
  owm: OwmCrossCheckSnapshot | null;
  geos5?: Geos5Snapshot | null;
  firmsHotspots50km: number | null;
  climatology: ClimatologySummary | null;
  tier1Context?: MatchedTier1Context | null;
  stale: boolean;
  disagreedHazards: Set<HazardId>;
}): { hazards: Record<HazardId, NormalizedHazardInput>; sources: string[] } {
  const {
    horizon,
    iso2,
    forecast,
    forecastSourceLabel = 'Open-Meteo Forecast',
    aq,
    flood,
    elevationM,
    mgmObs,
    openAq,
    sensorCommunity = null,
    owm,
    geos5 = null,
    firmsHotspots50km,
    climatology,
    tier1Context = null,
    stale,
    disagreedHazards,
  } = params;

  const isNow = horizon === 'now';
  const useMgmPrimary = iso2 === 'TR' && isNow && mgmObs !== null;
  const useOpenAqPrimary =
    isNow && openAq !== null && openAq.distanceKm <= 10 && openAq.pm25UgM3 !== null;
  const useSensorCommunityFallback =
    !useOpenAqPrimary &&
    isNow &&
    sensorCommunity !== null &&
    sensorCommunity.pm25UgM3 !== null &&
    sensorCommunity.nearestDistanceKm !== null &&
    sensorCommunity.nearestDistanceKm <= 10;

  const baseConf = baseConfidenceForHorizon(horizon);
  const resolveConfidence = (hazard: HazardId, available: boolean): ConfidenceLevel | null => {
    if (!available) {
      return null;
    }
    let conf: ConfidenceLevel | null = baseConf;
    if (stale) {
      conf = downgradeConfidence(conf);
    }
    if (disagreedHazards.has(hazard)) {
      conf = downgradeConfidence(conf);
    }
    return conf;
  };

  // --- HEAT ---
  // Precedence inside TR (now): MGM obs > Open-Meteo (or GFS fallback) > OWM
  const tempC =
    (useMgmPrimary ? mgmObs.temperatureC : null) ??
    forecast?.temperatureC ??
    (isNow ? owm?.temperatureC ?? null : null);
  const rhPct =
    (useMgmPrimary ? mgmObs.relativeHumidityPct : null) ??
    forecast?.relativeHumidityPct ??
    (isNow ? owm?.relativeHumidityPct ?? null : null);
  const sustainedWindKmh =
    (useMgmPrimary ? mgmObs.sustainedWindKmh : null) ??
    forecast?.sustainedWindKmh ??
    (isNow ? owm?.sustainedWindKmh ?? null : null);

  const heatSources: string[] = [];
  if (useMgmPrimary && mgmObs.temperatureC !== null) {
    heatSources.push('MGM');
  }
  if (forecast) {
    heatSources.push(forecastSourceLabel);
  }
  if (!forecast && isNow && owm && owm.temperatureC !== null) {
    heatSources.push('OpenWeatherMap');
  }
  if (climatology) {
    heatSources.push('ERA5 (1991-2020)');
  }
  if (tier1Context && tier1Context.data.lstAnomalyC !== null) {
    heatSources.push('Tier-1 Türkiye Context');
  }

  const heatAvailable = tempC !== null;
  const climatologyPercentile = computeClimatologyPercentile(
    forecast?.dailyMaxTempC ?? tempC,
    climatology,
  );

  const heatInput: NormalizedHazardInput = {
    hazard: 'heat',
    horizon,
    observedAt: (useMgmPrimary ? mgmObs.observedAt : null) ?? forecast?.observedAt ?? owm?.fetchedAt ?? null,
    sources: uniqueStrings(heatSources),
    availability: heatAvailable ? 'available' : 'unavailable',
    confidence: resolveConfidence('heat', heatAvailable),
    metrics: {
      temperatureC: tempC,
      apparentTemperatureC: forecast?.apparentTemperatureC ?? null,
      relativeHumidityPct: rhPct,
      dewPointC: forecast?.dewPointC ?? null,
      sustainedWindKmh,
      shortwaveRadiationWm2: forecast?.shortwaveRadiationWm2 ?? null,
      uvIndex: forecast?.uvIndex ?? null,
      minNightTemperatureC: forecast?.minNightTemperatureC ?? null,
      consecutiveHotDays: forecast?.consecutiveHotDays ?? null,
      climatologyPercentile,
      ...(tier1Context && tier1Context.data.lstAnomalyC !== null
        ? { uhiOffsetC: tier1Context.data.lstAnomalyC }
        : {}),
    },
  };

  // --- FLOOD ---
  const rain1hMm =
    (useMgmPrimary ? mgmObs.rain1hMm : null) ??
    forecast?.rain1hMm ??
    (isNow ? owm?.rain1hMm ?? null : null);
  const rain6hMm = (useMgmPrimary ? mgmObs.rain6hMm : null) ?? forecast?.rain6hMm ?? null;
  const rain24hMm = (useMgmPrimary ? mgmObs.rain24hMm : null) ?? forecast?.rain24hMm ?? null;

  const floodSources: string[] = [];
  if (useMgmPrimary && (mgmObs.rain1hMm !== null || mgmObs.rain24hMm !== null)) {
    floodSources.push('MGM');
  }
  if (forecast) {
    floodSources.push(forecastSourceLabel);
  }
  if (flood && flood.riverDischargeM3s !== null) {
    floodSources.push('Open-Meteo GloFAS');
  }
  const effectiveElevationM = elevationM ?? tier1Context?.data.elevationM ?? null;
  if (effectiveElevationM !== null) {
    floodSources.push('Copernicus DEM');
  }
  if (
    tier1Context &&
    (tier1Context.data.slopePct !== null ||
      tier1Context.data.distanceToWaterM !== null ||
      tier1Context.data.imperviousFraction !== null)
  ) {
    floodSources.push('Tier-1 Türkiye Context');
  }

  const floodAvailable =
    rain1hMm !== null ||
    rain24hMm !== null ||
    (flood !== null && flood.riverDischargeM3s !== null);

  const floodInput: NormalizedHazardInput = {
    hazard: 'flood',
    horizon,
    observedAt: forecast?.observedAt ?? flood?.observedAt ?? null,
    sources: uniqueStrings(floodSources),
    availability: floodAvailable ? 'available' : 'unavailable',
    confidence: resolveConfidence('flood', floodAvailable),
    metrics: {
      rain1hMm,
      rain3hMm: forecast?.rain3hMm ?? null,
      rain6hMm,
      rain24hMm,
      rain72hMm: forecast?.rain72hMm ?? null,
      soilMoistureIndex: forecast?.soilMoistureIndex ?? null,
      riverDischargeM3s: flood?.riverDischargeM3s ?? null,
      riverDischargeMedianM3s: flood?.riverDischargeMedianM3s ?? null,
      riverReturnPeriodYears: flood?.riverReturnPeriodYears ?? null,
      elevationM: effectiveElevationM,
      ...(tier1Context && tier1Context.data.slopePct !== null
        ? { slopePct: tier1Context.data.slopePct }
        : {}),
      ...(tier1Context && tier1Context.data.distanceToWaterM !== null
        ? { distanceToWaterM: tier1Context.data.distanceToWaterM }
        : {}),
      ...(tier1Context && tier1Context.data.imperviousFraction !== null
        ? { imperviousFraction: tier1Context.data.imperviousFraction }
        : {}),
    },
  };

  // --- AIR QUALITY ---
  // Strict Horizon Honesty: CAMS/Open-Meteo AQ only goes to +5d; NEVER extrapolate +7d!
  let airAvailability: DataAvailability;
  const airSources: string[] = [];
  let airInput: NormalizedHazardInput;

  if (horizon === '+7d') {
    airAvailability = 'unavailable_at_horizon';
    airInput = {
      hazard: 'air',
      horizon,
      observedAt: null,
      sources: [],
      availability: airAvailability,
      confidence: null,
      metrics: {
        pm25UgM3: null,
        pm25Mean24hUgM3: null,
        pm10UgM3: null,
        ozoneUgM3: null,
        no2UgM3: null,
        aod550: null,
        usAqi: null,
        europeanAqi: null,
        firmsHotspots50km: null,
      },
    };
  } else {
    // Precedence: OpenAQ (<= 10 km) > CAMS (Copernicus/ECMWF) > Sensor.Community (<= 10 km) > OWM
    const pm25UgM3 =
      (useOpenAqPrimary ? openAq.pm25UgM3 : null) ??
      aq?.pm25UgM3 ??
      (useSensorCommunityFallback ? sensorCommunity.pm25UgM3 : null) ??
      (isNow ? owm?.pm25UgM3 ?? null : null);
    const pm10UgM3 =
      (useOpenAqPrimary && openAq.pm10UgM3 !== null ? openAq.pm10UgM3 : null) ??
      aq?.pm10UgM3 ??
      (useSensorCommunityFallback ? sensorCommunity.pm10UgM3 : null) ??
      (isNow ? owm?.pm10UgM3 ?? null : null);
    const ozoneUgM3 =
      (useOpenAqPrimary && openAq.ozoneUgM3 !== null ? openAq.ozoneUgM3 : null) ??
      aq?.ozoneUgM3 ??
      (isNow ? owm?.ozoneUgM3 ?? null : null);
    const no2UgM3 =
      (useOpenAqPrimary && openAq.no2UgM3 !== null ? openAq.no2UgM3 : null) ??
      aq?.no2UgM3 ??
      (isNow ? owm?.no2UgM3 ?? null : null);
    const aod550 = aq?.aod550 ?? geos5?.aod550 ?? null;
    const dustUgM3 = geos5?.dustPm25UgM3 ?? null;

    if (useOpenAqPrimary) {
      airSources.push('OpenAQ v3');
    }
    if (aq && aq.pm25UgM3 !== null) {
      airSources.push(
        aq.camsDomain === 'cams_europe'
          ? 'Copernicus CAMS Europe (11 km)'
          : 'Copernicus CAMS Global (45 km)',
      );
    }
    if (useSensorCommunityFallback && (!aq || aq.pm25UgM3 === null)) {
      airSources.push('Sensor.Community');
    }
    if (
      !useOpenAqPrimary &&
      (!aq || aq.pm25UgM3 === null) &&
      !useSensorCommunityFallback &&
      isNow &&
      owm &&
      owm.pm25UgM3 !== null
    ) {
      airSources.push('OpenWeatherMap');
    }
    if (firmsHotspots50km !== null) {
      airSources.push('NASA FIRMS');
    }
    if (geos5 && (geos5.aod550 !== null || geos5.dustPm25UgM3 !== null)) {
      airSources.push('NASA GEOS-5 FP');
    }
    if (tier1Context && tier1Context.data.distanceToMajorRoadM !== null) {
      airSources.push('Tier-1 Türkiye Context');
    }

    const airAvailable = pm25UgM3 !== null || pm10UgM3 !== null || ozoneUgM3 !== null || no2UgM3 !== null;
    airAvailability = airAvailable ? 'available' : 'unavailable';

    airInput = {
      hazard: 'air',
      horizon,
      observedAt:
        (useOpenAqPrimary ? openAq.observedAt : null) ??
        aq?.observedAt ??
        (useSensorCommunityFallback ? sensorCommunity.observedAt : null) ??
        owm?.fetchedAt ??
        null,
      sources: uniqueStrings(airSources),
      availability: airAvailability,
      confidence: resolveConfidence('air', airAvailable),
      ...(aq?.camsDomain ? { camsDomain: aq.camsDomain } : {}),
      metrics: {
        pm25UgM3,
        pm25Mean24hUgM3: aq?.pm25Mean24hUgM3 ?? pm25UgM3,
        pm10UgM3,
        ozoneUgM3,
        no2UgM3,
        so2UgM3: useOpenAqPrimary ? openAq.so2UgM3 : null,
        aod550,
        ...(dustUgM3 !== null ? { dustUgM3 } : {}),
        usAqi: aq?.usAqi ?? null,
        europeanAqi: aq?.europeanAqi ?? null,
        firmsHotspots50km,
        ...(tier1Context && tier1Context.data.distanceToMajorRoadM !== null
          ? { distanceToMajorRoadM: tier1Context.data.distanceToMajorRoadM }
          : {}),
      },
    };
  }

  // --- STORM ---
  const windGustKmh =
    (useMgmPrimary && mgmObs.windGustKmh !== null ? mgmObs.windGustKmh : null) ??
    forecast?.windGustKmh ??
    (isNow ? owm?.windGustKmh ?? null : null);

  const stormSources: string[] = [];
  if (useMgmPrimary && (mgmObs.windGustKmh !== null || mgmObs.sustainedWindKmh !== null)) {
    stormSources.push('MGM');
  }
  if (forecast) {
    stormSources.push(forecastSourceLabel);
  }

  const stormAvailable =
    windGustKmh !== null ||
    sustainedWindKmh !== null ||
    (forecast !== null && forecast.capeJKg !== null);

  const stormInput: NormalizedHazardInput = {
    hazard: 'storm',
    horizon,
    observedAt: forecast?.observedAt ?? (useMgmPrimary ? mgmObs.observedAt : null) ?? null,
    sources: uniqueStrings(stormSources),
    availability: stormAvailable ? 'available' : 'unavailable',
    confidence: resolveConfidence('storm', stormAvailable),
    metrics: {
      windGustKmh,
      sustainedWindKmh,
      capeJKg: forecast?.capeJKg ?? null,
      liftedIndexC: forecast?.liftedIndexC ?? null,
      cinJKg: forecast?.cinJKg ?? null,
      bulkShear06Ms: forecast?.bulkShear06Ms ?? null,
      freezingLevelHeightM: forecast?.freezingLevelHeightM ?? null,
    },
  };

  const allSources = uniqueStrings([
    ...heatInput.sources,
    ...floodInput.sources,
    ...airInput.sources,
    ...stormInput.sources,
  ]);

  return {
    hazards: {
      heat: heatInput,
      flood: floodInput,
      air: airInput,
      storm: stormInput,
    },
    sources: allSources,
  };
}

export class HazardOrchestrator {
  readonly forecastAdapter: OpenMeteoForecastAdapter;
  readonly aqAdapter: OpenMeteoAirQualityAdapter;
  readonly floodAdapter: OpenMeteoFloodAdapter;
  readonly elevationAdapter: OpenMeteoElevationAdapter;
  readonly gfsAdapter: NoaaGfsAdapter;
  readonly geos5Adapter: NasaGeos5Adapter;
  readonly metNoAdapter: MetNorwayAdapter;
  readonly sensorCommunityAdapter: SensorCommunityAdapter;
  readonly mgmAdapter: MgmProxyAdapter;
  readonly owmAdapter: OwmCrossCheckAdapter;
  readonly openAqAdapter: OpenAqV3Adapter;
  readonly firmsAdapter: NasaFirmsAdapter;
  readonly warningsAggregator: WarningsAggregator;
  readonly era5Store: Era5ClimatologyStore;
  readonly tier1Store?: Tier1Store;
  private readonly now: () => number;

  constructor(deps: HazardOrchestratorDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.era5Store = deps.era5Store;
    this.tier1Store = deps.tier1Store;

    const commonDeps = {
      cache: deps.cache,
      fetchFn: deps.fetchFn,
      now: this.now,
      sleepFn: deps.sleepFn,
    };

    this.forecastAdapter = new OpenMeteoForecastAdapter(commonDeps);
    this.aqAdapter = new OpenMeteoAirQualityAdapter(commonDeps);
    this.floodAdapter = new OpenMeteoFloodAdapter(commonDeps);
    this.elevationAdapter = new OpenMeteoElevationAdapter(commonDeps);
    this.gfsAdapter = new NoaaGfsAdapter(commonDeps);
    this.geos5Adapter = new NasaGeos5Adapter(commonDeps);
    this.metNoAdapter = new MetNorwayAdapter(commonDeps);
    this.sensorCommunityAdapter = new SensorCommunityAdapter(commonDeps);
    this.mgmAdapter = new MgmProxyAdapter({
      ...commonDeps,
      enabled: deps.config.ENABLE_MGM_PROXY,
      baseUrl: deps.config.MGM_BASE_URL,
    });
    this.owmAdapter = new OwmCrossCheckAdapter({
      ...commonDeps,
      apiKey: deps.config.OWM_API_KEY,
    });
    this.openAqAdapter = new OpenAqV3Adapter({
      ...commonDeps,
      apiKey: deps.config.OPENAQ_API_KEY,
    });
    this.firmsAdapter = new NasaFirmsAdapter({
      ...commonDeps,
      mapKey: deps.config.NASA_FIRMS_MAP_KEY,
    });
    this.warningsAggregator = new WarningsAggregator({
      ...commonDeps,
      mgmAdapter: this.mgmAdapter,
    });
  }

  async getPointHazard(query: PointHazardQuery): Promise<PointHazardResponse> {
    const coord = quantizeCoord(query.lat, query.lon, DEFAULT_GRID_DEG);
    const horizon: Horizon = query.horizon ?? 'now';
    const iso2 = query.iso2 ? query.iso2.trim().toUpperCase() : null;
    const nowMs = this.now();
    const currentMonth = new Date(nowMs).getUTCMonth() + 1;

    const shouldCallMgm = iso2 === 'TR' && this.mgmAdapter.isEnabled() && Boolean(query.province || query.name);
    const shouldCallAq = horizon !== '+7d';
    const shouldCallOwm = horizon === 'now';
    const shouldCallOpenAq = horizon === 'now';
    const shouldCallSensorCommunity = horizon === 'now';
    const shouldCallFirms = horizon === 'now' || horizon === '+6h';
    const shouldCallGeos5 = horizon === 'now' || horizon === '+6h' || horizon === '+24h';
    const shouldLookupTier1 = Boolean(this.tier1Store) && isInsideTurkeyTier1(coord.lat, coord.lon, iso2);

    const [
      forecastRes,
      gfsRes,
      geos5Res,
      metNoRes,
      aqRes,
      floodRes,
      elevRes,
      mgmRes,
      owmRes,
      openAqRes,
      sensorCommunityRes,
      firmsRes,
      warningsRes,
      climatology,
      tier1Context,
    ] = await Promise.all([
      this.forecastAdapter.fetchResilient(coord),
      this.gfsAdapter.fetchResilient(coord),
      shouldCallGeos5 ? this.geos5Adapter.fetchResilient({ coord, horizon }) : Promise.resolve(null),
      this.metNoAdapter.fetchResilient(coord),
      shouldCallAq ? this.aqAdapter.fetchResilient(coord) : Promise.resolve(null),
      this.floodAdapter.fetchResilient(coord),
      this.elevationAdapter.fetchResilient(coord),
      shouldCallMgm
        ? this.mgmAdapter.fetchResilient({ province: query.province ?? query.name ?? '' })
        : Promise.resolve(null),
      shouldCallOwm ? this.owmAdapter.fetchResilient(coord) : Promise.resolve(null),
      shouldCallOpenAq ? this.openAqAdapter.fetchResilient(coord) : Promise.resolve(null),
      shouldCallSensorCommunity ? this.sensorCommunityAdapter.fetchResilient(coord) : Promise.resolve(null),
      shouldCallFirms ? this.firmsAdapter.fetchResilient({ coord, horizon }) : Promise.resolve(null),
      this.warningsAggregator.getWarnings({
        coord,
        iso2,
        province: query.province ?? query.name,
      }),
      this.era5Store.lookup(coord.lat, coord.lon, currentMonth),
      shouldLookupTier1 && this.tier1Store
        ? this.tier1Store.lookupNearestContext(coord.lat, coord.lon).catch(() => null)
        : Promise.resolve(null),
    ]);

    const primaryForecastSnap = forecastRes.ok
      ? normalizeOpenMeteoForecast(forecastRes.data, horizon, nowMs)
      : null;
    const gfsSnap = gfsRes.ok ? normalizeNoaaGfs(gfsRes.data, horizon, nowMs) : null;

    // Automatic fallback to NOAA GFS when primary Open-Meteo Forecast is unavailable
    const usedGfsFallback = primaryForecastSnap === null && gfsSnap !== null;
    const forecastSnap = primaryForecastSnap ?? gfsSnap;
    const forecastSourceLabel = usedGfsFallback ? 'NOAA NCEP GFS' : 'Open-Meteo Forecast';

    const geos5Snap: Geos5Snapshot | null =
      geos5Res && geos5Res.ok && geos5Res.data.availability === 'available' ? geos5Res.data : null;
    const metNoSnap: MetNoSnapshot | null = metNoRes.ok
      ? normalizeMetNoCompact(metNoRes.data, horizon, nowMs)
      : null;
    const aqSnap = aqRes && aqRes.ok
      ? normalizeOpenMeteoAirQuality(aqRes.data, horizon, nowMs)
      : null;
    const floodSnap = floodRes.ok
      ? normalizeOpenMeteoFlood(floodRes.data, horizon, nowMs)
      : null;
    const elevationM = elevRes.ok ? elevRes.data : null;
    const mgmObs = mgmRes && mgmRes.ok ? mgmRes.data : null;
    const owmSnap = owmRes && owmRes.ok ? owmRes.data : null;
    const openAqSnap = openAqRes && openAqRes.ok ? openAqRes.data : null;
    const sensorCommunitySnap =
      sensorCommunityRes && sensorCommunityRes.ok ? sensorCommunityRes.data : null;
    const firmsHotspots50km =
      firmsRes && firmsRes.ok && firmsRes.data.availability === 'available'
        ? firmsRes.data.hotspots50km
        : null;

    const qualityFlags: string[] = [];
    const disagreedHazards = new Set<HazardId>();
    const crossChecks: CrossCheckSummary[] = [];

    if (usedGfsFallback) {
      qualityFlags.push('gfs_primary_fallback');
    }

    const primaryTemp = mgmObs?.temperatureC ?? forecastSnap?.temperatureC ?? null;
    const primaryGust = mgmObs?.windGustKmh ?? forecastSnap?.windGustKmh ?? null;
    const primaryPm25 = openAqSnap?.pm25UgM3 ?? aqSnap?.pm25UgM3 ?? null;

    // 1. NOAA NCEP GFS independent model cross-check
    if (!gfsRes.ok) {
      crossChecks.push({
        provider: 'gfs',
        status: 'unavailable',
        notes: ['NOAA NCEP GFS upstream unavailable'],
        fetchedAt: null,
      });
    } else if (gfsSnap) {
      const notes: string[] = [];
      let disagreed = false;
      if (usedGfsFallback) {
        notes.push('Serving NOAA NCEP GFS as primary forecast fallback');
      } else {
        if (primaryTemp !== null && gfsSnap.temperatureC !== null) {
          const diff = Math.abs(primaryTemp - gfsSnap.temperatureC);
          if (diff > TEMP_DISAGREEMENT_TOLERANCE_C) {
            disagreed = true;
            disagreedHazards.add('heat');
            notes.push(`Temperature differs by ${diff.toFixed(1)}°C vs NOAA GFS`);
          }
        }
        if (primaryGust !== null && gfsSnap.windGustKmh !== null) {
          const diff = Math.abs(primaryGust - gfsSnap.windGustKmh);
          if (diff > WIND_GUST_DISAGREEMENT_TOLERANCE_KMH) {
            disagreed = true;
            disagreedHazards.add('storm');
            notes.push(`Wind gust differs by ${diff.toFixed(1)} km/h vs NOAA GFS`);
          }
        }
        if (disagreed) {
          qualityFlags.push('source_disagreement');
        } else {
          notes.push('NOAA NCEP GFS aligned within spatial-scale tolerance');
        }
      }
      crossChecks.push({
        provider: 'gfs',
        status: disagreed ? 'disagreed' : 'agreed',
        notes,
        fetchedAt: gfsRes.fetchedAt,
      });
    }

    // 2. NASA GMAO GEOS-5 FP cross-check (now / +6h / +24h)
    if (shouldCallGeos5 && geos5Res) {
      if (!geos5Res.ok || !geos5Snap) {
        crossChecks.push({
          provider: 'geos5',
          status: 'unavailable',
          notes: ['NASA GMAO GEOS-5 FP slice unavailable'],
          fetchedAt: null,
        });
      } else {
        const notes: string[] = [];
        let disagreed = false;
        if (primaryTemp !== null && geos5Snap.tempC !== null) {
          const diff = Math.abs(primaryTemp - geos5Snap.tempC);
          if (diff > TEMP_DISAGREEMENT_TOLERANCE_C) {
            disagreed = true;
            disagreedHazards.add('heat');
            notes.push(`Temperature differs by ${diff.toFixed(1)}°C vs NASA GEOS-5 FP`);
          }
        }
        if (geos5Snap.aod550 !== null) {
          notes.push(`GEOS-5 AOD550=${geos5Snap.aod550}`);
        }
        if (disagreed) {
          qualityFlags.push('source_disagreement');
        } else if (notes.length === 0) {
          notes.push('NASA GEOS-5 FP aligned within spatial-scale tolerance');
        }
        crossChecks.push({
          provider: 'geos5',
          status: disagreed ? 'disagreed' : 'agreed',
          notes,
          fetchedAt: geos5Res.fetchedAt,
        });
      }
    }

    // 3. MET Norway Locationforecast 2.0 (ECMWF-backed) cross-check
    if (!metNoRes.ok || !metNoSnap) {
      crossChecks.push({
        provider: 'met_no',
        status: 'unavailable',
        notes: ['MET Norway Locationforecast unavailable'],
        fetchedAt: null,
      });
    } else {
      const notes: string[] = [];
      let disagreed = false;
      if (primaryTemp !== null && metNoSnap.tempC !== null) {
        const diff = Math.abs(primaryTemp - metNoSnap.tempC);
        if (diff > TEMP_DISAGREEMENT_TOLERANCE_C) {
          disagreed = true;
          disagreedHazards.add('heat');
          notes.push(`Temperature differs by ${diff.toFixed(1)}°C vs MET Norway`);
        }
      }
      if (disagreed) {
        qualityFlags.push('source_disagreement');
      } else {
        notes.push('MET Norway (ECMWF) aligned within spatial-scale tolerance');
      }
      crossChecks.push({
        provider: 'met_no',
        status: disagreed ? 'disagreed' : 'agreed',
        notes,
        fetchedAt: metNoRes.fetchedAt,
      });
    }

    // 4. OWM independent cross-check (point-only)
    if (shouldCallOwm && owmRes) {
      if (!owmRes.ok) {
        crossChecks.push({
          provider: 'owm',
          status: owmRes.reason === 'unconfigured' ? 'unconfigured' : 'unavailable',
          notes: [
            owmRes.reason === 'unconfigured'
              ? 'OWM_API_KEY not configured'
              : 'OWM cross-check unavailable',
          ],
          fetchedAt: null,
        });
      } else if (owmSnap) {
        const notes: string[] = [];
        let disagreed = false;

        if (primaryTemp !== null && owmSnap.temperatureC !== null) {
          const diff = Math.abs(primaryTemp - owmSnap.temperatureC);
          if (diff > TEMP_DISAGREEMENT_TOLERANCE_C) {
            disagreed = true;
            disagreedHazards.add('heat');
            notes.push(`Temperature differs by ${diff.toFixed(1)}°C vs OWM`);
          }
        }

        if (primaryGust !== null && owmSnap.windGustKmh !== null) {
          const diff = Math.abs(primaryGust - owmSnap.windGustKmh);
          if (diff > WIND_GUST_DISAGREEMENT_TOLERANCE_KMH) {
            disagreed = true;
            disagreedHazards.add('storm');
            notes.push(`Wind gust differs by ${diff.toFixed(1)} km/h vs OWM`);
          }
        }

        if (pm25Disagrees(primaryPm25, owmSnap.pm25UgM3)) {
          disagreed = true;
          disagreedHazards.add('air');
          notes.push('PM2.5 differs beyond spatial-scale tolerance vs OWM');
        }

        if (disagreed) {
          qualityFlags.push('source_disagreement');
        } else {
          notes.push('Within spatial-scale tolerance');
        }

        crossChecks.push({
          provider: 'owm',
          status: disagreed ? 'disagreed' : 'agreed',
          notes,
          fetchedAt: owmRes.fetchedAt,
        });
      }
    }

    // 5. OpenAQ v3 ground station cross-check
    if (shouldCallOpenAq && openAqRes) {
      if (!openAqRes.ok) {
        crossChecks.push({
          provider: 'openaq',
          status: openAqRes.reason === 'unconfigured' ? 'unconfigured' : 'unavailable',
          notes: [
            openAqRes.reason === 'unconfigured'
              ? 'OPENAQ_API_KEY not configured'
              : 'OpenAQ station lookup unavailable',
          ],
          fetchedAt: null,
        });
      } else if (!openAqSnap) {
        crossChecks.push({
          provider: 'openaq',
          status: 'unavailable',
          notes: ['No OpenAQ station within 15 km'],
          fetchedAt: openAqRes.fetchedAt,
        });
      } else {
        const disagreed = pm25Disagrees(openAqSnap.pm25UgM3, aqSnap?.pm25UgM3 ?? null);
        if (disagreed) {
          qualityFlags.push('source_disagreement');
          disagreedHazards.add('air');
        }
        crossChecks.push({
          provider: 'openaq',
          status: disagreed ? 'disagreed' : 'agreed',
          notes: [
            disagreed
              ? `OpenAQ station (${openAqSnap.distanceKm} km) PM2.5 disagrees with CAMS model`
              : `OpenAQ station (${openAqSnap.distanceKm} km) agrees with CAMS model`,
          ],
          fetchedAt: openAqRes.fetchedAt,
        });
      }
    }

    // 6. Sensor.Community keyless ground AQ cross-check (active whenever outdoor stations exist; ground fallback if OpenAQ absent)
    if (shouldCallSensorCommunity && sensorCommunityRes) {
      if (!sensorCommunityRes.ok) {
        crossChecks.push({
          provider: 'sensor_community',
          status: 'unavailable',
          notes: ['Sensor.Community upstream unavailable'],
          fetchedAt: null,
        });
      } else if (!sensorCommunitySnap) {
        crossChecks.push({
          provider: 'sensor_community',
          status: 'unavailable',
          notes: ['No outdoor Sensor.Community stations within 15 km'],
          fetchedAt: sensorCommunityRes.fetchedAt,
        });
      } else {
        const disagreed = pm25Disagrees(sensorCommunitySnap.pm25UgM3, aqSnap?.pm25UgM3 ?? null);
        if (disagreed && !openAqSnap) {
          qualityFlags.push('source_disagreement');
          disagreedHazards.add('air');
        }
        crossChecks.push({
          provider: 'sensor_community',
          status: disagreed ? 'disagreed' : 'agreed',
          notes: [
            `${sensorCommunitySnap.stationCount} outdoor sensor(s) median PM2.5=${sensorCommunitySnap.pm25UgM3 ?? 'n/a'} µg/m³`,
          ],
          fetchedAt: sensorCommunityRes.fetchedAt,
        });
      }
    }

    // 7. MGM cross-check inside Türkiye
    if (shouldCallMgm && mgmRes) {
      if (!mgmRes.ok) {
        crossChecks.push({
          provider: 'mgm',
          status: 'unavailable',
          notes: ['MGM station observation unavailable; using Open-Meteo fallback'],
          fetchedAt: null,
        });
      } else if (mgmObs) {
        const notes: string[] = [];
        let disagreed = false;
        if (mgmObs.temperatureC !== null && forecastSnap?.temperatureC !== null && forecastSnap) {
          const diff = Math.abs(mgmObs.temperatureC - forecastSnap.temperatureC);
          if (diff > TEMP_DISAGREEMENT_TOLERANCE_C) {
            disagreed = true;
            disagreedHazards.add('heat');
            notes.push(`MGM station temp differs by ${diff.toFixed(1)}°C vs Open-Meteo grid`);
          }
        }
        if (disagreed) {
          qualityFlags.push('source_disagreement');
        } else {
          notes.push('MGM station observation aligned with gridded forecast');
        }
        crossChecks.push({
          provider: 'mgm',
          status: disagreed ? 'disagreed' : 'agreed',
          notes,
          fetchedAt: mgmRes.fetchedAt,
        });
      }
    }

    const stale = Boolean(
      (forecastRes.ok && forecastRes.stale) ||
        (usedGfsFallback && gfsRes.ok && gfsRes.stale) ||
        (aqRes && aqRes.ok && aqRes.stale) ||
        (floodRes.ok && floodRes.stale) ||
        (mgmRes && mgmRes.ok && mgmRes.stale) ||
        warningsRes.stale,
    );

    if (stale) {
      qualityFlags.push('stale_cache_served');
    }
    if (horizon === '+7d') {
      qualityFlags.push('aq_unavailable_at_horizon');
    }

    const { hazards, sources } = buildHazardsForLocation({
      horizon,
      iso2,
      forecast: forecastSnap,
      forecastSourceLabel,
      aq: aqSnap,
      flood: floodSnap,
      elevationM,
      mgmObs,
      openAq: openAqSnap,
      sensorCommunity: sensorCommunitySnap,
      owm: owmSnap,
      geos5: geos5Snap,
      firmsHotspots50km,
      climatology,
      tier1Context,
      stale,
      disagreedHazards,
    });

    // Attach PM2.5 hourly series values when available (never for +7d)
    const series: HorizonSeriesPoint[] = (forecastSnap?.series ?? []).map((pt) => ({
      ...pt,
      pm25UgM3:
        horizon === '+7d'
          ? null
          : (aqSnap?.pm25ByTimestamp.get(pt.timestamp) ?? null),
    }));

    return {
      coord,
      iso2,
      horizon,
      fetchedAt: new Date(nowMs).toISOString(),
      stale,
      sources: uniqueStrings([...sources, ...warningsRes.sources]),
      qualityFlags: uniqueStrings(qualityFlags),
      warningState: warningsRes.warningState,
      warnings: warningsRes.warnings,
      climatology,
      crossChecks,
      series,
      hazards,
    };
  }

  /**
   * Batched multi-unit hazard fetch for map choropleth coloring.
   * Uses Open-Meteo multi-coordinate batching (50 coords/chunk) and NEVER calls OWM/GEOS-5/MET Norway.
   */
  async getBatchHazard(req: BatchHazardRequest): Promise<BatchHazardResponse> {
    const horizon = req.horizon;
    const nowMs = this.now();
    const currentMonth = new Date(nowMs).getUTCMonth() + 1;

    const snappedUnits: Array<{
      unitId: string;
      iso2: string | null;
      coord: QuantizedCoord;
    }> = req.units.map((u) => ({
      unitId: u.unitId,
      iso2: u.iso2 ? u.iso2.trim().toUpperCase() : null,
      coord: quantizeCoord(u.lat, u.lon, DEFAULT_GRID_DEG),
    }));

    const coords = snappedUnits.map((u) => u.coord);
    const shouldCallAq = horizon !== '+7d';

    const [forecastMap, aqMap, floodMap, elevMap] = await Promise.all([
      this.forecastAdapter.fetchBatch(coords),
      shouldCallAq ? this.aqAdapter.fetchBatch(coords) : Promise.resolve(new Map()),
      this.floodAdapter.fetchBatch(coords),
      this.elevationAdapter.fetchBatch(coords),
    ]);

    const warningPromises = new Map<string, ReturnType<WarningsAggregator['getWarnings']>>();
    const getWarningsForUnit = (iso2: string | null, coord: QuantizedCoord) => {
      const key = iso2 && iso2 !== 'US' ? `iso:${iso2}` : `pt:${iso2 ?? 'XX'}:${coord.cellId}`;
      let existing = warningPromises.get(key);
      if (!existing) {
        existing = this.warningsAggregator.getWarnings({ coord, iso2 });
        warningPromises.set(key, existing);
      }
      return existing;
    };

    const items: BatchHazardUnitResult[] = await Promise.all(
      snappedUnits.map(async (u) => {
        const fRes = forecastMap.get(u.coord.cellId);
        const aqRes = aqMap.get(u.coord.cellId);
        const flRes = floodMap.get(u.coord.cellId);
        const elRes = elevMap.get(u.coord.cellId);

        const [warningsRes, climatology] = await Promise.all([
          getWarningsForUnit(u.iso2, u.coord),
          this.era5Store.lookup(u.coord.lat, u.coord.lon, currentMonth),
        ]);

        const forecastSnap =
          fRes && fRes.ok ? normalizeOpenMeteoForecast(fRes.data, horizon, nowMs) : null;
        const aqSnap =
          aqRes && aqRes.ok ? normalizeOpenMeteoAirQuality(aqRes.data, horizon, nowMs) : null;
        const floodSnap =
          flRes && flRes.ok ? normalizeOpenMeteoFlood(flRes.data, horizon, nowMs) : null;
        const elevationM = elRes && elRes.ok ? elRes.data : null;

        const stale = Boolean(
          (fRes && fRes.ok && fRes.stale) ||
            (aqRes && aqRes.ok && aqRes.stale) ||
            (flRes && flRes.ok && flRes.stale) ||
            warningsRes.stale,
        );

        const { hazards } = buildHazardsForLocation({
          horizon,
          iso2: u.iso2,
          forecast: forecastSnap,
          aq: aqSnap,
          flood: floodSnap,
          elevationM,
          mgmObs: null,
          openAq: null,
          owm: null, // NEVER call OWM in batch endpoint
          firmsHotspots50km: null,
          climatology,
          stale,
          disagreedHazards: new Set<HazardId>(),
        });

        return {
          unitId: u.unitId,
          coord: u.coord,
          warningState: warningsRes.warningState,
          warnings: warningsRes.warnings,
          climatology,
          hazards,
          stale,
        };
      }),
    );

    return {
      horizon,
      fetchedAt: new Date(nowMs).toISOString(),
      count: items.length,
      items,
    };
  }

  getProviderHealthStatuses(): ProviderHealthStatus[] {
    return [
      this.forecastAdapter.healthCheck(),
      this.aqAdapter.healthCheck(),
      this.floodAdapter.healthCheck(),
      this.elevationAdapter.healthCheck(),
      this.gfsAdapter.healthCheck(),
      this.geos5Adapter.healthCheck(),
      this.metNoAdapter.healthCheck(),
      this.sensorCommunityAdapter.healthCheck(),
      this.mgmAdapter.healthCheck(),
      this.owmAdapter.healthCheck(),
      this.openAqAdapter.healthCheck(),
      this.firmsAdapter.healthCheck(),
      ...this.warningsAggregator.getHealthStatuses(),
    ];
  }
}
