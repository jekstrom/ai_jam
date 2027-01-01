/**
 * End-to-end test of the dev loop: starts the Vite dev server, opens the game in
 * headless Chrome and drives it through the dev bridge Node client.
 * Run with: npm run test:e2e   (not part of npm test; uses the network)
 */
import type { ViteDevServer } from 'vite';
import { startDevServer, serverUrl } from './support/ports.ts';
import { existsSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright-core';
import { DevBridgeClient, BridgeCallError } from '../tools/devbridge/client.ts';

const root = resolve(new URL('..', import.meta.url).pathname);
let base = '';
const tunablesPath = join(root, 'data', 'tunables.json');

let server: ViteDevServer | undefined;
let browser: Browser;
let page: Page;
let bridge: DevBridgeClient;
let originalTunables = '';
const pageErrors: string[] = [];

function findChrome(): string | undefined {
  // CI uses the Chromium installed by Playwright.
  if (process.env.CHROME_PATH === 'playwright') return undefined;
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existsSync(p)) return p;
  }
  return undefined;
}

async function documentId(): Promise<string> {
  return page.evaluate(() => (window as unknown as { __e2eDoc?: string }).__e2eDoc ?? '');
}

// Wait until the current document has booted and is the only game connected to the bridge.
async function waitForCurrentPage(): Promise<void> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const ready = await page.evaluate(() => Boolean((window as unknown as { __devloop?: unknown }).__devloop));
      if (ready) {
        const status = await bridge.call('bridge.status');
        if (status.games.length === 1 && status.games[0].page === page.url()) {
          const snap = await bridge.call('state.snapshot');
          if (snap.page.url === page.url()) return;
        }
      }
    } catch {
      // The document may be navigating; try again.
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Current game page did not connect to the dev bridge: ' + page.url());
}

async function waitForNewDocument(previous: string): Promise<string> {
  let current = previous;
  await expect.poll(async () => {
    try {
      current = await documentId();
      return current !== '' && current !== previous;
    } catch {
      return false;
    }
  }, { timeout: 15000, interval: 100 }).toBe(true);
  await waitForCurrentPage();
  return current;
}

beforeAll(async () => {
  originalTunables = readFileSync(tunablesPath, 'utf8');
  // In-process server on an OS-assigned port. Closing it really stops it, and
  // parallel worktrees cannot connect to a leftover server from another run.
  server = await startDevServer({
    root,
    configFile: join(root, 'vite.config.ts'),
    mode: 'development',
    logLevel: 'error',
    server: { host: '127.0.0.1', strictPort: true },
  });
  base = serverUrl(server);
  browser = await chromium.launch({ executablePath: findChrome(), headless: true, args: ['--no-sandbox'] });
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.addInitScript(() => {
    (window as unknown as { __e2eDoc: string }).__e2eDoc = String(Math.random());
  });
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.goto(base + '/');
  bridge = await DevBridgeClient.connect({ url: base });
  await waitForCurrentPage();
  expect((await bridge.call('bridge.status')).root).toBe(root);
});

afterAll(async () => {
  try {
    try {
      bridge?.close();
      await browser?.close();
    } finally {
      await server?.close();
    }
  } finally {
    if (originalTunables) writeFileSync(tunablesPath, originalTunables);
  }
});

