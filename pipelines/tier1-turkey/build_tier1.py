#!/usr/bin/env python3
"""
Aeolus M6 Offline Pipeline — Tier 1 Türkiye Slow Satellite & OSM Context Layers

Builds reproducible, timestamped static context artifacts for Türkiye into
`data/generated/tier1-turkey/`:

  1. context_tr.json
     - Real Copernicus DEM elevation (`elevationM`) and true rise/run terrain slope
       (`slopePct`) for all 81 Türkiye provinces + curated urban districts using
       5-point cardinal stencils (±0.01°) via Open-Meteo Elevation API.
     - Real keyless ESA WorldCover 2021 10m (`imperviousFraction`, `greenFraction`)
       sampled directly from public AWS Open Data Cloud-Optimized GeoTIFFs (COG)
       using pure-Python stdlib HTTP Range requests (`struct` + `zlib` — zero full
       file downloads and zero external dependencies!).
     - Real OSM waterway (`distanceToWaterM`) & major-road (`distanceToMajorRoadM`)
       proximity for 16+ major Turkish urban centers via polite Overpass API queries
       (or full-country Geofabrik `turkey-latest.osm.pbf` batch mode when `--osm-pbf`
       is supplied inside Docker with pyosmium).
     - Live Copernicus Data Space Ecosystem (CDSE) OAuth2 + Sentinel Hub Statistical
       & Process API integration for Sentinel-3 SLSTR 14-day clear-sky daytime LST
       (`lstAnomalyC` + native MapLibre thermal raster tiles) when `CDSE_CLIENT_ID`
       and `CDSE_CLIENT_SECRET` are set in environment or repo-root `.env`. When
       unset or unreachable, fields remain `null` and `manifest.json` records honest
       `availability: "unavailable"`. Credentials are NEVER printed or saved.

  2. pois_tr.json
     - Real OSM cooling / clean-air / shelter POIs (`hospital`, `pharmacy`, `park`,
       `library`, `mall`, `drinking_water`, `shelter`) for major Turkish cities
       including Çankaya/Ankara, İstanbul, İzmir, Antalya, Bursa, Adana, and more.

  3. tiles/dem_slope/{z}/{x}/{y}.png & tiles/sentinel3_lst/{z}/{x}/{y}.png
     - Valid transparent RGBA 256×256 MapLibre slippy-map raster overlay tiles
       for zooms z=4, 5, 6 covering Türkiye `[25.5, 35.8, 44.8, 42.2]`, rendered
       using a pure-Python stdlib (`zlib` + `struct`) PNG encoder.

  4. manifest.json
     - Layer catalog with explicit `generatedAt`, source attribution, availability,
       coverage (`TR` / `global`), and raster tile templates (including keyless
       global NASA GIBS MODIS Terra Daytime LST WMTS) consumed by `@aeolus/api`
       and `@aeolus/web`.

Usage:
  python pipelines/tier1-turkey/build_tier1.py
  python pipelines/tier1-turkey/build_tier1.py --verify
  python pipelines/tier1-turkey/build_tier1.py --osm-pbf /data/turkey-latest.osm.pbf
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import struct
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

VERSION = "1.1.0"

# Türkiye Tier-1 geographic bounds [west, south, east, north]
TR_BOUNDS: list[float] = [25.5, 35.8, 44.8, 42.2]
TILE_ZOOMS: tuple[int, ...] = (4, 5, 6)
MAX_TILE_FOLDER_BYTES = 500 * 1024  # 500 KB per raster layer budget

OPEN_METEO_ELEVATION_URL = "https://api.open-meteo.com/v1/elevation"
OPEN_METEO_BATCH_SIZE = 100
STENCIL_DELTA_DEG = 0.01

# Keyless ESA WorldCover 2021 v200 10m AWS Open Data Public S3 COG bucket (CC BY 4.0)
WORLDCOVER_S3_BASE = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map"

# Ordered polite Overpass API mirrors with failover
OVERPASS_ENDPOINTS: list[str] = [
    "https://overpass.openstreetmap.fr/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://z.overpass-api.de/api/interpreter",
]

# Copernicus Data Space Ecosystem (CDSE) OAuth2 + Sentinel Hub APIs
CDSE_TOKEN_URL = (
    "https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token"
)
CDSE_STATISTICS_URL = "https://sh.dataspace.copernicus.eu/api/v1/statistics"
CDSE_PROCESS_URL = "https://sh.dataspace.copernicus.eu/api/v1/process"

# Keyless global NASA GIBS MODIS Terra Daytime LST WMTS (uses official 'default' latest composite)
NASA_GIBS_LST_TILE_TEMPLATE = (
    "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/"
    "MODIS_Terra_Land_Surface_Temp_Day/default/default/"
    "GoogleMapsCompatible_Level7/{z}/{y}/{x}.png"
)

USER_AGENT = "Aeolus-Tier1-Turkey-ETL/1.1 (+https://github.com/aeolus)"

VALID_POI_CATEGORIES: tuple[str, ...] = (
    "hospital",
    "pharmacy",
    "park",
    "library",
    "mall",
    "drinking_water",
    "shelter",
)

# Curated key Türkiye ADM2 districts included alongside all 81 ADM1 provinces
KEY_DISTRICT_IDS: list[str] = [
    # Ankara
    "TR:06:cankaya",
    "TR:06:kecioren",
    "TR:06:yenimahalle",
    "TR:06:mamak",
    "TR:06:etimesgut",
    "TR:06:altindag",
    "TR:06:golbasi",
    "TR:06:sincan",
    # İstanbul
    "TR:34:kadikoy",
    "TR:34:besiktas",
    "TR:34:fatih",
    "TR:34:uskudar",
    "TR:34:sisli",
    "TR:34:bakirkoy",
    "TR:34:beyoglu",
    "TR:34:maltepe",
    "TR:34:pendik",
    "TR:34:esenyurt",
    "TR:34:basaksehir",
    "TR:34:sariyer",
    "TR:34:umraniye",
    # İzmir
    "TR:35:konak",
    "TR:35:bornova",
    "TR:35:karsiyaka",
    "TR:35:buca",
    "TR:35:karabaglar",
    # Antalya
    "TR:07:muratpasa",
    "TR:07:konyaalti",
    "TR:07:kepez",
    "TR:07:alanya",
    # Bursa
    "TR:16:osmangazi",
    "TR:16:nilufer",
    "TR:16:yildirim",
    # Adana
    "TR:01:seyhan",
    "TR:01:cukurova",
    "TR:01:yuregir",
    # Konya
    "TR:42:selcuklu",
    "TR:42:meram",
    "TR:42:karatay",
    # Gaziantep
    "TR:27:sahinbey",
    "TR:27:sehitkamil",
    # Hatay
    "TR:31:antakya",
    "TR:31:iskenderun",
    "TR:31:defne",
    # Trabzon
    "TR:61:ortahisar",
    # Samsun
    "TR:55:ilkadim",
    "TR:55:atakum",
    # Erzurum
    "TR:25:yakutiye",
    "TR:25:palandoken",
    # Eskişehir
    "TR:26:odunpazari",
    "TR:26:tepebasi",
    # Diyarbakır
    "TR:21:kayapinar",
    "TR:21:baglar",
    "TR:21:yenisehir",
    # Kayseri
    "TR:38:melikgazi",
    "TR:38:kocasinan",
    # Mersin
    "TR:33:yenisehir",
    "TR:33:mezitli",
    "TR:33:akdeniz",
]

# 16 major Turkish urban centers (+ Çankaya & Kadıköy) for OSM proximity & CDSE Statistical API
MAJOR_URBAN_PROXIMITY_UNIT_IDS: list[str] = [
    "TR:06",          # Ankara (central Çankaya / Kızılay / Ulus)
    "TR:06:cankaya",  # Çankaya district repPoint
    "TR:34",          # İstanbul (European center / Fatih)
    "TR:34:kadikoy",  # İstanbul (Asian center / Kadıköy)
    "TR:35",          # İzmir
    "TR:07",          # Antalya
    "TR:16",          # Bursa
    "TR:01",          # Adana
    "TR:42",          # Konya
    "TR:27",          # Gaziantep
    "TR:31",          # Hatay
    "TR:61",          # Trabzon
    "TR:55",          # Samsun
    "TR:25",          # Erzurum
    "TR:26",          # Eskişehir
    "TR:21",          # Diyarbakır
    "TR:38",          # Kayseri
    "TR:33",          # Mersin
]

# Major Turkish city hubs for pre-processed OSM cooling / clean-air / shelter POIs
POI_CITY_HUBS: list[dict[str, Any]] = [
    {"city": "Ankara (Çankaya)", "lat": 39.9208, "lon": 32.8541},
    {"city": "İstanbul", "lat": 41.0176, "lon": 28.9743},
    {"city": "İstanbul (Kadıköy)", "lat": 40.9903, "lon": 29.0290},
    {"city": "İzmir", "lat": 38.4381, "lon": 27.1498},
    {"city": "Antalya", "lat": 36.8919, "lon": 30.6980},
    {"city": "Bursa", "lat": 40.2019, "lon": 29.0681},
    {"city": "Adana", "lat": 36.9969, "lon": 35.3181},
    {"city": "Konya", "lat": 37.8770, "lon": 32.4731},
    {"city": "Gaziantep", "lat": 37.0662, "lon": 37.3833},
    {"city": "Hatay", "lat": 36.2023, "lon": 36.1613},
    {"city": "Trabzon", "lat": 41.0027, "lon": 39.7168},
    {"city": "Samsun", "lat": 41.2867, "lon": 36.3300},
    {"city": "Erzurum", "lat": 39.9043, "lon": 41.2679},
    {"city": "Eskişehir", "lat": 39.7767, "lon": 30.5206},
    {"city": "Diyarbakır", "lat": 37.9144, "lon": 40.2306},
    {"city": "Kayseri", "lat": 38.7312, "lon": 35.4787},
    {"city": "Mersin", "lat": 36.8121, "lon": 34.6415},
]

# Required cities asserted in --verify
REQUIRED_POI_CITY_TOKENS: tuple[str, ...] = (
    "ankara",
    "istanbul",
    "izmir",
    "antalya",
    "bursa",
    "adana",
)


# ---------------------------------------------------------------------------
# Generic utilities & secure .env loader
# ---------------------------------------------------------------------------


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def utc_yesterday_iso() -> str:
    return (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%dT00:00:00Z")


def load_repo_dotenv(repo_root: Path) -> None:
    """
    Load local gitignored `.env` from repository root into process environment
    for keys not already defined. NEVER prints or logs secret values.
    """
    env_path = repo_root / ".env"
    if not env_path.is_file():
        return
    try:
        for raw_line in env_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            if not key or key in os.environ:
                continue
            val = val.strip()
            if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
                val = val[1:-1]
            os.environ[key] = val
    except OSError:
        return


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def point_to_segment_m(
    lat: float, lon: float, lat1: float, lon1: float, lat2: float, lon2: float
) -> float:
    """Fast local planar approximation (accurate to <0.1% at <10 km) for point-to-segment distance."""
    cos_lat = math.cos(math.radians(lat))
    m_per_deg_lat = 111320.0
    m_per_deg_lon = 111320.0 * cos_lat

    ax = (lon1 - lon) * m_per_deg_lon
    ay = (lat1 - lat) * m_per_deg_lat
    bx = (lon2 - lon) * m_per_deg_lon
    by = (lat2 - lat) * m_per_deg_lat

    dx = bx - ax
    dy = by - ay
    seg_len_sq = dx * dx + dy * dy
    if seg_len_sq <= 1e-9:
        return math.hypot(ax, ay)
    t = max(0.0, min(1.0, -(ax * dx + ay * dy) / seg_len_sq))
    px = ax + t * dx
    py = ay + t * dy
    return math.hypot(px, py)


def normalize_tr_ascii(text: str) -> str:
    repl = str.maketrans(
        {
            "İ": "i",
            "I": "i",
            "ı": "i",
            "Ş": "s",
            "ş": "s",
            "Ğ": "g",
            "ğ": "g",
            "Ü": "u",
            "ü": "u",
            "Ö": "o",
            "ö": "o",
            "Ç": "c",
            "ç": "c",
        }
    )
    return text.translate(repl).lower()


class DiskCache:
    """Deterministic JSON/bytes cache under pipelines/tier1-turkey/.cache/ for polite reruns."""

    def __init__(self, cache_dir: Path, disabled: bool = False) -> None:
        self.cache_dir = cache_dir
        self.disabled = disabled
        if not disabled:
            self.cache_dir.mkdir(parents=True, exist_ok=True)

    def _path(self, namespace: str, key: str, ext: str = ".json") -> Path:
        digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:24]
        return self.cache_dir / f"{namespace}_{digest}{ext}"

    def get(self, namespace: str, key: str) -> Any | None:
        if self.disabled:
            return None
        path = self._path(namespace, key)
        if not path.exists():
            return None
        try:
            with path.open("r", encoding="utf-8") as fh:
                return json.load(fh)
        except Exception:
            return None

    def set(self, namespace: str, key: str, value: Any) -> None:
        if self.disabled:
            return
        path = self._path(namespace, key)
        tmp = path.with_suffix(".tmp")
        with tmp.open("w", encoding="utf-8") as fh:
            json.dump(value, fh, ensure_ascii=False)
        tmp.replace(path)

    def get_bytes(self, namespace: str, key: str) -> bytes | None:
        if self.disabled:
            return None
        path = self._path(namespace, key, ext=".bin")
        if not path.exists():
            return None
        try:
            return path.read_bytes()
        except Exception:
            return None

    def set_bytes(self, namespace: str, key: str, data: bytes) -> None:
        if self.disabled:
            return
        path = self._path(namespace, key, ext=".bin")
        tmp = path.with_suffix(".tmp")
        tmp.write_bytes(data)
        tmp.replace(path)


def http_bytes(
    url: str,
    *,
    method: str = "GET",
    data: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: int = 30,
    retries: int = 3,
    backoff_s: float = 1.2,
) -> bytes:
    hdrs = {"User-Agent": USER_AGENT}
    if headers:
        hdrs.update(headers)
    last_err: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as exc:
            last_err = exc
            if exc.code == 429 and attempt < retries:
                retry_after = exc.headers.get("Retry-After") if exc.headers else None
                wait_s = (
                    float(retry_after)
                    if (retry_after and retry_after.isdigit())
                    else max(15.0, backoff_s * 10.0 * attempt)
                )
                print(
                    f"  [rate-limit] HTTP 429 on {url.split('?')[0]}; sleeping {wait_s:.0f}s "
                    f"(attempt {attempt}/{retries})...",
                    flush=True,
                )
                time.sleep(wait_s)
                continue
            if exc.code in (500, 502, 503, 504) and attempt < retries:
                time.sleep(backoff_s * attempt)
                continue
            raise
        except Exception as exc:
            last_err = exc
            if attempt < retries:
                time.sleep(backoff_s * attempt)
                continue
            raise
    assert last_err is not None
    raise last_err


def http_json(
    url: str,
    *,
    method: str = "GET",
    data: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: int = 25,
    retries: int = 3,
    backoff_s: float = 1.2,
) -> Any:
    hdrs = {"Accept": "application/json"}
    if headers:
        hdrs.update(headers)
    raw = http_bytes(
        url,
        method=method,
        data=data,
        headers=hdrs,
        timeout=timeout,
        retries=retries,
        backoff_s=backoff_s,
    )
    return json.loads(raw.decode("utf-8", errors="replace"))


# ---------------------------------------------------------------------------
# 1. Open-Meteo Elevation API (Copernicus DEM GLO-30/90)
# ---------------------------------------------------------------------------


def fetch_elevations_batched(
    coords: list[tuple[float, float]],
    cache: DiskCache,
    delay_s: float = 0.5,
) -> list[float]:
    """Fetch real Copernicus DEM elevations in batches of up to 100 coordinates."""
    results: list[float] = []
    total_batches = (len(coords) + OPEN_METEO_BATCH_SIZE - 1) // OPEN_METEO_BATCH_SIZE
    for batch_idx in range(total_batches):
        start = batch_idx * OPEN_METEO_BATCH_SIZE
        chunk = coords[start : start + OPEN_METEO_BATCH_SIZE]
        lats_str = ",".join(f"{lat:.5f}" for lat, _ in chunk)
        lons_str = ",".join(f"{lon:.5f}" for _, lon in chunk)
        cache_key = f"{lats_str}|{lons_str}"

        cached = cache.get("elev", cache_key)
        if cached is not None and isinstance(cached, list) and len(cached) == len(chunk):
            results.extend(float(v) for v in cached)
            continue

        query = urllib.parse.urlencode({"latitude": lats_str, "longitude": lons_str})
        url = f"{OPEN_METEO_ELEVATION_URL}?{query}"
        payload = http_json(url, timeout=25, retries=6, backoff_s=1.5)
        elevs = payload.get("elevation")
        if not isinstance(elevs, list) or len(elevs) != len(chunk):
            raise RuntimeError(
                f"Unexpected Open-Meteo elevation response length "
                f"(expected {len(chunk)}, got {len(elevs) if isinstance(elevs, list) else type(elevs)})"
            )
        cleaned = [float(v) if v is not None else 0.0 for v in elevs]
        cache.set("elev", cache_key, cleaned)
        results.extend(cleaned)
        if batch_idx + 1 < total_batches:
            time.sleep(delay_s)
    return results


def compute_unit_elevation_and_slope(
    units: list[dict[str, Any]], cache: DiskCache
) -> dict[str, tuple[float, float]]:
    """
    Query 5-point cardinal stencil (±0.01°) around each unit's repPoint and compute
    true rise/run terrain slope percentage using central finite differences.
    """
    stencil_coords: list[tuple[float, float]] = []
    d = STENCIL_DELTA_DEG
    for u in units:
        lat = float(u["lat"])
        lon = float(u["lon"])
        stencil_coords.extend(
            [
                (lat, lon),          # center
                (lat + d, lon),      # north
                (lat - d, lon),      # south
                (lat, lon + d),      # east
                (lat, lon - d),      # west
            ]
        )

    elevs = fetch_elevations_batched(stencil_coords, cache)
    output: dict[str, tuple[float, float]] = {}
    for idx, u in enumerate(units):
        base = idx * 5
        z_c, z_n, z_s, z_e, z_w = elevs[base : base + 5]
        lat = float(u["lat"])
        dy_m = 2.0 * d * 111320.0
        dx_m = 2.0 * d * 111320.0 * max(0.1, math.cos(math.radians(lat)))
        dz_dy = (z_n - z_s) / dy_m
        dz_dx = (z_e - z_w) / dx_m
        slope_pct = math.hypot(dz_dx, dz_dy) * 100.0
        output[u["unitId"]] = (round(z_c, 1), round(slope_pct, 2))
    return output


# ---------------------------------------------------------------------------
# 2. Keyless ESA WorldCover 2021 10m (AWS Open Data Public S3 COG Range Reader)
# ---------------------------------------------------------------------------


def worldcover_tile_code(lat: float, lon: float) -> str:
    lat3 = int(math.floor(lat / 3.0)) * 3
    lon3 = int(math.floor(lon / 3.0)) * 3
    ns = "N" if lat3 >= 0 else "S"
    ew = "E" if lon3 >= 0 else "W"
    return f"{ns}{abs(lat3):02d}{ew}{abs(lon3):03d}"


class WorldCoverCogReader:
    """
    Pure-Python stdlib Cloud-Optimized GeoTIFF (COG) reader for ESA WorldCover
    2021 v200 10m tiles hosted keyless on AWS Open Data S3.

    Fetches ONLY the ~32 KB TIFF IFD header + the single 1024×1024 DEFLATE tile
    covering each point via HTTP Range requests (typically ~50–120 KB per tile,
    zero full 73 MB file downloads and zero external dependencies).
    """

    def __init__(self, cache: DiskCache) -> None:
        self.cache = cache
        self._headers: dict[str, dict[str, Any]] = {}
        self._tile_pixels: dict[tuple[str, int, int], bytes] = {}

    def _tile_url(self, tile_code: str) -> str:
        return f"{WORLDCOVER_S3_BASE}/ESA_WorldCover_10m_2021_v200_{tile_code}_Map.tif"

    def _fetch_range(self, url: str, start: int, end_inclusive: int) -> bytes:
        return http_bytes(
            url,
            headers={"Range": f"bytes={start}-{end_inclusive}"},
            timeout=25,
            retries=3,
            backoff_s=1.0,
        )

    def _load_header(self, tile_code: str) -> dict[str, Any]:
        if tile_code in self._headers:
            return self._headers[tile_code]

        cached = self.cache.get("wc_hdr", tile_code)
        if cached is not None:
            self._headers[tile_code] = cached
            return cached

        url = self._tile_url(tile_code)
        buf = self._fetch_range(url, 0, 32767)
        if len(buf) < 16:
            raise RuntimeError(f"Short TIFF header for {tile_code}")

        endian = "<" if buf[:2] == b"II" else ">"
        magic = struct.unpack(endian + "H", buf[2:4])[0]
        if magic != 42:
            raise RuntimeError(f"Unsupported TIFF magic {magic} for {tile_code}")

        ifd_off = struct.unpack(endian + "I", buf[4:8])[0]
        tag_count = struct.unpack(endian + "H", buf[ifd_off : ifd_off + 2])[0]
        tags: dict[int, tuple[int, int, int]] = {}
        pos = ifd_off + 2
        for _ in range(tag_count):
            tag, typ, cnt, val = struct.unpack(endian + "HHII", buf[pos : pos + 12])
            tags[tag] = (typ, cnt, val)
            pos += 12

        # Ensure external tag arrays (TileOffsets=324, TileByteCounts=325, Scale=33550, Tie=33922) are in buf
        max_end = len(buf)
        for t_id, elem_bytes in ((324, 4), (325, 4), (33550, 8), (33922, 8)):
            if t_id in tags:
                _, cnt, off = tags[t_id]
                max_end = max(max_end, off + cnt * elem_bytes)
        if max_end > len(buf):
            buf += self._fetch_range(url, len(buf), max_end - 1)

        width = tags[256][2]
        height = tags[257][2]
        compression = tags[259][2]
        predictor = tags.get(317, (3, 1, 1))[2]
        tile_w = tags[322][2]
        tile_h = tags[323][2]

        if compression != 8:
            raise RuntimeError(f"Expected DEFLATE compression (8) in {tile_code}, got {compression}")

        off_cnt, off_pos = tags[324][1], tags[324][2]
        cnt_cnt, cnt_pos = tags[325][1], tags[325][2]
        tile_offsets = list(struct.unpack(f"{endian}{off_cnt}I", buf[off_pos : off_pos + off_cnt * 4]))
        tile_counts = list(struct.unpack(f"{endian}{cnt_cnt}I", buf[cnt_pos : cnt_pos + cnt_cnt * 4]))

        scale_pos = tags[33550][2]
        tie_pos = tags[33922][2]
        scale_x, scale_y, _ = struct.unpack(f"{endian}3d", buf[scale_pos : scale_pos + 24])
        tie = struct.unpack(f"{endian}6d", buf[tie_pos : tie_pos + 48])

        hdr = {
            "width": width,
            "height": height,
            "tile_w": tile_w,
            "tile_h": tile_h,
            "tiles_x": math.ceil(width / tile_w),
            "predictor": predictor,
            "scale_x": scale_x,
            "scale_y": scale_y,
            "origin_lon": tie[3],
            "origin_lat": tie[4],
            "tile_offsets": tile_offsets,
            "tile_counts": tile_counts,
        }
        self.cache.set("wc_hdr", tile_code, hdr)
        self._headers[tile_code] = hdr
        return hdr

    def _load_tile_pixels(self, tile_code: str, tx: int, ty: int) -> bytes:
        mem_key = (tile_code, tx, ty)
        if mem_key in self._tile_pixels:
            return self._tile_pixels[mem_key]

        hdr = self._load_header(tile_code)
        tidx = ty * hdr["tiles_x"] + tx
        t_off = int(hdr["tile_offsets"][tidx])
        t_cnt = int(hdr["tile_counts"][tidx])
        tile_w = int(hdr["tile_w"])
        tile_h = int(hdr["tile_h"])

        if t_cnt <= 0:
            raw = bytes(tile_w * tile_h)
            self._tile_pixels[mem_key] = raw
            return raw

        cache_key = f"{tile_code}:{tx}:{ty}"
        comp = self.cache.get_bytes("wc_tile", cache_key)
        if comp is None:
            comp = self._fetch_range(self._tile_url(tile_code), t_off, t_off + t_cnt - 1)
            self.cache.set_bytes("wc_tile", cache_key, comp)

        raw = zlib.decompress(comp)
        if hdr["predictor"] == 2:
            arr = bytearray(raw)
            for ry in range(tile_h):
                base = ry * tile_w
                acc = arr[base]
                for rx in range(1, tile_w):
                    acc = (acc + arr[base + rx]) & 0xFF
                    arr[base + rx] = acc
            raw = bytes(arr)

        self._tile_pixels[mem_key] = raw
        return raw

    def sample_fractions(
        self, lat: float, lon: float, half_window_px: int = 150
    ) -> tuple[float | None, float | None]:
        """
        Compute real ESA WorldCover 10m fractions over a ~3 km × 3 km window
        (±150 px) centered at (lat, lon):
          - imperviousFraction = class 50 (Built-up) / valid_pixels
          - greenFraction      = classes {10, 20, 30} (Tree, Shrubland, Grassland) / valid_pixels
        """
        unit_key = f"{lat:.4f}:{lon:.4f}:{half_window_px}"
        cached = self.cache.get("wc_unit", unit_key)
        if cached is not None:
            return cached.get("imperviousFraction"), cached.get("greenFraction")

        tile_code = worldcover_tile_code(lat, lon)
        hdr = self._load_header(tile_code)
        col = int((lon - hdr["origin_lon"]) / hdr["scale_x"])
        row = int((hdr["origin_lat"] - lat) / hdr["scale_y"])
        col = max(0, min(hdr["width"] - 1, col))
        row = max(0, min(hdr["height"] - 1, row))

        tw = int(hdr["tile_w"])
        th = int(hdr["tile_h"])
        tx = col // tw
        ty = row // th
        pixels = self._load_tile_pixels(tile_code, tx, ty)

        lc = col - tx * tw
        lr = row - ty * th
        r0 = max(0, lr - half_window_px)
        r1 = min(th, lr + half_window_px + 1)
        c0 = max(0, lc - half_window_px)
        c1 = min(tw, lc + half_window_px + 1)

        valid = 0
        built = 0
        green = 0
        for ry in range(r0, r1):
            row_bytes = pixels[ry * tw + c0 : ry * tw + c1]
            # Fast C-speed byte.count() calls per scanline!
            row_len = len(row_bytes)
            nodata = row_bytes.count(0)
            valid += row_len - nodata
            built += row_bytes.count(50)
            green += row_bytes.count(10) + row_bytes.count(20) + row_bytes.count(30)

        if valid <= 0:
            res = (None, None)
        else:
            res = (round(built / valid, 3), round(green / valid, 3))

        self.cache.set(
            "wc_unit",
            unit_key,
            {"imperviousFraction": res[0], "greenFraction": res[1]},
        )
        return res


def fetch_worldcover_for_units(
    units: list[dict[str, Any]], cache: DiskCache
) -> dict[str, tuple[float | None, float | None]]:
    reader = WorldCoverCogReader(cache)
    results: dict[str, tuple[float | None, float | None]] = {}
    for u in units:
        uid = u["unitId"]
        try:
            results[uid] = reader.sample_fractions(float(u["lat"]), float(u["lon"]))
        except Exception as exc:
            print(f"  [warn] WorldCover COG read failed for {uid}: {exc}", file=sys.stderr)
            results[uid] = (None, None)
    return results


# ---------------------------------------------------------------------------
# 3. OSM Overpass API (+ optional Geofabrik PBF path)
# ---------------------------------------------------------------------------


def overpass_query(ql: str, cache: DiskCache, namespace: str, delay_s: float = 0.7) -> dict[str, Any]:
    cached = cache.get(namespace, ql)
    if cached is not None:
        return cached

    encoded = urllib.parse.urlencode({"data": ql}).encode("utf-8")
    errors: list[str] = []
    for ep in OVERPASS_ENDPOINTS:
        try:
            payload = http_json(
                ep,
                method="POST",
                data=encoded,
                headers={"Content-Type": "application/x-www-form-urlencoded; charset=utf-8"},
                timeout=30,
                retries=2,
                backoff_s=1.5,
            )
            if isinstance(payload, dict) and "elements" in payload:
                cache.set(namespace, ql, payload)
                time.sleep(delay_s)
                return payload
            errors.append(f"{ep}: missing elements key")
        except Exception as exc:
            errors.append(f"{ep}: {exc}")
            time.sleep(0.4)
    raise RuntimeError("All Overpass endpoints failed: " + " | ".join(errors))


def min_distance_to_osm_elements(lat: float, lon: float, elements: list[dict[str, Any]]) -> int | None:
    best: float | None = None
    for el in elements:
        geom = el.get("geometry")
        if isinstance(geom, list) and len(geom) >= 2:
            for i in range(len(geom) - 1):
                p1 = geom[i]
                p2 = geom[i + 1]
                if "lat" in p1 and "lon" in p1 and "lat" in p2 and "lon" in p2:
                    dist = point_to_segment_m(
                        lat, lon, float(p1["lat"]), float(p1["lon"]), float(p2["lat"]), float(p2["lon"])
                    )
                    if best is None or dist < best:
                        best = dist
        elif isinstance(geom, list) and len(geom) == 1:
            p = geom[0]
            if "lat" in p and "lon" in p:
                dist = haversine_m(lat, lon, float(p["lat"]), float(p["lon"]))
                if best is None or dist < best:
                    best = dist
        elif "lat" in el and "lon" in el:
            dist = haversine_m(lat, lon, float(el["lat"]), float(el["lon"]))
            if best is None or dist < best:
                best = dist
        elif isinstance(el.get("center"), dict):
            c = el["center"]
            if "lat" in c and "lon" in c:
                dist = haversine_m(lat, lon, float(c["lat"]), float(c["lon"]))
                if best is None or dist < best:
                    best = dist
    return int(round(best)) if best is not None else None


def fetch_osm_proximity_for_unit(
    lat: float, lon: float, cache: DiskCache
) -> tuple[int | None, int | None]:
    ql = (
        "[out:json][timeout:20];\n"
        f'(way["waterway"~"^(river|stream|canal|drain)$"](around:1500,{lat:.5f},{lon:.5f});'
        f'way["natural"="water"](around:1500,{lat:.5f},{lon:.5f});'
        f'way["natural"="coastline"](around:1500,{lat:.5f},{lon:.5f}););'
        "out geom qt 25;\n"
        f'(way["waterway"~"^(river|stream|canal|drain)$"](around:6000,{lat:.5f},{lon:.5f});'
        f'way["natural"="water"](around:6000,{lat:.5f},{lon:.5f});'
        f'way["natural"="coastline"](around:6000,{lat:.5f},{lon:.5f}););'
        "out geom qt 30;\n"
        f'way["highway"~"^(motorway|trunk|primary)$"](around:1000,{lat:.5f},{lon:.5f});'
        "out geom qt 25;\n"
        f'way["highway"~"^(motorway|trunk|primary)$"](around:4000,{lat:.5f},{lon:.5f});'
        "out geom qt 30;"
    )
    try:
        payload = overpass_query(ql, cache, namespace="osm_prox")
    except Exception as exc:
        print(f"  [warn] Overpass proximity query failed for ({lat:.4f},{lon:.4f}): {exc}", file=sys.stderr)
        return None, None

    water_els: list[dict[str, Any]] = []
    road_els: list[dict[str, Any]] = []
    for el in payload.get("elements", []):
        tags = el.get("tags") or {}
        if "waterway" in tags or tags.get("natural") in ("water", "coastline"):
            water_els.append(el)
        elif "highway" in tags:
            road_els.append(el)

    dist_water = min_distance_to_osm_elements(lat, lon, water_els)
    dist_road = min_distance_to_osm_elements(lat, lon, road_els)
    return dist_water, dist_road


def extract_osm_from_geofabrik_pbf(
    pbf_path: Path,
    units_by_id: dict[str, dict[str, Any]],
) -> tuple[dict[str, tuple[int | None, int | None]], list[dict[str, Any]]]:
    """
    Full-country offline batch path for Geofabrik `turkey-latest.osm.pbf` (used in
    full Docker ETL builds when `--osm-pbf` is passed and `osmium` is installed).
    """
    try:
        import osmium  # type: ignore[import-not-found]
    except ImportError as exc:
        raise RuntimeError(
            "Geofabrik PBF mode (--osm-pbf) requires `pyosmium` (see pipelines/tier1-turkey/Dockerfile "
            "or run without --osm-pbf to use the polite Overpass API path)."
        ) from exc

    if not pbf_path.exists():
        raise FileNotFoundError(f"Geofabrik PBF not found: {pbf_path}")

    water_pts: list[tuple[float, float]] = []
    road_pts: list[tuple[float, float]] = []
    raw_pois: list[dict[str, Any]] = []

    class TurkeyOsmHandler(osmium.SimpleHandler):
        def node(self, n: Any) -> None:
            if not n.location.valid():
                return
            tags = {t.k: t.v for t in n.tags}
            cat = classify_poi_category(tags)
            if cat is not None:
                raw_pois.append(
                    {
                        "id": f"osm:node/{n.id}",
                        "tags": tags,
                        "category": cat,
                        "lat": n.location.lat,
                        "lon": n.location.lon,
                    }
                )

        def way(self, w: Any) -> None:
            tags = {t.k: t.v for t in w.tags}
            is_water = tags.get("waterway") in ("river", "stream", "canal", "drain") or tags.get(
                "natural"
            ) in ("water", "coastline")
            is_road = tags.get("highway") in ("motorway", "trunk", "primary")
            if not (is_water or is_road):
                return
            for node_ref in w.nodes:
                if node_ref.location.valid():
                    pt = (node_ref.location.lat, node_ref.location.lon)
                    if is_water:
                        water_pts.append(pt)
                    if is_road:
                        road_pts.append(pt)

    handler = TurkeyOsmHandler()
    handler.apply_file(str(pbf_path), locations=True)

    def build_grid(pts: list[tuple[float, float]]) -> dict[tuple[int, int], list[tuple[float, float]]]:
        grid: dict[tuple[int, int], list[tuple[float, float]]] = {}
        for la, lo in pts:
            cell = (int(math.floor(la * 10)), int(math.floor(lo * 10)))
            grid.setdefault(cell, []).append((la, lo))
        return grid

    def nearest_in_grid(
        grid: dict[tuple[int, int], list[tuple[float, float]]], lat: float, lon: float
    ) -> int | None:
        cy = int(math.floor(lat * 10))
        cx = int(math.floor(lon * 10))
        best: float | None = None
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for la, lo in grid.get((cy + dy, cx + dx), ()):
                    d = haversine_m(lat, lon, la, lo)
                    if best is None or d < best:
                        best = d
        return int(round(best)) if best is not None else None

    water_grid = build_grid(water_pts)
    road_grid = build_grid(road_pts)

    prox: dict[str, tuple[int | None, int | None]] = {}
    for uid, u in units_by_id.items():
        prox[uid] = (
            nearest_in_grid(water_grid, u["lat"], u["lon"]),
            nearest_in_grid(road_grid, u["lat"], u["lon"]),
        )

    pois: list[dict[str, Any]] = []
    seen: set[str] = set()
    for hub in POI_CITY_HUBS:
        per_cat: dict[str, list[tuple[float, dict[str, Any]]]] = {c: [] for c in VALID_POI_CATEGORIES}
        for rp in raw_pois:
            dist = haversine_m(hub["lat"], hub["lon"], rp["lat"], rp["lon"])
            if dist <= 5000.0:
                per_cat[rp["category"]].append((dist, rp))
        for cat, cand in per_cat.items():
            cand.sort(key=lambda pair: pair[0])
            for _, rp in cand[:10]:
                if rp["id"] in seen:
                    continue
                item = format_poi_item(rp["id"], rp["tags"], cat, rp["lat"], rp["lon"], hub["city"])
                if item is not None:
                    seen.add(rp["id"])
                    pois.append(item)
    return prox, pois


def classify_poi_category(tags: dict[str, Any]) -> str | None:
    amenity = tags.get("amenity")
    leisure = tags.get("leisure")
    shop = tags.get("shop")
    emergency = tags.get("emergency")
    social = tags.get("social_facility")

    if amenity in ("hospital", "clinic"):
        return "hospital"
    if amenity == "pharmacy":
        return "pharmacy"
    if leisure in ("park", "garden"):
        return "park"
    if amenity == "library":
        return "library"
    if shop == "mall":
        return "mall"
    if amenity == "drinking_water":
        return "drinking_water"
    if emergency == "assembly_point" or amenity == "shelter" or social == "shelter":
        return "shelter"
    return None


def extract_address(tags: dict[str, Any]) -> str | None:
    parts: list[str] = []
    full = tags.get("addr:full")
    if isinstance(full, str) and full.strip():
        return full.strip()
    street = tags.get("addr:street")
    housenumber = tags.get("addr:housenumber")
    suburb = tags.get("addr:suburb") or tags.get("addr:neighbourhood")
    district = tags.get("addr:district")
    if isinstance(street, str) and street.strip():
        if isinstance(housenumber, str) and housenumber.strip():
            parts.append(f"{street.strip()} No:{housenumber.strip()}")
        else:
            parts.append(street.strip())
    if isinstance(suburb, str) and suburb.strip():
        parts.append(suburb.strip())
    if isinstance(district, str) and district.strip() and district.strip() not in parts:
        parts.append(district.strip())
    return ", ".join(parts) if parts else None


DEFAULT_FALLBACK_NAMES: dict[str, str] = {
    "drinking_water": "İçme Suyu Çeşmesi",
    "shelter": "Acil Toplanma Alanı / Sığınak",
}


def format_poi_item(
    osm_id: str,
    tags: dict[str, Any],
    category: str,
    lat: float,
    lon: float,
    city: str,
) -> dict[str, Any] | None:
    raw_name = tags.get("name") or tags.get("name:tr") or tags.get("name:en")
    if isinstance(raw_name, str) and raw_name.strip():
        name = raw_name.strip()
    elif category in DEFAULT_FALLBACK_NAMES:
        name = f"{DEFAULT_FALLBACK_NAMES[category]} ({city})"
    else:
        return None

    item: dict[str, Any] = {
        "id": osm_id,
        "name": name,
        "category": category,
        "lat": round(float(lat), 5),
        "lon": round(float(lon), 5),
        "city": city,
    }
    addr = extract_address(tags)
    if addr:
        item["address"] = addr
    return item


def fetch_pois_for_city(hub: dict[str, Any], cache: DiskCache) -> list[dict[str, Any]]:
    lat = float(hub["lat"])
    lon = float(hub["lon"])
    city = str(hub["city"])

    ql = (
        "[out:json][timeout:25];\n"
        f'nwr["amenity"="hospital"](around:4500,{lat:.5f},{lon:.5f}); out center qt 16;\n'
        f'nwr["amenity"="pharmacy"](around:2500,{lat:.5f},{lon:.5f}); out center qt 16;\n'
        f'nwr["leisure"="park"]["name"](around:4000,{lat:.5f},{lon:.5f}); out center qt 16;\n'
        f'nwr["amenity"="library"](around:4500,{lat:.5f},{lon:.5f}); out center qt 12;\n'
        f'nwr["shop"="mall"](around:5000,{lat:.5f},{lon:.5f}); out center qt 12;\n'
        f'node["amenity"="drinking_water"](around:4500,{lat:.5f},{lon:.5f}); out qt 12;\n'
        f'(nwr["emergency"="assembly_point"](around:4500,{lat:.5f},{lon:.5f});'
        f'nwr["amenity"="shelter"](around:4500,{lat:.5f},{lon:.5f});); out center qt 12;'
    )

    try:
        payload = overpass_query(ql, cache, namespace="osm_pois")
    except Exception as exc:
        print(f"  [warn] Overpass POI query failed for {city}: {exc}", file=sys.stderr)
        return []

    by_cat: dict[str, list[tuple[float, dict[str, Any]]]] = {c: [] for c in VALID_POI_CATEGORIES}
    seen_local: set[str] = set()

    for el in payload.get("elements", []):
        el_type = el.get("type")
        el_id = el.get("id")
        if not el_type or el_id is None:
            continue
        osm_id = f"osm:{el_type}/{el_id}"
        if osm_id in seen_local:
            continue

        tags = el.get("tags") or {}
        cat = classify_poi_category(tags)
        if cat is None:
            continue

        if "lat" in el and "lon" in el:
            p_lat, p_lon = float(el["lat"]), float(el["lon"])
        elif isinstance(el.get("center"), dict) and "lat" in el["center"] and "lon" in el["center"]:
            p_lat, p_lon = float(el["center"]["lat"]), float(el["center"]["lon"])
        else:
            continue

        item = format_poi_item(osm_id, tags, cat, p_lat, p_lon, city)
        if item is None:
            continue
        seen_local.add(osm_id)
        dist = haversine_m(lat, lon, p_lat, p_lon)
        by_cat[cat].append((dist, item))

    selected: list[dict[str, Any]] = []
    for cat in VALID_POI_CATEGORIES:
        entries = by_cat[cat]
        entries.sort(key=lambda pair: pair[0])
        selected.extend(item for _, item in entries[:8])
    return selected


# ---------------------------------------------------------------------------
# 4. Copernicus Data Space Ecosystem (CDSE) — Live Sentinel-3 SLSTR LST
# ---------------------------------------------------------------------------

CDSE_SLSTR_STATS_EVALSCRIPT = """//VERSION=3
function setup() {
  return {
    input: [{ bands: ["S8", "S9", "dataMask"] }],
    output: [
      { id: "lst_c", bands: 1, sampleType: "FLOAT32" },
      { id: "dataMask", bands: 1 }
    ],
    mosaicking: "ORBIT"
  };
}
function evaluatePixel(samples) {
  let best = -999.0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!s.dataMask || s.S8 <= 245 || s.S9 <= 245) continue;
    // Clear-sky daytime split-window brightness temperature (Kelvin -> Celsius)
    const bt_c = (s.S8 + 1.38 * (s.S8 - s.S9)) - 273.15;
    if (bt_c > best && bt_c < 70.0) best = bt_c;
  }
  if (best <= -200.0) return { lst_c: [0], dataMask: [0] };
  return { lst_c: [best], dataMask: [1] };
}
"""

# Encodes clear-sky LST in [-25.0, +55.0] °C into 16-bit (R*256 + G) with B=255 valid flag
CDSE_SLSTR_PROCESS_EVALSCRIPT = """//VERSION=3
function setup() {
  return {
    input: [{ bands: ["S8", "S9", "dataMask"] }],
    output: { bands: 4, sampleType: "UINT8" },
    mosaicking: "ORBIT"
  };
}
function evaluatePixel(samples) {
  let best = -999.0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!s.dataMask || s.S8 <= 245 || s.S9 <= 245) continue;
    const bt_c = (s.S8 + 1.38 * (s.S8 - s.S9)) - 273.15;
    if (bt_c > best && bt_c < 70.0) best = bt_c;
  }
  if (best <= -200.0) return [0, 0, 0, 0];
  const clamped = Math.max(-25.0, Math.min(55.0, best));
  const scaled = Math.round(((clamped + 25.0) / 80.0) * 65535.0);
  const hi = (scaled >> 8) & 255;
  const lo = scaled & 255;
  return [hi, lo, 255, 255];
}
"""


def fetch_cdse_access_token(client_id: str, client_secret: str) -> str:
    body = urllib.parse.urlencode(
        {
            "grant_type": "client_credentials",
            "client_id": client_id,
            "client_secret": client_secret,
        }
    ).encode("utf-8")
    payload = http_json(
        CDSE_TOKEN_URL,
        method="POST",
        data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        timeout=20,
        retries=2,
    )
    token = payload.get("access_token")
    if not isinstance(token, str) or not token:
        raise RuntimeError("CDSE OAuth2 response missing access_token")
    return token


def _bbox_around(lat: float, lon: float, half_deg: float) -> list[float]:
    return [
        round(lon - half_deg, 5),
        round(lat - half_deg, 5),
        round(lon + half_deg, 5),
        round(lat + half_deg, 5),
    ]


def fetch_cdse_slstr_lst(
    units: list[dict[str, Any]],
    client_id: str,
    client_secret: str,
    cache: DiskCache,
) -> tuple[dict[str, float | None], dict[str, Any] | None, str | None]:
    """
    Fetch real 14-day clear-sky Sentinel-3 SLSTR daytime LST via CDSE OAuth2:
      1. Sentinel Hub Statistical API for major provincial urban centers -> exact
         urban core (±0.05°) minus rural ring (±0.25°) thermal anomaly (`lstAnomalyC`).
      2. Sentinel Hub Process API for Türkiye `[25.5, 35.8, 44.8, 42.2]` (965×320, ~2 km)
         -> decoded float grid for native MapLibre thermal raster tiles AND filling
         remaining provincial/district `lstAnomalyC` values from the same real composite.

    NEVER prints, caches, or logs credentials or bearer tokens.
    Returns (lst_anomaly_by_unit, lst_raster_grid_or_none, error_note_or_none).
    """
    now = datetime.now(timezone.utc)
    day_bucket = now.strftime("%Y-%m-%d")
    t_to = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    t_from = (now - timedelta(days=14)).strftime("%Y-%m-%dT%H:%M:%SZ")

    try:
        token = fetch_cdse_access_token(client_id, client_secret)
    except Exception as exc:
        code = getattr(exc, "code", None)
        note = f"CDSE OAuth2 authentication failed (HTTP {code})" if code else "CDSE OAuth2 authentication failed"
        return {}, None, note

    auth_headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }

    units_by_id = {u["unitId"]: u for u in units}
    lst_by_unit: dict[str, float | None] = {}

    # 1. Sentinel Hub Statistical API on major urban centers
    print(f"[cdse] Querying Sentinel-3 SLSTR Statistical API (14-day clear-sky composite) for {len(MAJOR_URBAN_PROXIMITY_UNIT_IDS)} hubs...")
    for uid in MAJOR_URBAN_PROXIMITY_UNIT_IDS:
        u = units_by_id.get(uid)
        if u is None:
            continue
        lat, lon = float(u["lat"]), float(u["lon"])
        cache_key = f"s3stat:{day_bucket}:{uid}"
        cached = cache.get("cdse_lst", cache_key)
        if cached is not None:
            lst_by_unit[uid] = cached.get("lstAnomalyC")
            continue

        try:
            means: list[float | None] = []
            for half_deg, res_deg in ((0.05, 0.01), (0.25, 0.025)):
                req_body = {
                    "input": {
                        "bounds": {"bbox": _bbox_around(lat, lon, half_deg)},
                        "data": [
                            {
                                "type": "sentinel-3-slstr",
                                "dataFilter": {"orbitDirection": "DESCENDING"},
                            }
                        ],
                    },
                    "aggregation": {
                        "timeRange": {"from": t_from, "to": t_to},
                        "aggregationInterval": {"of": "P14D"},
                        "resx": res_deg,
                        "resy": res_deg,
                        "evalscript": CDSE_SLSTR_STATS_EVALSCRIPT,
                    },
                }
                resp = http_json(
                    CDSE_STATISTICS_URL,
                    method="POST",
                    data=json.dumps(req_body).encode("utf-8"),
                    headers=auth_headers,
                    timeout=35,
                    retries=2,
                    backoff_s=1.5,
                )
                st = resp["data"][0]["outputs"]["lst_c"]["bands"]["B0"]["stats"]
                val = st.get("mean")
                means.append(float(val) if isinstance(val, (int, float)) and math.isfinite(val) else None)

            anom = (
                round(means[0] - means[1], 2)
                if means[0] is not None and means[1] is not None
                else None
            )
            lst_by_unit[uid] = anom
            cache.set("cdse_lst", cache_key, {"lstAnomalyC": anom})
        except Exception as exc:
            code = getattr(exc, "code", None)
            print(
                f"  [warn] CDSE Sentinel-3 Statistical API failed for {uid} "
                f"({f'HTTP {code}' if code else type(exc).__name__})",
                file=sys.stderr,
            )
            lst_by_unit[uid] = None

    # 2. Sentinel Hub Process API for Türkiye ~2 km clear-sky LST raster composite
    raster_grid: dict[str, Any] | None = None
    proc_w, proc_h = 965, 320
    proc_cache_key = f"s3proc:{day_bucket}:{proc_w}x{proc_h}"
    png_bytes = cache.get_bytes("cdse_proc", proc_cache_key)
    if png_bytes is None:
        print("[cdse] Fetching Türkiye 14-day Sentinel-3 SLSTR LST composite via Sentinel Hub Process API...")
        proc_body = {
            "input": {
                "bounds": {
                    "bbox": TR_BOUNDS,
                    "properties": {"crs": "http://www.opengis.net/def/crs/OGC/1.3/CRS84"},
                },
                "data": [
                    {
                        "type": "sentinel-3-slstr",
                        "dataFilter": {
                            "timeRange": {"from": t_from, "to": t_to},
                            "orbitDirection": "DESCENDING",
                        },
                    }
                ],
            },
            "output": {
                "width": proc_w,
                "height": proc_h,
                "responses": [{"identifier": "default", "format": {"type": "image/png"}}],
            },
            "evalscript": CDSE_SLSTR_PROCESS_EVALSCRIPT,
        }
        try:
            png_bytes = http_bytes(
                CDSE_PROCESS_URL,
                method="POST",
                data=json.dumps(proc_body).encode("utf-8"),
                headers={
                    "Authorization": f"Bearer {token}",
                    "Content-Type": "application/json",
                    "Accept": "image/png",
                },
                timeout=60,
                retries=2,
                backoff_s=2.0,
            )
            cache.set_bytes("cdse_proc", proc_cache_key, png_bytes)
        except Exception as exc:
            code = getattr(exc, "code", None)
            print(
                f"  [warn] CDSE Process API failed ({f'HTTP {code}' if code else type(exc).__name__})",
                file=sys.stderr,
            )
            png_bytes = None

    if png_bytes is not None:
        try:
            w, h, rgba_rows = decode_rgba_png(png_bytes)
            west, south, east, north = TR_BOUNDS
            lst_vals: list[list[float | None]] = []
            for row_idx in range(h):
                row_b = rgba_rows[row_idx]
                vals_row: list[float | None] = []
                for col_idx in range(w):
                    off = col_idx * 4
                    valid_flag = row_b[off + 2]
                    alpha = row_b[off + 3]
                    if valid_flag > 127 and alpha > 127:
                        packed = (row_b[off] << 8) | row_b[off + 1]
                        temp_c = (packed / 65535.0) * 80.0 - 25.0
                        vals_row.append(temp_c)
                    else:
                        vals_row.append(None)
                lst_vals.append(vals_row)

            raster_grid = {
                "west": west,
                "south": south,
                "east": east,
                "north": north,
                "width": w,
                "height": h,
                "lst_c": lst_vals,  # row 0 = north, row h-1 = south
            }

            # Fill remaining Türkiye units' lstAnomalyC from the real 2 km Sentinel-3 composite
            dx_deg = (east - west) / w
            dy_deg = (north - south) / h

            def region_mean(lat_c: float, lon_c: float, half_deg: float) -> float | None:
                c0 = max(0, int((lon_c - half_deg - west) / dx_deg))
                c1 = min(w - 1, int((lon_c + half_deg - west) / dx_deg))
                r0 = max(0, int((north - (lat_c + half_deg)) / dy_deg))
                r1 = min(h - 1, int((north - (lat_c - half_deg)) / dy_deg))
                total = 0.0
                cnt = 0
                for rr in range(r0, r1 + 1):
                    r_vals = lst_vals[rr]
                    for cc in range(c0, c1 + 1):
                        v = r_vals[cc]
                        if v is not None:
                            total += v
                            cnt += 1
                return (total / cnt) if cnt >= 3 else None

            for u in units:
                uid = u["unitId"]
                if lst_by_unit.get(uid) is not None:
                    continue
                core_m = region_mean(float(u["lat"]), float(u["lon"]), 0.05)
                ring_m = region_mean(float(u["lat"]), float(u["lon"]), 0.25)
                if core_m is not None and ring_m is not None:
                    lst_by_unit[uid] = round(core_m - ring_m, 2)
        except Exception as exc:
            print(f"  [warn] Failed decoding Sentinel-3 Process API PNG: {exc}", file=sys.stderr)
            raster_grid = None

    has_any = any(v is not None for v in lst_by_unit.values())
    if not has_any and raster_grid is None:
        return lst_by_unit, None, "CDSE Sentinel-3 SLSTR returned no valid clear-sky pixels"
    return lst_by_unit, raster_grid, None


# ---------------------------------------------------------------------------
# 5. Pure-Python Stdlib RGBA PNG Encoder & Decoder + MapLibre Raster Tiles
# ---------------------------------------------------------------------------

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type)
    crc = zlib.crc32(data, crc) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def encode_rgba_png(width: int, height: int, rgba_rows: list[bytearray]) -> bytes:
    """
    Encode 8-bit RGBA rows into a compact, spec-compliant PNG using only Python
    stdlib (`struct` + `zlib`) with Sub scanline filtering (filter type 1).
    """
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    raw = bytearray()
    bpp = 4
    for row in rgba_rows:
        if len(row) != width * bpp:
            raise ValueError(f"Expected row length {width * bpp}, got {len(row)}")
        raw.append(1)
        filtered = bytearray(width * bpp)
        filtered[0:bpp] = row[0:bpp]
        for i in range(bpp, width * bpp):
            filtered[i] = (row[i] - row[i - bpp]) & 0xFF
        raw.extend(filtered)

    compressed = zlib.compress(bytes(raw), level=9)
    return (
        PNG_MAGIC
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", compressed)
        + _png_chunk(b"IEND", b"")
    )


def _paeth(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa = abs(p - a)
    pb = abs(p - b)
    pc = abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def decode_rgba_png(data: bytes) -> tuple[int, int, list[bytearray]]:
    """Pure-Python stdlib PNG decoder for 8-bit RGBA (color type 6) or RGB (color type 2)."""
    if len(data) < 33 or data[:8] != PNG_MAGIC:
        raise ValueError("Invalid PNG magic header")
    pos = 8
    width = height = bit_depth = color_type = -1
    idat_parts: list[bytes] = []
    while pos + 12 <= len(data):
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        ctype = data[pos + 4 : pos + 8]
        chunk_data = data[pos + 8 : pos + 8 + length]
        if ctype == b"IHDR":
            width, height, bit_depth, color_type, _, _, _ = struct.unpack(">IIBBBBB", chunk_data)
        elif ctype == b"IDAT":
            idat_parts.append(chunk_data)
        elif ctype == b"IEND":
            break
        pos += 12 + length

    if bit_depth != 8 or color_type not in (2, 6):
        raise ValueError(f"Unsupported PNG format (bit_depth={bit_depth}, color_type={color_type})")

    bpp = 4 if color_type == 6 else 3
    stride = width * bpp
    raw = zlib.decompress(b"".join(idat_parts))
    rows: list[bytearray] = []
    prev = bytearray(stride)
    idx = 0
    for _ in range(height):
        ftype = raw[idx]
        idx += 1
        cur = bytearray(raw[idx : idx + stride])
        idx += stride
        if ftype == 1:  # Sub
            for i in range(bpp, stride):
                cur[i] = (cur[i] + cur[i - bpp]) & 0xFF
        elif ftype == 2:  # Up
            for i in range(stride):
                cur[i] = (cur[i] + prev[i]) & 0xFF
        elif ftype == 3:  # Average
            for i in range(stride):
                left = cur[i - bpp] if i >= bpp else 0
                cur[i] = (cur[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif ftype == 4:  # Paeth
            for i in range(stride):
                a = cur[i - bpp] if i >= bpp else 0
                b = prev[i]
                c = prev[i - bpp] if i >= bpp else 0
                cur[i] = (cur[i] + _paeth(a, b, c)) & 0xFF
        elif ftype != 0:
            raise ValueError(f"Unknown PNG filter type {ftype}")

        if bpp == 4:
            rows.append(cur)
        else:
            rgba = bytearray(width * 4)
            for px in range(width):
                rgba[px * 4 : px * 4 + 3] = cur[px * 3 : px * 3 + 3]
                rgba[px * 4 + 3] = 255
            rows.append(rgba)
        prev = cur
    return width, height, rows


def validate_png_bytes(data: bytes) -> tuple[int, int, int, int]:
    """
    Validate PNG magic header, all chunk CRCs, IHDR metadata, and IDAT zlib
    decompression length. Returns (width, height, bit_depth, color_type).
    """
    if len(data) < 33 or data[:8] != PNG_MAGIC:
        raise ValueError("Invalid PNG magic header")
    pos = 8
    width = height = bit_depth = color_type = -1
    idat_parts: list[bytes] = []
    seen_iend = False
    while pos + 12 <= len(data):
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        ctype = data[pos + 4 : pos + 8]
        chunk_data = data[pos + 8 : pos + 8 + length]
        expected_crc = struct.unpack(">I", data[pos + 8 + length : pos + 12 + length])[0]
        actual_crc = zlib.crc32(chunk_data, zlib.crc32(ctype)) & 0xFFFFFFFF
        if actual_crc != expected_crc:
            raise ValueError(f"PNG CRC mismatch in chunk {ctype!r}")
        if ctype == b"IHDR":
            width, height, bit_depth, color_type, comp, filt, interlace = struct.unpack(
                ">IIBBBBB", chunk_data
            )
            if comp != 0 or filt != 0 or interlace != 0:
                raise ValueError("Unsupported PNG IHDR flags")
        elif ctype == b"IDAT":
            idat_parts.append(chunk_data)
        elif ctype == b"IEND":
            seen_iend = True
            break
        pos += 12 + length

    if not seen_iend or width <= 0 or height <= 0:
        raise ValueError("Incomplete PNG stream (missing IHDR or IEND)")

    bpp = 4 if color_type == 6 else 3
    decompressed = zlib.decompress(b"".join(idat_parts))
    expected_len = height * (1 + width * bpp)
    if len(decompressed) != expected_len:
        raise ValueError(f"Unexpected decompressed PNG size {len(decompressed)} != {expected_len}")
    return width, height, bit_depth, color_type


def lonlat_to_tile(lon: float, lat: float, z: int) -> tuple[int, int]:
    n = 1 << z
    x = int(math.floor((lon + 180.0) / 360.0 * n))
    lat_rad = math.radians(lat)
    y = int(math.floor((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n))
    return max(0, min(n - 1, x)), max(0, min(n - 1, y))


def expected_tiles_for_bounds(bounds: list[float], zooms: tuple[int, ...]) -> list[tuple[int, int, int]]:
    west, south, east, north = bounds
    tiles: list[tuple[int, int, int]] = []
    for z in zooms:
        x_min, y_min = lonlat_to_tile(west, north, z)
        x_max, y_max = lonlat_to_tile(east, south, z)
        for x in range(x_min, x_max + 1):
            for y in range(y_min, y_max + 1):
                tiles.append((z, x, y))
    return tiles


def _lerp_color(
    c1: tuple[int, int, int], c2: tuple[int, int, int], t: float
) -> tuple[int, int, int]:
    t = max(0.0, min(1.0, t))
    return (
        int(round(c1[0] + (c2[0] - c1[0]) * t)),
        int(round(c1[1] + (c2[1] - c1[1]) * t)),
        int(round(c1[2] + (c2[2] - c1[2]) * t)),
    )


def hypsometric_slope_rgba(
    elev_m: float, slope_pct: float, hillshade: float, edge_alpha: float
) -> tuple[int, int, int, int]:
    if elev_m <= 1.0 or edge_alpha <= 0.01:
        return (0, 0, 0, 0)

    stops: list[tuple[float, tuple[int, int, int]]] = [
        (0.0, (42, 157, 143)),     # coastal lowland teal-emerald
        (350.0, (116, 179, 126)),  # foothills sage
        (900.0, (226, 194, 107)),  # Anatolian plateau warm ochre
        (1500.0, (236, 142, 82)),  # uplands amber
        (2200.0, (206, 86, 68)),   # high ridges terracotta-crimson
        (3200.0, (226, 214, 232)), # alpine peaks pale lavender-snow
    ]

    rgb = stops[-1][1]
    for i in range(len(stops) - 1):
        e0, c0 = stops[i]
        e1, c1 = stops[i + 1]
        if elev_m <= e1:
            t = (elev_m - e0) / max(1.0, e1 - e0)
            rgb = _lerp_color(c0, c1, t)
            break

    shade = 0.78 + 0.34 * max(0.0, min(1.0, hillshade))
    r = max(0, min(255, int(round(rgb[0] * shade))))
    g = max(0, min(255, int(round(rgb[1] * shade))))
    b = max(0, min(255, int(round(rgb[2] * shade))))

    slope_boost = min(1.0, slope_pct / 14.0)
    base_alpha = 112.0 + 78.0 * slope_boost
    alpha = max(0, min(215, int(round(base_alpha * edge_alpha))))
    return (r, g, b, alpha)


def thermal_lst_rgba(temp_c: float, edge_alpha: float) -> tuple[int, int, int, int]:
    """Map Sentinel-3 SLSTR daytime LST (°C) to a CVD-aware thermal ramp with soft alpha."""
    if edge_alpha <= 0.01:
        return (0, 0, 0, 0)

    stops: list[tuple[float, tuple[int, int, int]]] = [
        (-10.0, (49, 54, 149)),    # freezing highland indigo
        (0.0, (69, 117, 180)),     # cold steel-blue
        (7.0, (116, 173, 209)),    # cool sky-teal
        (14.0, (254, 224, 144)),   # mild warm gold
        (22.0, (244, 109, 67)),    # warm amber-orange
        (35.0, (165, 0, 38)),      # hot crimson
    ]

    rgb = stops[-1][1]
    if temp_c <= stops[0][0]:
        rgb = stops[0][1]
    else:
        for i in range(len(stops) - 1):
            t0, c0 = stops[i]
            t1, c1 = stops[i + 1]
            if temp_c <= t1:
                rgb = _lerp_color(c0, c1, (temp_c - t0) / max(1e-6, t1 - t0))
                break

    alpha = max(0, min(190, int(round(168.0 * edge_alpha))))
    return (rgb[0], rgb[1], rgb[2], alpha)


def build_dem_slope_grid(cache: DiskCache, step_deg: float = 0.5) -> dict[str, Any]:
    """
    Sample real Copernicus DEM elevations on a regular ~0.5° grid covering
    Türkiye + margin for clean finite-difference slope & bilinear interpolation.
    """
    lon_min = 25.0
    lon_max = 45.0
    lat_min = 35.5
    lat_max = 42.5

    n_lon = int(round((lon_max - lon_min) / step_deg)) + 1
    n_lat = int(round((lat_max - lat_min) / step_deg)) + 1

    lons = [round(lon_min + i * step_deg, 5) for i in range(n_lon)]
    lats = [round(lat_min + j * step_deg, 5) for j in range(n_lat)]

    coords: list[tuple[float, float]] = []
    for lat in lats:
        for lon in lons:
            coords.append((lat, lon))

    print(f"[tiles] Fetching {len(coords)} real Copernicus DEM grid samples ({n_lon}x{n_lat}, {step_deg}°)...")
    elev_flat = fetch_elevations_batched(coords, cache)

    elev_grid: list[list[float]] = []
    for j in range(n_lat):
        elev_grid.append(elev_flat[j * n_lon : (j + 1) * n_lon])

    slope_grid: list[list[float]] = [[0.0] * n_lon for _ in range(n_lat)]
    shade_grid: list[list[float]] = [[0.5] * n_lon for _ in range(n_lat)]
    land_grid: list[list[float]] = [
        [1.0 if elev_grid[j][i] > 1.0 else 0.0 for i in range(n_lon)]
        for j in range(n_lat)
    ]

    lx, ly, lz = -0.5, 0.5, 0.7071

    for j in range(n_lat):
        lat = lats[j]
        cos_lat = max(0.2, math.cos(math.radians(lat)))
        dy_m = 2.0 * step_deg * 111320.0
        dx_m = 2.0 * step_deg * 111320.0 * cos_lat
        j_s = max(0, j - 1)
        j_n = min(n_lat - 1, j + 1)
        for i in range(n_lon):
            i_w = max(0, i - 1)
            i_e = min(n_lon - 1, i + 1)
            dz_dx = (elev_grid[j][i_e] - elev_grid[j][i_w]) / (dx_m if (i_e - i_w) == 2 else dx_m * 0.5)
            dz_dy = (elev_grid[j_n][i] - elev_grid[j_s][i]) / (dy_m if (j_n - j_s) == 2 else dy_m * 0.5)
            slope_grid[j][i] = math.hypot(dz_dx, dz_dy) * 100.0
            nx = -dz_dx * 8.0
            ny = -dz_dy * 8.0
            nz = 1.0
            norm = math.sqrt(nx * nx + ny * ny + nz * nz)
            dot = (nx * lx + ny * ly + nz * lz) / norm
            shade_grid[j][i] = max(0.0, min(1.0, dot))

    return {
        "lon_min": lon_min,
        "lat_min": lat_min,
        "step": step_deg,
        "n_lon": n_lon,
        "n_lat": n_lat,
        "elev": elev_grid,
        "slope": slope_grid,
        "shade": shade_grid,
        "land": land_grid,
    }


def _bilerp(grid: list[list[float]], gx: float, gy: float, n_lon: int, n_lat: int) -> float:
    i0 = max(0, min(n_lon - 2, int(math.floor(gx))))
    j0 = max(0, min(n_lat - 2, int(math.floor(gy))))
    fx = max(0.0, min(1.0, gx - i0))
    fy = max(0.0, min(1.0, gy - j0))
    v00 = grid[j0][i0]
    v10 = grid[j0][i0 + 1]
    v01 = grid[j0 + 1][i0]
    v11 = grid[j0 + 1][i0 + 1]
    top = v00 + (v10 - v00) * fx
    bot = v01 + (v11 - v01) * fx
    return top + (bot - top) * fy


def render_dem_slope_tiles(grid: dict[str, Any], tiles_root: Path) -> tuple[int, int]:
    west, south, east, north = TR_BOUNDS
    feather_deg = 0.25
    lon_min = grid["lon_min"]
    lat_min = grid["lat_min"]
    step = grid["step"]
    n_lon = grid["n_lon"]
    n_lat = grid["n_lat"]
    elev_g = grid["elev"]
    slope_g = grid["slope"]
    shade_g = grid["shade"]
    land_g = grid["land"]

    tile_specs = expected_tiles_for_bounds(TR_BOUNDS, TILE_ZOOMS)
    total_bytes = 0

    for z, x, y in tile_specs:
        n = float(1 << z)
        col_lons = [(x + (px + 0.5) / 256.0) / n * 360.0 - 180.0 for px in range(256)]
        row_lats = [
            math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * (y + (py + 0.5) / 256.0) / n))))
            for py in range(256)
        ]

        rows: list[bytearray] = []
        for py in range(256):
            lat = row_lats[py]
            row = bytearray(256 * 4)
            if lat < south or lat > north:
                rows.append(row)
                continue

            lat_edge = min(1.0, min(lat - south, north - lat) / feather_deg)
            gy = (lat - lat_min) / step

            for px in range(256):
                lon = col_lons[px]
                if lon < west or lon > east:
                    continue
                lon_edge = min(1.0, min(lon - west, east - lon) / feather_deg)
                edge_alpha = min(lat_edge, lon_edge)
                gx = (lon - lon_min) / step

                land_frac = _bilerp(land_g, gx, gy, n_lon, n_lat)
                if land_frac <= 0.22:
                    continue
                lt = max(0.0, min(1.0, (land_frac - 0.22) / 0.50))
                coast_alpha = lt * lt * (3.0 - 2.0 * lt)

                elev = _bilerp(elev_g, gx, gy, n_lon, n_lat)
                if elev <= 1.0:
                    continue
                slope = _bilerp(slope_g, gx, gy, n_lon, n_lat)
                shade = _bilerp(shade_g, gx, gy, n_lon, n_lat)
                r, g, b, a = hypsometric_slope_rgba(elev, slope, shade, edge_alpha * coast_alpha)
                if a > 0:
                    off = px * 4
                    row[off] = r
                    row[off + 1] = g
                    row[off + 2] = b
                    row[off + 3] = a
            rows.append(row)

        png_bytes = encode_rgba_png(256, 256, rows)
        tile_path = tiles_root / str(z) / str(x) / f"{y}.png"
        tile_path.parent.mkdir(parents=True, exist_ok=True)
        tile_path.write_bytes(png_bytes)
        total_bytes += len(png_bytes)

    return len(tile_specs), total_bytes


def render_sentinel3_lst_tiles(
    lst_grid: dict[str, Any], dem_grid: dict[str, Any], tiles_root: Path
) -> tuple[int, int]:
    """
    Slice real 2 km CDSE Sentinel-3 SLSTR daytime LST composite into 256×256
    transparent RGBA PNG tiles (z=4,5,6) masked smoothly to Türkiye land.
    """
    west, south, east, north = TR_BOUNDS
    feather_deg = 0.25
    rw = lst_grid["width"]
    rh = lst_grid["height"]
    lst_c = lst_grid["lst_c"]

    lon_min = dem_grid["lon_min"]
    lat_min = dem_grid["lat_min"]
    step = dem_grid["step"]
    n_lon = dem_grid["n_lon"]
    n_lat = dem_grid["n_lat"]
    land_g = dem_grid["land"]

    tile_specs = expected_tiles_for_bounds(TR_BOUNDS, TILE_ZOOMS)
    total_bytes = 0

    for z, x, y in tile_specs:
        n = float(1 << z)
        col_lons = [(x + (px + 0.5) / 256.0) / n * 360.0 - 180.0 for px in range(256)]
        row_lats = [
            math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * (y + (py + 0.5) / 256.0) / n))))
            for py in range(256)
        ]

        rows: list[bytearray] = []
        for py in range(256):
            lat = row_lats[py]
            row = bytearray(256 * 4)
            if lat < south or lat > north:
                rows.append(row)
                continue

            lat_edge = min(1.0, min(lat - south, north - lat) / feather_deg)
            gy_dem = (lat - lat_min) / step
            sr = max(0, min(rh - 1, int((north - lat) / (north - south) * rh)))
            src_row = lst_c[sr]

            for px in range(256):
                lon = col_lons[px]
                if lon < west or lon > east:
                    continue
                lon_edge = min(1.0, min(lon - west, east - lon) / feather_deg)
                edge_alpha = min(lat_edge, lon_edge)

                gx_dem = (lon - lon_min) / step
                land_frac = _bilerp(land_g, gx_dem, gy_dem, n_lon, n_lat)
                if land_frac <= 0.22:
                    continue
                lt = max(0.0, min(1.0, (land_frac - 0.22) / 0.50))
                coast_alpha = lt * lt * (3.0 - 2.0 * lt)

                sc = max(0, min(rw - 1, int((lon - west) / (east - west) * rw)))
                temp_c = src_row[sc]
                if temp_c is None:
                    continue
                r, g, b, a = thermal_lst_rgba(temp_c, edge_alpha * coast_alpha)
                if a > 0:
                    off = px * 4
                    row[off] = r
                    row[off + 1] = g
                    row[off + 2] = b
                    row[off + 3] = a
            rows.append(row)

        png_bytes = encode_rgba_png(256, 256, rows)
        tile_path = tiles_root / str(z) / str(x) / f"{y}.png"
        tile_path.parent.mkdir(parents=True, exist_ok=True)
        tile_path.write_bytes(png_bytes)
        total_bytes += len(png_bytes)

    return len(tile_specs), total_bytes


# ---------------------------------------------------------------------------
# 6. Admin Index Loader & Main Build Orchestration
# ---------------------------------------------------------------------------


def load_turkey_units(admin_index_path: Path) -> list[dict[str, Any]]:
    with admin_index_path.open("r", encoding="utf-8") as fh:
        index_data = json.load(fh)

    provinces: list[dict[str, Any]] = []
    districts_by_id: dict[str, dict[str, Any]] = {}

    for entry in index_data:
        if entry.get("iso2") != "TR":
            continue
        lvl = entry.get("level")
        rep = entry.get("repPoint")
        if not isinstance(rep, list) or len(rep) != 2:
            continue
        unit = {
            "unitId": str(entry["unitId"]),
            "name": str(entry.get("name") or entry["unitId"]),
            "level": int(lvl),
            "lon": float(rep[0]),
            "lat": float(rep[1]),
        }
        if lvl == 1:
            provinces.append(unit)
        elif lvl == 2:
            districts_by_id[unit["unitId"]] = unit

    provinces.sort(key=lambda u: u["unitId"])
    if len(provinces) != 81:
        raise RuntimeError(f"Expected 81 TR provinces in {admin_index_path}, found {len(provinces)}")

    selected = list(provinces)
    for did in KEY_DISTRICT_IDS:
        if did in districts_by_id:
            selected.append(districts_by_id[did])
        else:
            print(f"  [warn] Curated district {did} not found in admin-index.json", file=sys.stderr)
    return selected


def build_artifacts(
    admin_index_path: Path,
    out_dir: Path,
    cache_dir: Path,
    *,
    no_cache: bool = False,
    osm_pbf_path: Path | None = None,
) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    cache = DiskCache(cache_dir, disabled=no_cache)
    generated_at = utc_now_iso()

    # Step 1: Load 81 Türkiye provinces + curated urban districts
    units = load_turkey_units(admin_index_path)
    units_by_id = {u["unitId"]: u for u in units}
    print(f"[units] Loaded {len(units)} Türkiye units (81 provinces + {len(units) - 81} key districts).")

    # Step 2: Real Copernicus DEM elevation & 5-point stencil slope
    print("[dem] Querying Open-Meteo Elevation API (5-point ±0.01° cardinal stencils)...")
    elev_slope = compute_unit_elevation_and_slope(units, cache)
    print(f"[dem] Computed real elevation & slope for {len(elev_slope)} units.")

    # Step 3: Keyless ESA WorldCover 2021 10m (AWS Open Data Public S3 COG)
    print(f"[worldcover] Sampling keyless ESA WorldCover 2021 10m AWS S3 COGs for {len(units)} units...")
    wc_map = fetch_worldcover_for_units(units, cache)
    wc_populated = sum(1 for imp, grn in wc_map.values() if imp is not None and grn is not None)
    wc_available = wc_populated >= 81
    print(f"[worldcover] Computed real imperviousFraction & greenFraction for {wc_populated}/{len(units)} units.")

    # Step 4: Real OSM proximity & cooling/shelter POIs
    osm_prox: dict[str, tuple[int | None, int | None]] = {}
    poi_items: list[dict[str, Any]] = []

    if osm_pbf_path is not None:
        print(f"[osm] Extracting full-country proximity & POIs from Geofabrik PBF: {osm_pbf_path}...")
        osm_prox, poi_items = extract_osm_from_geofabrik_pbf(osm_pbf_path, units_by_id)
    else:
        print(f"[osm] Fetching waterway & major-road proximity for {len(MAJOR_URBAN_PROXIMITY_UNIT_IDS)} urban centers...")
        for uid in MAJOR_URBAN_PROXIMITY_UNIT_IDS:
            u = units_by_id.get(uid)
            if u is None:
                continue
            d_water, d_road = fetch_osm_proximity_for_unit(u["lat"], u["lon"], cache)
            osm_prox[uid] = (d_water, d_road)

        print(f"[osm] Fetching real cooling/clean-air/shelter POIs for {len(POI_CITY_HUBS)} Turkish cities...")
        seen_poi_ids: set[str] = set()
        for hub in POI_CITY_HUBS:
            city_pois = fetch_pois_for_city(hub, cache)
            for item in city_pois:
                if item["id"] not in seen_poi_ids:
                    seen_poi_ids.add(item["id"])
                    poi_items.append(item)

    print(f"[osm] Proximity computed for {len(osm_prox)} urban units; collected {len(poi_items)} real OSM POIs.")

    # Step 5: Live Copernicus Data Space Ecosystem (CDSE) Sentinel-3 SLSTR LST
    cdse_id = os.environ.get("CDSE_CLIENT_ID", "").strip()
    cdse_secret = os.environ.get("CDSE_CLIENT_SECRET", "").strip()
    lst_map: dict[str, float | None] = {}
    lst_raster_grid: dict[str, Any] | None = None
    cdse_note: str | None = None

    if cdse_id and cdse_secret:
        print("[cdse] CDSE credentials detected in local environment; fetching live Sentinel-3 SLSTR LST...")
        lst_map, lst_raster_grid, cdse_note = fetch_cdse_slstr_lst(units, cdse_id, cdse_secret, cache)
    else:
        cdse_note = "Configure CDSE_CLIENT_ID and CDSE_CLIENT_SECRET to generate Sentinel-3 LST composites"
        print("[cdse] CDSE credentials not configured -> leaving lstAnomalyC null and sentinel3_lst unavailable.")

    lst_populated = sum(1 for v in lst_map.values() if v is not None)
    cdse_lst_available = lst_populated > 0

    # Step 6: Write context_tr.json
    context_units: dict[str, dict[str, Any]] = {}
    for u in units:
        uid = u["unitId"]
        elev_m, slope_pct = elev_slope[uid]
        d_water, d_road = osm_prox.get(uid, (None, None))
        lst_anom = lst_map.get(uid)
        imp_frac, grn_frac = wc_map.get(uid, (None, None))
        context_units[uid] = {
            "lat": round(u["lat"], 4),
            "lon": round(u["lon"], 4),
            "elevationM": elev_m,
            "slopePct": slope_pct,
            "lstAnomalyC": lst_anom,
            "imperviousFraction": imp_frac,
            "greenFraction": grn_frac,
            "distanceToWaterM": d_water,
            "distanceToMajorRoadM": d_road,
        }

    context_doc = {
        "generatedAt": generated_at,
        "bounds": TR_BOUNDS,
        "units": context_units,
    }
    context_path = out_dir / "context_tr.json"
    with context_path.open("w", encoding="utf-8") as fh:
        json.dump(context_doc, fh, ensure_ascii=False, indent=2)
    print(f"[write] Wrote {context_path} ({len(context_units)} units; lst={lst_populated}, wc={wc_populated}).")

    # Step 7: Write pois_tr.json
    pois_doc = {
        "generatedAt": generated_at,
        "source": "OpenStreetMap contributors (ODbL)",
        "items": poi_items,
    }
    pois_path = out_dir / "pois_tr.json"
    with pois_path.open("w", encoding="utf-8") as fh:
        json.dump(pois_doc, fh, ensure_ascii=False, indent=2)
    print(f"[write] Wrote {pois_path} ({len(poi_items)} items).")

    # Step 8: Generate real MapLibre RGBA PNG raster tiles (z=4, 5, 6)
    dem_grid = build_dem_slope_grid(cache, step_deg=0.5)
    tiles_root = out_dir / "tiles" / "dem_slope"
    tile_count, total_tile_bytes = render_dem_slope_tiles(dem_grid, tiles_root)
    print(
        f"[tiles] Rendered {tile_count} dem_slope RGBA PNG tiles in {tiles_root} "
        f"({total_tile_bytes / 1024.0:.1f} KB total)."
    )

    lst_tiles_rendered = False
    if lst_raster_grid is not None:
        lst_tiles_root = out_dir / "tiles" / "sentinel3_lst"
        lst_t_count, lst_t_bytes = render_sentinel3_lst_tiles(lst_raster_grid, dem_grid, lst_tiles_root)
        lst_tiles_rendered = True
        print(
            f"[tiles] Rendered {lst_t_count} sentinel3_lst RGBA PNG tiles in {lst_tiles_root} "
            f"({lst_t_bytes / 1024.0:.1f} KB total)."
        )

    # Step 9: Write manifest.json
    osm_available = len(poi_items) > 0 and any(
        w is not None or r is not None for w, r in osm_prox.values()
    )

    sentinel3_layer: dict[str, Any] = {
        "id": "sentinel3_lst",
        "name": "Sentinel-3 SLSTR Land Surface Temp",
        "availability": "available" if cdse_lst_available else "unavailable",
        "coverage": "TR",
        "generatedAt": generated_at if cdse_lst_available else None,
        "source": (
            "Copernicus Data Space Ecosystem (Sentinel-3 SLSTR 14-day Clear-Sky Composite)"
            if cdse_lst_available
            else "Copernicus Data Space Ecosystem"
        ),
    }
    if cdse_lst_available and lst_tiles_rendered:
        sentinel3_layer.update(
            {
                "tileTemplate": "/api/v1/tiles/raster/sentinel3_lst/{z}/{x}/{y}.png",
                "minZoom": min(TILE_ZOOMS),
                "maxZoom": max(TILE_ZOOMS),
                "bounds": TR_BOUNDS,
            }
        )
    elif not cdse_lst_available:
        sentinel3_layer["note"] = (
            cdse_note
            or "Configure CDSE_CLIENT_ID and CDSE_CLIENT_SECRET to generate Sentinel-3 LST composites"
        )

    worldcover_layer: dict[str, Any] = {
        "id": "worldcover",
        "name": "ESA WorldCover Impervious & Green Fraction",
        "availability": "available" if wc_available else "unavailable",
        "coverage": "TR",
        "generatedAt": generated_at if wc_available else None,
        "source": "ESA WorldCover 2021 v200 (10m AWS Open Data COG, CC BY 4.0)",
    }
    if not wc_available:
        worldcover_layer["note"] = "ESA WorldCover AWS Open Data COG sampling unavailable"

    layers: list[dict[str, Any]] = [
        {
            "id": "dem_slope",
            "name": "Copernicus DEM Elevation & Slope",
            "availability": "available",
            "coverage": "TR",
            "generatedAt": generated_at,
            "source": "Copernicus DEM GLO-30/90 via Open-Meteo Elevation",
            "tileTemplate": "/api/v1/tiles/raster/dem_slope/{z}/{x}/{y}.png",
            "minZoom": min(TILE_ZOOMS),
            "maxZoom": max(TILE_ZOOMS),
            "bounds": TR_BOUNDS,
        },
        {
            "id": "osm_context",
            "name": "OSM Cooling, Shelter & Infrastructure",
            "availability": "available" if osm_available else "unavailable",
            "coverage": "TR",
            "generatedAt": generated_at if osm_available else None,
            "source": "OpenStreetMap contributors (ODbL)",
        },
        worldcover_layer,
        sentinel3_layer,
        {
            "id": "nasa_gibs_lst",
            "name": "NASA GIBS MODIS Daytime LST",
            "availability": "available",
            "coverage": "global",
            "generatedAt": utc_yesterday_iso(),
            "source": "NASA GIBS / MODIS Terra Land Surface Temperature (Public Domain)",
            "tileTemplate": NASA_GIBS_LST_TILE_TEMPLATE,
            "minZoom": 1,
            "maxZoom": 7,
        },
    ]

    manifest_doc = {
        "generatedAt": generated_at,
        "coverage": "TR",
        "bounds": TR_BOUNDS,
        "layers": layers,
    }
    manifest_path = out_dir / "manifest.json"
    with manifest_path.open("w", encoding="utf-8") as fh:
        json.dump(manifest_doc, fh, ensure_ascii=False, indent=2)
    print(f"[write] Wrote {manifest_path}.")


# ---------------------------------------------------------------------------
# 7. Verification Mode (--verify)
# ---------------------------------------------------------------------------


def _verify_tile_folder(tiles_root: Path, label: str, failures: list[str]) -> tuple[int, int, int]:
    expected_tiles = expected_tiles_for_bounds(TR_BOUNDS, TILE_ZOOMS)
    total_bytes = 0
    valid_tiles = 0
    for z, x, y in expected_tiles:
        tpath = tiles_root / str(z) / str(x) / f"{y}.png"
        if not tpath.exists():
            failures.append(f"[{label}] Missing raster tile: {tpath}")
            continue
        raw = tpath.read_bytes()
        total_bytes += len(raw)
        try:
            w, h, bd, ct = validate_png_bytes(raw)
            if (w, h, bd, ct) != (256, 256, 8, 6):
                failures.append(f"[{label}] Tile {tpath} expected 256x256 8-bit RGBA, got {(w, h, bd, ct)}")
            else:
                valid_tiles += 1
        except Exception as exc:
            failures.append(f"[{label}] Tile {tpath} failed PNG validation: {exc}")

    if total_bytes > MAX_TILE_FOLDER_BYTES:
        failures.append(
            f"[{label}] Tile folder size {total_bytes} bytes exceeds 500 KB budget ({MAX_TILE_FOLDER_BYTES})"
        )
    return valid_tiles, len(expected_tiles), total_bytes


def verify_artifacts(admin_index_path: Path, out_dir: Path) -> None:
    failures: list[str] = []

    manifest_path = out_dir / "manifest.json"
    context_path = out_dir / "context_tr.json"
    pois_path = out_dir / "pois_tr.json"

    for p in (manifest_path, context_path, pois_path):
        if not p.exists():
            failures.append(f"Missing required artifact: {p}")
    if failures:
        raise SystemExit("VERIFY FAILED:\n  - " + "\n  - ".join(failures))

    # 1. Validate manifest.json
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("coverage") != "TR":
        failures.append(f"manifest.coverage expected 'TR', got {manifest.get('coverage')!r}")
    if manifest.get("bounds") != TR_BOUNDS:
        failures.append(f"manifest.bounds mismatch: {manifest.get('bounds')}")
    if not isinstance(manifest.get("generatedAt"), str) or not manifest["generatedAt"].endswith("Z"):
        failures.append(f"manifest.generatedAt invalid: {manifest.get('generatedAt')!r}")

    layers_by_id = {layer.get("id"): layer for layer in manifest.get("layers", [])}
    for req_layer in ("dem_slope", "osm_context", "worldcover", "sentinel3_lst", "nasa_gibs_lst"):
        if req_layer not in layers_by_id:
            failures.append(f"manifest missing layer '{req_layer}'")
    for must_avail in ("dem_slope", "osm_context", "worldcover", "nasa_gibs_lst"):
        if layers_by_id.get(must_avail, {}).get("availability") != "available":
            failures.append(f"manifest layer '{must_avail}' must have availability='available'")

    gibs_layer = layers_by_id.get("nasa_gibs_lst", {})
    if gibs_layer.get("coverage") != "global":
        failures.append(f"nasa_gibs_lst expected coverage='global', got {gibs_layer.get('coverage')!r}")
    if "gibs.earthdata.nasa.gov" not in str(gibs_layer.get("tileTemplate", "")):
        failures.append("nasa_gibs_lst missing valid NASA GIBS tileTemplate")

    # 2. Validate context_tr.json — all 81 provinces with real DEM + WorldCover
    with admin_index_path.open("r", encoding="utf-8") as fh:
        admin_index = json.load(fh)
    expected_provinces = sorted(
        e["unitId"] for e in admin_index if e.get("iso2") == "TR" and e.get("level") == 1
    )
    if len(expected_provinces) != 81:
        failures.append(f"admin-index.json expected 81 TR provinces, got {len(expected_provinces)}")

    context = json.loads(context_path.read_text(encoding="utf-8"))
    units = context.get("units", {})
    if not isinstance(context.get("generatedAt"), str):
        failures.append("context_tr.json missing generatedAt")

    missing_provs = [pid for pid in expected_provinces if pid not in units]
    if missing_provs:
        failures.append(f"context_tr.json missing {len(missing_provs)} provinces: {missing_provs[:5]}")

    bad_dem = []
    bad_wc = []
    non_null_water = 0
    non_null_road = 0
    non_null_lst = 0
    non_null_wc = 0
    for uid, rec in units.items():
        elev = rec.get("elevationM")
        slope = rec.get("slopePct")
        if not isinstance(elev, (int, float)) or not math.isfinite(elev) or elev < -100 or elev > 5500:
            bad_dem.append(f"{uid}:elevationM={elev}")
        if not isinstance(slope, (int, float)) or not math.isfinite(slope) or slope < 0 or slope > 150:
            bad_dem.append(f"{uid}:slopePct={slope}")
        imp = rec.get("imperviousFraction")
        grn = rec.get("greenFraction")
        if imp is not None or grn is not None:
            if not isinstance(imp, (int, float)) or not (0.0 <= imp <= 1.0):
                bad_wc.append(f"{uid}:imperviousFraction={imp}")
            if not isinstance(grn, (int, float)) or not (0.0 <= grn <= 1.0):
                bad_wc.append(f"{uid}:greenFraction={grn}")
            if isinstance(imp, (int, float)) and isinstance(grn, (int, float)):
                non_null_wc += 1
        if rec.get("distanceToWaterM") is not None:
            non_null_water += 1
        if rec.get("distanceToMajorRoadM") is not None:
            non_null_road += 1
        if rec.get("lstAnomalyC") is not None:
            if not isinstance(rec["lstAnomalyC"], (int, float)) or not math.isfinite(rec["lstAnomalyC"]):
                failures.append(f"Invalid lstAnomalyC on {uid}: {rec['lstAnomalyC']!r}")
            else:
                non_null_lst += 1

    if bad_dem:
        failures.append(f"Invalid elevationM/slopePct entries: {bad_dem[:5]}")
    if bad_wc:
        failures.append(f"Invalid WorldCover entries: {bad_wc[:5]}")
    if non_null_wc < 81:
        failures.append(f"Expected >=81 units with real WorldCover fractions, got {non_null_wc}")
    for urban_uid in ("TR:06", "TR:34"):
        imp_u = units.get(urban_uid, {}).get("imperviousFraction")
        if not isinstance(imp_u, (int, float)) or imp_u <= 0.15:
            failures.append(f"Expected urban built-up imperviousFraction > 0.15 for {urban_uid}, got {imp_u!r}")
    if "TR:06:cankaya" not in units:
        failures.append("context_tr.json missing key district TR:06:cankaya")
    if non_null_water < 10 or non_null_road < 10:
        failures.append(
            f"Too few OSM proximity values (water={non_null_water}, road={non_null_road}); expected >=10 urban centers"
        )

    s3_layer = layers_by_id.get("sentinel3_lst", {})
    if s3_layer.get("availability") == "available":
        if non_null_lst == 0:
            failures.append("sentinel3_lst is 'available' but all lstAnomalyC values are null")
    else:
        if non_null_lst != 0:
            failures.append("sentinel3_lst is 'unavailable' but non-null lstAnomalyC values exist")

    # 3. Validate pois_tr.json
    pois = json.loads(pois_path.read_text(encoding="utf-8"))
    items = pois.get("items", [])
    if not isinstance(pois.get("generatedAt"), str):
        failures.append("pois_tr.json missing generatedAt")
    if not isinstance(items, list) or len(items) < 30:
        failures.append(f"pois_tr.json expected >=30 real POIs, got {len(items) if isinstance(items, list) else 'invalid'}")

    cities_seen_norm: set[str] = set()
    cats_seen: set[str] = set()
    for item in items:
        cat = item.get("category")
        if cat not in VALID_POI_CATEGORIES:
            failures.append(f"Invalid POI category: {cat!r}")
            break
        cats_seen.add(cat)
        if not item.get("name") or not isinstance(item.get("lat"), (int, float)) or not isinstance(item.get("lon"), (int, float)):
            failures.append(f"Malformed POI item: {item}")
            break
        cities_seen_norm.add(normalize_tr_ascii(str(item.get("city", ""))))

    for token in REQUIRED_POI_CITY_TOKENS:
        if not any(token in c for c in cities_seen_norm):
            failures.append(f"pois_tr.json missing required city matching '{token}' (seen: {sorted(cities_seen_norm)})")

    if not any("cankaya" in c or "ankara" in c for c in cities_seen_norm):
        failures.append("pois_tr.json missing Ankara/Çankaya POIs")

    # 4. Validate PNG raster tiles (dem_slope + sentinel3_lst when available)
    dem_valid, dem_exp, dem_bytes = _verify_tile_folder(out_dir / "tiles" / "dem_slope", "dem_slope", failures)
    lst_tile_summary = "sentinel3_lst=unavailable"
    if s3_layer.get("availability") == "available":
        if s3_layer.get("tileTemplate"):
            lst_v, lst_e, lst_b = _verify_tile_folder(
                out_dir / "tiles" / "sentinel3_lst", "sentinel3_lst", failures
            )
            lst_tile_summary = f"sentinel3_lst=available ({non_null_lst} units, {lst_v}/{lst_e} PNG tiles {lst_b / 1024.0:.1f} KB)"
        else:
            lst_tile_summary = f"sentinel3_lst=available ({non_null_lst} units)"

    if failures:
        raise SystemExit("VERIFY FAILED:\n  - " + "\n  - ".join(failures))

    print(
        f"VERIFY OK: {len(units)} units (81/81 provinces + {len(units) - 81} key districts), "
        f"WorldCover={non_null_wc}/{len(units)} (TR:06 imp={units['TR:06']['imperviousFraction']}, "
        f"TR:34 imp={units['TR:34']['imperviousFraction']}), "
        f"OSM proximity (water={non_null_water}, road={non_null_road}), "
        f"{len(items)} POIs across {len(cities_seen_norm)} city hubs ({len(cats_seen)}/7 categories), "
        f"dem_slope={dem_valid}/{dem_exp} PNG tiles ({dem_bytes / 1024.0:.1f} KB < 500 KB), "
        f"{lst_tile_summary}, nasa_gibs_lst=available (global)."
    )


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    repo_root = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(
        description="Aeolus M6 Offline Pipeline — Tier 1 Türkiye Slow Satellite & OSM Context Layers"
    )
    parser.add_argument(
        "--admin-index",
        type=Path,
        default=repo_root / "data" / "generated" / "boundaries" / "admin-index.json",
        help="Path to admin-index.json generated by M2 boundaries pipeline",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=repo_root / "data" / "generated" / "tier1-turkey",
        help="Output directory for generated Tier-1 Türkiye artifacts",
    )
    parser.add_argument(
        "--cache-dir",
        type=Path,
        default=Path(__file__).resolve().parent / ".cache",
        help="Local HTTP response cache directory for polite reruns",
    )
    parser.add_argument(
        "--osm-pbf",
        type=Path,
        default=None,
        help="Optional Geofabrik turkey-latest.osm.pbf path for full-country Docker batch extraction",
    )
    parser.add_argument(
        "--no-cache",
        action="store_true",
        help="Bypass local HTTP cache and re-fetch upstream APIs",
    )
    parser.add_argument(
        "--verify",
        action="store_true",
        help="Verify generated artifacts in --out-dir without rebuilding",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    repo_root = Path(__file__).resolve().parents[2]
    load_repo_dotenv(repo_root)
    args = parse_args(argv)
    if args.verify:
        verify_artifacts(args.admin_index, args.out_dir)
        return 0

    build_artifacts(
        args.admin_index,
        args.out_dir,
        args.cache_dir,
        no_cache=args.no_cache,
        osm_pbf_path=args.osm_pbf,
    )
    verify_artifacts(args.admin_index, args.out_dir)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
