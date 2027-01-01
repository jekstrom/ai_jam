#!/usr/bin/env node
/**
 * Repeatable multi-browser Playwright benchmark (Chromium, Firefox, WebKit) for:
 * - 2,000-body Rapier optimization ablation (baseline -> simpleHulls -> tunedSolver -> fastSleep -> burstSpawn)
 * - Tier 1 Rapier scaling at 300, 500, 1,000, 2,000, and 3,000 bodies
 * - Main-thread transferable receive + unpack cost per frame at 2,000 bodies
 * - Tier 2 zero-allocation granular heightfield at 10k, 50k, and 150k dice
 *
 * Usage: npm run bench:dice
 * Writes JSON results to docs/dice-bench-results.json.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { cpus, platform, arch } from 'node:os';
import { resolve } from 'node:path';
import { chromium, firefox, webkit } from 'playwright-core';
import { createServer } from 'vite';

const root = resolve(import.meta.dirname, '..');
const outPath = resolve(root, 'docs/dice-bench-results.json');

function findChrome() {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv === 'playwright') return chromium.executablePath();
  if (fromEnv) return fromEnv;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existsSync(p)) return p;
  }
  return chromium.executablePath();
}

async function runBrowserSuite(name, launcher, launchOpts, base, fullSuite) {
  let browser;
  try {
    browser = await launcher.launch(launchOpts);
  } catch (err) {
    console.warn(`[bench] skipping ${name}: ${err instanceof Error ? err.message : String(err)}`);
    return { available: false, error: err instanceof Error ? err.message : String(err) };
  }

  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));

    await page.goto(`${base}/?spike=dicebench&tune=0&fresh=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__diceBench && window.__diceBench.ready), { timeout: 45000 });

    const out = {
      available: true,
      browserVersion: browser.version(),
    };

    if (fullSuite) {
      console.log(`[${name}] Running 2,000-body optimization ablation (worker)...`);
      out.ablation2000 = await page.evaluate(() => window.__diceBench.runOptimizationAblation(2000, 240, 2027));

      console.log(`[${name}] Running optimized Tier 1 scaling (worker: 300, 500, 1k, 2k, 3k)...`);
      out.tier1Worker = await page.evaluate(() =>
        window.__diceBench.runBenchmark([300, 500, 1000, 2000, 3000], 'worker', 240, 2027),
      );

      console.log(`[${name}] Running optimized Tier 1 scaling (main: 300, 500, 1k, 2k, 3k)...`);
      out.tier1Main = await page.evaluate(() =>
        window.__diceBench.runBenchmark([300, 500, 1000, 2000, 3000], 'main', 240, 2027),
      );

      console.log(`[${name}] Measuring main-thread receive + unpack at 2,000 bodies...`);
      out.mainThreadReceive2000 = await page.evaluate(() =>
        window.__diceBench.measureMainThreadReceive(2000, 30, 2027),
      );

      console.log(`[${name}] Running Tier 2 granular benchmark (10k, 50k, 150k)...`);
      out.tier2Granular = await page.evaluate(() =>
        window.__diceBench.runTier2Benchmark([10000, 50000, 150000], 60, 2027),
      );
    } else {
      console.log(`[${name}] Running optimized Tier 1 scaling (worker: 500, 1k, 2k, 3k)...`);
      out.tier1Worker = await page.evaluate(() =>
        window.__diceBench.runBenchmark([500, 1000, 2000, 3000], 'worker', 240, 2027),
      );

      console.log(`[${name}] Measuring main-thread receive + unpack at 2,000 bodies...`);
      out.mainThreadReceive2000 = await page.evaluate(() =>
        window.__diceBench.measureMainThreadReceive(2000, 30, 2027),
      );
    }

    if (errors.length > 0) {
      throw new Error(`Page errors in ${name}: ${errors.join('; ')}`);
    }
    return out;
  } finally {
    await browser.close();
  }
}

async function main() {
  const server = await createServer({
    root,
    configFile: resolve(root, 'vite.config.ts'),
    mode: 'development',
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, strictPort: false },
  });
  await server.listen();
  const addr = server.httpServer.address();
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const chromiumRes = await runBrowserSuite(
      'chromium',
      chromium,
      { executablePath: findChrome(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] },
      base,
      true,
    );
    const firefoxRes = await runBrowserSuite('firefox', firefox, { headless: true }, base, false);
    const webkitRes = await runBrowserSuite('webkit', webkit, { headless: true }, base, false);

    const cpuList = cpus();
    const payload = {
      schemaVersion: 2,
      measuredAt: new Date().toISOString(),
      environment: {
        platform: platform(),
        arch: arch(),
        cpuModel: cpuList[0]?.model ?? 'unknown',
        cpuCores: cpuList.length,
        node: process.version,
      },
      browsers: {
        chromium: chromiumRes,
        firefox: firefoxRes,
        webkit: webkitRes,
      },
    };

    writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n');
    console.log(`\nWrote multi-browser benchmark results to ${outPath}`);

    if (chromiumRes.ablation2000) {
      console.log('\n=== Chromium 2,000-Body Optimization Ablation (Worker) ===');
      console.table(chromiumRes.ablation2000.map((r) => ({
        stage: r.label,
        meanMs: r.meanStepMs,
        p95Ms: r.p95StepMs,
        maxMs: r.maxStepMs,
        sleep1s: r.sleepRatioAt1s,
        sleep2s: r.sleepRatioAt2s,
        sleep4s: r.sleepRatioAtEnd,
        settleS: r.settleTimeSeconds,
      })));
    }
    for (const [bName, bData] of Object.entries(payload.browsers)) {
      if (!bData.available) continue;
      console.log(`\n=== ${bName.toUpperCase()} Optimized Worker Scaling ===`);
      console.table(bData.tier1Worker.map((r) => ({
        bodies: r.bodyCount,
        meanMs: r.meanStepMs,
        p95Ms: r.p95StepMs,
        maxMs: r.maxStepMs,
        sleep2s: r.sleepRatioAt2s,
        sleep4s: r.sleepRatioAtEnd,
        settleS: r.settleTimeSeconds,
      })));
      console.log(`[${bName}] Main-thread receive+unpack (2k):`, bData.mainThreadReceive2000);
    }
    if (chromiumRes.tier2Granular) {
      console.log('\n=== Chromium Tier 2 Granular Heightfield ===');
      console.table(chromiumRes.tier2Granular);
    }
  } finally {
    await server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
