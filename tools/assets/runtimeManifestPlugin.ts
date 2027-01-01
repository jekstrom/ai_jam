import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { isReferenceAssetPath } from './manifestOps.ts';

/**
 * Publishes the canonical asset manifest (content/assets/manifest.json) where the runtime
 * AssetLoader looks for it (./assets/manifest.json, i.e. public/assets/manifest.json).
 *
 * Manifest entries store repository paths such as "public/assets/art/hero.png". Vite serves
 * public/ at the site root, so the published copy rewrites "public/" prefixes to site paths
 * ("assets/art/hero.png"). Atlas JSON files store their sheet as a file name next to the atlas
 * (written by art.promote); the published atlas rewrites that to the sheet's site path, because
 * AssetLoader fetches atlas.image relative to the page.
 *
 * Dev: served by middleware, regenerated on every request. Build: written into dist/.
 * Nothing is written into public/.
 */

export function toSitePath(repoPath: string): string {
  const p = repoPath.replace(/\\/g, '/');
  return p.startsWith('public/') ? p.slice('public/'.length) : p;
}

export function buildRuntimeManifest(root: string): string | null {
  const file = join(root, 'content', 'assets', 'manifest.json');
  if (!existsSync(file)) return null;
  const raw = JSON.parse(readFileSync(file, 'utf8')) as { assets?: Array<Record<string, unknown>> };
  const assets = (raw.assets ?? []).map((a) => {
    if (typeof a.path !== 'string') return a;
    const reference = a.preload === undefined && isReferenceAssetPath(a.path);
    return { ...a, path: toSitePath(a.path), ...(reference ? { preload: false } : {}) };
  });
  return JSON.stringify({ ...raw, assets }, null, 2) + '\n';
}

/** Rewrite a bare atlas image file name to a site path relative to the atlas file's directory. */
export function rewriteAtlasImage(atlasJson: string, atlasSitePath: string): string {
  let raw: unknown;
  try {
    raw = JSON.parse(atlasJson);
  } catch {
    return atlasJson;
  }
  if (!raw || typeof raw !== 'object') return atlasJson;
  const atlas = raw as Record<string, unknown>;
  if (typeof atlas.image !== 'string' || !atlas.frames || typeof atlas.frames !== 'object') return atlasJson;
  const img = atlas.image.replace(/\\/g, '/');
  if (/^(https?:)?\/\//.test(img) || img.startsWith('data:')) return atlasJson;
  let next = toSitePath(img);
  if (!next.includes('/')) next = posix.join(posix.dirname(atlasSitePath), next);
  if (next === atlas.image) return atlasJson;
  return JSON.stringify({ ...atlas, image: next }, null, 2) + '\n';
}

function atlasFiles(root: string): Array<{ site: string; abs: string }> {
  const file = join(root, 'content', 'assets', 'manifest.json');
  if (!existsSync(file)) return [];
  const raw = JSON.parse(readFileSync(file, 'utf8')) as { assets?: Array<{ kind?: string; path?: string }> };
  const out: Array<{ site: string; abs: string }> = [];
  for (const a of raw.assets ?? []) {
    if (typeof a.path !== 'string' || !a.path.endsWith('.json') || a.path.endsWith('manifest.json')) continue;
    const abs = resolve(root, a.path);
    if (existsSync(abs)) out.push({ site: toSitePath(a.path), abs });
  }
  return out;
}

export function runtimeAssetManifestPlugin(): Plugin {
  let root = process.cwd();
  let outDir = 'dist';
  let basePath = '/';
  return {
    name: 'ai-jam-runtime-asset-manifest',
    configResolved(config) {
      root = config.root;
      outDir = resolve(config.root, config.build.outDir);
      basePath = new URL(config.base, 'http://vite.local/').pathname;
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? '').split('?')[0];
        // This middleware runs before Vite removes a nested deployment base.
        const url = (pathname.startsWith(basePath) ? pathname.slice(basePath.length) : pathname).replace(/^\/+/, '');
        if (url === 'assets/manifest.json') {
          const body = buildRuntimeManifest(root);
          if (body !== null) {
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('Cache-Control', 'no-store');
            res.end(body);
            return;
          }
        }
        const atlas = atlasFiles(root).find((a) => a.site === url);
        if (atlas) {
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(rewriteAtlasImage(readFileSync(atlas.abs, 'utf8'), atlas.site));
          return;
        }
        next();
      });
    },
    closeBundle() {
      const body = buildRuntimeManifest(root);
      if (body === null) return;
      const target = join(outDir, 'assets', 'manifest.json');
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, body);
      for (const atlas of atlasFiles(root)) {
        const dest = join(outDir, atlas.site);
        if (!existsSync(dest)) continue;
        writeFileSync(dest, rewriteAtlasImage(readFileSync(atlas.abs, 'utf8'), atlas.site));
      }
    },
  };
}
