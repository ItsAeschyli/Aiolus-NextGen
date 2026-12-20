# Aeolus Offline Data Pipelines

This directory houses offline geospatial and climatological ETL workflows that build static, versioned artifacts consumed by `@aeolus/api` and `@aeolus/web` from `data/generated/` (git-ignored except `.gitkeep`).

> **Scope note (M1):** Pipelines are documented and scaffolded here for upcoming milestones. Runtime API/Web services never run heavy geospatial jobs on request; they read pre-built artifacts from `DATA_DIR` (`./data/generated`).

## Planned Pipeline Layout

```text
pipelines/
├── README.md
├── boundaries/          # M2 — Global ADM0/ADM1 + Türkiye ADM1/ADM2 vector tiles & lookup index
├── era5-climatology/    # M3 — Historical ERA5 daily/monthly percentiles for anomaly scoring
└── tier1-turkiye/       # M6 — High-resolution Türkiye terrain, basin, and urban exposure layers
```

## Milestone ETL Stages

### 1. M2 — Administrative Boundaries (`pipelines/boundaries/`)
- **Inputs:**
  - Natural Earth 1:10m / 1:50m Admin-0 and Admin-1 boundaries (Public Domain).
  - geoBoundaries `gbOpen` ADM1 (81 provinces) and ADM2 (973 districts) for Türkiye (CC BY 4.0).
- **Toolchain:** Python 3.11+, GDAL/OGR (`ogr2ogr`), `geopandas`, `shapely`, `tippecanoe`.
- **Outputs (written to `data/generated/boundaries/`):**
  - `admin_hierarchy.json` — Parent-child index (`World -> Country -> Province -> District`), centroids, localized TR/EN names, and bounding boxes.
  - `admin_boundaries.pmtiles` (or MBTiles/GeoJSON simplified zoom tiers) — Zoom-generalized polygons for MapLibre choropleth rendering.
- **Policy compliance:** Follows [`docs/boundaries.md`](../docs/boundaries.md) strictly (Hatay included in standard Türkiye ADM1; Cyprus rendered as separate ADM0 with neutral de facto note where applicable; maritime/EEZ boundaries excluded).

### 2. M3 — ERA5 Climatology (`pipelines/era5-climatology/`)
- **Inputs:** Copernicus Climate Data Store (CDS) / ERA5-Land 1991–2020 baseline reanalysis (`t2m`, `t2m_min`, `tp`).
- **Toolchain:** Python 3.11+, `xarray`, `numpy`, `zarr` / `netCDF4`.
- **Outputs (written to `data/generated/climatology/`):**
  - Compact 0.25° gridded monthly 90th / 95th / 99th percentile lookup tables for heat-anomaly and wet-extreme contextualization.

### 3. M6 — Tier-1 Türkiye Static Exposure Layers (`pipelines/tier1-turkiye/`)
- **Inputs:**
  - Copernicus DEM (GLO-30) slope & topographic wetness derivatives.
  - HydroSHEDS / EU-Hydro river basins & catchment polygons.
  - ESA WorldCover / CORINE impervious surface fractions for urban heat island & flash-flood runoff multipliers.
- **Toolchain:** Python 3.11+, GDAL (`gdaldem`, `gdalwarp`), `rasterio`, `tippecanoe`.
- **Outputs (written to `data/generated/tier1-tr/`):**
  - Pre-aggregated per-district (`ADM2`) and 1.5 km grid exposure lookup tables. Regions outside Tier-1 return `availability: "unavailable_outside_tier1"` for Tier-1-only sub-indicators rather than fabricated estimates.

## Reproducibility Conventions
1. Every ETL job writes a `manifest.json` alongside its outputs recording source URLs, retrieval dates, licenses, SHA-256 checksums, and script version.
2. No credentials are committed; Copernicus CDSE/CDS credentials are read from environment variables (`CDSE_CLIENT_ID`, `CDSE_CLIENT_SECRET`).
3. Generated binary tiles and rasters stay inside `data/generated/` and are mounted read-only into the API container (`./data/generated:/app/data/generated:ro`).
