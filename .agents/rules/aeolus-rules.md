# Aeolus Engineering Rules

All contributors and coding agents working in `aiolus-anka` MUST follow these non-negotiable rules:

1. **Zero Server-Side PII:**
   - `PersonalProfile` and all personal sensitivity / health / household attributes MUST stay strictly on-device (browser memory / `localStorage`).
   - NEVER send personal profile fields in API request payloads, query strings, headers, URLs, or server logs.
   - NEVER add user accounts, tracking pixels, or third-party telemetry without explicit architectural approval.

2. **Coordinate Quantization (~1–2 km):**
   - Every hazard point lookup MUST snap coordinates using `quantizeCoord(lat, lon, 0.015)` from `@aeolus/shared-types` before caching or calling upstream providers.
   - NEVER log raw `lat`, `lon`, `latitude`, `longitude`, `coordinates`, or client IP addresses in `apps/api`.

3. **Zero Fabricated Data (Data Honesty):**
   - NEVER invent placeholder meteorological readings, mock "live" scores, or extrapolated values past provider forecast limits.
   - When upstream data is unavailable, disabled, or beyond forecast horizon (e.g., Air Quality at `+7d`), return and render explicit `DataAvailability` states (`unavailable`, `unavailable_at_horizon`, `unavailable_outside_tier1`).
   - Any design-system preview data (such as M1 workbench examples) MUST be clearly labeled as preview/sample data.

4. **CSS Design Tokens Only (WCAG 2.2 AA):**
   - ALL colors in `apps/web` MUST reference CSS custom properties defined in `apps/web/src/styles/tokens.css`.
   - NEVER write hard-coded `#hex`, `rgb()`, `rgba()`, `hsl()`, or `hsla()` colors inside `apps/web/src/components/**/*.css`.
   - Support Light and Dark themes only, with zero flash of wrong theme on initial paint, `>= 44px` interactive touch targets, `prefers-reduced-motion`, and Forced Colors Mode compatibility.
   - Always pass `npm run check:contrast`.

5. **Verify Current Provider Docs Before Adapter Changes:**
   - Before adding or modifying any external provider adapter (Open-Meteo, MGM, OpenAQ, NASA FIRMS, Copernicus, NWS, MeteoAlarm, GDACS), verify the current endpoint schema, parameters, rate limits, and license terms against live documentation (via Context7 or web search).
   - Keep ALL provider API keys server-side in `apps/api` (`process.env`); NEVER embed or import secrets in `apps/web`.
   - Keep `@aeolus/scoring` strictly zero runtime dependencies.
