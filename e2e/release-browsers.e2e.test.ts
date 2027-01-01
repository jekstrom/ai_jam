/**
 * Smoke tests of the production build, served by Vite preview, in Firefox and WebKit.
 * Run with the other end-to-end tests: npm run test:e2e
 */
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PreviewServer } from 'vite';
import { startPreviewServer } from './support/ports.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { firefox, webkit, type Browser, type Page } from 'playwright-core';

const root = resolve(new URL('..', import.meta.url).pathname);
let outDir = '';
let server: PreviewServer | undefined;
let base = '';

beforeAll(async () => {
  outDir = mkdtempSync(join(tmpdir(), 'aijam-release-e2e-'));
  // Build in a separate process: Vitest sets NODE_ENV=test in this process.
  const env = { ...process.env, NODE_ENV: 'production' };
  await promisify(execFile)(process.execPath, [
    join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', outDir, '--emptyOutDir',
  ], { cwd: root, env });
  server = await startPreviewServer({
    root,
    configFile: join(root, 'vite.config.ts'),
    logLevel: 'error',
    build: { outDir },
    preview: { host: '127.0.0.1', strictPort: true },
  });
  const address = server.httpServer.address() as AddressInfo;
  base = 'http://127.0.0.1:' + String(address.port);
});

afterAll(async () => {
  try {
    if (server) {
      await new Promise<void>((done, fail) => {
        server!.httpServer.close((err) => err ? fail(err) : done());
        if ('closeAllConnections' in server!.httpServer) {
          (server!.httpServer as unknown as { closeAllConnections(): void }).closeAllConnections();
        }
      });
    }
  } finally {
    if (outDir) rmSync(outDir, { recursive: true, force: true });
  }
});

async function canvasInfo(page: Page) {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas');
    if (!canvas) return null;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const { width, height } = canvas;
    const data = ctx.getImageData(0, 0, width, height).data;
    const colors = new Set<number>();
    let visible = 0;
    const step = Math.max(1, Math.floor((width * height) / 20000));
    for (let i = 0; i < width * height; i += step) {
      const o = i * 4;
      if ((data[o + 3] ?? 0) > 0) visible++;
      colors.add(((data[o] ?? 0) << 24) | ((data[o + 1] ?? 0) << 16) | ((data[o + 2] ?? 0) << 8) | (data[o + 3] ?? 0));
    }
    const rect = canvas.getBoundingClientRect();
    return { width, height, visible, colors: colors.size, left: rect.left, top: rect.top, cssWidth: rect.width, cssHeight: rect.height };
  });
}

async function expectRendered(page: Page): Promise<void> {
  await expect.poll(async () => {
    const c = await canvasInfo(page);
    return Boolean(c && c.visible > 0 && c.colors > 1);
  }, { timeout: 15000, interval: 150 }).toBe(true);
}

async function frames(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => done()));
  }));
}

async function expectFits(page: Page): Promise<void> {
  await expect.poll(async () => {
    return page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>('#game-canvas');
      if (!c) return false;
      const r = c.getBoundingClientRect();
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (r.width <= 0 || r.height <= 0) return false;
      const inside = r.left >= -2 && r.top >= -2 && r.right <= w + 2 && r.bottom <= h + 2;
      const fills = Math.abs(r.width - w) <= 2 || Math.abs(r.height - h) <= 2;
      return inside && fills;
    });
  }, { timeout: 10000, interval: 100 }).toBe(true);
  await expectRendered(page);
  expect(page.isClosed()).toBe(false);
}

const projects = [
  { name: 'firefox', type: firefox },
  { name: 'webkit', type: webkit },
] as const;

