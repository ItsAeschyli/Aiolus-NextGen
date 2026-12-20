# Aiolus Architecture Overview

Aiolus is a privacy-first, multi-hazard environmental risk intelligence platform covering **Heat**, **Flood**, **Air Quality**, and **Storm** hazards across global and Tier-1 Türkiye scales.

## Monorepo Layout

```text
aiolus-anka/
├── apps/
│   ├── api/                 # @aiolus/api — Express + Zod + Pino + Redis-ready cache proxy
│   ├── desktop/             # @aiolus/desktop — Electron one-click shell bundling the unified local server
│   └── web/                 # @aiolus/web — React 19 + Vite 6 + Zustand + PWA + MapLibre SPA
├── packages/
│   ├── shared-types/        # @aiolus/shared-types — Domain contracts, Turkish folding & coord quantization
│   └── scoring/             # @aiolus/scoring — Zero-dependency deterministic risk math + rule-based advice
├── data/
│   ├── thresholds/          # Cited scientific threshold tables (UTCI, Stull/WBGT, EPA 2024, WHO 2021, MGM, NWS)
│   └── generated/           # Offline ETL artifacts (boundaries PMTiles, ERA5 climatology, Tier-1 Türkiye context/tiles)
├── pipelines/               # Offline Python/GDAL/tippecanoe ETL workflows (boundaries, era5, tier1-turkey)
├── scripts/                 # CI quality gates (WCAG 2.2 AA contrast & zero hard-coded color checker)
├── docs/                    # Architecture, boundaries, and licensing references
└── .agents/                 # Engineering rules & milestone verification workflows
```

## Privacy & Security Invariants (KVKK / GDPR)
1. **Zero Server-Side PII (M5 IndexedDB Architecture):** All `PersonalProfile` records, `SavedPlace` bookmarks, `SavedPlaceSnapshot` caches, `LocalAlertRule` thresholds, and `TriggeredLocalAlert` entries are stored strictly on-device in browser IndexedDB (`aiolus_ondevice_v1`). Personal fields are **NEVER** serialized into API request bodies, query strings, headers, URLs, or server logs. Users can export all on-device data as JSON or wipe everything in one action (`deleteAllOnDeviceData()`).
2. **Client-Side Web Worker Personal Scoring (M5):** All general and personal scoring runs client-side using the zero-runtime-dependency `@aiolus/scoring` engine. When batch-scoring choropleth regions (`> 50` units), `apps/web/src/workers/batchScorer.ts` automatically offloads `evaluateAllHazards()` to a dedicated module Web Worker (`scoring.worker.ts`) so the UI stays smooth without ever sending profiles to a server.
3. **Coordinate Quantization (~1.5 km Grid):** Every point, batch, Tier-1 context, and POI lookup snaps coordinates via `quantizeCoord(lat, lon, 0.015)` (`@aiolus/shared-types`) on both client and server before caching or calling upstream providers. Exact user coordinates are never logged or forwarded.
4. **Structured Log Redaction:** `@aiolus/api` configures Pino redaction across authorization headers, cookies, query strings (`q`/`query`), coordinates, IP addresses, API keys, and tokens.
5. **Server-Only Secrets:** Provider API keys (`OWM_API_KEY`, `OPENAQ_API_KEY`, `NASA_FIRMS_MAP_KEY`, `CDSE_CLIENT_ID`, `CDSE_CLIENT_SECRET`) are read solely by `@aiolus/api` and offline pipelines, and never bundled into `@aiolus/web`.

## Regular vs. Expert Mode (`DetailMode`)
Aiolus separates everyday readability from meteorological diagnostics via a persisted `detailMode: 'regular' | 'expert'` preference (`localStorage: aiolus_detail_mode`, default `'regular'`):
- **Regular Mode (`regular`):** Clean daily-driver view powered by Google Sans Flex typography — Overall risk ring, plain-language dominant hazard summary, active official warning banner, 4 concise hazard cards with actionable rule-based guidance, nearby cooling/shelter POIs, and persistent `112` emergency disclaimer.
- **Expert Mode (`expert`):** Exposes full technical transparency — `"Why this score?"` driver breakdown with converted units (`°C`/`°F`, `km/h`/`mph`, `mm`/`in`, `m`/`ft`), UTCI/WBGT/EPA 2024 AQI/WHO 2021 ratio/CAPE/CIN/0–6 km bulk shear metrics, uncertainty bands, missing input lists, OWM/OpenAQ/MGM cross-check results, ERA5 exact monthly percentiles, quantized coordinate readouts, Tier-1 satellite/DEM raster overlay diagnostics, and links to `/status` circuit-breaker telemetry.

## Scoring Engine Invariants (`@aiolus/scoring`)
`@aiolus/scoring` has **zero runtime dependencies** and **zero I/O**, executing identically in browser main thread, Web Worker, and Node/Vitest:

