import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    workspace: [
      'packages/shared-types',
      'packages/scoring',
      'apps/api',
      'apps/web',
    ],
  },
});
