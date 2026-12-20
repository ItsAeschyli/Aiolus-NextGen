# Aeolus M6 Offline Pipeline — Tier 1 Türkiye Context Layers

Reproducible offline Python 3.11 pipeline that builds timestamped slow-changing geospatial context layers, cooling/shelter POIs, and native MapLibre RGBA raster overlay tiles for **Tier 1 Türkiye** (`bounds: [25.5, 35.8, 44.8, 42.2]`) plus global NASA GIBS MODIS LST metadata.

Zero external Python packages are required for standard runs (pure Python 3.11 standard library, including a built-in HTTP Range Cloud-Optimized GeoTIFF reader and `zlib` + `struct` RGBA PNG encoder/decoder/validator).

## Generated Artifacts (`data/generated/tier1-turkey/`)

1. **`context_tr.json`**
   - Covers all **81 Türkiye ADM1 provinces** plus **59 curated major urban ADM2 districts** (including Çankaya/Ankara, Kadıköy/Beşiktaş/Fatih/İstanbul, Konak/Bornova/İzmir, Muratpaşa/Antalya, Osmangazi/Nilüfer/Bursa, Seyhan/Adana, and more) loaded from `data/generated/boundaries/admin-index.json`.
   - **Real Copernicus DEM Elevation & Slope (`elevationM`, `slopePct`)**: Computed from real Open-Meteo Elevation API (`https://api.open-meteo.com/v1/elevation`) using batched 5-point cardinal stencils (`±0.01°`) to derive true rise/run slope percentage.
   - **Real Keyless ESA WorldCover 2021 10m (`imperviousFraction`, `greenFraction`)**: Sampled directly from public AWS Open Data Cloud-Optimized GeoTIFFs (`esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/`) via pure-Python HTTP `Range` requests reading only the single 1024×1024 DEFLATE tile covering each unit (`class 50` Built-up -> `imperviousFraction`; `classes 10/20/30` Tree/Shrub/Grassland -> `greenFraction`).
   - **Real OSM Waterway & Major-Road Proximity (`distanceToWaterM`, `distanceToMajorRoadM`)**: Computed from real OpenStreetMap features (`river|stream|canal|drain|water|coastline` and `motorway|trunk|primary`) for 16+ major Turkish urban centers via polite Overpass API queries (or across all units via `--osm-pbf` in full-country Docker runs). Missing values remain `null` — never fabricated.
   - **Live Copernicus Data Space Ecosystem (CDSE) Sentinel-3 SLSTR LST (`lstAnomalyC`)**: Automatically loads local gitignored `.env` if `CDSE_CLIENT_ID` and `CDSE_CLIENT_SECRET` are set, authenticates via CDSE OAuth2, and queries Sentinel Hub Statistical & Process APIs for a 14-day clear-sky daytime split-window LST composite (urban core `±0.05°` vs rural ring `±0.25°`). Credentials are never printed or saved. When unset or unreachable, fields remain `null` and `manifest.json` honestly records `availability: "unavailable"`.

2. **`pois_tr.json`**
   - Real OpenStreetMap cooling, clean-air, and emergency shelter POIs across 17 major Turkish city hubs (`hospital`, `pharmacy`, `park`, `library`, `mall`, `drinking_water`, `shelter`) with `generatedAt` and ODbL source attribution.

3. **`tiles/dem_slope/{z}/{x}/{y}.png` & `tiles/sentinel3_lst/{z}/{x}/{y}.png`**
   - Valid transparent 256×256 RGBA PNG slippy-map raster tiles for zooms `z = 4, 5, 6` covering `[25.5, 35.8, 44.8, 42.2]`, rendered from real Copernicus DEM (0.5° grid) and live CDSE Sentinel-3 SLSTR 2 km clear-sky composites with smooth coastal land masking. Each tile folder stays under 500 KB.

4. **`manifest.json`**
   - Layer catalog consumed by `@aeolus/api` (`GET /api/v1/tier1/context`, `GET /api/v1/status`) and `@aeolus/web` MapLibre raster overlay controls, including:
     - `dem_slope` (`TR`), `osm_context` (`TR`), `worldcover` (`TR`), `sentinel3_lst` (`TR`), and keyless global `nasa_gibs_lst` (`global`, NASA GIBS MODIS Terra Daytime LST WMTS).

## Quickstart (Local Python 3.11)

```bash
# Build all Tier-1 Türkiye artifacts and run full verification
python pipelines/tier1-turkey/build_tier1.py

# Verify existing artifacts without re-fetching upstream APIs
python pipelines/tier1-turkey/build_tier1.py --verify

# Force fresh upstream fetch (bypassing pipelines/tier1-turkey/.cache/)
python pipelines/tier1-turkey/build_tier1.py --no-cache
```

## Full-Country Docker & Satellite Runs

### Standard Docker Build (Zero External Deps)
```bash
docker build -t aeolus-tier1-turkey pipelines/tier1-turkey
docker run --rm \
  -v "$(pwd)/data/generated:/app/data/generated" \
  aeolus-tier1-turkey
```

### With Copernicus Data Space Ecosystem (Sentinel-3 SLSTR LST)
```bash
docker run --rm \
  -e CDSE_CLIENT_ID="your-cdse-client-id" \
  -e CDSE_CLIENT_SECRET="your-cdse-client-secret" \
  -v "$(pwd)/data/generated:/app/data/generated" \
  aeolus-tier1-turkey
```

### With Geofabrik `turkey-latest.osm.pbf` Full-Country Batch Extraction
```bash
curl -L -o /tmp/turkey-latest.osm.pbf https://download.geofabrik.de/europe/turkey-latest.osm.pbf
docker build --build-arg INSTALL_OSMIUM=true -t aeolus-tier1-turkey-full pipelines/tier1-turkey
docker run --rm \
  -v /tmp:/data:ro \
  -v "$(pwd)/data/generated:/app/data/generated" \
  aeolus-tier1-turkey-full \
  --admin-index /app/data/generated/boundaries/admin-index.json \
  --out-dir /app/data/generated/tier1-turkey \
  --osm-pbf /data/turkey-latest.osm.pbf
```

## Data Sources & Licensing
- **Copernicus DEM GLO-30/90** via Open-Meteo Elevation API (Copernicus open data / CC BY 4.0)
- **ESA WorldCover 2021 v200 (10m)** via AWS Open Data S3 COG (CC BY 4.0)
- **Sentinel-3 SLSTR LST** via Copernicus Data Space Ecosystem (Copernicus open data / CC BY 4.0)
- **NASA GIBS MODIS Terra Daytime LST** via NASA Earthdata WMTS (Public Domain)
- **OpenStreetMap** contributors via Overpass API / Geofabrik extracts (ODbL 1.0)
