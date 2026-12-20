import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { createApp } from './app.js';
import { NodeCacheStore } from './cache/cache.js';
import { REPO_ROOT, loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { createCombinedApp } from './staticApp.js';

// Load repo-root .env first (covers `npm run start -w @aiolus/api` and `npm run dev:api`),
// then fall back to cwd .env without overriding already-defined environment variables.
dotenv.config({ path: path.resolve(REPO_ROOT, '.env') });
dotenv.config();

const config = loadConfig();
const logger = createLogger({ level: config.LOG_LEVEL });
const cache = new NodeCacheStore();
const apiApp = createApp({ config, cache, logger });

const webDistDir = config.WEB_DIST_DIR
  ? path.isAbsolute(config.WEB_DIST_DIR)
    ? config.WEB_DIST_DIR
    : path.resolve(REPO_ROOT, config.WEB_DIST_DIR)
  : path.resolve(REPO_ROOT, 'apps/web/dist');

let app = apiApp;
let servingWeb = false;
if (config.SERVE_WEB) {
  if (fs.existsSync(path.join(webDistDir, 'index.html'))) {
    app = createCombinedApp(apiApp, webDistDir);
    servingWeb = true;
    logger.info({ webDistDir }, 'Serving built Aiolus web app alongside the API');
  } else {
    logger.warn(
      { webDistDir },
      'Built web app not found; running API-only. Run `npm run build` to serve the unified app.',
    );
  }
}

const server = app.listen(config.PORT, () => {
  logger.info(
    {
      port: config.PORT,
      env: config.NODE_ENV,
      mgmProxyEnabled: config.ENABLE_MGM_PROXY,
      servingWeb,
    },
    servingWeb ? 'Aiolus web + API server started' : 'Aiolus API server started',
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
