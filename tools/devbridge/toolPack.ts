/**
 * Registers the dev-loop (dev bridge) operations in the Phase A tool registry,
 * so `npm run tool -- <op>` and the MCP server expose them.
 *
 * Each registry tool forwards to the running Vite dev server over the dev bridge
 * WebSocket (start it with `npm run dev`, and keep the game page open).
 * The dev server URL comes from input.devUrl, then $DEVLOOP_URL, then
 * http://localhost:5173.
 *
 * Follows docs/TOOLING.md: strict input schemas, declared error codes,
 * sideEffect, dryRun support on every write tool, idempotency notes.
 */
import { z } from 'zod';
import { join } from 'node:path';
import { defineTool, registerToolPack, ToolExecutionError, type ToolRegistry } from '../core/index.ts';
import type { ToolErrorCode } from '../../src/content/schemas.ts';
import { DEVLOOP_OPERATIONS, type DevloopOperation } from '../../src/devloop/operations.ts';
import type { ErrorCode } from '../../src/devloop/errors.ts';
import { BridgeCallError, DevBridgeClient } from './client.ts';

const DevUrl = z.string().url().optional().describe('Dev server origin, e.g. http://localhost:5173. Defaults to $DEVLOOP_URL or http://localhost:5173.');

const WRITE_OPS = new Set([
  'tunables.set',
  'tunables.reset',
  'tunables.write',
  'debug.jump',
  'sim.pause',
  'sim.resume',
  'sim.step',
  'sim.run',
  'capture.screenshot',
  'capture.recordStart',
  'capture.recordStop',
  'flow.transition',
  'input.inject',
  'telemetry.flush',
  'telemetry.setEnabled',
  'audio.setVolume',
  'accessibility.set',
  'perf_guard.set',
  'dice.hullBudget',
  'fight.roll',
  'fight.reroll',
  'fight.setTray',
  'fight.confirm',
  'slice.pickHost',
  'slice.restart',
  'slice.save',
  'slice.load',
  'run.start',
  'run.pickHost',
  'run.whisper',
  'run.enterRoom',
  'run.roll',
  'run.reroll',
  'run.setTrays',
  'run.confirm',
  'run.pickRune',
  'run.pickReward',
  'run.chooseShrine',
  'run.pickFloorHost',
  'run.advanceFloor',
]);

const IDEMPOTENT = new Set(['bridge.status', 'ops.list', 'state.snapshot', 'tunables.list', 'tunables.set', 'tunables.reset', 'tunables.write', 'sim.pause', 'sim.resume', 'logs.recent', 'flow.status', 'input.bindings', 'audio.status', 'assets.status', 'audio.setVolume', 'accessibility.get', 'accessibility.set', 'saves.list', 'telemetry.live', 'telemetry.recent', 'telemetry.setEnabled', 'dice.spikeStats', 'dice.hullBudget', 'perf_guard.status', 'perf_guard.set', 'fight.state', 'fight.setTray', 'slice.save', 'slice.load', 'slice.saves', 'run.state', 'run.setTrays']);

const ERROR_MAP: Record<ErrorCode, ToolErrorCode> = {
  INVALID_INPUT: 'INVALID_INPUT',
  UNKNOWN_OPERATION: 'TOOL_NOT_FOUND',
  UNKNOWN_TUNABLE: 'NOT_FOUND',
  INVALID_TUNABLE_VALUE: 'VALIDATION_FAILED',
  UNKNOWN_SCENE: 'NOT_FOUND',
  UNKNOWN_PRESET: 'NOT_FOUND',
  INVALID_JUMP: 'INVALID_INPUT',
  NO_GAME_CONNECTED: 'IO_ERROR',
  GAME_DISCONNECTED: 'IO_ERROR',
  TIMEOUT: 'IO_ERROR',
  INVALID_PATH: 'INVALID_INPUT',
  WRITE_FAILED: 'IO_ERROR',
  NOT_DEV: 'IO_ERROR',
  INTERNAL: 'INTERNAL_ERROR',
};

