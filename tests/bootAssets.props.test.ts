/** Property tests for boot asset loading: paths, progress, concurrency and failure isolation. */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { BootAssetLoader, shouldPreload, BootAssetsConfigSchema, BootAssetsStatusSchema, DEFAULT_BOOT_ASSETS_CONFIG } from '../src/assets/boot.ts';
import { resolveAssetUrl } from '../src/assets/loader.ts';
import { check, checkAsync } from './support/params.ts';

const nameArb = fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/);
const assetArb = fc.record({
  kind: fc.constantFrom('image' as const, 'audio' as const, 'data' as const),
  fail: fc.boolean(),
  delay: fc.integer({ min: 0, max: 2 }),
});

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

describe('boot asset properties', () => {
  it('resolves asset paths beneath relative and rooted Vite bases', async () => {
    await check('boot.paths', fc.property(nameArb, nameArb, fc.constantFrom('', './', 'public/'), fc.boolean(), (dir, file, prefix, rooted) => {
      const base = rooted ? '/' + dir + '/' : './' + dir + '/';
      const path = 'assets/art/' + file + '.png';
      const out = resolveAssetUrl(prefix + path, base);
      expect(out).toBe(base + path);
      expect(resolveAssetUrl(prefix + path, base.slice(0, -1))).toBe(out);
      const page = 'https://example.test/games/play/index.html';
      const resolved = new URL(resolveAssetUrl(prefix + path, './'), page);
      expect(resolved.href).toBe('https://example.test/games/play/' + path);
      const absolute = 'https://cdn.example.test/' + path;
      expect(resolveAssetUrl(absolute, base)).toBe(absolute);
    }));
  });

  it('loads every asset or reports its failure, with monotonic progress and bounded concurrency', async () => {
    await checkAsync('boot.partial', fc.asyncProperty(fc.array(assetArb, { maxLength: 16 }), fc.integer({ min: 1, max: 6 }), nameArb, async (items, concurrency, dir) => {
      const base = './' + dir + '/';
      const assets = items.map((item, i) => ({
        id: 'asset_' + String(i),
        kind: item.kind,
        path: 'assets/' + String(i) + (item.kind === 'data' ? '.json' : item.kind === 'audio' ? '.wav' : '.png'),
      }));
      const skipped = [
        { id: 'placeholder', kind: 'data', path: 'content/assets/manifest.json' },
        { id: 'model', kind: 'data', path: 'assets/models/model.glb' },
      ];
      let active = 0;
      let peak = 0;
      const requests: string[] = [];
      const logs: string[] = [];
      const audioPaths = new Map<string, string>();

      const perform = async (url: string): Promise<void> => {
        requests.push(url);
        active++;
        peak = Math.max(peak, active);
        const index = assets.findIndex((a) => base + a.path === url);
        try {
          expect(index).toBeGreaterThanOrEqual(0);
          const item = items[index]!;
          for (let n = 0; n <= item.delay; n++) await Promise.resolve();
          if (item.fail) throw new Error('failed ' + url);
        } finally {
          active--;
        }
      };

      const fetchImpl: typeof fetch = async (input) => {
        const url = urlOf(input);
        if (url === base + 'assets/manifest.json') return json({ schemaVersion: 1, assets: [...assets, ...skipped] });
        await perform(url);
        return json({ value: url });
      };
      const boot = new BootAssetLoader({
        config: { ...DEFAULT_BOOT_ASSETS_CONFIG, baseUrl: base, concurrency },
        fetchImpl,
        loadImageImpl: async (url) => {
          await perform(url);
          return { src: url } as unknown as HTMLImageElement;
        },
        audio: {
          loadFromManifest(manifest) {
            for (const a of manifest.assets) if (a.kind === 'audio') audioPaths.set(a.id, a.path);
          },
          async preloadAsset(id) {
            const url = audioPaths.get(id);
            if (!url) return null;
            await perform(url);
            return { id };
          },
        },
        log: (m) => logs.push(m),
      });
      try {
        const progress: number[] = [];
        boot.subscribe((s) => progress.push(s.progress));
        const first = boot.start();
        expect(boot.start()).toBe(first);
        const result = await first;
        expect(BootAssetsStatusSchema.parse(result)).toEqual(result);
        expect(result.state).toBe('ready');
        expect(result.manifest).toBe('loaded');
        expect(result.progress).toBe(1);
        expect(result.total).toBe(assets.length);
        expect(result.completed).toBe(assets.length);
        expect([...result.loaded].sort()).toEqual(assets.filter((_, i) => !items[i]!.fail).map((a) => a.id).sort());
        expect(result.failed.map((f) => f.id).sort()).toEqual(assets.filter((_, i) => items[i]!.fail).map((a) => a.id).sort());
        expect(result.skipped).toEqual(skipped.map((a) => a.id));
        expect(logs).toHaveLength(result.failed.length);
        expect(peak).toBeLessThanOrEqual(concurrency);
        expect([...requests].sort()).toEqual(assets.map((a) => base + a.path).sort());
        for (let i = 1; i < progress.length; i++) {
          expect(progress[i]!).toBeGreaterThanOrEqual(progress[i - 1]!);
          expect(progress[i]!).toBeLessThanOrEqual(1);
        }
        assets.forEach((a, i) => {
          if (items[i]!.fail) {
            expect(boot.loader.getImage(a.id)).toBeUndefined();
            expect(boot.loader.getData(a.id)).toBeUndefined();
          } else if (a.kind === 'image') {
            expect(boot.loader.getImage(a.id)?.src).toBe(base + a.path);
          } else if (a.kind === 'data') {
            expect(boot.loader.getData(a.id)).toEqual({ value: base + a.path });
          }
        });
      } finally {
        boot.dispose();
      }
    }));
  });

  it('finishes and logs when the manifest is missing, invalid or unreachable', async () => {
    await checkAsync('boot.manifestFailure', fc.asyncProperty(
      fc.oneof(
        fc.integer({ min: 400, max: 599 }).map((status) => ({ kind: 'http' as const, status, body: '' })),
        nameArb.map((body) => ({ kind: 'body' as const, status: 200, body: '<html>' + body })),
        nameArb.map((body) => ({ kind: 'network' as const, status: 0, body })),
        fc.integer().map((n) => ({ kind: 'body' as const, status: 200, body: JSON.stringify(n) })),
      ),
      async (c) => {
        const logs: string[] = [];
        let audioLoads = 0;
        const boot = new BootAssetLoader({
          fetchImpl: async () => {
            if (c.kind === 'network') throw new Error(c.body);
            return new Response(c.body, { status: c.status });
          },
          audio: {
            loadFromManifest() { audioLoads++; },
            async preloadAsset() { audioLoads++; return null; },
          },
          log: (m) => logs.push(m),
        });
        try {
          const result = await boot.start();
          expect(result.state).toBe('ready');
          expect(result.manifest).toBe('failed');
          expect(result.manifestError).not.toBeNull();
          expect(result.loaded).toEqual([]);
          expect(logs).toHaveLength(1);
          expect(audioLoads).toBe(0);
        } finally {
          boot.dispose();
        }
      },
    ));
  });

  it('finishes when an asset never responds', async () => {
    await checkAsync('boot.timeout', fc.asyncProperty(fc.constantFrom('image' as const, 'audio' as const, 'data' as const, 'manifest' as const), async (kind) => {
      const logs: string[] = [];
      const never = () => new Promise<never>(() => {});
      const boot = new BootAssetLoader({
        config: { timeoutMs: 5 },
        fetchImpl: async (input) => {
          if (urlOf(input) === './assets/manifest.json' && kind !== 'manifest') {
            return json({ schemaVersion: 1, assets: [{ id: 'stuck', kind, path: 'assets/stuck.json' }] });
          }
          return never();
        },
        loadImageImpl: never,
        audio: { loadFromManifest() {}, preloadAsset: never },
        log: (m) => logs.push(m),
      });
      try {
        const result = await boot.start();
        expect(result.state).toBe('ready');
        expect(result.loaded).toEqual([]);
        if (kind === 'manifest') expect(result.manifest).toBe('failed');
        else expect(result.failed.map((f) => f.id)).toEqual(['stuck']);
        expect(logs).toHaveLength(1);
      } finally {
        boot.dispose();
      }
    }), { numRuns: 20 });
  });

  it('rejects unknown config keys and invalid loading limits', async () => {
    await check('boot.config', fc.property(nameArb, fc.oneof(fc.integer({ max: 0 }), fc.integer({ min: 33, max: 1000 })), fc.integer({ max: 0 }), (key, concurrency, timeoutMs) => {
      fc.pre(!(key in DEFAULT_BOOT_ASSETS_CONFIG));
      expect(BootAssetsConfigSchema.safeParse({ [key]: true }).success).toBe(false);
      expect(BootAssetsConfigSchema.safeParse({ concurrency }).success).toBe(false);
      expect(BootAssetsConfigSchema.safeParse({ timeoutMs }).success).toBe(false);
    }));
  });
});

