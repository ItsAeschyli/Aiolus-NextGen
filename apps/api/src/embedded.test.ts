import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startAiolusServer, type RunningAiolusServer } from './embedded.js';

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

describe('startAiolusServer (embedded desktop server)', () => {
  const tempDirs: string[] = [];
  const runningServers: RunningAiolusServer[] = [];

  afterEach(async () => {
    while (runningServers.length > 0) {
      const server = runningServers.pop();
      await server?.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  async function createTempWebDist(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiolus-desktop-web-'));
    tempDirs.push(dir);
    await fs.writeFile(path.join(dir, 'index.html'), '<!doctype html><title>Aiolus Desktop</title>');
    return dir;
  }

  it('rejects a missing built web bundle with a clear message', async () => {
    const missingDir = path.join(os.tmpdir(), 'aiolus-does-not-exist-web');
    await expect(
      startAiolusServer({ port: await findFreePort(), webDistDir: missingDir }),
    ).rejects.toThrow(/Built web app not found/);
  });

  it('serves SPA routes and API health on the configured loopback port', async () => {
    const webDistDir = await createTempWebDist();
    const port = await findFreePort();
    const server = await startAiolusServer({
      port,
      host: '127.0.0.1',
      webDistDir,
      env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
    });
    runningServers.push(server);

    expect(server.url).toBe(`http://127.0.0.1:${port}`);

    const home = await fetch(`${server.url}/`);
    expect(home.status).toBe(200);
    expect(await home.text()).toContain('<title>Aiolus Desktop</title>');

    const deepLink = await fetch(`${server.url}/settings`);
    expect(deepLink.status).toBe(200);

    const health = await fetch(`${server.url}/api/v1/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: 'ok', service: 'aiolus-api' });
  });

  it('fails with EADDRINUSE when the fixed desktop port is already occupied', async () => {
    const webDistDir = await createTempWebDist();
    const port = await findFreePort();
    const first = await startAiolusServer({
      port,
      webDistDir,
      env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
    });
    runningServers.push(first);

    await expect(
      startAiolusServer({ port, webDistDir, env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' } }),
    ).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });
});
