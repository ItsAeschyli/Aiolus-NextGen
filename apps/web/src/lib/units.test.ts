import { describe, expect, it } from 'vitest';
import {
  formatDistance,
  formatMetricValue,
  formatPm25,
  formatPrecipitation,
  formatTemperature,
  formatWindSpeed,
} from './units';

describe('apps/web/src/lib/units', () => {
  describe('formatTemperature', () => {
    it('formats Celsius in tr and en locales', () => {
      expect(formatTemperature(25.4, 'metric', 'tr')).toBe('25,4 °C');
      expect(formatTemperature(25.4, 'metric', 'en')).toBe('25.4 °C');
      expect(formatTemperature(0, 'metric', 'tr')).toBe('0 °C');
      expect(formatTemperature(-0, 'metric', 'en')).toBe('0 °C');
    });

    it('converts Celsius to Fahrenheit cleanly in imperial mode', () => {
      expect(formatTemperature(0, 'imperial', 'en')).toBe('32 °F');
      expect(formatTemperature(100, 'imperial', 'en')).toBe('212 °F');
      expect(formatTemperature(35.5, 'imperial', 'en')).toBe('95.9 °F');
      expect(formatTemperature(35.5, 'imperial', 'tr')).toBe('95,9 °F');
      expect(formatTemperature(-10, 'imperial', 'en')).toBe('14 °F');
    });

    it('returns em-dash for nullish or non-finite values', () => {
      expect(formatTemperature(null, 'metric', 'tr')).toBe('—');
      expect(formatTemperature(undefined, 'imperial', 'en')).toBe('—');
      expect(formatTemperature(Number.NaN, 'metric', 'en')).toBe('—');
      expect(formatTemperature(Number.POSITIVE_INFINITY, 'imperial', 'tr')).toBe('—');
    });
  });

  describe('formatWindSpeed', () => {
    it('formats km/sa (tr), km/h (en), and mph (imperial)', () => {
      expect(formatWindSpeed(45.5, 'metric', 'tr')).toBe('45,5 km/sa');
      expect(formatWindSpeed(45.5, 'metric', 'en')).toBe('45.5 km/h');
      expect(formatWindSpeed(100, 'imperial', 'en')).toBe('62.1 mph');
      expect(formatWindSpeed(100, 'imperial', 'tr')).toBe('62,1 mph');
      expect(formatWindSpeed(null, 'metric', 'tr')).toBe('—');
    });
  });

  describe('formatPrecipitation', () => {
    it('formats mm in metric and inches in imperial', () => {
      expect(formatPrecipitation(12.5, 'metric', 'tr')).toBe('12,5 mm');
      expect(formatPrecipitation(12.5, 'metric', 'en')).toBe('12.5 mm');
      expect(formatPrecipitation(25.4, 'imperial', 'en')).toBe('1 in');
      expect(formatPrecipitation(5, 'imperial', 'en')).toBe('0.2 in');
      expect(formatPrecipitation(5, 'imperial', 'tr')).toBe('0,2 in');
      expect(formatPrecipitation(undefined, 'imperial', 'en')).toBe('—');
    });
  });

  describe('formatPm25', () => {
    it('formats PM2.5 in µg/m³ with localized decimals', () => {
      expect(formatPm25(18.4, 'tr')).toBe('18,4 µg/m³');
      expect(formatPm25(18.4, 'en')).toBe('18.4 µg/m³');
      expect(formatPm25(null, 'tr')).toBe('—');
    });
  });

  describe('formatDistance', () => {
    it('formats metric meters and kilometers', () => {
      expect(formatDistance(450, 'metric', 'tr')).toBe('450 m');
      expect(formatDistance(999, 'metric', 'en')).toBe('999 m');
      expect(formatDistance(1000, 'metric', 'tr')).toBe('1 km');
      expect(formatDistance(2450, 'metric', 'tr')).toBe('2,5 km');
      expect(formatDistance(2450, 'metric', 'en')).toBe('2.5 km');
    });

    it('formats imperial feet and miles', () => {
      expect(formatDistance(100, 'imperial', 'en')).toBe('328 ft');
      expect(formatDistance(1609.344, 'imperial', 'en')).toBe('1 mi');
      expect(formatDistance(2414.016, 'imperial', 'en')).toBe('1.5 mi');
      expect(formatDistance(2414.016, 'imperial', 'tr')).toBe('1,5 mi');
      expect(formatDistance(null, 'imperial', 'en')).toBe('—');
    });
  });

  describe('formatMetricValue', () => {
    it('auto-converts temperature, wind speed, precipitation, and distance drivers', () => {
      expect(formatMetricValue(30, '°C', 'imperial', 'en')).toBe('86 °F');
      expect(formatMetricValue(30, '°C', 'metric', 'tr')).toBe('30 °C');
      expect(formatMetricValue(80, 'km/h', 'imperial', 'en')).toBe('49.7 mph');
      expect(formatMetricValue(80, 'km/h', 'metric', 'tr')).toBe('80 km/sa');
      expect(formatMetricValue(25.4, 'mm', 'imperial', 'en')).toBe('1 in');
      expect(formatMetricValue(1500, 'm', 'metric', 'tr')).toBe('1,5 km');
      expect(formatMetricValue(1609.344, 'm', 'imperial', 'en')).toBe('1 mi');
    });

    it('handles PM2.5, indoor delta, passthrough units, and missing units', () => {
      expect(formatMetricValue(22.3, 'µg/m³', 'imperial', 'en')).toBe('22.3 µg/m³');
      expect(formatMetricValue(12.5, '+µg/m³', 'metric', 'tr')).toBe('+12,5 µg/m³');
      expect(formatMetricValue(1850, 'J/kg', 'imperial', 'en')).toBe('1,850 J/kg');
      expect(formatMetricValue(85, '%', 'metric', 'tr')).toBe('85 %');
      expect(formatMetricValue(42.6, undefined, 'metric', 'tr')).toBe('42,6');
      expect(formatMetricValue(null, '°C', 'metric', 'tr')).toBe('—');
    });
  });
});
