import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const repoRoot = process.cwd();
const dataDir = path.resolve(repoRoot, 'data', 'generated');

// On Windows, prefer the system-installed Microsoft Edge channel by default
// so Playwright runs reliably without external browser binary downloads.
const browserChannel =
  process.env.PLAYWRIGHT_BROWSER_CHANNEL ??
  (process.platform === 'win32' ? 'msedge' : undefined);

export default defineConfig({
  testDir: './apps/web/e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    locale: 'tr-TR',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        ...(browserChannel ? { channel: browserChannel } : {}),
        viewport: { width: 1280, height: 800 },
      },
    },
  ],
  webServer: [
    {
      command: 'node apps/api/dist/server.js',
      url: 'http://localhost:3001/api/v1/health',
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: {
        ...process.env,
        PORT: '3001',
        CORS_ORIGIN: 'http://localhost:5173,http://localhost:4173',
        DATA_DIR: dataDir,
      },
    },
    {
      command: 'npm run dev -w @aeolus/web -- --port 5173 --strictPort',
      url: 'http://localhost:5173',
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        ...process.env,
      },
    },
  ],
});
