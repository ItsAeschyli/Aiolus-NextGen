# Aiolus

**Aiolus** is a privacy-first, multi-hazard climate and environmental risk intelligence web application covering **Heat**, **Heavy Rain / Flood**, **Air Quality**, and **Storm / Severe Convective** hazards on a transparent **0–100** scale (5 colorblind-safe risk levels).

> **Emergency Disclaimer:** Aiolus provides environmental risk awareness — **not medical advice**. In emergencies, always call **112** (or your local emergency number) and follow official warnings from MGM, AFAD, MeteoAlarm, or NOAA NWS.
> *(Tıbbi tavsiye değildir; acil durumlarda **112**'yi veya yerel acil hattınızı arayın.)*

---

## Overview & Key Features

- **4 Environmental Hazards (0–100 Scale):** Heat (UTCI / WBGT / tropical nights / historical percentiles), Heavy Rain & Flood (MGM/WMO rainfall + GloFAS river discharge), Air Quality (US EPA May 2024 PM2.5 AQI + WHO 2021 guidelines + indoor solid-fuel adjustment), and Storm / Severe Weather (wind gusts, CAPE, CIN, Lifted Index, 0–6 km bulk shear).
- **Interactive 3D Globe & 2D Mercator Map:** Smooth MapLibre GL JS globe with one-click toggle to 2D Mercator, PMTiles v3 administrative boundaries, live choropleth coloring, and native satellite/terrain raster overlays (`DEM Slope`, global `NASA GIBS MODIS LST`, and Tier-1 Türkiye `Sentinel-3 LST`).
- **Turkish (Default) & English (`TR / EN`):** Idiomatic Turkish and English UI with full Turkish diacritic search folding (`cankaya` → `Çankaya`, `istanbul` → `İstanbul`, `igdir` → `Iğdır`) and Google Sans Flex typography.
- **Light & Dark Themes (WCAG 2.2 AA):** Two high-contrast themes only, following system `prefers-color-scheme` with zero flash on load and persistent manual toggle.
- **Regular (`Günlük`) vs. Expert (`Uzman`) Mode:** Defaults to an uncluttered daily-driver view (clear score, plain-language advice, active warnings, nearby cooling/shelter POIs), with one-click switching to Expert Mode for full drivers, meteorological indices, multi-model cross-checks, uncertainty bands, and layer diagnostics.
- **100% On-Device Privacy (KVKK / GDPR):** Personal profiles, saved places, offline snapshots, and local threshold alerts stay exclusively in your browser's **IndexedDB** (`aiolus_ondevice_v1`). No accounts, no tracking, zero server-side PII, and automatic ~1.5 km coordinate quantization before every API call.
- **Installable PWA & Offline Saved Places:** Works in any modern browser and installs to Desktop, Android, or iOS Home Screen with offline access to saved places' last-known risk snapshots.

---

## How to Use Aiolus on Any Device

**Quick start:** Open the Aiolus web app URL in any modern browser on your phone, tablet, or computer — no account or installation is required. Aiolus opens in **Turkish** by default; use **`TR / EN`** to switch to English and the **Light / Dark** toggle to change the theme. All personal profiles, saved places, offline snapshots, alert rules, units, and preferences stay on your device.

---

### Everyday Controls (All Devices)

1. **Search for a Place:**
   - Type any country, province, district, or city in the search bar. Both ASCII and Turkish characters work (`cankaya` → `Çankaya`, `istanbul` → `İstanbul`, `igdir` → `Iğdır`).
   - Use `ArrowUp` / `ArrowDown` and `Enter` to select results by keyboard.
2. **Choose a Hazard & Forecast Time:**
   - Select a hazard chip: **Overall / Heat / Flood / Air / Storm**.
   - Scrub the **Time Slider** (`Now`, `+6h`, `+24h`, `+72h`, `+7d`).
   - Horizons outside a model's valid range (such as Air Quality at `+7d`) explicitly show *"Forecast unavailable at this horizon"* instead of fabricated numbers.
3. **Explore the Map:**
   - Drag to pan, scroll or pinch to zoom, and right-drag / two-finger drag to rotate the **3D Globe**.
   - Use **`3D Globe` / `2D Map`** (`3D Küre` / `2D Harita`) in the map controls to switch projections (your choice is remembered).
4. **Drill Down Through Regions:**
   - Click or tap a region to drill down step-by-step: **`World → Country → Province → District`** (e.g., `Dünya › Türkiye › Ankara › Çankaya`).
   - Click any segment in the **Breadcrumb** bar, press **`Esc`**, or use the browser **Back** button to go up one level.
   - Deep links work cleanly (e.g., `/?c=TR&a1=TR:06&a2=TR:06:cankaya`) and never include personal profile data.
5. **Inspect a Specific Point:**
   - **Desktop:** Hold **`Shift` + Click** on the map (or click outside active child polygons) to inspect a quantized (~1.5 km grid) point.
   - **Touch devices:** Tap the map to select a region; on mobile, place details open in the **Bottom Sheet** drawer.
6. **Check Your Current Area (`Konumum` / `My Location`):**
   - Tap **`My location`** next to the search bar. Geolocation runs **only** when you tap it, and coordinates are snapped to a ~1.5 km grid on your device before any request is sent.
   - If permission is denied or unsupported, continue using search, the map, or **List** view.
7. **Switch to List View (`Liste` / `List`):**
   - Use **`List`** in the header to browse the entire administrative hierarchy (`World → Türkiye → 81 Provinces → 973 Districts`) as an accessible list with instant Turkish-aware filtering — ideal for keyboard users and devices without WebGL.

---

### Desktop (Windows, macOS, Linux — Chrome, Edge, Firefox, Safari)

1. **Map & Navigation:**
   - Drag to rotate the **3D Globe**, scroll to zoom, and toggle **`3D Globe` / `2D Map`** whenever you prefer a flat Mercator view.
   - Hover and click regions to drill down; follow the breadcrumb or press `Esc` to step back up.
2. **Regular (`Günlük`) vs. Expert (`Uzman`) Mode:**
   - Use the **Regular / Expert** toggle in the header or **Settings** to hide or reveal technical metrics (UTCI/WBGT, EPA 2024 AQI, WHO 2021 ratio, CAPE/CIN/shear, ERA5 percentiles, cross-checks, and satellite layer diagnostics).
3. **General (`Genel`) vs. Personal (`Kişisel`) Mode:**
   - Switch between general population risk and your active on-device personal profile.
4. **Install as a Desktop App (PWA):**
   - In **Chrome** or **Edge**, click the **Install** icon in the right side of the address bar (or open the browser menu → **Apps / Save and share → Install Aiolus**).
   - Launch Aiolus from its standalone window or app launcher like any native app.

---

### Android Phones & Tablets (Chrome, Edge, Brave)

1. **Touch Navigation:**
   - Pinch with two fingers to zoom, drag to pan or rotate the globe, and tap any province or district to open the **Bottom Sheet** Place Detail drawer (drag the handle or tap expand/collapse).
2. **Opt-In Location (`Konumum` / `My Location`):**
   - Tap **`My location`** next to the search bar and allow the browser permission prompt when asked. Coordinates are quantized on-device before any request is sent.
   - If you decline, search and List view remain fully available.
3. **Install to Home Screen (PWA):**
   - Open Aiolus in **Chrome**, **Edge**, or **Brave**.
   - Tap the browser menu (**`⋮`**) → **Install app** (or **Add to Home screen**) → confirm **Install**.
   - Launch Aiolus from your Home Screen or app drawer.
4. **Saved Places & Offline Mode:**
   - Open any place (e.g., Home, Work, School) and tap **`Save Place`** (`Kaydet`). Every time you view a saved place online, Aiolus caches its latest risk snapshot in your browser's IndexedDB.
   - If your connection drops, an **Offline Banner** appears automatically; you can still open **Saved Places** to inspect their last-known snapshot with an explicit offline timestamp (basemap tiles are intentionally not cached offline).

---

### iPhone & iPad (iOS / iPadOS Safari)

1. **Open in Safari:**
   - Navigate to your Aiolus URL in **Safari** (required by iOS for Home Screen PWA installation).
2. **Add to Home Screen:**
   - Tap the **Share** button (**`↑`** at the bottom of Safari on iPhone, or top-right on iPad).
   - Scroll down and tap **Add to Home Screen** → tap **Add**.
3. **Use from the Home Screen:**
   - Launch Aiolus from its Home Screen icon for a standalone, full-screen app experience.
   - Your **Saved Places**, on-device profiles, offline snapshots, **Units (`°C`/`°F`, `km/h`/`mph`, `mm`/`in`)**, **Language (`TR`/`EN`)**, **Theme (`Light`/`Dark`)**, and **Regular/Expert Mode** all persist locally on your device.

---

### Accessibility, Keyboard & Devices Without WebGL

- **Non-Map List View (`Liste` / `List`):** Tap **`List`** in the header (or use the fallback banner if WebGL is unavailable) to browse the full administrative hierarchy with keyboard-navigable filtering — every country, province, and district remains accessible.
- **Colorblind-Safe Risk Encoding:** Every risk level (1–5) pairs color with a **distinct geometric shape** and a numeric **0–100** score across rings, hazard cards, and map legends.
- **Keyboard, Screen Reader & Motion Support:** Full keyboard navigation (`Tab`, `Enter`, `Space`, `Esc`, arrow keys in search and sliders), `aria-live="polite"` announcements for place changes, `≥ 44px` touch targets, `prefers-reduced-motion` support (disables globe auto-rotation and fly animations), and Forced Colors Mode compatibility.

---

### Personal Profiles, Modes, Saved Places & Offline Use

1. **Create or Switch Profiles (`Profilim` / `My Profile`):**
   - Open **`My Profile`** in the header (or accept the optional, skippable first-visit banner) and complete the quick 3-step form (**Person / Home / Exposure**).
   - Aiolus asks only broad health and housing categories and **never** collects medication names, street addresses, or account credentials.
   - Add multiple local profiles (e.g., yourself, a parent, a child) and switch between them at any time. Personal risk scoring runs locally in your browser (and in a background Web Worker for large map regions).
2. **Saved Places & Offline Snapshots:**
   - Open any place and click/tap **`Save Place`** to add it to **Saved Places**.
   - When online, viewing a saved place refreshes its cached snapshot; when offline, open Saved Places to see the last-known risk score and timestamp.
3. **Local On-Device Threshold Alerts (`Settings` / `Ayarlar`):**
   - Open **Settings** to create custom threshold rules per profile and saved place (e.g., alert when Air Quality `>= 60` or Overall `>= 40`). Rules are evaluated strictly on-device.
   - Choose **Metric** or **Imperial** units on the same screen.
4. **Export Backup & Delete Everything:**
   - In **Settings**, click **Export my data (JSON)** to download a copy of your local profiles, saved places, snapshots, and alert rules.
   - Click **Delete everything** (with 2-step confirmation) to immediately wipe all IndexedDB stores and `aiolus_*` browser preferences on that device.

---

### Troubleshooting & Important Notes

- **HTTPS requirement for Geolocation & PWA on LAN/mobile:** Chrome on Android and Safari on iOS only enable Geolocation and Service Worker / Home Screen installation on secure contexts (`https://...` or `http://localhost`). Over plain `http://192.168.x.x`, the map, search, profiles, saved places, and scores all work, but Geolocation and PWA install require HTTPS (e.g., via a local HTTPS reverse proxy, Tailscale HTTPS, or Cloudflare Tunnel).
- **Location unavailable or denied:** Aiolus does not send exact GPS coordinates. Use the search bar or **List** view to pick a place manually.
- **WebGL unavailable:** If the map renderer cannot start, Aiolus automatically shows a fallback notice and offers **List** view for full browsing.
- **Air Quality at `+7d`:** Chemical transport air quality models are not reliable beyond +72h, so Aiolus explicitly marks Air Quality unavailable at `+7d` rather than showing a fabricated score.
- **Offline mode:** Only the app shell and your saved-place snapshots are cached. Live weather requests and basemap vector tiles require an internet connection.
- **Privacy & Emergency Disclaimer:** Profiles, saved places, snapshots, and alerts stay in your browser's **IndexedDB** (`aiolus_ondevice_v1`); no accounts, no tracking, and zero server-side PII. Aiolus provides environmental risk awareness — **not medical advice**. In emergencies, always call **112** (or your local emergency number) and follow official warnings from MGM, AFAD, MeteoAlarm, or NOAA NWS.

---

## Running Locally & Self-Hosting (Developers & LAN Multi-Device Access)

### Prerequisites

- **Node.js 20+** (tested on Node.js 22 LTS & 26) and **npm 10+**
- **Python 3.11+** (standard library only — needed only to regenerate offline data pipelines on a fresh clone)
- **Docker & Docker Compose** *(optional, for containerized deployment)*

### 1. Local Setup (Windows PowerShell, macOS, Linux)

```bash
# 1. Clone the repository and enter the workspace
git clone <your-repo-url> aiolus-anka
cd aiolus-anka

# 2. Copy the environment template (optional — Aiolus works keyless out of the box!)
cp .env.example .env

# 3. Install workspace dependencies and build shared packages + apps
npm install
npm run build
```

> **Windows PowerShell note:** If `npm.ps1` is blocked by execution policy, use `npm.cmd` (or ensure `C:\Program Files\nodejs` is on `PATH`). Copy the env template with `Copy-Item .env.example .env`.

Start the API (`http://localhost:3001`) and Web app (`http://localhost:5173`) in two terminals:

```bash
# Terminal 1 — API server
npm run dev:api

# Terminal 2 — Web dev server (proxies /api -> http://localhost:3001)
npm run dev:web
```

Open **`http://localhost:5173`** in your browser. (You can also run the built API via `node apps/api/dist/server.js` and built Web preview via `npm run preview -w @aiolus/web -- --port 4173 --strictPort`.)

---

### 2. Accessing from a Phone or Tablet on the Same Wi-Fi / LAN

To test or use Aiolus on a phone or tablet connected to the same local network:

1. Find your computer's local LAN IP address (e.g., `192.168.1.42`):
   - **Windows PowerShell:** `ipconfig` (look for `IPv4 Address` under your Wi-Fi adapter)
   - **macOS / Linux:** `ipconfig getifaddr en0` or `hostname -I`
2. Allow your LAN origin in `.env`:
   ```env
   CORS_ORIGIN=http://localhost:5173,http://192.168.1.42:5173
   ```
3. Start the API (`npm run dev:api`) and start Vite bound to all network interfaces (`--host`):
   ```bash
   npm run dev -w @aiolus/web -- --host 0.0.0.0 --port 5173
   ```
4. Open **`http://192.168.1.42:5173`** on your phone or tablet. (Allow TCP port `5173` in Windows Defender Firewall / macOS Firewall if prompted; API calls go through Vite's `/api` proxy automatically.)

> **Important HTTPS Note for Mobile Geolocation & PWA Install:**
> Modern mobile browsers (Chrome on Android, Safari on iOS) only enable **Geolocation (`navigator.geolocation`)** and **PWA Service Worker / Install to Home Screen** on **secure contexts** (`https://...` or `http://localhost`). Over plain `http://192.168.x.x`, the map, search, profiles, and risk scores all work, while Geolocation and PWA install require HTTPS — e.g., via a local HTTPS reverse proxy (Caddy, Nginx + `mkcert`, Tailscale HTTPS, or Cloudflare Tunnel) pointing to Aiolus.

---

### 3. Keyless Mode vs. Optional `.env` API Keys

Aiolus works **out of the box with zero API keys** using open, keyless scientific feeds:

| Mode | Active Providers & Layers |
| --- | --- |
| **Keyless (Default)** | Open-Meteo (Forecast, Flood/GloFAS, Elevation, Geocoding), Copernicus/ECMWF CAMS (`cams_europe` 11 km & `cams_global` 45 km), NOAA NCEP GFS, NASA GMAO GEOS-5 FP (OPeNDAP), MET Norway Locationforecast 2.0, Sensor.Community (ground PM2.5/PM10), Keyless NASA FIRMS Public 24h CSV, MGM Proxy (Türkiye observations & warnings), MeteoAlarm, NOAA NWS, GDACS, Pre-baked ERA5/MERRA-2 Climatology, AWS Open Data ESA WorldCover 2021 10m COG, Global NASA GIBS MODIS Terra LST WMTS, OpenFreeMap/OSM basemap |
| **Optional `.env` Keys (Server-Side Only)** | `OWM_API_KEY` (OpenWeatherMap point cross-check), `OPENAQ_API_KEY` (OpenAQ v3 reference stations), `NASA_FIRMS_MAP_KEY` (targeted FIRMS Area API), `CDSE_CLIENT_ID` & `CDSE_CLIENT_SECRET` (Copernicus Data Space Ecosystem Sentinel-3 SLSTR LST composites in `pipelines/tier1-turkey/`) |

- `.env` is gitignored and read **only** by `@aiolus/api` and offline Python ETL scripts — never bundled into `apps/web/`.
- Note that Open-Meteo's free tier is **CC BY 4.0 non-commercial**; see [`docs/licensing.md`](docs/licensing.md) for commercial deployment requirements and full provider attributions.

---

### 4. Regenerating Offline Data Pipelines (Fresh Clone Order)

Generated geospatial/climatological artifacts live under `data/generated/` (gitignored except `.gitkeep`). On a fresh clone, run the three offline pipelines **in this exact order** (each downstream step reads `data/generated/boundaries/admin-index.json`):

```bash
# Step 1 — Administrative boundaries PMTiles v3 + Turkish-aware admin-index.json
cd pipelines/boundaries
npm install
python build_boundaries.py
node verify_boundaries.mjs
cd ../..

# Step 2 — 1991-2020 monthly temperature percentile climatology (all 81 TR provinces + global cells)
python pipelines/era5/build_era5.py
python pipelines/era5/build_era5.py --verify

# Step 3 — Tier-1 Türkiye DEM slope, AWS ESA WorldCover 10m, OSM POIs, raster tiles & NASA GIBS / CDSE LST
python pipelines/tier1-turkey/build_tier1.py
python pipelines/tier1-turkey/build_tier1.py --verify
```

---

### 5. Verification Commands & Docker Compose

```bash
# Build all workspaces (shared-types -> scoring -> api -> web)
npm run build

# Run all Vitest unit, contract, resilience, and fast-check property tests
npm test

# Run WCAG 2.2 AA contrast & zero hard-coded color CI check
npm run check:contrast

# Run TypeScript typecheck + contrast gate
npm run lint

# Run Playwright E2E + @axe-core/playwright accessibility tests
npm run test:e2e
```

To run with **Docker Compose** (after generating `data/generated/` and creating `.env`):

```bash
docker compose up --build
```

---

## Documentation

- [`docs/architecture.md`](docs/architecture.md) — Monorepo layout, KVKK/GDPR privacy invariants, scoring engine math, Tier-1 slow layers, and PWA offline strategy.
- [`docs/boundaries.md`](docs/boundaries.md) — Canonical `unitId` hierarchy (`TR`, `TR:06`, `TR:06:cankaya`), PMTiles v3 layers, representative point priority, and cartographic policy.
- [`docs/licensing.md`](docs/licensing.md) — Full data-provider, map, and self-hosted font license & attribution compliance matrix.
- [`pipelines/README.md`](pipelines/README.md) — Offline ETL pipeline architecture.
