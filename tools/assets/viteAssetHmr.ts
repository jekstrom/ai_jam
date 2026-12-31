import { relative } from 'node:path';
import type { Plugin } from 'vite';

export interface AssetChangedPayload {
  file: string;
  kind: 'manifest' | 'image' | 'atlas' | 'audio' | 'other';
  timestamp: number;
}

function classifyAssetFile(relPath: string): AssetChangedPayload['kind'] {
  if (relPath.endsWith('manifest.json')) return 'manifest';
  if (/\.png$|\.webp$|\.jpe?g$/i.test(relPath)) return 'image';
  if (/\.json$/i.test(relPath)) return 'atlas';
  if (/\.ogg$|\.mp3$|\.wav$/i.test(relPath)) return 'audio';
  return 'other';
}

/**
 * Dev-only Vite plugin that watches content/assets/manifest.json and public/assets/
 * and notifies the running client over Vite HMR so textures/atlases reload without
 * restarting the game. Never runs in production builds (apply: 'serve').
 */
export function assetHotReloadPlugin(): Plugin {
  return {
    name: 'ai-jam-asset-hot-reload',
    apply: 'serve',
    configureServer(server) {
      const root = server.config.root;
      const watchTargets = [
        'content/assets/manifest.json',
        'public/assets',
      ];
      for (const target of watchTargets) {
        server.watcher.add(target);
      }

      const emit = (absFile: string): void => {
        const rel = relative(root, absFile).replace(/\\/g, '/');
        if (
          rel !== 'content/assets/manifest.json' &&
          !rel.startsWith('public/assets/')
        ) {
          return;
        }
        const payload: AssetChangedPayload = {
          file: rel,
          kind: classifyAssetFile(rel),
          timestamp: Date.now(),
        };
        server.ws.send({
          type: 'custom',
          event: 'ai-jam:asset-changed',
          data: payload,
        });
      };

      server.watcher.on('change', emit);
      server.watcher.on('add', emit);
    },
  };
}
