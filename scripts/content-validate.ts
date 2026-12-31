#!/usr/bin/env node
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';

const registry = createDefaultToolRegistry();
const ctx = createDefaultToolContext();
const result = await registry.invoke('content.validate', {}, ctx);
process.stdout.write(JSON.stringify(result, null, 2) + '\n');
if (!result.ok) {
  process.exit(1);
}
const data = result.data as { valid: boolean };
if (!data.valid) {
  process.exit(1);
}
