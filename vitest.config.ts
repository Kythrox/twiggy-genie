import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/**/test/**/*.test.ts',
      'apps/**/test/**/*.test.ts',
      'services/**/test/**/*.test.ts',
      'services/**/test/**/*.test.js',
    ],
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['./test/setup-env.ts'],
    // Integration tests share one PostgreSQL instance, so run files in order.
    fileParallelism: false,
    hookTimeout: 120_000,
    testTimeout: 60_000,
    reporters: 'default',
  },
});
