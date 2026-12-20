# Aiolus Administrative Boundaries Pipeline (M2)

Reproducible offline ETL pipeline that downloads open administrative boundary datasets and builds compact, spec-compliant **PMTiles v3** vector tile archives, representative points, and the Turkish-aware `admin-index.json` lookup table in [`data/generated/boundaries/`](../../data/generated/boundaries/).

## Authoritative Data Sources

| Dataset | Role | License |
| --- | --- | --- |
| **Natural Earth 1:50m Admin-0 Countries** | Global `ADM0` terrestrial country polygons & TR/EN names | Public Domain |
| **Natural Earth 1:10m Populated Places** | Largest populated city (`urban_center`) representative points | Public Domain |
| **geoBoundaries `gbOpen` TUR ADM1** | Tier 1 Türkiye 81 provinces (`TR:01`..`TR:81`) | CC BY-SA 2.0 / geoBoundaries gbOpen (CC BY 4.0) |
| **geoBoundaries `gbOpen` TUR ADM2** | Tier 1 Türkiye 973 districts (`TR:{plaka}:{slug}`) | ODbL 1.0 / geoBoundaries gbOpen (CC BY 4.0) |
| **geoBoundaries `gbOpen` Tier 2 ADM1** | US (50 states + DC), DE (16), FR (13), GB (4), IT (5), ES (19), GR (8) | Public Domain / CC BY 4.0 / Open National Licenses |

See [`docs/boundaries.md`](../../docs/boundaries.md) for cartographic & regional conventions (Hatay as `TR:31` inside Türkiye, Cyprus as separate ADM0 `CY`, maritime/EEZ boundaries excluded).

## Generated Outputs (`data/generated/boundaries/`)

| File | Source-Layer | Zooms | Description |
| --- | --- | --- | --- |
| `adm0.pmtiles` | `adm0` | `z0–z5` | Simplified global countries (ISO-3166-1 alpha-2 `unitId`, integer `id`) |
| `adm1.pmtiles` | `adm1` | `z0–z7` | All 81 Türkiye provinces (`TR:01`..`TR:81`) + Tier 2 Europe/US ADM1 |
| `adm2_tr.pmtiles` | `adm2` | `z3–z9` | All 973 Türkiye districts (`TR:{plaka}:{turkish_folded_slug}`) |
| `admin-index.json` | — | — | `AdminUnitRecord[]` with Turkish-folded `searchKey`, `bbox`, `repPoint` (`urban_center` → `polylabel`), and localized TR/EN level labels |
| `manifest.json` | — | — | Build timestamp, version, source licenses, unit counts, filenames, and SHA-256 checksums |

## Running Natively (Windows / macOS / Linux)

Requires **Python 3.11+** (standard library only) and **Node.js 20+**.

```powershell
# 1. Install local PMTiles packer dependencies (isolated to pipelines/boundaries/)
cd pipelines/boundaries
npm install

# 2. Run the reproducible ETL pipeline (downloads & caches raw sources in .cache/)
python build_boundaries.py

# 3. Verify PMTiles v3 headers, MVT decoding, counts, and policy invariants
node verify_boundaries.mjs
```

Flags for `build_boundaries.py`:
- `--out-dir <path>`: Custom output directory (defaults to `data/generated/boundaries`).
- `--refresh-cache`: Re-download upstream Natural Earth and geoBoundaries files.
- `--prefer-node`: Force `pack_pmtiles.mjs` even if `tippecanoe` is installed on `PATH`.

## Running with Docker (Python + GDAL + tippecanoe)

```bash
docker build -t aiolus-boundaries-etl pipelines/boundaries
docker run --rm \
  -v "$(pwd)/data/generated/boundaries:/app/data/generated/boundaries" \
  aiolus-boundaries-etl
```

When `tippecanoe` is present on `PATH` (as in the Docker image), `build_boundaries.py` invokes `tippecanoe` natively; otherwise it falls back seamlessly to `pack_pmtiles.mjs` (`geojson-vt` + `vt-pbf` + spec-compliant PMTiles v3 writer).
