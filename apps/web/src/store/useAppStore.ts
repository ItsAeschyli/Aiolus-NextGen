import { create } from 'zustand';
import {
  quantizeCoord,
  type AdminUnitRecord,
  type DetailMode,
  type HazardId,
  type Horizon,
  type LanguageCode,
  type LocalAlertRule,
  type MapProjectionMode,
  type PersonalProfile,
  type SavedPlace,
  type ThemeMode,
  type Tier1LayerId,
  type TriggeredLocalAlert,
  type UnitSystem,
} from '@aiolus/shared-types';
import {
  clearTriggeredAlerts,
  deleteAlertRule,
  deleteAllOnDeviceData,
  deleteProfile,
  deleteSavedPlace,
  listAlertRules,
  listProfiles,
  listSavedPlaces,
  listTriggeredAlerts,
  saveAlertRule,
  savePlace,
  saveProfile,
  saveTriggeredAlerts,
} from '../db/indexedDb';
import i18n, { getInitialLanguage, persistLanguage } from '../i18n';
import { parseUrlState, type UrlHierarchyState, type ViewMode } from '../lib/urlState';

export const THEME_STORAGE_KEY = 'aiolus_theme';
export const PROJECTION_STORAGE_KEY = 'aiolus_projection';
export const DETAIL_MODE_STORAGE_KEY = 'aiolus_detail_mode';
export const UNITS_STORAGE_KEY = 'aiolus_units';
export const ACTIVE_PROFILE_STORAGE_KEY = 'aiolus_active_profile';
export const ONBOARDING_DISMISSED_KEY = 'aiolus_onboarding_dismissed';

export type ActiveHazard = 'overall' | HazardId;
export type ScoreMode = 'general' | 'personal';
export type ToastTone = 'info' | 'warning' | 'error' | 'success';

export interface ToastItem {
  id: string;
  title: string;
  message: string;
  tone: ToastTone;
  persistent?: boolean;
  actionLabel?: string;
  onAction?: () => void;
}

export interface SelectedPoint {
  lat: number;
  lon: number;
  snappedLat: number;
  snappedLon: number;
  cellId: string;
  label?: string;
}

function safeGetStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage access errors
  }
}

function safeRemoveStorage(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage access errors
  }
}

function readStoredTheme(): ThemeMode | null {
  const stored = safeGetStorage(THEME_STORAGE_KEY);
  return stored === 'light' || stored === 'dark' ? stored : null;
}

function readStoredProjection(): MapProjectionMode {
  const stored = safeGetStorage(PROJECTION_STORAGE_KEY);
  return stored === 'globe' || stored === 'mercator' ? stored : 'globe';
}

function readStoredDetailMode(): DetailMode {
  const stored = safeGetStorage(DETAIL_MODE_STORAGE_KEY);
  return stored === 'regular' || stored === 'expert' ? stored : 'regular';
}

function readStoredUnitSystem(): UnitSystem {
  const stored = safeGetStorage(UNITS_STORAGE_KEY);
  return stored === 'metric' || stored === 'imperial' ? stored : 'metric';
}

function getSystemTheme(): ThemeMode {
  try {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
  } catch {
    // Ignore matchMedia errors
  }
  return 'light';
}

export function applyThemeToDocument(theme: ThemeMode, persist: boolean): void {
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.style.colorScheme = theme;
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.setAttribute('content', persist ? theme : 'light dark');
    }
  }
  if (persist) {
    safeSetStorage(THEME_STORAGE_KEY, theme);
  }
}

export function getInitialTheme(): ThemeMode {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'light' || attr === 'dark') {
      return attr;
    }
  }
  return readStoredTheme() ?? getSystemTheme();
}

function getInitialUrlState(): UrlHierarchyState {
  if (typeof window === 'undefined') {
    return { c: null, a1: null, a2: null, view: null };
  }
  return parseUrlState(window.location.search, window.location.pathname);
}

