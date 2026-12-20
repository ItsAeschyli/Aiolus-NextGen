import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { NodeCacheStore } from './cache/cache.js';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { createCombinedApp } from './staticApp.js';

describe('Unified web + API server', () => {
  let tempDir: string | null = null;
  let cache: NodeCacheStore | null = null;

  afterEach(async () => {
    cache?.close();
    cache = null;
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  async function buildCombinedApp() {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiolus-web-dist-'));
    await fs.mkdir(path.join(tempDir, 'assets'), { recursive: true });
    await fs.writeFile(path.join(tempDir, 'index.html'), '<!doctype html><title>Aiolus</title>');
    await fs.writeFile(path.join(tempDir, 'sw.js'), 'self.addEventListener("install", () => {});');
    await fs.writeFile(path.join(tempDir, 'manifest.webmanifest'), '{"name":"Aiolus"}');
    await fs.writeFile(path.join(tempDir, 'assets', 'app-abc123.js'), 'console.log("aiolus");');

    const config = loadConfig({
      NODE_ENV: 'test',
      PORT: '3001',
      CORS_ORIGIN: 'http://localhost:3001',
      DATA_DIR: './data/generated',
    });
    cache = new NodeCacheStore({ checkperiod: 0 });
    const apiApp = createApp({
      config,
      cache,
      logger: createLogger({ level: 'silent' }),
    });
    return createCombinedApp(apiApp, tempDir);
  }

  it('serves the built SPA shell with no-cache headers', async () => {
    const app = await buildCombinedApp();
    const res = await request(app).get('/');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.text).toContain('<title>Aiolus</title>');
  });

  it('serves hashed assets as immutable and service worker files as no-cache', async () => {
    const app = await buildCombinedApp();

    const asset = await request(app).get('/assets/app-abc123.js');
    expect(asset.status).toBe(200);
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');

    const sw = await request(app).get('/sw.js');
    expect(sw.status).toBe(200);
    expect(sw.headers['cache-control']).toBe('no-cache');

    const manifest = await request(app).get('/manifest.webmanifest');
    expect(manifest.status).toBe(200);
    expect(manifest.headers['cache-control']).toBe('no-cache');
  });

  it('delegates /api routes to the API app with headers intact', async () => {
    const app = await buildCombinedApp();

    const health = await request(app).get('/api/v1/health');
    expect(health.status).toBe(200);
    expect(health.body).toMatchObject({ status: 'ok', service: 'aiolus-api' });
    expect(health.headers['content-security-policy']).toContain("default-src 'none'");

    const missing = await request(app).get('/api/v1/does-not-exist');
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ error: 'not_found' });
  });

  it('falls back to index.html for client-side deep links', async () => {
    const app = await buildCombinedApp();
    const res = await request(app).get('/settings');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.text).toContain('<title>Aiolus</title>');
  });
});
