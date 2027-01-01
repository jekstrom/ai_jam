/**
 * End-to-end tests for anonymous telemetry:
 * - scene flow records scene_enter and scene_exit automatically
 * - the Settings toggle turns telemetry off and back on
 * - ?telemetry=0 turns telemetry off
 * - a thrown error becomes one deduplicated error event
 * - dev builds never send telemetry to the network
 * All outgoing requests are recorded; none may reach a telemetry host.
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

interface LiveStatus { collecting: boolean; networkAllowed: boolean; reason: string | null; recorded: number }
interface RecentEvents { events: { name: string; props: Record<string, unknown> }[]; total: number }

let server: ViteDevServer;
let base: string;
let browser: Browser;
let page: Page;
let bridge: DevBridgeClient;
const telemetryRequests: string[] = [];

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

async function open(path: string): Promise<void> {
  await page.goto(base + path);
  await waitForCurrentPage();
  await page.waitForSelector('[data-testid="title-screen"]');
}

async function live(): Promise<LiveStatus> {
  return (await bridge.callRaw('telemetry.live', {})) as LiveStatus;
}

async function events(name?: string): Promise<RecentEvents> {
  await bridge.callRaw('telemetry.flush', {});
  return (await bridge.callRaw('telemetry.recent', name ? { name } : {})) as RecentEvents;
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
  browser = await chromium.launch({ executablePath: findChrome(), headless: true, args: ['--no-sandbox'] });
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('request', (req) => {
    const url = req.url();
    if (/posthog|telemetry/i.test(url) && !url.startsWith(base)) telemetryRequests.push(url);
  });
  bridge = await DevBridgeClient.connect({ url: base });
});

afterAll(async () => {
  try {
    bridge?.close();
    await browser?.close();
  } finally {
    await server?.close();
  }
});

describe('telemetry e2e', () => {
  it('records scene changes and session start, and dev builds send nothing', async () => {
    await open('/?fresh=1');
    const status = await live();
    expect(status.collecting).toBe(true);
    expect(status.networkAllowed).toBe(false);
    expect(status.reason).toBe('dev_build');
    await page.click('[data-testid="btn-start"]');
    await expect.poll(async () => ((await bridge.callRaw('flow.status', {})) as { current: string }).current).toBe('game');
    const all = await events();
    const names = all.events.map((e) => e.name);
    expect(names).toContain('session_start');
    expect(names).toContain('run_start');
    const enters = all.events.filter((e) => e.name === 'scene_enter').map((e) => e.props.scene);
    expect(enters).toContain('game');
    expect(all.events.some((e) => e.name === 'scene_exit' && e.props.scene === 'title')).toBe(true);
    expect(telemetryRequests).toEqual([]);
  });

  it('the Settings toggle disables telemetry and turning it back on resumes recording', async () => {
    await open('/?fresh=1');
    await page.click('[data-testid="btn-settings"]');
    await page.waitForSelector('[data-testid="toggle-telemetry"]');
    expect(await page.isChecked('[data-testid="toggle-telemetry"]')).toBe(true);
    await page.click('[data-testid="toggle-telemetry"]');
    await expect.poll(async () => (await live()).collecting).toBe(false);
    expect((await live()).reason).toBe('player_opt_out');
    await page.click('[data-testid="btn-settings-back"]');
    await page.waitForSelector('[data-testid="title-screen"]');
    const before = (await events()).total;
    await page.click('[data-testid="btn-start"]');
    await expect.poll(async () => ((await bridge.callRaw('flow.status', {})) as { current: string }).current).toBe('game');
    expect((await events()).total).toBe(before);

    // Reload keeps the saved choice, then turning it back on resumes recording.
    await open('/?fresh=1');
    expect((await live()).collecting).toBe(false);
    await page.click('[data-testid="btn-settings"]');
    await page.waitForSelector('[data-testid="toggle-telemetry"]');
    expect(await page.isChecked('[data-testid="toggle-telemetry"]')).toBe(false);
    await page.click('[data-testid="toggle-telemetry"]');
    await expect.poll(async () => (await live()).collecting).toBe(true);
    await page.click('[data-testid="btn-settings-back"]');
    await page.click('[data-testid="btn-start"]');
    await expect.poll(async () => (await events('run_start')).total).toBeGreaterThan(0);
    expect(telemetryRequests).toEqual([]);
  });

  it('?telemetry=0 turns telemetry off', async () => {
    await open('/?fresh=1&telemetry=0');
    const status = await live();
    expect(status.collecting).toBe(false);
    expect(status.reason).toBe('url_param');
    await page.click('[data-testid="btn-start"]');
    expect((await events()).total).toBe(0);
  });

  it('a thrown error becomes one deduplicated error event', async () => {
    await open('/?fresh=1');
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => {
        setTimeout(() => {
          throw new Error('telemetry e2e test error at https://example.test/play?token=abc');
        }, 0);
      });
      await page.waitForTimeout(100);
    }
    await page.evaluate(() => {
      setTimeout(() => {
        void Promise.reject(new Error('telemetry e2e rejection'));
      }, 0);
    });
    await page.waitForTimeout(100);
    const errors = await events('error');
    expect(errors.total).toBe(2);
    const kinds = errors.events.map((e) => e.props.kind).sort();
    expect(kinds).toEqual(['uncaught', 'unhandledrejection']);
    for (const e of errors.events) {
      expect(String(e.props.message)).not.toContain('?');
      expect(String(e.props.stack ?? '')).not.toContain('token=abc');
    }
    expect(telemetryRequests).toEqual([]);
  });
});
