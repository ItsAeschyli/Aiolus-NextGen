import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  quantizeCoord,
  type AdminUnitRecord,
  type HazardId,
  type Horizon,
  type HorizonSeriesPoint,
  type LanguageCode,
  type OverallRiskResult,
  type PersonalProfile,
  type PointHazardResponse,
  type RiskLevel,
  type SavedPlaceSnapshot,
} from '@aiolus/shared-types';
import { evaluateAllHazards } from '@aiolus/scoring';
import { getSnapshot, saveSnapshot } from '../db/indexedDb';
import {
  fetchBatchHazard,
  fetchPointHazard,
  fetchPois,
  fetchSystemStatus,
  fetchTier1Context,
} from '../lib/api';
import type { ActiveHazard } from '../store/useAppStore';
import { scoreBatchUnits } from '../workers/batchScorer';

export interface UnitRiskScoreSummary {
  score: number | null;
  level: RiskLevel | null;
}

export function extractHazardSeries(
  series: readonly HorizonSeriesPoint[] | undefined,
  hazardId: HazardId
): number[] {
  if (!series || series.length === 0) return [];
  const extracted: number[] = [];
  for (const pt of series) {
    let val: number | null = null;
    if (hazardId === 'heat') {
      val = pt.apparentTempC ?? pt.tempC;
    } else if (hazardId === 'flood') {
      val = pt.precipMm;
    } else if (hazardId === 'air') {
      val = pt.pm25UgM3;
    } else if (hazardId === 'storm') {
      val = pt.windGustKmh;
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      extracted.push(val);
    }
  }
  return extracted;
}

export interface UsePointHazardOptions {
  lat: number | null;
  lon: number | null;
  iso2?: string | null;
  prov?: string | null;
  name?: string | null;
  horizon: Horizon;
  language: LanguageCode;
  profile: PersonalProfile | null;
  savedPlaceId?: string | null;
  isOnline?: boolean;
  enabled?: boolean;
}

export function usePointHazard({
  lat,
  lon,
  iso2,
  prov,
  name,
  horizon,
  language,
  profile,
  savedPlaceId = null,
  isOnline = true,
  enabled = true,
}: UsePointHazardOptions) {
  const [offlineSnapshot, setOfflineSnapshot] = useState<SavedPlaceSnapshot | null>(null);

  const snapped = useMemo(() => {
    if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      return null;
    }
    return quantizeCoord(lat, lon);
  }, [lat, lon]);

  const query = useQuery({
    queryKey: [
      'hazard',
      'point',
      snapped?.cellId ?? 'none',
      horizon,
      iso2 ?? '',
      prov ?? '',
      name ?? '',
    ],
    queryFn: ({ signal }) =>
      fetchPointHazard(
        {
          lat: snapped!.lat,
          lon: snapped!.lon,
          horizon,
          iso2,
          prov,
          name,
        },
        signal
      ),
    enabled: enabled && isOnline && snapped !== null,
    staleTime: 15 * 60_000,
    retry: isOnline ? 1 : 0,
  });

  // Automatically cache live snapshots for saved places into IndexedDB for M7 offline viewing
  useEffect(() => {
    if (!savedPlaceId || !query.data) return;
    void saveSnapshot({
      placeId: savedPlaceId,
      horizon,
      savedAt: new Date().toISOString(),
      pointData: query.data,
    }).catch(() => {
      // Ignore IndexedDB quota errors
    });
  }, [savedPlaceId, horizon, query.data]);

  // Load cached snapshot from IndexedDB when offline or network fetch fails
  useEffect(() => {
    let active = true;
    if (!savedPlaceId) {
      setOfflineSnapshot(null);
      return;
    }
    if (!isOnline || query.isError) {
      void getSnapshot(savedPlaceId)
        .then((snap) => {
          if (active) setOfflineSnapshot(snap);
        })
        .catch(() => {
          if (active) setOfflineSnapshot(null);
        });
    } else if (query.data) {
      setOfflineSnapshot(null);
    }
    return () => {
      active = false;
    };
  }, [savedPlaceId, isOnline, query.isError, query.data]);

  const isOfflineFallback = Boolean((!isOnline || (query.isError && !query.data)) && offlineSnapshot);
  const resolvedData: PointHazardResponse | undefined =
    query.data ?? (isOfflineFallback ? offlineSnapshot?.pointData : undefined);

  const evaluation = useMemo<OverallRiskResult | null>(() => {
    if (!resolvedData) return null;
    return evaluateAllHazards(resolvedData.hazards, {
      profile,
      warnings: resolvedData.warnings,
      warningState: resolvedData.warningState,
      language,
    });
  }, [resolvedData, profile, language]);

  return {
    ...query,
    data: resolvedData,
    evaluation,
    isOfflineFallback,
    offlineSnapshotAt: isOfflineFallback ? (offlineSnapshot?.savedAt ?? null) : null,
  };
}

