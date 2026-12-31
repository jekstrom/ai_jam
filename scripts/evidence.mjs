#!/usr/bin/env node
// Saves a timestamped screenshot of the built app into evidence/YYYY-MM-DD/ and appends a line to docs/DEVLOG.md.
// Usage: npm run evidence [-- "what changed"]
// Uses headless Chrome through playwright-core (set CHROME_PATH to override the browser location).
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const root = resolve(new URL('..', import.meta.url).pathname);
const note = process.argv.slice(2).join(' ').trim() || '(describe the change)';
const port = 4179;

execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });
const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], { cwd: root, stdio: 'ignore' });

async function waitForServer(url) {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('preview server did not start');
}

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existsSync(p)) return p;
  }
  return undefined;
}

const pad = (n) => String(n).padStart(2, '0');
try {
  const url = `http://localhost:${port}/`;
  await waitForServer(url);
  const browser = await chromium.launch({ executablePath: findChrome(), headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url);
  await page.waitForTimeout(1500);
  const now = new Date();
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const dir = join(root, 'evidence', day);
  mkdirSync(dir, { recursive: true });
  const rel = `evidence/${day}/${time}.png`;
  await page.screenshot({ path: join(root, rel) });
  await browser.close();

  let commit = 'uncommitted';
  try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(); } catch { /* no git */ }
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const devlog = join(root, 'docs', 'DEVLOG.md');
  if (!existsSync(devlog)) appendFileSync(devlog, '# Devlog\n\n');
  const existing = readFileSync(devlog, 'utf8');
  appendFileSync(devlog, `${existing.endsWith('\n') ? '' : '\n'}- ${day} ${pad(now.getHours())}:${pad(now.getMinutes())} (${tz}) — ${note} — commit \`${commit}\` — ![](../${rel})\n`);
  console.log(`Screenshot: ${rel}`);
  if (errors.length) { console.error('Page errors:\n' + errors.join('\n')); process.exitCode = 1; }
} finally {
  server.kill();
}
