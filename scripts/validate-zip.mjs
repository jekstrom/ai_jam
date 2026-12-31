#!/usr/bin/env node
// Usage: npm run validate-zip -- <file.zip> [--no-index]
import { validateZip, formatResult } from './zip-validate.mjs';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
  console.error('Usage: npm run validate-zip -- <file.zip> [--no-index]');
  process.exit(2);
}
const r = validateZip(file, { requireIndex: !args.includes('--no-index') });
console.log(formatResult(r));
process.exit(r.ok ? 0 : 1);
