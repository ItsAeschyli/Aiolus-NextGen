#!/usr/bin/env python3
"""
Aeolus M2 Offline Administrative Boundaries Pipeline
====================================================

Downloads authoritative open administrative boundary datasets:
  - Natural Earth 1:50m Admin-0 Countries (Public Domain)
  - Natural Earth 1:10m Populated Places (Public Domain)
  - geoBoundaries gbOpen (CC BY 4.0 / open licenses) for:
      * Tier 1: Türkiye ADM1 (81 provinces) & ADM2 (973 districts)
      * Tier 2: USA, DEU, FRA, GBR, ITA, ESP, GRC ADM1

Produces into data/generated/boundaries/:
  - adm0.pmtiles        (source-layer: adm0, z0-z5)
  - adm1.pmtiles        (source-layer: adm1, z0-z7)
  - adm2_tr.pmtiles     (source-layer: adm2, z3-z9)
  - admin-index.json    (AdminUnitRecord[] for all ADM0/ADM1/ADM2 units)
  - manifest.json       (Provenance, licenses, counts, file hashes)

Runs natively on Windows/macOS/Linux with Python 3.11+ stdlib + Node.js
(pack_pmtiles.mjs) and automatically uses tippecanoe when available (Docker).
"""

from __future__ import annotations

import argparse
import hashlib
import heapq
import json
import math
import os
import re
import shutil
import subprocess
import sys
import unicodedata
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent.parent
CACHE_DIR = SCRIPT_DIR / ".cache"
TMP_DIR = SCRIPT_DIR / "tmp"
DEFAULT_OUT_DIR = REPO_ROOT / "data" / "generated" / "boundaries"

USER_AGENT = "AeolusBoundariesPipeline/1.0 (+https://github.com/aiolus-anka)"

NE_ADM0_URL = (
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/"
    "geojson/ne_50m_admin_0_countries.geojson"
)
NE_POP_URL = (
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/"
    "geojson/ne_10m_populated_places_simple.geojson"
)
GB_API_TEMPLATE = "https://www.geoboundaries.org/api/current/gbOpen/{iso3}/{adm}/"

TIER2_COUNTRIES: list[tuple[str, str]] = [
    ("USA", "US"),
    ("DEU", "DE"),
    ("FRA", "FR"),
    ("GBR", "GB"),
    ("ITA", "IT"),
    ("ESP", "ES"),
    ("GRC", "GR"),
]
TIER2_ISO2_SET = {iso2 for _, iso2 in TIER2_COUNTRIES}

# Exclude US overseas territories from USA ADM1 (keep 50 states + DC)
US_TERRITORY_ISOS = {"US-PR", "US-AS", "US-VI", "US-GU", "US-MP"}
# Fix upstream geoBoundaries typo for South Dakota
ADM1_ISO_OVERRIDES = {
    ("US", "SU-SD"): "US:SD",
}

TURKISH_FOLD_MAP = str.maketrans(
    {
        "İ": "i",
        "I": "i",
        "ı": "i",
        "Ç": "c",
        "ç": "c",
        "Ğ": "g",
        "ğ": "g",
        "Ö": "o",
        "ö": "o",
        "Ş": "s",
        "ş": "s",
        "Ü": "u",
        "ü": "u",
        "Â": "a",
        "â": "a",
        "Î": "i",
        "î": "i",
        "Û": "u",
        "û": "u",
        "ß": "ss",
    }
)


def fold_turkish(text: str) -> str:
    """Fold Turkish and Latin diacritics to lowercase ASCII alphanumeric/spaces."""
    if not text:
        return ""
    s = text.translate(TURKISH_FOLD_MAP)
    s = unicodedata.normalize("NFKD", s)
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = s.lower()
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def to_slug(text: str) -> str:
    return fold_turkish(text).replace(" ", "-")


def localized_level_label(iso2: str, level: int) -> dict[str, str]:
    if level == 0:
        return {"tr": "Ülke", "en": "Country"}
    if iso2 == "TR":
        if level == 1:
            return {"tr": "İl", "en": "Province"}
        return {"tr": "İlçe", "en": "District"}
    if iso2 == "US" and level == 1:
        return {"tr": "Eyalet", "en": "State"}
    if level == 1:
        return {"tr": "Bölge / Eyalet", "en": "Province / Region"}
    return {"tr": "İlçe / Bölge", "en": "District"}


def download_file(url: str, filename: str, refresh: bool = False) -> Path:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    dest = CACHE_DIR / filename
    if dest.exists() and not refresh:
        return dest
    print(f"[download] {url} -> {dest.name}")
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=90) as resp:
        data = resp.read()
    dest.write_bytes(data)
    return dest


def fetch_geoboundaries(iso3: str, adm: str, refresh: bool = False) -> tuple[dict[str, Any], dict[str, Any]]:
    meta_url = GB_API_TEMPLATE.format(iso3=iso3, adm=adm)
    meta_path = download_file(meta_url, f"gb_{iso3}_{adm}_meta.json", refresh=refresh)
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    gj_url = meta.get("simplifiedGeometryGeoJSON") or meta["gjDownloadURL"]
    gj_path = download_file(gj_url, f"gb_{iso3}_{adm}_simplified.geojson", refresh=refresh)
    gj = json.loads(gj_path.read_text(encoding="utf-8"))
    return meta, gj


