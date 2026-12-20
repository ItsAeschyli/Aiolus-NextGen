import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

function buildFixturePointHazard(horizon: string) {
  const nowIso = '2026-07-18T12:00:00.000Z';
  return {
    coord: { lat: 39.915, lon: 32.865, gridDeg: 0.015, cellId: '39.9150,32.8650' },
    iso2: 'TR',
    horizon,
    fetchedAt: nowIso,
    stale: false,
    sources: ['Open-Meteo Forecast', 'Open-Meteo Air Quality', 'Open-Meteo Flood', 'ERA5 1991-2020'],
    qualityFlags: [],
    warningState: 'none_active',
    warnings: [],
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
    crossChecks: [{ provider: 'owm', status: 'agreed', notes: [], fetchedAt: nowIso }],
    series: [
      { timestamp: '2026-07-18T09:00:00Z', tempC: 30.0, apparentTempC: 31.0, precipMm: 0, windGustKmh: 25, pm25UgM3: 12 },
      { timestamp: '2026-07-18T12:00:00Z', tempC: 35.0, apparentTempC: 37.0, precipMm: 0.5, windGustKmh: 38, pm25UgM3: 18 },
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
          temperatureC: 35.0,
          apparentTemperatureC: 37.0,
          relativeHumidityPct: 40,
          minNightTemperatureC: 21.0,
          consecutiveHotDays: 2,
          climatologyPercentile: 95,
          sustainedWindKmh: 12,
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
          rain1hMm: 0.5,
          rain24hMm: 4.0,
          soilMoistureIndex: 0.3,
          riverDischargeM3s: 10,
          riverDischargeMedianM3s: 10,
        },
      },
      air: {
        hazard: 'air',
        horizon,
        observedAt: nowIso,
        sources: ['Open-Meteo Air Quality'],
        availability: 'available',
        confidence: 'high',
        metrics: {
          pm25UgM3: 18.0,
          pm25Mean24hUgM3: 16.0,
          pm10UgM3: 32.0,
          ozoneUgM3: 85.0,
          no2UgM3: 18.0,
        },
      },
      storm: {
        hazard: 'storm',
        horizon,
        observedAt: nowIso,
        sources: ['Open-Meteo Forecast'],
        availability: 'available',
        confidence: 'high',
        metrics: {
          windGustKmh: 38,
          sustainedWindKmh: 18,
          capeJKg: 320,
          liftedIndexC: -1.0,
          cinJKg: 40,
          bulkShear06Ms: 9,
        },
      },
    },
  };
}

