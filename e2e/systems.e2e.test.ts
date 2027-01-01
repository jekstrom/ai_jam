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
import * as fc from 'fast-check';
import { DevBridgeClient } from '../tools/devbridge/client.ts';
import type { SceneFlow } from '../src/systems/sceneFlow.ts';

type FlowWindow = Window & { __devloop?: { runtime: { flow: SceneFlow } }; __menuFocusEvents?: string[] };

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

  it('moves menu focus exactly once per key press, including during scene fades', async () => {
    const seed = process.env.PROP_SEED === 'random' ? (Date.now() | 0) : Number(process.env.PROP_SEED ?? 20270101) | 0;
    const sequences = await fc.sample(
      fc.array(fc.record({
        key: fc.constantFrom('ArrowDown', 'ArrowUp'),
        holdFrames: fc.integer({ min: 0, max: 3 }),
        finishFade: fc.boolean(),
      }), { minLength: 4, maxLength: 8 }),
      { numRuns: 3, seed },
    );

    const frames = async (n: number): Promise<void> => {
      await page.evaluate(async (count) => {
        for (let i = 0; i < count; i++) await new Promise<void>((done) => requestAnimationFrame(() => done()));
      }, n);
    };
    const waitIdle = async (): Promise<void> => {
      await expect.poll(async () => ((await bridge.callRaw('flow.status', {})) as { fadePhase: string }).fadePhase, { timeout: 5000 }).toBe('idle');
    };
    const active = async (): Promise<string | undefined> =>
      page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid);

    await bridge.callRaw('accessibility.set', { reducedMotion: false });

    // Stop the frame loop's fade updates as soon as the destination screen appears,
    // so the test can press keys while that screen is still fading in.
    const enterTitleAndHoldFade = async (): Promise<void> => {
      await bridge.callRaw('flow.transition', { to: 'credits', instant: true });
      await page.waitForSelector('[data-testid="credits-screen"]');
      await page.evaluate(() => {
        const flow = (window as FlowWindow).__devloop!.runtime.flow;
        const original = flow.update.bind(flow);
        (window as unknown as { __restoreFlow?: () => void }).__restoreFlow = () => { flow.update = original; };
        flow.update = (dt: number) => {
          let remaining = dt;
          while (remaining > 0 && flow.phase !== 'fade-in' && flow.phase !== 'idle') {
            const step = Math.min(remaining, 0.025);
            original(step);
            remaining -= step;
          }
        };
        flow.transition('title');
      });
      await expect.poll(async () => {
        const s = (await bridge.callRaw('flow.status', {})) as { current: string; fadePhase: string };
        return s.current + ':' + s.fadePhase;
      }, { timeout: 5000 }).toBe('title:fade-in');
    };
    const releaseFade = async (): Promise<void> => {
      await page.evaluate(() => {
        const win = window as unknown as { __restoreFlow?: () => void };
        win.__restoreFlow?.();
        delete win.__restoreFlow;
      });
      await waitIdle();
      await frames(2);
    };

    await page.evaluate(() => {
      const win = window as FlowWindow;
      win.__menuFocusEvents = [];
      document.addEventListener('focusin', (ev) => {
        win.__menuFocusEvents!.push((ev.target as HTMLElement).dataset.testid ?? (ev.target as HTMLElement).tagName);
      });
      document.addEventListener('focusout', (ev) => {
        win.__menuFocusEvents!.push('blur:' + ((ev.target as HTMLElement).dataset.testid ?? (ev.target as HTMLElement).tagName));
      });
    });

    try {
      for (const sequence of sequences) {
        await enterTitleAndHoldFade();
        const items = await page.evaluate(() =>
          Array.from(document.querySelectorAll<HTMLElement>('[data-testid="title-screen"] button:not(:disabled)')).map((el) => el.dataset.testid!));
        expect(items.length).toBeGreaterThan(1);
        let index = 0;
        await page.focus('[data-testid="btn-start"]');
        await page.evaluate(() => {
          (window as unknown as { __menuPanel?: Element | null }).__menuPanel = document.querySelector('[data-testid="title-screen"]');
        });
        let held = true;

        for (const [stepIndex, step] of sequence.entries()) {
          const context = 'PROP_SEED=' + String(seed) + ' sequence=' + JSON.stringify(sequence) + ' step=' + String(stepIndex);
          await page.evaluate(() => { (window as FlowWindow).__menuFocusEvents = []; });
          const previous = items[index];
          await page.keyboard.down(step.key);
          await frames(step.holdFrames);
          await page.keyboard.up(step.key);
          await frames(1);
          index = (index + (step.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
          expect(await active(), context).toBe(items[index]);
          const events = await page.evaluate(() => (window as FlowWindow).__menuFocusEvents);
          expect(events, context).toEqual(['blur:' + previous, items[index]]);

          if (held && step.finishFade) {
            await page.evaluate(() => { (window as FlowWindow).__menuFocusEvents = []; });
            await releaseFade();
            held = false;
            expect(await active(), context).toBe(items[index]);
            expect(await page.evaluate(() => (window as FlowWindow).__menuFocusEvents), context).toEqual([]);
          }
        }
        if (held) await releaseFade();
        expect(await active(), 'PROP_SEED=' + String(seed)).toBe(items[index]);
        expect(await page.evaluate(() =>
          (window as unknown as { __menuPanel?: Element | null }).__menuPanel === document.querySelector('[data-testid="title-screen"]'),
        )).toBe(true);

        // Polled actions (gamepad or injected input) still move focus once.
        const direction = sequence[0].key === 'ArrowDown' ? 'moveDown' : 'moveUp';
        await page.evaluate(() => { (window as FlowWindow).__menuFocusEvents = []; });
        await bridge.callRaw('input.inject', { action: direction, pressed: true, durationTicks: 2 });
        const polledPrevious = items[index];
        index = (index + (direction === 'moveDown' ? 1 : -1) + items.length) % items.length;
        await expect.poll(active, { timeout: 5000 }).toBe(items[index]);
        await frames(3);
        expect(await page.evaluate(() => (window as FlowWindow).__menuFocusEvents)).toEqual(['blur:' + polledPrevious, items[index]]);

      }
    } finally {
      await page.evaluate(() => {
        const win = window as unknown as { __restoreFlow?: () => void };
        win.__restoreFlow?.();
        delete win.__restoreFlow;
      });
    }
    expect(pageErrors).toEqual([]);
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