function toExecutionError(err: unknown): ToolExecutionError {
  if (err instanceof BridgeCallError) {
    const code = ERROR_MAP[err.error.code as ErrorCode] ?? 'INTERNAL_ERROR';
    const details: Record<string, unknown> = { bridgeCode: err.error.code };
    if (err.error.details !== undefined) details.bridgeDetails = err.error.details;
    return new ToolExecutionError(code, err.error.message, { details });
  }
  if (err instanceof ToolExecutionError) return err;
  return new ToolExecutionError('IO_ERROR', err instanceof Error ? err.message : String(err));
}

function detailsRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  return { value };
}
void detailsRecord;

type AnyObjectSchema = z.ZodObject<z.ZodRawShape>;

function withCommonFields(schema: z.ZodType, write: boolean): z.ZodType {
  const base = schema as AnyObjectSchema;
  const extra: Record<string, z.ZodType> = { devUrl: DevUrl };
  if (write) extra.dryRun = z.boolean().default(false).describe('Validate and report what would happen without changing anything.');
  return base.extend(extra);
}

async function withBridge<T>(devUrl: string | undefined, fn: (c: DevBridgeClient) => Promise<T>): Promise<T> {
  let client: DevBridgeClient;
  try {
    client = await DevBridgeClient.connect({ url: devUrl ?? process.env.DEVLOOP_URL ?? 'http://localhost:5173' });
  } catch (err) {
    throw toExecutionError(err instanceof Error && 'code' in err
      ? new BridgeCallError({ code: (err as { code: ErrorCode }).code, message: err.message })
      : err);
  }
  try {
    return await fn(client);
  } finally {
    client.close();
  }
}

