import type { LanguageCode, UnitSystem } from '@aiolus/shared-types';

const UNAVAILABLE = '—';

const KMH_TO_MPH = 0.621371192237334;
const MM_TO_INCHES = 1 / 25.4;
const METERS_TO_FEET = 3.280839895013123;
const METERS_TO_MILES = 1 / 1609.344;

function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function getLocale(lang: LanguageCode): string {
  return lang === 'tr' ? 'tr-TR' : 'en-US';
}

function formatNumber(
  value: number,
  lang: LanguageCode,
  options: Intl.NumberFormatOptions = { maximumFractionDigits: 1 },
): string {
  // Normalize -0 to 0 so localized output never renders "-0"
  const normalized = Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : value;
  return new Intl.NumberFormat(getLocale(lang), options).format(normalized);
}

export function formatTemperature(
  celsius: number | null | undefined,
  unitSystem: UnitSystem,
  lang: LanguageCode,
): string {
  if (!isFiniteNumber(celsius)) {
    return UNAVAILABLE;
  }

  if (unitSystem === 'imperial') {
    const fahrenheit = (celsius * 9) / 5 + 32;
    return `${formatNumber(fahrenheit, lang, { maximumFractionDigits: 1 })} °F`;
  }

  return `${formatNumber(celsius, lang, { maximumFractionDigits: 1 })} °C`;
}

export function formatWindSpeed(
  kmh: number | null | undefined,
  unitSystem: UnitSystem,
  lang: LanguageCode,
): string {
  if (!isFiniteNumber(kmh)) {
    return UNAVAILABLE;
  }

  if (unitSystem === 'imperial') {
    const mph = kmh * KMH_TO_MPH;
    return `${formatNumber(mph, lang, { maximumFractionDigits: 1 })} mph`;
  }

  const unitLabel = lang === 'tr' ? 'km/sa' : 'km/h';
  return `${formatNumber(kmh, lang, { maximumFractionDigits: 1 })} ${unitLabel}`;
}

export function formatPrecipitation(
  mm: number | null | undefined,
  unitSystem: UnitSystem,
  lang: LanguageCode,
): string {
  if (!isFiniteNumber(mm)) {
    return UNAVAILABLE;
  }

  if (unitSystem === 'imperial') {
    const inches = mm * MM_TO_INCHES;
    return `${formatNumber(inches, lang, { maximumFractionDigits: 2 })} in`;
  }

  return `${formatNumber(mm, lang, { maximumFractionDigits: 1 })} mm`;
}

export function formatPm25(
  ugM3: number | null | undefined,
  lang: LanguageCode,
): string {
  if (!isFiniteNumber(ugM3)) {
    return UNAVAILABLE;
  }

  return `${formatNumber(ugM3, lang, { maximumFractionDigits: 1 })} µg/m³`;
}

export function formatDistance(
  meters: number | null | undefined,
  unitSystem: UnitSystem,
  lang: LanguageCode,
): string {
  if (!isFiniteNumber(meters)) {
    return UNAVAILABLE;
  }

  const absMeters = Math.abs(meters);

  if (unitSystem === 'imperial') {
    const miles = meters * METERS_TO_MILES;
    if (Math.abs(miles) >= 0.1) {
      return `${formatNumber(miles, lang, { maximumFractionDigits: 1 })} mi`;
    }
    const feet = meters * METERS_TO_FEET;
    return `${formatNumber(feet, lang, { maximumFractionDigits: 0 })} ft`;
  }

  if (absMeters >= 1000) {
    const km = meters / 1000;
    return `${formatNumber(km, lang, { maximumFractionDigits: 1 })} km`;
  }

  return `${formatNumber(meters, lang, { maximumFractionDigits: 0 })} m`;
}

export function formatMetricValue(
  value: number | null | undefined,
  unit: string | undefined,
  unitSystem: UnitSystem,
  lang: LanguageCode,
): string {
  if (!isFiniteNumber(value)) {
    return UNAVAILABLE;
  }

  const normalizedUnit = unit?.trim();
  if (!normalizedUnit) {
    return formatNumber(value, lang, { maximumFractionDigits: 1 });
  }

  switch (normalizedUnit) {
    case '°C':
      return formatTemperature(value, unitSystem, lang);
    case 'km/h':
    case 'km/sa':
      return formatWindSpeed(value, unitSystem, lang);
    case 'mm':
      return formatPrecipitation(value, unitSystem, lang);
    case 'm':
      return formatDistance(value, unitSystem, lang);
    case 'µg/m³':
      return formatPm25(value, lang);
    case '+µg/m³': {
      const sign = value > 0 ? '+' : '';
      return `${sign}${formatPm25(value, lang)}`;
    }
    default:
      return `${formatNumber(value, lang, { maximumFractionDigits: 1 })} ${normalizedUnit}`;
  }
}
