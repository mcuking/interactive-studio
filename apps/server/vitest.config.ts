import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Must run before tests import env.ts / executors-real.ts: never let the local .env select a real executor.
    setupFiles: ['./src/test-setup.ts'],
  },
});
