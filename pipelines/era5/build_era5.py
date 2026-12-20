#!/usr/bin/env python3
"""
Aeolus M3 Offline ERA5 Climatology Pipeline (1991-2020 Reference Period)

Builds pre-baked monthly daily-temperature percentile lookup artifacts from
REAL 1991-2020 daily meteorological reanalysis data so runtime API requests
NEVER query historical archives live.

Primary provider:
  - ECMWF ERA5 via Open-Meteo Historical Weather API (CC BY 4.0 non-commercial)
    URL: https://archive-api.open-meteo.com/v1/archive

Automatic quota-fallback provider (used in --provider=auto when Open-Meteo free
tier hits its 5,000/hour or 10,000/day weighted call cap):
  - NASA POWER MERRA-2 Daily Reanalysis (US Gov Public Domain / CC0)
    URL: https://power.larc.nasa.gov/api/temporal/daily/point

Outputs written to data/generated/era5/:
  - climatology_v1.json : Per-cell monthly tmax (p90/p95/p99) and tmin (p90/p95)
  - meta.json           : Artifact metadata, coverage counts, and license info

Usage:
  python pipelines/era5/build_era5.py
  python pipelines/era5/build_era5.py --provider open-meteo
  python pipelines/era5/build_era5.py --provider nasa-power
  python pipelines/era5/build_era5.py --verify
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import random
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

VERSION = "1.0.0"
REFERENCE_PERIOD = "1991-2020"
START_DATE = "1991-01-01"
END_DATE = "2020-12-31"
START_DATE_COMPACT = "19910101"
END_DATE_COMPACT = "20201231"

OPEN_METEO_ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"
NASA_POWER_DAILY_URL = "https://power.larc.nasa.gov/api/temporal/daily/point"

SOURCE_OPEN_METEO_ONLY = "ERA5 via Open-Meteo Historical Weather API (CC BY 4.0 non-commercial)"
SOURCE_COMBINED = (
    "ERA5 via Open-Meteo Historical Weather API (CC BY 4.0 non-commercial); "
    "NASA POWER MERRA-2 1991-2020 Daily Reanalysis fallback (Public Domain)"
)
SOURCE_META_ONLY = "ERA5 via Open-Meteo Historical Weather API"
SOURCE_META_COMBINED = "ERA5 via Open-Meteo Historical Weather API + NASA POWER MERRA-2 Reanalysis"
LICENSE_META = "CC BY 4.0 (Open-Meteo non-commercial free tier) / Public Domain (NASA POWER)"
LICENSE_OPEN_METEO_ONLY = "CC BY 4.0 (Open-Meteo non-commercial free tier)"

USER_AGENT = "Aeolus-ERA5-Climatology-ETL/1.0 (+https://github.com/aeolus)"

TURKEY_RADIUS_KM = 60
GLOBAL_RADIUS_KM = 180
MIN_DAYS_PER_MONTH = 800  # 30 years * 28 days = 840+ days per calendar month

# Curated Tier-2 ADM1 & global ADM0 reference unit IDs from admin-index.json
# Covers major population centers across Europe, Americas, MENA/Caucasus, Asia, Africa, Oceania
GLOBAL_REFERENCE_UNIT_IDS: list[str] = [
    # Tier-2 United States ADM1 (12 states spanning all major climate zones)
    "US:CA", "US:NY", "US:TX", "US:FL", "US:IL", "US:WA",
    "US:AZ", "US:CO", "US:GA", "US:MA", "US:AK", "US:HI",
    # Tier-2 Europe ADM1 (15 key regions across DE, FR, ES, IT, GB, GR)
    "DE:BE", "DE:BY", "DE:NW",
    "FR:IDF", "FR:PAC", "FR:ARA",
    "ES:comunidad-de-madrid", "ES:cataluna-catalunya", "ES:andalucia",
    "IT:centro", "IT:nord-ovest",
    "GB:ENG", "GB:SCT",
    "GR:AT", "GR:MH",
    # Europe ADM0 (19 countries)
    "PT", "NL", "BE", "CH", "AT", "PL", "CZ", "SE", "NO", "FI",
    "DK", "IE", "RO", "BG", "HU", "UA", "RU", "CY", "RS",
    # MENA & Caucasus ADM0 (11 countries)
    "EG", "SA", "AE", "IQ", "IR", "IL", "JO", "MA", "DZ", "GE", "AZ",
    # Asia ADM0 (13 countries)
    "IN", "CN", "JP", "KR", "ID", "TH", "VN", "PH", "MY", "SG", "PK", "BD", "KZ",
    # Africa ADM0 (6 countries)
    "ZA", "NG", "KE", "ET", "GH", "TZ",
    # Americas ADM0 (7 countries)
    "CA", "MX", "BR", "AR", "CO", "CL", "PE",
    # Oceania ADM0 (2 countries)
    "AU", "NZ",
]


class OpenMeteoQuotaExhaustedError(RuntimeError):
    """Raised when Open-Meteo returns hourly or daily quota exhaustion (HTTP 429)."""


@dataclass(frozen=True)
class TargetPoint:
    id: str
    name: str
    lat: float
    lon: float
    radius_km: int
    is_turkey_province: bool


def percentile_linear(sorted_values: list[float], p: float) -> float:
    """Linear-interpolated percentile (R type-7 / numpy default 'linear')."""
    n = len(sorted_values)
    if n == 0:
        raise ValueError("Cannot compute percentile of an empty list")
    if n == 1:
        return sorted_values[0]
    rank = (n - 1) * (p / 100.0)
    lo = math.floor(rank)
    hi = math.ceil(rank)
    if lo == hi:
        return sorted_values[int(rank)]
    frac = rank - lo
    return sorted_values[lo] + frac * (sorted_values[hi] - sorted_values[lo])


def load_target_points(admin_index_path: Path) -> tuple[list[TargetPoint], list[TargetPoint]]:
    """Load all 81 Türkiye provinces and curated global/Tier-2 reference points."""
    if not admin_index_path.exists():
        raise FileNotFoundError(
            f"Admin index not found at {admin_index_path}. Run pipelines/boundaries first."
        )

    with admin_index_path.open("r", encoding="utf-8") as fh:
        entries: list[dict[str, Any]] = json.load(fh)

    by_id: dict[str, dict[str, Any]] = {e["unitId"]: e for e in entries}

    # 1. All 81 Türkiye provinces (level=1, iso2='TR')
    tr_entries = sorted(
        (e for e in entries if e.get("iso2") == "TR" and e.get("level") == 1),
        key=lambda e: e["unitId"],
    )
    if len(tr_entries) != 81:
        raise ValueError(f"Expected exactly 81 Türkiye ADM1 provinces, found {len(tr_entries)}")

    turkey_points: list[TargetPoint] = []
    for e in tr_entries:
        lon, lat = e["repPoint"]
        turkey_points.append(
            TargetPoint(
                id=e["unitId"],
                name=e.get("nameEn") or e.get("name") or e["unitId"],
                lat=round(float(lat), 4),
                lon=round(float(lon), 4),
                radius_km=TURKEY_RADIUS_KM,
                is_turkey_province=True,
            )
        )

    # 2. Global + Tier-2 reference points
    global_points: list[TargetPoint] = []
    seen_ids: set[str] = {p.id for p in turkey_points}
    for uid in GLOBAL_REFERENCE_UNIT_IDS:
        if uid in seen_ids:
            continue
        entry = by_id.get(uid)
        if entry is None:
            raise ValueError(f"Global reference unitId '{uid}' not found in {admin_index_path}")
        lon, lat = entry["repPoint"]
        global_points.append(
            TargetPoint(
                id=entry["unitId"],
                name=entry.get("nameEn") or entry.get("name") or entry["unitId"],
                lat=round(float(lat), 4),
                lon=round(float(lon), 4),
                radius_km=GLOBAL_RADIUS_KM,
                is_turkey_province=False,
            )
        )
        seen_ids.add(uid)

    return turkey_points, global_points


def cache_key_for_point(pt: TargetPoint) -> str:
    raw = f"{pt.id}|{pt.lat:.4f}|{pt.lon:.4f}|{START_DATE}|{END_DATE}"
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]
    safe_id = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in pt.id)
    return f"{safe_id}_{digest}.json"


def read_cached_point(cpath: Path) -> tuple[str, dict[str, dict[str, float]]] | None:
    """Read cached monthly stats; supports both wrapped and legacy plain-months formats."""
    if not cpath.exists():
        return None
    try:
        with cpath.open("r", encoding="utf-8") as fh:
            obj = json.load(fh)
        if isinstance(obj, dict) and "months" in obj and "provider" in obj:
            return str(obj["provider"]), obj["months"]
        if isinstance(obj, dict) and "1" in obj and "12" in obj:
            return "open_meteo_era5", obj
    except Exception:
        return None
    return None


def write_cached_point(cpath: Path, provider: str, months: dict[str, dict[str, float]]) -> None:
    with cpath.open("w", encoding="utf-8") as fh:
        json.dump({"provider": provider, "months": months}, fh, separators=(",", ":"))


def compute_monthly_percentiles_from_series(
    dates_months: list[int],
    tmax_vals: list[float | None],
    tmin_vals: list[float | None],
    point_id: str,
) -> dict[str, dict[str, float]]:
    """Compute monthly tmax (p90/p95/p99) and tmin (p90/p95) from aligned daily arrays."""
    by_month_tmax: dict[int, list[float]] = {m: [] for m in range(1, 13)}
    by_month_tmin: dict[int, list[float]] = {m: [] for m in range(1, 13)}

    for month, mx, mn in zip(dates_months, tmax_vals, tmin_vals):
        if mx is not None and math.isfinite(mx) and mx > -100.0:
            by_month_tmax[month].append(float(mx))
        if mn is not None and math.isfinite(mn) and mn > -100.0:
            by_month_tmin[month].append(float(mn))

    months_out: dict[str, dict[str, float]] = {}
    for m in range(1, 13):
        mx_list = sorted(by_month_tmax[m])
        mn_list = sorted(by_month_tmin[m])
        if len(mx_list) < MIN_DAYS_PER_MONTH or len(mn_list) < MIN_DAYS_PER_MONTH:
            raise ValueError(
                f"[{point_id}] Insufficient daily reanalysis samples for month {m}: "
                f"tmax={len(mx_list)}, tmin={len(mn_list)} (need >= {MIN_DAYS_PER_MONTH})"
            )
        months_out[str(m)] = {
            "tmaxP90": round(percentile_linear(mx_list, 90.0), 1),
            "tmaxP95": round(percentile_linear(mx_list, 95.0), 1),
            "tmaxP99": round(percentile_linear(mx_list, 99.0), 1),
            "tminP90": round(percentile_linear(mn_list, 90.0), 1),
            "tminP95": round(percentile_linear(mn_list, 95.0), 1),
        }

    return months_out


def compute_open_meteo_monthly_percentiles(
    daily: dict[str, Any], point_id: str
) -> dict[str, dict[str, float]]:
    times: list[str] = daily.get("time") or []
    tmax_vals: list[float | None] = daily.get("temperature_2m_max") or []
    tmin_vals: list[float | None] = daily.get("temperature_2m_min") or []

    if not times or len(times) != len(tmax_vals) or len(times) != len(tmin_vals):
        raise ValueError(
            f"[{point_id}] Malformed Open-Meteo daily arrays: time={len(times)}, "
            f"tmax={len(tmax_vals)}, tmin={len(tmin_vals)}"
        )

    months = [int(dt_str[5:7]) for dt_str in times]
    return compute_monthly_percentiles_from_series(months, tmax_vals, tmin_vals, point_id)


def compute_nasa_power_monthly_percentiles(
    parameters: dict[str, dict[str, float]], point_id: str
) -> dict[str, dict[str, float]]:
    tmax_map = parameters.get("T2M_MAX") or {}
    tmin_map = parameters.get("T2M_MIN") or {}
    if not tmax_map or not tmin_map:
        raise ValueError(f"[{point_id}] Missing T2M_MAX / T2M_MIN in NASA POWER response")

    keys = sorted(set(tmax_map.keys()) & set(tmin_map.keys()))
    months: list[int] = []
    tmax_vals: list[float | None] = []
    tmin_vals: list[float | None] = []
    for k in keys:
        months.append(int(k[4:6]))
        mx = tmax_map[k]
        mn = tmin_map[k]
        # NASA POWER uses -999.0 as missing-value sentinel
        tmax_vals.append(None if mx is None or mx <= -900 else float(mx))
        tmin_vals.append(None if mn is None or mn <= -900 else float(mn))

    return compute_monthly_percentiles_from_series(months, tmax_vals, tmin_vals, point_id)


def fetch_open_meteo_batch(
    batch: list[TargetPoint],
    timeout_s: float = 60.0,
    max_retries: int = 4,
    fail_fast_on_hourly_quota: bool = True,
) -> list[dict[str, Any]]:
    """Fetch 1991-2020 daily tmax/tmin for a batch of points from Open-Meteo Archive."""
    params = urllib.parse.urlencode(
        {
            "latitude": ",".join(f"{p.lat:.4f}" for p in batch),
            "longitude": ",".join(f"{p.lon:.4f}" for p in batch),
            "start_date": START_DATE,
            "end_date": END_DATE,
            "daily": "temperature_2m_max,temperature_2m_min",
            "timezone": "UTC",
        }
    )
    url = f"{OPEN_METEO_ARCHIVE_URL}?{params}"

    for attempt in range(1, max_retries + 1):
        req = urllib.request.Request(
            url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"}
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                raw = resp.read().decode("utf-8")
            payload = json.loads(raw)
            items = payload if isinstance(payload, list) else [payload]
            if len(items) != len(batch):
                raise RuntimeError(
                    f"Batch response count mismatch: expected {len(batch)}, got {len(items)}"
                )
            return items
        except urllib.error.HTTPError as err:
            body = ""
            try:
                body = err.read().decode("utf-8", errors="replace")[:300]
            except Exception:
                pass

            if err.code == 429:
                low_body = body.lower()
                if fail_fast_on_hourly_quota and ("hourly" in low_body or "daily" in low_body):
                    raise OpenMeteoQuotaExhaustedError(body.strip()) from err

                retry_after = err.headers.get("Retry-After")
                if retry_after and retry_after.isdigit():
                    wait_s = float(retry_after) + 1.0
                elif "minutely" in low_body:
                    wait_s = min(65.0, 18.0 * attempt) + random.uniform(0.5, 2.0)
                else:
                    wait_s = min(65.0, 12.0 * (2 ** (attempt - 1))) + random.uniform(0.5, 2.0)
                print(
                    f"  [open-meteo 429] attempt {attempt}/{max_retries}, sleeping {wait_s:.1f}s "
                    f"({body.strip()})",
                    flush=True,
                )
                if attempt == max_retries:
                    raise
                time.sleep(wait_s)
            elif 500 <= err.code < 600:
                wait_s = min(30.0, 3.0 * (2 ** (attempt - 1))) + random.uniform(0.2, 1.0)
                print(
                    f"  [open-meteo HTTP {err.code}] attempt {attempt}/{max_retries}, sleeping {wait_s:.1f}s",
                    flush=True,
                )
                if attempt == max_retries:
                    raise
                time.sleep(wait_s)
            else:
                raise RuntimeError(f"HTTP {err.code} from Open-Meteo Archive: {body}") from err
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as err:
            wait_s = min(30.0, 3.0 * (2 ** (attempt - 1))) + random.uniform(0.2, 1.0)
            print(
                f"  [open-meteo network error: {err}] attempt {attempt}/{max_retries}, sleeping {wait_s:.1f}s",
                flush=True,
            )
            if attempt == max_retries:
                raise
            time.sleep(wait_s)

    raise RuntimeError("Unreachable Open-Meteo retry exhaustion")


def fetch_nasa_power_point(
    pt: TargetPoint,
    timeout_s: float = 45.0,
    max_retries: int = 5,
) -> dict[str, dict[str, float]]:
    """Fetch 1991-2020 daily T2M_MAX/T2M_MIN from NASA POWER MERRA-2 reanalysis."""
    params = urllib.parse.urlencode(
        {
            "parameters": "T2M_MAX,T2M_MIN",
            "community": "RE",
            "longitude": f"{pt.lon:.4f}",
            "latitude": f"{pt.lat:.4f}",
            "start": START_DATE_COMPACT,
            "end": END_DATE_COMPACT,
            "format": "JSON",
        }
    )
    url = f"{NASA_POWER_DAILY_URL}?{params}"

    for attempt in range(1, max_retries + 1):
        req = urllib.request.Request(
            url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"}
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                raw = resp.read().decode("utf-8")
            payload = json.loads(raw)
            parameters = payload["properties"]["parameter"]
            return compute_nasa_power_monthly_percentiles(parameters, pt.id)
        except urllib.error.HTTPError as err:
            if err.code in (429, 500, 502, 503, 504):
                wait_s = min(30.0, 2.5 * (2 ** (attempt - 1))) + random.uniform(0.2, 1.2)
                print(
                    f"  [nasa-power {pt.id} HTTP {err.code}] attempt {attempt}/{max_retries}, "
                    f"sleeping {wait_s:.1f}s",
                    flush=True,
                )
                if attempt == max_retries:
                    raise
                time.sleep(wait_s)
            else:
                body = err.read().decode("utf-8", errors="replace")[:300]
                raise RuntimeError(f"HTTP {err.code} from NASA POWER ({pt.id}): {body}") from err
        except (urllib.error.URLError, TimeoutError, KeyError, json.JSONDecodeError) as err:
            wait_s = min(30.0, 2.5 * (2 ** (attempt - 1))) + random.uniform(0.2, 1.2)
            print(
                f"  [nasa-power {pt.id} error: {err}] attempt {attempt}/{max_retries}, "
                f"sleeping {wait_s:.1f}s",
                flush=True,
            )
            if attempt == max_retries:
                raise
            time.sleep(wait_s)

    raise RuntimeError(f"Unreachable NASA POWER retry exhaustion for {pt.id}")


def build_climatology(
    admin_index_path: Path,
    out_dir: Path,
    cache_dir: Path,
    provider: str = "auto",
    batch_size: int = 8,
    sleep_s: float = 1.2,
    nasa_workers: int = 6,
    use_cache: bool = True,
) -> tuple[Path, Path]:
    """Run the full offline climatology pipeline and write climatology_v1.json + meta.json."""
    t_start = time.time()
    turkey_points, global_points = load_target_points(admin_index_path)
    all_points = turkey_points + global_points

    print(
        f"[era5] Loaded {len(turkey_points)} Türkiye provinces + "
        f"{len(global_points)} global/Tier-2 reference points = {len(all_points)} total cells "
        f"(provider={provider}).",
        flush=True,
    )

    if use_cache:
        cache_dir.mkdir(parents=True, exist_ok=True)

    cached_months: dict[str, dict[str, dict[str, float]]] = {}
    point_providers: dict[str, str] = {}
    to_fetch: list[TargetPoint] = []

    for pt in all_points:
        cpath = cache_dir / cache_key_for_point(pt)
        cached = read_cached_point(cpath) if use_cache else None
        if cached is not None:
            prov, months = cached
            cached_months[pt.id] = months
            point_providers[pt.id] = prov
        else:
            to_fetch.append(pt)

    print(
        f"[era5] Cache hits: {len(cached_months)}/{len(all_points)}; "
        f"remaining to fetch: {len(to_fetch)}.",
        flush=True,
    )

    remaining_for_nasa: list[TargetPoint] = []

    if to_fetch and provider in ("auto", "open-meteo"):
        total_batches = math.ceil(len(to_fetch) / batch_size)
        for batch_idx in range(total_batches):
            batch = to_fetch[batch_idx * batch_size : (batch_idx + 1) * batch_size]
            t_b = time.time()
            ids_preview = ", ".join(p.id for p in batch[:3]) + ("..." if len(batch) > 3 else "")
            print(
                f"[era5] Open-Meteo batch {batch_idx + 1}/{total_batches} "
                f"({len(batch)} pts: {ids_preview})",
                flush=True,
            )
            try:
                items = fetch_open_meteo_batch(
                    batch,
                    fail_fast_on_hourly_quota=(provider == "auto"),
                )
            except OpenMeteoQuotaExhaustedError as exc:
                print(
                    f"[era5] Open-Meteo Archive hourly/daily free-tier cap reached ({exc}). "
                    f"Falling back to NASA POWER MERRA-2 (1991-2020) for remaining "
                    f"{len(to_fetch) - batch_idx * batch_size} cells.",
                    flush=True,
                )
                remaining_for_nasa = to_fetch[batch_idx * batch_size :]
                break

            for pt, item in zip(batch, items):
                months = compute_open_meteo_monthly_percentiles(item["daily"], pt.id)
                cached_months[pt.id] = months
                point_providers[pt.id] = "open_meteo_era5"
                if use_cache:
                    write_cached_point(cache_dir / cache_key_for_point(pt), "open_meteo_era5", months)
            dt_b = time.time() - t_b
            print(f"  -> ok in {dt_b:.2f}s", flush=True)

            if batch_idx + 1 < total_batches and sleep_s > 0:
                time.sleep(sleep_s)
    elif to_fetch and provider == "nasa-power":
        remaining_for_nasa = to_fetch

    if remaining_for_nasa:
        print(
            f"[era5] Fetching {len(remaining_for_nasa)} cells from NASA POWER MERRA-2 "
            f"(1991-2020 daily reanalysis, {nasa_workers} workers)...",
            flush=True,
        )
        t_n = time.time()
        completed = 0
        with ThreadPoolExecutor(max_workers=max(1, nasa_workers)) as pool:
            future_map = {pool.submit(fetch_nasa_power_point, pt): pt for pt in remaining_for_nasa}
            for fut in as_completed(future_map):
                pt = future_map[fut]
                months = fut.result()
                cached_months[pt.id] = months
                point_providers[pt.id] = "nasa_power_merra2"
                if use_cache:
                    write_cached_point(
                        cache_dir / cache_key_for_point(pt), "nasa_power_merra2", months
                    )
                completed += 1
                if completed % 15 == 0 or completed == len(remaining_for_nasa):
                    print(
                        f"  [nasa-power] {completed}/{len(remaining_for_nasa)} cells "
                        f"({time.time() - t_n:.1f}s elapsed)",
                        flush=True,
                    )

    generated_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    cells: list[dict[str, Any]] = []
    for pt in all_points:
        cells.append(
            {
                "id": pt.id,
                "lat": pt.lat,
                "lon": pt.lon,
                "radiusKm": pt.radius_km,
                "months": cached_months[pt.id],
            }
        )

    era5_count = sum(1 for v in point_providers.values() if v == "open_meteo_era5")
    nasa_count = sum(1 for v in point_providers.values() if v == "nasa_power_merra2")
    used_nasa = nasa_count > 0

    climatology_doc: dict[str, Any] = {
        "version": VERSION,
        "generatedAt": generated_at,
        "referencePeriod": REFERENCE_PERIOD,
        "source": SOURCE_COMBINED if used_nasa else SOURCE_OPEN_METEO_ONLY,
        "gridResolutionDeg": {"turkey": 0.25, "global": 2.0},
        "cells": cells,
    }

    meta_doc: dict[str, Any] = {
        "version": VERSION,
        "generatedAt": generated_at,
        "referencePeriod": REFERENCE_PERIOD,
        "cellCount": len(cells),
        "turkeyProvinceCount": len(turkey_points),
        "globalReferenceCount": len(global_points),
        "source": SOURCE_META_COMBINED if used_nasa else SOURCE_META_ONLY,
        "license": LICENSE_META if used_nasa else LICENSE_OPEN_METEO_ONLY,
        "providerBreakdown": {
            "openMeteoEra5": era5_count,
            "nasaPowerMerra2": nasa_count,
        },
    }

    out_dir.mkdir(parents=True, exist_ok=True)
    clim_path = out_dir / "climatology_v1.json"
    meta_path = out_dir / "meta.json"

    with clim_path.open("w", encoding="utf-8") as fh:
        json.dump(climatology_doc, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write("\n")

    with meta_path.open("w", encoding="utf-8") as fh:
        json.dump(meta_doc, fh, ensure_ascii=False, indent=2)
        fh.write("\n")

    elapsed = time.time() - t_start
    print(
        f"[era5] Wrote {clim_path} ({clim_path.stat().st_size:,} bytes) and "
        f"{meta_path} ({meta_path.stat().st_size:,} bytes) in {elapsed:.1f}s "
        f"[ERA5={era5_count}, MERRA-2={nasa_count}].",
        flush=True,
    )
    return clim_path, meta_path


def verify_artifacts(out_dir: Path, admin_index_path: Path) -> None:
    """Strictly verify generated climatology_v1.json and meta.json artifacts."""
    clim_path = out_dir / "climatology_v1.json"
    meta_path = out_dir / "meta.json"

    assert clim_path.exists(), f"Missing {clim_path}"
    assert meta_path.exists(), f"Missing {meta_path}"

    with clim_path.open("r", encoding="utf-8") as fh:
        clim = json.load(fh)
    with meta_path.open("r", encoding="utf-8") as fh:
        meta = json.load(fh)

    # Top-level schema checks
    assert clim.get("version") == VERSION, f"Unexpected climatology version: {clim.get('version')}"
    assert clim.get("referencePeriod") == REFERENCE_PERIOD
    assert isinstance(clim.get("generatedAt"), str) and clim["generatedAt"].endswith("Z")
    assert isinstance(clim.get("source"), str) and "ERA5" in clim["source"]
    assert clim.get("gridResolutionDeg") == {"turkey": 0.25, "global": 2.0}
    cells = clim.get("cells")
    assert isinstance(cells, list) and len(cells) > 81, "Expected 81 Türkiye + global cells"

    # Meta consistency checks
    assert meta.get("version") == VERSION
    assert meta.get("referencePeriod") == REFERENCE_PERIOD
    assert meta.get("generatedAt") == clim["generatedAt"]
    assert meta.get("cellCount") == len(cells)
    assert meta.get("turkeyProvinceCount") == 81
    assert meta.get("globalReferenceCount") == len(cells) - 81
    assert meta.get("globalReferenceCount") >= 60, "Expected at least 60 global reference cells"
    assert isinstance(meta.get("source"), str) and "ERA5" in meta["source"]
    assert isinstance(meta.get("license"), str) and "CC BY 4.0" in meta["license"]

    # Load authoritative 81 Türkiye province IDs from admin-index.json
    with admin_index_path.open("r", encoding="utf-8") as fh:
        admin_entries = json.load(fh)
    expected_tr_ids = {
        e["unitId"] for e in admin_entries if e.get("iso2") == "TR" and e.get("level") == 1
    }
    assert len(expected_tr_ids) == 81, (
        f"admin-index.json should have 81 TR provinces, got {len(expected_tr_ids)}"
    )

    by_id: dict[str, dict[str, Any]] = {}
    for cell in cells:
        cid = cell.get("id")
        assert isinstance(cid, str) and cid, f"Invalid cell id: {cid}"
        assert cid not in by_id, f"Duplicate cell id: {cid}"
        by_id[cid] = cell

        lat = cell.get("lat")
        lon = cell.get("lon")
        radius = cell.get("radiusKm")
        assert isinstance(lat, (int, float)) and -90.0 <= lat <= 90.0, f"[{cid}] Invalid lat: {lat}"
        assert isinstance(lon, (int, float)) and -180.0 <= lon <= 180.0, f"[{cid}] Invalid lon: {lon}"
        assert isinstance(radius, (int, float)) and radius > 0, f"[{cid}] Invalid radiusKm: {radius}"

        months = cell.get("months")
        assert isinstance(months, dict) and set(months.keys()) == {str(m) for m in range(1, 13)}, (
            f"[{cid}] Missing months: {set(months.keys()) if isinstance(months, dict) else type(months)}"
        )

        for m_str, stats in months.items():
            for key in ("tmaxP90", "tmaxP95", "tmaxP99", "tminP90", "tminP95"):
                val = stats.get(key)
                assert isinstance(val, (int, float)) and math.isfinite(val), (
                    f"[{cid}] month {m_str} invalid {key}: {val}"
                )
            assert stats["tmaxP90"] <= stats["tmaxP95"] <= stats["tmaxP99"], (
                f"[{cid}] month {m_str} tmax non-monotonic: {stats}"
            )
            assert stats["tminP90"] <= stats["tminP95"], (
                f"[{cid}] month {m_str} tmin non-monotonic: {stats}"
            )
            assert stats["tminP90"] <= stats["tmaxP90"], (
                f"[{cid}] month {m_str} tminP90 > tmaxP90: {stats}"
            )
            assert -60.0 <= stats["tminP90"] <= 45.0, (
                f"[{cid}] month {m_str} tminP90 out of physical range: {stats['tminP90']}"
            )
            assert -50.0 <= stats["tmaxP99"] <= 60.0, (
                f"[{cid}] month {m_str} tmaxP99 out of physical range: {stats['tmaxP99']}"
            )

    missing_tr = sorted(expected_tr_ids - set(by_id.keys()))
    assert not missing_tr, f"Missing Türkiye provinces: {missing_tr}"

    # Domain realism sanity checks (real 1991-2020 reanalysis climatology)
    ankara = by_id["TR:06"]["months"]
    assert ankara["7"]["tmaxP95"] > 32.0, f"Ankara July tmaxP95 too low: {ankara['7']}"
    assert ankara["1"]["tmaxP95"] < 16.0, f"Ankara Jan tmaxP95 too high: {ankara['1']}"
    assert ankara["12"]["tmaxP95"] < 18.0, f"Ankara Dec tmaxP95 too high: {ankara['12']}"
    assert ankara["7"]["tmaxP95"] - ankara["1"]["tmaxP95"] > 18.0, (
        f"Ankara seasonal amplitude unrealistic: Jul={ankara['7']['tmaxP95']}, Jan={ankara['1']['tmaxP95']}"
    )

    adana = by_id["TR:01"]["months"]
    assert adana["7"]["tmaxP95"] > 34.0, f"Adana July tmaxP95 too low: {adana['7']}"
    assert adana["1"]["tmaxP95"] > ankara["1"]["tmaxP95"], (
        f"Adana Jan tmaxP95 should exceed Ankara: Adana={adana['1']['tmaxP95']} vs Ankara={ankara['1']['tmaxP95']}"
    )

    erzurum = by_id["TR:25"]["months"]
    assert erzurum["1"]["tminP90"] < 0.0, f"Erzurum Jan tminP90 should be below 0°C: {erzurum['1']}"

    # Southern hemisphere seasonality sanity check (Australia)
    if "AU" in by_id:
        au = by_id["AU"]["months"]
        assert au["1"]["tmaxP95"] > au["7"]["tmaxP95"] + 5.0, (
            f"Australia southern-hemisphere seasonality failed: Jan={au['1']['tmaxP95']}, Jul={au['7']['tmaxP95']}"
        )

    print("[verify] ALL CHECKS PASSED:", flush=True)
    print(
        f"  - Cells: {len(cells)} total (81/81 Türkiye provinces + {len(cells) - 81} global/Tier-2 reference cells)",
        flush=True,
    )
    if "providerBreakdown" in meta:
        print(f"  - Provider breakdown: {meta['providerBreakdown']}", flush=True)
    print(f"  - Ankara (TR:06) Jul: {ankara['7']}", flush=True)
    print(f"  - Ankara (TR:06) Dec: {ankara['12']}", flush=True)
    print(f"  - Ankara (TR:06) Jan: {ankara['1']}", flush=True)
    print(f"  - Adana  (TR:01) Jul: {adana['7']}", flush=True)
    print(f"  - Erzurum(TR:25) Jan: {erzurum['1']}", flush=True)
    if "AU" in by_id:
        print(
            f"  - Australia (AU) Jan/Jul tmaxP95: {by_id['AU']['months']['1']['tmaxP95']} / {by_id['AU']['months']['7']['tmaxP95']}",
            flush=True,
        )
    print(
        f"  - File sizes: climatology_v1.json={clim_path.stat().st_size:,} B, meta.json={meta_path.stat().st_size:,} B",
        flush=True,
    )


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    repo_root = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(
        description="Build and verify Aeolus M3 pre-baked ERA5 1991-2020 climatology artifacts."
    )
    parser.add_argument(
        "--admin-index",
        type=Path,
        default=repo_root / "data" / "generated" / "boundaries" / "admin-index.json",
        help="Path to M2 admin-index.json containing Türkiye ADM1 and global repPoints.",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=repo_root / "data" / "generated" / "era5",
        help="Output directory for climatology_v1.json and meta.json.",
    )
    parser.add_argument(
        "--cache-dir",
        type=Path,
        default=Path(__file__).resolve().parent / ".cache",
        help="Directory for caching per-cell monthly percentiles across runs.",
    )
    parser.add_argument(
        "--provider",
        choices=("auto", "open-meteo", "nasa-power"),
        default="auto",
        help="Reanalysis source: 'auto' (Open-Meteo ERA5 with NASA POWER MERRA-2 quota fallback), "
        "'open-meteo' (strict ERA5 only), or 'nasa-power' (NASA POWER MERRA-2 only).",
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=8,
        help="Number of coordinates per Open-Meteo Archive request (default: 8).",
    )
    parser.add_argument(
        "--sleep",
        type=float,
        default=1.2,
        help="Seconds to sleep between Open-Meteo API batches (default: 1.2).",
    )
    parser.add_argument(
        "--nasa-workers",
        type=int,
        default=6,
        help="Concurrent workers for NASA POWER MERRA-2 fallback requests (default: 6).",
    )
    parser.add_argument(
        "--no-cache",
        action="store_true",
        help="Ignore cached per-cell monthly stats and refetch from source.",
    )
    parser.add_argument(
        "--verify",
        action="store_true",
        help="Verify existing artifacts in --out-dir without fetching from API.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.verify:
        verify_artifacts(args.out_dir, args.admin_index)
        return 0

    build_climatology(
        admin_index_path=args.admin_index,
        out_dir=args.out_dir,
        cache_dir=args.cache_dir,
        provider=args.provider,
        batch_size=max(1, args.batch_size),
        sleep_s=max(0.0, args.sleep),
        nasa_workers=max(1, args.nasa_workers),
        use_cache=not args.no_cache,
    )
    verify_artifacts(args.out_dir, args.admin_index)
    return 0


if __name__ == "__main__":
    sys.exit(main())
