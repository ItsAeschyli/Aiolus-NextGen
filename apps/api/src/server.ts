import path from 'node:path';
import dotenv from 'dotenv';
import { createApp } from './app.js';
import { NodeCacheStore } from './cache/cache.js';
import { REPO_ROOT, loadConfig } from './config.js';
import { createLogger } from './logger.js';

// Load repo-root .env first (covers `npm run start -w @aiolus/api` and `npm run dev:api`),
// then fall back to cwd .env without overriding already-defined environment variables.
dotenv.config({ path: path.resolve(REPO_ROOT, '.env') });
dotenv.config();

const config = loadConfig();
const logger = createLogger({ level: config.LOG_LEVEL });
const cache = new NodeCacheStore();
const app = createApp({ config, cache, logger });

const server = app.listen(config.PORT, () => {
  logger.info(
    {
      port: config.PORT,
      env: config.NODE_ENV,
      mgmProxyEnabled: config.ENABLE_MGM_PROXY,
    },
    'Aiolus API server started',
  );
});

function shutdown(signal: string): void {
  logger.info({ signal }, 'Shutting down Aiolus API server');
  server.close(() => {
    cache.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
