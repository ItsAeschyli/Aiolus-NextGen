# Administrative Boundaries Policy

Aeolus renders multi-scale administrative boundaries (`World -> Country -> Province -> District`) purely as spatial aggregation units for environmental risk visualization and official meteorological warning matching.

## Primary Authoritative Sources
1. **Natural Earth (1:50m / 1:110m Admin-0, Admin-1, and Populated Places)**
   - **License:** Public Domain.
   - **Role:** Global overview (`ADM0` countries), Tier-2 `ADM1` subdivisions, and populated urban center points.
2. **geoBoundaries (`gbOpen` release)**
   - **License:** CC BY 4.0 (Runfola et al., 2020, William & Mary geoLab).
   - **Role:** Authoritative open administrative polygons for Türkiye (`ADM1` 81 provinces and `ADM2` ~973 districts) and comparable national subdivisions worldwide.

## Canonical `unitId` Convention (M2)
Every administrative unit carries a stable, deterministic `unitId` shared identically across PMTiles feature properties, `admin-index.json`, API routes, and browser deep-link URLs (`?c=...&a1=...&a2=...`):

| Level | Tier / Scope | Format | Examples |
| --- | --- | --- | --- |
| `ADM0` (`level: 0`) | Global countries | ISO 3166-1 alpha-2 uppercase (`{ISO2}`) | `TR`, `US`, `DE`, `CY` |
| `ADM1` (`level: 1`) | Tier-1 Türkiye provinces (all 81) | `TR:{plaka}` (official 2-digit plate code `01`–`81`) | `TR:06` (Ankara), `TR:34` (İstanbul), `TR:35` (İzmir), `TR:31` (Hatay) |
| `ADM1` (`level: 1`) | Tier-2 major regions / states | `{ISO2}:{code_or_slug}` | `US:CA`, `DE:BY` |
| `ADM2` (`level: 2`) | Tier-1 Türkiye districts (~973) | `TR:{plaka}:{turkish_folded_slug}` | `TR:06:cankaya` (Çankaya), `TR:34:kadikoy` (Kadıköy), `TR:35:konak` (Konak) |

- Slugs and `searchKey` values are folded using `foldTurkish` from `@aeolus/shared-types` (`İ/I/ı -> i`, `Ç -> c`, `Ğ -> g`, `Ö -> o`, `Ş -> s`, `Ü -> u`, `Â/Î/Û -> a/i/u`, lowercase ASCII).
- Localized level labels follow administrative conventions:
  - Türkiye: `ADM1` = `İl` / `Province`, `ADM2` = `İlçe` / `District`.
  - United States: `ADM1` = `Eyalet` / `State`.
  - Other countries: `ADM0` = `Ülke` / `Country`, `ADM1` = `Bölge / Eyalet` / `Province / Region`, `ADM2` = `İlçe / Bölge` / `District`.

## PMTiles v3 Archives & Source Layer Names
Offline builds output compact PMTiles v3 archives into `data/generated/boundaries/` (served with HTTP `Range` / `206 Partial Content` via `/api/v1/tiles/:filename`):

| Archive File | Source Layer Name | Feature Properties |
| --- | --- | --- |
| `adm0.pmtiles` | `adm0` | `unitId`, `name`, `iso2`, `level: 0` (plus unique integer feature `id`) |
| `adm1.pmtiles` | `adm1` | `unitId`, `parentId`, `name`, `iso2`, `level: 1` |
| `adm2_tr.pmtiles` | `adm2` | `unitId`, `parentId`, `name`, `iso2: "TR"`, `level: 2` |

Accompanying metadata files in `data/generated/boundaries/`:
- `admin-index.json` — Array of `AdminUnitRecord` entries for all units in `adm0`, `adm1`, and `adm2_tr`.
- `manifest.json` — Build timestamp, version, source licenses, unit counts, and archive filenames.

## Representative Point Priority (`repPoint`)
Each `AdminUnitRecord` stores a single `[lon, lat]` representative point used for point-based hazard lookups and map focus, selected with strict priority:

1. **`urban_center` (Primary):** Coordinates of the largest populated settlement strictly inside the administrative polygon (from Natural Earth Populated Places / GeoNames), avoiding unpopulated mountain or desert geometric centroids.
2. **`polylabel` (Fallback):** Pole of inaccessibility (visual center guaranteed to lie strictly inside the polygon interior) when no populated place falls within the unit polygon.

`repPointSource` records which strategy produced `repPoint` (`"urban_center"` or `"polylabel"`).

## Specific Cartographic & Regional Conventions
- **Türkiye (`TR`) ADM1 / Hatay:** Standard ISO 3166-2 / geoBoundaries `TR` ADM1 boundaries are used unmodified; Hatay province is `TR:31` inside Türkiye, matching official MGM warning zones and census districts.
- **Cyprus:** Rendered as a separate `ADM0` island entity (`CY`, NOT a Türkiye `ADM1` province) consistent with Natural Earth / geoBoundaries open datasets. Where Northern Cyprus appears in source sub-boundary metadata or regional notes, Aeolus displays a neutral de facto administrative note without taking political positions.
- **Maritime & EEZ Boundaries Excluded:** Aeolus models terrestrial environmental exposure for human populations. Maritime borders, Exclusive Economic Zones (EEZs), and disputed sea zones are intentionally excluded from all vector tile layers and choropleth aggregations.

## Geometry Hygiene & Attribution
- All polygons are validated (`ST_MakeValid` / `shapely.make_valid`) and simplified per zoom tier offline in `pipelines/boundaries/`.
- Map attribution MUST credit Natural Earth and geoBoundaries (`gbOpen`, CC BY 4.0) alongside OpenFreeMap / OpenMapTiles / OpenStreetMap (`© OpenStreetMap contributors`) basemap credits.
- Administrative unit IDs (`unitId`) are purely geographic identifiers and never store personal location history.
