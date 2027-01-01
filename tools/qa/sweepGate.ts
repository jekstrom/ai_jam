#!/usr/bin/env node
// Entry point for CI (fast fixed-seed) and nightly (large) balance sweeps.
// Reads tools/qa/sweep.config.json and exits non-zero when any run is flagged.
// Usage: node tools/qa/sweepGate.ts [--profile ci|nightly] [--adapter <id|module>] [--count <n>] [--dry-run]
import { createDefaultToolContext, createDefaultToolRegistry } from '../core/index.ts';

const args = process.argv.slice(2);
const getArg = (flag: string): string | undefined => {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
};

const profileRaw = getArg('--profile') ?? 'ci';
const profile = profileRaw === 'nightly' ? 'nightly' : 'ci';
const adapter = getArg('--adapter');
const countRaw = getArg('--count');
const dryRun = args.includes('--dry-run');

const input: Record<string, unknown> = {
  profile,
  failOnFlags: true,
  dryRun,
  ...(adapter ? { adapter } : {}),
  ...(countRaw ? { seeds: { start: 1, count: Number(countRaw) } } : {}),
};

const registry = createDefaultToolRegistry();
const result = await registry.invoke('qa.sweep', input, createDefaultToolContext());
process.stdout.write(JSON.stringify(result, null, 2) + '\n');
if (!result.ok) process.exit(1);
if (result.data && (result.data as { skipped?: boolean }).skipped) {
  console.error('qa.sweep: skipped (no game adapter configured)');
}