describe.each(projects)('release smoke: $name', ({ name, type }) => {
  let browser: Browser | undefined;
  let page: Page;
  const errors: string[] = [];
  let crashed = false;
  let started = 0;

  beforeAll(async () => {
    started = Date.now();
    browser = await type.launch({ headless: true });
    page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push('console: ' + m.text() + ' ' + JSON.stringify(m.location()));
    });
    page.on('pageerror', (e) => errors.push('pageerror: ' + String(e)));
    page.on('requestfailed', (r) => errors.push('requestfailed: ' + r.url() + ' ' + String(r.failure()?.errorText)));
    page.on('crash', () => { crashed = true; errors.push('page crashed'); });
    await page.addInitScript(() => {
      const w = window as unknown as { __fullscreenRequests: number };
      w.__fullscreenRequests = 0;
      const proto = Element.prototype as Element & { webkitRequestFullscreen?: (...args: unknown[]) => unknown };
      for (const method of ['requestFullscreen', 'webkitRequestFullscreen'] as const) {
        const original = proto[method];
        if (typeof original !== 'function') continue;
        proto[method] = function (this: Element, ...args: unknown[]) {
          w.__fullscreenRequests++;
          return (original as (...a: unknown[]) => unknown).apply(this, args);
        } as never;
      }
    });
  });

  afterAll(async () => {
    await browser?.close();
    console.log('[e2e] ' + name + ' browser time: ' + ((Date.now() - started) / 1000).toFixed(1) + 's');
  });

  it('loads the release build and renders non-blank canvas pixels', async () => {
    const response = await page.goto(base + '/');
    expect(response?.ok()).toBe(true);
    await page.locator('#game-canvas').waitFor({ state: 'visible' });
    await expectRendered(page);
    expect(await page.evaluate(() => '__devloop' in window)).toBe(false);
    expect(errors).toEqual([]);
  });

  it('enters and leaves fullscreen without crashing', async () => {
    const isActive = () => page.evaluate(() => {
      const d = document as Document & { webkitFullscreenElement?: Element | null };
      return Boolean(d.fullscreenElement ?? d.webkitFullscreenElement);
    });
    const waitFor = async (want: boolean, timeout: number): Promise<boolean> => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        if (await isActive() === want) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      return await isActive() === want;
    };
    const supported = await page.evaluate(() => {
      const d = document as Document & { webkitFullscreenEnabled?: boolean };
      return Boolean(d.fullscreenEnabled || d.webkitFullscreenEnabled);
    });
    await page.keyboard.press('f');
    if (supported) {
      await expect.poll(() => page.evaluate(() => (window as unknown as { __fullscreenRequests: number }).__fullscreenRequests), { timeout: 5000 }).toBeGreaterThan(0);
      if (await waitFor(true, 3000)) {
        await frames(page);
        await expectFits(page);
        await page.keyboard.press('f');
        expect(await waitFor(false, 5000)).toBe(true);
      } else {
        // The browser may deny fullscreen; only the game's lack of a crash is required.
        console.log('[e2e] ' + name + ': browser did not enter fullscreen');
      }
    }
    await frames(page);
    await expectRendered(page);
    expect(crashed).toBe(false);
    expect(errors).toEqual([]);
  });

  it('survives desktop, portrait and small viewport resizes', async () => {
    for (const size of [
      { width: 960, height: 540 },
      { width: 1920, height: 1080 },
      { width: 390, height: 844 },
      { width: 640, height: 360 },
      { width: 1280, height: 720 },
    ]) {
      await page.setViewportSize(size);
      await frames(page);
      await expectFits(page);
    }
    expect(crashed).toBe(false);
    expect(errors).toEqual([]);
  });

  it('remains usable when the browser denies fullscreen', async () => {
    await page.evaluate(() => {
      Element.prototype.requestFullscreen = function () {
        return Promise.reject(new DOMException('Fullscreen denied for testing', 'NotAllowedError'));
      };
    });
    await page.keyboard.press('f');
    await frames(page);
    await page.setViewportSize({ width: 800, height: 600 });
    await expectFits(page);
    expect(crashed).toBe(false);
    expect(errors).toEqual([]);
  });
});
