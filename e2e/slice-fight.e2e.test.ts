/**
 * End-to-end test for ENG-05 playable fight slice (PIP — the Sword):
 * - Title ("PIP" / "the Sword") -> Start -> Host Pick (Brannoc / Sella / Vesna)
 * - Fight Grave Goblin with real dice in Attack & Parry trays, reroll, Blade Heat,
 *   Host HP, and Pip Steel bars
 * - Reach Victory screen and restart with seed + 1
 * - Drive fight via dev bridge ops to host_fell ("the host fell, Pip remains") and restart
 * - Verify zero page errors, zero console errors, zero failed requests, and zero player-facing "Oath" text
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DevBridgeClient } from '../tools/devbridge/client.ts';
import { serverUrl, startDevServer } from './support/ports.ts';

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

describe('ENG-05 playable fight slice e2e', () => {
  it('plays a full fight from Title -> Host Pick -> Parry & Blade Heat -> Win -> Restart via DOM UI', async () => {
    await page.waitForSelector('[data-testid="title-screen"]');
    const titleText = await page.textContent('[data-testid="title-screen"]');
    expect(titleText).toContain('PIP');
    expect(titleText).not.toMatch(/\bOath\b/i);

    await page.click('[data-testid="btn-start"]');
    await page.waitForSelector('[data-testid="slice-host-pick"]');

    // All three fixed hosts appear.
    await page.waitForSelector('[data-testid="host-card-warrior"]');
    await page.waitForSelector('[data-testid="host-card-thief"]');
    await page.waitForSelector('[data-testid="host-card-sorceress"]');
    const pickText = await page.textContent('[data-testid="slice-host-pick"]');
    expect(pickText).toContain('Brannoc the Grim');
    expect(pickText).toContain('Sella Ashfinger');
    expect(pickText).toContain('Vesna Nightcant');
    expect(pickText).not.toMatch(/\bOath\b/i);

    // Pin deterministic seed 7 before picking Brannoc.
    await bridge.callRaw('slice.restart', { seed: 7 });
    await page.click('[data-testid="btn-pick-warrior"]');
    await page.waitForSelector('[data-testid="slice-fight"]');

    expect(await page.textContent('[data-testid="hud-host-hp"]')).toContain('12 / 12');
    expect(await page.textContent('[data-testid="hud-steel"]')).toContain('40 / 40');
    expect(await page.textContent('[data-testid="hud-enemy-hp"]')).toContain('45 / 45');
    expect(await page.textContent('[data-testid="hud-blade-heat"]')).toContain('Blade Heat: 0');
    expect(await page.textContent('[data-testid="hud-enemy-intent"]')).toContain('Stab 4');

    // Turn 1: roll, reroll die 0, move die 0 to Parry tray so Steel absorbs damage and Blade Heat rises!
    await page.click('[data-testid="btn-roll"]');
    await page.waitForSelector('[data-testid="die-0"]');
    await page.click('[data-testid="die-reroll-0"]');
    await page.click('[data-testid="btn-reroll"]');
    expect(await page.isDisabled('[data-testid="btn-reroll"]')).toBe(true);

    // Move die 0 to Parry tray and commit turn 1.
    await page.click('[data-testid="die-0"]');
    expect(await page.getAttribute('[data-testid="die-0"]', 'data-tray')).toBe('parry');
    await page.click('[data-testid="btn-commit"]');

    // Turn 2 should show Steel < 40, Blade Heat > 0, and Feint 3 with LUNGE NEXT warning.
    const stateAfterT1 = (await bridge.callRaw('fight.state', {})) as {
      sliceState: string;
      fight: { steel: { mantissa: number; exp10: number }; bladeHeat: { mantissa: number; exp10: number }; intent: { name: string; warning: string | null } };
    };
    expect(stateAfterT1.sliceState).toBe('fight');
    expect(stateAfterT1.fight.bladeHeat.mantissa).toBeGreaterThan(0);
    expect(stateAfterT1.fight.intent.name).toBe('Feint');
    expect(stateAfterT1.fight.intent.warning).toBe('LUNGE NEXT');
    await page.waitForSelector('[data-testid="hud-enemy-warning"]');
    expect(await page.textContent('[data-testid="hud-enemy-warning"]')).toContain('LUNGE NEXT');

    // Finish the fight sensibly via UI clicks until Victory screen appears.
    for (let turn = 0; turn < 15; turn += 1) {
      const snap = (await bridge.callRaw('fight.state', {})) as {
        sliceState: string;
        fight: {
          phase: string;
          hostHp: { mantissa: number; exp10: number };
          intent: { amount: { mantissa: number; exp10: number } };
          dice: Array<{ rolledValue: { mantissa: number; exp10: number } | null }>;
        } | null;
      };
      if (snap.sliceState !== 'fight') break;

      await page.click('[data-testid="btn-roll"]');
      const rolledSnap = (await bridge.callRaw('fight.state', {})) as {
        fight: {
          hostHp: { mantissa: number; exp10: number };
          intent: { amount: { mantissa: number; exp10: number } };
          dice: Array<{ rolledValue: { mantissa: number; exp10: number } | null }>;
        };
      };
      const toNum = (b: { mantissa: number; exp10: number }) => b.mantissa * Math.pow(10, b.exp10);
      const hp = toNum(rolledSnap.fight.hostHp);
      const intentAmt = toNum(rolledSnap.fight.intent.amount);
      if (hp <= intentAmt + 2) {
        const sorted = rolledSnap.fight.dice
          .map((d, idx) => ({ idx, val: d.rolledValue ? toNum(d.rolledValue) : 0 }))
          .sort((a, b) => b.val - a.val);
        let parried = 0;
        for (const item of sorted) {
          if (parried >= intentAmt) break;
          await page.click(`[data-testid="die-${item.idx}"]`);
          parried += item.val;
        }
      }
      await page.click('[data-testid="btn-commit"]');
    }

    await page.waitForSelector('[data-testid="slice-win"]');
    const winText = await page.textContent('[data-testid="slice-win"]');
    expect(winText).toContain('Pip');
    expect(winText).not.toMatch(/\bOath\b/i);

    // Click Restart -> returns to host_pick with seed + 1 (8).
    await page.click('[data-testid="btn-slice-restart"]');
    await page.waitForSelector('[data-testid="slice-host-pick"]');
    expect(await page.textContent('[data-testid="slice-seed"]')).toContain('Seed 8');
  });

  it('drives fight bridge ops through host_fell ("the host fell, Pip remains") and restarts cleanly', async () => {
    let foundHostFell = false;
    for (let seed = 1; seed <= 40 && !foundHostFell; seed += 1) {
      await bridge.callRaw('slice.restart', { seed });
      await bridge.callRaw('slice.pickHost', { hostClass: 'sorceress' });
      for (let t = 0; t < 12; t += 1) {
        const st = (await bridge.callRaw('fight.state', {})) as { sliceState: string };
        if (st.sliceState !== 'fight') {
          if (st.sliceState === 'host_fell') foundHostFell = true;
          break;
        }
        await bridge.callRaw('fight.roll', {});
        const conf = (await bridge.callRaw('fight.confirm', {})) as {
          sliceState: string;
          resolution: { outcome: string };
        };
        if (conf.sliceState === 'host_fell') {
          foundHostFell = true;
          break;
        }
        if (conf.sliceState !== 'fight') break;
      }
    }

    expect(foundHostFell).toBe(true);
    await page.waitForSelector('[data-testid="slice-host-fell"]');
    const fellText = await page.textContent('[data-testid="slice-host-fell"]');
    expect(fellText).toContain('the host fell, Pip remains');
    expect(fellText).not.toMatch(/\bOath\b/i);

    const restarted = (await bridge.callRaw('slice.restart', { seed: 99 })) as {
      sliceState: string;
      seed: number;
    };
    expect(restarted.sliceState).toBe('host_pick');
    expect(restarted.seed).toBe(99);
    await page.waitForSelector('[data-testid="slice-host-pick"]');

    // Keyboard-only check: ArrowRight picks Sella, Enter starts fight, Enter rolls, Enter commits turn 1.
    await page.focus('[data-testid="btn-pick-warrior"]');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid="slice-fight"]');
    expect(await page.textContent('[data-testid="hud-host"]')).toContain('Sella Ashfinger');
    await page.keyboard.press('Enter'); // Roll Dice (autofocused)
    await page.waitForSelector('[data-testid="die-0"]');
    await page.keyboard.press('Enter'); // Commit Turn (autofocused)
    const afterKb = (await bridge.callRaw('fight.state', {})) as { fight: { turn: number } };
    expect(afterKb.fight.turn).toBeGreaterThanOrEqual(2);

    // ENG-06 save/load deterministic resume check via bridge & SaveSlotManager:
    // Save mid-fight, play turn 2 to record expected result, then load slot and replay turn 2 identically.
    await bridge.callRaw('slice.restart', { seed: 42 });
    await bridge.callRaw('slice.pickHost', { hostClass: 'warrior' });
    await bridge.callRaw('fight.roll', {});
    await bridge.callRaw('fight.confirm', {});
    const saved = (await bridge.callRaw('slice.save', { slotId: 'e2e-slot', label: 'Mid-fight seed 42' })) as {
      slotId: string;
      snapshot: { seed: number; sliceState: string };
    };
    expect(saved.slotId).toBe('e2e-slot');
    expect(saved.snapshot.seed).toBe(42);

    const rollExpected = await bridge.callRaw('fight.roll', {});
    const confirmExpected = await bridge.callRaw('fight.confirm', {});

    // Mutate state completely, then load the saved slot and replay turn 2.
    await bridge.callRaw('slice.restart', { seed: 999 });
    const loaded = (await bridge.callRaw('slice.load', { slotId: 'e2e-slot' })) as {
      slotId: string;
      snapshot: { seed: number; sliceState: string };
    };
    expect(loaded.slotId).toBe('e2e-slot');
    expect(loaded.snapshot.seed).toBe(42);
    expect(loaded.snapshot.sliceState).toBe('fight');

    const rollActual = await bridge.callRaw('fight.roll', {});
    const confirmActual = await bridge.callRaw('fight.confirm', {});
    expect(rollActual).toEqual(rollExpected);
    expect(confirmActual).toEqual(confirmExpected);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(failedRequests).toEqual([]);
  });

  it('keeps sorceress rig review controls clickable above the dev panel', async () => {
    const review = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors: string[] = [];
    review.on('pageerror', (error) => errors.push(error.message));
    try {
      await review.goto(base + '/?fresh=1&spike=rig&character=sorceress');
      await review.waitForSelector('#rig-spike-hud');
      await review.waitForSelector('.lil-gui');
      for (const clip of ['idle', 'walk', 'attack', 'hurt', 'die', 'pickup']) {
        await review.getByRole('button', { name: clip, exact: true }).click();
        const playing = await review.evaluate(() =>
          (window as unknown as { __rigSpike: { getPlayback(): { clipId: string | null } } }).__rigSpike.getPlayback().clipId,
        );
        expect(playing).toBe(clip);
      }
      await review.setViewportSize({ width: 390, height: 844 });
      await review.getByRole('button', { name: 'idle', exact: true }).click();
      expect(errors).toEqual([]);
    } finally {
      await review.close();
    }
  });
});
