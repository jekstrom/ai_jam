#!/usr/bin/env node
// Measures JS allocations per dice simulation frame with V8's sampling heap profiler.
// Usage: node scripts/bench-dice-alloc.mjs [full|quick] [bodies] [seed]
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const child = spawnSync(
  process.execPath,
  ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', resolve(root, 'scripts/dice-alloc-probe.ts'), ...process.argv.slice(2)],
  { encoding: 'utf8', timeout: 120000 },
);
if (child.status !== 0) {
  process.stderr.write(child.stderr || String(child.error ?? 'allocation probe failed'));
  process.exitCode = 1;
} else {
  process.stdout.write(child.stdout);
}
