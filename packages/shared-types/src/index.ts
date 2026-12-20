import type { QuantizedCoord } from './coords.js';

export { DEFAULT_GRID_DEG, quantizeCoord, type QuantizedCoord } from './coords.js';
export { foldTurkish, normalizeSearchQuery } from './turkish.js';

/** Core environmental hazards modeled by Aeolus. */
export type HazardId = 'heat' | 'flood' | 'air' | 'storm';

/** Discrete 1–5 risk band mapped from 0–100 scores. */
export type RiskLevel = 1 | 2 | 3 | 4 | 5;

/** Status of official meteorological / civil-defense warnings for a region. */
export type WarningState = 'active' | 'none_active' | 'unsupported_region';

/** Official warning severity tiers aligned with WMO / MeteoAlarm / MGM conventions. */
export type WarningSeverity = 'yellow' | 'orange' | 'red';

/** Official warning issued by a recognized meteorological or civil-defense authority. */
export interface OfficialWarning {
  id: string;
  source: string;
  severity: WarningSeverity;
  hazards: HazardId[];
  title: string;
  description?: string;
  effectiveFrom: string;
  expiresAt: string;
  regionCode?: string;
  url?: string;
}

/** Confidence rating reflecting forecast lead time, ensemble agreement, and station density. */
export type ConfidenceLevel = 'high' | 'medium' | 'low';

/** Explicit availability state to prevent fabricated values when data is missing or out of range. */
export type DataAvailability =
  | 'available'
  | 'unavailable'
  | 'unavailable_at_horizon'
  | 'unavailable_outside_tier1';

/** Supported forecast horizons. */
export type Horizon = 'now' | '+6h' | '+24h' | '+72h' | '+7d';

/** Display unit system preference. */
export type UnitSystem = 'metric' | 'imperial';

/** Supported UI color themes (Light and Dark only). */
export type ThemeMode = 'light' | 'dark';

/** Supported UI languages (default 'tr'). */
export type LanguageCode = 'tr' | 'en';

/** Explicit Copernicus Atmosphere Monitoring Service (CAMS) domain identifier. */
export type CamsDomain = 'cams_europe' | 'cams_global';

/**
 * Normalized, provider-agnostic hazard input metrics for a single snapped location and horizon.
 * All numeric quantities use SI / WMO standard units documented per field.
 */
export interface NormalizedHazardInput {
  hazard: HazardId;
  horizon: Horizon;
  observedAt: string | null;
  sources: string[];
  availability: DataAvailability;
  confidence: ConfidenceLevel | null;
  /** Explicit Copernicus CAMS spatial domain used for Air Quality (`cams_europe` 11 km vs `cams_global` 45 km). */
  camsDomain?: CamsDomain;
  metrics: {
    // Heat metrics
    temperatureC?: number | null;
    apparentTemperatureC?: number | null;
    utciC?: number | null;
    wbgtC?: number | null;
    relativeHumidityPct?: number | null;
    dewPointC?: number | null;
    shortwaveRadiationWm2?: number | null;
    uvIndex?: number | null;
    minNightTemperatureC?: number | null;
    consecutiveHotDays?: number | null;
    climatologyPercentile?: number | null;
    uhiOffsetC?: number | null;

    // Flood metrics
    rain1hMm?: number | null;
    rain3hMm?: number | null;
    rain6hMm?: number | null;
    rain24hMm?: number | null;
    rain72hMm?: number | null;
    soilMoistureIndex?: number | null;
    riverDischargeM3s?: number | null;
    riverDischargeMedianM3s?: number | null;
    riverReturnPeriodYears?: number | null;
    elevationM?: number | null;
    slopePct?: number | null;
    distanceToWaterM?: number | null;
    imperviousFraction?: number | null;

    // Air quality metrics
    pm25UgM3?: number | null;
    pm25Mean24hUgM3?: number | null;
    pm10UgM3?: number | null;
    ozoneUgM3?: number | null;
    no2UgM3?: number | null;
    so2UgM3?: number | null;
    aod550?: number | null;
    dustUgM3?: number | null;
    usAqi?: number | null;
    europeanAqi?: number | null;
    firmsHotspots50km?: number | null;
    distanceToMajorRoadM?: number | null;

    // Storm / severe convective metrics
    windGustKmh?: number | null;
    sustainedWindKmh?: number | null;
    capeJKg?: number | null;
    liftedIndexC?: number | null;
    cinJKg?: number | null;
    bulkShear06Ms?: number | null;
    freezingLevelHeightM?: number | null;
    lightningDensity?: number | null;
  };
}

