import { lazy, Suspense, useCallback, useEffect, useMemo, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type {
  AdminUnitRecord,
  GeocodeResult,
  OverallRiskResult,
  SavedPlace,
  SavedPlaceCategory,
} from '@aeolus/shared-types';
import {
  AdminListView,
  AttributionView,
  Breadcrumb,
  LayerChips,
  PlaceDetailDrawer,
  ProfileModal,
  ResponsivePanel,
  SavedPlacesBar,
  SearchBar,
  SettingsView,
  Skeleton,
  StatusView,
  TimeSlider,
  ToastRegion,
  type BreadcrumbItem,
} from './components';
import {
  useBatchHazard,
  usePointHazard,
  usePois,
  useSystemStatus,
  useTier1Context,
} from './hooks/useHazardData';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { fetchBoundaryChildren, fetchBoundaryUnit } from './lib/api';
import { evaluateLocalAlerts } from './lib/localAlerts';
import { getDeepestUnitId, parseUrlState, serializeFullUrl } from './lib/urlState';
import { THEME_STORAGE_KEY, useAppStore } from './store/useAppStore';
import './App.css';

const LazyGlobeMap = lazy(() => import('./components/GlobeMap'));

export function App() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const isOnline = useOnlineStatus();

  const theme = useAppStore((s) => s.theme);
  const language = useAppStore((s) => s.language);
  const projection = useAppStore((s) => s.projection);
  const detailMode = useAppStore((s) => s.detailMode);
  const unitSystem = useAppStore((s) => s.unitSystem);
  const viewMode = useAppStore((s) => s.viewMode);
  const activeHazard = useAppStore((s) => s.activeHazard);
  const horizon = useAppStore((s) => s.horizon);
  const scoreMode = useAppStore((s) => s.scoreMode);
  const selectedCountryId = useAppStore((s) => s.selectedCountryId);
  const selectedAdm1Id = useAppStore((s) => s.selectedAdm1Id);
  const selectedAdm2Id = useAppStore((s) => s.selectedAdm2Id);
  const selectedPoint = useAppStore((s) => s.selectedPoint);
  const activeBbox = useAppStore((s) => s.activeBbox);
  const activeRasterLayers = useAppStore((s) => s.activeRasterLayers);
  const profiles = useAppStore((s) => s.profiles);
  const activeProfileId = useAppStore((s) => s.activeProfileId);
  const savedPlaces = useAppStore((s) => s.savedPlaces);
  const alertRules = useAppStore((s) => s.alertRules);
  const triggeredAlerts = useAppStore((s) => s.triggeredAlerts);
  const onboardingDismissed = useAppStore((s) => s.onboardingDismissed);
  const onDeviceHydrated = useAppStore((s) => s.onDeviceHydrated);

  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const setTheme = useAppStore((s) => s.setTheme);
  const syncFromSystemTheme = useAppStore((s) => s.syncFromSystemTheme);
  const toggleLanguage = useAppStore((s) => s.toggleLanguage);
  const toggleProjection = useAppStore((s) => s.toggleProjection);
  const setDetailMode = useAppStore((s) => s.setDetailMode);
  const toggleDetailMode = useAppStore((s) => s.toggleDetailMode);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const setActiveHazard = useAppStore((s) => s.setActiveHazard);
  const setHorizon = useAppStore((s) => s.setHorizon);
  const setScoreMode = useAppStore((s) => s.setScoreMode);
  const toggleRasterLayer = useAppStore((s) => s.toggleRasterLayer);
  const selectAdminUnit = useAppStore((s) => s.selectAdminUnit);
  const selectAdminHierarchy = useAppStore((s) => s.selectAdminHierarchy);
  const selectQuantizedPoint = useAppStore((s) => s.selectQuantizedPoint);
  const goUpOneLevel = useAppStore((s) => s.goUpOneLevel);
  const goToWorld = useAppStore((s) => s.goToWorld);
  const hydrateFromUrl = useAppStore((s) => s.hydrateFromUrl);
  const hydrateOnDeviceData = useAppStore((s) => s.hydrateOnDeviceData);
  const upsertSavedPlace = useAppStore((s) => s.upsertSavedPlace);
  const removeSavedPlace = useAppStore((s) => s.removeSavedPlace);
  const updateTriggeredAlerts = useAppStore((s) => s.updateTriggeredAlerts);
  const dismissOnboarding = useAppStore((s) => s.dismissOnboarding);
  const openProfileModal = useAppStore((s) => s.openProfileModal);
  const addToast = useAppStore((s) => s.addToast);

  // Hydrate IndexedDB on-device profiles, saved places, and alert rules on boot
  useEffect(() => {
    void hydrateOnDeviceData();
  }, [hydrateOnDeviceData]);

  const activeProfile = useMemo(
    () => (activeProfileId ? (profiles.find((p) => p.id === activeProfileId) ?? null) : null),
    [profiles, activeProfileId]
  );

  const scoringProfile = scoreMode === 'personal' ? activeProfile : null;

  const deepestUnitId = getDeepestUnitId({
    selectedCountryId,
    selectedAdm1Id,
    selectedAdm2Id,
  });

  // Hydrate unit details + ancestor chain for the deepest selected unit
  const { data: unitDetail, isLoading: isLoadingUnit } = useQuery({
    queryKey: ['boundaries', 'unit', deepestUnitId],
    queryFn: ({ signal }) => fetchBoundaryUnit(deepestUnitId!, signal),
    enabled: Boolean(deepestUnitId) && isOnline,
    staleTime: 5 * 60_000,
    retry: 0,
  });

  // Lightweight in-memory map of seen admin units so Breadcrumb never flickers raw IDs
  const knownUnitsRef = useRef<Map<string, AdminUnitRecord>>(new Map());
  if (unitDetail?.unit) {
    knownUnitsRef.current.set(unitDetail.unit.unitId, unitDetail.unit);
    for (const anc of unitDetail.ancestors) {
      knownUnitsRef.current.set(anc.unitId, anc);
    }
  }

  useEffect(() => {
    if (!unitDetail?.unit || unitDetail.unit.unitId !== deepestUnitId) return;
    const { unit, ancestors } = unitDetail;
    const state = useAppStore.getState();
    const expectedCountry =
      ancestors.find((a) => a.level === 0)?.unitId ??
      (unit.level === 0 ? unit.unitId : unit.iso2.toUpperCase());
    const expectedAdm1 =
      ancestors.find((a) => a.level === 1)?.unitId ?? (unit.level === 1 ? unit.unitId : null);
    const expectedAdm2 = unit.level === 2 ? unit.unitId : null;

    const bboxChanged =
      !state.activeBbox ||
      state.activeBbox[0] !== unit.bbox[0] ||
      state.activeBbox[1] !== unit.bbox[1] ||
      state.activeBbox[2] !== unit.bbox[2] ||
      state.activeBbox[3] !== unit.bbox[3];

    if (
      state.selectedCountryId !== expectedCountry ||
      state.selectedAdm1Id !== expectedAdm1 ||
      state.selectedAdm2Id !== expectedAdm2 ||
      bboxChanged
    ) {
      selectAdminHierarchy({
        countryId: expectedCountry,
        adm1Id: expectedAdm1,
        adm2Id: expectedAdm2,
        bbox: unit.bbox,
      });
    }
  }, [unitDetail, deepestUnitId, selectAdminHierarchy]);

  const isMainWorkspace = viewMode === 'map' || viewMode === 'list';

  // Compute active child level parent for both AdminListView and Map Choropleth batching
  const listParentId = useMemo<string | null>(() => {
    if (!selectedCountryId) return null;
    if (!selectedAdm1Id) {
      if (unitDetail?.unit.unitId === selectedCountryId && unitDetail.childrenCount === 0) {
        return null;
      }
      return selectedCountryId;
    }
    if (!selectedAdm2Id) {
      if (unitDetail?.unit.unitId === selectedAdm1Id && unitDetail.childrenCount === 0) {
        return selectedCountryId;
      }
      return selectedAdm1Id;
    }
    return selectedAdm1Id;
  }, [selectedCountryId, selectedAdm1Id, selectedAdm2Id, unitDetail]);

  const { data: mapChildrenData } = useQuery({
    queryKey: ['boundaries', 'children', listParentId ?? 'world'],
    queryFn: ({ signal }) => fetchBoundaryChildren(listParentId, signal),
    enabled: viewMode === 'map' && isOnline,
    staleTime: 5 * 60_000,
    retry: 0,
  });

  const { unitScores } = useBatchHazard({
    units: mapChildrenData?.items ?? [],
    horizon,
    activeHazard,
    language,
    profile: scoringProfile,
    enabled: viewMode === 'map' && isOnline && Boolean(mapChildrenData?.items.length),
  });

  // Match current selection against savedPlaces (supports offline snapshot lookup!)
  const matchedSavedPlace = useMemo<SavedPlace | null>(() => {
    if (deepestUnitId) {
      return savedPlaces.find((p) => p.unitId === deepestUnitId) ?? null;
    }
    if (selectedPoint) {
      return (
        savedPlaces.find(
          (p) =>
            Math.abs(p.lat - selectedPoint.snappedLat) < 0.02 &&
            Math.abs(p.lon - selectedPoint.snappedLon) < 0.02
        ) ?? null
      );
    }
    return null;
  }, [savedPlaces, deepestUnitId, selectedPoint]);

  const activePointCoords = useMemo(() => {
    if (selectedPoint) {
      return {
        lat: selectedPoint.snappedLat,
        lon: selectedPoint.snappedLon,
        iso2: selectedCountryId,
        prov: null as string | null,
        name: selectedPoint.label ?? null,
      };
    }
    if (unitDetail?.unit) {
      const adm1Ancestor =
        unitDetail.unit.level === 1
          ? unitDetail.unit
          : unitDetail.ancestors.find((a) => a.level === 1);
      return {
        lat: unitDetail.unit.repPoint[1],
        lon: unitDetail.unit.repPoint[0],
        iso2: unitDetail.unit.iso2,
        prov: adm1Ancestor?.name ?? null,
        name: unitDetail.unit.name,
      };
    }
    if (matchedSavedPlace) {
      return {
        lat: matchedSavedPlace.lat,
        lon: matchedSavedPlace.lon,
        iso2: matchedSavedPlace.iso2 ?? selectedCountryId,
        prov: null as string | null,
        name: matchedSavedPlace.name,
      };
    }
    return null;
  }, [selectedPoint, unitDetail, selectedCountryId, matchedSavedPlace]);

  const {
    data: pointHazard,
    evaluation,
    isLoading: isLoadingHazard,
    isError: isHazardError,
    isOfflineFallback,
    offlineSnapshotAt,
    refetch: refetchPointHazard,
  } = usePointHazard({
    lat: activePointCoords?.lat ?? null,
    lon: activePointCoords?.lon ?? null,
    iso2: activePointCoords?.iso2,
    prov: activePointCoords?.prov,
    name: activePointCoords?.name,
    horizon,
    language,
    profile: scoringProfile,
    savedPlaceId: matchedSavedPlace?.id ?? null,
    isOnline,
    enabled: isMainWorkspace && activePointCoords !== null,
  });

  // M6: Tier-1 Context + Cooling/Shelter POIs
  const { data: tier1Context } = useTier1Context({
    lat: activePointCoords?.lat ?? null,
    lon: activePointCoords?.lon ?? null,
    iso2: activePointCoords?.iso2,
    enabled: isMainWorkspace && isOnline && activePointCoords !== null,
  });

  const { data: poisData } = usePois({
    lat: activePointCoords?.lat ?? null,
    lon: activePointCoords?.lon ?? null,
    radius: 3000,
    enabled: isMainWorkspace && isOnline && activePointCoords !== null,
  });

  // Fetch status metadata lightly for Tier-1 layer timestamps on map
  const { data: systemStatusMeta } = useSystemStatus(viewMode === 'map' && isOnline);

  // Evaluate local threshold alerts strictly on-device when live evaluation updates for a saved place
  const lastAlertSignatureRef = useRef<string>('');
  useEffect(() => {
    if (!matchedSavedPlace || !evaluation || alertRules.length === 0) return;
    const evaluations: Record<string, OverallRiskResult> = {
      [matchedSavedPlace.id]: evaluation,
    };
    const nextAlerts = evaluateLocalAlerts({
      places: savedPlaces,
      evaluations,
      rules: alertRules,
      activeProfileId: scoreMode === 'personal' ? activeProfileId : null,
    });
    const sig = nextAlerts.map((a) => `${a.ruleId}:${Math.round(a.score)}`).join('|');
    if (sig !== lastAlertSignatureRef.current) {
      lastAlertSignatureRef.current = sig;
      void updateTriggeredAlerts(nextAlerts);
      const top = nextAlerts[0];
      if (top) {
        addToast({
          title: t('settings.alertsTriggeredHeading'),
          message: t('settings.alertsTriggeredLine', {
            place: top.placeName,
            hazard: t(`hazards.${top.hazard}`),
            score: Math.round(top.score),
            threshold: top.threshold,
          }),
          tone: 'warning',
        });
      }
    }
  }, [
    matchedSavedPlace,
    evaluation,
    alertRules,
    savedPlaces,
    scoreMode,
    activeProfileId,
    updateTriggeredAlerts,
    addToast,
    t,
  ]);

  // Bidirectional URL deep-link sync (?c=...&a1=...&a2=...&view=list and /status, /settings, /attribution)
  const isFirstUrlSyncRef = useRef(true);
  const isFromPopstateRef = useRef(false);

  useEffect(() => {
    const handlePopstate = () => {
      isFromPopstateRef.current = true;
      hydrateFromUrl(parseUrlState(window.location.search, window.location.pathname));
    };
    window.addEventListener('popstate', handlePopstate);
    return () => window.removeEventListener('popstate', handlePopstate);
  }, [hydrateFromUrl]);

  useEffect(() => {
    if (isFirstUrlSyncRef.current) {
      isFirstUrlSyncRef.current = false;
      return;
    }
    if (isFromPopstateRef.current) {
      isFromPopstateRef.current = false;
      return;
    }
    const nextUrl = serializeFullUrl(
      {
        selectedCountryId,
        selectedAdm1Id,
        selectedAdm2Id,
        viewMode,
      },
      window.location.hash
    );
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl !== currentUrl) {
      window.history.pushState(null, '', nextUrl);
    }
  }, [selectedCountryId, selectedAdm1Id, selectedAdm2Id, viewMode]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      goUpOneLevel();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [goUpOneLevel]);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key === THEME_STORAGE_KEY) {
        if (event.newValue === 'light' || event.newValue === 'dark') {
          setTheme(event.newValue, false);
        }
      }
    };
    window.addEventListener('storage', handleStorage);

    let mediaQuery: MediaQueryList | null = null;
    const handleMediaChange = (event: MediaQueryListEvent) => {
      syncFromSystemTheme(event.matches ? 'dark' : 'light');
    };

    try {
      if (typeof window.matchMedia === 'function') {
        mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
        mediaQuery.addEventListener?.('change', handleMediaChange);
      }
    } catch {
      // Ignore matchMedia errors
    }

    return () => {
      window.removeEventListener('storage', handleStorage);
      mediaQuery?.removeEventListener?.('change', handleMediaChange);
    };
  }, [setTheme, syncFromSystemTheme]);

  const selectUnitById = useCallback(
    async (unitId: string) => {
      try {
        const detail = await queryClient.fetchQuery({
          queryKey: ['boundaries', 'unit', unitId],
          queryFn: ({ signal }) => fetchBoundaryUnit(unitId, signal),
          staleTime: 5 * 60_000,
        });
        selectAdminUnit(detail.unit, detail.ancestors);
      } catch {
        const parts = unitId.split(':');
        if (parts.length >= 3) {
          selectAdminHierarchy({
            countryId: parts[0] ?? null,
            adm1Id: `${parts[0]}:${parts[1]}`,
            adm2Id: unitId,
          });
        } else if (parts.length === 2) {
          selectAdminHierarchy({
            countryId: parts[0] ?? null,
            adm1Id: unitId,
            adm2Id: null,
          });
        } else {
          selectAdminHierarchy({
            countryId: unitId,
            adm1Id: null,
            adm2Id: null,
          });
        }
      }
    },
    [queryClient, selectAdminUnit, selectAdminHierarchy]
  );

  const handleSelectListUnit = useCallback(
    (unit: AdminUnitRecord) => {
      knownUnitsRef.current.set(unit.unitId, unit);
      if (unit.level === 0) {
        selectAdminHierarchy({
          countryId: unit.unitId,
          adm1Id: null,
          adm2Id: null,
          bbox: unit.bbox,
        });
      } else if (unit.level === 1) {
        selectAdminHierarchy({
          countryId: unit.parentId ?? unit.iso2.toUpperCase(),
          adm1Id: unit.unitId,
          adm2Id: null,
          bbox: unit.bbox,
        });
      } else {
        selectAdminHierarchy({
          countryId: selectedCountryId ?? unit.iso2.toUpperCase(),
          adm1Id: unit.parentId ?? selectedAdm1Id,
          adm2Id: unit.unitId,
          bbox: unit.bbox,
        });
      }
    },
    [selectAdminHierarchy, selectedCountryId, selectedAdm1Id]
  );

  const handleSelectGeocodeResult = useCallback(
    (result: GeocodeResult) => {
      if (result.unitId) {
        void selectUnitById(result.unitId);
      } else {
        selectQuantizedPoint(result.lat, result.lon, result.displayName);
      }
    },
    [selectUnitById, selectQuantizedPoint]
  );

  const handleGeolocate = useCallback(
    (lat: number, lon: number) => {
      const snapped = selectQuantizedPoint(lat, lon, t('search.myLocation'));
      addToast({
        title: t('search.geoSuccessTitle'),
        message: t('search.geoSuccessBody', {
          lat: snapped.snappedLat.toFixed(3),
          lon: snapped.snappedLon.toFixed(3),
        }),
        tone: 'info',
      });
    },
    [selectQuantizedPoint, addToast, t]
  );

  const handleMapPointClick = useCallback(
    (lat: number, lon: number) => {
      selectQuantizedPoint(lat, lon, t('map.pointLabel'));
    },
    [selectQuantizedPoint, t]
  );

  const handleSaveCurrentPlace = useCallback(
    async (category: SavedPlaceCategory) => {
      if (!activePointCoords) return;
      const placeName =
        activePointCoords.name ??
        unitDetail?.unit.name ??
        selectedPoint?.label ??
        t('map.pointLabel');
      const place: SavedPlace = {
        id: deepestUnitId ? `place-${deepestUnitId}` : `place-${Date.now()}`,
        label: placeName,
        category,
        unitId: deepestUnitId ?? undefined,
        iso2: activePointCoords.iso2 ?? null,
        name: placeName,
        lat: activePointCoords.lat,
        lon: activePointCoords.lon,
        createdAt: new Date().toISOString(),
      };
      await upsertSavedPlace(place);
      addToast({
        title: t('savedPlaces.savedToastTitle'),
        message: t('savedPlaces.savedToastBody', { name: placeName }),
        tone: 'success',
      });
    },
    [activePointCoords, unitDetail, selectedPoint, deepestUnitId, upsertSavedPlace, addToast, t]
  );

  const handleSelectSavedPlace = useCallback(
    (place: SavedPlace) => {
      if (place.unitId) {
        void selectUnitById(place.unitId);
      } else {
        selectQuantizedPoint(place.lat, place.lon, place.name);
      }
    },
    [selectUnitById, selectQuantizedPoint]
  );

  const breadcrumbItems = useMemo<BreadcrumbItem[]>(() => {
    const items: BreadcrumbItem[] = [{ id: 'world', label: t('breadcrumb.world') }];
    const lookup = new Map<string, AdminUnitRecord>(knownUnitsRef.current);
    if (unitDetail) {
      for (const anc of unitDetail.ancestors) {
        lookup.set(anc.unitId, anc);
      }
      lookup.set(unitDetail.unit.unitId, unitDetail.unit);
    }

    const labelFor = (id: string): string => {
      const rec = lookup.get(id);
      if (rec) {
        return language === 'tr' ? rec.nameTr || rec.name : rec.nameEn || rec.name;
      }
      const saved = savedPlaces.find((p) => p.unitId === id);
      return saved?.name ?? id;
    };

    if (selectedCountryId) {
      items.push({ id: selectedCountryId, label: labelFor(selectedCountryId) });
    }
    if (selectedAdm1Id) {
      items.push({ id: selectedAdm1Id, label: labelFor(selectedAdm1Id) });
    }
    if (selectedAdm2Id) {
      items.push({ id: selectedAdm2Id, label: labelFor(selectedAdm2Id) });
    }
    return items;
  }, [unitDetail, selectedCountryId, selectedAdm1Id, selectedAdm2Id, language, savedPlaces, t]);

  const handleBreadcrumbSelect = useCallback(
    (index: number) => {
      if (index === 0) {
        goToWorld();
      } else if (index === 1 && selectedCountryId) {
        selectAdminHierarchy({
          countryId: selectedCountryId,
          adm1Id: null,
          adm2Id: null,
        });
      } else if (index === 2 && selectedCountryId && selectedAdm1Id) {
        selectAdminHierarchy({
          countryId: selectedCountryId,
          adm1Id: selectedAdm1Id,
          adm2Id: null,
        });
      }
    },
    [goToWorld, selectAdminHierarchy, selectedCountryId, selectedAdm1Id]
  );

  const canGoUp = Boolean(selectedCountryId || selectedPoint);
  const hasActiveChildren = Boolean(unitDetail && unitDetail.childrenCount > 0);

  const selectedLeafName = useMemo(() => {
    if (!unitDetail?.unit) return null;
    if (unitDetail.childrenCount > 0 || unitDetail.unit.hasChildren) return null;
    return language === 'tr'
      ? unitDetail.unit.nameTr || unitDetail.unit.name
      : unitDetail.unit.nameEn || unitDetail.unit.name;
  }, [unitDetail, language]);

  const activePlaceLabel = selectedPoint
    ? selectedPoint.label ?? t('placeDrawer.quantizedPointTitle')
    : matchedSavedPlace && !unitDetail
      ? matchedSavedPlace.name
      : breadcrumbItems.at(-1)?.label ?? t('breadcrumb.world');

  const showOnboardingBanner =
    onDeviceHydrated && profiles.length === 0 && !onboardingDismissed && isMainWorkspace;

  const effectiveTier1Layers =
    tier1Context?.layers ?? systemStatusMeta?.artifacts.tier1Layers ?? [];

  return (
    <div className="aeolus-app">
      <a className="skip-link" href="#main-content">
        {t('a11y.skipToMain')}
      </a>

      <header className="app-header">
        <div className="app-header__inner">
          <div className="app-header__brand">
            <span className="app-header__logo" aria-hidden="true">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
                <circle cx="12" cy="12" r="9.5" stroke="currentColor" strokeWidth="1.8" />
                <path
                  d="M6.5 11.2C8.8 8.4 12.6 8.4 15.2 10.2C16.5 11.1 17.5 10.6 17.8 9.6M6.5 14.8C9.2 12.8 13 13 15.5 14.5"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </svg>
            </span>
            <div className="app-header__brand-text">
              <div className="app-header__title-row">
                <h1 className="app-header__name">{t('brand.name')}</h1>
                <span className="app-header__badge">{t('brand.milestoneBadge')}</span>
              </div>
              <span className="app-header__tagline">{t('brand.tagline')}</span>
            </div>
          </div>

          <SearchBar
            onSelectResult={handleSelectGeocodeResult}
            onGeolocate={handleGeolocate}
          />

          <nav className="app-header__actions" aria-label={t('a11y.primaryNavigation')}>
            <div
              className="mode-toggle"
              role="group"
              aria-label={t('a11y.viewModeSelector')}
            >
              <button
                type="button"
                className={`mode-toggle__btn${viewMode === 'map' ? ' mode-toggle__btn--active' : ''}`}
                aria-pressed={viewMode === 'map'}
                onClick={() => setViewMode('map')}
              >
                {t('header.viewMap')}
              </button>
              <button
                type="button"
                className={`mode-toggle__btn${viewMode === 'list' ? ' mode-toggle__btn--active' : ''}`}
                aria-pressed={viewMode === 'list'}
                onClick={() => setViewMode('list')}
              >
                {t('header.viewList')}
              </button>
              <button
                type="button"
                className={`mode-toggle__btn${viewMode === 'status' ? ' mode-toggle__btn--active' : ''}`}
                aria-pressed={viewMode === 'status'}
                onClick={() => setViewMode('status')}
              >
                {t('header.viewStatus')}
              </button>
              <button
                type="button"
                className={`mode-toggle__btn${viewMode === 'settings' ? ' mode-toggle__btn--active' : ''}`}
                aria-pressed={viewMode === 'settings'}
                onClick={() => setViewMode('settings')}
              >
                {t('header.viewSettings')}
              </button>
            </div>

            <div
              className="mode-toggle"
              role="group"
              aria-label={t('a11y.detailModeSelector')}
            >
              <button
                type="button"
                className={`mode-toggle__btn${detailMode === 'regular' ? ' mode-toggle__btn--active' : ''}`}
                aria-pressed={detailMode === 'regular'}
                onClick={() => setDetailMode('regular')}
              >
                {t('header.detailRegular')}
              </button>
              <button
                type="button"
                className={`mode-toggle__btn${detailMode === 'expert' ? ' mode-toggle__btn--active' : ''}`}
                aria-pressed={detailMode === 'expert'}
                onClick={() => setDetailMode('expert')}
              >
                {t('header.detailExpert')}
              </button>
            </div>

            <div
              className="mode-toggle"
              role="group"
              aria-label={t('a11y.scoreModeSelector')}
            >
              <button
                type="button"
                className={`mode-toggle__btn${scoreMode === 'general' ? ' mode-toggle__btn--active' : ''}`}
                aria-pressed={scoreMode === 'general'}
                onClick={() => setScoreMode('general')}
              >
                {t('header.scoreModeGeneral')}
              </button>
              <button
                type="button"
                className={`mode-toggle__btn${scoreMode === 'personal' ? ' mode-toggle__btn--active' : ''}`}
                aria-pressed={scoreMode === 'personal'}
                onClick={() => {
                  setScoreMode('personal');
                  if (profiles.length === 0) {
                    openProfileModal(null);
                  }
                }}
              >
                {t('header.scoreModePersonal')}
              </button>
            </div>

            <button
              type="button"
              className="header-control"
              onClick={() => openProfileModal(activeProfileId)}
            >
              <span>{t('header.profileButton')}</span>
            </button>

            <button
              type="button"
              className="header-control"
              aria-label={t('header.languageToggleLabel')}
              onClick={toggleLanguage}
            >
              <span className="header-control__mono tabular-nums">
                {language === 'tr' ? 'TR / EN' : 'EN / TR'}
              </span>
            </button>

            <button
              type="button"
              className="header-control"
              aria-label={theme === 'dark' ? t('header.themeToLight') : t('header.themeToDark')}
              aria-pressed={theme === 'dark'}
              onClick={toggleTheme}
            >
              <span aria-hidden="true">{theme === 'dark' ? '☀' : '☾'}</span>
              <span>
                {theme === 'dark' ? t('header.themeLightShort') : t('header.themeDarkShort')}
              </span>
            </button>
          </nav>
        </div>
      </header>

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {t('a11y.selectedPlaceAnnouncement', { place: activePlaceLabel })}
      </div>

      <main id="main-content" className="app-main">
        {!isOnline && (
          <div className="offline-banner" role="alert" data-testid="offline-banner">
            <strong>{t('offline.bannerTitle')}</strong>
            <span>{t('offline.bannerBody')}</span>
          </div>
        )}

        {showOnboardingBanner && (
          <div className="onboarding-banner" role="region" aria-label={t('onboarding.bannerTitle')}>
            <div className="onboarding-banner__text">
              <strong>{t('onboarding.bannerTitle')}</strong>
              <span>{t('onboarding.bannerBody')}</span>
            </div>
            <div className="onboarding-banner__actions">
              <button
                type="button"
                className="onboarding-banner__primary"
                onClick={() => openProfileModal(null)}
              >
                {t('onboarding.startCta')}
              </button>
              <button
                type="button"
                className="onboarding-banner__dismiss"
                onClick={dismissOnboarding}
              >
                {t('onboarding.dismissCta')}
              </button>
            </div>
          </div>
        )}

        {viewMode === 'status' ? (
          <StatusView onBackToMap={() => setViewMode('map')} />
        ) : viewMode === 'settings' ? (
          <SettingsView
            onBackToMap={() => setViewMode('map')}
            onOpenStatus={() => setViewMode('status')}
            onOpenAttribution={() => setViewMode('attribution')}
          />
        ) : viewMode === 'attribution' ? (
          <AttributionView onBackToMap={() => setViewMode('map')} />
        ) : (
          <>
            <SavedPlacesBar
              places={savedPlaces}
              triggeredAlerts={triggeredAlerts}
              activeUnitId={deepestUnitId}
              onSelectPlace={handleSelectSavedPlace}
              onRemovePlace={(id) => void removeSavedPlace(id)}
            />

            <div className="breadcrumb-bar">
              <div className="breadcrumb-bar__left">
                {canGoUp && (
                  <button
                    type="button"
                    className="breadcrumb-bar__back"
                    aria-label={t('breadcrumb.backOneLevel')}
                    onClick={() => goUpOneLevel()}
                  >
                    <span aria-hidden="true">←</span>
                    <span>{t('breadcrumb.backOneLevel')}</span>
                  </button>
                )}
                <Breadcrumb items={breadcrumbItems} onSelect={handleBreadcrumbSelect} />
              </div>

              {canGoUp && <span className="breadcrumb-bar__hint">{t('breadcrumb.escHint')}</span>}
            </div>

            <div className="workspace-grid">
              <div className="workspace-primary">
                <div className="controls-strip">
                  <LayerChips value={activeHazard} onChange={setActiveHazard} />
                  <TimeSlider value={horizon} onChange={setHorizon} />
                </div>

                {viewMode === 'map' ? (
                  <Suspense fallback={<Skeleton variant="card" label={t('map.loadingMap')} />}>
                    <LazyGlobeMap
                      theme={theme}
                      projection={projection}
                      detailMode={detailMode}
                      selectedCountryId={selectedCountryId}
                      selectedAdm1Id={selectedAdm1Id}
                      selectedAdm2Id={selectedAdm2Id}
                      hasActiveChildren={hasActiveChildren}
                      activeBbox={activeBbox}
                      selectedPoint={selectedPoint}
                      unitScores={unitScores}
                      activeRasterLayers={activeRasterLayers}
                      tier1Layers={effectiveTier1Layers}
                      onToggleRasterLayer={toggleRasterLayer}
                      onToggleProjection={toggleProjection}
                      onSelectUnitId={(unitId) => void selectUnitById(unitId)}
                      onSelectPoint={handleMapPointClick}
                      onSwitchToList={() => setViewMode('list')}
                      onResetWorld={goToWorld}
                    />
                  </Suspense>
                ) : (
                  <AdminListView
                    parentId={listParentId}
                    selectedUnitId={deepestUnitId}
                    selectedLeafName={selectedLeafName}
                    onSelectUnit={handleSelectListUnit}
                  />
                )}
              </div>

              <div className="workspace-panel">
                <ResponsivePanel
                  title={`${t('panel.title')} — ${activePlaceLabel}`}
                  subtitle={t('panel.horizonPreviewNote', {
                    horizon: t(`horizons.${horizon}`),
                    mode:
                      scoreMode === 'general'
                        ? t('header.scoreModeGeneral')
                        : t('header.scoreModePersonal'),
                  })}
                >
                  <PlaceDetailDrawer
                    unitDetail={unitDetail ?? null}
                    isLoadingUnit={isLoadingUnit}
                    selectedPoint={selectedPoint}
                    pointHazard={pointHazard ?? null}
                    evaluation={evaluation}
                    isLoadingHazard={isLoadingHazard}
                    isHazardError={isHazardError}
                    isOfflineFallback={isOfflineFallback}
                    offlineSnapshotAt={offlineSnapshotAt}
                    tier1Context={tier1Context ?? null}
                    poisData={poisData ?? null}
                    detailMode={detailMode}
                    unitSystem={unitSystem}
                    activeProfile={activeProfile}
                    isSaved={Boolean(matchedSavedPlace)}
                    onSavePlace={(cat) => void handleSaveCurrentPlace(cat)}
                    onToggleDetailMode={toggleDetailMode}
                    onOpenStatus={() => setViewMode('status')}
                    onOpenProfile={() => openProfileModal(activeProfileId)}
                    onRetryHazard={() => void refetchPointHazard()}
                    onQuickJumpUnitId={(unitId) => void selectUnitById(unitId)}
                    onBrowseChildren={() => setViewMode('list')}
                  />
                </ResponsivePanel>
              </div>
            </div>
          </>
        )}
      </main>

      <footer className="app-footer" role="contentinfo">
        <div className="app-footer__inner">
          <p className="app-footer__disclaimer">
            <span className="app-footer__icon" aria-hidden="true">
              +
            </span>
            <span>{t('disclaimer.emergency')}</span>
          </p>
          <div className="app-footer__right">
            <button
              type="button"
              className="app-footer__status-link"
              onClick={() => setViewMode(viewMode === 'attribution' ? 'map' : 'attribution')}
            >
              {t('header.footerAttributionLink')}
            </button>
            <button
              type="button"
              className="app-footer__status-link"
              onClick={() => setViewMode(viewMode === 'status' ? 'map' : 'status')}
            >
              {t('header.footerStatusLink')}
            </button>
            <span className="app-footer__meta tabular-nums">Aeolus · v1.0</span>
          </div>
        </div>
      </footer>

      <ProfileModal />
      <ToastRegion />
    </div>
  );
}

export default App;
