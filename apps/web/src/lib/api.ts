import {
  quantizeCoord,
  type AdminUnitDetailResponse,
  type AdminUnitRecord,
  type BatchHazardRequest,
  type BatchHazardResponse,
  type BoundariesManifest,
  type GeocodeResponse,
  type Horizon,
  type LanguageCode,
  type PointHazardResponse,
  type PoisResponse,
  type SystemStatusResponse,
  type Tier1ContextResponse,
} from '@aeolus/shared-types';

export interface BoundaryChildrenResponse {
  parentId: string;
  count: number;
  items: AdminUnitRecord[];
}

export interface PointHazardQueryParams {
  lat: number;
  lon: number;
  horizon: Horizon;
  iso2?: string | null;
  prov?: string | null;
  name?: string | null;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    throw new ApiError(response.status, `Request failed with status ${response.status}`);
  }

  return (await response.json()) as T;
}

export function fetchBoundariesManifest(signal?: AbortSignal): Promise<BoundariesManifest> {
  return fetchJson<BoundariesManifest>('/api/v1/boundaries/manifest', { signal });
}

export function fetchBoundaryChildren(
  parentId: string | null,
  signal?: AbortSignal
): Promise<BoundaryChildrenResponse> {
  const query = parentId ? `?parentId=${encodeURIComponent(parentId)}` : '';
  return fetchJson<BoundaryChildrenResponse>(`/api/v1/boundaries/children${query}`, { signal });
}

export function fetchBoundaryUnit(
  unitId: string,
  signal?: AbortSignal
): Promise<AdminUnitDetailResponse> {
  return fetchJson<AdminUnitDetailResponse>(
    `/api/v1/boundaries/unit/${encodeURIComponent(unitId)}`,
    { signal }
  );
}

export function fetchGeocode(
  query: string,
  lang: LanguageCode,
  signal?: AbortSignal
): Promise<GeocodeResponse> {
  const params = new URLSearchParams({ q: query, lang });
  return fetchJson<GeocodeResponse>(`/api/v1/geocode?${params.toString()}`, { signal });
}

/**
 * Fetches normalized live hazard metrics for a point.
 * ALWAYS quantizes coordinates client-side (~1.5 km grid) before leaving the browser.
 * NEVER accepts or sends any PersonalProfile fields.
 */
export function fetchPointHazard(
  params: PointHazardQueryParams,
  signal?: AbortSignal
): Promise<PointHazardResponse> {
  const snapped = quantizeCoord(params.lat, params.lon);
  const qs = new URLSearchParams({
    lat: String(snapped.lat),
    lon: String(snapped.lon),
    horizon: params.horizon,
  });

  if (params.iso2) {
    qs.set('iso', params.iso2.toUpperCase());
  }
  if (params.prov) {
    qs.set('prov', params.prov);
  }
  if (params.name) {
    qs.set('name', params.name);
  }

  return fetchJson<PointHazardResponse>(`/api/v1/hazard/point?${qs.toString()}`, { signal });
}

/**
 * Fetches normalized hazard metrics for visible child units in the active drill-down level.
 * Quantizes every unit coordinate client-side before sending and never sends profile fields.
 */
export function fetchBatchHazard(
  request: BatchHazardRequest,
  signal?: AbortSignal
): Promise<BatchHazardResponse> {
  const sanitizedUnits = request.units.slice(0, 100).map((unit) => {
    const snapped = quantizeCoord(unit.lat, unit.lon);
    return {
      unitId: unit.unitId,
      lat: snapped.lat,
      lon: snapped.lon,
      ...(unit.iso2 ? { iso2: unit.iso2.toUpperCase() } : {}),
    };
  });

  return fetchJson<BatchHazardResponse>('/api/v1/hazard/batch', {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      horizon: request.horizon,
      units: sanitizedUnits,
    }),
  });
}

export function fetchTier1Context(
  params: { lat: number; lon: number; iso2?: string | null },
  signal?: AbortSignal
): Promise<Tier1ContextResponse> {
  const snapped = quantizeCoord(params.lat, params.lon);
  const qs = new URLSearchParams({
    lat: String(snapped.lat),
    lon: String(snapped.lon),
  });
  if (params.iso2) {
    qs.set('iso', params.iso2.toUpperCase());
  }
  return fetchJson<Tier1ContextResponse>(`/api/v1/tier1/context?${qs.toString()}`, { signal });
}

export function fetchPois(
  params: { lat: number; lon: number; radius?: number },
  signal?: AbortSignal
): Promise<PoisResponse> {
  const snapped = quantizeCoord(params.lat, params.lon);
  const clampedRadius = Math.max(500, Math.min(5000, Math.round(params.radius ?? 3000)));
  const qs = new URLSearchParams({
    lat: String(snapped.lat),
    lon: String(snapped.lon),
    radius: String(clampedRadius),
  });
  return fetchJson<PoisResponse>(`/api/v1/pois?${qs.toString()}`, { signal });
}

export function fetchSystemStatus(signal?: AbortSignal): Promise<SystemStatusResponse> {
  return fetchJson<SystemStatusResponse>('/api/v1/status', { signal });
}
