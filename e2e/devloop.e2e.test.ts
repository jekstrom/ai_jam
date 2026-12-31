/**
 * End-to-end test of the dev loop: starts the Vite dev server, opens the game in
 * headless Chrome and drives it through the dev bridge Node client.
 * Run with: npm run test:e2e   (not part of npm test; uses the network)
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright-core';
import { DevBridgeClient, BridgeCallError } from '../tools/devbridge/client.ts';

const root = resolve(new URL('..', import.meta.url).pathname);
const port = 5197;
const base = `http://localhost:${port}`;
const tunablesPath = join(root, 'data', 'tunables.json');

let server: ChildProcess;
let browser: Browser;
let page: Page;
let bridge: DevBridgeClient;
let originalTunables = '';
const pageErrors: string[] = [];

function findChrome(): string | undefined {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existsSync(p)) return p;
  }
  return undefined;
}

async function waitFor(url: string): Promise<void> {
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('dev server did not start');
}

beforeAll(async () => {
  originalTunables = readFileSync(tunablesPath, 'utf8');
  server = spawn('npx', ['vite', '--port', String(port), '--strictPort'], { cwd: root, stdio: 'ignore' });
  await waitFor(base + '/');
  browser = await chromium.launch({ executablePath: findChrome(), headless: true, args: ['--no-sandbox'] });
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.goto(base + '/');
  bridge = await DevBridgeClient.connect({ url: base });
  await bridge.waitForGame();
});

afterAll(async () => {
  bridge?.close();
  await browser?.close();
  server?.kill();
  if (originalTunables) writeFileSync(tunablesPath, originalTunables);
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
    await bridge.waitForGame();
    const s = await bridge.call('state.snapshot');
    expect(s.scene.seed).toBe(777);
    expect(s.lastJump?.preset).toBe('bottomRight');
  });

  it('shows an error overlay for invalid params without crashing', async () => {
    await page.goto(base + '/?scene=missing&seed=abc');
    await page.waitForSelector('#devloop-jump-error');
    const text = await page.textContent('#devloop-jump-error');
    expect(text).toContain('missing');
    await bridge.waitForGame();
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
    await bridge.waitForGame();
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
      await new Promise((r) => setTimeout(r, 800));
    }
  });

  it('keeps the run across a full reload caused by editing runtime.ts', async () => {
    const runtimePath = join(root, 'src', 'devloop', 'runtime.ts');
    const orig = readFileSync(runtimePath, 'utf8');
    await bridge.call('debug.jump', { seed: 11 });
    await bridge.call('sim.run', { ticks: 200 });
    await bridge.call('sim.pause');
    const before = await bridge.call('state.snapshot');
    try {
      writeFileSync(runtimePath, orig + '\n// e2e edit\n');
      await new Promise((r) => setTimeout(r, 2500));
      await bridge.waitForGame();
      const after = await bridge.call('state.snapshot');
      expect(after.scene.tick).toBe(before.scene.tick);
      expect(after.scene.seed).toBe(11);
      expect(after.sim.mode).toBe('paused');
      expect(after.hot.reloads).toBeGreaterThan(before.hot.reloads);
    } finally {
      writeFileSync(runtimePath, orig);
      await new Promise((r) => setTimeout(r, 2500));
      await bridge.waitForGame();
    }
  });

  it('has no uncaught page errors', () => {
    expect(pageErrors).toEqual([]);
  });
});
