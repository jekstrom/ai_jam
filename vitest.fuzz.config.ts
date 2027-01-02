import { defineConfig } from 'vitest/config';

// Fuzz targets live in tests/**/*.fuzz.ts so `npm test` (tests/**/*.test.ts) skips them.
export default defineConfig({
  test: { include: ['tests/**/*.fuzz.ts'], passWithNoTests: true, setupFiles: ['tests/no-network.ts'], testTimeout: 600_000, hookTimeout: 60_000, fileParallelism: false },
});
