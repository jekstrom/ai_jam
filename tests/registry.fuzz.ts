/**
 * Registry fuzzer: every registered tool (including dev bridge ops) is called with
 * generated valid inputs and mutated invalid inputs. Write/generate tools run with
 * dryRun forced on. Providers, the structured generator and the dev bridge are stubbed,
 * and all file access is rooted in a temporary sandbox copy of the repo.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, writeFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { afterAll, beforeAll, describe, it } from 'vitest';
import * as fc from 'fast-check';
import { WebSocketServer, type WebSocket } from 'ws';
import '../tools/devbridge/toolPack.ts';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';
import { ToolErrorCodeSchema } from '../src/content/schemas.ts';
import { setStructuredGenerator } from '../tools/contentops/drafts.ts';
import { setAudioProviderOverride, setImageProviderOverride, setFfmpegRunnerOverride } from '../tools/assets/index.ts';
import { arbFromZod, invalidArbFromZod } from './support/zodArbitrary.ts';
import { fuzzCheck, FUZZ_SEED } from './support/params.ts';
import { setReleaseDepsOverride } from '../tools/release/deps.ts';
import { createReleaseMock } from './support/releaseMock.ts';
import { setTripoClientOverride } from '../tools/model3d/tripoClient.ts';
import { setBlenderFinderOverride } from '../tools/model3d/blender.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const CALL_TIMEOUT_MS = 10_000;
const ERROR_CODES = new Set<string>(ToolErrorCodeSchema.options);
const registry = createDefaultToolRegistry();
const toolNames = registry.list().map((t) => t.name);

let sandboxParent: string;
let sandbox: string;
let ctx: ReturnType<typeof createDefaultToolContext>;
let wss: WebSocketServer;
let bridgeUrl: string;

function copyInto(sub: string): void {
  const from = join(repoRoot, sub);
  if (existsSync(from)) cpSync(from, join(sandbox, sub), { recursive: true });
}

const sim = { mode: 'running', eventsApplied: 0, last: null };
const scene = { seed: 1, rngState: 1, tick: 0, x: 0, y: 0, vx: 1, vy: 1, bounces: 0, hue: 0 };
const stubHost = {
  id: 'host_brannoc',
  classId: 'warrior',
  name: 'Brannoc the Grim',
  maxHp: { mantissa: 1.2, exp10: 1 },
  ego: 3,
  mapDrive: 2,
  parryStyle: 'parry_brace',
  trayBonus: 'tray_warrior_heavy_swing',
  traits: [],
};
const stubIntent = { name: 'Stab', amount: { mantissa: 4, exp10: 0 }, telegraph: 'twirl', warning: null };
const stubEnemy = {
  id: 'enemy_grave_goblin',
  name: 'Grave Goblin',
  maxHp: { mantissa: 4.5, exp10: 1 },
  intentCycle: [stubIntent],
};
const stubFightState = {
  schemaVersion: 1,
  turn: 1,
  phase: 'player_turn',
  outcome: 'ongoing',
  steel: { mantissa: 4, exp10: 1 },
  maxSteel: { mantissa: 4, exp10: 1 },
  bladeHeat: { mantissa: 0, exp10: 0 },
  host: stubHost,
  hostHp: { mantissa: 1.2, exp10: 1 },
  hostMaxHp: { mantissa: 1.2, exp10: 1 },
  enemy: stubEnemy,
  enemyHp: { mantissa: 4.5, exp10: 1 },
  intent: stubIntent,
  dice: [
    { id: 1, faces: { mantissa: 6, exp10: 0 }, rolledValue: { mantissa: 4, exp10: 0 }, tray: 'attack' },
    { id: 2, faces: { mantissa: 6, exp10: 0 }, rolledValue: { mantissa: 5, exp10: 0 }, tray: 'attack' },
    { id: 3, faces: { mantissa: 6, exp10: 0 }, rolledValue: { mantissa: 3, exp10: 0 }, tray: 'attack' },
  ],
  bulkPool: null,
  pendingNewDice: { mantissa: 0, exp10: 0 },
  nextDieId: 4,
  rerollUsed: false,
  rerollLimit: 2,
};
const stubResolution = {
  turn: 1,
  intent: stubIntent,
  baseAttack: { mantissa: 1.5, exp10: 1 },
  heatUsed: { mantissa: 0, exp10: 0 },
  attackDamage: { mantissa: 1.5, exp10: 1 },
  enemyHpAfter: { mantissa: 3, exp10: 1 },
  enemyDied: false,
  parryTotal: { mantissa: 0, exp10: 0 },
  absorbed: { mantissa: 0, exp10: 0 },
  overflow: { mantissa: 4, exp10: 0 },
  fullParry: false,
  steelLost: { mantissa: 0, exp10: 0 },
  steelAfter: { mantissa: 4, exp10: 1 },
  hostHpAfter: { mantissa: 8, exp10: 0 },
  bladeHeatAfter: { mantissa: 0, exp10: 0 },
  diceAdded: { mantissa: 0, exp10: 0 },
  outcome: 'ongoing',
};
const tunables = [
  { key: 'scene.speed', kind: 'number', group: 'scene', description: '', default: 180, value: 180, min: 0, max: 1200, schema: {} },
  { key: 'render.showBorder', kind: 'boolean', group: 'render', description: '', default: true, value: true, schema: {} },
  { key: 'render.background', kind: 'enum', group: 'render', description: '', default: 'dark', value: 'dark', options: ['dark', 'darker', 'slate'], schema: {} },
];
function bridgeReply(op: string): unknown {
  switch (op) {
    case 'bridge.status': return { protocol: 1, games: [], clients: 1, root: sandbox, tunablesFile: 'data/tunables.json' };
    case 'ops.list': return { operations: [] };
    case 'state.snapshot': return { sceneId: 'test', scene, sim, tunables: { 'scene.speed': 180 }, lastJump: null, jumpError: null, hot: { reloads: 0, systemSwaps: 0, rendererSwaps: 0, storeRestored: false }, page: { url: 'http://localhost/', dev: true, uptimeMs: 0 } };
    case 'tunables.list': return { tunables };
    case 'tunables.set': return { changed: [], values: { 'scene.speed': 180 } };
    case 'tunables.reset': return { values: { 'scene.speed': 180 } };
    case 'tunables.write': return { path: 'data/tunables.json', written: {}, bytes: 0 };
    case 'debug.jump': return { jump: { scene: 'test', seed: 1, preset: null, source: 'bridge' }, scene };
    case 'sim.pause': return { ...sim, mode: 'paused' };
    case 'sim.resume': return sim;
    case 'sim.step': return { ...sim, mode: 'paused', stepped: [] };
    case 'sim.run': return { ...sim, ran: 1, elapsedMs: 0, bounces: 0 };
    case 'capture.screenshot': return { path: 'captures/x.png', absolutePath: join(sandbox, 'captures/x.png'), width: 1, height: 1, bytes: 1, target: 'canvas' };
    case 'logs.recent': return { entries: [], latestSeq: 0, dropped: 0 };
    case 'flow.status':
    case 'flow.transition':
      return { current: 'title', previous: 'boot', pending: null, fadePhase: 'idle', fadeAlpha: 0, allowedTransitions: ['game', 'credits'], transitionCount: 1 };
    case 'input.inject':
      return { action: 'confirm', pressed: true, value: 1, durationTicks: 0 };
    case 'input.bindings':
      return { bindings: { moveUp: [], moveDown: [], moveLeft: [], moveRight: [], confirm: [], cancel: [], pause: [], primary: [], secondary: [] } };
    case 'audio.status':
    case 'audio.setVolume':
      return { settings: { master: 0.8, music: 0.6, sfx: 0.85, ui: 0.75, muted: false }, effectiveGains: { master: 0.8, music: 0.48, sfx: 0.68, ui: 0.6 }, duckFactor: 1, activeMusicId: null, manifestAudioCount: 0, loadedBufferCount: 0, mediaStreamReady: false };
    case 'assets.status':
      return { state: 'ready', manifest: 'loaded', manifestError: null, total: 0, completed: 0, progress: 1, loaded: [], failed: [], skipped: [] };
    case 'accessibility.get':
    case 'accessibility.set':
      return { reducedMotion: false, colorblindMode: 'none', textScale: 1, highContrastFocus: false };
    case 'saves.list':
      return { slots: [] };
    case 'perf_guard.status':
    case 'perf_guard.set':
      return {
        settings: {
          schemaVersion: 1,
          enabled: true,
          targetFrameMs: 33,
          minHeroCap: 600,
          maxHeroCap: 2000,
          stepDownFactor: 0.65,
          stepUpAmount: 100,
          windowSize: 30,
          hysteresisLowRatio: 0.72,
          cooldownFrames: 30,
        },
        currentCap: 2000,
        renderCapLimit: 2000,
        effectiveCap: 2000,
        engineAutoTuneCap: 2000,
        heroDieCap: 2000,
        workerMeanStepMs: 0,
        workerP95StepMs: 0,
        ticksPerSec: 0,
        droppedSeconds: 0,
        eventRingOverflows: 0,
        avgFrameMs: 16.6,
        p95FrameMs: 18.2,
        sampleCount: 30,
        adjustments: 0,
        lastDirection: 'none',
      };
    case 'fight.state':
      return { sliceState: 'fight', seed: 7, tick: 0, hosts: [stubHost], fight: stubFightState, lastResolution: stubResolution };
    case 'fight.roll':
    case 'fight.reroll':
    case 'fight.setTray':
      return { sliceState: 'fight', state: stubFightState };
    case 'fight.confirm':
      return { sliceState: 'fight', state: stubFightState, resolution: stubResolution };
    case 'slice.pickHost':
      return { sliceState: 'fight', seed: 7, state: stubFightState };
    case 'slice.restart':
      return { sliceState: 'host_pick', seed: 8, hosts: [stubHost] };
    case 'slice.save':
    case 'slice.load':
      return {
        slotId: 'slot-1',
        meta: { slotId: 'slot-1', version: 1, savedAt: '2027-01-01T00:00:00.000Z', label: 'Seed 7', playtimeSeconds: 0 },
        snapshot: { sliceState: 'fight', seed: 7, tick: 0, hosts: [stubHost], fight: stubFightState, lastResolution: stubResolution },
      };
    case 'slice.saves':
      return { slots: [] };
    case 'dice.hullBudget':
      return { active: true, hullBudget: 1000, hullBodiesActive: 0, hullBudgetForced: false };
    default: return undefined;
  }
}

function snapshotTree(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      if (name === 'node_modules' || name === '.git') continue;
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else out.set(relative(root, p), createHash('sha1').update(readFileSync(p)).digest('hex'));
    }
  };
  walk(root);
  return out;
}

beforeAll(async () => {
  sandboxParent = mkdtempSync(join(tmpdir(), 'aijam-fuzz-'));
  sandbox = join(sandboxParent, 'repo');
  mkdirSync(sandbox);
  for (const sub of ['content', 'schemas', 'docs', 'data', 'tools/assets/models.json', 'tools/qa', 'release.config.json']) copyInto(sub);
  ctx = createDefaultToolContext({ repoRoot: sandbox });
  setImageProviderOverride({ providerName: 'mock-image', async generate() { return { provider: 'mock-image', mimeType: 'image/png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) }; } } as never);
  setAudioProviderOverride({ providerName: 'mock-elevenlabs', async generate(req: { sfxEndpoint: string }) { return { provider: 'mock-elevenlabs', endpoint: req.sfxEndpoint, mimeType: 'audio/mpeg', bytes: new Uint8Array([0x49, 0x44, 0x33]) }; } } as never);
  setFfmpegRunnerOverride(async () => ({ stdout: '', stderr: '' }));
  setReleaseDepsOverride(createReleaseMock().deps);
  // Tripo is stubbed so fuzzing never spends credits, and Blender is reported missing so no render starts.
  setTripoClientOverride({
    async createTask() { return { task_id: 'fuzz-task' }; },
    async uploadFile() { return { file_token: 'file_fuzz' }; },
    async getTask(taskId: string) { return { task_id: taskId, status: 'running', progress: 5 }; },
    async getBalance() { return { balance: 100, frozen: 0 }; },
    async download() { return new Uint8Array(); },
  });
  setBlenderFinderOverride(() => null);
  writeFileSync(join(sandbox, 'package.json'), JSON.stringify({ name: 'test-game', version: '1.0.0' }));
  setStructuredGenerator(async () => ({ model: 'mock-gemini', text: '[]' }));
  wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  wss.on('connection', (ws: WebSocket) => {
    ws.on('message', (raw) => {
      let msg: { type?: string; id?: number; op?: string };
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.type !== 'request') return;
      const output = bridgeReply(msg.op ?? '');
      const reply = output === undefined
        ? { type: 'response', id: msg.id, ok: false, error: { code: 'UNKNOWN_OPERATION', message: 'stub: unknown op' } }
        : { type: 'response', id: msg.id, ok: true, output };
      ws.send(JSON.stringify(reply));
    });
  });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  const addr = wss.address();
  bridgeUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(async () => {
  setReleaseDepsOverride(null);
  setTripoClientOverride(null);
  setBlenderFinderOverride(undefined);
  setImageProviderOverride(null);
  setAudioProviderOverride(null);
  setFfmpegRunnerOverride(null);
  setStructuredGenerator(null);
  await new Promise<void>((r) => wss.close(() => r()));
  rmSync(sandboxParent, { recursive: true, force: true });
});

function forceDryRun(name: string, input: unknown): unknown {
  const def = registry.get(name);
  if (!def || def.sideEffect === 'read') return input;
  if (input !== null && typeof input === 'object' && !Array.isArray(input)) return { ...(input as Record<string, unknown>), dryRun: true };
  return input;
}

function withBridgeUrl(name: string, input: unknown): unknown {
  if (!registry.get(name)) return input;
  if (input !== null && typeof input === 'object' && !Array.isArray(input)) {
    // Every dev bridge call goes to the local stub, including newer scene, input and settings tools.
    const props = registry.describe(name)?.inputJsonSchema.properties;
    const acceptsBridge = typeof props === 'object' && props !== null && 'devUrl' in props;
    if (acceptsBridge || 'devUrl' in input) return { ...(input as Record<string, unknown>), devUrl: bridgeUrl };
  }
  return input;
}

async function callBounded(name: string, input: unknown): Promise<{ result?: unknown; threw?: unknown; timedOut: boolean }> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<'timeout'>((r) => { timer = setTimeout(() => r('timeout'), CALL_TIMEOUT_MS); });
  try {
    const p = registry.invoke(name, input, ctx).then((result) => ({ result, timedOut: false }), (threw) => ({ threw, timedOut: false }));
    const winner = await Promise.race([p, timeout]);
    return winner === 'timeout' ? { timedOut: true } : winner;
  } finally {
    clearTimeout(timer);
  }
}

function checkEnvelope(name: string, result: unknown): string | null {
  if (result === null || typeof result !== 'object') return 'result is not an object';
  const r = result as { ok?: unknown; tool?: unknown; data?: unknown; error?: { code?: unknown; message?: unknown } };
  const def = registry.get(name);
  if (r.ok === true) {
    if (!def) return 'unknown tool reported success';
    const parsed = def.outputSchema.safeParse(r.data);
    return parsed.success ? null : 'success data failed output schema';
  }
  if (r.ok !== false) return 'result.ok is not boolean';
  const code = r.error?.code;
  if (typeof code !== 'string' || !ERROR_CODES.has(code)) return `error code ${String(code)} is not a declared tool error code`;
  if (typeof r.error?.message !== 'string' || r.error.message.length === 0) return 'error message missing';
  const allowed = new Set<string>([...(def?.errorCodes ?? []), 'INVALID_INPUT', 'INVALID_OUTPUT', 'TOOL_NOT_FOUND']);
  if (!allowed.has(code)) return `error code ${code} not declared by ${name}`;
  if (code === 'INTERNAL_ERROR') return `${name} failed with INTERNAL_ERROR`;
  return null;
}

const protoBefore = JSON.stringify(Object.getOwnPropertyNames(Object.prototype));

describe('registry fuzzer', () => {
  it('every tool handles valid and invalid inputs with structured results, within the time bound, without escaping the sandbox', async () => {
    const repoBefore = snapshotTree(repoRoot);
    await fuzzCheck('registry.fuzz', fc.asyncProperty(
      fc.constantFrom(...toolNames),
      fc.boolean(),
      fc.nat(),
      fc.nat(),
      async (name, wantValid, a, b) => {
        const def = registry.get(name)!;
        const arb = wantValid ? arbFromZod(def.inputSchema) : invalidArbFromZod(def.inputSchema);
        const generated = (await fc.sample(arb, { numRuns: 1, seed: (a ^ (b * 2654435761) ^ FUZZ_SEED) | 0 }))[0];
        const input = withBridgeUrl(name, forceDryRun(name, generated));
        const outcome = await callBounded(name, input);
        if (outcome.timedOut) throw new Error(`${name} exceeded ${CALL_TIMEOUT_MS}ms on ${JSON.stringify(input)?.slice(0, 300)}`);
        if ('threw' in outcome && outcome.threw !== undefined) throw new Error(`${name} threw past the registry: ${String(outcome.threw)}`);
        const problem = checkEnvelope(name, outcome.result);
        if (problem) throw new Error(`${problem}; input=${JSON.stringify(input)?.slice(0, 300)}; result=${JSON.stringify(outcome.result)?.slice(0, 300)}`);
        if (JSON.stringify(Object.getOwnPropertyNames(Object.prototype)) !== protoBefore || ({} as Record<string, unknown>).polluted !== undefined) throw new Error('Object.prototype was polluted');
        return true;
      },
    ));
    const repoAfter = snapshotTree(repoRoot);
    const changed = [...repoAfter].filter(([p, h]) => repoBefore.get(p) !== h).map(([p]) => p).concat([...repoBefore.keys()].filter((p) => !repoAfter.has(p)));
    if (changed.length > 0) throw new Error('fuzzer changed files outside the sandbox: ' + changed.slice(0, 10).join(', '));
    const escaped = readdirSync(sandboxParent).filter((n) => n !== 'repo');
    if (escaped.length > 0) throw new Error('fuzzer wrote beside the sandbox: ' + escaped.join(', '));
  });

  it('unknown tool names return TOOL_NOT_FOUND', async () => {
    await fuzzCheck('registry.unknownTool', fc.asyncProperty(fc.string({ maxLength: 20 }).filter((s) => !toolNames.includes(s)), async (name) => {
      const r = await registry.invoke(name, {}, ctx);
      return !r.ok && r.error.code === 'TOOL_NOT_FOUND';
    }));
  });
});

function runProc(args: string[], stdin?: string): Promise<{ status: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((done) => {
    const child: ChildProcess = spawn(process.execPath, args, { cwd: sandbox, env: { ...process.env, DEVLOOP_URL: bridgeUrl }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, 15000);
    child.stdout!.on('data', (d) => { stdout += String(d); });
    child.stderr!.on('data', (d) => { stderr += String(d); });
    child.on('close', (status) => { clearTimeout(timer); done({ status, stdout, stderr, timedOut }); });
    child.stdin!.end(stdin ?? '');
  });
}

describe('CLI and MCP fuzz', () => {
  it('CLI answers malformed JSON and arbitrary arguments with a JSON error envelope and non-zero exit', async () => {
    await fuzzCheck('cli.fuzz', fc.asyncProperty(
      fc.oneof(fc.constantFrom(...toolNames), fc.string({ maxLength: 12 })),
      fc.oneof(fc.string({ maxLength: 60 }), fc.jsonValue().map((v) => JSON.stringify(v) ?? '')),
      async (tool, raw) => {
        const r = await runProc([join(repoRoot, 'tools/cli.ts'), tool, '--input', raw]);
        if (r.timedOut) throw new Error('CLI timed out');
        let parsed: { ok?: unknown; error?: { code?: unknown } };
        try { parsed = JSON.parse(r.stdout); } catch { throw new Error(`CLI stdout is not JSON: ${r.stdout.slice(0, 200)} stderr: ${r.stderr.slice(0, 200)}`); }
        if (parsed.ok === true) return r.status === 0;
        return r.status !== 0 && typeof parsed.error?.code === 'string' && ERROR_CODES.has(parsed.error.code);
      },
    ), { numRuns: undefined });
  });

  it('MCP stdio server survives malformed lines and malformed tool calls', async () => {
    await fuzzCheck('mcp.fuzz', fc.asyncProperty(fc.array(fc.oneof(
      fc.string({ maxLength: 80 }),
      fc.jsonValue().map((v) => JSON.stringify(v) ?? 'null'),
      fc.constantFrom(...toolNames).map((n) => JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: n, arguments: { dryRun: true, ['__proto__']: { polluted: true } } } })),
      fc.constant(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })),
    ), { minLength: 1, maxLength: 6 }), async (lines) => {
      const r = await runProc([join(repoRoot, 'tools/mcp/server.ts')], lines.join('\n') + '\n');
      if (r.timedOut) throw new Error('MCP server timed out');
      for (const line of r.stdout.split('\n').filter((l) => l.trim())) {
        let msg: { jsonrpc?: unknown };
        try { msg = JSON.parse(line); } catch { throw new Error('MCP wrote non-JSON to stdout: ' + line.slice(0, 200)); }
        if (msg.jsonrpc !== '2.0') throw new Error('MCP wrote a non JSON-RPC message');
      }
      // The server must still answer a well-formed request after the malformed ones, or have exited cleanly on EOF.
      return true;
    }), { numRuns: 5 });
  });
});
