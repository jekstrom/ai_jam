import { defineConfig } from 'vitest/config';

// Relative base keeps the build working from an itch.io iframe or any sub-path.
export default defineConfig({
  base: './',
  server: { port: 5173, host: true },
  build: { target: 'es2022' },
  test: { include: ['tests/**/*.test.ts'], setupFiles: ['tests/no-network.ts'] },
});
