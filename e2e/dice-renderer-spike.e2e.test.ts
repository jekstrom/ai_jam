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
import type { PreviewServer } from 'vite';
import { startPreviewServer } from './support/ports.ts';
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

describe.each(browsers)('dice spike: $name', ({ name, launch }) => {
  let browser: Browser | undefined;
  let page: Page;
  const errors: string[] = [];
  const diagnostics: string[] = [];
  const record = (message: string): void => {
    if (diagnostics.length < 200) diagnostics.push(message);
  };

  beforeAll(async () => {
    browser = await launch();
    page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('pageerror', (err) => {
      errors.push('pageerror: ' + err.message);
      record('pageerror: ' + err.message);
    });
    page.on('console', (m) => {
      const text = m.text();
      if (m.type() === 'error' || /webgl|webgpu|three\.|dice-spike|context lost/i.test(text)) {
        record('console ' + m.type() + ': ' + text);
      }
    });
    page.on('crash', () => record('page crashed'));
    page.on('requestfailed', (req) => record('request failed: ' + req.url() + ' ' + String(req.failure()?.errorText)));
    await page.exposeFunction('__recordDiceDiagnostic', record);
    await page.addInitScript(() => {
      const w = window as unknown as { __recordDiceDiagnostic?: (message: string) => Promise<void> };
      const counts = { crystallize: 0 };
      (window as unknown as { __workerEventCounts: typeof counts }).__workerEventCounts = counts;
      const OriginalWorker = window.Worker;
      window.Worker = class extends OriginalWorker {
        constructor(scriptURL: string | URL, options?: WorkerOptions) {
          super(scriptURL, options);
          this.addEventListener('message', (ev: MessageEvent) => {
            const data = ev.data as { kind?: string; frame?: { eventRings?: { crystallizeCount: number } } } | null;
            if (data?.kind === 'snapshot') counts.crystallize += data.frame?.eventRings?.crystallizeCount ?? 0;
          });
        }
      };
      const send = (message: string): void => { void w.__recordDiceDiagnostic?.(message); };
      const original = HTMLCanvasElement.prototype.getContext;
      const wrapped = function (this: HTMLCanvasElement, contextId: string, ...rest: unknown[]): unknown {
        const graphics = contextId === 'webgl' || contextId === 'webgl2' || contextId === 'experimental-webgl' || contextId === 'webgpu';
        try {
          const context = (original as unknown as (...args: unknown[]) => unknown).call(this, contextId, ...rest);
          if (graphics) {
            send('getContext(' + contextId + ') on canvas #' + this.id + ': ' + (context ? 'created' : 'returned null'));
          }
          return context;
        } catch (err) {
          if (graphics) send('getContext(' + contextId + ') threw: ' + String(err));
          throw err;
        }
      };
      HTMLCanvasElement.prototype.getContext = wrapped as typeof original;
      for (const type of ['webglcontextcreationerror', 'webglcontextlost', 'webglcontextrestored']) {
        window.addEventListener(type, (event) => {
          const detail = event as WebGLContextEvent;
          send(type + (detail.statusMessage ? ': ' + detail.statusMessage : ''));
        }, true);
      }
      window.addEventListener('unhandledrejection', (event) => {
        send('unhandled rejection: ' + String(event.reason instanceof Error ? event.reason.stack ?? event.reason.message : event.reason));
      });
    });
  });

  afterAll(async () => {
    await browser?.close();
  });

  const logDiagnostics = async (): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const state = await Promise.race([
        page.evaluate(() => {
          const spike = (window as unknown as { __diceSpike?: { getBackend(): string; getStats(): unknown } }).__diceSpike;
          return {
            navigatorGpu: 'gpu' in navigator,
            backend: spike ? spike.getBackend() : 'renderer not initialized',
            stats: spike ? spike.getStats() : null,
          };
        }),
        new Promise<string>((done) => { timer = setTimeout(() => done('page did not respond'), 2000); }),
      ]);
      console.log('[dice-spike ' + name + ' graphics]', JSON.stringify({ display: process.env.DISPLAY ?? null, state, diagnostics }));
    } catch (err) {
      console.log('[dice-spike ' + name + ' graphics]', JSON.stringify({ error: String(err), diagnostics }));
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  it('loads ?spike=dice, renders non-blank 3D dice, stamps/carves dune, and toggles fluid without page errors', async () => {
    try {
      await page.goto(base + '/?spike=dice&tier1=500&fluid=0', { waitUntil: 'domcontentloaded' });

      await expect.poll(async () => {
        return page.evaluate(() => {
          const spike = (window as unknown as { __diceSpike?: { getStats(): { drawCalls: number; tier1Count: number } } }).__diceSpike;
          if (!spike) return false;
          const st = spike.getStats();
          return st.drawCalls > 0 && st.tier1Count === 500;
        });
      }, { timeout: 25000, interval: 200 }).toBe(true);

      // Wait a couple of frames and confirm non-blank rendered canvas pixels.
      await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
      const shot = await page.locator('#dice-spike-canvas').screenshot();
      expect(shot.byteLength).toBeGreaterThan(4000);

      // Real physics must settle the dice before they are stamped into the dune.
      await page.evaluate(() => {
        const spike = (window as unknown as {
          __diceSpike: {
            triggerNewlySettled(n?: number): void;
            setConfig(c: { tier1?: number; tier2?: number }): void;
            getStats(): { tier1Count: number };
            setPerfGuardEnabled(enabled: boolean): void;
          };
        }).__diceSpike;
        spike.setPerfGuardEnabled(false);
        spike.triggerNewlySettled(60);
      });

      const feedStatus = () => page.evaluate(() => {
        const spike = (window as unknown as {
          __diceSpike: { getFeedStatus(): Promise<{ mode: string; tick: number; error: string | null; spawnEvents: number; carveEvents: number; crystallizeEvents: number }> };
        }).__diceSpike;
        return spike.getFeedStatus();
      });
      const initialFeed = await feedStatus();
      expect(initialFeed.mode).toBe('worker');
      expect(initialFeed.error).toBeNull();
      expect(initialFeed.spawnEvents).toBeGreaterThan(0);

      await expect.poll(async () => {
        return page.evaluate(() => {
          const spike = (window as unknown as { __diceSpike: { getStats(): { bakedCount: number } } }).__diceSpike;
          return spike.getStats().bakedCount;
        });
      }, { timeout: 60000, interval: 250 }).toBeGreaterThanOrEqual(60);

      // Exercise a worker-produced crater event and the Act 3 fluid toggle.
      await page.evaluate(() => {
        const spike = (window as unknown as { __diceSpike: { triggerCarve(x?: number, z?: number, r?: number): void } }).__diceSpike;
        spike.triggerCarve(0, 0, 5);
      });
      await expect.poll(async () => (await feedStatus()).carveEvents, { timeout: 15000, interval: 100 }).toBe(1);
      await page.evaluate(() => {
        const spike = (window as unknown as { __diceSpike: { setConfig(c: { fluidEnabled?: boolean; fluidParticles?: number }): void } }).__diceSpike;
        spike.setConfig({ fluidEnabled: true, fluidParticles: 5000 });
      });
      await expect.poll(async () => page.evaluate(() => {
        const spike = (window as unknown as { __diceSpike: { getStats(): { fluidParticles: number } } }).__diceSpike;
        return spike.getStats().fluidParticles;
      }), { timeout: 15000, interval: 100 }).toBe(5000);

      const finalFeed = await feedStatus();
      expect(finalFeed.error).toBeNull();
      expect(finalFeed.tick).toBeGreaterThan(0);
      // The real feed delivers only crystallize events produced by the worker, including on carves.
      expect(finalFeed.crystallizeEvents).toBe(await page.evaluate(() =>
        (window as unknown as { __workerEventCounts: { crystallize: number } }).__workerEventCounts.crystallize));

      // Lowering and raising the render limit uses the engine cap API and returns Tier 2 dice as hero dice.
      await page.evaluate(() => {
        const spike = (window as unknown as {
          __diceSpike: { setConfig(c: { tier1?: number; tier2?: number; heroCap?: number }): void };
        }).__diceSpike;
        spike.setConfig({ tier1: 1200, tier2: 1200, heroCap: 1200 });
      });
      await expect.poll(async () => page.evaluate(() =>
        (window as unknown as { __diceSpike: { getStats(): { tier1Count: number } } }).__diceSpike.getStats().tier1Count),
        { timeout: 15000, interval: 50 }).toBeGreaterThan(600);
      await page.evaluate(() => {
        (window as unknown as { __diceSpike: { setConfig(c: { heroCap?: number }): void } }).__diceSpike.setConfig({ heroCap: 600 });
      });
      await expect.poll(async () => page.evaluate(() =>
        (window as unknown as { __diceSpike: { getStats(): { tier1Count: number; tier2Count: number } } }).__diceSpike.getStats().tier1Count),
        { timeout: 15000, interval: 50 }).toBeLessThanOrEqual(600);
      const beforeRaise = await feedStatus();
      // Supply moving Tier 2 dice so raising the limit has dice to promote even if earlier ones settled.
      await page.evaluate(() => {
        (window as unknown as {
          __diceSpike: { setConfig(c: { tier1?: number; tier2?: number; heroCap?: number }): void };
        }).__diceSpike.setConfig({ tier1: 600, tier2: 1200 });
      });
      await page.waitForTimeout(200);
      await page.evaluate(() => {
        (window as unknown as { __diceSpike: { setConfig(c: { heroCap?: number }): void } }).__diceSpike.setConfig({ heroCap: 1200 });
      });
      await expect.poll(async () => (await feedStatus()).crystallizeEvents, { timeout: 15000, interval: 50 })
        .toBeGreaterThan(beforeRaise.crystallizeEvents);
      const raisedFeed = await feedStatus();
      expect(raisedFeed.crystallizeEvents).toBe(await page.evaluate(() =>
        (window as unknown as { __workerEventCounts: { crystallize: number } }).__workerEventCounts.crystallize));
      const hud = await page.locator('[data-testid="dice-spike-hud"]').textContent();
      for (const field of ['renderCapLimit', 'engineAutoTuneCap', 'heroDieCap', 'workerMeanStepMs', 'workerP95StepMs', 'ticksPerSec', 'droppedSeconds', 'eventRingOverflows']) {
        expect(hud).toContain(field);
      }
      const afterStats = await page.evaluate(() => {
        const spike = (window as unknown as {
          __diceSpike: { getStats(): { backend: string; gpuInfo: string; drawCalls: number; bakedCount: number; fluidParticles: number; duneTargetWidth: number } };
        }).__diceSpike;
        return spike.getStats();
      });

      console.log('[dice-spike ' + name + ']', JSON.stringify(afterStats));
      expect(['webgpu', 'webgl2']).toContain(afterStats.backend);
      expect(afterStats.bakedCount).toBeGreaterThanOrEqual(60);
      expect(afterStats.fluidParticles).toBe(5000);
      expect(afterStats.duneTargetWidth).toBeGreaterThanOrEqual(256);
      expect(errors).toEqual([]);
    } finally {
    await logDiagnostics();
    }
  }, 120000);

  it('renders non-standard face buckets and sphere dice', async () => {
    await page.goto(base + '/?spike=dice&tier1=200&fluid=0', { waitUntil: 'domcontentloaded' });
    await expect.poll(async () => page.evaluate(() => {
      const spike = (window as unknown as { __diceSpike?: { getStats(): { drawCalls: number; tier1Count: number } } }).__diceSpike;
      if (!spike) return false;
      const st = spike.getStats();
      return st.drawCalls > 0 && st.tier1Count > 0;
    }), { timeout: 25000, interval: 200 }).toBe(true);

    await page.evaluate(() => {
      const spike = (window as unknown as {
        __diceSpike: { spawnFaceMix(count?: number, faces?: readonly number[]): void; setPerfGuardEnabled(enabled: boolean): void };
      }).__diceSpike;
      spike.setPerfGuardEnabled(false);
      spike.spawnFaceMix(160, [2, 3, 7, 13, 37, 100, 250, 1_000_000]);
    });

    await expect.poll(async () => page.evaluate(() => {
      const spike = (window as unknown as {
        __diceSpike: { getStats(): { livePolyBuckets: number; sphereDice: number; drawCalls: number; tier1Count: number } };
      }).__diceSpike;
      const st = spike.getStats();
      return st.tier1Count >= 80 && st.livePolyBuckets >= 6 && st.sphereDice > 0 && st.drawCalls > 0;
    }), { timeout: 30000, interval: 200 }).toBe(true);

    const shot = await page.locator('#dice-spike-canvas').screenshot();
    expect(shot.byteLength).toBeGreaterThan(4000);

    await page.evaluate(() => {
      const spike = (window as unknown as { __diceSpike: { reshapeMix(count?: number, faces?: readonly number[]): void } }).__diceSpike;
      spike.reshapeMix(80, [3, 7, 13, 37, 100, 250, 1_000_000]);
    });
    await expect.poll(async () => page.evaluate(() => {
      const spike = (window as unknown as { __diceSpike: { getStats(): { morphingDice: number; sphereDice: number } } }).__diceSpike;
      return spike.getStats().morphingDice + spike.getStats().sphereDice;
    }), { timeout: 20000, interval: 100 }).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  }, 120000);
});
