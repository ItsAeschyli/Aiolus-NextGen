/**
 * Embedded typed threshold tables and scientific source citations for @aiolus/scoring.
 *
 * Strictly zero runtime dependencies and zero I/O — mirrors `data/thresholds/{heat,flood,air,storm}.json`
 * so identical cited thresholds run identically in browser, Web Worker, and Node/Vitest.
 */

import type { RiskLevel } from '@aiolus/shared-types';

export interface ThresholdSourceCitation {
  readonly id: string;
  readonly citation: string;
  readonly url: string;
}

export interface BandThreshold {
  readonly category: string;
  readonly min: number | null;
  readonly max: number | null;
  readonly aiolusLevel: RiskLevel;
}

export interface MgmRainfallClass {
  readonly classTr: string;
  readonly classEn: string;
  readonly min: number;
  readonly max: number | null;
  readonly aiolusLevel: RiskLevel;
}

export interface Epa2024Pm25Breakpoint {
  readonly category:
    | 'good'
    | 'moderate'
    | 'unhealthy_for_sensitive_groups'
    | 'unhealthy'
    | 'very_unhealthy'
    | 'hazardous';
  readonly aqiLow: number;
  readonly aqiHigh: number;
  readonly concLow: number;
  readonly concHigh: number;
  readonly aiolusLevel: RiskLevel;
}

export interface BulkShearClass {
  readonly category: 'weak_pulse' | 'moderate_multicell' | 'strong_supercell' | 'extreme_organized';
  readonly min: number;
  readonly max: number | null;
}

export const HEAT_THRESHOLDS = {
  hazard: 'heat' as const,
  version: '1.0.0',
  sources: [
    {
      id: 'utci-brode-2012',
      citation:
        'Bröde, P., Fiala, D., Błażejczyk, K., Holmér, I., Jendritzky, G., Kampmann, B., Tinz, B., & Havenith, G. (2012). Deriving the operational procedure for the Universal Thermal Climate Index (UTCI). International Journal of Biometeorology, 56(3), 481-494.',
      url: 'https://doi.org/10.1007/s00484-011-0454-1',
    },
    {
      id: 'stull-2011-wet-bulb',
      citation:
        'Stull, R. (2011). Wet-Bulb Temperature from Relative Humidity and Air Temperature. Journal of Applied Meteorology and Climatology, 50(11), 2267-2269.',
      url: 'https://doi.org/10.1175/JAMC-D-11-0143.1',
    },
    {
      id: 'iso-7243-2017',
      citation:
        'ISO 7243:2017 Ergonomics of the thermal environment — Assessment of heat stress using the WBGT (wet bulb globe temperature) index.',
      url: 'https://www.iso.org/standard/67188.html',
    },
    {
      id: 'nws-rothfusz-1990',
      citation:
        'Rothfusz, L. P. (1990). The Heat Index "Equation" (or, More Than You Ever Wanted to Know About Heat Index). NWS Technical Attachment SR 90-23.',
      url: 'https://www.weather.gov/media/ffc/ta_htindx.PDF',
    },
    {
      id: 'wmo-etccdi-tropical-nights',
      citation:
        'WMO Expert Team on Climate Change Detection and Indices (ETCCDI): Tropical Nights (TR, daily minimum temperature >= 20 °C) and warm-spell duration guidelines.',
      url: 'https://community.wmo.int/en/activity-areas/climate/climate-indices',
    },
  ] satisfies ReadonlyArray<ThresholdSourceCitation>,
  utciCelsius: [
    { category: 'no_thermal_stress', min: 9, max: 26, aiolusLevel: 1 },
    { category: 'moderate_heat_stress', min: 26, max: 32, aiolusLevel: 2 },
    { category: 'strong_heat_stress', min: 32, max: 38, aiolusLevel: 3 },
    { category: 'very_strong_heat_stress', min: 38, max: 46, aiolusLevel: 4 },
    { category: 'extreme_heat_stress', min: 46, max: null, aiolusLevel: 5 },
  ] satisfies ReadonlyArray<BandThreshold>,
  wbgtCelsius: {
    iso7243ReferenceLimits: {
      acclimatized: {
        resting115W: 33,
        low180W: 30,
        moderate300W: 28,
        high415W: 26,
        veryHigh520W: 25,
      },
      unacclimatized: {
        resting115W: 32,
        low180W: 29,
        moderate300W: 26,
        high415W: 23,
        veryHigh520W: 20,
      },
    },
    outdoorScreeningBands: [
      { category: 'low', min: null, max: 25, aiolusLevel: 1 },
      { category: 'moderate', min: 25, max: 28, aiolusLevel: 2 },
      { category: 'elevated', min: 28, max: 30, aiolusLevel: 3 },
      { category: 'high', min: 30, max: 32, aiolusLevel: 4 },
      { category: 'extreme', min: 32, max: null, aiolusLevel: 5 },
    ] satisfies ReadonlyArray<BandThreshold>,
  },
  tropicalNightsCelsius: {
    wmoTropicalNightTmin: 20.0,
    severeWarmNightTmin: 25.0,
    extremeWarmNightTmin: 28.0,
  },
  climatologyPercentiles: {
    p90: 90,
    p95: 95,
    p99: 99,
  },
} as const;

