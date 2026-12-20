import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  LocalAlertRule,
  PersonalProfile,
  PointHazardResponse,
  SavedPlace,
  SavedPlaceSnapshot,
  TriggeredLocalAlert,
} from '@aiolus/shared-types';
import {
  DB_NAME,
  DB_VERSION,
  STORE_NAMES,
  clearTriggeredAlerts,
  deleteAlertRule,
  deleteAllOnDeviceData,
  deleteProfile,
  deleteSavedPlace,
  exportAllOnDeviceData,
  getSnapshot,
  listAlertRules,
  listProfiles,
  listSavedPlaces,
  listSnapshots,
  listTriggeredAlerts,
  resetMemoryDbForTests,
  saveAlertRule,
  savePlace,
  saveProfile,
  saveSnapshot,
  saveTriggeredAlerts,
} from './indexedDb';

function makePointData(fetchedAt = '2026-07-01T12:00:00Z'): PointHazardResponse {
  return {
    coord: { lat: 39.915, lon: 32.85, gridDeg: 0.015, cellId: '39.915:32.850' },
    iso2: 'TR',
    horizon: 'now',
    fetchedAt,
    stale: false,
    sources: ['open_meteo'],
    qualityFlags: [],
    warningState: 'none_active',
    warnings: [],
    climatology: null,
    crossChecks: [],
    series: [],
    hazards: {
      heat: {
        hazard: 'heat',
        horizon: 'now',
        observedAt: fetchedAt,
        sources: ['open_meteo'],
        availability: 'available',
        confidence: 'high',
        metrics: { temperatureC: 34, relativeHumidityPct: 35 },
      },
      flood: {
        hazard: 'flood',
        horizon: 'now',
        observedAt: fetchedAt,
        sources: ['open_meteo'],
        availability: 'available',
        confidence: 'high',
        metrics: { rain1hMm: 0, rain24hMm: 2 },
      },
      air: {
        hazard: 'air',
        horizon: 'now',
        observedAt: fetchedAt,
        sources: ['open_meteo'],
        availability: 'available',
        confidence: 'high',
        metrics: { pm25UgM3: 18 },
      },
      storm: {
        hazard: 'storm',
        horizon: 'now',
        observedAt: fetchedAt,
        sources: ['open_meteo'],
        availability: 'available',
        confidence: 'high',
        metrics: { windGustKmh: 25, sustainedWindKmh: 14 },
      },
    },
  };
}

function makeProfile(id: string, name: string): PersonalProfile {
  return {
    id,
    name,
    ageBand: '18_64',
    chronicConditions: ['asthma'],
    heatingFuel: 'natural_gas',
    hasAirConditioning: true,
    updatedAt: '2026-07-01T10:00:00Z',
  };
}

function makePlace(id: string, label: string, name: string): SavedPlace {
  return {
    id,
    label,
    category: 'home',
    unitId: 'TR-06-CANKAYA',
    iso2: 'TR',
    name,
    lat: 39.92,
    lon: 32.85,
    createdAt: '2026-07-01T10:00:00Z',
  };
}

function makeSnapshot(placeId: string, savedAt = '2026-07-01T12:00:00Z'): SavedPlaceSnapshot {
  return {
    placeId,
    horizon: 'now',
    savedAt,
    pointData: makePointData(savedAt),
  };
}

function makeRule(id: string, profileId: string, placeId: string): LocalAlertRule {
  return {
    id,
    profileId,
    placeId,
    hazard: 'heat',
    threshold: 50,
    enabled: true,
  };
}

function makeAlert(id: string, ruleId: string, placeId: string): TriggeredLocalAlert {
  return {
    id,
    ruleId,
    placeId,
    placeName: 'Ev',
    hazard: 'heat',
    score: 68,
    threshold: 50,
    level: 4,
    triggeredAt: '2026-07-01T12:05:00Z',
  };
}

/**
 * Lightweight spec-compatible IndexedDB mock to test the real IDB code paths
 * (schema creation, keyPaths, transactions, put/get/getAll/delete/clear).
 */