describe('dev bridge', () => {
  it('lists operations with schemas', async () => {
    const r = await bridge.call('ops.list');
    expect(r.operations.map((o) => o.name)).toContain('state.snapshot');
    expect(r.operations.length).toBeGreaterThanOrEqual(14);
  });

  it('returns a state snapshot', async () => {
    const s = await bridge.call('state.snapshot');
    expect(s.sceneId).toBe('test');
    expect(typeof s.scene.tick).toBe('number');
    expect(s.tunables['scene.speed']).toBeTypeOf('number');
  });

  it('pauses, steps and resumes', async () => {
    await bridge.call('sim.pause');
    const a = await bridge.call('state.snapshot');
    await new Promise((r) => setTimeout(r, 300));
    const b = await bridge.call('state.snapshot');
    expect(b.scene.tick).toBe(a.scene.tick);
    const st = await bridge.call('sim.step', { count: 3 });
    expect(st.mode).toBe('paused');
    expect(st.stepped.length).toBe(3);
    expect(st.stepped[2].event.tick).toBe(a.scene.tick + 3);
    const res = await bridge.call('sim.resume');
    expect(res.mode).toBe('running');
  });

  it('runs N ticks headless-fast and restores pause mode', async () => {
    await bridge.call('sim.pause');
    const before = await bridge.call('state.snapshot');
    const r = await bridge.call('sim.run', { ticks: 5000 });
    expect(r.ran).toBe(5000);
    expect(r.mode).toBe('paused');
    const after = await bridge.call('state.snapshot');
    expect(after.scene.tick).toBe(before.scene.tick + 5000);
    await bridge.call('sim.resume');
  });

  it('sets tunables, rejects invalid ones atomically, and writes them back', async () => {
    const list = await bridge.call('tunables.list', { group: 'scene' });
    expect(list.tunables.every((t) => t.group === 'scene')).toBe(true);
    const set = await bridge.call('tunables.set', { values: { 'scene.speed': 333, 'render.showBorder': false } });
    expect(set.values['scene.speed']).toBe(333);
    await expect(bridge.call('tunables.set', { values: { 'scene.speed': 99999, 'scene.squareSize': 60 } })).rejects.toBeInstanceOf(BridgeCallError);
    const snap = await bridge.call('state.snapshot');
    expect(snap.tunables['scene.squareSize']).not.toBe(60);
    const w = await bridge.call('tunables.write');
    expect(w.path).toBe('data/tunables.json');
    const file = JSON.parse(readFileSync(tunablesPath, 'utf8')) as { values: Record<string, unknown> };
    expect(file.values['scene.speed']).toBe(333);
    await expect(bridge.call('tunables.write', { values: { 'nope.key': 1 } })).rejects.toMatchObject({ error: { code: 'UNKNOWN_TUNABLE' } });
    await bridge.call('tunables.reset');
  });

  it('applies tunables file changes in place without reloading the page', async () => {
    await waitForCurrentPage();
    const doc = await documentId();
    await page.evaluate(() => {
      const w = window as unknown as { __e2eTunableEvents: number };
      w.__e2eTunableEvents = 0;
      window.addEventListener('ai-jam:tunables-file', () => { w.__e2eTunableEvents += 1; });
    });
    const events = () => page.evaluate(() => (window as unknown as { __e2eTunableEvents: number }).__e2eTunableEvents);
    try {
      await bridge.call('tunables.write', { values: { 'scene.speed': 350 } });
      expect((await bridge.call('state.snapshot')).tunables['scene.speed']).toBe(350);
      await bridge.call('tunables.set', { values: { 'scene.speed': 360 } });
      await expect.poll(events, { timeout: 10000 }).toBeGreaterThanOrEqual(1);
      // The delayed watcher event must not overwrite the newer live value.
      expect((await bridge.call('state.snapshot')).tunables['scene.speed']).toBe(360);

      let count = await events();
      const file = JSON.parse(originalTunables) as { values: Record<string, unknown> };
      file.values['scene.speed'] = 410;
      writeFileSync(tunablesPath, JSON.stringify(file, null, 2) + '\n');
      // An earlier write can send another delayed event. Wait for the edited value itself.
      await expect.poll(async () => {
        if (await events() <= count) return undefined;
        return (await bridge.call('state.snapshot')).tunables['scene.speed'];
      }, { timeout: 10000 }).toBe(410);
      expect((await bridge.call('state.snapshot')).tunables['scene.speed']).toBe(410);
      expect(await documentId()).toBe(doc);

      count = await events();
      writeFileSync(tunablesPath, originalTunables);
      const originalSpeed = (JSON.parse(originalTunables) as { values: Record<string, unknown> }).values['scene.speed'];
      await expect.poll(async () => {
        if (await events() <= count) return false;
        return (await bridge.call('state.snapshot')).tunables['scene.speed'] === originalSpeed;
      }, { timeout: 10000 }).toBe(true);
      expect(await documentId()).toBe(doc);
    } finally {
      writeFileSync(tunablesPath, originalTunables);
      await bridge.call('tunables.reset');
    }
  });

  it('jumps to a seed and preset, and reports invalid jumps', async () => {
    const j = await bridge.call('debug.jump', { seed: 42, preset: 'topLeft' });
    expect(j.scene.seed).toBe(42);
    expect(j.scene.x).toBe(0);
    expect(j.jump.source).toBe('bridge');
    await expect(bridge.call('debug.jump', { preset: 'nope' as never })).rejects.toMatchObject({ error: { code: 'INVALID_INPUT' } });
  });

  it('captures a screenshot PNG to a path and refuses unsafe paths', async () => {
    const shot = await bridge.call('capture.screenshot', { path: 'captures/e2e-shot.png' });
    expect(existsSync(shot.absolutePath)).toBe(true);
    const head = readFileSync(shot.absolutePath).subarray(0, 8);
    expect([...head]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(statSync(shot.absolutePath).size).toBeGreaterThan(500);
    await expect(bridge.call('capture.screenshot', { path: '../escape.png' })).rejects.toMatchObject({ error: { code: 'INVALID_PATH' } });
  });

  it('records the canvas headlessly and saves a WebM under the project root', async () => {
    await expect(bridge.call('capture.recordStop', {})).rejects.toMatchObject({ error: { code: 'INVALID_INPUT' } });
    const started = await bridge.call('capture.recordStart', {});
    expect(started.recording).toBe(true);
    await bridge.call('sim.run', { ticks: 30 });
    await new Promise((r) => setTimeout(r, 700));
    const stopped = await bridge.call('capture.recordStop', { path: 'captures/e2e-recording.webm' });
    expect(stopped.path).toBe('captures/e2e-recording.webm');
    expect(existsSync(stopped.absolutePath)).toBe(true);
    const head = readFileSync(stopped.absolutePath).subarray(0, 4);
    expect([...head]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
    expect(stopped.bytes).toBeGreaterThan(500);
    await expect(bridge.call('capture.recordStop', { path: '../escape.webm' })).rejects.toMatchObject({ error: { code: 'INVALID_PATH' } });
  });

  it('reads recent logs', async () => {
    await page.evaluate(() => console.warn('e2e-marker-warning'));
    const logs = await bridge.call('logs.recent', { limit: 200 });
    expect(logs.entries.some((e) => e.message.includes('e2e-marker-warning') && e.level === 'warn')).toBe(true);
  });

  it('rejects unknown operations with a structured error', async () => {
    await expect(bridge.callRaw('does.not.exist', {})).rejects.toMatchObject({ error: { code: 'UNKNOWN_OPERATION' } });
  });
});

describe('debug jump URL params', () => {
  it('applies valid params', async () => {
    await page.goto(base + '/?scene=test&seed=777&preset=bottomRight');
    await waitForCurrentPage();
    const s = await bridge.call('state.snapshot');
    expect(s.scene.seed).toBe(777);
    expect(s.lastJump?.preset).toBe('bottomRight');
  });

  it('shows an error overlay for invalid params without crashing', async () => {
    await page.goto(base + '/?scene=missing&seed=abc');
    await page.waitForSelector('#devloop-jump-error');
    const text = await page.textContent('#devloop-jump-error');
    expect(text).toContain('missing');
    await waitForCurrentPage();
    const s = await bridge.call('state.snapshot');
    expect(s.jumpError?.code).toBe('UNKNOWN_SCENE');
  });
});

describe('state-preserving hot reload', () => {
  const systemPath = join(root, 'src', 'systems', 'sceneSystem.ts');
  let original = '';

  it('keeps the run going when the system module is edited', async () => {
    original = readFileSync(systemPath, 'utf8');
    await page.goto(base + '/?seed=5');
    await waitForCurrentPage();
    await bridge.call('sim.run', { ticks: 120 });
    const before = await bridge.call('state.snapshot');
    expect(before.scene.tick).toBeGreaterThanOrEqual(120);
    try {
      writeFileSync(systemPath, original.replace('revision: 1', 'revision: 2'));
      let after = before;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 250));
        after = await bridge.call('state.snapshot');
        if (after.hot.systemSwaps > before.hot.systemSwaps) break;
      }
      expect(after.hot.systemSwaps).toBe(before.hot.systemSwaps + 1);
      expect(after.scene.tick).toBeGreaterThanOrEqual(before.scene.tick);
      expect(after.scene.seed).toBe(5);
    } finally {
      writeFileSync(systemPath, original);
      await expect.poll(async () => (await bridge.call('state.snapshot')).hot.systemSwaps, { timeout: 15000 })
        .toBe(before.hot.systemSwaps + 2);
    }
  });

  it('keeps the run across a full reload caused by editing runtime.ts', async () => {
    const runtimePath = join(root, 'src', 'devloop', 'runtime.ts');
    const orig = readFileSync(runtimePath, 'utf8');
    await bridge.call('debug.jump', { seed: 11 });
    await bridge.call('sim.run', { ticks: 200 });
    await bridge.call('sim.pause');
    const before = await bridge.call('state.snapshot');
    const doc = await documentId();
    let reloaded = doc;
    try {
      writeFileSync(runtimePath, orig + '\n// e2e edit\n');
      reloaded = await waitForNewDocument(doc);
      const after = await bridge.call('state.snapshot');
      expect(after.scene.tick).toBe(before.scene.tick);
      expect(after.scene.seed).toBe(11);
      expect(after.sim.mode).toBe('paused');
      expect(after.hot.reloads).toBe(before.hot.reloads + 1);
    } finally {
      writeFileSync(runtimePath, orig);
      await waitForNewDocument(reloaded);
    }
  });

  it('has no uncaught page errors', () => {
    expect(pageErrors).toEqual([]);
  });
});