export const FLOOD_THRESHOLDS = {
  hazard: 'flood' as const,
  version: '1.0.0',
  sources: [
    {
      id: 'mgm-rainfall-classes',
      citation:
        'Turkish State Meteorological Service (Meteoroloji Genel Müdürlüğü — MGM). Yağış Şiddeti Sınıflandırması (12-hour precipitation warning classes).',
      url: 'https://www.mgm.gov.tr/site/yardim1.aspx?=YagisSiddeti',
    },
    {
      id: 'wmo-flash-flood-guidance',
      citation:
        'World Meteorological Organization (WMO). Flash Flood Guidance System (FFGS) and Guide to Hydrological Practices (WMO-No. 168).',
      url: 'https://community.wmo.int/en/activity-areas/hydrology-and-water-resources',
    },
    {
      id: 'glofas-return-periods',
      citation:
        'Copernicus Emergency Management Service — Global Flood Awareness System (GloFAS). River discharge return-period thresholds (2-year, 5-year, 20-year).',
      url: 'https://global-flood.emergency.copernicus.eu/',
    },
  ] satisfies ReadonlyArray<ThresholdSourceCitation>,
  mgmRainfall12hMm: [
    { classTr: 'Hafif Yağış', classEn: 'Light Rain', min: 0.1, max: 5.0, aiolusLevel: 1 },
    { classTr: 'Orta Kuvvette Yağış', classEn: 'Moderate Rain', min: 5.1, max: 20.0, aiolusLevel: 2 },
    { classTr: 'Kuvvetli Yağış', classEn: 'Heavy Rain', min: 20.1, max: 50.0, aiolusLevel: 3 },
    { classTr: 'Çok Kuvvetli Yağış', classEn: 'Very Heavy Rain', min: 50.1, max: 75.0, aiolusLevel: 4 },
    { classTr: 'Şiddetli Yağış', classEn: 'Severe Rain', min: 75.1, max: 100.0, aiolusLevel: 5 },
    { classTr: 'Aşırı Yağış', classEn: 'Extreme Rain', min: 100.1, max: null, aiolusLevel: 5 },
  ] satisfies ReadonlyArray<MgmRainfallClass>,
  shortDurationRainfall1hMm: [
    { category: 'normal', min: 0, max: 10, aiolusLevel: 1 },
    { category: 'ponding_possible', min: 10, max: 20, aiolusLevel: 2 },
    { category: 'urban_flash_flood_watch', min: 20, max: 35, aiolusLevel: 3 },
    { category: 'flash_flood_high', min: 35, max: 50, aiolusLevel: 4 },
    { category: 'flash_flood_extreme', min: 50, max: null, aiolusLevel: 5 },
  ] satisfies ReadonlyArray<BandThreshold>,
  rainfall3hMm: [
    { category: 'normal', min: 0, max: 15, aiolusLevel: 1 },
    { category: 'moderate', min: 15, max: 35, aiolusLevel: 2 },
    { category: 'heavy', min: 35, max: 60, aiolusLevel: 3 },
    { category: 'very_heavy', min: 60, max: 90, aiolusLevel: 4 },
    { category: 'extreme', min: 90, max: null, aiolusLevel: 5 },
  ] satisfies ReadonlyArray<BandThreshold>,
  rainfall24hMm: [
    { category: 'light', min: 0, max: 10, aiolusLevel: 1 },
    { category: 'moderate', min: 10, max: 30, aiolusLevel: 2 },
    { category: 'heavy', min: 30, max: 65, aiolusLevel: 3 },
    { category: 'very_heavy', min: 65, max: 100, aiolusLevel: 4 },
    { category: 'extreme', min: 100, max: null, aiolusLevel: 5 },
  ] satisfies ReadonlyArray<BandThreshold>,
  glofasReturnPeriodsYears: [
    { category: 'below_bankfull', min: null, max: 2, aiolusLevel: 1 },
    { category: 'yellow_2yr', min: 2, max: 5, aiolusLevel: 3 },
    { category: 'red_5yr', min: 5, max: 20, aiolusLevel: 4 },
    { category: 'purple_20yr_plus', min: 20, max: null, aiolusLevel: 5 },
  ] satisfies ReadonlyArray<BandThreshold>,
} as const;

