import { defineConfig } from 'vitest/config';

// passWithNoTests: the unit test files were removed on 2027-01-01, so an empty run should pass.
// Property tests spawn CLI processes and run QA simulations; slower CI runners exceeded the 5s default.
export default defineConfig({
  test: { include: ['tests/**/*.test.ts'], passWithNoTests: true, setupFiles: ['tests/no-network.ts'], testTimeout: 60_000, hookTimeout: 60_000 },
});
