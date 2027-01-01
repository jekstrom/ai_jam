import { defineConfig } from 'vitest/config';
import { devloopPlugin } from './tools/devbridge/vitePlugin.ts';
import { levelDevPlugin } from './tools/level/devPlugin.ts';
import { assetHotReloadPlugin } from './tools/assets/viteAssetHmr.ts';
import { runtimeAssetManifestPlugin } from './tools/assets/runtimeManifestPlugin.ts';

// Relative base keeps the build working from an itch.io iframe or any sub-path.
export default defineConfig({
  base: './',
  plugins: [devloopPlugin(), levelDevPlugin(), assetHotReloadPlugin(), runtimeAssetManifestPlugin()],
  server: { port: 5173, host: true },
  worker: { format: 'es' },
  build: { target: 'es2022' },
  test: { include: ['tests/**/*.test.ts'], setupFiles: ['tests/no-network.ts'] },
});
