import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Logger } from 'pino';
import { createApp } from './app.js';
import { NodeCacheStore } from './cache/cache.js';
import { loadConfig, type AppConfig } from './config.js';
import { createLogger } from './logger.js';
import { createCombinedApp } from './staticApp.js';

export interface StartAiolusServerOptions {
  port: number;
  /** Bind host; defaults to loopback only (`127.0.0.1`). */
  host?: string;
  /** Directory containing the built Vite/PWA frontend (`index.html`, assets, sw.js). */
  webDistDir: string;
  /** Optional absolute or resolvable directory for boundaries / ERA5 / Tier-1 data. */
  dataDir?: string;
  /** Base environment; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  logger?: Logger;
  /** High request ceiling suitable for a single-user desktop client. */
  rateLimitMax?: number;
}

export interface RunningAiolusServer {
  url: string;
  host: string;
  port: number;
  close(): Promise<void>;
}

/**
 * Starts the AIOLUS API and built web frontend from one local origin.
 * Used by the Electron desktop shell; can also be embedded in tests.
 */
export async function startAiolusServer(
  options: StartAiolusServerOptions,
): Promise<RunningAiolusServer> {
  const indexPath = path.join(options.webDistDir, 'index.html');
  if (!fs.existsSync(indexPath)) {
    throw new Error(
      `Built web app not found at ${options.webDistDir}. Run "npm run build" before starting the desktop app.`,
    );
  }

  const host = options.host ?? '127.0.0.1';
  const url = `http://${host}:${options.port}`;
  const baseEnv = options.env ?? process.env;
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    NODE_ENV: baseEnv.NODE_ENV ?? 'production',
    PORT: String(options.port),
    CORS_ORIGIN: url,
    SERVE_WEB: 'true',
    WEB_DIST_DIR: options.webDistDir,
    ...(options.dataDir ? { DATA_DIR: options.dataDir } : {}),
  };

  const config: AppConfig = loadConfig(env);
  const logger = options.logger ?? createLogger({ level: config.LOG_LEVEL ?? 'error' });
  const cache = new NodeCacheStore({ checkperiod: config.NODE_ENV === 'test' ? 0 : 60 });
  const apiApp = createApp({
    config,
    cache,
    logger,
    rateLimitMax: options.rateLimitMax ?? 10_000,
  });
  const app = createCombinedApp(apiApp, options.webDistDir);
  const server = http.createServer(app);

  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => reject(error);
      server.once('error', onError);
      server.listen(options.port, host, () => {
        server.off('error', onError);
        resolve();
      });
    });
  } catch (error) {
    cache.close();
    throw error;
  }

  return {
    url,
    host,
    port: options.port,
    async close() {
      cache.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}