export interface AppState {
  theme: ThemeMode;
  language: LanguageCode;
  projection: MapProjectionMode;
  detailMode: DetailMode;
  unitSystem: UnitSystem;
  viewMode: ViewMode;
  activeHazard: ActiveHazard;
  horizon: Horizon;
  scoreMode: ScoreMode;
  selectedCountryId: string | null;
  selectedAdm1Id: string | null;
  selectedAdm2Id: string | null;
  selectedPoint: SelectedPoint | null;
  activeBbox: [number, number, number, number] | null;
  activeRasterLayers: Tier1LayerId[];
  profiles: PersonalProfile[];
  activeProfileId: string | null;
  savedPlaces: SavedPlace[];
  alertRules: LocalAlertRule[];
  triggeredAlerts: TriggeredLocalAlert[];
  onboardingDismissed: boolean;
  onDeviceHydrated: boolean;
  profileModalOpen: boolean;
  editingProfileId: string | null;
  toasts: ToastItem[];
  setTheme: (theme: ThemeMode, persist?: boolean) => void;
  toggleTheme: () => void;
  syncFromSystemTheme: (systemTheme: ThemeMode) => void;
  setLanguage: (language: LanguageCode) => void;
  toggleLanguage: () => void;
  setProjection: (mode: MapProjectionMode) => void;
  toggleProjection: () => void;
  setDetailMode: (mode: DetailMode) => void;
  toggleDetailMode: () => void;
  setUnitSystem: (units: UnitSystem) => void;
  toggleUnitSystem: () => void;
  setViewMode: (mode: ViewMode) => void;
  setActiveHazard: (hazard: ActiveHazard) => void;
  setHorizon: (horizon: Horizon) => void;
  setScoreMode: (mode: ScoreMode) => void;
  toggleRasterLayer: (layerId: Tier1LayerId) => void;
  selectAdminHierarchy: (params: {
    countryId: string | null;
    adm1Id: string | null;
    adm2Id: string | null;
    bbox?: [number, number, number, number] | null;
  }) => void;
  selectAdminUnit: (unit: AdminUnitRecord, ancestors?: readonly AdminUnitRecord[]) => void;
  selectQuantizedPoint: (lat: number, lon: number, label?: string) => SelectedPoint;
  clearSelectedPoint: () => void;
  goUpOneLevel: () => boolean;
  goToWorld: () => void;
  hydrateFromUrl: (parsed: UrlHierarchyState) => void;
  hydrateOnDeviceData: () => Promise<void>;
  upsertProfile: (profile: PersonalProfile) => Promise<void>;
  removeProfile: (id: string) => Promise<void>;
  setActiveProfileId: (id: string | null) => void;
  upsertSavedPlace: (place: SavedPlace) => Promise<void>;
  removeSavedPlace: (id: string) => Promise<void>;
  upsertAlertRule: (rule: LocalAlertRule) => Promise<void>;
  removeAlertRule: (id: string) => Promise<void>;
  updateTriggeredAlerts: (alerts: TriggeredLocalAlert[]) => Promise<void>;
  dismissAllTriggeredAlerts: () => Promise<void>;
  dismissOnboarding: () => void;
  openProfileModal: (editId?: string | null) => void;
  closeProfileModal: () => void;
  wipeAllOnDeviceData: () => Promise<void>;
  addToast: (toast: Omit<ToastItem, 'id'>) => string;
  dismissToast: (id: string) => void;
  clearToasts: () => void;
}

let toastCounter = 0;
const bootUrl = getInitialUrlState();