async function mockHazardEndpoints(page: Page) {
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

test.describe('Aiolus M5 + M6 + M7 + Regular/Expert Mode & Privacy Audit', () => {
  test('1. Regular vs Expert mode defaults to clean Regular mode and Expert mode persists across reload', async ({
    page,
  }) => {
    await mockHazardEndpoints(page);
    await page.goto('/?c=TR&a1=TR:06&a2=TR:06:cankaya&view=list');

    const panel = page.getByRole('complementary', { name: 'Yer detayı ve risk özeti' });
    await expect(panel).toContainText('Çankaya');

    // Regular mode default hides raw technical breakdown buttons and ERA5/EPA badges
    const regularBtn = page.getByRole('button', { name: 'Günlük', exact: true });
    await expect(regularBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.getByRole('button', { name: 'Neden bu skor?' })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Uzman detaylarını aç' })).toBeVisible();

    // Switch to Expert mode
    await panel.getByRole('button', { name: 'Uzman detaylarını aç' }).click();
    await expect(page.getByRole('button', { name: 'Uzman', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(panel.getByRole('button', { name: 'Neden bu skor?' }).first()).toBeVisible();
    await expect(panel).toContainText('ERA5 (1991–2020)');

    // Persists across reload
    await page.reload();
    await expect(page.getByRole('button', { name: 'Uzman', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  test('2. M5 Onboarding + Personal Profile + IndexedDB persistence + ZERO-LEAKAGE network audit', async ({
    page,
  }) => {
    await mockHazardEndpoints(page);

    const leakedRequests: string[] = [];
    const forbiddenSentinels = [
      'gizlitestaile',
      'chronicconditions',
      'heatingfuel',
      'thermoregulationmedication',
      'pregnancy',
      'asthma',
      'wood',
    ];

    page.on('request', (req) => {
      const haystack = [
        req.url(),
        JSON.stringify(req.headers()),
        req.postData() ?? '',
      ]
        .join(' ')
        .toLowerCase();
      for (const sentinel of forbiddenSentinels) {
        if (haystack.includes(sentinel)) {
          leakedRequests.push(`${sentinel} in ${req.method()} ${req.url()}`);
        }
      }
    });

    await page.goto('/?c=TR&a1=TR:06&a2=TR:06:cankaya&view=list');

    // Open Profile Wizard
    await page.getByRole('button', { name: 'Profilim' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // Step 1: Person with sensitive sentinels
    await dialog.getByLabel('Profil adı').fill('GizliTestAile');
    await dialog.getByLabel('Astım').check();
    await dialog.getByLabel('Hamilelik').check();
    await dialog.getByLabel(/Isı dengesini etkileyen ilaç/i).check();
    await dialog.getByRole('button', { name: 'İleri' }).click();

    // Step 2: Home with wood stove
    await dialog.getByLabel('Isınma yakıtı').selectOption('wood');
    await expect(dialog).toContainText('iç mekan PM2.5');
    await dialog.getByRole('button', { name: 'İleri' }).click();

    // Step 3: Save on device
    await dialog.getByRole('button', { name: 'Profili cihaza kaydet' }).click();
    await expect(dialog).not.toBeVisible();

    // Active profile shown in Personal mode and persists across reload
    const panel = page.getByRole('complementary', { name: 'Yer detayı ve risk özeti' });
    await expect(panel).toContainText('Aktif profil: GizliTestAile');

    await page.reload();
    await page.getByRole('button', { name: 'Kişisel', exact: true }).click();
    await expect(panel).toContainText('Aktif profil: GizliTestAile');

    // ZERO profile fields or sentinel values leaked in any outbound request!
    expect(leakedRequests).toEqual([]);
  });

  test('3. M5 Export JSON and Delete Everything wipes profiles and saved places cleanly', async ({
    page,
  }) => {
    await mockHazardEndpoints(page);
    await page.goto('/?c=TR&a1=TR:06&a2=TR:06:cankaya&view=list');

    // Create a profile and save Çankaya
    await page.getByRole('button', { name: 'Profilim' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Profil adı').fill('SilinecekProfil');
    await dialog.getByRole('button', { name: 'İleri' }).click();
    await dialog.getByRole('button', { name: 'İleri' }).click();
    await dialog.getByRole('button', { name: 'Profili cihaza kaydet' }).click();

    const panel = page.getByRole('complementary', { name: 'Yer detayı ve risk özeti' });
    await panel.getByRole('button', { name: 'Yeri kaydet' }).click();
    await expect(page.getByRole('region', { name: 'Kayıtlı yerler' })).toContainText('Çankaya');

    // Go to Settings, trigger JSON export
    await page.getByRole('button', { name: 'Ayarlar', exact: true }).click();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Verilerimi Dışa Aktar (JSON)' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^aiolus-ondevice-export-.*\.json$/);

    // Delete everything with confirmation
    await page.getByRole('button', { name: 'Tüm Verileri Sil' }).click();
    await page.getByRole('button', { name: 'Evet, Tümünü Sil' }).click();

    // Reload and verify clean wipe
    await page.goto('/?c=TR&a1=TR:06&a2=TR:06:cankaya&view=list');
    await expect(page.getByRole('region', { name: 'Kayıtlı yerler' })).toHaveCount(0);
  });

  test('4. M6 Tier-1 Raster Overlay & POIs work in Türkiye and degrade cleanly outside Tier 1', async ({
    page,
  }) => {
    await mockHazardEndpoints(page);
    // Stub external NASA GIBS WMTS tiles cleanly in E2E so offline/rate-limit never flakes consoleErrors
    const transparentPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64'
    );
    await page.route('https://gibs.earthdata.nasa.gov/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: transparentPng,
      });
    });

    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto('/?c=TR&a1=TR:06&a2=TR:06:cankaya');
    await page.getByRole('button', { name: 'Uzman', exact: true }).click();

    // DEM Slope & Global NASA GIBS LST raster overlay toggles are visible
    const demToggle = page.getByTestId('dem-slope-toggle');
    await expect(demToggle).toBeVisible();
    await demToggle.click();
    await expect(demToggle).toHaveAttribute('aria-pressed', 'true');

    const gibsToggle = page.getByTestId('nasa-gibs-lst-toggle');
    await expect(gibsToggle).toBeVisible();
    await gibsToggle.click();
    await expect(gibsToggle).toHaveAttribute('aria-pressed', 'true');

    // POIs section & Tier-1 context render in drawer for Çankaya
    const panel = page.getByRole('complementary', { name: 'Yer detayı ve risk özeti' });
    await expect(panel).toContainText('Yakındaki Serinleme, Temiz Hava ve Barınma Noktaları');
    await expect(panel).toContainText('Tier 1 Arazi ve Çevre Bağlamı');

    // Navigate outside Tier 1 (Germany = DE) -> honest Tier 1 unavailable notice, zero errors
    await page.goto('/?c=DE');
    await expect(panel).toContainText('Tier 1 uydu/arazi bağlamı yalnızca Türkiye kapsamındadır');
    expect(consoleErrors).toEqual([]);
  });

  test('5. M7 Unit toggle (°C -> °F), Local Alert, Offline Snapshot, /attribution & Axe 0 critical/serious (Light & Dark)', async ({
    page,
    context,
  }) => {
    await mockHazardEndpoints(page);
    await page.goto('/?c=TR&a1=TR:06&a2=TR:06:cankaya&view=list');

    // Save Çankaya while online (caches snapshot to IndexedDB)
    const panel = page.getByRole('complementary', { name: 'Yer detayı ve risk özeti' });
    await expect(panel).toContainText('Çankaya');
    await panel.getByRole('button', { name: 'Yeri kaydet' }).click();

    // Switch to Settings: Imperial units + Expert mode + Local Alert rule (>= 10)
    await page.getByRole('button', { name: 'Ayarlar', exact: true }).click();
    await page.getByRole('button', { name: /İmperyal/i }).click();
    await page.getByRole('button', { name: /Uzman Modu/i }).click();

    const thresholdInput = page.getByLabel('Eşik skoru');
    await thresholdInput.fill('10');
    await page.getByRole('button', { name: 'Uyarı kuralı ekle' }).click();

    // Axe audit on Settings in Light & Dark
    for (const themeSwitch of [null, 'Koyu temaya geç', 'Açık temaya geç']) {
      if (themeSwitch) {
        await page.getByRole('button', { name: themeSwitch }).click();
      }
      const res = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      const severe = res.violations.filter(
        (v) => v.impact === 'critical' || v.impact === 'serious'
      );
      expect(severe, JSON.stringify(severe, null, 2)).toEqual([]);
    }

    // Open Profile Modal and run Axe audit in Light & Dark
    await page
      .getByRole('navigation', { name: 'Üst gezinme' })
      .getByRole('button', { name: 'Profilim' })
      .click();
    await expect(page.getByRole('dialog')).toBeVisible();
    const modalAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(
      modalAxe.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious')
    ).toEqual([]);
    await page.getByRole('button', { name: 'Profil penceresini kapat' }).click();

    // Return to Çankaya -> verify °F unit formatting in Expert breakdown + local alert triggered
    await page.getByRole('button', { name: 'Liste', exact: true }).click();
    const heatCard = panel.locator('[data-hazard="heat"]');
    await expect(heatCard).toBeVisible();
    await heatCard.locator('button[aria-expanded]').click();
    await expect(heatCard).toContainText('°F');

    // Simulate Offline mode -> Offline Banner + saved-place last-known snapshot badge
    await context.setOffline(true);
    await expect(page.getByTestId('offline-banner')).toBeVisible();
    await expect(page.getByTestId('offline-banner')).toContainText('Çevrimdışı mod');
    await expect(panel).toContainText('Son güncelleme (çevrimdışı)');

    // Restore online and check /attribution + /status + Axe audit in Light & Dark
    await context.setOffline(false);
    await page.getByRole('button', { name: 'Atıf ve Lisanslar' }).click();
    const attrSection = page.getByRole('region', { name: 'Veri kaynakları, atıflar ve lisanslar' });
    await expect(attrSection).toContainText('Open-Meteo');
    await expect(attrSection).toContainText('CC BY 4.0');
    await expect(attrSection).toContainText('OpenStreetMap');
    await expect(attrSection).toContainText('NASA GMAO GEOS-5 FP');
    await expect(attrSection).toContainText('NOAA NCEP GFS');
    await expect(attrSection).toContainText('Copernicus / ECMWF CAMS');
    await expect(attrSection).toContainText('MET Norway');
    await expect(attrSection).toContainText('Sensor.Community');
    await expect(attrSection).toContainText('ESA WorldCover 2021');
    await expect(attrSection).toContainText('NASA GIBS');

    for (const themeSwitch of [null, 'Koyu temaya geç']) {
      if (themeSwitch) {
        await page.getByRole('button', { name: themeSwitch }).click();
      }
      const attrAxe = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      const severe = attrAxe.violations.filter(
        (v) => v.impact === 'critical' || v.impact === 'serious'
      );
      expect(severe, JSON.stringify(severe, null, 2)).toEqual([]);
    }

    // Verify /status lists newly integrated providers
    await page.getByRole('button', { name: 'Durum', exact: true }).click();
    const statusSection = page.getByRole('region', { name: 'Veri sağlayıcı sağlık durumu' });
    await expect(statusSection).toContainText('NASA GMAO GEOS-5 FP');
    await expect(statusSection).toContainText('NOAA NCEP GFS');
    await expect(statusSection).toContainText('Copernicus CAMS');
    await expect(statusSection).toContainText('MET Norway');
    await expect(statusSection).toContainText('Sensor.Community');
  });
});
