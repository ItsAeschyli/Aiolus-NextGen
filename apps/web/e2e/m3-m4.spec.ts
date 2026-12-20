import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

function buildFixturePointHazard(horizon: string) {
  const is7d = horizon === '+7d';
  const nowIso = '2026-07-18T12:00:00.000Z';

  return {
    coord: { lat: 39.915, lon: 32.865, gridDeg: 0.015, cellId: '39.9150,32.8650' },
    iso2: 'TR',
    horizon,
    fetchedAt: nowIso,
    stale: false,
    sources: ['Open-Meteo Forecast', 'Open-Meteo Air Quality', 'Open-Meteo Flood', 'ERA5 1991-2020'],
    qualityFlags: [],
    warningState: 'active',
    warnings: [
      {
        id: 'mgm-ankara-heat-01',
        source: 'MGM MeteoUyarı',
        severity: 'orange',
        hazards: ['heat'],
        title: 'Ankara Sıcak Hava Dalgası Uyarısı',
        description: 'Öğle saatlerinde sıcaklıkların mevsim normallerinin üzerinde seyretmesi bekleniyor.',
        effectiveFrom: '2026-07-18T09:00:00.000Z',
        expiresAt: '2026-07-18T21:00:00.000Z',
      },
    ],
    climatology: {
      month: 7,
      tmaxP90: 33.4,
      tmaxP95: 35.2,
      tmaxP99: 37.8,
      tminP90: 19.6,
      tminP95: 21.1,
      source: 'ERA5 via Open-Meteo Historical Weather API',
      generatedAt: '2026-07-01T00:00:00.000Z',
      matchedCellId: 'TR:06',
      distanceKm: 4.2,
    },
    crossChecks: [
      {
        provider: 'owm',
        status: 'agreed',
        notes: [],
        fetchedAt: nowIso,
      },
    ],
    series: [
      { timestamp: '2026-07-18T09:00:00Z', tempC: 31.2, apparentTempC: 32.5, precipMm: 0, windGustKmh: 28, pm25UgM3: 26 },
      { timestamp: '2026-07-18T10:00:00Z', tempC: 33.8, apparentTempC: 35.1, precipMm: 0.2, windGustKmh: 34, pm25UgM3: 32 },
      { timestamp: '2026-07-18T11:00:00Z', tempC: 35.6, apparentTempC: 37.0, precipMm: 0.4, windGustKmh: 42, pm25UgM3: 39 },
      { timestamp: '2026-07-18T12:00:00Z', tempC: 36.4, apparentTempC: 38.2, precipMm: 1.2, windGustKmh: 54, pm25UgM3: 44 },
    ],
    hazards: {
      heat: {
        hazard: 'heat',
        horizon,
        observedAt: nowIso,
        sources: ['Open-Meteo Forecast', 'ERA5 1991-2020'],
        availability: 'available',
        confidence: 'high',
        metrics: {
          temperatureC: 36.4,
          apparentTemperatureC: 38.2,
          relativeHumidityPct: 38,
          dewPointC: 19.5,
          shortwaveRadiationWm2: 780,
          minNightTemperatureC: 21.8,
          consecutiveHotDays: 3,
          climatologyPercentile: 96,
          sustainedWindKmh: 14,
        },
      },
      flood: {
        hazard: 'flood',
        horizon,
        observedAt: nowIso,
        sources: ['Open-Meteo Forecast', 'Open-Meteo Flood'],
        availability: 'available',
        confidence: 'high',
        metrics: {
          rain1hMm: 1.2,
          rain3hMm: 2.5,
          rain24hMm: 8.0,
          rain72hMm: 14.0,
          soilMoistureIndex: 0.34,
          riverDischargeM3s: 12,
          riverDischargeMedianM3s: 10,
        },
      },
      air: is7d
        ? {
            hazard: 'air',
            horizon,
            observedAt: null,
            sources: ['Open-Meteo Air Quality'],
            availability: 'unavailable_at_horizon',
            confidence: null,
            metrics: {},
          }
        : {
            hazard: 'air',
            horizon,
            observedAt: nowIso,
            sources: ['Open-Meteo Air Quality'],
            availability: 'available',
            confidence: 'high',
            metrics: {
              pm25UgM3: 44.2,
              pm25Mean24hUgM3: 38.5,
              pm10UgM3: 68.0,
              ozoneUgM3: 112.0,
              no2UgM3: 29.0,
            },
          },
      storm: {
        hazard: 'storm',
        horizon,
        observedAt: nowIso,
        sources: ['Open-Meteo Forecast'],
        availability: 'available',
        confidence: is7d ? 'low' : 'medium',
        metrics: {
          windGustKmh: 58,
          sustainedWindKmh: 28,
          capeJKg: 950,
          liftedIndexC: -3.2,
          cinJKg: 20,
          bulkShear06Ms: 16,
          freezingLevelHeightM: 3400,
        },
      },
    },
  };
}

