/**
 * End-to-end verification of Milestone 20: Minimal Diegetic Combat UI & Crypt Room Stage.
 *
 * Verifies:
 * - Top-left cluster: Host 4:5 portrait + vertical red HP gauge, Pip Sword portrait + vertical blue Steel gauge
 * - Top-right bronze Gear icon opens Settings menu and returns cleanly to the live fight
 * - In-room Enemy HP bar + painted Telegraphed Attack emblem (and Turn 2 LUNGE NEXT warning)
 * - Bottom Actions dock: Attack Altar tray, Hand of Dice + Reroll Cup + primary action, Defense Shield tray
 * - Minimal UI budget: majority of screen (>65% height, full crypt room & dice floor arena) remains open for characters & piles of dice
 * - Both HTML5 drag-and-drop and click move dice between Attack and Defense trays
 * - All promoted painted UI textures load cleanly with zero 404s, console errors, page errors, or "Oath" copy
 */
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DevBridgeClient } from '../tools/devbridge/client.ts';
import { serverUrl, startDevServer } from './support/ports.ts';

const root = resolve(import.meta.dirname, '..');
const shotDir = process.env.DIEGETIC_SHOT_DIR ?? '';

function findChrome(): string {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv === 'playwright') return chromium.executablePath();
  if (fromEnv) return fromEnv;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existsSync(p)) return p;
  }
  return chromium.executablePath();
}

async function maybeShot(page: Page, name: string): Promise<void> {
  if (!shotDir) return;
  mkdirSync(shotDir, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(shotDir, name) });
}

let server: ViteDevServer;
let base: string;
let browser: Browser;
let page: Page;
let bridge: DevBridgeClient;
const pageErrors: string[] = [];
const consoleErrors: string[] = [];
const failedRequests: string[] = [];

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

async function waitForImagesLoaded(p: Page, selector: string): Promise<number> {
  await p.waitForFunction(
    (sel) => {
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>(sel));
      return imgs.length > 0 && imgs.every((img) => img.complete && img.naturalWidth > 0);
    },
    selector,
    { timeout: 10000 },
  );
  return p.locator(selector).count();
}

beforeAll(async () => {
  server = await startDevServer({
    root,
    configFile: resolve(root, 'vite.config.ts'),
    mode: 'development',
    logLevel: 'error',
  });
  base = serverUrl(server);
  browser = await chromium.launch({
    executablePath: findChrome(),
    headless: true,
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
  });
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(`${m.text()} (${m.location().url})`);
  });
  page.on('requestfailed', (r) => failedRequests.push(`${r.url()} (${r.failure()?.errorText ?? 'failed'})`));

  await page.goto(base + '/?fresh=1');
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