# ---------------------------------------------------------------------------
# Pure-Python Geometry Hygiene, Douglas-Peucker Simplification & Polylabel
# ---------------------------------------------------------------------------


def clamp_coord(pt: list[float], precision: int = 4) -> list[float]:
    lon = max(-180.0, min(180.0, float(pt[0])))
    lat = max(-85.05, min(85.05, float(pt[1])))
    return [round(lon, precision), round(lat, precision)]


def normalize_polygons(geom: dict[str, Any]) -> list[list[list[list[float]]]]:
    """Return geometry as list of polygons, each a list of rings (exterior + holes)."""
    if not geom:
        return []
    gtype = geom.get("type")
    coords = geom.get("coordinates") or []
    if gtype == "Polygon":
        return [coords]
    if gtype == "MultiPolygon":
        return coords
    return []


def ring_area_abs(ring: list[list[float]]) -> float:
    if len(ring) < 3:
        return 0.0
    area = 0.0
    for i in range(len(ring) - 1):
        x1, y1 = ring[i][0], ring[i][1]
        x2, y2 = ring[i + 1][0], ring[i + 1][1]
        area += x1 * y2 - x2 * y1
    return abs(area) * 0.5


def compute_bbox(polygons: list[list[list[list[float]]]]) -> list[float]:
    min_x, min_y = float("inf"), float("inf")
    max_x, max_y = float("-inf"), float("-inf")
    for poly in polygons:
        if not poly:
            continue
        for pt in poly[0]:
            x, y = pt[0], pt[1]
            if x < min_x:
                min_x = x
            if y < min_y:
                min_y = y
            if x > max_x:
                max_x = x
            if y > max_y:
                max_y = y
    min_x = max(-180.0, min(180.0, min_x))
    max_x = max(-180.0, min(180.0, max_x))
    min_y = max(-85.05, min(85.05, min_y))
    max_y = max(-85.05, min(85.05, max_y))
    return [round(min_x, 4), round(min_y, 4), round(max_x, 4), round(max_y, 4)]


def _sq_seg_dist(px: float, py: float, x1: float, y1: float, x2: float, y2: float) -> float:
    dx = x2 - x1
    dy = y2 - y1
    if dx != 0.0 or dy != 0.0:
        t = ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)
        if t > 1.0:
            x1, y1 = x2, y2
        elif t > 0.0:
            x1 += dx * t
            y1 += dy * t
    dx = px - x1
    dy = py - y1
    return dx * dx + dy * dy


def douglas_peucker(points: list[list[float]], tolerance: float) -> list[list[float]]:
    n = len(points)
    if n <= 3 or tolerance <= 0:
        return points
    sq_tol = tolerance * tolerance
    keep = bytearray(n)
    keep[0] = 1
    keep[n - 1] = 1
    stack = [(0, n - 1)]
    while stack:
        first, last = stack.pop()
        max_sq = 0.0
        index = first
        x1, y1 = points[first][0], points[first][1]
        x2, y2 = points[last][0], points[last][1]
        for i in range(first + 1, last):
            sq = _sq_seg_dist(points[i][0], points[i][1], x1, y1, x2, y2)
            if sq > max_sq:
                max_sq = sq
                index = i
        if max_sq > sq_tol:
            keep[index] = 1
            stack.append((first, index))
            stack.append((index, last))
    return [points[i] for i in range(n) if keep[i]]


def simplify_ring(ring: list[list[float]], tolerance: float, precision: int = 4) -> list[list[float]]:
    if len(ring) < 4:
        return []
    # Split closed ring at farthest point from start for clean DP simplification
    pts = ring[:-1] if ring[0] == ring[-1] else list(ring)
    if len(pts) < 3:
        return []
    x0, y0 = pts[0][0], pts[0][1]
    far_idx = 1
    far_d = -1.0
    for i in range(1, len(pts)):
        d = (pts[i][0] - x0) ** 2 + (pts[i][1] - y0) ** 2
        if d > far_d:
            far_d = d
            far_idx = i
    part1 = douglas_peucker(pts[: far_idx + 1], tolerance)
    part2 = douglas_peucker(pts[far_idx:] + [pts[0]], tolerance)
    merged = part1[:-1] + part2

    cleaned: list[list[float]] = []
    for pt in merged:
        c = clamp_coord(pt, precision)
        if not cleaned or cleaned[-1] != c:
            cleaned.append(c)
    if cleaned and cleaned[0] != cleaned[-1]:
        cleaned.append(cleaned[0])
    if len(cleaned) < 4:
        return []
    return cleaned


