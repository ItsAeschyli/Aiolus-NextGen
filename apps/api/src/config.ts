import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const optionalNonEmptyString = z.preprocess((value) => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  }
  return value;
}, z.string().min(1).optional());

function booleanFromEnv(defaultValue: boolean) {
  return z.preprocess((value) => {
    if (value === undefined || value === null || value === '') {
      return defaultValue;
    }
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
        return true;
      }
      if (normalized === 'false' || normalized === '0' || normalized === 'no') {
        return false;
      }
    }
    return value;
  }, z.boolean());
}

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.preprocess(
    (value) => (value === undefined || value === '' ? 3001 : value),
    z.coerce.number().int().min(1).max(65535),
  ),
  CORS_ORIGIN: z.preprocess(
    (value) => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : 'http://localhost:5173'),
    z.string().min(1),
  ),
  ENABLE_MGM_PROXY: booleanFromEnv(true),
  MGM_BASE_URL: z.preprocess(
    (value) =>
      typeof value === 'string' && value.trim().length > 0
        ? value.trim()
        : 'https://servis.mgm.gov.tr/web',
    z.string().url(),
  ),
  DATA_DIR: z.preprocess(
    (value) => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : './data/generated'),
    z.string().min(1),
  ),
  SERVE_WEB: booleanFromEnv(true),
  WEB_DIST_DIR: optionalNonEmptyString,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
  // Optional server-side provider keys — NEVER expose in API responses or logs.
  OWM_API_KEY: optionalNonEmptyString,
  OPENAQ_API_KEY: optionalNonEmptyString,
  NASA_FIRMS_MAP_KEY: optionalNonEmptyString,
  CDSE_CLIENT_ID: optionalNonEmptyString,
  CDSE_CLIENT_SECRET: optionalNonEmptyString,
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}

export function parseAllowedOrigins(corsOrigin: string): string[] {
  return corsOrigin
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

/**
 * Resolves DATA_DIR reliably whether the API is launched from the monorepo root
 * or from apps/api/ via `npm run start -w @aiolus/api`.
 * Absolute paths are returned verbatim (so missing-artifact tests remain deterministic).
 */
export function resolveDataDir(dataDir: string): string {
  if (path.isAbsolute(dataDir)) {
    return dataDir;
  }

  const fromCwd = path.resolve(process.cwd(), dataDir);
  if (fs.existsSync(path.join(fromCwd, 'boundaries'))) {
    return fromCwd;
  }

  const fromRepoRoot = path.resolve(REPO_ROOT, dataDir);
  if (fs.existsSync(path.join(fromRepoRoot, 'boundaries'))) {
    return fromRepoRoot;
  }

  if (fs.existsSync(fromCwd)) {
    return fromCwd;
  }

  return fromRepoRoot;
}