describe('boot preload metadata', () => {
  it('uses the manifest preload flag independently of the asset id', async () => {
    await checkAsync('boot.preloadMetadata', fc.asyncProperty(
      fc.array(fc.tuple(nameArb, fc.constantFrom(true, false, undefined)), { minLength: 1, maxLength: 16 }),
      async (items) => {
        const assets = items.map(([name, preload], i) => ({
          id: name + '_' + String(i),
          kind: 'image',
          path: 'assets/' + String(i) + '.png',
          tags: [],
          ...(preload === undefined ? {} : { preload }),
        }));
        const requested: string[] = [];
        const boot = new BootAssetLoader({
          audio: {
            loadFromManifest() {},
            async preloadAsset() { return null; },
          },
          config: { ...DEFAULT_BOOT_ASSETS_CONFIG, baseUrl: './' },
          fetchImpl: async () => json({ schemaVersion: 1, assets }),
          loadImageImpl: async (url) => {
            requested.push(url);
            return { src: url } as unknown as HTMLImageElement;
          },
        });
        try {
          const result = await boot.start();
          const expected = assets.filter((a) => a.preload !== false);
          expect([...result.loaded].sort()).toEqual(expected.map((a) => a.id).sort());
          expect([...result.skipped].sort()).toEqual(assets.filter((a) => a.preload === false).map((a) => a.id).sort());
          expect(result.failed).toEqual([]);
          expect(requested.length).toBe(expected.length);
          for (const a of assets) expect(shouldPreload({ ...a, kind: 'image' })).toBe(a.preload !== false);
        } finally {
          boot.dispose();
        }
      },
    ));
  });
});
