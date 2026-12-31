#!/usr/bin/env node
// CI entry point for the playtime gate. Skips (exit 0) until tools/qa/playtime.config.json names an adapter.
// Usage: node tools/qa/playtimeGate.ts [--adapter <id|module>]
import { createDefaultToolContext, createDefaultToolRegistry } from '../core/index.ts';

const idx = process.argv.indexOf('--adapter');
const adapter = idx >= 0 ? process.argv[idx + 1] : undefined;
const registry = createDefaultToolRegistry();
const result = await registry.invoke(
  'qa.playtime',
  { ...(adapter ? { adapter } : {}), failOnGate: true, dryRun: true },
  createDefaultToolContext(),
);
process.stdout.write(JSON.stringify(result, null, 2) + '\n');
if (!result.ok) process.exit(1);
if (result.data && (result.data as { skipped: boolean }).skipped) console.error('qa.playtime: skipped (no game adapter yet)');
