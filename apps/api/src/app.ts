import path from 'node:path';
import cors from 'cors';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import type { Logger } from 'pino';
import { Era5ClimatologyStore } from './adapters/era5.js';
import { BoundariesStore } from './boundaries/store.js';
import { NodeCacheStore, type ICacheStore } from './cache/cache.js';
import { loadConfig, parseAllowedOrigins, resolveDataDir, type AppConfig } from './config.js';
import { createLogger } from './logger.js';
import { createBoundariesRouter } from './routes/boundaries.js';
import { createGeocodeRouter } from './routes/geocode.js';
import { createHazardRouter } from './routes/hazard.js';
import { createStatusRouter } from './routes/status.js';
import { createTier1Router } from './routes/tier1.js';
import { HazardOrchestrator } from './services/hazardOrchestrator.js';
import { Tier1Store } from './tier1/store.js';

export const API_SERVICE_NAME = 'aeolus-api';
export const API_VERSION = '0.1.0';

export interface CreateAppOptions {
  config?: AppConfig;
  cache?: ICacheStore;
  logger?: Logger;
  boundariesStore?: BoundariesStore;
  era5Store?: Era5ClimatologyStore;
  tier1Store?: Tier1Store;
  orchestrator?: HazardOrchestrator;
  fetchImpl?: typeof fetch;
  enableRemoteGeocode?: boolean;
  enableOverpassFallback?: boolean;
  now?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const config = options.config ?? loadConfig();
  const logger = options.logger ?? createLogger({ level: config.LOG_LEVEL });
  const cache = options.cache ?? new NodeCacheStore({ checkperiod: config.NODE_ENV === 'test' ? 0 : 60 });
  const resolvedDataDir = resolveDataDir(config.DATA_DIR);
  const boundariesStore =
    options.boundariesStore ?? new BoundariesStore(path.join(resolvedDataDir, 'boundaries'));
  const era5Store =
    options.era5Store ?? new Era5ClimatologyStore(path.join(resolvedDataDir, 'era5'));
  const tier1Store =
    options.tier1Store ?? new Tier1Store(path.join(resolvedDataDir, 'tier1-turkey'));
  const orchestrator =
    options.orchestrator ??
    new HazardOrchestrator({
      config,
      cache,
      era5Store,
      tier1Store,
      fetchFn: options.fetchImpl,
      now: options.now,
      sleepFn: options.sleepFn,
    });
  const allowedOrigins = new Set(parseAllowedOrigins(config.CORS_ORIGIN));

  const app = express();
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          baseUri: ["'none'"],
          connectSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'blob:', 'https://gibs.earthdata.nasa.gov'],
          formAction: ["'none'"],
          frameAncestors: ["'none'"],
          objectSrc: ["'none'"],
          scriptSrc: ["'none'"],
          styleSrc: ["'none'"],
          workerSrc: ["'self'", 'blob:'],
        },
      },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) {
          callback(null, true);
          return;
        }
        callback(null, allowedOrigins.has(origin));
      },
      methods: ['GET', 'POST', 'HEAD', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Accept', 'Range', 'If-None-Match'],
      exposedHeaders: ['Content-Range', 'Content-Length', 'Accept-Ranges', 'ETag', 'X-Aeolus-Generated-At'],
      credentials: false,
      optionsSuccessStatus: 204,
    }),
  );

  app.use(express.json({ limit: '64kb' }));

  const windowMs = options.rateLimitWindowMs ?? 15 * 60 * 1000;

  const tileRateLimiter = rateLimit({
    windowMs,
    limit: options.rateLimitMax ? options.rateLimitMax * 5 : 1500,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      error: 'rate_limit_exceeded',
      message: 'Too many tile requests, please try again later.',
    },
  });

  const apiRateLimiter = rateLimit({
    windowMs,
    limit: options.rateLimitMax ?? 300,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: (req) => req.path.startsWith('/tiles/'),
    message: {
      error: 'rate_limit_exceeded',
      message: 'Too many requests, please try again later.',
    },
  });

  app.use('/api/v1/tiles', tileRateLimiter);
  app.use('/api/v1', apiRateLimiter);

  app.get('/api/v1/health', (_req: Request, res: Response): void => {
    res.status(200).json({
      status: 'ok',
      service: API_SERVICE_NAME,
      version: API_VERSION,
      timestamp: new Date().toISOString(),
    });
  });

  app.use(
    '/api/v1',
    createStatusRouter({
      orchestrator,
      cache,
      boundariesStore,
      era5Store,
      tier1Store,
    }),
  );
  app.use('/api/v1', createBoundariesRouter({ store: boundariesStore }));
  app.use(
    '/api/v1',
    createTier1Router({
      store: tier1Store,
      cache,
      fetchFn: options.fetchImpl,
      enableOverpassFallback: options.enableOverpassFallback,
    }),
  );
  app.use(
    '/api/v1',
    createGeocodeRouter({
      store: boundariesStore,
      cache,
      logger,
      fetchImpl: options.fetchImpl,
      enableRemoteGeocode: options.enableRemoteGeocode,
    }),
  );
  app.use('/api/v1', createHazardRouter({ orchestrator }));

  app.use((_req: Request, res: Response): void => {
    res.status(404).json({
      error: 'not_found',
      message: 'The requested endpoint does not exist.',
    });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    if (err instanceof SyntaxError && Reflect.get(err, 'status') === 400) {
      res.status(400).json({
        error: 'invalid_json',
        message: 'Malformed JSON request body.',
      });
      return;
    }

    const safeErrorName = err instanceof Error ? err.name : 'UnknownError';
    logger.error({ errorName: safeErrorName }, 'Unhandled API error');

    res.status(500).json({
      error: 'internal_server_error',
      message: 'An unexpected error occurred.',
    });
  });

  return app;
}