def simplify_polygons(
    polygons: list[list[list[list[float]]]],
    tolerance: float,
    min_ring_area: float,
    precision: int = 4,
) -> dict[str, Any]:
    """Simplify MultiPolygon while guaranteeing the largest polygon is preserved."""
    if not polygons:
        return {"type": "MultiPolygon", "coordinates": []}

    # Find index of largest polygon so we never drop it completely
    areas = [ring_area_abs(p[0]) if p else 0.0 for p in polygons]
    largest_idx = max(range(len(areas)), key=lambda i: areas[i])

    out_polys: list[list[list[list[float]]]] = []
    for idx, poly in enumerate(polygons):
        if not poly:
            continue
        area = areas[idx]
        if idx != largest_idx and area < min_ring_area:
            continue
        tol = tolerance if idx != largest_idx else min(tolerance, math.sqrt(max(area, 1e-10)) * 0.25)
        ext = simplify_ring(poly[0], tol, precision)
        if not ext and idx == largest_idx:
            ext = simplify_ring(poly[0], 0.0, precision)
        if not ext:
            continue
        rings = [ext]
        for hole in poly[1:]:
            if ring_area_abs(hole) < min_ring_area:
                continue
            sh = simplify_ring(hole, tolerance, precision)
            if sh:
                rings.append(sh)
        out_polys.append(rings)

    if len(out_polys) == 1:
        return {"type": "Polygon", "coordinates": out_polys[0]}
    return {"type": "MultiPolygon", "coordinates": out_polys}


def point_in_ring(x: float, y: float, ring: list[list[float]]) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / ((yj - yi) + 1e-30) + xi):
            inside = not inside
        j = i
    return inside


def point_in_polygon(x: float, y: float, poly: list[list[list[float]]]) -> bool:
    if not poly or not point_in_ring(x, y, poly[0]):
        return False
    for hole in poly[1:]:
        if point_in_ring(x, y, hole):
            return False
    return True


def point_in_multipolygon(x: float, y: float, polygons: list[list[list[list[float]]]]) -> bool:
    for poly in polygons:
        if point_in_polygon(x, y, poly):
            return True
    return False


def _point_to_polygon_signed_dist(x: float, y: float, poly: list[list[list[float]]]) -> float:
    inside = False
    min_dist_sq = float("inf")
    for r_idx, ring in enumerate(poly):
        n = len(ring)
        j = n - 1
        ring_inside = False
        for i in range(n):
            a = ring[i]
            b = ring[j]
            if ((a[1] > y) != (b[1] > y)) and (
                x < (b[0] - a[0]) * (y - a[1]) / ((b[1] - a[1]) + 1e-30) + a[0]
            ):
                ring_inside = not ring_inside
            d2 = _sq_seg_dist(x, y, a[0], a[1], b[0], b[1])
            if d2 < min_dist_sq:
                min_dist_sq = d2
            j = i
        if r_idx == 0:
            inside = ring_inside
        elif ring_inside:
            inside = False
    dist = math.sqrt(min_dist_sq)
    return dist if inside else -dist


def _centroid_cell(poly: list[list[list[float]]]) -> tuple[float, float, float]:
    ring = poly[0]
    area = 0.0
    x = 0.0
    y = 0.0
    n = len(ring)
    j = n - 1
    for i in range(n):
        a = ring[i]
        b = ring[j]
        f = a[0] * b[1] - b[0] * a[1]
        x += (a[0] + b[0]) * f
        y += (a[1] + b[1]) * f
        area += f * 3.0
        j = i
    if area == 0.0:
        cx, cy = ring[0][0], ring[0][1]
    else:
        cx, cy = x / area, y / area
    d = _point_to_polygon_signed_dist(cx, cy, poly)
    return cx, cy, d


def polylabel(polygons: list[list[list[list[float]]]], precision: float = 0.005) -> list[float]:
    """Mapbox polylabel (pole of inaccessibility) on the largest polygon component."""
    if not polygons:
        return [0.0, 0.0]
    poly = max(polygons, key=lambda p: ring_area_abs(p[0]) if p else 0.0)
    ext = poly[0]
    min_x = min(pt[0] for pt in ext)
    min_y = min(pt[1] for pt in ext)
    max_x = max(pt[0] for pt in ext)
    max_y = max(pt[1] for pt in ext)

    width = max_x - min_x
    height = max_y - min_y
    cell_size = min(width, height)
    if cell_size <= 1e-9:
        return clamp_coord([(min_x + max_x) / 2.0, (min_y + max_y) / 2.0])

    h = cell_size / 2.0
    sqrt2 = math.sqrt(2.0)

    # Max-heap storing (-max_possible_dist, counter, cx, cy, h, d)
    heap: list[tuple[float, int, float, float, float, float]] = []
    counter = 0

    def push_cell(cx: float, cy: float, half: float) -> tuple[float, float, float]:
        nonlocal counter
        d = _point_to_polygon_signed_dist(cx, cy, poly)
        max_d = d + half * sqrt2
        counter += 1
        heapq.heappush(heap, (-max_d, counter, cx, cy, half, d))
        return cx, cy, d

    # Cover polygon with initial square cells
    x = min_x
    while x < max_x:
        y = min_y
        while y < max_y:
            push_cell(x + h, y + h, h)
            y += cell_size
        x += cell_size

    # Start with centroid as initial best guess
    best_x, best_y, best_d = _centroid_cell(poly)
    # Also test bbox center
    bx, by = min_x + width / 2.0, min_y + height / 2.0
    bd = _point_to_polygon_signed_dist(bx, by, poly)
    if bd > best_d:
        best_x, best_y, best_d = bx, by, bd

    tol = max(precision, cell_size * 0.01)
    steps = 0
    while heap and steps < 2500:
        steps += 1
        neg_max, _, cx, cy, ch, cd = heapq.heappop(heap)
        if cd > best_d:
            best_x, best_y, best_d = cx, cy, cd
        if (-neg_max) - best_d <= tol:
            continue
        nh = ch / 2.0
        push_cell(cx - nh, cy - nh, nh)
        push_cell(cx + nh, cy - nh, nh)
        push_cell(cx - nh, cy + nh, nh)
        push_cell(cx + nh, cy + nh, nh)

    return clamp_coord([best_x, best_y], 4)


