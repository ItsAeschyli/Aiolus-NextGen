import { Router, type NextFunction, type Request, type Response } from 'express';
import type { SystemStatusResponse } from '@aiolus/shared-types';
import type { Era5ClimatologyStore } from '../adapters/era5.js';
import type { BoundariesStore } from '../boundaries/store.js';
import type { ICacheStore } from '../cache/cache.js';
import type { HazardOrchestrator } from '../services/hazardOrchestrator.js';
import { ensureGlobalGibsLayer, type Tier1Store } from '../tier1/store.js';

export interface CreateStatusRouterOptions {
  orchestrator: HazardOrchestrator;
  cache: ICacheStore;
  boundariesStore: BoundariesStore;
  era5Store: Era5ClimatologyStore;
  tier1Store?: Tier1Store;
}

const CORE_PROVIDER_IDS = new Set([
  'open-meteo-forecast',
  'open-meteo-aq',
  'open-meteo-flood',
]);

export function createStatusRouter(options: CreateStatusRouterOptions): Router {
  const { orchestrator, cache, boundariesStore, era5Store, tier1Store } = options;
  const router = Router();

  router.get('/status', async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const [cacheStats, boundariesManifest, era5Meta, tier1Manifest] = await Promise.all([
        cache.stats(),
        boundariesStore.getManifest().catch(() => null),
        era5Store.getMeta().catch(() => null),
        tier1Store ? tier1Store.getManifest().catch(() => null) : Promise.resolve(null),
      ]);

      const providers = orchestrator.getProviderHealthStatuses();
      const anyCoreDegraded = providers.some(
        (p) =>
          CORE_PROVIDER_IDS.has(p.id) &&
          (p.state === 'circuit_open' || p.state === 'degraded' || p.state === 'down'),
      );

      const payload: SystemStatusResponse = {
        status: anyCoreDegraded ? 'degraded' : 'ok',
        timestamp: new Date().toISOString(),
        providers,
        cache: {
          keys: cacheStats.keys,
          hits: cacheStats.hits,
          misses: cacheStats.misses,
        },
        artifacts: {
          boundariesGeneratedAt: boundariesManifest?.generatedAt ?? null,
          era5GeneratedAt: era5Meta?.generatedAt ?? null,
          era5CellCount: era5Meta?.cellCount ?? 0,
          tier1GeneratedAt: tier1Manifest?.generatedAt ?? null,
          tier1Layers: tier1Manifest ? ensureGlobalGibsLayer(tier1Manifest.layers) : [],
        },
      };

      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