export const AIR_THRESHOLDS = {
  hazard: 'air' as const,
  version: '1.0.0',
  sources: [
    {
      id: 'us-epa-2024-pm25-aqi',
      citation:
        'U.S. Environmental Protection Agency (2024). Reconsideration of the National Ambient Air Quality Standards for Particulate Matter (89 FR 16202), revised PM2.5 AQI breakpoints effective May 6, 2024.',
      url: 'https://www.epa.gov/pm-pollution/national-ambient-air-quality-standards-naaqs-pm',
    },
    {
      id: 'who-2021-aqg',
      citation:
        'World Health Organization (2021). WHO global air quality guidelines: particulate matter (PM2.5 and PM10), ozone, nitrogen dioxide, sulfur dioxide and carbon monoxide.',
      url: 'https://www.who.int/publications/i/item/9789240034228',
    },
  ] satisfies ReadonlyArray<ThresholdSourceCitation>,
  usEpa2024Pm25Breakpoints: [
    { category: 'good', aqiLow: 0, aqiHigh: 50, concLow: 0.0, concHigh: 9.0, aiolusLevel: 1 },
    { category: 'moderate', aqiLow: 51, aqiHigh: 100, concLow: 9.1, concHigh: 35.4, aiolusLevel: 2 },
    {
      category: 'unhealthy_for_sensitive_groups',
      aqiLow: 101,
      aqiHigh: 150,
      concLow: 35.5,
      concHigh: 55.4,
      aiolusLevel: 3,
    },
    { category: 'unhealthy', aqiLow: 151, aqiHigh: 200, concLow: 55.5, concHigh: 125.4, aiolusLevel: 4 },
    {
      category: 'very_unhealthy',
      aqiLow: 201,
      aqiHigh: 300,
      concLow: 125.5,
      concHigh: 225.4,
      aiolusLevel: 5,
    },
    { category: 'hazardous', aqiLow: 301, aqiHigh: 500, concLow: 225.5, concHigh: 325.4, aiolusLevel: 5 },
  ] satisfies ReadonlyArray<Epa2024Pm25Breakpoint>,
  who2021AqgUgM3: {
    pm25: { avg24h: 15, annual: 5 },
    pm10: { avg24h: 45, annual: 15 },
    o3: { avg8h: 100, peakSeason: 60 },
    no2: { avg24h: 25, annual: 10 },
    so2: { avg24h: 40 },
  },
  horizonHonestyPolicy: {
    maxForecastHours: 120,
    beyondMaxAvailability: 'unavailable_at_horizon' as const,
  },
} as const;

export const STORM_THRESHOLDS = {
  hazard: 'storm' as const,
  version: '1.0.0',
  sources: [
    {
      id: 'nws-severe-thunderstorm',
      citation:
        'U.S. National Weather Service (NWS) Storm Prediction Center. Severe Thunderstorm Warning criteria: damaging wind gusts >= 58 mph (~93 km/h, 25.9 m/s) or hail >= 1 inch (2.54 cm).',
      url: 'https://www.spc.noaa.gov/misc/about.html',
    },
    {
      id: 'estofex-wmo-convective',
      citation:
        'European Storm Forecast Experiment (ESTOFEX) & WMO Severe Weather Forecasting Programme convective parameter guidance (CAPE, Lifted Index, CIN, 0-6 km bulk wind shear).',
      url: 'https://www.estofex.org/guide/',
    },
  ] satisfies ReadonlyArray<ThresholdSourceCitation>,
  windGustKmh: [
    { category: 'calm_to_fresh', min: 0, max: 50, aiolusLevel: 1 },
    { category: 'strong_breeze', min: 50, max: 70, aiolusLevel: 2 },
    { category: 'gale_force', min: 70, max: 93, aiolusLevel: 3 },
    { category: 'nws_severe_wind', min: 93, max: 121, aiolusLevel: 4 },
    { category: 'significant_severe_destructive', min: 121, max: null, aiolusLevel: 5 },
  ] satisfies ReadonlyArray<BandThreshold>,
  capeJKg: [
    { category: 'weak', min: 0, max: 500, aiolusLevel: 1 },
    { category: 'marginal', min: 500, max: 1000, aiolusLevel: 2 },
    { category: 'moderate', min: 1000, max: 2500, aiolusLevel: 3 },
    { category: 'strong', min: 2500, max: 3500, aiolusLevel: 4 },
    { category: 'extreme', min: 3500, max: null, aiolusLevel: 5 },
  ] satisfies ReadonlyArray<BandThreshold>,
  liftedIndexCelsius: [
    { category: 'stable', min: 0, max: null, aiolusLevel: 1 },
    { category: 'marginally_unstable', min: -3, max: 0, aiolusLevel: 2 },
    { category: 'moderately_unstable', min: -6, max: -3, aiolusLevel: 3 },
    { category: 'very_unstable', min: -9, max: -6, aiolusLevel: 4 },
    { category: 'extremely_unstable', min: null, max: -9, aiolusLevel: 5 },
  ] satisfies ReadonlyArray<BandThreshold>,
  cinJKg: {
    weakCapMin: -25,
    moderateCapRange: [-100, -25] as readonly [number, number],
    strongCapRange: [-200, -100] as readonly [number, number],
    suppressingBelow: -200,
  },
  bulkShear06Ms: [
    { category: 'weak_pulse', min: 0, max: 10 },
    { category: 'moderate_multicell', min: 10, max: 18 },
    { category: 'strong_supercell', min: 18, max: 25 },
    { category: 'extreme_organized', min: 25, max: null },
  ] satisfies ReadonlyArray<BulkShearClass>,
} as const;

export const ALL_THRESHOLD_TABLES = {
  heat: HEAT_THRESHOLDS,
  flood: FLOOD_THRESHOLDS,
  air: AIR_THRESHOLDS,
  storm: STORM_THRESHOLDS,
} as const;
