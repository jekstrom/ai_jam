import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { preview, type PreviewServer } from 'vite';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright-core';

const root = resolve(import.meta.dirname, '..');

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
  outDir = mkdtempSync(join(tmpdir(), 'aijam-rig-spike-e2e-'));
  const env = { ...process.env, NODE_ENV: 'production' };
  await promisify(execFile)(
    process.execPath,
    [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', outDir, '--emptyOutDir'],
    { cwd: root, env },
  );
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
    launch: () => firefox.launch({ headless: true }),
  },
  {
    name: 'webkit',
    launch: () => webkit.launch({ headless: true }),
  },
] as const;

describe.each(browsers)('rig spike: $name', ({ name, launch }) => {
  let browser: Browser | undefined;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    browser = await launch();
    page = await browser.newPage({ viewport: { width: 960, height: 540 } });
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('response', (res) => {
      if (res.status() >= 400 && !res.url().endsWith('/favicon.ico')) {
        errors.push(`http ${res.status()}: ${res.url()}`);
      }
    });
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.location().url.endsWith('/favicon.ico')) {
        errors.push(`console.error: ${m.text()} (${m.location().url})`);
      }
    });
  });

  afterAll(async () => {
    await browser?.close();
  });

  it(`loads ?spike=rig in ${name}, draws the warrior in 1 draw call, and switches clips and skins`, async () => {
    await page.goto(`${base}/?spike=rig`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => Boolean((window as unknown as { __rigSpike?: unknown }).__rigSpike),
      { timeout: 20_000 },
    );

    const initial = await page.evaluate(() => {
      const spike = (window as unknown as {
        __rigSpike: {
          getBackend(): string;
          getStats(): { backend: string; drawCalls: number; partCount: number; characterCount: number };
          selectClip(id: string): boolean;
          selectSkin(name: string): boolean;
          triggerBlendDemo(): void;
        };
      }).__rigSpike;
      const stats = spike.getStats();
      const switchedWalk = spike.selectClip('walk');
      const switchedPickup = spike.selectClip('pickup');
      const switchedSkin = spike.selectSkin('unarmored');
      spike.selectSkin('default');
      spike.triggerBlendDemo();
      return { backend: spike.getBackend(), stats, switchedWalk, switchedPickup, switchedSkin };
    });

    expect(['webgpu', 'webgl2']).toContain(initial.backend);
    expect(initial.stats.drawCalls).toBe(1);
    expect(initial.stats.partCount).toBeGreaterThanOrEqual(18);
    expect(initial.switchedWalk).toBe(true);
    expect(initial.switchedPickup).toBe(true);
    expect(initial.switchedSkin).toBe(true);

    // Wait a couple of frames and confirm canvas is present with non-zero bounding box.
    await page.waitForTimeout(250);
    const box = await page.locator('#rig-spike-canvas').boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(320);
    expect(box!.height).toBeGreaterThanOrEqual(200);
    expect(errors).toEqual([]);
  });
});
