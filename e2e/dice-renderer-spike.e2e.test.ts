/**
 * Cross-browser e2e test for the ?spike=dice 3D renderer and fluid spike.
 * Verifies WebGPU/WebGL2 rendering, non-blank canvas output, Tier 3 dune stamp/carve,
 * fluid toggle, and zero uncaught page errors in Chromium, Firefox, and WebKit.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { execFile } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright-core';
import { preview, type PreviewServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = resolve(new URL('..', import.meta.url).pathname);

function findChrome(): string {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv === 'playwright') return chromium.executablePath();
  if (fromEnv) return fromEnv;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existsSync(p)) return p;
  }
  return chromium.executablePath();
}

let outDir = '';
let server: PreviewServer | undefined;
let base = '';

beforeAll(async () => {
  outDir = mkdtempSync(join(tmpdir(), 'aijam-dice-spike-e2e-'));
  const env = { ...process.env, NODE_ENV: 'production' };
  await promisify(execFile)(process.execPath, [
    join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', outDir, '--emptyOutDir',
  ], { cwd: root, env });
  server = await preview({
    root,
    configFile: join(root, 'vite.config.ts'),
    logLevel: 'error',
    build: { outDir },
    preview: { host: '127.0.0.1', port: 0, strictPort: true },
  });
  const address = server.httpServer.address() as AddressInfo;
  base = 'http://127.0.0.1:' + String(address.port);
});

afterAll(async () => {
  try {
    if (server) {
      await new Promise<void>((done, fail) => {
        server!.httpServer.close((err) => (err ? fail(err) : done()));
        if ('closeAllConnections' in server!.httpServer) {
          (server!.httpServer as unknown as { closeAllConnections(): void }).closeAllConnections();
        }
      });
    }
  } finally {
    if (outDir) rmSync(outDir, { recursive: true, force: true });
  }
});

const browsers = [
  {
    name: 'chromium',
    launch: () =>
      chromium.launch({
        executablePath: findChrome(),
        headless: true,
        args: ['--no-sandbox', '--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      }),
  },
  {
    name: 'firefox',
    launch: () =>
      firefox.launch({
        headless: true,
        env: { ...process.env, LIBGL_ALWAYS_SOFTWARE: '1', GALLIUM_DRIVER: 'llvmpipe' },
        firefoxUserPrefs: {
          'webgl.force-enabled': true,
          'webgl.disabled': false,
          'gfx.webrender.software': true,
        },
      }),
  },
  {
    name: 'webkit',
    launch: () => webkit.launch({ headless: true }),
  },
] as const;

describe.each(browsers)('dice spike: $name', ({ name, launch }) => {
  let browser: Browser | undefined;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    browser = await launch();
    page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
  });

  afterAll(async () => {
    await browser?.close();
  });

  it('loads ?spike=dice, renders non-blank 3D dice, stamps/carves dune, and toggles fluid without page errors', async () => {
    await page.goto(base + '/?spike=dice&tier1=500&fluid=0', { waitUntil: 'domcontentloaded' });

    await expect.poll(async () => {
      return page.evaluate(() => {
        const spike = (window as unknown as { __diceSpike?: { getStats(): { drawCalls: number; tier1Count: number } } }).__diceSpike;
        if (!spike) return false;
        const st = spike.getStats();
        return st.drawCalls > 0 && st.tier1Count === 500;
      });
    }, { timeout: 35000, interval: 250 }).toBe(true);

    // Wait a couple of frames and confirm non-blank rendered canvas pixels.
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    const shot = await page.locator('#dice-spike-canvas').screenshot();
    expect(shot.byteLength).toBeGreaterThan(4000);

    // Exercise Tier 3 incremental stamp, single-pass crater carve, and Act 3 fluid toggle.
    const afterStats = await page.evaluate(async () => {
      const spike = (window as unknown as {
        __diceSpike: {
          triggerNewlySettled(n?: number): void;
          triggerCarve(x?: number, z?: number, r?: number): void;
          setConfig(c: { fluidEnabled?: boolean; fluidParticles?: number }): void;
          getStats(): { backend: string; gpuInfo: string; drawCalls: number; bakedCount: number; fluidParticles: number; duneTargetWidth: number };
        };
      }).__diceSpike;
      spike.triggerNewlySettled(60);
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      spike.triggerCarve(0, 0, 5);
      spike.setConfig({ fluidEnabled: true, fluidParticles: 5000 });
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      return spike.getStats();
    });

    console.log('[dice-spike ' + name + ']', JSON.stringify(afterStats));
    expect(['webgpu', 'webgl2']).toContain(afterStats.backend);
    expect(afterStats.bakedCount).toBeGreaterThanOrEqual(60);
    expect(afterStats.fluidParticles).toBe(5000);
    expect(afterStats.duneTargetWidth).toBeGreaterThanOrEqual(256);
    expect(errors).toEqual([]);
  }, 60000);
});