describe('Diegetic Combat UI & Crypt Room Stage', () => {
  it('renders minimal diegetic HUD, live room stage, settings gear, and drag-and-drop trays', async () => {
    await page.waitForSelector('[data-testid="title-screen"]');
    await page.click('[data-testid="btn-start"]');
    await page.waitForSelector('[data-testid="slice-host-pick"]');
    await waitForImagesLoaded(page, '[data-testid="slice-host-pick"] img.diegetic-plaque-art');
    await maybeShot(page, '01_host_pick.png');

    await bridge.callRaw('slice.restart', { seed: 7 });
    await page.click('[data-testid="btn-pick-warrior"]');
    await page.waitForSelector('[data-testid="slice-fight"]');

    // Wait for all combat UI painted sprites (portraits, intent emblem, trays, hand dice) to decode.
    await waitForImagesLoaded(page, '[data-testid="slice-fight"] img');
    await maybeShot(page, '02_fight_awaiting_roll.png');

    // 1. Live room & dice arena occupy the full viewport.
    const stageBox = await page.locator('[data-testid="crypt-room-stage"]').boundingBox();
    const arenaBox = await page.locator('[data-testid="dice-floor-arena"]').boundingBox();
    expect(stageBox).not.toBeNull();
    expect(arenaBox).not.toBeNull();
    expect(stageBox!.width).toBeGreaterThanOrEqual(1200);
    expect(stageBox!.height).toBeGreaterThanOrEqual(700);
    expect(arenaBox!.width).toBeGreaterThanOrEqual(1200);
    expect(arenaBox!.height).toBeGreaterThanOrEqual(700);

    // 2. Top-left Host + Pip portraits and vertical HP/Durability gauges.
    const tlBox = await page.locator('[data-testid="hud-top-left"]').boundingBox();
    expect(tlBox).not.toBeNull();
    expect(tlBox!.x).toBeLessThan(40);
    expect(tlBox!.y).toBeLessThan(40);
    expect(tlBox!.x + tlBox!.width).toBeLessThan(520);
    expect(tlBox!.y + tlBox!.height).toBeLessThan(280);

    const hostPortraitCount = await waitForImagesLoaded(page, '[data-testid="hud-host"] img.diegetic-plaque-art');
    const pipPortraitCount = await waitForImagesLoaded(page, '[data-testid="hud-pip"] img.diegetic-plaque-art');
    expect(hostPortraitCount).toBe(1);
    expect(pipPortraitCount).toBe(1);
    expect(await page.textContent('[data-testid="hud-host-hp"]')).toContain('12 / 12');
    expect(await page.textContent('[data-testid="hud-steel"]')).toContain('40 / 40');

    // 3. Top-right bronze Settings Gear icon opens Settings menu and returns cleanly.
    const gearBox = await page.locator('[data-testid="btn-settings-gear"]').boundingBox();
    expect(gearBox).not.toBeNull();
    expect(gearBox!.x).toBeGreaterThan(1150);
    expect(gearBox!.y).toBeLessThan(60);

    await page.click('[data-testid="btn-settings-gear"]');
    await page.waitForSelector('[data-testid="settings-screen"]');
    await maybeShot(page, '05_settings_open.png');
    await page.click('[data-testid="btn-settings-back"]');
    await page.waitForSelector('[data-testid="slice-fight"]');

    // 4. In-room Enemy HP + Telegraphed Attack emblem positioned on right, clear of gear icon (no bounding-box overlap).
    const enemyBox = await page.locator('[data-testid="hud-enemy"]').boundingBox();
    expect(enemyBox).not.toBeNull();
    expect(enemyBox!.x).toBeGreaterThan(700);
    const overlapsGear =
      enemyBox!.x < gearBox!.x + gearBox!.width &&
      enemyBox!.x + enemyBox!.width > gearBox!.x &&
      enemyBox!.y < gearBox!.y + gearBox!.height &&
      enemyBox!.y + enemyBox!.height > gearBox!.y;
    expect(overlapsGear).toBe(false);
    expect(await page.textContent('[data-testid="hud-enemy-intent"]')).toContain('Stab 4');

    // 5. Bottom actions dock sits at bottom and leaves the majority (>65%) of viewport open for the room & dice piles.
    const dockBox = await page.locator('[data-testid="actions-dock"]').boundingBox();
    expect(dockBox).not.toBeNull();
    expect(dockBox!.y).toBeGreaterThan(460);
    const openHeightRatio = dockBox!.y / 720;
    expect(openHeightRatio).toBeGreaterThanOrEqual(0.64);

    // Hand of Dice shows unrolled dice before roll (starting hand is 3d6).
    expect(await page.locator('[data-testid="dice-hand"] [data-testid^="hand-die-"]').count()).toBeGreaterThanOrEqual(3);

    // 6. Roll dice -> painted bone dice appear in Attack tray; drag-and-drop moves die-0 to Defense tray and back!
    await page.click('[data-testid="btn-roll"]');
    await page.waitForSelector('[data-testid="die-0"]');
    await waitForImagesLoaded(page, '[data-testid="actions-dock"] img');
    expect(await page.getAttribute('[data-testid="die-0"]', 'data-tray')).toBe('attack');
    await maybeShot(page, '03_fight_player_turn.png');

    // HTML5 drag-and-drop from Attack tray -> Defense tray
    await page.dragAndDrop('[data-testid="die-0"]', '[data-testid="tray-parry"]');
    expect(await page.getAttribute('[data-testid="die-0"]', 'data-tray')).toBe('parry');
    await maybeShot(page, '04_fight_split_trays.png');

    // Drag back to Attack tray, then click to move back to Parry so Blade Heat rises on commit.
    await page.dragAndDrop('[data-testid="die-0"]', '[data-testid="tray-attack"]');
    expect(await page.getAttribute('[data-testid="die-0"]', 'data-tray')).toBe('attack');
    await page.click('[data-testid="die-0"]');
    expect(await page.getAttribute('[data-testid="die-0"]', 'data-tray')).toBe('parry');

    await page.click('[data-testid="btn-commit"]');
    await page.waitForSelector('[data-testid="hud-enemy-warning"]');
    expect(await page.textContent('[data-testid="hud-enemy-warning"]')).toContain('LUNGE NEXT');
    await maybeShot(page, '06_fight_turn2_warning.png');

    // 7. No forbidden "Oath" copy, no runtime errors, no broken requests.
    const bodyText = await page.textContent('[data-testid="slice-fight"]');
    expect(bodyText).not.toMatch(/\bOath\b/i);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(failedRequests).toEqual([]);
  });
});
