/**
 * E2E: art and audio promoted by the toolchain load by manifest id at runtime,
 * both from the Vite dev server and from the packaged release ZIP served statically.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, sep } from 'node:path';
import { BootAssetsStatusSchema, type BootAssetsStatus } from '../src/assets/bootSchemas.ts';
import { DevBridgeClient } from '../tools/devbridge/client.ts';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ViteDevServer, PreviewServer } from 'vite';
import { startDevServer, startPreviewServer } from './support/ports.ts';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';
import { writePngFile } from '../tools/assets/png.ts';

const repo = resolve(new URL('..', import.meta.url).pathname);

/** Minimal 16-bit mono PCM WAV of a 440 Hz sine, so tests do not depend on ffmpeg being installed. */
function sineWav(seconds: number, sampleRate = 22050): Buffer {
  const n = Math.round(seconds * sampleRate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 12000), 44 + i * 2);
  return buf;
}


let root = '';
let browser: Browser;
let dev: ViteDevServer | undefined;
let prev: PreviewServer | undefined;

function findChrome(): string | undefined {
  if (process.env.CHROME_PATH === 'playwright') return undefined;
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existsSync(p)) return p;
  }
  return undefined;
}

async function loadById(page: Page, url: string, loaderModule: string): Promise<Record<string, unknown>> {
  await page.goto(url);
  return page.evaluate(async (modUrl) => {
    // Load the module through a script tag so the test transform cannot rewrite the import.
    const loaderMod = await new Promise<Record<string, unknown>>((done, fail) => {
      (window as unknown as Record<string, unknown>).__probeDone = done;
      const s = document.createElement('script');
      s.type = 'module';
      s.textContent = `import * as m from ${JSON.stringify(modUrl)}; window.__probeDone(m);`;
      s.onerror = () => fail(new Error('probe load failed'));
      document.head.appendChild(s);
    });
    const loader = new (loaderMod.AssetLoader as new () => import('../src/assets/loader.ts').AssetLoader)();
    const manifest = await loader.loadManifest();
    const img = await loader.loadImage('e2e_icon');
    const atlas = await loader.loadAtlas('e2e_atlas_data');
    const audioEntry = loader.getEntry('e2e_sound');
    const audio = await fetch(audioEntry!.path);
    return {
      ids: manifest.assets.map((a: { id: string }) => a.id),
      icon: [img.naturalWidth, img.naturalHeight],
      atlasImage: [atlas.image.naturalWidth, atlas.image.naturalHeight],
      audioOk: audio.ok,
      audioType: audio.headers.get('content-type'),
      audioBytes: (await audio.arrayBuffer()).byteLength,
    };
  }, loaderModule);
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'aijam-manifest-e2e-'));
  for (const f of readdirSync(repo)) {
    if (['node_modules', '.git', 'dist', 'dist-zip', 'captures', 'test-failures'].includes(f)) continue;
    cpSync(join(repo, f), join(root, f), { recursive: true });
  }
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'));
  const registry = createDefaultToolRegistry();
  const ctx = createDefaultToolContext({ repoRoot: root });
  mkdirSync(join(root, '.staging', 'art'), { recursive: true });
  mkdirSync(join(root, '.staging', 'audio'), { recursive: true });
  const px = (w: number, h: number) => ({ width: w, height: h, data: new Uint8Array(w * h * 4).fill(200) });
  writePngFile(join(root, '.staging', 'art', 'icon.png'), px(8, 8));
  writePngFile(join(root, '.staging', 'art', 'sheet.png'), px(16, 8));
  writeFileSync(join(root, '.staging', 'art', 'sheet.json'), JSON.stringify({
    schemaVersion: 1, id: 'e2e_atlas', image: '.staging/art/sheet.png', width: 16, height: 8,
    frames: { a: { x: 0, y: 0, w: 8, h: 8 } },
  }));
  writeFileSync(join(root, '.staging', 'audio', 'sound.wav'), sineWav(0.5));
  const calls: Array<[string, Record<string, unknown>]> = [
    ['art.promote', { id: 'e2e_icon', sourcePath: '.staging/art/icon.png', recordAiLog: false }],
    ['art.promote', { id: 'e2e_atlas_image', sourcePath: '.staging/art/sheet.png', targetPath: 'public/assets/art/sheet.png', recordAiLog: false }],
    ['art.promote', { id: 'e2e_atlas_data', sourcePath: '.staging/art/sheet.json', kind: 'data', recordAiLog: false }],
    ['art.promote', { id: 'e2e_reference', sourcePath: '.staging/art/icon.png', targetPath: 'docs/e2e-reference/icon.png', recordAiLog: false }],
    ['audio.promote', { id: 'e2e_sound', sourcePath: '.staging/audio/sound.wav', recordAiLog: false }],
  ];
  for (const [name, input] of calls) {
    const r = await registry.invoke(name, input, ctx);
    if (!r.ok) throw new Error(`${name} failed: ${JSON.stringify(r)}`);
  }
  browser = await chromium.launch({ executablePath: findChrome(), args: ['--no-sandbox'] });
}, 120_000);