/** Human-readable explanation driver contributing to a hazard score. */
export interface HazardScoreDriver {
  metric: string;
  labelKey: string;
  value?: number | null;
  unit?: string;
  contribution?: number;
}

/** ERA5 historical climatology anomaly badge tier. */
export type ClimatologyBadge = 'p90' | 'p95' | 'p99';

/** Computed risk result for a single hazard at a point or administrative unit. */
export interface HazardScoreResult {
  hazard: HazardId;
  score: number | null;
  generalScore?: number | null;
  level: RiskLevel | null;
  availability: DataAvailability;
  confidence: ConfidenceLevel | null;
  uncertaintyBand?: number;
  drivers: HazardScoreDriver[];
  missingInputs?: string[];
  caveats?: string[];
  advice?: string[];
  disclaimer?: string;
  updatedAt: string | null;
  sources: string[];
  warningFloorApplied?: WarningSeverity;
  epaAqi?: number | null;
  whoRatio?: number | null;
  climatologyBadge?: ClimatologyBadge | null;
}

/** Aggregated multi-hazard risk result across all four hazards. */
export interface OverallRiskResult {
  overallScore: number | null;
  overallLevel: RiskLevel | null;
  generalScore?: number | null;
  generalLevel?: RiskLevel | null;
  personalScore?: number | null;
  personalLevel?: RiskLevel | null;
  compoundBump: number;
  compoundPairs?: Array<[HazardId, HazardId]>;
  dominantHazard: HazardId | null;
  hazards: Record<HazardId, HazardScoreResult>;
  warnings: OfficialWarning[];
  warningState: WarningState;
  disclaimer: string;
  horizon?: Horizon;
  computedAt: string;
}

/** Age band options for on-device personal vulnerability scoring. */
export type AgeBand =
  | 'under_5'
  | '5_17'
  | '18_64'
  | '65_74'
  | '75_plus'
  | 'child'
  | 'adult'
  | 'older_adult';

/** Chronic health sensitivity categories (strictly on-device). */
export type ChronicCondition =
  | 'asthma'
  | 'copd'
  | 'respiratory'
  | 'cardiovascular'
  | 'hypertension'
  | 'diabetes'
  | 'kidney'
  | 'neurological'
  | (string & {});

/** Residential building type for on-device exposure scoring. */
export type DwellingType =
  | 'apartment'
  | 'detached'
  | 'house'
  | 'basement'
  | 'mobile'
  | 'informal'
  | 'other';

/** Floor level classification (affects both flood and heat exposure). */
export type FloorLevel = 'basement' | 'ground' | 'mid' | 'top';

/** Building thermal insulation quality. */
export type InsulationQuality = 'poor' | 'average' | 'good';

/** Primary indoor heating fuel (wood/coal introduces additive indoor PM2.5 exposure). */
export type HeatingFuel =
  | 'electric'
  | 'natural_gas'
  | 'district'
  | 'wood'
  | 'coal'
  | 'oil'
  | 'none'
  | 'other';

/** Primary daily commute mode. */
export type CommuteMode =
  | 'walk'
  | 'bike'
  | 'public_transit'
  | 'car'
  | 'remote';

/**
 * On-device personal sensitivity profile used exclusively in client-side scoring.
 *
 * PRIVACY INVARIANT: This object MUST remain strictly in browser local storage /
 * memory and MUST NEVER be serialized into API request bodies, query strings,
 * URLs, analytics, or server logs.
 */
