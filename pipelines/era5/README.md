# Aiolus M3 — Pre-Baked ERA5 Climatology Pipeline (`pipelines/era5/`)

Offline, reproducible Python 3.11 pipeline that builds static monthly temperature percentile reference tables (**1991–2020 WMO standard climate normal period**) from **real meteorological reanalysis data** so the runtime API (`@aiolus/api`) **never** queries historical archives live per request.

## Data Sources & Licensing

- **Primary Source:** ECMWF ERA5 Reanalysis via [Open-Meteo Historical Weather API](https://open-meteo.com/en/docs/historical-weather-api) (`https://archive-api.open-meteo.com/v1/archive`), CC BY 4.0 (Open-Meteo non-commercial free tier).
- **Automatic Free-Tier Quota Fallback:** [NASA POWER](https://power.larc.nasa.gov/) MERRA-2 Daily Reanalysis (`https://power.larc.nasa.gov/api/temporal/daily/point`, parameters `T2M_MAX,T2M_MIN`), US Government Public Domain.
  - Because Open-Meteo's free tier enforces a weight-based limit of 5,000 weighted calls/hour and 10,000 weighted calls/day (~156 weighted calls per 30-year coordinate, capping single-IP free runs at ~32 coordinates/hour and ~64/day), `--provider=auto` fetches ERA5 from Open-Meteo first and automatically falls back to NASA POWER MERRA-2 (1991–2020) when Open-Meteo returns HTTP 429 hourly/daily quota exhaustion.
  - Both datasets supply 10,958 real daily observations (1991-01-01 through 2020-12-31) per cell; exact per-provider counts are recorded transparently in `meta.json` under `providerBreakdown`.
- **Reference Period:** `1991-01-01` to `2020-12-31` (30-year WMO standard normal)
- **Variables:** Daily max temperature (`tmaxP90`, `tmaxP95`, `tmaxP99`) and daily min temperature (`tminP90`, `tminP95`) in °C, rounded to 1 decimal place using linear-interpolated percentiles.

## Coverage

1. **Türkiye (Tier-1):** All **81 provinces** (`TR:01`–`TR:81`), reading exact urban-center `repPoint` coordinates from `data/generated/boundaries/admin-index.json` (`level=1, iso2="TR"`), with `radiusKm: 60`.
2. **Global & Tier-2 Reference Grid:** **85 curated ADM1/ADM0 reference cells** (`radiusKm: 180`) spanning US major climate-zone states, Tier-2 European regions (DE, FR, ES, IT, GB, GR), and major global capitals/population centers across Europe, MENA/Caucasus, Asia, Africa, the Americas, and Oceania.

## Artifacts (`data/generated/era5/`)

- `climatology_v1.json`: Monthly 90th/95th/99th percentile daily max temperature and 90th/95th percentile daily min temperature (°C) for all 166 cells.
- `meta.json`: Artifact version, UTC generation timestamp, reference period, coverage counts (`cellCount`, `turkeyProvinceCount`, `globalReferenceCount`), `providerBreakdown`, source, and license.

## Usage

Requires only Python 3.11+ standard library (zero `pip` dependencies):

```bash
# Build with local per-cell cache (pipelines/era5/.cache/) and verify automatically
python pipelines/era5/build_era5.py

# Strict Open-Meteo ERA5 only (for commercial API keys or multi-day incremental caching)
python pipelines/era5/build_era5.py --provider open-meteo

# NASA POWER MERRA-2 only (~45s full build)
python pipelines/era5/build_era5.py --provider nasa-power

# Clean rebuild ignoring cache
python pipelines/era5/build_era5.py --no-cache

# Verify existing artifacts only (no network requests)
python pipelines/era5/build_era5.py --verify
```

### Docker

```bash
docker build -t aiolus-era5-etl pipelines/era5
docker run --rm \
  -v "$(pwd)/data/generated/boundaries:/app/data/generated/boundaries:ro" \
  -v "$(pwd)/data/generated/era5:/app/data/generated/era5" \
  aiolus-era5-etl
```

## Verification Checks (`--verify`)

- Schema and metadata consistency between `climatology_v1.json` and `meta.json`.
- Exact 81/81 Türkiye province coverage matched against `data/generated/boundaries/admin-index.json` + >=60 global reference cells.
- All 12 calendar months (`"1"`–`"12"`) present per cell, with finite values and strict monotonicity (`tmaxP90 <= tmaxP95 <= tmaxP99`, `tminP90 <= tminP95`, `tminP90 <= tmaxP90`).
- Physical and regional sanity assertions (e.g., Ankara `TR:06` July `tmaxP95 > 32°C`, January `tmaxP95 < 16°C`; Adana `TR:01` July `tmaxP95 > 34°C`; Erzurum `TR:25` January `tminP90 < 0°C`; Australia `AU` southern-hemisphere seasonality).
