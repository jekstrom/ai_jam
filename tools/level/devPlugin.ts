import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import type { Plugin, ViteDevServer } from 'vite';
import { importLdtkProject } from '../../src/level/ldtk.ts';
import { writeLevelFile } from './store.ts';

export const LEVELS_RELOAD_EVENT = 'ai-jam:levels-changed';

/**
 * Dev-only Vite plugin: watches content/levels/**, re-imports changed .ldtk files into
 * content/levels/rooms, and notifies the running game over the HMR websocket.
 * `apply: 'serve'` keeps it out of production builds and the release ZIP.
 */
export function levelDevPlugin(options: { contentDir?: string } = {}): Plugin {
  return {
    name: 'ai-jam-level-dev',
    apply: 'serve',
    configureServer(server: ViteDevServer) {
      const root = server.config.root;
      const contentDir = resolve(root, options.contentDir ?? 'content');
      const levelsDir = join(contentDir, 'levels');
      const ldtkDir = join(levelsDir, 'ldtk');
      server.watcher.add(levelsDir);

      const rel = (p: string) => relative(root, p).split(sep).join('/');
      const isLevelFile = (p: string) => {
        const r = relative(levelsDir, p);
        return r !== '' && !r.startsWith('..');
      };

      const reimport = (file: string): { rooms: string[]; issues: string[] } => {
        const sourcePath = rel(file);
        try {
          const project = JSON.parse(readFileSync(file, 'utf8')) as unknown;
          const result = importLdtkProject(project, { sourcePath });
          for (const room of result.rooms) writeLevelFile(root, contentDir, 'room', room, false);
          return { rooms: result.rooms.map((r) => r.id), issues: result.issues.map((i) => `${i.level}: ${i.message}`) };
        } catch (err) {
          return { rooms: [], issues: [err instanceof Error ? err.message : String(err)] };
        }
      };

      const onChange = (file: string) => {
        if (!isLevelFile(file)) return;
        let imported: { rooms: string[]; issues: string[] } | undefined;
        if (file.endsWith('.ldtk') && existsSync(file)) imported = reimport(file);
        // Room files written by the importer also trigger change events; the client just refetches.
        server.ws.send({
          type: 'custom',
          event: LEVELS_RELOAD_EVENT,
          data: { file: rel(file), ...(imported ? { imported } : {}), at: Date.now() },
        });
        if (imported) {
          server.config.logger.info(`[levels] re-imported ${rel(file)} -> ${imported.rooms.join(', ') || 'no rooms'}`);
        }
      };

      server.watcher.on('change', onChange);
      server.watcher.on('add', onChange);
      server.watcher.on('unlink', onChange);

      server.middlewares.use('/__ai_jam_levels', (_req, res) => {
        const roomsDir = join(levelsDir, 'rooms');
        const rooms = existsSync(roomsDir)
          ? readdirSync(roomsDir)
              .filter((f) => f.endsWith('.json'))
              .sort()
              .map((f) => JSON.parse(readFileSync(join(roomsDir, f), 'utf8')) as unknown)
          : [];
        const ldtk = existsSync(ldtkDir) ? readdirSync(ldtkDir).filter((f) => f.endsWith('.ldtk')).sort() : [];
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ rooms, ldtk }));
      });
    },
    transformIndexHtml() {
      return [
        {
          tag: 'script',
          attrs: { type: 'module', src: '/src/dev/levelDebug.ts' },
          injectTo: 'body',
        },
      ];
    },
  };
}