export interface PersonalProfile {
  id?: string;
  name?: string;
  ageBand?: AgeBand;
  pregnancy?: boolean;
  chronicConditions?: ChronicCondition[];
  thermoregulationMedication?: boolean;
  mobilityLimit?: boolean;
  outdoorWorkerOrAthlete?: boolean;
  householdChildrenCount?: number;
  householdElderlyCount?: number;
  householdVulnerableCount?: number;
  dwellingType?: DwellingType;
  floorLevel?: FloorLevel | number;
  distanceToWaterM?: number | null;
  hasAirConditioning?: boolean;
  insulationQuality?: InsulationQuality;
  canSealWindows?: boolean;
  hasHepaPurifier?: boolean;
  heatingFuel?: HeatingFuel;
  hasVehicleAccess?: boolean;
  hasBackupPower?: boolean;
  dailyOutdoorHours?: number;
  commuteMode?: CommuteMode;
  updatedAt?: string;

  // Optional M1 legacy compatibility fields
  ageGroup?: 'child' | 'adult' | 'older_adult';
  respiratorySensitivity?: boolean;
  cardiovascularSensitivity?: boolean;
  heatSensitivity?: boolean;
  outdoorExposure?: 'low' | 'moderate' | 'high';
  homeFloodVulnerability?: 'low' | 'moderate' | 'high';
  coolingAccess?: 'reliable_ac' | 'limited' | 'none';
  airFiltrationAccess?: boolean;
}

/** Operational state of an upstream data provider or proxy adapter. */
export type ProviderState =
  | 'healthy'
  | 'ok'
  | 'degraded'
  | 'stale'
  | 'circuit_open'
  | 'down'
  | 'unconfigured'
  | 'disabled'
  | 'pending_m3';

/** Circuit breaker state for resilient external provider calls. */
export type CircuitBreakerState = 'closed' | 'open' | 'half_open';

/** Health and freshness report for a single upstream provider. */
export interface ProviderHealthStatus {
  id: string;
  name: string;
  state: ProviderState;
  circuitState?: CircuitBreakerState;
  latencyMs?: number | null;
  ttlMs?: number;
  maxStaleMs?: number;
  lastSuccessAt?: string | null;
  lastErrorAt?: string | null;
  lastError?: string | null;
  attribution?: string;
  message?: string;
}

/** Summary record for an administrative boundary unit (World / Country / Province / District). */
export interface AdminUnitSummary {
  id: string;
  name: string;
  localizedName?: Partial<Record<LanguageCode, string>>;
  level: 0 | 1 | 2 | 3;
  parentId: string | null;
  iso2?: string;
  centroid?: {
    lat: number;
    lon: number;
  };
  overallLevel?: RiskLevel | null;
  activeWarningSeverity?: WarningSeverity | null;
}

/* ==========================================================================
 * M2 — Boundaries, PMTiles, Projection & Turkish-Aware Geocoding Contracts
 * ========================================================================== */

/** Administrative hierarchy level: 0 = Country (ADM0), 1 = Province/State (ADM1), 2 = District (ADM2). */
export type AdminLevel = 0 | 1 | 2;

/** Geographic data resolution tier (1 = Türkiye full ADM2, 2 = Major ADM1 regions, 3 = Global ADM0). */
export type GeoTier = 1 | 2 | 3;

/** MapLibre projection mode persisted in browser storage. */
export type MapProjectionMode = 'globe' | 'mercator';

/** Method used to derive a polygon's representative point. */
export type RepPointSource = 'urban_center' | 'polylabel';

/** Canonical administrative unit record stored in `admin-index.json` and served by `/api/v1/boundaries/*`. */
export interface AdminUnitRecord {
  unitId: string;
  level: AdminLevel;
  iso2: string;
  parentId: string | null;
  name: string;
  nameTr: string;
  nameEn: string;
  searchKey: string;
  tier: GeoTier;
  hasChildren: boolean;
  /** Bounding box in [minLon, minLat, maxLon, maxLat] order. */
  bbox: [number, number, number, number];
  /** Representative point in [lon, lat] order. */
  repPoint: [number, number];
  repPointSource: RepPointSource;
  localizedLevelLabel: {
    tr: string;
    en: string;
  };
}

/** Attribution metadata for a source dataset included in a generated boundaries bundle. */
export interface BoundariesManifestSource {
  name: string;
  license: string;
  url?: string;
}

