import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PreviewServer } from 'vite';
import { startPreviewServer } from './support/ports.ts';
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
    // Mesh-skinned Spine-2D Warrior uses continuous LBS meshes (13 active slots vs 18+ rigid boxes).
    expect(initial.stats.partCount).toBeGreaterThanOrEqual(12);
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
  it('plays two footstep sounds per walk loop without doubling them when the loop wraps', async () => {
    await page.goto(`${base}/?spike=rig`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => Boolean((window as unknown as { __rigSpike?: unknown }).__rigSpike),
      { timeout: 20_000 },
    );
    await page.mouse.click(900, 500);
    const result = await page.evaluate(async () => {
      const spike = (window as unknown as {
        __rigSpike: {
          audioLoading: Promise<void>;
          isAudioConnected(): boolean;
          selectClip(id: string, fade?: number): boolean;
          getPlayback(): { clipId: string | null; time: number };
          dispose(): void;
        };
      }).__rigSpike;
      await spike.audioLoading;
      const connected = spike.isAudioConnected();

      const nativeRaf = window.requestAnimationFrame.bind(window);
      const nativeCancel = window.cancelAnimationFrame.bind(window);
      const nativeStart = AudioBufferSourceNode.prototype.start;
      const nativeConnect = AudioBufferSourceNode.prototype.connect;
      const gains = new WeakMap<AudioBufferSourceNode, GainNode>();
      const sounds: { time: number; loop: number; volume: number; duration: number }[] = [];
      const callbacks = new Map<number, FrameRequestCallback>();
      let nextId = 1_000_000;
      let recording = false;
      let loop = 0;

      AudioBufferSourceNode.prototype.connect = function (
        this: AudioBufferSourceNode,
        destination: AudioNode | AudioParam,
        ...rest: number[]
      ) {
        if (destination instanceof GainNode) gains.set(this, destination);
        return Reflect.apply(nativeConnect, this, [destination, ...rest]);
      } as typeof nativeConnect;
      AudioBufferSourceNode.prototype.start = function (
        this: AudioBufferSourceNode,
        ...args: [when?: number, offset?: number, duration?: number]
      ) {
        if (recording && !this.loop) {
          sounds.push({
            time: spike.getPlayback().time,
            loop,
            volume: gains.get(this)?.gain.value ?? -1,
            duration: this.buffer?.duration ?? 0,
          });
        }
        return Reflect.apply(nativeStart, this, args);
      };

      try {
        // Capture the scene's next frame callback. Other callbacks, such as the game runtime,
        // are held as well and released when the original frame scheduler is restored.
        await new Promise<void>((resolve) => {
          window.requestAnimationFrame = (callback) => {
            const id = nativeRaf(() => {
              const held = nextId++;
              callbacks.set(held, callback);
              resolve();
            });
            return id;
          };
        });
        // Wait one more native frame so every loop has parked its callback.
        await new Promise<void>((resolve) => nativeRaf(() => nativeRaf(() => resolve())));
        window.requestAnimationFrame = (callback) => {
          const id = nextId++;
          callbacks.set(id, callback);
          return id;
        };
        window.cancelAnimationFrame = (id) => {
          if (!callbacks.delete(id)) nativeCancel(id);
        };

        spike.selectClip('walk', 0);
        recording = true;
        let now = performance.now();
        const perLoop = [0, 0, 0];
        // Three complete 0.8 s cycles. The last step lands exactly on the third wrap.
        for (let frame = 0; frame < 48; frame++) {
          now += 50;
          loop = Math.floor(frame / 16);
          const batch = [...callbacks.values()];
          callbacks.clear();
          const before = sounds.length;
          for (const callback of batch) callback(now);
          perLoop[loop] += sounds.length - before;
          if ((frame + 1) % 16 === 0) loop++;
        }
        recording = false;
        return { connected, sounds, perLoop, playback: spike.getPlayback() };
      } finally {
        recording = false;
        AudioBufferSourceNode.prototype.start = nativeStart;
        AudioBufferSourceNode.prototype.connect = nativeConnect;
        window.requestAnimationFrame = nativeRaf;
        window.cancelAnimationFrame = nativeCancel;
        for (const callback of callbacks.values()) nativeRaf(callback);
        callbacks.clear();
      }
    });

    expect(result.connected).toBe(true);
    expect(result.perLoop).toEqual([2, 2, 2]);
    expect(result.sounds).toHaveLength(6);
    for (const [i, sound] of result.sounds.entries()) {
      const expected = i % 2 === 0 ? 0.04 : 0.44;
      expect(sound.time).toBeGreaterThanOrEqual(expected - 0.001);
      expect(sound.time).toBeLessThan(expected + 0.051);
      expect(sound.volume).toBeCloseTo(0.45, 5);
      expect(sound.duration).toBeGreaterThan(0);
    }
    expect(errors).toEqual([]);
  }, 30_000);
});
