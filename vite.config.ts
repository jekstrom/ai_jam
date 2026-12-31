import { defineConfig } from 'vitest/config';
import { devloopPlugin } from './tools/devbridge/vitePlugin.ts';
import { levelDevPlugin } from './tools/level/devPlugin.ts';
import { assetHotReloadPlugin } from './tools/assets/viteAssetHmr.ts';

// Relative base keeps the build working from an itch.io iframe or any sub-path.
export default defineConfig({
  base: './',
  plugins: [devloopPlugin(), levelDevPlugin(), assetHotReloadPlugin()],
  server: { port: 5173, host: true },
  build: { target: 'es2022' },
  test: { include: ['tests/**/*.test.ts'], setupFiles: ['tests/no-network.ts'] },
});