async function interceptPointHazard(page: Page) {
  await page.route('**/api/v1/hazard/point*', async (route) => {
    const reqUrl = new URL(route.request().url());
    const horizon = reqUrl.searchParams.get('horizon') ?? 'now';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(buildFixturePointHazard(horizon)),
    });
  });

  await page.route('**/api/v1/hazard/batch*', async (route) => {
    const body = route.request().postDataJSON() as {
      horizon?: string;
      units?: Array<{ unitId: string; lat: number; lon: number }>;
    };
    const horizon = body?.horizon ?? 'now';
    const fixture = buildFixturePointHazard(horizon);
    const items = (body?.units ?? []).map((u) => ({
      unitId: u.unitId,
      coord: { lat: u.lat, lon: u.lon, gridDeg: 0.015, cellId: `${u.lat},${u.lon}` },
      warningState: fixture.warningState,
      warnings: fixture.warnings,
      climatology: fixture.climatology,
      hazards: fixture.hazards,
      stale: false,
    }));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        horizon,
        fetchedAt: fixture.fetchedAt,
        count: items.length,
        items,
      }),
    });
  });
}

test.describe('Aiolus M3 + M4 Live Scoring, Explainability, Horizon Honesty & Status', () => {
  test('1. Selecting Çankaya renders Overall + 4 Hazard Cards, sparklines, warning banner & 112 disclaimer', async ({
    page,
  }) => {
    await interceptPointHazard(page);
    await page.goto('/?c=TR&a1=TR:06&a2=TR:06:cankaya&view=list');
    await page.getByRole('button', { name: 'Uzman', exact: true }).click();

    const panel = page.getByRole('complementary', { name: 'Yer detayı ve risk özeti' });
    await expect(panel).toContainText('Çankaya');

    // Warning banner + ERA5 badge + 4 hazard cards
    await expect(panel).toContainText('Ankara Sıcak Hava Dalgası Uyarısı');
    await expect(panel).toContainText('ERA5 (1991–2020)');
    await expect(panel.locator('[data-hazard="heat"]')).toBeVisible();
    await expect(panel.locator('[data-hazard="flood"]')).toBeVisible();
    await expect(panel.locator('[data-hazard="air"]')).toBeVisible();
    await expect(panel.locator('[data-hazard="storm"]')).toBeVisible();

    // Sparklines rendered inside hazard cards
    await expect(panel.locator('.sparkline')).toHaveCount(4);

    // Persistent 112 emergency disclaimer
    await expect(panel).toContainText("Tıbbi tavsiye değildir; acil durumlarda 112'yi");
  });

  test('2. Clicking "Neden bu skor?" expands drivers, sources, caveats & rule-based public-health advice', async ({
    page,
  }) => {
    await interceptPointHazard(page);
    await page.goto('/?c=TR&a1=TR:06&a2=TR:06:cankaya&view=list');
    await page.getByRole('button', { name: 'Uzman', exact: true }).click();

    const panel = page.getByRole('complementary', { name: 'Yer detayı ve risk özeti' });
    const heatCard = panel.locator('[data-hazard="heat"]');
    await expect(heatCard).toBeVisible();

    const toggleBtn = heatCard.locator('button[aria-expanded]');
    await expect(toggleBtn).toContainText('Neden bu skor?');
    await toggleBtn.click();

    await expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(heatCard).toContainText('Katkı faktörleri');
    await expect(heatCard).toContainText('Önerilen önlemler');
    await expect(heatCard).toContainText('Open-Meteo Forecast');
  });

  test('3. Switching TimeSlider to +7 gün displays honest unavailable_at_horizon on Air Quality without zeroing', async ({
    page,
  }) => {
    await interceptPointHazard(page);
    await page.goto('/?c=TR&a1=TR:06&a2=TR:06:cankaya&view=list');
    await page.getByRole('button', { name: 'Uzman', exact: true }).click();

    const panel = page.getByRole('complementary', { name: 'Yer detayı ve risk özeti' });
    const airCard = panel.locator('[data-hazard="air"]');
    await expect(airCard).toHaveAttribute('data-availability', 'available');

    // Switch TimeSlider to +7 gün
    await page.getByRole('radio', { name: '+7 gün' }).click();

    await expect(airCard).toHaveAttribute('data-availability', 'unavailable_at_horizon');
    await expect(airCard).toContainText('Bu tahmin ufkunda veri mevcut değil');
    await expect(airCard).toContainText('—');
  });

  test('4. Navigating to /status renders live provider health cards, circuit states, cache stats & ERA5 artifacts', async ({
    page,
  }) => {
    await page.goto('/status');

    const statusSection = page.getByRole('region', { name: 'Veri sağlayıcı sağlık durumu' });
    await expect(statusSection).toBeVisible();
    await expect(statusSection).toContainText('Sistem ve Sağlayıcı Sağlık Durumu');
    await expect(statusSection).toContainText('Önbellek İstatistikleri');
    await expect(statusSection).toContainText('ERA5 Klimatoloji');
    await expect(statusSection).toContainText('Devre kesici');

    // Live /api/v1/status returns multiple registered providers
    const providerCards = statusSection.locator('.provider-card');
    expect(await providerCards.count()).toBeGreaterThanOrEqual(5);
  });

  test('5. Axe accessibility audit has 0 critical and 0 serious violations on expanded Place Drawer & /status in Light and Dark themes', async ({
    page,
  }) => {
    await interceptPointHazard(page);
    await page.goto('/?c=TR&a1=TR:06&a2=TR:06:cankaya&view=list');
    await page.getByRole('button', { name: 'Uzman', exact: true }).click();

    const panel = page.getByRole('complementary', { name: 'Yer detayı ve risk özeti' });
    const heatCard = panel.locator('[data-hazard="heat"]');
    await expect(heatCard).toBeVisible();
    await heatCard.getByRole('button', { name: 'Neden bu skor?' }).click();
    await expect(heatCard).toContainText('Önerilen önlemler');

    // Audit expanded Place Drawer in Light theme
    const drawerLight = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    const drawerLightSevere = drawerLight.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious'
    );
    expect(drawerLightSevere, JSON.stringify(drawerLightSevere, null, 2)).toEqual([]);

    // Audit expanded Place Drawer in Dark theme
    await page.getByRole('button', { name: 'Koyu temaya geç' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    const drawerDark = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    const drawerDarkSevere = drawerDark.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious'
    );
    expect(drawerDarkSevere, JSON.stringify(drawerDarkSevere, null, 2)).toEqual([]);

    // Audit /status in Dark theme
    await page.getByRole('button', { name: 'Durum', exact: true }).click();
    await expect(
      page.getByRole('region', { name: 'Veri sağlayıcı sağlık durumu' })
    ).toContainText('Veri Sağlayıcıları');

    const statusDark = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    const statusDarkSevere = statusDark.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious'
    );
    expect(statusDarkSevere, JSON.stringify(statusDarkSevere, null, 2)).toEqual([]);

    // Audit /status in Light theme
    await page.getByRole('button', { name: 'Açık temaya geç' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    const statusLight = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    const statusLightSevere = statusLight.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious'
    );
    expect(statusLightSevere, JSON.stringify(statusLightSevere, null, 2)).toEqual([]);
  });
});
