import { useEffect, useRef, useState } from 'react';
import maplibregl, {
  type ExpressionSpecification,
  type FilterSpecification,
  type Map as MapLibreMap,
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Protocol } from 'pmtiles';
import { useTranslation } from 'react-i18next';
import type {
  DetailMode,
  MapProjectionMode,
  RiskLevel,
  ThemeMode,
  Tier1LayerId,
  Tier1LayerStatus,
} from '@aeolus/shared-types';
import type { UnitRiskScoreSummary } from '../hooks/useHazardData';
import type { SelectedPoint } from '../store/useAppStore';
import { EmptyState } from './EmptyState';
import { RiskShapeIcon } from './RiskShapeIcon';
import './GlobeMap.css';

let pmtilesProtocolRegistered = false;

function ensurePmtilesProtocol(): void {
  if (pmtilesProtocolRegistered) return;
  try {
    const protocol = new Protocol();
    maplibregl.addProtocol('pmtiles', protocol.tile);
    pmtilesProtocolRegistered = true;
  } catch {
    // Ignore if already registered
  }
}

function isWebGLAvailable(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false });
    return Boolean(gl);
  } catch {
    return false;
  }
}

function prefersReducedMotion(): boolean {
  try {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

function readTokenColor(name: string): string {
  if (typeof window === 'undefined') return '';
  return window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function getBasemapUrl(theme: ThemeMode): string {
  if (theme === 'dark') {
    return import.meta.env.VITE_BASEMAP_STYLE_DARK || 'https://tiles.openfreemap.org/styles/dark';
  }
  return import.meta.env.VITE_BASEMAP_STYLE_LIGHT || 'https://tiles.openfreemap.org/styles/positron';
}

function createInlineFallbackStyle(): StyleSpecification {
  const bgColor = readTokenColor('--bg') || 'canvas';
  return {
    version: 8,
    name: 'Aeolus Local Token Fallback',
    sources: {},
    layers: [
      {
        id: 'aeolus-background',
        type: 'background',
        paint: {
          'background-color': bgColor,
        },
      },
    ],
  };
}

async function resolveMapStyle(theme: ThemeMode, signal: AbortSignal): Promise<{
  style: StyleSpecification;
  usedFallback: boolean;
}> {
  const styleUrl = getBasemapUrl(theme);
  const timeoutController = new AbortController();
  const timer = window.setTimeout(() => timeoutController.abort(), 3200);

  const onAbort = () => timeoutController.abort();
  signal.addEventListener('abort', onAbort, { once: true });

  try {
    const res = await fetch(styleUrl, {
      signal: timeoutController.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return { style: createInlineFallbackStyle(), usedFallback: true };
    }
    const json = (await res.json()) as StyleSpecification;
    if (!json || typeof json !== 'object' || !Array.isArray(json.layers)) {
      return { style: createInlineFallbackStyle(), usedFallback: true };
    }
    return { style: json, usedFallback: false };
  } catch {
    return { style: createInlineFallbackStyle(), usedFallback: true };
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

const ADM0_SOURCE = 'aeolus-adm0';
const ADM1_SOURCE = 'aeolus-adm1';
const ADM2_SOURCE = 'aeolus-adm2-tr';
const POINT_SOURCE = 'aeolus-selected-point';
const RASTER_DEM_SOURCE = 'aeolus-raster-dem-slope';
const RASTER_GIBS_SOURCE = 'aeolus-raster-nasa-gibs-lst';
const RASTER_S3_SOURCE = 'aeolus-raster-sentinel3-lst';

const ADM0_FILL = 'aeolus-adm0-fill';
const ADM0_LINE = 'aeolus-adm0-line';
const ADM0_SELECTED_LINE = 'aeolus-adm0-selected-line';
const ADM1_FILL = 'aeolus-adm1-fill';
const ADM1_LINE = 'aeolus-adm1-line';
const ADM1_SELECTED_LINE = 'aeolus-adm1-selected-line';
const ADM2_FILL = 'aeolus-adm2-fill';
const ADM2_LINE = 'aeolus-adm2-line';
const ADM2_SELECTED_LINE = 'aeolus-adm2-selected-line';
const POINT_LAYER = 'aeolus-selected-point-circle';
const RASTER_DEM_LAYER = 'aeolus-raster-dem-slope-layer';
const RASTER_GIBS_LAYER = 'aeolus-raster-nasa-gibs-lst-layer';
const RASTER_S3_LAYER = 'aeolus-raster-sentinel3-lst-layer';

function getYesterdayUtcIsoDate(): string {
  const d = new Date(Date.now() - 86_400_000);
  return d.toISOString().slice(0, 10);
}

function resolveTileUrlTemplate(template: string): string {
  const yesterday = getYesterdayUtcIsoDate();
  const replaced = template
    .replace(/\{date\}/gi, yesterday)
    .replace(/\{yesterday\}/gi, yesterday);
  if (replaced.startsWith('http://') || replaced.startsWith('https://')) {
    return replaced;
  }
  return `${window.location.origin}${replaced.startsWith('/') ? '' : '/'}${replaced}`;
}

function buildChoroplethFillColorExpression(fallbackColor: string): ExpressionSpecification {
  const risk1 = readTokenColor('--risk-1') || fallbackColor;
  const risk2 = readTokenColor('--risk-2') || fallbackColor;
  const risk3 = readTokenColor('--risk-3') || fallbackColor;
  const risk4 = readTokenColor('--risk-4') || fallbackColor;
  const risk5 = readTokenColor('--risk-5') || fallbackColor;
  const unavailable = readTokenColor('--unavailable') || fallbackColor;
  const hoverAccent = readTokenColor('--primary-hover') || fallbackColor;

  return [
    'case',
    ['boolean', ['feature-state', 'hover'], false],
    [
      'match',
      ['coalesce', ['feature-state', 'riskLevel'], -1],
      1,
      risk1,
      2,
      risk2,
      3,
      risk3,
      4,
      risk4,
      5,
      risk5,
      0,
      unavailable,
      hoverAccent,
    ],
    [
      'match',
      ['coalesce', ['feature-state', 'riskLevel'], -1],
      1,
      risk1,
      2,
      risk2,
      3,
      risk3,
      4,
      risk4,
      5,
      risk5,
      0,
      unavailable,
      fallbackColor,
    ],
  ];
}

function buildChoroplethFillOpacityExpression(baseOpacity: number): ExpressionSpecification {
  return [
    'case',
    ['boolean', ['feature-state', 'hover'], false],
    0.58,
    ['>', ['coalesce', ['feature-state', 'riskLevel'], -1], 0],
    0.42,
    ['==', ['coalesce', ['feature-state', 'riskLevel'], -1], 0],
    0.26,
    baseOpacity,
  ];
}

function addBoundarySourcesAndLayers(map: MapLibreMap): void {
  const origin = window.location.origin;
  const primaryColor = readTokenColor('--primary');
  const primaryHoverColor = readTokenColor('--primary-hover');
  const borderColor = readTokenColor('--border');
  const surface2Color = readTokenColor('--surface-2');
  const primaryInkColor = readTokenColor('--primary-ink');

  if (!map.getSource(ADM0_SOURCE)) {
    map.addSource(ADM0_SOURCE, {
      type: 'vector',
      url: `pmtiles://${origin}/api/v1/tiles/adm0.pmtiles`,
      promoteId: 'unitId',
    });
  }
  if (!map.getSource(ADM1_SOURCE)) {
    map.addSource(ADM1_SOURCE, {
      type: 'vector',
      url: `pmtiles://${origin}/api/v1/tiles/adm1.pmtiles`,
      promoteId: 'unitId',
    });
  }
  if (!map.getSource(ADM2_SOURCE)) {
    map.addSource(ADM2_SOURCE, {
      type: 'vector',
      url: `pmtiles://${origin}/api/v1/tiles/adm2_tr.pmtiles`,
      promoteId: 'unitId',
    });
  }
  if (!map.getSource(POINT_SOURCE)) {
    map.addSource(POINT_SOURCE, {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });
  }

  if (!map.getLayer(ADM0_FILL)) {
    map.addLayer({
      id: ADM0_FILL,
      type: 'fill',
      source: ADM0_SOURCE,
      'source-layer': 'adm0',
      paint: {
        'fill-color': buildChoroplethFillColorExpression(surface2Color),
        'fill-opacity': buildChoroplethFillOpacityExpression(0.18),
      },
    });
  }

  if (!map.getLayer(ADM0_LINE)) {
    map.addLayer({
      id: ADM0_LINE,
      type: 'line',
      source: ADM0_SOURCE,
      'source-layer': 'adm0',
      paint: {
        'line-color': borderColor,
        'line-width': [
          'case',
          ['boolean', ['feature-state', 'hover'], false],
          2.2,
          1.1,
        ],
      },
    });
  }

  if (!map.getLayer(ADM0_SELECTED_LINE)) {
    map.addLayer({
      id: ADM0_SELECTED_LINE,
      type: 'line',
      source: ADM0_SOURCE,
      'source-layer': 'adm0',
      filter: ['==', ['get', 'unitId'], '__none__'],
      paint: {
        'line-color': primaryColor,
        'line-width': 2.5,
      },
    });
  }

  if (!map.getLayer(ADM1_FILL)) {
    map.addLayer({
      id: ADM1_FILL,
      type: 'fill',
      source: ADM1_SOURCE,
      'source-layer': 'adm1',
      layout: { visibility: 'none' },
      paint: {
        'fill-color': buildChoroplethFillColorExpression(primaryColor),
        'fill-opacity': buildChoroplethFillOpacityExpression(0.14),
      },
    });
  }

  if (!map.getLayer(ADM1_LINE)) {
    map.addLayer({
      id: ADM1_LINE,
      type: 'line',
      source: ADM1_SOURCE,
      'source-layer': 'adm1',
      layout: { visibility: 'none' },
      paint: {
        'line-color': primaryColor,
        'line-width': [
          'case',
          ['boolean', ['feature-state', 'hover'], false],
          2.4,
          1.2,
        ],
      },
    });
  }

  if (!map.getLayer(ADM1_SELECTED_LINE)) {
    map.addLayer({
      id: ADM1_SELECTED_LINE,
      type: 'line',
      source: ADM1_SOURCE,
      'source-layer': 'adm1',
      filter: ['==', ['get', 'unitId'], '__none__'],
      paint: {
        'line-color': primaryColor,
        'line-width': 2.8,
      },
    });
  }

  if (!map.getLayer(ADM2_FILL)) {
    map.addLayer({
      id: ADM2_FILL,
      type: 'fill',
      source: ADM2_SOURCE,
      'source-layer': 'adm2',
      layout: { visibility: 'none' },
      paint: {
        'fill-color': buildChoroplethFillColorExpression(primaryColor),
        'fill-opacity': buildChoroplethFillOpacityExpression(0.16),
      },
    });
  }

  if (!map.getLayer(ADM2_LINE)) {
    map.addLayer({
      id: ADM2_LINE,
      type: 'line',
      source: ADM2_SOURCE,
      'source-layer': 'adm2',
      layout: { visibility: 'none' },
      paint: {
        'line-color': primaryColor,
        'line-width': [
          'case',
          ['boolean', ['feature-state', 'hover'], false],
          2.4,
          1.2,
        ],
      },
    });
  }

  if (!map.getLayer(ADM2_SELECTED_LINE)) {
    map.addLayer({
      id: ADM2_SELECTED_LINE,
      type: 'line',
      source: ADM2_SOURCE,
      'source-layer': 'adm2',
      filter: ['==', ['get', 'unitId'], '__none__'],
      paint: {
        'line-color': primaryHoverColor,
        'line-width': 3,
      },
    });
  }

  if (!map.getLayer(POINT_LAYER)) {
    map.addLayer({
      id: POINT_LAYER,
      type: 'circle',
      source: POINT_SOURCE,
      paint: {
        'circle-radius': 7,
        'circle-color': primaryColor,
        'circle-stroke-color': primaryInkColor,
        'circle-stroke-width': 2.5,
      },
    });
  }
}

function syncRasterOverlays(
  map: MapLibreMap,
  activeRasterLayers: readonly Tier1LayerId[],
  tier1Layers: readonly Tier1LayerStatus[]
): void {
  const origin = window.location.origin;
  const beforeLayer = map.getLayer(ADM0_LINE) ? ADM0_LINE : undefined;

  // 1. Tier-1 Türkiye DEM Slope
  const showDemSlope = activeRasterLayers.includes('dem_slope');
  if (showDemSlope) {
    if (!map.getSource(RASTER_DEM_SOURCE)) {
      map.addSource(RASTER_DEM_SOURCE, {
        type: 'raster',
        tiles: [`${origin}/api/v1/tiles/raster/dem_slope/{z}/{x}/{y}.png`],
        tileSize: 256,
        bounds: [25.5, 35.8, 44.8, 42.2],
        minzoom: 4,
        maxzoom: 6,
      });
    }
    if (!map.getLayer(RASTER_DEM_LAYER)) {
      map.addLayer(
        {
          id: RASTER_DEM_LAYER,
          type: 'raster',
          source: RASTER_DEM_SOURCE,
          paint: { 'raster-opacity': 0.56 },
        },
        beforeLayer
      );
    } else {
      map.setLayoutProperty(RASTER_DEM_LAYER, 'visibility', 'visible');
    }
  } else if (map.getLayer(RASTER_DEM_LAYER)) {
    map.setLayoutProperty(RASTER_DEM_LAYER, 'visibility', 'none');
  }

  // 2. Global Keyless NASA GIBS MODIS Terra Daytime LST
  const showNasaGibs = activeRasterLayers.includes('nasa_gibs_lst');
  const gibsMeta = tier1Layers.find((l) => l.id === 'nasa_gibs_lst');
  if (showNasaGibs) {
    const defaultGibsTemplate = `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_Land_Surface_Temp_Day/default/${getYesterdayUtcIsoDate()}/GoogleMapsCompatible_Level7/{z}/{y}/{x}.png`;
    const gibsTileUrl = gibsMeta?.tileTemplate
      ? resolveTileUrlTemplate(gibsMeta.tileTemplate)
      : defaultGibsTemplate;

    if (!map.getSource(RASTER_GIBS_SOURCE)) {
      map.addSource(RASTER_GIBS_SOURCE, {
        type: 'raster',
        tiles: [gibsTileUrl],
        tileSize: 256,
        minzoom: gibsMeta?.minZoom ?? 1,
        maxzoom: gibsMeta?.maxZoom ?? 7,
      });
    }
    if (!map.getLayer(RASTER_GIBS_LAYER)) {
      map.addLayer(
        {
          id: RASTER_GIBS_LAYER,
          type: 'raster',
          source: RASTER_GIBS_SOURCE,
          paint: { 'raster-opacity': 0.58 },
        },
        beforeLayer
      );
    } else {
      map.setLayoutProperty(RASTER_GIBS_LAYER, 'visibility', 'visible');
    }
  } else if (map.getLayer(RASTER_GIBS_LAYER)) {
    map.setLayoutProperty(RASTER_GIBS_LAYER, 'visibility', 'none');
  }

  // 3. Tier-1 Türkiye CDSE Sentinel-3 SLSTR LST (enabled when tileTemplate is available)
  const s3Meta = tier1Layers.find((l) => l.id === 'sentinel3_lst');
  const showS3 =
    activeRasterLayers.includes('sentinel3_lst') &&
    s3Meta?.availability === 'available' &&
    Boolean(s3Meta.tileTemplate);

  if (showS3 && s3Meta?.tileTemplate) {
    if (!map.getSource(RASTER_S3_SOURCE)) {
      map.addSource(RASTER_S3_SOURCE, {
        type: 'raster',
        tiles: [resolveTileUrlTemplate(s3Meta.tileTemplate)],
        tileSize: 256,
        bounds: s3Meta.bounds ?? [25.5, 35.8, 44.8, 42.2],
        minzoom: s3Meta.minZoom ?? 4,
        maxzoom: s3Meta.maxZoom ?? 6,
      });
    }
    if (!map.getLayer(RASTER_S3_LAYER)) {
      map.addLayer(
        {
          id: RASTER_S3_LAYER,
          type: 'raster',
          source: RASTER_S3_SOURCE,
          paint: { 'raster-opacity': 0.58 },
        },
        beforeLayer
      );
    } else {
      map.setLayoutProperty(RASTER_S3_LAYER, 'visibility', 'visible');
    }
  } else if (map.getLayer(RASTER_S3_LAYER)) {
    map.setLayoutProperty(RASTER_S3_LAYER, 'visibility', 'none');
  }
}

function syncBoundaryLayerVisibility(
  map: MapLibreMap,
  selectedCountryId: string | null,
  selectedAdm1Id: string | null,
  selectedAdm2Id: string | null,
  hasActiveChildren: boolean
): void {
  if (!map.getLayer(ADM0_FILL)) return;

  const showAdm0 = !selectedCountryId;
  const showAdm1 = Boolean(selectedCountryId && !selectedAdm1Id && hasActiveChildren);
  const showAdm2 = Boolean(selectedCountryId && selectedAdm1Id && (hasActiveChildren || selectedAdm2Id));

  map.setLayoutProperty(ADM0_FILL, 'visibility', showAdm0 ? 'visible' : 'none');
  map.setLayoutProperty(ADM0_LINE, 'visibility', showAdm0 ? 'visible' : 'none');
  map.setFilter(
    ADM0_SELECTED_LINE,
    (selectedCountryId
      ? ['==', ['get', 'unitId'], selectedCountryId]
      : ['==', ['get', 'unitId'], '__none__']) as FilterSpecification
  );

  map.setLayoutProperty(ADM1_FILL, 'visibility', showAdm1 ? 'visible' : 'none');
  map.setLayoutProperty(ADM1_LINE, 'visibility', showAdm1 ? 'visible' : 'none');
  if (selectedCountryId) {
    const adm1Filter = ['==', ['get', 'parentId'], selectedCountryId] as FilterSpecification;
    map.setFilter(ADM1_FILL, adm1Filter);
    map.setFilter(ADM1_LINE, adm1Filter);
  }
  map.setFilter(
    ADM1_SELECTED_LINE,
    (selectedAdm1Id
      ? ['==', ['get', 'unitId'], selectedAdm1Id]
      : ['==', ['get', 'unitId'], '__none__']) as FilterSpecification
  );

  map.setLayoutProperty(ADM2_FILL, 'visibility', showAdm2 ? 'visible' : 'none');
  map.setLayoutProperty(ADM2_LINE, 'visibility', showAdm2 ? 'visible' : 'none');
  if (selectedAdm1Id) {
    const adm2Filter = ['==', ['get', 'parentId'], selectedAdm1Id] as FilterSpecification;
    map.setFilter(ADM2_FILL, adm2Filter);
    map.setFilter(ADM2_LINE, adm2Filter);
  }
  map.setFilter(
    ADM2_SELECTED_LINE,
    (selectedAdm2Id
      ? ['==', ['get', 'unitId'], selectedAdm2Id]
      : ['==', ['get', 'unitId'], '__none__']) as FilterSpecification
  );
}

function applyChoroplethFeatureStates(
  map: MapLibreMap,
  unitScores: Record<string, UnitRiskScoreSummary>
): void {
  const entries = Object.entries(unitScores);
  if (entries.length === 0) return;

  for (const [unitId, summary] of entries) {
    const parts = unitId.split(':');
    const target =
      parts.length >= 3
        ? { source: ADM2_SOURCE, sourceLayer: 'adm2' }
        : parts.length === 2
          ? { source: ADM1_SOURCE, sourceLayer: 'adm1' }
          : { source: ADM0_SOURCE, sourceLayer: 'adm0' };

    if (!map.getSource(target.source)) continue;
    try {
      map.setFeatureState(
        { source: target.source, sourceLayer: target.sourceLayer, id: unitId },
        {
          riskLevel: summary.level ?? 0,
          riskScore: summary.score ?? -1,
        }
      );
    } catch {
      // Ignore if tile not yet loaded
    }
  }
}

function applyProjectionAndSky(map: MapLibreMap, projection: MapProjectionMode): void {
  try {
    map.setProjection({ type: projection });
    if (projection === 'globe') {
      map.setSky({
        'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 7, 0],
      });
    }
  } catch {
    // Ignore if style is still transitioning
  }
}

const LEGEND_ITEMS: ReadonlyArray<{ level: RiskLevel | 'unavailable'; key: string }> = [
  { level: 1, key: 'map.legend1' },
  { level: 2, key: 'map.legend2' },
  { level: 3, key: 'map.legend3' },
  { level: 4, key: 'map.legend4' },
  { level: 5, key: 'map.legend5' },
  { level: 'unavailable', key: 'map.legendUnavailable' },
];

export interface GlobeMapProps {
  theme: ThemeMode;
  projection: MapProjectionMode;
  detailMode: DetailMode;
  selectedCountryId: string | null;
  selectedAdm1Id: string | null;
  selectedAdm2Id: string | null;
  hasActiveChildren: boolean;
  activeBbox: [number, number, number, number] | null;
  selectedPoint: SelectedPoint | null;
  unitScores?: Record<string, UnitRiskScoreSummary>;
  activeRasterLayers?: readonly Tier1LayerId[];
  tier1Layers?: readonly Tier1LayerStatus[];
  onToggleRasterLayer?: (layerId: Tier1LayerId) => void;
  onToggleProjection: () => void;
  onSelectUnitId: (unitId: string) => void;
  onSelectPoint: (lat: number, lon: number) => void;
  onSwitchToList: () => void;
  onResetWorld: () => void;
}

export function GlobeMap({
  theme,
  projection,
  detailMode,
  selectedCountryId,
  selectedAdm1Id,
  selectedAdm2Id,
  hasActiveChildren,
  activeBbox,
  selectedPoint,
  unitScores = {},
  activeRasterLayers = [],
  tier1Layers = [],
  onToggleRasterLayer,
  onToggleProjection,
  onSelectUnitId,
  onSelectPoint,
  onSwitchToList,
  onResetWorld,
}: GlobeMapProps) {
  const { t, i18n } = useTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const styleReadyRef = useRef(false);
  const userInteractedRef = useRef(false);
  const hoveredRef = useRef<{ source: string; sourceLayer: string; id: string | number } | null>(
    null
  );

  const [webglSupported, setWebglSupported] = useState<boolean>(() => isWebGLAvailable());
  const [usedFallbackBasemap, setUsedFallbackBasemap] = useState(false);
  const [hoverInfo, setHoverInfo] = useState<{ label: string; unitId: string } | null>(null);

  const callbacksRef = useRef({ onSelectUnitId, onSelectPoint });
  callbacksRef.current = { onSelectUnitId, onSelectPoint };

  const unitScoresRef = useRef(unitScores);
  unitScoresRef.current = unitScores;

  const activeRasterRef = useRef(activeRasterLayers);
  activeRasterRef.current = activeRasterLayers;

  const tier1LayersRef = useRef(tier1Layers);
  tier1LayersRef.current = tier1Layers;

  const hierarchyRef = useRef({
    selectedCountryId,
    selectedAdm1Id,
    selectedAdm2Id,
    hasActiveChildren,
    projection,
  });
  hierarchyRef.current = {
    selectedCountryId,
    selectedAdm1Id,
    selectedAdm2Id,
    hasActiveChildren,
    projection,
  };

  useEffect(() => {
    if (!webglSupported || !containerRef.current) return;
    ensurePmtilesProtocol();

    const abortController = new AbortController();
    let mounted = true;
    let map: MapLibreMap | null = null;

    const init = async () => {
      const { style, usedFallback } = await resolveMapStyle(theme, abortController.signal);
      if (!mounted || !containerRef.current) return;
      setUsedFallbackBasemap(usedFallback);

      try {
        map = new maplibregl.Map({
          container: containerRef.current,
          style,
          center: [32, 34],
          zoom: 1.9,
          attributionControl: false,
          dragRotate: true,
        });
      } catch {
        setWebglSupported(false);
        return;
      }

      mapRef.current = map;

      map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');

      const stopAutoRotate = () => {
        userInteractedRef.current = true;
      };
      map.on('mousedown', stopAutoRotate);
      map.on('touchstart', stopAutoRotate);
      map.on('wheel', stopAutoRotate);
      map.on('dragstart', stopAutoRotate);

      map.on('error', () => {
        // Prevent uncaught MapLibre errors on transient network hiccups
      });

      map.on('style.load', () => {
        if (!map || !mounted) return;
        styleReadyRef.current = true;
        applyProjectionAndSky(map, hierarchyRef.current.projection);
        addBoundarySourcesAndLayers(map);
        syncRasterOverlays(map, activeRasterRef.current, tier1LayersRef.current);
        syncBoundaryLayerVisibility(
          map,
          hierarchyRef.current.selectedCountryId,
          hierarchyRef.current.selectedAdm1Id,
          hierarchyRef.current.selectedAdm2Id,
          hierarchyRef.current.hasActiveChildren
        );
        applyChoroplethFeatureStates(map, unitScoresRef.current);
      });

      const activeFillLayers = [ADM2_FILL, ADM1_FILL, ADM0_FILL];

      const clearHover = () => {
        if (hoveredRef.current && map && map.getSource(hoveredRef.current.source)) {
          try {
            map.setFeatureState(hoveredRef.current, { hover: false });
          } catch {
            // Ignore
          }
        }
        hoveredRef.current = null;
        setHoverInfo(null);
        if (map) {
          map.getCanvas().style.cursor = '';
        }
      };

      map.on('mousemove', (event) => {
        if (!map || !styleReadyRef.current) return;
        const queryLayers = activeFillLayers.filter(
          (id) => map?.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none'
        );
        if (queryLayers.length === 0) {
          clearHover();
          return;
        }
        const features = map.queryRenderedFeatures(event.point, { layers: queryLayers });
        const top = features[0];
        if (!top || top.id === undefined || !top.source || !top.sourceLayer) {
          clearHover();
          return;
        }

        if (
          hoveredRef.current &&
          (hoveredRef.current.id !== top.id || hoveredRef.current.source !== top.source)
        ) {
          clearHover();
        }

        hoveredRef.current = {
          source: top.source,
          sourceLayer: top.sourceLayer,
          id: top.id,
        };
        try {
          map.setFeatureState(hoveredRef.current, { hover: true });
        } catch {
          // Ignore
        }
        map.getCanvas().style.cursor = 'pointer';
        const props = top.properties as Record<string, unknown> | undefined;
        const label = typeof props?.name === 'string' ? props.name : String(top.id);
        const unitId = typeof props?.unitId === 'string' ? props.unitId : String(top.id);
        setHoverInfo({ label, unitId });
      });

      map.on('mouseout', clearHover);

      map.on('click', (event) => {
        if (!map || !styleReadyRef.current) return;
        userInteractedRef.current = true;

        const isShiftClick = Boolean(event.originalEvent?.shiftKey);
        if (isShiftClick) {
          callbacksRef.current.onSelectPoint(event.lngLat.lat, event.lngLat.lng);
          return;
        }

        const queryLayers = activeFillLayers.filter(
          (id) => map?.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none'
        );
        const features =
          queryLayers.length > 0
            ? map.queryRenderedFeatures(event.point, { layers: queryLayers })
            : [];
        const top = features[0];
        const props = top?.properties as Record<string, unknown> | undefined;
        const unitId = typeof props?.unitId === 'string' ? props.unitId : null;

        if (unitId) {
          callbacksRef.current.onSelectUnitId(unitId);
        } else {
          callbacksRef.current.onSelectPoint(event.lngLat.lat, event.lngLat.lng);
        }
      });
    };

    void init();

    return () => {
      mounted = false;
      abortController.abort();
      styleReadyRef.current = false;
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [webglSupported]);

  // Switch basemap style when Light/Dark theme changes
  const initialThemeRef = useRef(theme);
  useEffect(() => {
    if (initialThemeRef.current === theme) return;
    initialThemeRef.current = theme;
    const map = mapRef.current;
    if (!map) return;

    const controller = new AbortController();
    void resolveMapStyle(theme, controller.signal).then(({ style, usedFallback }) => {
      if (controller.signal.aborted || !mapRef.current) return;
      setUsedFallbackBasemap(usedFallback);
      styleReadyRef.current = false;
      mapRef.current.setStyle(style);
    });

    return () => controller.abort();
  }, [theme]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    applyProjectionAndSky(map, projection);
  }, [projection]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    syncRasterOverlays(map, activeRasterLayers, tier1Layers);
  }, [activeRasterLayers, tier1Layers]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    syncBoundaryLayerVisibility(
      map,
      selectedCountryId,
      selectedAdm1Id,
      selectedAdm2Id,
      hasActiveChildren
    );
  }, [selectedCountryId, selectedAdm1Id, selectedAdm2Id, hasActiveChildren]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    applyChoroplethFeatureStates(map, unitScores);
  }, [unitScores, selectedCountryId, selectedAdm1Id]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const duration = prefersReducedMotion() ? 0 : 700;

    if (activeBbox) {
      userInteractedRef.current = true;
      const [minLon, minLat, maxLon, maxLat] = activeBbox;
      if (
        Number.isFinite(minLon) &&
        Number.isFinite(minLat) &&
        Number.isFinite(maxLon) &&
        Number.isFinite(maxLat)
      ) {
        try {
          map.fitBounds(
            [
              [minLon, minLat],
              [maxLon, maxLat],
            ],
            { padding: 48, duration, maxZoom: 10 }
          );
        } catch {
          // Ignore invalid bounds
        }
      }
    } else if (!selectedCountryId && !selectedPoint) {
      try {
        map.easeTo({ center: [32, 34], zoom: 1.9, duration });
      } catch {
        // Ignore
      }
    }
  }, [activeBbox, selectedCountryId, selectedPoint]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    const source = map.getSource(POINT_SOURCE) as maplibregl.GeoJSONSource | undefined;
    if (!source) return;

    if (selectedPoint) {
      source.setData({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            geometry: {
              type: 'Point',
              coordinates: [selectedPoint.snappedLon, selectedPoint.snappedLat],
            },
            properties: {},
          },
        ],
      });
      const duration = prefersReducedMotion() ? 0 : 650;
      map.easeTo({
        center: [selectedPoint.snappedLon, selectedPoint.snappedLat],
        zoom: Math.max(map.getZoom(), 7),
        duration,
      });
    } else {
      source.setData({ type: 'FeatureCollection', features: [] });
    }
  }, [selectedPoint]);

  useEffect(() => {
    if (!webglSupported || projection !== 'globe' || selectedCountryId || prefersReducedMotion()) {
      return;
    }

    let frameId = 0;
    const step = () => {
      const map = mapRef.current;
      if (map && styleReadyRef.current && !userInteractedRef.current && map.getZoom() < 2.8) {
        const center = map.getCenter();
        map.setCenter([center.lng + 0.035, center.lat]);
      }
      if (!userInteractedRef.current) {
        frameId = window.requestAnimationFrame(step);
      }
    };

    frameId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(frameId);
  }, [webglSupported, projection, selectedCountryId]);

  const isGlobe = projection === 'globe';
  const hoveredScore = hoverInfo ? unitScores[hoverInfo.unitId] : undefined;
  const demLayerMeta = tier1Layers.find((l) => l.id === 'dem_slope');
  const gibsLayerMeta = tier1Layers.find((l) => l.id === 'nasa_gibs_lst');
  const s3LayerMeta = tier1Layers.find((l) => l.id === 'sentinel3_lst');
  const worldcoverMeta = tier1Layers.find((l) => l.id === 'worldcover');
  const isDemActive = activeRasterLayers.includes('dem_slope');
  const isGibsActive = activeRasterLayers.includes('nasa_gibs_lst');
  const isS3Active = activeRasterLayers.includes('sentinel3_lst');
  const isS3Available = Boolean(
    s3LayerMeta?.availability === 'available' && s3LayerMeta.tileTemplate
  );
  const isOutsideTier1 = Boolean(selectedCountryId && selectedCountryId !== 'TR');
  const showOverlayBar =
    detailMode === 'expert' || selectedCountryId === 'TR' || activeRasterLayers.length > 0;

  const formatLayerDate = (iso: string | null | undefined) =>
    iso
      ? new Date(iso).toLocaleDateString(i18n.language === 'tr' ? 'tr-TR' : 'en-US')
      : null;

  const demGeneratedLabel = formatLayerDate(demLayerMeta?.generatedAt);
  const gibsDateLabel = formatLayerDate(gibsLayerMeta?.generatedAt) ?? getYesterdayUtcIsoDate();
  const s3DateLabel = formatLayerDate(s3LayerMeta?.generatedAt);

  return (
    <section className="globe-map" aria-label={t('a11y.mapRegion')}>
      <div className="globe-map__toolbar">
        <button
          type="button"
          className={`globe-map__btn${isGlobe ? ' globe-map__btn--active' : ''}`}
          aria-pressed={isGlobe}
          aria-label={isGlobe ? t('map.toggleTo2d') : t('map.toggleTo3d')}
          data-testid="projection-toggle"
          onClick={onToggleProjection}
        >
          <span aria-hidden="true">{isGlobe ? '🌐' : '🗺'}</span>
          <span>{isGlobe ? t('map.projection3d') : t('map.projection2d')}</span>
        </button>

        {selectedCountryId && (
          <button
            type="button"
            className="globe-map__btn"
            onClick={onResetWorld}
          >
            {t('map.resetWorld')}
          </button>
        )}

        <p className="globe-map__hint">{t('map.clickHint')}</p>
      </div>

      {showOverlayBar && onToggleRasterLayer && (
        <div
          className="globe-map__overlays"
          role="group"
          aria-label={t('a11y.rasterOverlayControls')}
        >
          <button
            type="button"
            className={`globe-map__overlay-chip${isDemActive ? ' globe-map__overlay-chip--active' : ''}`}
            aria-pressed={isDemActive}
            data-testid="dem-slope-toggle"
            onClick={() => onToggleRasterLayer('dem_slope')}
          >
            <span>{t('map.overlayDemSlope')}</span>
            {demGeneratedLabel && (
              <span className="globe-map__overlay-age tabular-nums">
                ({t('map.overlayGeneratedAt', { time: demGeneratedLabel })})
              </span>
            )}
          </button>

          <button
            type="button"
            className={`globe-map__overlay-chip${isGibsActive ? ' globe-map__overlay-chip--active' : ''}`}
            aria-pressed={isGibsActive}
            data-testid="nasa-gibs-lst-toggle"
            onClick={() => onToggleRasterLayer('nasa_gibs_lst')}
          >
            <span>{t('map.overlayNasaGibsLst')}</span>
            <span className="globe-map__overlay-age tabular-nums">({gibsDateLabel})</span>
          </button>

          {isS3Available ? (
            <button
              type="button"
              className={`globe-map__overlay-chip${isS3Active ? ' globe-map__overlay-chip--active' : ''}`}
              aria-pressed={isS3Active}
              data-testid="sentinel3-lst-toggle"
              onClick={() => onToggleRasterLayer('sentinel3_lst')}
            >
              <span>{t('map.overlayLst')}</span>
              {s3DateLabel && (
                <span className="globe-map__overlay-age tabular-nums">({s3DateLabel})</span>
              )}
            </button>
          ) : (
            detailMode === 'expert' && (
              <span className="globe-map__overlay-pill" aria-disabled="true">
                {t('map.overlayLst')} · {t('map.overlayUnavailableShort')}
              </span>
            )
          )}

          {detailMode === 'expert' && (
            <span
              className={`globe-map__overlay-pill${
                worldcoverMeta?.availability === 'available'
                  ? ' globe-map__overlay-pill--available'
                  : ''
              }`}
            >
              {t('map.overlayWorldcover')} ·{' '}
              {worldcoverMeta?.availability === 'available'
                ? t('map.overlayAvailableShort')
                : t('map.overlayUnavailableShort')}
            </span>
          )}

          {isOutsideTier1 && (isDemActive || isS3Active) && (
            <span className="globe-map__overlay-warn" role="status">
              {t('map.overlayOutsideTier1')}
            </span>
          )}
        </div>
      )}

      {usedFallbackBasemap && webglSupported && (
        <p className="globe-map__notice" role="status">
          {t('map.basemapFallbackNotice')}
        </p>
      )}

      {webglSupported ? (
        <div className="globe-map__viewport-wrap">
          <div ref={containerRef} className="globe-map__canvas" />
          {hoverInfo && (
            <div className="globe-map__tooltip" role="status" aria-live="polite">
              <span>{hoverInfo.label}</span>
              {hoveredScore && hoveredScore.score !== null && hoveredScore.level !== null && (
                <span className="globe-map__tooltip-score tabular-nums">
                  · {Math.round(hoveredScore.score)} ({t(`riskLevels.${hoveredScore.level}`)})
                </span>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="globe-map__fallback">
          <EmptyState
            variant="unavailable"
            title={t('map.webglUnavailableTitle')}
            description={t('map.webglUnavailableBody')}
            actionLabel={t('map.switchToListCta')}
            onAction={onSwitchToList}
          />
        </div>
      )}

      <div className="globe-map__legend" role="region" aria-label={t('a11y.riskLegend')}>
        <ul className="globe-map__legend-list">
          {LEGEND_ITEMS.map((item) => (
            <li
              key={String(item.level)}
              className={`globe-map__legend-item globe-map__legend-item--${item.level}`}
            >
              <RiskShapeIcon level={item.level} size={11} />
              <span>{t(item.key)}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="globe-map__attribution">
        <span>
          {t('map.attribution')}
          {isGibsActive ? ` · ${t('map.attributionNasaGibs')}` : ''}
        </span>
      </div>
    </section>
  );
}

export default GlobeMap;
