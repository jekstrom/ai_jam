/**
 * End-to-end verification for the Rapier 3D dice physics spike (?spike=dicebench):
 * - Rapier WASM loads in the Web Worker without SharedArrayBuffer
 * - Mixed polyhedra (d4, d6, d8, d10, d12, d20) spawn, collide, sleep and settle
 * - Every settled die's face-up quaternion matches the pure core's seeded target face
 * - Hero-die cap merges excess bodies into the fluid totals on the next frame
 * - The dice.spikeStats dev-bridge operation reports live counts and timings
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { ViteDevServer } from 'vite';
import { startDevServer, serverUrl } from './support/ports.ts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DevBridgeClient } from '../tools/devbridge/client.ts';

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

let server: ViteDevServer;
let base: string;
let browser: Browser;
let page: Page;
let bridge: DevBridgeClient;
const pageErrors: string[] = [];

async function waitForBridgePage(): Promise<void> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const status = await bridge.call('bridge.status');
      if (status.games.length >= 1) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Dice bench page did not connect to dev bridge');
}

beforeAll(async () => {
  server = await startDevServer({
    root,
    configFile: resolve(root, 'vite.config.ts'),
    mode: 'development',
    logLevel: 'error',
    server: { host: '127.0.0.1', strictPort: true },
  });
  base = serverUrl(server);
  bridge = await DevBridgeClient.connect({ url: base });

  browser = await chromium.launch({
    executablePath: findChrome(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  page = await browser.newPage();
  page.on('pageerror', (err) => pageErrors.push(String(err)));

  await page.goto(`${base}/?spike=dicebench&tune=0&fresh=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => Boolean((window as unknown as { __diceBench?: { ready: boolean } }).__diceBench?.ready),
    { timeout: 30000 },
  );
  await waitForBridgePage();
}, 45000);

afterAll(async () => {
  await browser?.close();
  bridge?.close();
  await server?.close();
});

describe('Dice physics spike e2e (?spike=dicebench)', () => {
  it('loads Rapier in worker, settles all 6 polyhedra, and aligns face-up orientations to core seeded results', async () => {
    const result = await page.evaluate(async () => {
      const bench = (window as unknown as {
        __diceBench: {
          spawnSeeded: (count: number, seed: number) => Promise<unknown[]>;
          stepBatch: (steps: number) => Promise<{ count: number; sleepingCount: number; settledCount: number; meanStepMs: number }>;
          verifyFaceAlignment: () => { total: number; settled: number; matched: number; mismatches: unknown[] };
        };
      }).__diceBench;
      await bench.spawnSeeded(60, 2027);
      const stepRes = await bench.stepBatch(240);
      const align = bench.verifyFaceAlignment();
      return { stepRes, align };
    });

    expect(pageErrors).toEqual([]);
    expect(result.stepRes.count).toBe(60);
    expect(result.stepRes.settledCount).toBe(60);
    expect(result.align.total).toBe(60);
    expect(result.align.settled).toBe(60);
    expect(result.align.matched).toBe(60);
    expect(result.align.mismatches).toEqual([]);

    const bridgeStats = await bridge.call('dice.spikeStats');
    expect(bridgeStats.active).toBe(true);
    expect(bridgeStats.mode).toBe('worker');
    expect(bridgeStats.bodyCount).toBe(60);
    expect(bridgeStats.settledCount).toBe(60);
    expect(bridgeStats.meanStepMs).toBeGreaterThanOrEqual(0);
  }, 30000);

  it('demotes excess physical dice into Tier 2 when hero-die cap is lowered and promotes them back when raised', async () => {
    const res = await page.evaluate(async () => {
      const bench = (window as unknown as {
        __diceBench: {
          setHeroDieCap: (cap: number) => Promise<number>;
          spawnSeeded: (count: number, seed: number) => Promise<unknown[]>;
          stepBatch: (steps: number) => Promise<{ count: number }>;
          getStats: () => Promise<{ bodyCount: number; tier2ActiveCount: number; heroDieCap: number }>;
        };
      }).__diceBench;
      await bench.setHeroDieCap(200);
      await bench.spawnSeeded(150, 99);
      await bench.stepBatch(5);
      await bench.setHeroDieCap(100);
      await bench.stepBatch(1);
      const lowered = await bench.getStats();
      await bench.setHeroDieCap(200);
      await bench.stepBatch(2);
      const raised = await bench.getStats();
      await bench.setHeroDieCap(2000);
      return { lowered, raised };
    });

    expect(res.lowered.heroDieCap).toBe(100);
    expect(res.lowered.bodyCount).toBeLessThanOrEqual(100);
    expect(res.lowered.tier2ActiveCount).toBeGreaterThan(0);
    expect(res.raised.heroDieCap).toBe(200);
    expect(res.raised.bodyCount).toBeGreaterThan(100);
  }, 30000);

  it('activates budgeted hulls for unsettled d12/d20 dice and exposes live hullBodiesActive over dice.hullBudget', async () => {
    await page.evaluate(async () => {
      const bench = (window as unknown as {
        __diceBench: {
          spawnSeeded: (count: number, seed: number) => Promise<unknown[]>;
          stepBatch: (steps: number) => Promise<unknown>;
        };
      }).__diceBench;
      await bench.spawnSeeded(60, 4242);
      await bench.stepBatch(12);
    });

    const live = (await bridge.callRaw('dice.hullBudget', {})) as {
      active: boolean;
      hullBudget: number;
      hullBodiesActive: number;
      hullBudgetForced: boolean;
    };
    expect(live.active).toBe(true);
    expect(live.hullBudget).toBeGreaterThan(0);
    expect(live.hullBudget).toBeLessThanOrEqual(1000);
    expect(live.hullBudgetForced).toBe(false);
    expect(live.hullBodiesActive).toBeGreaterThan(0);

    const forced = (await bridge.callRaw('dice.hullBudget', { budget: 5, focus: [0, 0, 0] })) as {
      active: boolean;
      hullBudget: number;
      hullBodiesActive: number;
      hullBudgetForced: boolean;
    };
    expect(forced.hullBudget).toBe(5);
    expect(forced.hullBudgetForced).toBe(true);
    await page.evaluate(async () => {
      const bench = (window as unknown as { __diceBench: { stepBatch: (n: number) => Promise<unknown> } }).__diceBench;
      await bench.stepBatch(8);
    });
    const afterForce = (await bridge.callRaw('dice.hullBudget', {})) as {
      hullBudget: number;
      hullBodiesActive: number;
      hullBudgetForced: boolean;
    };
    expect(afterForce.hullBodiesActive).toBeLessThanOrEqual(5);

    const resumed = (await bridge.callRaw('dice.hullBudget', { budget: null })) as {
      hullBudgetForced: boolean;
    };
    expect(resumed.hullBudgetForced).toBe(false);
    expect(pageErrors).toEqual([]);
  }, 30000);
});