1. **Score-to-Level Banding (`scoreToRiskLevel`):** `0–19` → Level 1, `20–39` → Level 2, `40–59` → Level 3, `60–79` → Level 4, `80–100` → Level 5.
2. **Personal Score Compression (`compressPersonalScore`):** Linear on `[0, 80]`; smooth exponential saturation `80 + 20 * (1 - exp(-(raw - 80) / 25))` above `80`.
3. **Compound Hazard Bump (`computeCompoundBump`):** Active when both hazards in an interacting pair (`heat+air w=10`, `heat+storm w=8`, `flood+storm w=10`) exceed `40`, summed and capped at `15`.
4. **Protective Cap Safety Invariant (`applyProtectiveCap`):** Personal protective factors (`X < 1, A > 0`) may reduce personal risk by **at most 1 risk level** below the general environmental hazard level.
5. **Official Warning Floor (`applyWarningFloor`):** Active official warnings enforce minimum score floors: `yellow >= 20`, `orange >= 40`, `red >= 60`.
6. **Additive Indoor Solid-Fuel PM2.5:** Wood/coal indoor heating adds `indoorPm25DeltaUgM3` (`+22` baseline, reduced to `+8` with HEPA filtration) BEFORE mapping PM2.5 to `H_effective`.
7. **Strict Missing-Data Honesty:** Missing inputs NEVER coerce to `0`; unavailable or out-of-horizon hazards return `score: null, level: null` with explicit `DataAvailability` (`unavailable`, `unavailable_at_horizon`, `unavailable_outside_tier1`).

## M6 Tier-1 Türkiye Slow Context Layers, Global Satellite LST & Multi-Model Blending
- **Multi-Model Keyless Cross-Checks & Fallback (Point Detail):** `GET /api/v1/hazard/point` blends primary forecasts with keyless independent scientific providers — **NASA GMAO GEOS-5 FP** (OPeNDAP ASCII, `now`–`+24h`), **NOAA NCEP GFS** (automatic fallback if primary Open-Meteo Forecast fails), **Copernicus / ECMWF CAMS** (explicit `cams_europe` 11 km vs. `cams_global` 45 km domain metadata on `NormalizedHazardInput.camsDomain`), **MET Norway Locationforecast 2.0**, **Sensor.Community** outdoor ground PM2.5/PM10 stations, and **Keyless NASA FIRMS Public 24h CSV** (with optional Area API when `NASA_FIRMS_MAP_KEY` is set) — alongside MGM (Türkiye) and optional OWM / OpenAQ v3. Batch choropleth (`POST /api/v1/hazard/batch`) stays fast on batched Open-Meteo calls without invoking per-point cross-check providers.
- **Offline Tier-1 Türkiye ETL (`pipelines/tier1-turkey/build_tier1.py`):** Builds pre-processed Copernicus DEM elevation & terrain slope (`context_tr.json`), RGBA slippy-map raster overlay tiles (`tiles/dem_slope/{z}/{x}/{y}.png` served via `/api/v1/tiles/raster/:layer/:z/:x/:y.png`, returning `204 No Content` outside Türkiye coverage), keyless **ESA WorldCover 2021 10m** AWS Open Data COG land-cover fractions (`imperviousFraction`, `greenFraction`), and OSM cooling/clean-air/shelter POIs (`pois_tr.json`) with explicit `generatedAt` timestamps in `manifest.json`.
- **Global & Regional Satellite LST Layers:** Publishes keyless global **NASA GIBS MODIS Terra Daytime LST** (`nasa_gibs_lst`, `coverage: "global"`) WMTS metadata for 3D Globe / 2D Map rendering, alongside optional CDSE **Sentinel-3 SLSTR LST** (`sentinel3_lst`, `coverage: "TR"`) when `CDSE_CLIENT_ID`/`CDSE_CLIENT_SECRET` are configured (honestly marked `unavailable` with zero fabricated data otherwise).
- `GET /api/v1/tier1/context` returns `availability: "unavailable_outside_tier1"` cleanly for coordinates outside Türkiye while preserving global layer metadata (`nasa_gibs_lst`).
- `GET /api/v1/pois` enforces a strict maximum radius of `5000 m` (`<= 5 km`), searches pre-processed Tier-1 POIs first, and falls back to a tightly bounded, 12-hour cached Overpass API query (`4s` timeout) degrading cleanly to `availability: "unavailable"` when offline.

## M7 Installable PWA & Offline Saved-Place Strategy
- Built with `vite-plugin-pwa`, generating a standalone web manifest (`manifest.webmanifest`) and Workbox service worker (`sw.js`) caching **only the application shell, self-hosted fonts, and static assets**.
- **Basemap vector tiles are intentionally NOT cached offline** to respect tile-provider terms and keep storage lean.
- Whenever a user views a saved place online, its `PointHazardResponse` is persisted as a `SavedPlaceSnapshot` in IndexedDB. When `navigator.onLine` drops or the API is unreachable, Aiolus displays a prominent Offline Banner and transparently evaluates saved places from their last-known local snapshot with an explicit offline timestamp badge, using on-device `@aiolus/scoring` and local profiles.

## Accessibility & Design System Invariants
- **WCAG 2.2 AA CI Gate:** Light and Dark themes only, zero hard-coded colors outside `apps/web/src/styles/tokens.css`, enforced in CI via `npm run check:contrast` (48/48 pairs) and `@axe-core/playwright` (0 critical / 0 serious).
- **Non-Map Fallback & CVD Safety:** Full accessible hierarchical List View (`Dünya -> Ülke -> İl -> İlçe`) mirrors the 3D Globe/2D Map; every risk level pairs color with a distinct geometric shape.
- **Emergency Disclaimer:** Rule-based public-health advice templates always include the persistent `112` emergency disclaimer and never invoke an LLM.
