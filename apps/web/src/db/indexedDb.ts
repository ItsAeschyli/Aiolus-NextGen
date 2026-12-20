import type {
  LocalAlertRule,
  PersonalProfile,
  SavedPlace,
  SavedPlaceSnapshot,
  TriggeredLocalAlert,
} from '@aiolus/shared-types';

export const DB_NAME = 'aiolus_ondevice_v1';
export const DB_VERSION = 1;

export const STORE_NAMES = [
  'profiles',
  'savedPlaces',
  'snapshots',
  'alertRules',
  'triggeredAlerts',
] as const;

export type StoreName = (typeof STORE_NAMES)[number];

export interface OnDeviceDataExport {
  exportedAt: string;
  schemaVersion: 1;
  profiles: PersonalProfile[];
  savedPlaces: SavedPlace[];
  snapshots: SavedPlaceSnapshot[];
  alertRules: LocalAlertRule[];
}

interface MemoryStoreState {
  profiles: Map<string, PersonalProfile>;
  savedPlaces: Map<string, SavedPlace>;
  snapshots: Map<string, SavedPlaceSnapshot>;
  alertRules: Map<string, LocalAlertRule>;
  triggeredAlerts: Map<string, TriggeredLocalAlert>;
}

const memoryDb: MemoryStoreState = {
  profiles: new Map(),
  savedPlaces: new Map(),
  snapshots: new Map(),
  alertRules: new Map(),
  triggeredAlerts: new Map(),
};

let cachedDbPromise: Promise<IDBDatabase | null> | null = null;
let cachedIdbFactory: IDBFactory | null = null;

function cloneRecord<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

function getIdbFactory(): IDBFactory | null {
  if (typeof globalThis === 'undefined') {
    return null;
  }
  try {
    const factory = globalThis.indexedDB;
    if (factory && typeof factory.open === 'function') {
      return factory;
    }
  } catch {
    // Blocked in restricted / opaque-origin environments
  }
  return null;
}

function closeCachedDb(): void {
  const prevPromise = cachedDbPromise;
  cachedDbPromise = null;
  cachedIdbFactory = null;
  if (prevPromise) {
    void prevPromise
      .then((db) => {
        try {
          db?.close();
        } catch {
          // Ignore close errors
        }
      })
      .catch(() => {
        // Ignore open errors
      });
  }
}

function openDatabase(): Promise<IDBDatabase | null> {
  const factory = getIdbFactory();
  if (!factory) {
    closeCachedDb();
    return Promise.resolve(null);
  }

  if (cachedDbPromise && cachedIdbFactory === factory) {
    return cachedDbPromise;
  }

  if (cachedIdbFactory && cachedIdbFactory !== factory) {
    closeCachedDb();
  }

  cachedIdbFactory = factory;
  cachedDbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = factory.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('profiles')) {
          db.createObjectStore('profiles', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('savedPlaces')) {
          db.createObjectStore('savedPlaces', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('snapshots')) {
          db.createObjectStore('snapshots', { keyPath: 'placeId' });
        }
        if (!db.objectStoreNames.contains('alertRules')) {
          db.createObjectStore('alertRules', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('triggeredAlerts')) {
          db.createObjectStore('triggeredAlerts', { keyPath: 'id' });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          if (cachedIdbFactory === factory) {
            cachedDbPromise = null;
            cachedIdbFactory = null;
          }
        };
        db.onclose = () => {
          if (cachedIdbFactory === factory) {
            cachedDbPromise = null;
            cachedIdbFactory = null;
          }
        };
        resolve(db);
      };

      request.onerror = () => {
        if (cachedIdbFactory === factory) {
          cachedDbPromise = null;
          cachedIdbFactory = null;
        }
        resolve(null);
      };

      request.onblocked = () => {
        if (cachedIdbFactory === factory) {
          cachedDbPromise = null;
          cachedIdbFactory = null;
        }
        resolve(null);
      };
    } catch {
      cachedDbPromise = null;
      cachedIdbFactory = null;
      resolve(null);
    }
  });

  return cachedDbPromise;
}

function idbGetAll<T>(db: IDBDatabase, storeName: StoreName): Promise<T[]> {
  return new Promise<T[]>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve((req.result as T[]) ?? []);
    req.onerror = () => reject(req.error ?? new Error(`Failed reading store ${storeName}`));
  });
}

function idbGet<T>(db: IDBDatabase, storeName: StoreName, key: string): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(key);
    req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
    req.onerror = () => reject(req.error ?? new Error(`Failed reading key from ${storeName}`));
  });
}