/** Manifest describing the generated PMTiles and admin index bundle in `data/generated/boundaries/`. */
export interface BoundariesManifest {
  generatedAt: string;
  version: string;
  sources: BoundariesManifestSource[];
  counts: {
    adm0: number;
    adm1: number;
    adm2: number;
  };
  files: {
    adm0: string;
    adm1: string;
    adm2_tr: string;
  };
}

/** Detail payload returned by `GET /api/v1/boundaries/unit/:unitId`. */
export interface AdminUnitDetailResponse {
  unit: AdminUnitRecord;
  ancestors: AdminUnitRecord[];
  childrenCount: number;
}

/** Children list payload returned by `GET /api/v1/boundaries/children`. */
export interface AdminChildrenResponse {
  parentId: string;
  count: number;
  items: AdminUnitRecord[];
}

/** Single geocoding match returned by `GET /api/v1/geocode`. */
export interface GeocodeResult {
  id: string;
  unitId?: string;
  name: string;
  displayName: string;
  adminLabel: string;
  iso2: string;
  level?: AdminLevel;
  lat: number;
  lon: number;
  bbox?: [number, number, number, number];
  source: 'local_admin' | 'open_meteo';
}

/** Response envelope returned by `GET /api/v1/geocode`. */
export interface GeocodeResponse {
  query: string;
  results: GeocodeResult[];
}

/* ==========================================================================
 * M3 — Live Hazard Point/Batch DTOs, Climatology, Cross-Checks & System Status
 * ========================================================================== */

/** Single time-series sample for UI sparklines across forecast horizons. */
export interface HorizonSeriesPoint {
  timestamp: string;
  tempC: number | null;
  apparentTempC: number | null;
  precipMm: number | null;
  windGustKmh: number | null;
  pm25UgM3: number | null;
}

/** Matched pre-baked ERA5 (1991–2020) monthly climatology percentiles for a location. */
export interface ClimatologySummary {
  month: number;
  tmaxP90: number;
  tmaxP95: number;
  tmaxP99: number;
  tminP90: number;
  tminP95: number;
  source: string;
  generatedAt: string;
  matchedCellId: string;
  distanceKm: number;
}

/** Supported independent secondary-source cross-check providers. */
export type CrossCheckProvider =
  | 'owm'
  | 'openaq'
  | 'mgm'
  | 'geos5'
  | 'gfs'
  | 'met_no'
  | 'sensor_community';

/** Independent secondary-source cross-check status for point hazard lookups. */
export interface CrossCheckSummary {
  provider: CrossCheckProvider;
  status: 'agreed' | 'disagreed' | 'unavailable' | 'unconfigured';
  notes: string[];
  fetchedAt: string | null;
}

/** Full normalized multi-hazard payload returned by `GET /api/v1/hazard/point`. */
export interface PointHazardResponse {
  coord: QuantizedCoord;
  iso2: string | null;
  horizon: Horizon;
  fetchedAt: string;
  stale: boolean;
  sources: string[];
  qualityFlags: string[];
  warningState: WarningState;
  warnings: OfficialWarning[];
  climatology: ClimatologySummary | null;
  crossChecks: CrossCheckSummary[];
  series: HorizonSeriesPoint[];
  hazards: Record<HazardId, NormalizedHazardInput>;
}

/** Single administrative unit coordinate entry in a `POST /api/v1/hazard/batch` request. */
export interface BatchHazardUnitInput {
  unitId: string;
  lat: number;
  lon: number;
  iso2?: string;
}

/** Request body for `POST /api/v1/hazard/batch`. */
export interface BatchHazardRequest {
  horizon: Horizon;
  units: BatchHazardUnitInput[];
}

/** Normalized multi-hazard result for one administrative unit in a batch response. */
export interface BatchHazardUnitResult {
  unitId: string;
  coord: QuantizedCoord;
  warningState: WarningState;
  warnings: OfficialWarning[];
  climatology: ClimatologySummary | null;
  hazards: Record<HazardId, NormalizedHazardInput>;
  stale: boolean;
}

/** Response envelope returned by `POST /api/v1/hazard/batch`. */
export interface BatchHazardResponse {
  horizon: Horizon;
  fetchedAt: string;
  count: number;
  items: BatchHazardUnitResult[];
}

