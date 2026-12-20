import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test.describe('Aeolus M2 Navigation, Globe/Map & Accessibility', () => {
  test('1. Light <-> Dark theme toggle persists with zero flash across reload', async ({ page }) => {
    await page.goto('/');

    // Default loads in Turkish
    await expect(page.locator('html')).toHaveAttribute('lang', 'tr');

    // Toggle to Dark mode
    await page.getByRole('button', { name: 'Koyu temaya geç' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    const storedDark = await page.evaluate(() => window.localStorage.getItem('aeolus_theme'));
    expect(storedDark).toBe('dark');

    // Verify inline head script sets data-theme="dark" before first paint on reload
    await page.reload({ waitUntil: 'domcontentloaded' });
    const immediateTheme = await page.evaluate(() =>
      document.documentElement.getAttribute('data-theme')
    );
    expect(immediateTheme).toBe('dark');

    // Toggle back to Light mode
    await page.getByRole('button', { name: 'Açık temaya geç' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test('2. 3D Globe <-> 2D Mercator toggle updates aria-pressed and persists across reload', async ({
    page,
  }) => {
    await page.goto('/');

    const toggle = page.getByTestId('projection-toggle');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(toggle).toContainText('3D Küre');

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(toggle).toContainText('2D Harita');

    await page.reload();
    const toggleAfterReload = page.getByTestId('projection-toggle');
    await expect(toggleAfterReload).toHaveAttribute('aria-pressed', 'false');
    await expect(toggleAfterReload).toContainText('2D Harita');
  });

  test('3. Hierarchical drill-down Dünya -> Türkiye -> Ankara -> Çankaya, Esc up, and URL deep-link hydration', async ({
    page,
  }) => {
    // Direct URL deep-link hydration
    await page.goto('/?c=TR&a1=TR:06&a2=TR:06:cankaya');

    const breadcrumb = page.getByRole('navigation', { name: 'Konum hiyerarşisi' });
    await expect(breadcrumb).toContainText('Dünya');
    await expect(breadcrumb).toContainText('Türkiye');
    await expect(breadcrumb).toContainText('Ankara');
    await expect(breadcrumb).toContainText('Çankaya');

    const panel = page.getByRole('complementary', { name: 'Yer detayı ve risk özeti' });
    await expect(panel).toContainText('Çankaya');
    await expect(panel).toContainText("Tıbbi tavsiye değildir; acil durumlarda 112'yi");

    // Press Esc three times to go up cleanly: Çankaya -> Ankara -> Türkiye -> Dünya
    await page.keyboard.press('Escape');
    await expect(breadcrumb).not.toContainText('Çankaya');
    await expect(breadcrumb).toContainText('Ankara');

    await page.keyboard.press('Escape');
    await expect(breadcrumb).not.toContainText('Ankara');
    await expect(breadcrumb).toContainText('Türkiye');

    await page.keyboard.press('Escape');
    await expect(breadcrumb).not.toContainText('Türkiye');
    await expect(breadcrumb).toContainText('Dünya');
  });

  test('4. Turkish diacritic search finds Çankaya from "cankaya" and İstanbul from "istanbul"', async ({
    page,
  }) => {
    await page.goto('/');

    const combobox = page.getByRole('combobox', { name: 'Ülke, il, ilçe veya yer ara' });
    await combobox.fill('cankaya');

    const cankayaOption = page.getByRole('option', { name: /Çankaya/i }).first();
    await expect(cankayaOption).toBeVisible();
    await cankayaOption.click();

    const breadcrumb = page.getByRole('navigation', { name: 'Konum hiyerarşisi' });
    await expect(breadcrumb).toContainText('Çankaya');
    await expect(breadcrumb).toContainText('Ankara');
    await expect(page).toHaveURL(/a2=TR:06:cankaya/i);

    await combobox.fill('istanbul');
    const istanbulOption = page.getByRole('option', { name: /İstanbul/i }).first();
    await expect(istanbulOption).toBeVisible();
  });

  test('5. Non-map accessible List View reaches ADM2 (Çankaya) without WebGL', async ({ page }) => {
    await page.goto('/');

    await page.getByRole('button', { name: 'Liste' }).click();
    const listSection = page.getByRole('region', {
      name: 'Erişilebilir hiyerarşik bölge listesi',
    });
    await expect(listSection).toBeVisible();

    const filterInput = listSection.getByRole('searchbox');

    const breadcrumb = page.getByRole('navigation', { name: 'Konum hiyerarşisi' });

    // ADM0 -> Türkiye
    await filterInput.fill('turkiye');
    await listSection.getByRole('button', { name: /Türkiye/i }).first().click();
    await expect(breadcrumb).toContainText('Türkiye');

    // ADM1 -> Ankara
    await filterInput.fill('ankara');
    await listSection.getByRole('button', { name: /Ankara/i }).first().click();
    await expect(breadcrumb).toContainText('Ankara');

    // ADM2 -> Çankaya
    await filterInput.fill('cankaya');
    await listSection.getByRole('button', { name: /Çankaya/i }).first().click();

    await expect(breadcrumb).toContainText('Dünya');
    await expect(breadcrumb).toContainText('Türkiye');
    await expect(breadcrumb).toContainText('Ankara');
    await expect(breadcrumb).toContainText('Çankaya');
  });

  test('6. Axe accessibility audit has 0 critical and 0 serious violations in Light and Dark themes', async ({
    page,
  }) => {
    await page.goto('/?c=TR&a1=TR:06&a2=TR:06:cankaya&view=list');
    await expect(
      page.getByRole('navigation', { name: 'Konum hiyerarşisi' })
    ).toContainText('Çankaya');

    // Light theme audit
    const lightResults = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    const lightSevere = lightResults.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious'
    );
    expect(lightSevere, JSON.stringify(lightSevere, null, 2)).toEqual([]);

    // Switch to Dark theme and audit again
    await page.getByRole('button', { name: 'Koyu temaya geç' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    const darkResults = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    const darkSevere = darkResults.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious'
    );
    expect(darkSevere, JSON.stringify(darkSevere, null, 2)).toEqual([]);
  });
});
