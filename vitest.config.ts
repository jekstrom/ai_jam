import { defineConfig } from 'vitest/config';

// Property tests spawn CLI processes and run QA simulations; slower CI runners exceeded the 5s default.
export default defineConfig({
  test: { include: ['tests/**/*.test.ts'], setupFiles: ['tests/no-network.ts'], testTimeout: 60_000, hookTimeout: 60_000 },
});
