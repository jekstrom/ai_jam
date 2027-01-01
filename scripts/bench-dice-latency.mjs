#!/usr/bin/env node
// Per-phase latency and capacity benchmark for the dice physics worker.
// Usage: node scripts/bench-dice-latency.mjs
import { existsSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { resolve } from 'node:path';
import { chromium, firefox, webkit } from 'playwright-core';
import { createServer } from 'vite';

const root = resolve(import.meta.dirname, '..');
const budget = 1000 / 60;

function findChrome() {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv === 'playwright') return chromium.executablePath();
  if (fromEnv) return fromEnv;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existsSync(p)) return p;
  }
  return chromium.executablePath();
}


const server = await createServer({
  root,
  configFile: resolve(root, 'vite.config.ts'),
  mode: 'development',
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, strictPort: false },
});

const browsers = {};
try {
  await server.listen();
  const base = 'http://127.0.0.1:' + String(server.httpServer.address().port);
  const launches = [
    ['chromium', chromium, { executablePath: findChrome(), headless: true, args: ['--no-sandbox', '--disable-default-apps', '--disable-dev-shm-usage'] }],
    ['firefox', firefox, { headless: true }],
    ['webkit', webkit, { headless: true }],
  ];
  for (const [name, launcher, options] of launches) {
    const browser = await launcher.launch(options);
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto(base + '/?spike=dicebench&tune=0&fresh=1', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => Boolean(window.__diceBench && window.__diceBench.ready), { timeout: 45000 });
      const run = async (count, fixed = true) => {
        const result = await page.evaluate(([n, f]) => window.__diceBench.runLatencyDiagnostics(n, f, 2027), [count, fixed]);
        console.log(name, count, result.label, JSON.stringify(result.simulation), 'full', JSON.stringify(result.fullTickIncludingSpawn));
        return result;
      };
      const coldStart = await run(2000, true);
      const previous = await run(2000, false);
      const optimized = await run(2000, true);
      const capacity = [];
      const compact = (r) => ({
        bodyCount: r.bodyCount,
        simulation: r.simulation,
        fullTickIncludingSpawn: r.fullTickIncludingSpawn,
        ticksOverBudget: r.ticksOverBudget,
      });
      capacity.push(compact(optimized));

      // Search in 250-body increments between measured endpoints, up to the 3,000-body cap.
      const passes = (r) => r.simulation.p95 <= budget;
      let low;
      let high;
      if (passes(optimized)) {
        low = 2000;
        high = null;
        for (const n of [2500, 3000]) {
          const r = await run(n, true);
          capacity.push(compact(r));
          if (passes(r)) low = n;
          else { high = n; break; }
        }
      } else {
        high = 2000;
        low = 0;
        for (const n of [1750, 1500, 1250, 1000, 750, 500, 250]) {
          const r = await run(n, true);
          capacity.push(compact(r));
          if (passes(r)) { low = n; break; }
          high = n;
        }
      }
      while (high !== null && low > 0 && high - low > 250) {
        const mid = low + Math.ceil((high - low) / 500) * 250;
        const r = await run(mid, true);
        capacity.push(compact(r));
        if (passes(r)) low = mid;
        else high = mid;
      }
      if (errors.length) throw new Error(name + ': ' + errors.join('; '));
      browsers[name] = {
        browserVersion: browser.version(),
        coldStart: compact(coldStart),
        previous,
        optimized,
        capacity: capacity.sort((a, b) => a.bodyCount - b.bodyCount),
        maxPassingBodyCount: low || null,
        nextFailingBodyCount: high,
      };
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}

writeFileSync(resolve(root, 'docs/dice-latency-results.json'), JSON.stringify({
  measuredAt: new Date().toISOString(),
  cpu: cpus()[0]?.model,
  loadAverage: loadavg(),
  budgetMs: budget,
  browsers,
}, null, 2) + '\n');
console.log('Wrote docs/dice-latency-results.json');