/** Computes the dry-run result of a write operation without mutating anything. */
async function dryRunWrite(op: string, input: Record<string, unknown>, client: DevBridgeClient): Promise<unknown> {
  switch (op) {
    case 'tunables.set': {
      const list = await client.call('tunables.list');
      const values = { ...(input.values as Record<string, unknown>) };
      const byKey = new Map(list.tunables.map((t) => [t.key, t]));
      const problems: string[] = [];
      for (const [k, v] of Object.entries(values)) {
        const d = byKey.get(k);
        if (!d) { problems.push(`unknown tunable "${k}"`); continue; }
        if (d.kind === 'number' && (typeof v !== 'number' || v < (d.min ?? -Infinity) || v > (d.max ?? Infinity) || (d.integer && !Number.isInteger(v)))) problems.push(`invalid value for "${k}"`);
        if (d.kind === 'boolean' && typeof v !== 'boolean') problems.push(`invalid value for "${k}"`);
        if (d.kind === 'enum' && (typeof v !== 'string' || !(d.options ?? []).includes(v))) problems.push(`invalid value for "${k}"`);
      }
      if (problems.length) throw new BridgeCallError({ code: problems.some((p) => p.startsWith('unknown')) ? 'UNKNOWN_TUNABLE' : 'INVALID_TUNABLE_VALUE', message: 'Tunable patch rejected; no values changed', details: problems });
      const current = Object.fromEntries(list.tunables.map((t) => [t.key, t.value]));
      const changed = Object.keys(values).filter((k) => current[k] !== values[k]);
      return { changed, values: { ...current, ...values } };
    }
    case 'tunables.reset': {
      const list = await client.call('tunables.list');
      const keys = input.keys as string[] | undefined;
      for (const k of keys ?? []) if (!list.tunables.some((t) => t.key === k)) throw new BridgeCallError({ code: 'UNKNOWN_TUNABLE', message: `Unknown tunable "${k}"` });
      const values = Object.fromEntries(list.tunables.map((t) => [t.key, !keys || keys.includes(t.key) ? t.default : t.value]));
      return { values };
    }
    case 'tunables.write': {
      const status = await client.call('bridge.status');
      let values = input.values as Record<string, unknown> | undefined;
      if (!values) values = (await client.call('state.snapshot')).tunables;
      const list = await client.call('tunables.list').catch(() => null);
      if (list) {
        for (const k of Object.keys(values)) if (!list.tunables.some((t) => t.key === k)) throw new BridgeCallError({ code: 'UNKNOWN_TUNABLE', message: `Unknown tunable "${k}"` });
      }
      return { path: status.tunablesFile, written: values, bytes: 0 };
    }
    case 'debug.jump': {
      const snap = await client.call('state.snapshot');
      return { jump: { scene: (input.scene as string) ?? 'test', seed: typeof input.seed === 'number' ? input.seed : null, preset: (input.preset as string) ?? null, source: 'bridge' }, scene: snap.scene };
    }
    case 'sim.pause':
    case 'sim.resume': {
      const snap = await client.call('state.snapshot');
      return { ...snap.sim, mode: op === 'sim.pause' ? 'paused' : 'running' };
    }
    case 'sim.step': {
      const snap = await client.call('state.snapshot');
      return { ...snap.sim, mode: 'paused', stepped: [] };
    }
    case 'sim.run': {
      const snap = await client.call('state.snapshot');
      return { ...snap.sim, ran: 0, elapsedMs: 0, bounces: 0 };
    }
    case 'capture.screenshot': {
      const status = await client.call('bridge.status');
      await client.call('state.snapshot');
      const rel = (input.path as string) ?? `captures/screenshots/${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
      return { path: rel, absolutePath: join(status.root, rel), width: 0, height: 0, bytes: 0, target: (input.target as 'canvas' | 'page') ?? 'canvas' };
    }
    case 'capture.recordStart': {
      await client.call('state.snapshot');
      return { recording: true, alreadyRecording: false };
    }
    case 'capture.recordStop': {
      const status = await client.call('bridge.status');
      await client.call('state.snapshot');
      const rel = (input.path as string) ?? `captures/recordings/${new Date().toISOString().replace(/[:.]/g, '-')}.webm`;
      return { path: rel, absolutePath: join(status.root, rel), bytes: 0, seconds: 0, mimeType: 'video/webm' };
    }
    case 'flow.transition': {
      const snap = await client.call('flow.status');
      return { ...snap, pending: input.to };
    }
    case 'input.inject': {
      const pressed = typeof input.pressed === 'boolean' ? input.pressed : true;
      const value = typeof input.value === 'number' ? input.value : (pressed ? 1 : 0);
      const durationTicks = typeof input.durationTicks === 'number' ? input.durationTicks : 0;
      return { action: input.action, pressed, value, durationTicks };
    }
    case 'audio.setVolume': {
      const snap = await client.call('audio.status');
      return snap;
    }
    case 'telemetry.flush':
    case 'telemetry.setEnabled':
      // A dry run changes nothing and reports the current telemetry state.
      return client.callRaw('telemetry.live', {});
    case 'accessibility.set': {
      const cur = await client.call('accessibility.get');
      return { ...cur, ...input };
    }
    case 'perf_guard.set': {
      const cur = (await client.callRaw('perf_guard.status', {})) as Record<string, unknown>;
      return cur;
    }
    case 'dice.hullBudget': {
      return client.callRaw('dice.hullBudget', {});
    }
    case 'fight.roll':
    case 'fight.reroll':
    case 'fight.setTray': {
      const snap = (await client.callRaw('fight.state', {})) as {
        sliceState: string;
        fight: Record<string, unknown> | null;
      };
      if (!snap.fight) {
        throw new BridgeCallError({ code: 'INVALID_INPUT', message: `No active fight for dry-run of ${op}` });
      }
      return { sliceState: snap.sliceState, state: snap.fight };
    }
    case 'fight.confirm': {
      const snap = (await client.callRaw('fight.state', {})) as {
        sliceState: string;
        fight: Record<string, unknown> | null;
        lastResolution: Record<string, unknown> | null;
      };
      if (!snap.fight || !snap.lastResolution) {
        throw new BridgeCallError({ code: 'INVALID_INPUT', message: 'No active fight resolution available for dry-run of fight.confirm' });
      }
      return { sliceState: snap.sliceState, state: snap.fight, resolution: snap.lastResolution };
    }
    case 'slice.pickHost': {
      const snap = (await client.callRaw('fight.state', {})) as {
        sliceState: string;
        seed: number;
        fight: Record<string, unknown> | null;
      };
      if (!snap.fight) {
        throw new BridgeCallError({ code: 'INVALID_INPUT', message: 'Dry-run slice.pickHost: no fight state initialized' });
      }
      return { sliceState: 'fight', seed: snap.seed, state: snap.fight };
    }
    case 'slice.restart': {
      const snap = (await client.callRaw('fight.state', {})) as {
        seed: number;
        hosts: unknown[];
      };
      const nextSeed = typeof input.seed === 'number' ? Math.trunc(input.seed) : snap.seed + 1;
      return { sliceState: 'host_pick', seed: nextSeed, hosts: snap.hosts };
    }
    case 'slice.save':
    case 'slice.load': {
      const snap = (await client.callRaw('fight.state', {})) as {
        seed: number;
        sliceState: string;
        tick: number;
      };
      const slotId = typeof input.slotId === 'string' && input.slotId.length > 0 ? input.slotId : 'slot-1';
      const label = typeof input.label === 'string' ? input.label : `Seed ${snap.seed} (${snap.sliceState})`;
      return {
        slotId,
        meta: {
          slotId,
          version: 1,
          savedAt: new Date().toISOString(),
          label,
          playtimeSeconds: 0,
        },
        snapshot: snap,
      };
    }
    case 'run.start':
    case 'run.pickHost':
    case 'run.enterRoom':
    case 'run.roll':
    case 'run.reroll':
    case 'run.setTrays':
    case 'run.pickRune':
    case 'run.pickReward':
    case 'run.chooseShrine':
    case 'run.pickFloorHost': {
      return client.callRaw('run.state', {});
    }
    case 'run.whisper': {
      const snap = (await client.callRaw('run.state', {})) as Record<string, unknown>;
      return { applied: false, snapshot: snap };
    }
    case 'run.confirm': {
      const snap = (await client.callRaw('run.state', {})) as {
        lastResolution: Record<string, unknown> | null;
      };
      if (!snap.lastResolution) {
        throw new BridgeCallError({ code: 'INVALID_INPUT', message: 'No active floor-run resolution available for dry-run of run.confirm' });
      }
      return { resolution: snap.lastResolution, snapshot: snap };
    }
    case 'run.advanceFloor': {
      const snap = (await client.callRaw('run.state', {})) as {
        state: { floor: number; guardId: string };
      };
      return {
        guardForge: {
          forged: false,
          floor: snap.state.floor + 1,
          previousGuard: snap.state.guardId,
          nextGuard: snap.state.guardId,
          band: null,
          steelRepair: 0,
        },
        snapshot: snap,
      };
    }
    default:
      throw new ToolExecutionError('INTERNAL_ERROR', `No dry-run implementation for ${op}`);
  }
}

export function registerDevloopTools(registry: ToolRegistry): void {
  for (const op of DEVLOOP_OPERATIONS as readonly DevloopOperation[]) {
    const write = WRITE_OPS.has(op.name);
    const idempotent = IDEMPOTENT.has(op.name);
    registry.register(
      defineTool({
        name: op.name,
        description: `${op.description} (Dev bridge; needs "npm run dev" and an open game page.)`,
        inputSchema: withCommonFields(op.input, write),
        outputSchema: op.output,
        errorCodes: ['INVALID_INPUT', 'INVALID_OUTPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR', 'INTERNAL_ERROR'],
        sideEffect: write ? 'write' : 'read',
        supportsDryRun: write,
        idempotency: idempotent ? 'idempotent' : 'non-idempotent',
        idempotencyNotes: idempotent
          ? 'Repeating the call with the same input leaves the same state.'
          : 'Each call advances or changes the running game (steps, ticks, jumps by string seed, or a new timestamped screenshot).',
        ...(op.name === 'debug.jump' ? { deterministicSeedField: 'seed' } : {}),
        handler: async (raw: unknown) => {
          const { devUrl, dryRun, ...input } = (raw ?? {}) as Record<string, unknown> & { devUrl?: string; dryRun?: boolean };
          try {
            return await withBridge(devUrl, async (client) => {
              if (write && dryRun) return dryRunWrite(op.name, input, client);
              return client.callRaw(op.name, input);
            });
          } catch (err) {
            throw toExecutionError(err);
          }
        },
      }),
    );
  }
}

registerToolPack(registerDevloopTools);