function idbPut<T>(db: IDBDatabase, storeName: StoreName, record: T): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error(`Failed writing store ${storeName}`));
    tx.onabort = () => reject(tx.error ?? new Error(`Transaction aborted on ${storeName}`));
  });
}

function idbDelete(db: IDBDatabase, storeName: StoreName, key: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error(`Failed deleting key from ${storeName}`));
    tx.onabort = () => reject(tx.error ?? new Error(`Transaction aborted on ${storeName}`));
  });
}

function idbClear(db: IDBDatabase, storeName: StoreName): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error(`Failed clearing store ${storeName}`));
    tx.onabort = () => reject(tx.error ?? new Error(`Transaction aborted on ${storeName}`));
  });
}

function idbReplaceAll<T>(
  db: IDBDatabase,
  storeName: StoreName,
  records: readonly T[],
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.clear();
    for (const record of records) {
      store.put(record);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error(`Failed replacing store ${storeName}`));
    tx.onabort = () => reject(tx.error ?? new Error(`Transaction aborted on ${storeName}`));
  });
}

function normalizeProfileRecord(profile: PersonalProfile): PersonalProfile & { id: string } {
  const id =
    typeof profile.id === 'string' && profile.id.trim().length > 0 ? profile.id.trim() : 'default';
  return {
    ...cloneRecord(profile),
    id,
  };
}

function clearAiolusLocalStorageKeys(): void {
  try {
    const storage =
      typeof window !== 'undefined' && window.localStorage
        ? window.localStorage
        : typeof globalThis !== 'undefined' && 'localStorage' in globalThis
          ? globalThis.localStorage
          : null;

    if (!storage || typeof storage.length !== 'number') {
      return;
    }

    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key && key.startsWith('aiolus_')) {
        keysToRemove.push(key);
      }
    }

    for (const key of keysToRemove) {
      storage.removeItem(key);
    }
  } catch {
    // Ignore storage access restrictions (e.g. SSR or strict privacy mode)
  }
}

export async function listProfiles(): Promise<PersonalProfile[]> {
  const db = await openDatabase();
  if (db) {
    try {
      return await idbGetAll<PersonalProfile>(db, 'profiles');
    } catch {
      // Fall through to in-memory store
    }
  }
  return Array.from(memoryDb.profiles.values(), (item) => cloneRecord(item));
}

export async function saveProfile(profile: PersonalProfile): Promise<void> {
  const normalized = normalizeProfileRecord(profile);
  const db = await openDatabase();
  if (db) {
    try {
      await idbPut(db, 'profiles', normalized);
      return;
    } catch {
      // Fall through to in-memory store
    }
  }
  memoryDb.profiles.set(normalized.id, normalized);
}

export async function deleteProfile(id: string): Promise<void> {
  const db = await openDatabase();
  if (db) {
    try {
      await idbDelete(db, 'profiles', id);
      return;
    } catch {
      // Fall through to in-memory store
    }
  }
  memoryDb.profiles.delete(id);
}

export async function listSavedPlaces(): Promise<SavedPlace[]> {
  const db = await openDatabase();
  if (db) {
    try {
      return await idbGetAll<SavedPlace>(db, 'savedPlaces');
    } catch {
      // Fall through to in-memory store
    }
  }
  return Array.from(memoryDb.savedPlaces.values(), (item) => cloneRecord(item));
}

export async function savePlace(place: SavedPlace): Promise<void> {
  const cloned = cloneRecord(place);
  const db = await openDatabase();
  if (db) {
    try {
      await idbPut(db, 'savedPlaces', cloned);
      return;
    } catch {
      // Fall through to in-memory store
    }
  }
  memoryDb.savedPlaces.set(cloned.id, cloned);
}

export async function deleteSavedPlace(id: string): Promise<void> {
  const db = await openDatabase();
  if (db) {
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['savedPlaces', 'snapshots'], 'readwrite');
        tx.objectStore('savedPlaces').delete(id);
        tx.objectStore('snapshots').delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Failed deleting saved place'));
        tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted deleting saved place'));
      });
      return;
    } catch {
      // Fall through to in-memory store
    }
  }
  memoryDb.savedPlaces.delete(id);
  memoryDb.snapshots.delete(id);
}

export async function getSnapshot(placeId: string): Promise<SavedPlaceSnapshot | null> {
  const db = await openDatabase();
  if (db) {
    try {
      return await idbGet<SavedPlaceSnapshot>(db, 'snapshots', placeId);
    } catch {
      // Fall through to in-memory store
    }
  }
  const hit = memoryDb.snapshots.get(placeId);
  return hit ? cloneRecord(hit) : null;
}

