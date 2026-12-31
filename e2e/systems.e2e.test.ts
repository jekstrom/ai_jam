/**
 * End-to-end tests for the reusable game systems:
 * - Scene flow (title -> game -> pause -> ending -> credits -> title) via UI & bridge
 * - Menu & Settings keyboard focus navigation + persistence
 * - Input injection & accessibility bridge ops
 * - WebAudio MediaStream tap readiness
 */
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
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

async function waitForCurrentPage(): Promise<void> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const status = await bridge.call('bridge.status');
      if (status.games.length >= 1) {
        const snap = await bridge.call('state.snapshot');
        if (snap.page.url === page.url()) return;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Game page did not connect to bridge: ' + page.url());
}

beforeAll(async () => {
  server = await createServer({
    root,
    configFile: resolve(root, 'vite.config.ts'),
    mode: 'development',
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, strictPort: true },
  });
  await server.listen();
  const address = server.httpServer!.address() as AddressInfo;
  base = 'http://127.0.0.1:' + String(address.port);
  browser = await chromium.launch({
    executablePath: findChrome(),
    headless: true,
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
  });
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.goto(base + '/');
  bridge = await DevBridgeClient.connect({ url: base });
  await waitForCurrentPage();
});

afterAll(async () => {
  try {
    bridge?.close();
    await browser?.close();
  } finally {
    await server?.close();
  }
});

describe('reusable game systems e2e', () => {
  it('boots to title screen and navigates full scene flow (title -> game -> pause -> ending -> credits -> title)', async () => {
    await page.waitForSelector('[data-testid="title-screen"]');
    const initialFlow = await bridge.callRaw('flow.status', {}) as { current: string };
    expect(initialFlow.current).toBe('title');

    // Start via Title button -> game
    await page.click('[data-testid="btn-start"]');
    await expect.poll(async () => ((await bridge.callRaw('flow.status', {})) as { current: string }).current, { timeout: 5000 }).toBe('game');

    // Pause via bridge transition -> pause menu visible
    await bridge.callRaw('flow.transition', { to: 'pause', instant: true });
    await page.waitForSelector('[data-testid="pause-screen"]');

    // Save slot from pause menu, then end run -> ending screen
    await page.click('[data-testid="btn-save-slot"]');
    const slots = await bridge.callRaw('saves.list', {}) as { slots: { slotId: string }[] };
    expect(slots.slots.some((s) => s.slotId === 'slot-1')).toBe(true);

    await page.click('[data-testid="btn-end-run"]');
    await page.waitForSelector('[data-testid="ending-screen"]');

    // Credits -> Title
    await page.click('[data-testid="btn-ending-credits"]');
    await page.waitForSelector('[data-testid="credits-screen"]');
    await page.click('[data-testid="btn-credits-back"]');
    await page.waitForSelector('[data-testid="title-screen"]');
  });

  it('supports keyboard menu navigation and settings screen controls', async () => {
    await page.waitForSelector('[data-testid="title-screen"]');
    // First focusable button is Start; ArrowDown moves focus cleanly
    await page.focus('[data-testid="btn-start"]');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    const focused = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid);
    expect(focused).toBe('btn-settings');

    // Open Settings via Enter
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid="settings-screen"]');

    // Toggle reduced motion & change colorblind mode
    const accBefore = await bridge.callRaw('accessibility.get', {}) as { reducedMotion: boolean; colorblindMode: string };
    await page.click('[data-testid="toggle-reduced-motion"]');
    await page.selectOption('[data-testid="select-colorblind"]', 'deuteranopia');
    const acc = await bridge.callRaw('accessibility.get', {}) as { reducedMotion: boolean; colorblindMode: string };
    expect(acc.reducedMotion).toBe(!accBefore.reducedMotion);
    expect(acc.colorblindMode).toBe('deuteranopia');

    // Close settings via Escape
    await page.click('[data-testid="btn-settings-back"]');
    await page.waitForSelector('[data-testid="title-screen"]');

    // Reset accessibility back to defaults
    await bridge.callRaw('accessibility.set', { reducedMotion: false, colorblindMode: 'none', textScale: 1 });
  });

  it('exposes WebAudio MediaStream tap for trailer capture and supports volume/input bridge ops', async () => {
    const vol = await bridge.callRaw('audio.setVolume', { bus: 'sfx', volume: 0.5 }) as { settings: { sfx: number } };
    expect(vol.settings.sfx).toBeCloseTo(0.5, 4);

    // Triggering WebAudio context & MediaStream tap in browser
    const hasAudioTrack = await page.evaluate(() => {
      const devloop = (window as unknown as { __devloop?: { runtime?: { audio?: { getMediaStream(): MediaStream | null } } } }).__devloop;
      const stream = devloop?.runtime?.audio?.getMediaStream() ?? null;
      return stream !== null && stream.getAudioTracks().length > 0;
    });
    expect(hasAudioTrack).toBe(true);

    const status = await bridge.callRaw('audio.status', {}) as { mediaStreamReady: boolean };
    expect(status.mediaStreamReady).toBe(true);

    // Inject input over bridge
    const inj = await bridge.callRaw('input.inject', { action: 'primary', pressed: true, durationTicks: 2 }) as { action: string; pressed: boolean };
    expect(inj.action).toBe('primary');
    expect(inj.pressed).toBe(true);

    expect(pageErrors).toEqual([]);
  });
});