afterAll(async () => {
  await dev?.close();
  await prev?.httpServer.close();
  await browser?.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('runtime asset manifest', () => {
  it('promoted art, atlas and audio load by id from the dev server', async () => {
    dev = await startDevServer({ root, configFile: join(root, 'vite.config.ts'), server: { host: '127.0.0.1' }, logLevel: 'error' });
    const addr = dev.httpServer!.address() as { port: number };
    const page = await browser.newPage();
    const res = await loadById(page, `http://127.0.0.1:${addr.port}/`, '/src/assets/loader.ts');
    expect(res.ids).toEqual(expect.arrayContaining(['e2e_icon', 'e2e_atlas_data', 'e2e_sound']));
    expect(res.icon).toEqual([8, 8]);
    expect(res.atlasImage).toEqual([16, 8]);
    expect(res.audioOk).toBe(true);
    expect(res.audioBytes as number).toBeGreaterThan(0);
    await page.close();
  });

  it('promoted art and atlas images load beneath a nested deployment base', async () => {
    const nested = await startDevServer({ root, base: '/nested-jam/', configFile: join(root, 'vite.config.ts'), server: { host: '127.0.0.1' }, logLevel: 'error' });
    const page = await browser.newPage();
    try {
      const addr = nested.httpServer!.address() as { port: number };
      const res = await loadById(page, `http://127.0.0.1:${addr.port}/nested-jam/`, '/nested-jam/src/assets/loader.ts');
      expect(res.ids).toEqual(expect.arrayContaining(['e2e_icon', 'e2e_atlas_data']));
      expect(res.icon).toEqual([8, 8]);
      expect(res.atlasImage).toEqual([16, 8]);
      expect(res.audioOk).toBe(true);
    } finally {
      await page.close();
      await nested.close();
    }
  });

  it('promoted art, atlas and audio load by id from the built release ZIP', async () => {
    const registry = createDefaultToolRegistry();
    const packed = await registry.invoke('build.package', {}, createDefaultToolContext({ repoRoot: root }));
    expect(packed.ok, JSON.stringify(packed)).toBe(true);
    const zip = (packed as unknown as { data: { absolutePath: string; sha256: string; bytes: number } }).data;
    expect(zip.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(zip.bytes).toBeGreaterThan(0);
    const out = join(root, 'unzipped');
    mkdirSync(out, { recursive: true });
    execFileSync('unzip', ['-q', '-o', zip.absolutePath, '-d', out]);
    expect(existsSync(join(out, 'assets', 'manifest.json'))).toBe(true);
    // Bundle the runtime loader as a standalone module inside the extracted ZIP so the page can use it.
    execFileSync(join(repo, 'node_modules', '.bin', 'esbuild'), [join(root, 'src', 'assets', 'loader.ts'), '--bundle', '--format=esm', `--outfile=${join(out, 'loader-probe.js')}`], { cwd: root });
    prev = await startPreviewServer({ root, configFile: join(root, 'vite.config.ts'), preview: { host: '127.0.0.1' }, logLevel: 'error', build: { outDir: out } });
    const addr = prev.httpServer.address() as { port: number };
    const page = await browser.newPage();
    const res = await loadById(page, `http://127.0.0.1:${addr.port}/`, './loader-probe.js');
    expect(res.ids).toEqual(expect.arrayContaining(['e2e_icon', 'e2e_atlas_data', 'e2e_sound']));
    expect(res.icon).toEqual([8, 8]);
    expect(res.atlasImage).toEqual([16, 8]);
    expect(res.audioOk).toBe(true);
    expect(res.audioBytes as number).toBeGreaterThan(0);
    await page.close();
  });
});

interface StarterWindow {
  __starter?: {
    scene: string;
    assets: BootAssetsStatus;
    assetInfo(id: string): { image: number[] | null; atlas: string | null; audioSeconds: number | null };
  };
}

function gate(): { wait: Promise<void>; open: () => void } {
  let open = () => {};
  const wait = new Promise<void>((done) => { open = done; });
  return { wait, open };
}

async function starter(page: Page) {
  return page.evaluate(() => {
    const s = (window as unknown as StarterWindow).__starter;
    return s ? { scene: s.scene, assets: s.assets } : null;
  });
}

async function waitForBoot(page: Page): Promise<BootAssetsStatus> {
  await expect.poll(async () => {
    const s = await starter(page);
    return s !== null && s.assets.state === 'ready' && s.scene !== 'boot';
  }, { timeout: 15000 }).toBe(true);
  return (await starter(page))!.assets;
}

async function checkAutomaticBoot(page: Page, url: string, destination: 'title' | 'game' = 'title'): Promise<void> {
  const manifestGate = gate();
  const audioGate = gate();
  try {
    await page.route('**/assets/manifest.json', async (route) => {
      await manifestGate.wait;
      await route.continue();
    });
    // Hold every audio file, not only WAV. Promoted sound effects are OGG,
    // and they would otherwise finish while the WAV fixture is still held.
    await page.route((url) => /\.(wav|ogg|mp3|m4a)$/i.test(url.pathname), async (route) => {
      await audioGate.wait;
      await route.continue();
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });

    const boot = page.locator('[data-testid="boot-screen"]');
    await boot.waitFor({ state: 'visible' });
    expect((await starter(page))?.scene).toBe('boot');
    expect(await page.locator('[data-testid="boot-progress-text"]').textContent()).toContain('Reading asset list');
    expect(await page.locator('[data-testid="title-screen"]').count()).toBe(0);

    manifestGate.open();
    await expect.poll(async () => {
      const s = await starter(page);
      return s?.assets.loaded ?? [];
    }, { timeout: 15000 }).toEqual(expect.arrayContaining(['e2e_icon', 'e2e_atlas_image', 'e2e_atlas_data']));
    const partial = (await starter(page))!;
    expect(partial.scene).toBe('boot');
    expect(partial.assets.progress).toBeGreaterThan(0);
    expect(partial.assets.progress).toBeLessThan(1);
    // Other assets may still be loading. Read the loader state and both UI elements in one browser
    // task so the comparison never mixes two different moments of the load.
    await expect.poll(async () => page.evaluate(() => {
      const st = (window as unknown as StarterWindow).__starter;
      const bar = document.querySelector<HTMLProgressElement>('[data-testid="boot-progress"]');
      const text = document.querySelector('[data-testid="boot-progress-text"]');
      if (!st || !bar || !text) return null;
      const a = st.assets;
      const count = String(a.completed) + ' / ' + String(a.total);
      return {
        barMatches: Math.abs(bar.value - a.progress) < 0.005,
        textMatches: (text.textContent ?? '').includes(count),
        fractionMatches: a.total > 0 && Math.abs(a.progress - a.completed / a.total) < 0.005,
        stillPartial: st.scene === 'boot' && a.progress > 0 && a.progress < 1,
      };
    })).toEqual({ barMatches: true, textMatches: true, fractionMatches: true, stillPartial: true });

    audioGate.open();
    const status = await waitForBoot(page);
    expect((await starter(page))!.scene).toBe(destination);
    expect(status.manifest).toBe('loaded');
    expect(status.failed).toEqual([]);
    expect(status.progress).toBe(1);
    expect(status.completed).toBe(status.total);
    expect(status.loaded).toEqual(expect.arrayContaining(['e2e_icon', 'e2e_atlas_image', 'e2e_atlas_data', 'e2e_sound']));
    const canonical = JSON.parse(readFileSync(join(root, 'content', 'assets', 'manifest.json'), 'utf8')) as {
      assets: Array<{ id: string; kind: string; preload?: boolean }>;
    };
    const referenceIds = canonical.assets.filter((a) => a.preload === false).map((a) => a.id);
    const expectedGameAssets = canonical.assets
      .filter((a) => a.preload !== false && (a.kind === 'image' || a.kind === 'audio'))
      .map((a) => a.id);
    expect(referenceIds.length).toBeGreaterThan(0);
    expect(status.skipped).toEqual(expect.arrayContaining(referenceIds));
    expect(status.loaded).toEqual(expect.arrayContaining(expectedGameAssets));
    for (const id of referenceIds) expect(status.loaded).not.toContain(id);
    expect(await boot.count()).toBe(0);
    if (destination === 'title') await page.locator('[data-testid="title-screen"]').waitFor({ state: 'visible' });

    const info = await page.evaluate(() => {
      const s = (window as unknown as StarterWindow).__starter!;
      return {
        icon: s.assetInfo('e2e_icon'),
        atlas: s.assetInfo('e2e_atlas_data'),
        sound: s.assetInfo('e2e_sound'),
      };
    });
    expect(info.icon.image).toEqual([8, 8]);
    expect(info.atlas.image).toEqual([16, 8]);
    expect(info.atlas.atlas).toBe('e2e_atlas');
    expect(info.sound.audioSeconds).toBeCloseTo(0.5, 1);
  } finally {
    manifestGate.open();
    audioGate.open();
    await page.unrouteAll({ behavior: 'wait' });
  }
}

describe('boot asset loading', () => {
  let devUrl = '';
  let zipUrl = '';
  let zipServer: ReturnType<typeof createHttpServer> | undefined;
  let unpacked = '';
  const missingRequests: string[] = [];

  beforeAll(async () => {
    if (!dev) {
      dev = await startDevServer({ root, configFile: join(root, 'vite.config.ts'), server: { host: '127.0.0.1' }, logLevel: 'error' });
    }
    devUrl = 'http://127.0.0.1:' + String((dev.httpServer!.address() as AddressInfo).port) + '/';

    if (existsSync(join(root, 'unzipped', 'assets', 'manifest.json'))) {
      unpacked = join(root, 'unzipped');
    } else {
      const packed = await createDefaultToolRegistry().invoke('build.package', {}, createDefaultToolContext({ repoRoot: root }));
      expect(packed.ok, JSON.stringify(packed)).toBe(true);
      unpacked = join(root, 'boot-unzipped');
      mkdirSync(unpacked, { recursive: true });
      execFileSync('unzip', ['-q', '-o', (packed as unknown as { data: { absolutePath: string } }).data.absolutePath, '-d', unpacked]);
    }

    // Serve the extracted ZIP under a sub-path, as an itch.io iframe does.
    const types: Record<string, string> = {
      '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
      '.png': 'image/png', '.wav': 'audio/wav', '.svg': 'image/svg+xml',
    };
    zipServer = createHttpServer((req, res) => {
      const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      const prefix = '/games/nested/';
      const file = resolve(unpacked, pathname.slice(prefix.length) || 'index.html');
      if (!pathname.startsWith(prefix) || !file.startsWith(unpacked + sep) || !existsSync(file) || !statSync(file).isFile()) {
        missingRequests.push(pathname);
        res.statusCode = 404;
        res.end('not found');
        return;
      }
      res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
      res.end(readFileSync(file));
    });
    await new Promise<void>((done) => zipServer!.listen(0, '127.0.0.1', done));
    zipUrl = 'http://127.0.0.1:' + String((zipServer.address() as AddressInfo).port) + '/games/nested/';
  });

  afterAll(async () => {
    if (zipServer) {
      zipServer.closeAllConnections();
      await new Promise<void>((done) => zipServer!.close(() => done()));
    }
  });

  it('shows boot progress, then opens the title with every asset loaded in dev', async () => {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    let bridge: DevBridgeClient | undefined;
    try {
      await checkAutomaticBoot(page, devUrl);
      bridge = await DevBridgeClient.connect({ url: devUrl });
      const b = bridge;
      await expect.poll(async () => {
        try {
          return BootAssetsStatusSchema.parse(await b.callRaw('assets.status', {}));
        } catch {
          return null;
        }
      }, { timeout: 15000 }).toEqual((await starter(page))!.assets);
      const audio = await bridge.callRaw('audio.status', {}) as { loadedBufferCount: number; manifestAudioCount: number };
      const status = (await starter(page))!.assets;
      expect(audio.loadedBufferCount).toBe(audio.manifestAudioCount);
      expect(audio.loadedBufferCount).toBeGreaterThanOrEqual(1);
      expect(status.state).toBe('ready');
      expect(errors).toEqual([]);
    } finally {
      bridge?.close();
      await page.close();
    }
  });

  it('waits for assets before opening a URL debug jump', async () => {
    const page = await browser.newPage();
    try {
      await checkAutomaticBoot(page, devUrl + '?scene=test&seed=777&preset=bottomRight', 'game');
    } finally {
      await page.close();
    }
  });

  it('shows boot progress and loads every asset from the release ZIP under a sub-path', async () => {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    try {
      await checkAutomaticBoot(page, zipUrl);
      // Vitest's NODE_ENV=test can leave the dev bridge in this package; it is not an asset request.
      expect(missingRequests.filter((p) => p !== '/favicon.ico' && p !== '/__devloop/bridge')).toEqual([]);
      expect(errors).toEqual([]);
      const game = await browser.newPage();
      try {
        await game.goto(zipUrl + '?scene=test&seed=777');
        expect((await waitForBoot(game)).failed).toEqual([]);
        expect((await starter(game))!.scene).toBe('game');
      } finally {
        await game.close();
      }
    } finally {
      await page.close();
    }
  });

  it('continues to title for empty manifests, missing manifests and individual asset failures', async () => {
    const cases = ['empty', 'missing-404', 'missing-html', 'asset-failure'] as const;
    for (const url of [devUrl, zipUrl]) {
      for (const kind of cases) {
        const page = await browser.newPage();
        const warnings: string[] = [];
        const errors: string[] = [];
        page.on('console', (m) => { if (m.type() === 'warning') warnings.push(m.text()); });
        page.on('pageerror', (e) => errors.push(String(e)));
        try {
          if (kind === 'asset-failure') {
            const manifest = JSON.parse(readFileSync(join(unpacked, 'assets', 'manifest.json'), 'utf8')) as {
              assets: Array<{ id: string; path: string }>;
            };
            const icon = manifest.assets.find((a) => a.id === 'e2e_icon')!;
            const iconPath = icon.path.replace(/^\.?\//, '');
            await page.route((u) => u.pathname.endsWith('/' + iconPath), (route) => route.fulfill({ status: 404, body: 'missing' }));
          } else {
            await page.route('**/assets/manifest.json', (route) => {
              if (kind === 'empty') {
                return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ schemaVersion: 1, assets: [] }) });
              }
              if (kind === 'missing-html') {
                return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html></html>' });
              }
              return route.fulfill({ status: 404, body: 'missing' });
            });
          }
          await page.goto(url);
          const status = await waitForBoot(page);
          await page.locator('[data-testid="title-screen"]').waitFor({ state: 'visible' });
          expect(status.progress).toBe(1);
          if (kind === 'empty') {
            expect(status).toMatchObject({ manifest: 'loaded', total: 0, loaded: [], failed: [] });
          } else if (kind === 'asset-failure') {
            expect(status.failed.map((f) => f.id)).toEqual(['e2e_icon']);
            expect(status.loaded).toEqual(expect.arrayContaining(['e2e_atlas_image', 'e2e_atlas_data', 'e2e_sound']));
            expect(warnings.some((w) => w.includes('[assets]') && w.includes('e2e_icon'))).toBe(true);
          } else {
            expect(status.manifest).toBe('failed');
            expect(status.loaded).toEqual([]);
            expect(warnings.some((w) => w.includes('[assets]') && w.includes('manifest'))).toBe(true);
          }
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      }
    }
  });
});
