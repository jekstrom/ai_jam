import { defineConfig } from 'vitest/config';

// End-to-end tests start the dev server and headless Chrome, so they use the network
// and are NOT part of `npm test`. Run with `npm run test:e2e`.
export default defineConfig({
  test: { include: ['e2e/**/*.e2e.test.ts'], setupFiles: ['e2e/support/setup.ts'], testTimeout: 120_000, hookTimeout: 120_000, fileParallelism: false },
});