function createMockIndexedDB() {
  const createdStores = new Map<string, { keyPath: string; records: Map<string, unknown> }>();
  let openedName: string | null = null;
  let openedVersion: number | null = null;

  const createStoreHandle = (storeName: string) => {
    const entry = createdStores.get(storeName);
    if (!entry) {
      throw new Error(`Object store not found: ${storeName}`);
    }

    const scheduleReq = <T,>(compute: () => T) => {
      const req: {
        result?: T;
        error?: Error | null;
        onsuccess?: (() => void) | null;
        onerror?: (() => void) | null;
      } = {};
      queueMicrotask(() => {
        try {
          req.result = compute();
          req.onsuccess?.();
        } catch (err) {
          req.error = err instanceof Error ? err : new Error(String(err));
          req.onerror?.();
        }
      });
      return req;
    };

    return {
      getAll: () => scheduleReq(() => Array.from(entry.records.values(), (v) => structuredClone(v))),
      get: (key: string) =>
        scheduleReq(() => {
          const hit = entry.records.get(key);
          return hit === undefined ? undefined : structuredClone(hit);
        }),
      put: (record: Record<string, unknown>) => {
        const key = String(record[entry.keyPath]);
        if (!key || key === 'undefined') {
          throw new Error(`Missing keyPath ${entry.keyPath} on ${storeName}`);
        }
        entry.records.set(key, structuredClone(record));
      },
      delete: (key: string) => {
        entry.records.delete(key);
      },
      clear: () => {
        entry.records.clear();
      },
    };
  };

  const mockDb = {
    objectStoreNames: {
      contains: (name: string) => createdStores.has(name),
    },
    createObjectStore: (name: string, options?: { keyPath?: string }) => {
      createdStores.set(name, {
        keyPath: options?.keyPath ?? 'id',
        records: new Map(),
      });
      return {};
    },
    transaction: (storeNames: string | string[]) => {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      const tx: {
        objectStore: (name: string) => ReturnType<typeof createStoreHandle>;
        oncomplete?: (() => void) | null;
        onerror?: (() => void) | null;
        onabort?: (() => void) | null;
      } = {
        objectStore: (name: string) => {
          if (!names.includes(name)) {
            throw new Error(`Store ${name} not in transaction scope`);
          }
          return createStoreHandle(name);
        },
      };
      queueMicrotask(() => {
        tx.oncomplete?.();
      });
      return tx;
    },
    close: vi.fn(),
    onversionchange: null as (() => void) | null,
    onclose: null as (() => void) | null,
  };

  const factory = {
    open: (name: string, version?: number) => {
      openedName = name;
      openedVersion = version ?? 1;
      const req: {
        result: typeof mockDb;
        onupgradeneeded?: (() => void) | null;
        onsuccess?: (() => void) | null;
        onerror?: (() => void) | null;
        onblocked?: (() => void) | null;
      } = {
        result: mockDb,
      };
      queueMicrotask(() => {
        if (createdStores.size === 0) {
          req.onupgradeneeded?.();
        }
        req.onsuccess?.();
      });
      return req;
    },
  };

  return {
    factory: factory as unknown as IDBFactory,
    createdStores,
    getOpenedMeta: () => ({ name: openedName, version: openedVersion }),
  };
}