def min_dist_to_polygons(x: float, y: float, polygons: list[list[list[list[float]]]]) -> float:
    best = float("inf")
    for poly in polygons:
        if not poly:
            continue
        ring = poly[0]
        for i in range(len(ring) - 1):
            d2 = _sq_seg_dist(x, y, ring[i][0], ring[i][1], ring[i + 1][0], ring[i + 1][1])
            if d2 < best:
                best = d2
    return best


# ---------------------------------------------------------------------------
# Populated Places Index for Urban Center Representative Points
# ---------------------------------------------------------------------------


class PopulatedPlacesIndex:
    def __init__(self, geojson: dict[str, Any]) -> None:
        self.places: list[tuple[float, float, float, str]] = []
        for f in geojson.get("features", []):
            p = f.get("properties") or {}
            geom = f.get("geometry") or {}
            coords = geom.get("coordinates")
            if not coords or len(coords) < 2:
                continue
            lon, lat = float(coords[0]), float(coords[1])
            pop = float(p.get("pop_max") or p.get("pop_min") or 0)
            # Boost national capitals slightly on ties
            if p.get("adm0cap"):
                pop += 0.5
            name = str(p.get("name") or "")
            self.places.append((lon, lat, pop, name))
        # Sort descending by population so first polygon hit is the largest city
        self.places.sort(key=lambda item: item[2], reverse=True)

    def find_urban_center(
        self, bbox: list[float], polygons: list[list[list[list[float]]]]
    ) -> list[float] | None:
        min_x, min_y, max_x, max_y = bbox
        for lon, lat, _pop, _name in self.places:
            if min_x <= lon <= max_x and min_y <= lat <= max_y:
                if point_in_multipolygon(lon, lat, polygons):
                    return clamp_coord([lon, lat], 4)
        return None


# ---------------------------------------------------------------------------
# Dataset Builders
# ---------------------------------------------------------------------------