export const useAppStore = create<AppState>((set, get) => ({
  theme: getInitialTheme(),
  language: getInitialLanguage(),
  projection: readStoredProjection(),
  detailMode: readStoredDetailMode(),
  unitSystem: readStoredUnitSystem(),
  viewMode: bootUrl.view ?? 'map',
  activeHazard: 'overall',
  horizon: 'now',
  scoreMode: 'general',
  selectedCountryId: bootUrl.c,
  selectedAdm1Id: bootUrl.a1,
  selectedAdm2Id: bootUrl.a2,
  selectedPoint: null,
  activeBbox: null,
  activeRasterLayers: [],
  profiles: [],
  activeProfileId: safeGetStorage(ACTIVE_PROFILE_STORAGE_KEY),
  savedPlaces: [],
  alertRules: [],
  triggeredAlerts: [],
  onboardingDismissed: safeGetStorage(ONBOARDING_DISMISSED_KEY) === '1',
  onDeviceHydrated: false,
  profileModalOpen: false,
  editingProfileId: null,
  toasts: [],

  setTheme: (theme, persist = true) => {
    applyThemeToDocument(theme, persist);
    set({ theme });
  },

  toggleTheme: () => {
    const nextTheme: ThemeMode = get().theme === 'dark' ? 'light' : 'dark';
    applyThemeToDocument(nextTheme, true);
    set({ theme: nextTheme });
  },

  syncFromSystemTheme: (systemTheme) => {
    if (readStoredTheme() === null) {
      applyThemeToDocument(systemTheme, false);
      set({ theme: systemTheme });
    }
  },

  setLanguage: (language) => {
    persistLanguage(language);
    void i18n.changeLanguage(language);
    set({ language });
  },

  toggleLanguage: () => {
    const nextLang: LanguageCode = get().language === 'tr' ? 'en' : 'tr';
    persistLanguage(nextLang);
    void i18n.changeLanguage(nextLang);
    set({ language: nextLang });
  },

  setProjection: (projection) => {
    safeSetStorage(PROJECTION_STORAGE_KEY, projection);
    set({ projection });
  },

  toggleProjection: () => {
    const nextProjection: MapProjectionMode = get().projection === 'globe' ? 'mercator' : 'globe';
    safeSetStorage(PROJECTION_STORAGE_KEY, nextProjection);
    set({ projection: nextProjection });
  },

  setDetailMode: (detailMode) => {
    safeSetStorage(DETAIL_MODE_STORAGE_KEY, detailMode);
    set({ detailMode });
  },

  toggleDetailMode: () => {
    const nextMode: DetailMode = get().detailMode === 'regular' ? 'expert' : 'regular';
    safeSetStorage(DETAIL_MODE_STORAGE_KEY, nextMode);
    set({ detailMode: nextMode });
  },

  setUnitSystem: (unitSystem) => {
    safeSetStorage(UNITS_STORAGE_KEY, unitSystem);
    set({ unitSystem });
  },

  toggleUnitSystem: () => {
    const nextUnits: UnitSystem = get().unitSystem === 'metric' ? 'imperial' : 'metric';
    safeSetStorage(UNITS_STORAGE_KEY, nextUnits);
    set({ unitSystem: nextUnits });
  },

  setViewMode: (viewMode) => set({ viewMode }),
  setActiveHazard: (activeHazard) => set({ activeHazard }),
  setHorizon: (horizon) => set({ horizon }),
  setScoreMode: (scoreMode) => set({ scoreMode }),

  toggleRasterLayer: (layerId) =>
    set((state) => ({
      activeRasterLayers: state.activeRasterLayers.includes(layerId)
        ? state.activeRasterLayers.filter((id) => id !== layerId)
        : [...state.activeRasterLayers, layerId],
    })),

  selectAdminHierarchy: ({ countryId, adm1Id, adm2Id, bbox }) =>
    set((state) => ({
      selectedCountryId: countryId,
      selectedAdm1Id: countryId ? adm1Id : null,
      selectedAdm2Id: countryId && adm1Id ? adm2Id : null,
      selectedPoint: null,
      activeBbox: bbox ?? null,
      viewMode:
        state.viewMode === 'status' ||
        state.viewMode === 'settings' ||
        state.viewMode === 'attribution'
          ? 'map'
          : state.viewMode,
    })),

  selectAdminUnit: (unit, ancestors = []) => {
    let countryId: string | null = null;
    let adm1Id: string | null = null;
    let adm2Id: string | null = null;

    const chain = [...ancestors, unit];
    for (const item of chain) {
      if (item.level === 0) countryId = item.unitId;
      else if (item.level === 1) adm1Id = item.unitId;
      else if (item.level === 2) adm2Id = item.unitId;
    }

    if (!countryId && unit.iso2) {
      countryId = unit.iso2.toUpperCase();
    }
    if (unit.level === 1 && !adm1Id) {
      adm1Id = unit.unitId;
    }
    if (unit.level === 2) {
      adm2Id = unit.unitId;
      if (!adm1Id && unit.parentId) {
        adm1Id = unit.parentId;
      }
    }

    set((state) => ({
      selectedCountryId: countryId,
      selectedAdm1Id: adm1Id,
      selectedAdm2Id: adm2Id,
      selectedPoint: null,
      activeBbox: unit.bbox,
      viewMode:
        state.viewMode === 'status' ||
        state.viewMode === 'settings' ||
        state.viewMode === 'attribution'
          ? 'map'
          : state.viewMode,
    }));
  },

  selectQuantizedPoint: (lat, lon, label) => {
    const snapped = quantizeCoord(lat, lon);
    const point: SelectedPoint = {
      lat,
      lon,
      snappedLat: snapped.lat,
      snappedLon: snapped.lon,
      cellId: snapped.cellId,
      label,
    };
    set((state) => ({
      selectedPoint: point,
      viewMode:
        state.viewMode === 'status' ||
        state.viewMode === 'settings' ||
        state.viewMode === 'attribution'
          ? 'map'
          : state.viewMode,
    }));
    return point;
  },

  clearSelectedPoint: () => set({ selectedPoint: null }),

  goUpOneLevel: () => {
    const state = get();
    if (state.profileModalOpen) {
      set({ profileModalOpen: false, editingProfileId: null });
      return true;
    }
    if (
      state.viewMode === 'status' ||
      state.viewMode === 'settings' ||
      state.viewMode === 'attribution'
    ) {
      set({ viewMode: 'map' });
      return true;
    }
    if (state.selectedPoint) {
      set({ selectedPoint: null });
      return true;
    }
    if (state.selectedAdm2Id) {
      set({ selectedAdm2Id: null, activeBbox: null });
      return true;
    }
    if (state.selectedAdm1Id) {
      set({ selectedAdm1Id: null, selectedAdm2Id: null, activeBbox: null });
      return true;
    }
    if (state.selectedCountryId) {
      set({
        selectedCountryId: null,
        selectedAdm1Id: null,
        selectedAdm2Id: null,
        activeBbox: null,
      });
      return true;
    }
    return false;
  },

  goToWorld: () =>
    set({
      selectedCountryId: null,
      selectedAdm1Id: null,
      selectedAdm2Id: null,
      selectedPoint: null,
      activeBbox: null,
    }),

  hydrateFromUrl: (parsed) =>
    set({
      selectedCountryId: parsed.c,
      selectedAdm1Id: parsed.c ? parsed.a1 : null,
      selectedAdm2Id: parsed.c && parsed.a1 ? parsed.a2 : null,
      selectedPoint: null,
      viewMode: parsed.view ?? 'map',
    }),

  hydrateOnDeviceData: async () => {
    try {
      const [profiles, savedPlaces, alertRules, triggeredAlerts] = await Promise.all([
        listProfiles(),
        listSavedPlaces(),
        listAlertRules(),
        listTriggeredAlerts(),
      ]);
      const storedActiveId = safeGetStorage(ACTIVE_PROFILE_STORAGE_KEY);
      const validActiveId =
        profiles.find((p) => p.id === storedActiveId)?.id ?? profiles[0]?.id ?? null;

      set({
        profiles,
        activeProfileId: validActiveId,
        savedPlaces,
        alertRules,
        triggeredAlerts,
        onDeviceHydrated: true,
      });
    } catch {
      set({ onDeviceHydrated: true });
    }
  },

  upsertProfile: async (profile) => {
    const id = profile.id || `profile-${Date.now()}`;
    const record: PersonalProfile = {
      ...profile,
      id,
      updatedAt: new Date().toISOString(),
    };
    await saveProfile(record);
    const profiles = await listProfiles();
    safeSetStorage(ACTIVE_PROFILE_STORAGE_KEY, id);
    safeSetStorage(ONBOARDING_DISMISSED_KEY, '1');
    set({
      profiles,
      activeProfileId: id,
      onboardingDismissed: true,
    });
  },

  removeProfile: async (id) => {
    await deleteProfile(id);
    const profiles = await listProfiles();
    const nextActiveId =
      get().activeProfileId === id ? (profiles[0]?.id ?? null) : get().activeProfileId;
    if (nextActiveId) {
      safeSetStorage(ACTIVE_PROFILE_STORAGE_KEY, nextActiveId);
    } else {
      safeRemoveStorage(ACTIVE_PROFILE_STORAGE_KEY);
    }
    set({
      profiles,
      activeProfileId: nextActiveId,
      scoreMode: nextActiveId ? get().scoreMode : 'general',
    });
  },

  setActiveProfileId: (id) => {
    if (id) {
      safeSetStorage(ACTIVE_PROFILE_STORAGE_KEY, id);
    } else {
      safeRemoveStorage(ACTIVE_PROFILE_STORAGE_KEY);
    }
    set({ activeProfileId: id });
  },

  upsertSavedPlace: async (place) => {
    await savePlace(place);
    const savedPlaces = await listSavedPlaces();
    set({ savedPlaces });
  },

  removeSavedPlace: async (id) => {
    await deleteSavedPlace(id);
    const savedPlaces = await listSavedPlaces();
    set({ savedPlaces });
  },

  upsertAlertRule: async (rule) => {
    await saveAlertRule(rule);
    const alertRules = await listAlertRules();
    set({ alertRules });
  },

  removeAlertRule: async (id) => {
    await deleteAlertRule(id);
    const alertRules = await listAlertRules();
    set({ alertRules });
  },

  updateTriggeredAlerts: async (alerts) => {
    await saveTriggeredAlerts(alerts);
    set({ triggeredAlerts: alerts });
  },

  dismissAllTriggeredAlerts: async () => {
    await clearTriggeredAlerts();
    set({ triggeredAlerts: [] });
  },

  dismissOnboarding: () => {
    safeSetStorage(ONBOARDING_DISMISSED_KEY, '1');
    set({ onboardingDismissed: true });
  },

  openProfileModal: (editId = null) =>
    set({ profileModalOpen: true, editingProfileId: editId }),

  closeProfileModal: () =>
    set({ profileModalOpen: false, editingProfileId: null }),

  wipeAllOnDeviceData: async () => {
    await deleteAllOnDeviceData();
    set({
      profiles: [],
      activeProfileId: null,
      savedPlaces: [],
      alertRules: [],
      triggeredAlerts: [],
      scoreMode: 'general',
      onboardingDismissed: false,
      detailMode: 'regular',
      unitSystem: 'metric',
      activeRasterLayers: [],
    });
  },

  addToast: (toast) => {
    toastCounter += 1;
    const id = `aiolus-toast-${toastCounter}`;
    set((state) => ({
      toasts: [...state.toasts.slice(-3), { ...toast, id }],
    }));
    return id;
  },

  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((item) => item.id !== id),
    })),

  clearToasts: () => set({ toasts: [] }),
}));
