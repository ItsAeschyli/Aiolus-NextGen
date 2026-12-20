---
description: Run full automated verification (Vitest, WCAG 2.2 AA contrast CI, Playwright E2E + axe-core, and Desktop/Mobile Light/Dark browser visual check).
---

# /verify — Full Quality, Accessibility & Visual Verification Workflow

Run this workflow to validate build health, unit/integration tests, WCAG 2.2 AA color contrast & token hygiene, accessibility audits, and visual layout across viewports and themes.

## Steps

1. **Workspace Build & Unit/Integration Tests**
   - Run `npm run build` at the workspace root and confirm zero TypeScript or bundler errors across `@aiolus/shared-types`, `@aiolus/scoring`, `@aiolus/api`, and `@aiolus/web`.
   - Run `npm test` (Vitest) across all workspaces and confirm 100% of test suites pass.

2. **WCAG 2.2 AA Contrast & Hard-Coded Color CI Gate**
   - Run `npm run check:contrast` (`node scripts/check-contrast.mjs`).
   - Confirm every required semantic token pair passes WCAG 2.2 AA (`>= 4.5:1` for normal text/badges, `>= 3.0:1` for UI borders and focus rings) in both Light and Dark themes.
   - Confirm zero hard-coded hex or `rgb()`/`hsl()` colors exist in `apps/web/src/components/**/*.css`.

3. **Playwright E2E & `@axe-core/playwright` Accessibility Suite**
   - When E2E Playwright specs exist in the workspace, run Playwright E2E tests including `@axe-core/playwright` WCAG 2.2 AA scans across core views (Desktop and Mobile viewports, Light and Dark themes).
   - Fail verification if any critical or serious axe-core violations are detected.

4. **Browser Visual Inspection (Desktop + Mobile, Light + Dark)**
   - Start the local web server (`npm run dev:web` or `vite preview`) on a local port.
   - Launch the browser agent against the running URL and verify:
     - Zero console errors and zero uncaught page errors.
     - Default Turkish (`tr`) rendering with proper diacritics (`Ç Ğ İ I ı Ö Ş Ü`) and working TR/EN language toggle.
     - Theme toggle switches cleanly between Light and Dark (`data-theme="light"` / `data-theme="dark"`), persists in `localStorage`, and produces zero flash on reload.
     - Interactive touch targets meet `>= 44px` and layouts remain clean without overflow.
   - Capture screenshots for all 4 required combinations:
     1. Desktop Light
     2. Desktop Dark
     3. Mobile Light
     4. Mobile Dark
   - Stop the temporary local dev/preview server cleanly before concluding.

5. **Report Verification Summary**
   - Summarize pass/fail status for each gate, list captured screenshot paths, and report any regressions with exact error output.