export async function listSnapshots(): Promise<SavedPlaceSnapshot[]> {
  const db = await openDatabase();
  if (db) {
    try {
      return await idbGetAll<SavedPlaceSnapshot>(db, 'snapshots');
    } catch {
      // Fall through to in-memory store
    }
  }
  return Array.from(memoryDb.snapshots.values(), (item) => cloneRecord(item));
}

export async function saveSnapshot(snapshot: SavedPlaceSnapshot): Promise<void> {
  const cloned = cloneRecord(snapshot);
  const db = await openDatabase();
  if (db) {
    try {
      await idbPut(db, 'snapshots', cloned);
      return;
    } catch {
      // Fall through to in-memory store
    }
  }
  memoryDb.snapshots.set(cloned.placeId, cloned);
}

export async function listAlertRules(): Promise<LocalAlertRule[]> {
  const db = await openDatabase();
  if (db) {
    try {
      return await idbGetAll<LocalAlertRule>(db, 'alertRules');
    } catch {
      // Fall through to in-memory store
    }
  }
  return Array.from(memoryDb.alertRules.values(), (item) => cloneRecord(item));
}

export async function saveAlertRule(rule: LocalAlertRule): Promise<void> {
  const cloned = cloneRecord(rule);
  const db = await openDatabase();
  if (db) {
    try {
      await idbPut(db, 'alertRules', cloned);
      return;
    } catch {
      // Fall through to in-memory store
    }
  }
  memoryDb.alertRules.set(cloned.id, cloned);
}

export async function deleteAlertRule(id: string): Promise<void> {
  const db = await openDatabase();
  if (db) {
    try {
      await idbDelete(db, 'alertRules', id);
      return;
    } catch {
      // Fall through to in-memory store
    }
  }
  memoryDb.alertRules.delete(id);
}

export async function listTriggeredAlerts(): Promise<TriggeredLocalAlert[]> {
  const db = await openDatabase();
  if (db) {
    try {
      return await idbGetAll<TriggeredLocalAlert>(db, 'triggeredAlerts');
    } catch {
      // Fall through to in-memory store
    }
  }
  return Array.from(memoryDb.triggeredAlerts.values(), (item) => cloneRecord(item));
}

export async function saveTriggeredAlerts(alerts: TriggeredLocalAlert[]): Promise<void> {
  const cloned = alerts.map((alert) => cloneRecord(alert));
  const db = await openDatabase();
  if (db) {
    try {
      await idbReplaceAll(db, 'triggeredAlerts', cloned);
      return;
    } catch {
      // Fall through to in-memory store
    }
  }
  memoryDb.triggeredAlerts.clear();
  for (const alert of cloned) {
    memoryDb.triggeredAlerts.set(alert.id, alert);
  }
}

export async function clearTriggeredAlerts(): Promise<void> {
  const db = await openDatabase();
  if (db) {
    try {
      await idbClear(db, 'triggeredAlerts');
      return;
    } catch {
      // Fall through to in-memory store
    }
  }
  memoryDb.triggeredAlerts.clear();
}

export async function exportAllOnDeviceData(): Promise<OnDeviceDataExport> {
  const [profiles, savedPlaces, snapshots, alertRules] = await Promise.all([
    listProfiles(),
    listSavedPlaces(),
    listSnapshots(),
    listAlertRules(),
  ]);

  return {
    exportedAt: new Date().toISOString(),
    schemaVersion: 1,
    profiles,
    savedPlaces,
    snapshots,
    alertRules,
  };
}

export async function deleteAllOnDeviceData(): Promise<void> {
  const db = await openDatabase();
  if (db) {
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([...STORE_NAMES], 'readwrite');
        for (const storeName of STORE_NAMES) {
          tx.objectStore(storeName).clear();
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Failed clearing all stores'));
        tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted clearing all stores'));
      });
    } catch {
      // Ensure memory fallback and localStorage are still cleared
    }
  }

  memoryDb.profiles.clear();
  memoryDb.savedPlaces.clear();
  memoryDb.snapshots.clear();
  memoryDb.alertRules.clear();
  memoryDb.triggeredAlerts.clear();

  clearAiolusLocalStorageKeys();
}

export function resetMemoryDbForTests(): void {
  closeCachedDb();
  memoryDb.profiles.clear();
  memoryDb.savedPlaces.clear();
  memoryDb.snapshots.clear();
  memoryDb.alertRules.clear();
  memoryDb.triggeredAlerts.clear();
}