/** Live provider, cache, and pre-baked artifact status returned by `GET /api/v1/status`. */
export interface SystemStatusResponse {
  status: 'ok' | 'degraded';
  timestamp: string;
  providers: ProviderHealthStatus[];
  cache: {
    keys: number;
    hits: number;
    misses: number;
  };
  artifacts: {
    boundariesGeneratedAt: string | null;
    era5GeneratedAt: string | null;
    era5CellCount: number;
    tier1GeneratedAt?: string | null;
    tier1Layers?: Tier1LayerStatus[];
  };
}

/* ==========================================================================
 * M5 / M6 / M7 — Detail Mode, On-Device Storage, Local Alerts, Tier-1 & POIs
 * ========================================================================== */

/** UI information-density preference persisted in browser storage (default: 'regular'). */
export type DetailMode = 'regular' | 'expert';

/** Category tag for an on-device saved place. */
export type SavedPlaceCategory = 'home' | 'work' | 'school' | 'other';

/**
 * User-saved place stored strictly on-device in IndexedDB (`aeolus_ondevice_v1`).
 * Coordinates are snapped via `quantizeCoord` before any network request.
 */
export interface SavedPlace {
  id: string;
  label: string;
  category: SavedPlaceCategory;
  unitId?: string;
  iso2?: string | null;
  name: string;
  lat: number;
  lon: number;
  createdAt: string;
}

/** Last-known hazard payload cached in IndexedDB for offline saved-place viewing (M7). */
export interface SavedPlaceSnapshot {
  placeId: string;
  horizon: Horizon;
  savedAt: string;
  pointData: PointHazardResponse;
}

/** On-device user-defined risk threshold alert rule (evaluated strictly locally). */
export interface LocalAlertRule {
  id: string;
  profileId: string;
  placeId: string;
  hazard: 'overall' | HazardId;
  threshold: number;
  enabled: boolean;
}

/** Locally triggered threshold alert record (never transmitted to any server). */
export interface TriggeredLocalAlert {
  id: string;
  ruleId: string;
  placeId: string;
  placeName: string;
  hazard: 'overall' | HazardId;
  score: number;
  threshold: number;
  level: RiskLevel;
  triggeredAt: string;
}

/** Slow satellite / terrain / infrastructure context layer identifiers. */
export type Tier1LayerId =
  | 'dem_slope'
  | 'sentinel3_lst'
  | 'worldcover'
  | 'osm_context'
  | 'nasa_gibs_lst';

/** Availability, provenance, coverage, and optional raster tile template for a context layer. */
export interface Tier1LayerStatus {
  id: Tier1LayerId;
  name: string;
  availability: DataAvailability;
  coverage?: 'global' | 'TR';
  generatedAt: string | null;
  source: string;
  note?: string;
  tileTemplate?: string;
  minZoom?: number;
  maxZoom?: number;
  bounds?: [number, number, number, number];
}

/** Response envelope returned by `GET /api/v1/tier1/context`. */
export interface Tier1ContextResponse {
  coord: QuantizedCoord;
  insideTier1: boolean;
  availability: DataAvailability;
  generatedAt: string | null;
  elevationM: number | null;
  slopePct: number | null;
  lstAnomalyC: number | null;
  imperviousFraction: number | null;
  greenFraction: number | null;
  distanceToWaterM: number | null;
  distanceToMajorRoadM: number | null;
  layers: Tier1LayerStatus[];
}

/** Supported cooling, clean-air, hydration, medical, and emergency shelter POI categories. */
export type PoiCategory =
  | 'hospital'
  | 'pharmacy'
  | 'park'
  | 'library'
  | 'mall'
  | 'drinking_water'
  | 'shelter';

/** Single nearby cooling/clean-air/shelter point of interest. */
export interface CoolingPoi {
  id: string;
  name: string;
  category: PoiCategory;
  lat: number;
  lon: number;
  distanceM: number;
  address?: string;
  source: 'tier1_osm' | 'overpass_live';
}

/** Response envelope returned by `GET /api/v1/pois`. */
export interface PoisResponse {
  coord: QuantizedCoord;
  radiusM: number;
  availability: DataAvailability;
  generatedAt: string | null;
  source: 'tier1_osm' | 'overpass_live' | 'unavailable';
  items: CoolingPoi[];
}