def build_adm0(
    ne_adm0: dict[str, Any], pop_idx: PopulatedPlacesIndex
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Build ADM0 GeoJSON features and AdminUnitRecord entries."""
    # First collect all authoritative ISO_A2 features, merging CYN into CY per docs/boundaries.md
    by_iso2: dict[str, dict[str, Any]] = {}
    fallback_candidates: list[dict[str, Any]] = []
    cyn_polygons: list[list[list[list[float]]]] = []

    for feat in ne_adm0.get("features", []):
        props = feat.get("properties") or {}
        adm0_a3 = str(props.get("ADM0_A3") or "")
        iso2 = str(props.get("ISO_A2") or "").strip().upper()
        iso2_eh = str(props.get("ISO_A2_EH") or "").strip().upper()
        polys = normalize_polygons(feat.get("geometry") or {})
        if not polys:
            continue

        if adm0_a3 == "CYN":
            cyn_polygons.extend(polys)
            continue

        if len(iso2) == 2 and iso2.isalpha():
            if iso2 == "AQ":
                # Exclude Antarctica (uninhabited; distorts 2D Mercator choropleth)
                continue
            if iso2 not in by_iso2:
                by_iso2[iso2] = {"props": props, "polys": list(polys)}
            else:
                by_iso2[iso2]["polys"].extend(polys)
        elif len(iso2_eh) == 2 and iso2_eh.isalpha() and iso2_eh != "AQ":
            fallback_candidates.append({"iso2": iso2_eh, "props": props, "polys": list(polys)})

    # Apply ISO_A2_EH fallbacks (France FR, Norway NO, Kosovo XK) without clobbering existing ISO2 (e.g. AU)
    for cand in fallback_candidates:
        iso2 = cand["iso2"]
        if iso2 not in by_iso2:
            by_iso2[iso2] = {"props": cand["props"], "polys": cand["polys"]}

    # Merge Northern Cyprus geometry into CY so Cyprus renders as one clean ADM0 island entity
    if "CY" in by_iso2 and cyn_polygons:
        by_iso2["CY"]["polys"].extend(cyn_polygons)

    features: list[dict[str, Any]] = []
    records: list[dict[str, Any]] = []

    for idx, iso2 in enumerate(sorted(by_iso2.keys()), start=1):
        entry = by_iso2[iso2]
        props = entry["props"]
        raw_polys = entry["polys"]

        if iso2 == "TR":
            name = "Türkiye"
            name_tr = "Türkiye"
            name_en = "Türkiye"
        elif iso2 == "CY":
            name = "Cyprus"
            name_tr = "Kıbrıs"
            name_en = "Cyprus"
        else:
            name_en = str(props.get("NAME_EN") or props.get("NAME") or iso2).strip()
            name_tr = str(props.get("NAME_TR") or name_en).strip()
            name = name_en

        bbox = compute_bbox(raw_polys)
        urban = pop_idx.find_urban_center(bbox, raw_polys)
        if urban is not None:
            rep_point, rep_src = urban, "urban_center"
        else:
            rep_point, rep_src = polylabel(raw_polys, precision=0.02), "polylabel"

        tier = 1 if iso2 == "TR" else (2 if iso2 in TIER2_ISO2_SET else 3)
        simp_geom = simplify_polygons(raw_polys, tolerance=0.025, min_ring_area=0.002, precision=4)

        features.append(
            {
                "type": "Feature",
                "id": idx,
                "properties": {
                    "unitId": iso2,
                    "name": name,
                    "iso2": iso2,
                    "level": 0,
                },
                "geometry": simp_geom,
            }
        )
        records.append(
            {
                "unitId": iso2,
                "level": 0,
                "iso2": iso2,
                "parentId": None,
                "name": name,
                "nameTr": name_tr,
                "nameEn": name_en,
                "searchKey": fold_turkish(name),
                "tier": tier,
                "hasChildren": iso2 == "TR" or iso2 in TIER2_ISO2_SET,
                "bbox": bbox,
                "repPoint": rep_point,
                "repPointSource": rep_src,
                "localizedLevelLabel": localized_level_label(iso2, 0),
            }
        )

    return features, records


def build_adm1(
    tr_adm1_gj: dict[str, Any],
    tier2_adm1_gjs: dict[str, dict[str, Any]],
    pop_idx: PopulatedPlacesIndex,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """
    Build ADM1 GeoJSON features, AdminUnitRecord entries, and raw TR ADM1 spatial lookup table
    (for accurate ADM2 -> ADM1 spatial join).
    """
    features: list[dict[str, Any]] = []
    records: list[dict[str, Any]] = []
    tr_adm1_spatial: list[dict[str, Any]] = []
    next_fid = 1

    # 1. Tier 1: All 81 Türkiye provinces (TR:01 .. TR:81)
    tr_items: list[tuple[str, str, list[list[list[list[float]]]]]] = []
    for feat in tr_adm1_gj.get("features", []):
        props = feat.get("properties") or {}
        shape_iso = str(props.get("shapeISO") or "").strip().upper()
        shape_name = str(props.get("shapeName") or "").strip()
        if not re.match(r"^TR-\d{2}$", shape_iso):
            raise ValueError(f"Unexpected TUR ADM1 shapeISO: {shape_iso!r} ({shape_name!r})")
        unit_id = shape_iso.replace("-", ":")
        raw_polys = normalize_polygons(feat.get("geometry") or {})
        tr_items.append((unit_id, shape_name, raw_polys))

    tr_items.sort(key=lambda item: item[0])
    if len(tr_items) != 81:
        raise ValueError(f"Expected 81 Türkiye provinces, got {len(tr_items)}")

    for unit_id, name, raw_polys in tr_items:
        bbox = compute_bbox(raw_polys)
        urban = pop_idx.find_urban_center(bbox, raw_polys)
        if urban is not None:
            rep_point, rep_src = urban, "urban_center"
        else:
            rep_point, rep_src = polylabel(raw_polys, precision=0.005), "polylabel"

        tr_adm1_spatial.append({"unitId": unit_id, "name": name, "bbox": bbox, "polys": raw_polys})
        simp_geom = simplify_polygons(raw_polys, tolerance=0.006, min_ring_area=0.0004, precision=4)

        features.append(
            {
                "type": "Feature",
                "id": next_fid,
                "properties": {
                    "unitId": unit_id,
                    "parentId": "TR",
                    "name": name,
                    "iso2": "TR",
                    "level": 1,
                },
                "geometry": simp_geom,
            }
        )
        next_fid += 1

        records.append(
            {
                "unitId": unit_id,
                "level": 1,
                "iso2": "TR",
                "parentId": "TR",
                "name": name,
                "nameTr": name,
                "nameEn": name,
                "searchKey": fold_turkish(name),
                "tier": 1,
                "hasChildren": True,
                "bbox": bbox,
                "repPoint": rep_point,
                "repPointSource": rep_src,
                "localizedLevelLabel": localized_level_label("TR", 1),
            }
        )

    # 2. Tier 2: Key Europe & US ADM1 regions/states
    for _iso3, iso2 in TIER2_COUNTRIES:
        gj = tier2_adm1_gjs[iso2]
        used_ids: set[str] = set()
        country_items: list[tuple[str, str, list[list[list[list[float]]]]]] = []

        for feat in gj.get("features", []):
            props = feat.get("properties") or {}
            shape_iso = str(props.get("shapeISO") or "").strip().upper()
            shape_name = str(props.get("shapeName") or "").strip()
            if not shape_name:
                continue
            if iso2 == "US" and shape_iso in US_TERRITORY_ISOS:
                continue

            if (iso2, shape_iso) in ADM1_ISO_OVERRIDES:
                unit_id = ADM1_ISO_OVERRIDES[(iso2, shape_iso)]
            elif re.match(rf"^{iso2}-[A-Z0-9]{{1,4}}$", shape_iso):
                unit_id = shape_iso.replace("-", ":")
            else:
                unit_id = f"{iso2}:{to_slug(shape_name)}"

            # Ensure uniqueness
            base_uid = unit_id
            suffix = 2
            while unit_id in used_ids:
                unit_id = f"{base_uid}-{suffix}"
                suffix += 1
            used_ids.add(unit_id)

            raw_polys = normalize_polygons(feat.get("geometry") or {})
            if not raw_polys:
                continue
            country_items.append((unit_id, shape_name, raw_polys))

        country_items.sort(key=lambda item: item[0])
        for unit_id, name, raw_polys in country_items:
            bbox = compute_bbox(raw_polys)
            urban = pop_idx.find_urban_center(bbox, raw_polys)
            if urban is not None:
                rep_point, rep_src = urban, "urban_center"
            else:
                rep_point, rep_src = polylabel(raw_polys, precision=0.01), "polylabel"

            # Slightly stronger simplification for huge US states (Alaska, etc.) to keep tile size compact
            tol = 0.015 if iso2 == "US" else 0.008
            min_area = 0.002 if iso2 == "US" else 0.0005
            simp_geom = simplify_polygons(raw_polys, tolerance=tol, min_ring_area=min_area, precision=4)

            features.append(
                {
                    "type": "Feature",
                    "id": next_fid,
                    "properties": {
                        "unitId": unit_id,
                        "parentId": iso2,
                        "name": name,
                        "iso2": iso2,
                        "level": 1,
                    },
                    "geometry": simp_geom,
                }
            )
            next_fid += 1

            records.append(
                {
                    "unitId": unit_id,
                    "level": 1,
                    "iso2": iso2,
                    "parentId": iso2,
                    "name": name,
                    "nameTr": name,
                    "nameEn": name,
                    "searchKey": fold_turkish(name),
                    "tier": 2,
                    "hasChildren": False,
                    "bbox": bbox,
                    "repPoint": rep_point,
                    "repPointSource": rep_src,
                    "localizedLevelLabel": localized_level_label(iso2, 1),
                }
            )

    return features, records, tr_adm1_spatial


def find_parent_tr_province(
    rep_pt: list[float],
    raw_polys: list[list[list[list[float]]]],
    tr_adm1_spatial: list[dict[str, Any]],
) -> str:
    """Spatially match a Türkiye ADM2 district to its parent TR:01..TR:81 province."""
    x, y = rep_pt[0], rep_pt[1]
    for prov in tr_adm1_spatial:
        bb = prov["bbox"]
        if bb[0] <= x <= bb[2] and bb[1] <= y <= bb[3]:
            if point_in_multipolygon(x, y, prov["polys"]):
                return prov["unitId"]

    # Fallback 1: sample vertices of largest exterior ring
    largest = max(raw_polys, key=lambda p: ring_area_abs(p[0]) if p else 0.0)
    ext = largest[0]
    step = max(1, len(ext) // 16)
    votes: dict[str, int] = {}
    for pt in ext[::step]:
        px, py = pt[0], pt[1]
        for prov in tr_adm1_spatial:
            bb = prov["bbox"]
            if bb[0] <= px <= bb[2] and bb[1] <= py <= bb[3]:
                if point_in_multipolygon(px, py, prov["polys"]):
                    uid = prov["unitId"]
                    votes[uid] = votes.get(uid, 0) + 1
                    break
    if votes:
        return max(votes.items(), key=lambda kv: kv[1])[0]

    # Fallback 2: nearest ADM1 polygon boundary (coastal / small island mismatch)
    best_uid = tr_adm1_spatial[0]["unitId"]
    best_d = float("inf")
    for prov in tr_adm1_spatial:
        d = min_dist_to_polygons(x, y, prov["polys"])
        if d < best_d:
            best_d = d
            best_uid = prov["unitId"]
    return best_uid


def build_adm2_tr(
    tr_adm2_gj: dict[str, Any],
    tr_adm1_spatial: list[dict[str, Any]],
    pop_idx: PopulatedPlacesIndex,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Build all Türkiye ADM2 districts with deterministic TR:{plaka}:{slug} unitIds."""
    raw_entries: list[dict[str, Any]] = []
    for feat in tr_adm2_gj.get("features", []):
        props = feat.get("properties") or {}
        name = str(props.get("shapeName") or "").strip()
        raw_polys = normalize_polygons(feat.get("geometry") or {})
        if not name or not raw_polys:
            continue
        bbox = compute_bbox(raw_polys)
        pole_pt = polylabel(raw_polys, precision=0.003)
        parent_id = find_parent_tr_province(pole_pt, raw_polys, tr_adm1_spatial)

        urban = pop_idx.find_urban_center(bbox, raw_polys)
        if urban is not None:
            rep_point, rep_src = urban, "urban_center"
        else:
            rep_point, rep_src = pole_pt, "polylabel"

        slug = to_slug(name)
        raw_entries.append(
            {
                "parentId": parent_id,
                "slug": slug,
                "name": name,
                "bbox": bbox,
                "repPoint": rep_point,
                "repPointSource": rep_src,
                "polys": raw_polys,
            }
        )

    raw_entries.sort(key=lambda e: (e["parentId"], e["slug"], e["name"]))

    used_ids: set[str] = set()
    features: list[dict[str, Any]] = []
    records: list[dict[str, Any]] = []

    for idx, entry in enumerate(raw_entries, start=1):
        base_uid = f"{entry['parentId']}:{entry['slug']}"
        unit_id = base_uid
        suffix = 2
        while unit_id in used_ids:
            unit_id = f"{base_uid}-{suffix}"
            suffix += 1
        used_ids.add(unit_id)

        simp_geom = simplify_polygons(entry["polys"], tolerance=0.0025, min_ring_area=0.0001, precision=4)

        features.append(
            {
                "type": "Feature",
                "id": idx,
                "properties": {
                    "unitId": unit_id,
                    "parentId": entry["parentId"],
                    "name": entry["name"],
                    "iso2": "TR",
                    "level": 2,
                },
                "geometry": simp_geom,
            }
        )
        records.append(
            {
                "unitId": unit_id,
                "level": 2,
                "iso2": "TR",
                "parentId": entry["parentId"],
                "name": entry["name"],
                "nameTr": entry["name"],
                "nameEn": entry["name"],
                "searchKey": fold_turkish(entry["name"]),
                "tier": 1,
                "hasChildren": False,
                "bbox": entry["bbox"],
                "repPoint": entry["repPoint"],
                "repPointSource": entry["repPointSource"],
                "localizedLevelLabel": localized_level_label("TR", 2),
            }
        )

    return features, records


# ---------------------------------------------------------------------------
# PMTiles Packing (tippecanoe on Linux/Docker OR Node pack_pmtiles.mjs)
# ---------------------------------------------------------------------------


def find_node_executable() -> str:
    found = shutil.which("node")
    if found:
        return found
    win_node = Path(r"C:\Program Files\nodejs\node.exe")
    if win_node.exists():
        return str(win_node)
    raise RuntimeError("Node.js not found on PATH or in C:\\Program Files\\nodejs\\node.exe")


def pack_pmtiles(
    geojson_path: Path,
    output_path: Path,
    layer: str,
    min_zoom: int,
    max_zoom: int,
    name: str,
    attribution: str,
    prefer_node: bool = False,
) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tippecanoe = None if prefer_node else shutil.which("tippecanoe")
    if tippecanoe:
        cmd = [
            tippecanoe,
            "-o",
            str(output_path),
            "--force",
            "-l",
            layer,
            "-Z",
            str(min_zoom),
            "-z",
            str(max_zoom),
            "--name",
            name,
            "--attribution",
            attribution,
            "--no-tile-size-limit",
            "--detect-shared-borders",
            "--simplification=2",
            str(geojson_path),
        ]
        print(f"[tippecanoe] Packing {output_path.name} (z{min_zoom}-z{max_zoom})...")
        subprocess.run(cmd, check=True)
        return

    node_bin = find_node_executable()
    packer = SCRIPT_DIR / "pack_pmtiles.mjs"
    cmd = [
        node_bin,
        str(packer),
        "--input",
        str(geojson_path),
        "--output",
        str(output_path),
        "--layer",
        layer,
        "--minzoom",
        str(min_zoom),
        "--maxzoom",
        str(max_zoom),
        "--name",
        name,
        "--attribution",
        attribution,
    ]
    subprocess.run(cmd, check=True)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


# ---------------------------------------------------------------------------
# Main Pipeline Orchestrator
# ---------------------------------------------------------------------------


def main() -> int:
    parser = argparse.ArgumentParser(description="Build Aeolus M2 administrative boundaries.")
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument("--refresh-cache", action="store_true")
    parser.add_argument("--prefer-node", action="store_true")
    args = parser.parse_args()

    out_dir: Path = args.out_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    TMP_DIR.mkdir(parents=True, exist_ok=True)

    print("[pipeline] Downloading / loading Natural Earth datasets...")
    ne_adm0_path = download_file(NE_ADM0_URL, "ne_50m_admin_0_countries.geojson", args.refresh_cache)
    ne_pop_path = download_file(NE_POP_URL, "ne_10m_populated_places_simple.geojson", args.refresh_cache)

    ne_adm0 = json.loads(ne_adm0_path.read_text(encoding="utf-8"))
    ne_pop = json.loads(ne_pop_path.read_text(encoding="utf-8"))
    pop_idx = PopulatedPlacesIndex(ne_pop)
    print(f"[pipeline] Loaded {len(pop_idx.places)} populated places for urban_center repPoints.")

    print("[pipeline] Downloading / loading geoBoundaries gbOpen datasets...")
    sources: list[dict[str, str]] = [
        {
            "name": "Natural Earth 1:50m Admin-0 Countries",
            "license": "Public Domain",
            "url": NE_ADM0_URL,
        },
        {
            "name": "Natural Earth 1:10m Populated Places",
            "license": "Public Domain",
            "url": NE_POP_URL,
        },
    ]

    tr_adm1_meta, tr_adm1_gj = fetch_geoboundaries("TUR", "ADM1", args.refresh_cache)
    sources.append(
        {
            "name": "geoBoundaries gbOpen TUR ADM1 (81 Provinces)",
            "license": str(tr_adm1_meta.get("boundaryLicense") or "CC BY 4.0"),
            "url": GB_API_TEMPLATE.format(iso3="TUR", adm="ADM1"),
        }
    )

    tr_adm2_meta, tr_adm2_gj = fetch_geoboundaries("TUR", "ADM2", args.refresh_cache)
    sources.append(
        {
            "name": "geoBoundaries gbOpen TUR ADM2 (973 Districts)",
            "license": str(tr_adm2_meta.get("boundaryLicense") or "CC BY 4.0"),
            "url": GB_API_TEMPLATE.format(iso3="TUR", adm="ADM2"),
        }
    )

    tier2_adm1_gjs: dict[str, dict[str, Any]] = {}
    for iso3, iso2 in TIER2_COUNTRIES:
        meta, gj = fetch_geoboundaries(iso3, "ADM1", args.refresh_cache)
        tier2_adm1_gjs[iso2] = gj
        sources.append(
            {
                "name": f"geoBoundaries gbOpen {iso3} ADM1",
                "license": str(meta.get("boundaryLicense") or "CC BY 4.0"),
                "url": GB_API_TEMPLATE.format(iso3=iso3, adm="ADM1"),
            }
        )

    print("[pipeline] Building ADM0 (Global Countries)...")
    adm0_features, adm0_records = build_adm0(ne_adm0, pop_idx)
    print(f"[pipeline] Built {len(adm0_records)} ADM0 units.")

    print("[pipeline] Building ADM1 (Türkiye 81 Provinces + Tier 2 Europe/US)...")
    adm1_features, adm1_records, tr_adm1_spatial = build_adm1(tr_adm1_gj, tier2_adm1_gjs, pop_idx)
    print(f"[pipeline] Built {len(adm1_records)} ADM1 units.")

    print("[pipeline] Building ADM2 (Türkiye Districts via spatial join)...")
    adm2_features, adm2_records = build_adm2_tr(tr_adm2_gj, tr_adm1_spatial, pop_idx)
    print(f"[pipeline] Built {len(adm2_records)} ADM2 units.")

    # Synchronize hasChildren accurately from actual parentId references
    all_records = adm0_records + adm1_records + adm2_records
    parent_ids_with_children = {r["parentId"] for r in all_records if r["parentId"] is not None}
    for rec in all_records:
        rec["hasChildren"] = rec["unitId"] in parent_ids_with_children

    # Write intermediate simplified GeoJSONs
    adm0_gj_path = TMP_DIR / "adm0.geojson"
    adm1_gj_path = TMP_DIR / "adm1.geojson"
    adm2_gj_path = TMP_DIR / "adm2_tr.geojson"

    adm0_gj_path.write_text(
        json.dumps({"type": "FeatureCollection", "features": adm0_features}, ensure_ascii=False),
        encoding="utf-8",
    )
    adm1_gj_path.write_text(
        json.dumps({"type": "FeatureCollection", "features": adm1_features}, ensure_ascii=False),
        encoding="utf-8",
    )
    adm2_gj_path.write_text(
        json.dumps({"type": "FeatureCollection", "features": adm2_features}, ensure_ascii=False),
        encoding="utf-8",
    )

    # Pack PMTiles v3 archives
    adm0_pmtiles = out_dir / "adm0.pmtiles"
    adm1_pmtiles = out_dir / "adm1.pmtiles"
    adm2_pmtiles = out_dir / "adm2_tr.pmtiles"

    pack_pmtiles(
        adm0_gj_path,
        adm0_pmtiles,
        layer="adm0",
        min_zoom=0,
        max_zoom=5,
        name="Aeolus ADM0 Countries",
        attribution="Natural Earth (Public Domain)",
        prefer_node=args.prefer_node,
    )
    pack_pmtiles(
        adm1_gj_path,
        adm1_pmtiles,
        layer="adm1",
        min_zoom=0,
        max_zoom=7,
        name="Aeolus ADM1 Provinces & States",
        attribution="geoBoundaries gbOpen (CC BY 4.0); Natural Earth",
        prefer_node=args.prefer_node,
    )
    pack_pmtiles(
        adm2_gj_path,
        adm2_pmtiles,
        layer="adm2",
        min_zoom=3,
        max_zoom=9,
        name="Aeolus ADM2 Türkiye Districts",
        attribution="geoBoundaries gbOpen (CC BY 4.0)",
        prefer_node=args.prefer_node,
    )

    # Write admin-index.json
    index_path = out_dir / "admin-index.json"
    index_path.write_text(
        json.dumps(all_records, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    # Write manifest.json
    manifest = {
        "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "version": "1.0.0",
        "sources": sources,
        "counts": {
            "adm0": len(adm0_records),
            "adm1": len(adm1_records),
            "adm2": len(adm2_records),
        },
        "files": {
            "adm0": "adm0.pmtiles",
            "adm1": "adm1.pmtiles",
            "adm2_tr": "adm2_tr.pmtiles",
        },
        "checksums": {
            "adm0.pmtiles": sha256_file(adm0_pmtiles),
            "adm1.pmtiles": sha256_file(adm1_pmtiles),
            "adm2_tr.pmtiles": sha256_file(adm2_pmtiles),
            "admin-index.json": sha256_file(index_path),
        },
    }
    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    total_pmtiles_bytes = (
        adm0_pmtiles.stat().st_size + adm1_pmtiles.stat().st_size + adm2_pmtiles.stat().st_size
    )
    print(
        f"[pipeline] DONE! Total PMTiles size: {total_pmtiles_bytes / 1024:.1f} KB "
        f"({total_pmtiles_bytes / (1024 * 1024):.2f} MB)"
    )
    print(
        f"[pipeline] admin-index.json: {len(all_records)} records "
        f"({index_path.stat().st_size / 1024:.1f} KB)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
