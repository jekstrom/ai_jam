#!/usr/bin/env node
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';

const checkOnly = process.argv.includes('--check');
const registry = createDefaultToolRegistry();
const ctx = createDefaultToolContext();
const result = await registry.invoke('schema.export', { dryRun: checkOnly }, ctx);
process.stdout.write(JSON.stringify(result, null, 2) + '\n');
if (!result.ok) {
  process.exit(1);
}
const data = result.data as { inSync: boolean };
if (checkOnly && !data.inSync) {
  process.stderr.write('Schema drift detected. Run "npm run schemas:export" and commit the updated files.\n');
  process.exit(1);
}