const PRIORITY_WORLD_ISOS = new Set([
  'TR',
  'US',
  'DE',
  'FR',
  'GB',
  'IT',
  'ES',
  'GR',
  'JP',
  'BR',
  'IN',
  'CN',
  'AU',
  'CA',
  'MX',
  'EG',
  'SA',
  'ZA',
  'PL',
  'UA',
  'RO',
  'BG',
  'NL',
  'SE',
  'NO',
  'CH',
  'AT',
  'PT',
  'KR',
  'ID',
  'AR',
  'CY',
]);

export function selectUnitsForBatch(units: readonly AdminUnitRecord[]): AdminUnitRecord[] {
  if (units.length <= 85) {
    return [...units];
  }
  const prioritized = units.filter((u) => u.tier <= 2 || PRIORITY_WORLD_ISOS.has(u.iso2));
  const rest = units.filter((u) => !prioritized.includes(u));
  return [...prioritized, ...rest].slice(0, 60);
}

export interface UseBatchHazardOptions {
  units: readonly AdminUnitRecord[];
  horizon: Horizon;
  activeHazard: ActiveHazard;
  language: LanguageCode;
  profile: PersonalProfile | null;
  enabled?: boolean;
}

export function useBatchHazard({
  units,
  horizon,
  activeHazard,
  language,
  profile,
  enabled = true,
}: UseBatchHazardOptions) {
  const targetUnits = useMemo(() => selectUnitsForBatch(units), [units]);
  const batchKey = useMemo(
    () => targetUnits.map((u) => u.unitId).join(','),
    [targetUnits]
  );

  const query = useQuery({
    queryKey: ['hazard', 'batch', horizon, batchKey],
    queryFn: ({ signal }) =>
      fetchBatchHazard(
        {
          horizon,
          units: targetUnits.map((u) => ({
            unitId: u.unitId,
            lat: u.repPoint[1],
            lon: u.repPoint[0],
            iso2: u.iso2,
          })),
        },
        signal
      ),
    enabled: enabled && targetUnits.length > 0,
    staleTime: 15 * 60_000,
    retry: 0,
  });

  const [evaluatedMap, setEvaluatedMap] = useState<Record<string, OverallRiskResult>>({});

  // Score batch items via batchScorer (offloads to Web Worker automatically when > 50 units)
  useEffect(() => {
    let cancelled = false;
    const items = query.data?.items;
    if (!items || items.length === 0) {
      setEvaluatedMap({});
      return;
    }

    void scoreBatchUnits(items, { profile, language })
      .then(({ results }) => {
        if (!cancelled) {
          setEvaluatedMap(results);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setEvaluatedMap({});
        }
      });

    return () => {
      cancelled = true;
    };
  }, [query.data, profile, language]);

  const unitScores = useMemo<Record<string, UnitRiskScoreSummary>>(() => {
    const scores: Record<string, UnitRiskScoreSummary> = {};
    for (const [unitId, evaluated] of Object.entries(evaluatedMap)) {
      if (activeHazard === 'overall') {
        scores[unitId] = {
          score: evaluated.overallScore,
          level: evaluated.overallLevel,
        };
      } else {
        const hResult = evaluated.hazards[activeHazard];
        scores[unitId] = {
          score: hResult?.score ?? null,
          level: hResult?.level ?? null,
        };
      }
    }
    return scores;
  }, [evaluatedMap, activeHazard]);

  return {
    ...query,
    unitScores,
    evaluatedMap,
  };
}

export function useTier1Context(params: {
  lat: number | null;
  lon: number | null;
  iso2?: string | null;
  enabled?: boolean;
}) {
  const snapped = useMemo(() => {
    if (params.lat === null || params.lon === null) return null;
    return quantizeCoord(params.lat, params.lon);
  }, [params.lat, params.lon]);

  return useQuery({
    queryKey: ['tier1', 'context', snapped?.cellId ?? 'none', params.iso2 ?? ''],
    queryFn: ({ signal }) =>
      fetchTier1Context(
        { lat: snapped!.lat, lon: snapped!.lon, iso2: params.iso2 },
        signal
      ),
    enabled: Boolean(params.enabled && snapped),
    staleTime: 30 * 60_000,
    retry: 0,
  });
}

export function usePois(params: {
  lat: number | null;
  lon: number | null;
  radius?: number;
  enabled?: boolean;
}) {
  const snapped = useMemo(() => {
    if (params.lat === null || params.lon === null) return null;
    return quantizeCoord(params.lat, params.lon);
  }, [params.lat, params.lon]);

  return useQuery({
    queryKey: ['tier1', 'pois', snapped?.cellId ?? 'none', params.radius ?? 3000],
    queryFn: ({ signal }) =>
      fetchPois(
        { lat: snapped!.lat, lon: snapped!.lon, radius: params.radius ?? 3000 },
        signal
      ),
    enabled: Boolean(params.enabled && snapped),
    staleTime: 30 * 60_000,
    retry: 0,
  });
}

export function useSystemStatus(enabled = true) {
  return useQuery({
    queryKey: ['system', 'status'],
    queryFn: ({ signal }) => fetchSystemStatus(signal),
    enabled,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
}
