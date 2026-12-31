#!/usr/bin/env node
/**
 * Dev bridge CLI. Every command prints JSON on stdout; errors print
 * { ok: false, error: { code, message, details? } } and exit non-zero.
 *
 *   npm run bridge -- list
 *   npm run bridge -- status
 *   npm run bridge -- call state.snapshot
 *   npm run bridge -- call tunables.set '{"values":{"scene.speed":300}}'
 *   npm run bridge -- call sim.run '{"ticks":600}'
 *   npm run bridge -- call capture.screenshot '{"path":"captures/screenshots/a.png"}'
 *
 * Options: --url <dev server origin> (default http://localhost:5173 or $DEVLOOP_URL)
 */
import { DevBridgeClient, BridgeCallError } from './client.ts';
import { describeOperations } from '../../src/devloop/operations.ts';
import { toToolError } from '../../src/devloop/errors.ts';

const argv = process.argv.slice(2);
let url = process.env.DEVLOOP_URL ?? 'http://localhost:5173';
const urlIdx = argv.indexOf('--url');
if (urlIdx >= 0) {
  url = argv[urlIdx + 1] ?? url;
  argv.splice(urlIdx, 2);
}
const [cmd, ...rest] = argv;

function out(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

function fail(err: unknown): never {
  const error = err instanceof BridgeCallError ? err.error : toToolError(err);
  out({ ok: false, error });
  process.exit(1);
}

async function main(): Promise<void> {
  if (!cmd || cmd === 'help' || cmd === '--help') {
    out({
      ok: true,
      usage: ['list', 'status', 'call <operation> [json-input]'],
      operations: describeOperations().map((o) => ({ name: o.name, target: o.target, description: o.description })),
    });
    return;
  }
  if (cmd === 'list') {
    out({ ok: true, operations: describeOperations() });
    return;
  }
  const client = await DevBridgeClient.connect({ url });
  try {
    if (cmd === 'status') {
      out({ ok: true, output: await client.call('bridge.status') });
      return;
    }
    if (cmd === 'call') {
      const [op, jsonInput] = rest;
      if (!op) throw new BridgeCallError({ code: 'INVALID_INPUT', message: 'Usage: call <operation> [json-input]' });
      let input: unknown = {};
      if (jsonInput !== undefined) {
        try { input = JSON.parse(jsonInput); } catch { throw new BridgeCallError({ code: 'INVALID_INPUT', message: 'Input is not valid JSON' }); }
      }
      out({ ok: true, op, output: await client.callRaw(op, input) });
      return;
    }
    throw new BridgeCallError({ code: 'INVALID_INPUT', message: `Unknown command "${cmd}". Use list, status or call.` });
  } finally {
    client.close();
  }
}

main().catch(fail);
