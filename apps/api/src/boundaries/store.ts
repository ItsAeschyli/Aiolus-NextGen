import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AdminUnitDetailResponse,
  AdminUnitRecord,
  BoundariesManifest,
} from '@aiolus/shared-types';

export interface LoadedAdminIndex {
  units: AdminUnitRecord[];
  byId: Map<string, AdminUnitRecord>;
  childrenByParent: Map<string, AdminUnitRecord[]>;
  adm0Units: AdminUnitRecord[];
}

function compareAdminUnitsTr(a: AdminUnitRecord, b: AdminUnitRecord): number {
  return a.nameTr.localeCompare(b.nameTr, 'tr');
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
}

/**
 * Lazy in-memory store for generated boundary metadata (`admin-index.json` and `manifest.json`).
 * Never fabricates units if artifacts are absent; supports `reset()` for tests and hot-reload.
 */
export class BoundariesStore {
  private readonly boundariesDir: string;
  private adminIndexCache: LoadedAdminIndex | null = null;
  private manifestCache: BoundariesManifest | null = null;

  constructor(boundariesDir: string) {
    this.boundariesDir = path.resolve(boundariesDir);
  }

  getBoundariesDir(): string {
    return this.boundariesDir;
  }

  reset(): void {
    this.adminIndexCache = null;
    this.manifestCache = null;
  }

  async getManifest(): Promise<BoundariesManifest | null> {
    if (this.manifestCache) {
      return this.manifestCache;
    }

    const manifestPath = path.join(this.boundariesDir, 'manifest.json');
    try {
      const raw = await fs.readFile(manifestPath, 'utf8');
      const parsed = JSON.parse(raw) as BoundariesManifest;
      this.manifestCache = parsed;
      return parsed;
    } catch (err) {
      if (isEnoent(err)) {
        return null;
      }
      throw err;
    }
  }

  async getAdminIndex(): Promise<LoadedAdminIndex | null> {
    if (this.adminIndexCache) {
      return this.adminIndexCache;
    }

    const indexPath = path.join(this.boundariesDir, 'admin-index.json');
    try {
      const raw = await fs.readFile(indexPath, 'utf8');
      const parsed = JSON.parse(raw) as AdminUnitRecord[];
      if (!Array.isArray(parsed)) {
        throw new Error('admin-index.json must contain a JSON array of AdminUnitRecord');
      }

      const byId = new Map<string, AdminUnitRecord>();
      const childrenByParent = new Map<string, AdminUnitRecord[]>();
      const adm0Units: AdminUnitRecord[] = [];

      for (const unit of parsed) {
        byId.set(unit.unitId, unit);
        if (unit.level === 0 || unit.parentId === null) {
          adm0Units.push(unit);
        }
        if (unit.parentId !== null) {
          const siblings = childrenByParent.get(unit.parentId);
          if (siblings) {
            siblings.push(unit);
          } else {
            childrenByParent.set(unit.parentId, [unit]);
          }
        }
      }

      adm0Units.sort(compareAdminUnitsTr);
      for (const list of childrenByParent.values()) {
        list.sort(compareAdminUnitsTr);
      }

      const loaded: LoadedAdminIndex = {
        units: parsed,
        byId,
        childrenByParent,
        adm0Units,
      };
      this.adminIndexCache = loaded;
      return loaded;
    } catch (err) {
      if (isEnoent(err)) {
        return null;
      }
      throw err;
    }
  }

  async getChildren(parentId?: string): Promise<AdminUnitRecord[] | null> {
    const index = await this.getAdminIndex();
    if (!index) {
      return null;
    }

    if (!parentId || parentId.toLowerCase() === 'world') {
      return [...index.adm0Units];
    }

    const children = index.childrenByParent.get(parentId);
    return children ? [...children] : [];
  }

  async getUnitDetail(unitId: string): Promise<AdminUnitDetailResponse | null | 'unavailable'> {
    const index = await this.getAdminIndex();
    if (!index) {
      return 'unavailable';
    }

    const unit = index.byId.get(unitId);
    if (!unit) {
      return null;
    }

    const ancestors: AdminUnitRecord[] = [];
    const visited = new Set<string>([unit.unitId]);
    let currentParentId = unit.parentId;

    while (currentParentId !== null) {
      if (visited.has(currentParentId)) {
        break;
      }
      visited.add(currentParentId);
      const parent = index.byId.get(currentParentId);
      if (!parent) {
        break;
      }
      ancestors.push(parent);
      currentParentId = parent.parentId;
    }

    ancestors.reverse();

    const childrenCount = index.childrenByParent.get(unit.unitId)?.length ?? 0;
    return {
      unit,
      ancestors,
      childrenCount,
    };
  }
}