describe('apps/web/src/db/indexedDb', () => {
  const originalIndexedDBDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');

  beforeEach(() => {
    resetMemoryDbForTests();
    window.localStorage.clear();
  });

  afterEach(() => {
    resetMemoryDbForTests();
    if (originalIndexedDBDescriptor) {
      Object.defineProperty(globalThis, 'indexedDB', originalIndexedDBDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'indexedDB');
    }
    vi.restoreAllMocks();
  });

  describe('in-memory fallback (when indexedDB is absent)', () => {
    beforeEach(() => {
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        writable: true,
        value: undefined,
      });
    });

    it('performs full CRUD for profiles and normalizes missing id to default', async () => {
      expect(await listProfiles()).toEqual([]);

      const p1 = makeProfile('p1', 'Ana Profil');
      await saveProfile(p1);
      // Mutate original reference to verify defensive cloning
      p1.name = 'Mutated';

      await saveProfile({ name: 'Varsayilan' });
      const profiles = await listProfiles();
      expect(profiles).toHaveLength(2);
      expect(profiles.find((p) => p.id === 'p1')?.name).toBe('Ana Profil');
      expect(profiles.find((p) => p.id === 'default')?.name).toBe('Varsayilan');

      await saveProfile({ ...makeProfile('p1', 'Güncellenmiş Profil') });
      expect((await listProfiles()).find((p) => p.id === 'p1')?.name).toBe('Güncellenmiş Profil');

      await deleteProfile('p1');
      const remaining = await listProfiles();
      expect(remaining).toHaveLength(1);
      expect(remaining[0]?.id).toBe('default');
    });

    it('performs full CRUD for savedPlaces and snapshots, cleaning up snapshot on place deletion', async () => {
      const place = makePlace('place-1', 'Ev', 'Çankaya, Ankara');
      const snap = makeSnapshot('place-1');

      await savePlace(place);
      await saveSnapshot(snap);

      expect(await listSavedPlaces()).toHaveLength(1);
      expect(await getSnapshot('place-1')).toEqual(snap);
      expect(await getSnapshot('missing')).toBeNull();
      expect(await listSnapshots()).toHaveLength(1);

      const updatedSnap = makeSnapshot('place-1', '2026-07-02T09:00:00Z');
      await saveSnapshot(updatedSnap);
      expect((await getSnapshot('place-1'))?.savedAt).toBe('2026-07-02T09:00:00Z');

      await deleteSavedPlace('place-1');
      expect(await listSavedPlaces()).toEqual([]);
      expect(await getSnapshot('place-1')).toBeNull();
    });

    it('performs CRUD for alertRules and replaces/clears triggeredAlerts', async () => {
      const rule1 = makeRule('r1', 'p1', 'place-1');
      const rule2 = { ...makeRule('r2', 'p1', 'place-2'), hazard: 'air' as const, threshold: 40 };

      await saveAlertRule(rule1);
      await saveAlertRule(rule2);
      expect(await listAlertRules()).toHaveLength(2);

      await deleteAlertRule('r1');
      expect((await listAlertRules()).map((r) => r.id)).toEqual(['r2']);

      const a1 = makeAlert('a1', 'r1', 'place-1');
      const a2 = makeAlert('a2', 'r2', 'place-2');
      await saveTriggeredAlerts([a1, a2]);
      expect(await listTriggeredAlerts()).toHaveLength(2);

      // Subsequent saveTriggeredAlerts replaces the active triggered set
      await saveTriggeredAlerts([a2]);
      expect((await listTriggeredAlerts()).map((a) => a.id)).toEqual(['a2']);

      await clearTriggeredAlerts();
      expect(await listTriggeredAlerts()).toEqual([]);
    });

    it('exports all on-device data with schemaVersion 1 and valid ISO timestamp', async () => {
      await saveProfile(makeProfile('p1', 'Aile'));
      await savePlace(makePlace('place-1', 'Ev', 'Çankaya'));
      await saveSnapshot(makeSnapshot('place-1'));
      await saveAlertRule(makeRule('r1', 'p1', 'place-1'));

      const exported = await exportAllOnDeviceData();
      expect(exported.schemaVersion).toBe(1);
      expect(Number.isNaN(Date.parse(exported.exportedAt))).toBe(false);
      expect(exported.profiles).toHaveLength(1);
      expect(exported.savedPlaces).toHaveLength(1);
      expect(exported.snapshots).toHaveLength(1);
      expect(exported.alertRules).toHaveLength(1);
    });

    it('deleteAllOnDeviceData wipes all 5 stores and clears only aiolus_* localStorage keys', async () => {
      await saveProfile(makeProfile('p1', 'GizliAile'));
      await savePlace(makePlace('place-1', 'Ev', 'Çankaya'));
      await saveSnapshot(makeSnapshot('place-1'));
      await saveAlertRule(makeRule('r1', 'p1', 'place-1'));
      await saveTriggeredAlerts([makeAlert('a1', 'r1', 'place-1')]);

      window.localStorage.setItem('aiolus_theme', 'dark');
      window.localStorage.setItem('aiolus_units', 'imperial');
      window.localStorage.setItem('aiolus_detail_mode', 'expert');
      window.localStorage.setItem('other_app_key', 'keep-me');

      await deleteAllOnDeviceData();

      expect(await listProfiles()).toEqual([]);
      expect(await listSavedPlaces()).toEqual([]);
      expect(await listSnapshots()).toEqual([]);
      expect(await listAlertRules()).toEqual([]);
      expect(await listTriggeredAlerts()).toEqual([]);

      expect(window.localStorage.getItem('aiolus_theme')).toBeNull();
      expect(window.localStorage.getItem('aiolus_units')).toBeNull();
      expect(window.localStorage.getItem('aiolus_detail_mode')).toBeNull();
      expect(window.localStorage.getItem('other_app_key')).toBe('keep-me');
    });

    it('never performs any network requests during storage operations', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      await saveProfile(makeProfile('p1', 'PrivacyCheck'));
      await listProfiles();
      await exportAllOnDeviceData();
      await deleteAllOnDeviceData();
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('IndexedDB backend path', () => {
    it('opens aiolus_ondevice_v1 v1 with all 5 object stores and correct keyPaths', async () => {
      const mock = createMockIndexedDB();
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        writable: true,
        value: mock.factory,
      });

      await saveProfile(makeProfile('p1', 'IDB Profil'));
      await savePlace(makePlace('pl1', 'Okul', 'Kadıköy'));
      await saveSnapshot(makeSnapshot('pl1'));
      await saveAlertRule(makeRule('rule1', 'p1', 'pl1'));
      await saveTriggeredAlerts([makeAlert('al1', 'rule1', 'pl1')]);

      expect(mock.getOpenedMeta()).toEqual({ name: DB_NAME, version: DB_VERSION });
      expect(Array.from(mock.createdStores.keys())).toEqual([...STORE_NAMES]);
      expect(mock.createdStores.get('profiles')?.keyPath).toBe('id');
      expect(mock.createdStores.get('savedPlaces')?.keyPath).toBe('id');
      expect(mock.createdStores.get('snapshots')?.keyPath).toBe('placeId');
      expect(mock.createdStores.get('alertRules')?.keyPath).toBe('id');
      expect(mock.createdStores.get('triggeredAlerts')?.keyPath).toBe('id');

      expect((await listProfiles())[0]?.name).toBe('IDB Profil');
      expect((await listSavedPlaces())[0]?.label).toBe('Okul');
      expect((await getSnapshot('pl1'))?.placeId).toBe('pl1');
      expect((await listAlertRules())[0]?.id).toBe('rule1');
      expect((await listTriggeredAlerts())[0]?.id).toBe('al1');

      const exported = await exportAllOnDeviceData();
      expect(exported.schemaVersion).toBe(1);
      expect(exported.profiles).toHaveLength(1);
      expect(exported.savedPlaces).toHaveLength(1);
      expect(exported.snapshots).toHaveLength(1);
      expect(exported.alertRules).toHaveLength(1);

      window.localStorage.setItem('aiolus_lang', 'tr');
      await deleteAllOnDeviceData();

      expect(await listProfiles()).toEqual([]);
      expect(await listSavedPlaces()).toEqual([]);
      expect(await listSnapshots()).toEqual([]);
      expect(await listAlertRules()).toEqual([]);
      expect(await listTriggeredAlerts()).toEqual([]);
      expect(window.localStorage.getItem('aiolus_lang')).toBeNull();
    });

    it('gracefully falls back to memory DB when indexedDB.open throws', async () => {
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        writable: true,
        value: {
          open: () => {
            throw new Error('SecurityError: IndexedDB blocked');
          },
        },
      });

      await saveProfile(makeProfile('fallback-1', 'Fallback'));
      const profiles = await listProfiles();
      expect(profiles).toHaveLength(1);
      expect(profiles[0]?.name).toBe('Fallback');
    });
  });
});
