/**
 * End-to-end Playwright test verifying the live browser Runtime's `run.*` dev bridge
 * operations drive the 5-room Floor Run engine cleanly alongside the locked fight slice.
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

describe('5-room Floor Run dev bridge e2e', () => {
  it('drives run.start -> pickHost -> whisper -> enterRoom -> roll/setTrays/confirm -> rune_pick over DevBridgeClient', async () => {
    const started = (await bridge.callRaw('run.start', {
      seed: 19,
      totalRooms: 5,
      crossroadsRoomIndex: 3,
      floor: 1,
    })) as { summary: { phase: string; floor: number; diceCount: number }; state: { candidates: unknown[] } };
    expect(started.summary.phase).toBe('host_pick');
    expect(started.summary.floor).toBe(1);
    expect(started.summary.diceCount).toBe(3);
    expect(started.state.candidates.length).toBe(3);

    const picked = (await bridge.callRaw('run.pickHost', { candidateIndex: 0 })) as {
      summary: { phase: string; hostHp: number };
    };
    expect(picked.summary.phase).toBe('floor_map');
    expect(picked.summary.hostHp).toBeGreaterThan(0);

    const whispered = (await bridge.callRaw('run.whisper', {})) as {
      applied: boolean;
      snapshot: { summary: { suspicion: number } };
    };
    expect(whispered.applied).toBe(true);
    expect(whispered.snapshot.summary.suspicion).toBe(1);

    const entered = (await bridge.callRaw('run.enterRoom', {})) as { summary: { phase: string } };
    expect(entered.summary.phase).toBe('fight');

    // Fight Room 1 to completion over the live dev bridge!
    let phase = 'fight';
    for (let turn = 0; turn < 15 && phase === 'fight'; turn += 1) {
      await bridge.callRaw('run.roll', {});
      await bridge.callRaw('run.setTrays', { parryIndices: [] });
      const confirmed = (await bridge.callRaw('run.confirm', {})) as {
        snapshot: { summary: { phase: string; roomsCleared: number } };
      };
      phase = confirmed.snapshot.summary.phase;
    }

    expect(['rune_pick', 'floor_mode', 'shatter']).toContain(phase);
    if (phase === 'rune_pick') {
      const afterRune = (await bridge.callRaw('run.pickRune', {
        runeId: 'rune_warrior_whetstone',
      })) as { summary: { phase: string; edgeRuneId: string | null } };
      expect(afterRune.summary.phase).toBe('floor_map');
      expect(afterRune.summary.edgeRuneId).toBe('rune_warrior_whetstone');
    }

    const finalSnap = (await bridge.callRaw('run.state', {})) as { summary: { floor: number } };
    expect(finalSnap.summary.floor).toBe(1);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
