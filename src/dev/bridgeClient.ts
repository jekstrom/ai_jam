/**
 * Game-side dev bridge client (dev builds only). Connects to the Vite dev
 * server's bridge endpoint and executes typed operations against the runtime.
 */
import { getHeroDieCap } from '../game/core/diceFlow.ts';
import type { CrossroadsBranch, DieTray, EdgeRuneId, HostClassId, RoomRewardId } from '../game/core/index.ts';
import { facesToFaceBucket } from '../dice/handoff.ts';
import type { BigNum } from '../game/core/bigNum.ts';
import { BRIDGE_PATH, BRIDGE_PROTOCOL, type GameCall } from '../devloop/protocol.ts';
import { DevloopError, toToolError } from '../devloop/errors.ts';
import { getLogBuffer, installLogCapture } from '../devloop/logs.ts';
import type { Runtime } from '../devloop/runtime.ts';
import { findOperation } from '../devloop/operations.ts';

type Handler = (input: unknown) => unknown | Promise<unknown>;

function parseInput<T>(op: string, input: unknown): T {
  const def = findOperation(op);
  if (!def) throw new DevloopError('UNKNOWN_OPERATION', `Unknown operation "${op}"`);
  const parsed = def.input.safeParse(input ?? {});
  if (!parsed.success) throw parsed.error;
  return parsed.data as T;
}

export function connectBridge(runtime: Runtime): () => void {
  installLogCapture();
  const logs = getLogBuffer();
  let socket: WebSocket | null = null;
  let closed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const handlers: Record<string, Handler> = {
    'state.snapshot': (input) => {
      parseInput('state.snapshot', input);
      return runtime.snapshot();
    },
    'tunables.list': (input) => {
      const { group } = parseInput<{ group?: string }>('tunables.list', input);
      const all = runtime.tunables.describe();
      return { tunables: group ? all.filter((t) => t.group === group) : all };
    },
    'tunables.set': (input) => {
      const { values } = parseInput<{ values: Record<string, unknown> }>('tunables.set', input);
      const { changed } = runtime.tunables.setMany(values);
      return { changed, values: runtime.tunables.all() };
    },
    'tunables.reset': (input) => {
      const { keys } = parseInput<{ keys?: string[] }>('tunables.reset', input);
      if (keys) for (const k of keys) runtime.tunables.reset(k);
      else runtime.tunables.resetAll();
      return { values: runtime.tunables.all() };
    },
    'debug.jump': (input) => {
      parseInput('debug.jump', input);
      return runtime.jump(input ?? {}, 'bridge');
    },
    'sim.pause': (input) => { parseInput('sim.pause', input); return runtime.pause(); },
    'sim.resume': (input) => { parseInput('sim.resume', input); return runtime.resume(); },
    'sim.step': (input) => {
      const { count } = parseInput<{ count?: number }>('sim.step', input);
      return runtime.step(count ?? 1);
    },
    'sim.run': (input) => {
      const { ticks } = parseInput<{ ticks: number }>('sim.run', input);
      return runtime.runTicks(ticks);
    },
    'capture.screenshot': async (input) => {
      const req = parseInput<{ path?: string; target?: 'canvas' | 'page' }>('capture.screenshot', input);
      const target = req.target ?? 'canvas';
      let dataUrl: string;
      let width: number;
      let height: number;
      if (target === 'canvas') {
        const canvas = runtime.getCanvas();
        dataUrl = canvas.toDataURL('image/png');
        width = canvas.width;
        height = canvas.height;
      } else {
        throw new DevloopError('INVALID_INPUT', 'target "page" is captured by the dev server, not the game');
      }
      return { dataUrl, width, height, target, path: req.path };
    },
    'capture.recordStart': (input) => {
      parseInput('capture.recordStart', input);
      const recorder = (globalThis as unknown as { __devCapture?: { isRecording: boolean; start(): boolean } }).__devCapture;
      if (!recorder) throw new DevloopError('NOT_DEV', 'Canvas recorder is not available on this page');
      if (recorder.isRecording) return { recording: true, alreadyRecording: true };
      if (!recorder.start()) throw new DevloopError('INTERNAL', 'Canvas recording is not supported in this browser');
      return { recording: true, alreadyRecording: false };
    },
    'capture.recordStop': async (input) => {
      const req = parseInput<{ path?: string }>('capture.recordStop', input);
      const recorder = (globalThis as unknown as { __devCapture?: { isRecording: boolean; stopToBlob(): Promise<{ blob: Blob; seconds: number; mimeType: string } | null> } }).__devCapture;
      if (!recorder) throw new DevloopError('NOT_DEV', 'Canvas recorder is not available on this page');
      if (!recorder.isRecording) throw new DevloopError('INVALID_INPUT', 'No recording is in progress; call capture.recordStart first');
      const stopped = await recorder.stopToBlob();
      if (!stopped) throw new DevloopError('INTERNAL', 'Recording stopped unexpectedly');
      const bytes = new Uint8Array(await stopped.blob.arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { dataBase64: btoa(bin), seconds: stopped.seconds, mimeType: stopped.mimeType, path: req.path };
    },
    'logs.recent': (input) => {
      const opts = parseInput<{ limit?: number; level?: 'debug' | 'log' | 'info' | 'warn' | 'error'; sinceSeq?: number }>('logs.recent', input);
      return logs.recent(opts);
    },
    'flow.status': (input) => {
      parseInput('flow.status', input);
      return runtime.flow.snapshot();
    },
    'flow.transition': (input) => {
      const req = parseInput<{ to: 'boot' | 'title' | 'game' | 'pause' | 'ending' | 'credits'; instant?: boolean }>('flow.transition', input);
      return runtime.transitionFlow(req.to, req.instant ?? false);
    },
    'input.inject': (input) => {
      const req = parseInput<{ action: 'moveUp' | 'moveDown' | 'moveLeft' | 'moveRight' | 'confirm' | 'cancel' | 'pause' | 'primary' | 'secondary'; pressed?: boolean; value?: number; durationTicks?: number }>('input.inject', input);
      const pressed = req.pressed ?? true;
      const value = req.value ?? (pressed ? 1 : 0);
      const durationTicks = req.durationTicks ?? 0;
      runtime.input.injectAction(req.action, pressed, value, durationTicks);
      return { action: req.action, pressed, value, durationTicks };
    },
    'input.bindings': (input) => {
      parseInput('input.bindings', input);
      return { bindings: runtime.input.getBindings() };
    },
    'audio.status': (input) => {
      parseInput('audio.status', input);
      return runtime.audio.snapshot();
    },
    'assets.status': (input) => {
      parseInput('assets.status', input);
      return runtime.bootAssets.status();
    },
    'audio.setVolume': (input) => {
      const req = parseInput<{ bus?: 'master' | 'music' | 'sfx' | 'ui'; volume?: number; muted?: boolean }>('audio.setVolume', input);
      if (req.bus !== undefined && req.volume !== undefined) runtime.audio.model.setVolume(req.bus, req.volume);
      if (req.muted !== undefined) runtime.audio.model.setMuted(req.muted);
      return runtime.audio.snapshot();
    },
    'accessibility.get': (input) => {
      parseInput('accessibility.get', input);
      return runtime.accessibility.get();
    },
    'accessibility.set': (input) => {
      const req = parseInput<Record<string, unknown>>('accessibility.set', input);
      return runtime.accessibility.update(req);
    },
    'saves.list': (input) => {
      parseInput('saves.list', input);
      return { slots: runtime.saveSlots.listSlots() };
    },
    'telemetry.live': (input) => {
      parseInput('telemetry.live', input);
      return runtime.telemetry.status();
    },
    'telemetry.recent': (input) => {
      const req = parseInput<{ name?: string; sessionId?: string; limit?: number }>('telemetry.recent', input);
      const all = runtime.telemetry.recentEvents().filter((e) =>
        (req.name === undefined || e.name === req.name) && (req.sessionId === undefined || e.sessionId === req.sessionId));
      const limit = req.limit ?? 500;
      return { events: all.slice(-limit), total: all.length };
    },
    'telemetry.flush': async (input) => {
      parseInput('telemetry.flush', input);
      await runtime.telemetry.flush(false);
      return runtime.telemetry.status();
    },
    'telemetry.setEnabled': (input) => {
      const req = parseInput<{ enabled: boolean }>('telemetry.setEnabled', input);
      runtime.telemetry.setPlayerEnabled(req.enabled);
      return runtime.telemetry.status();
    },
    'dice.reshape': async (input) => {
      const req = parseInput<{ ids?: number[]; count: number; newFaces: BigNum | number; seed: number }>('dice.reshape', input);
      const toBucket = facesToFaceBucket(req.newFaces);
      const spike = (globalThis as unknown as {
        __diceSpike?: { reshapeMix(count?: number, faces?: readonly number[]): void };
      }).__diceSpike;
      if (spike && !(req.ids && req.ids.length > 0)) {
        const faces = typeof req.newFaces === 'number' ? req.newFaces : req.newFaces.mantissa * Math.pow(10, req.newFaces.exp10);
        spike.reshapeMix(req.count, [faces]);
        return { active: true, reshaped: req.count, toBucket, elapsedMs: 0 };
      }
      const bench = (globalThis as unknown as {
        __diceBench?: {
          reshapeDice: (requests: Array<{ id: number; newFaces: BigNum | number }>, seed?: number) => Promise<{ reshaped: number; elapsedMs: number }>;
          reshapeFirstN: (count: number, newFaces: BigNum | number, seed?: number) => Promise<{ reshaped: number; elapsedMs: number }>;
        };
      }).__diceBench;
      if (!bench) {
        return { active: false, reshaped: 0, toBucket, elapsedMs: 0 };
      }
      const res = req.ids && req.ids.length > 0
        ? await bench.reshapeDice(req.ids.map((id) => ({ id, newFaces: req.newFaces })), req.seed)
        : await bench.reshapeFirstN(req.count, req.newFaces, req.seed);
      return { active: true, reshaped: res.reshaped, toBucket, elapsedMs: res.elapsedMs };
    },
    'dice.hullBudget': async (input) => {
      const req = parseInput<{ budget?: number | null; focus?: [number, number, number] }>('dice.hullBudget', input);
      const bench = (globalThis as unknown as {
        __diceBench?: {
          hullBudget: (budget?: number | null, focus?: [number, number, number]) => Promise<{ hullBudget: number; hullBodiesActive: number; hullBudgetForced: boolean }>;
        };
      }).__diceBench;
      if (!bench) return { active: false, hullBudget: 0, hullBodiesActive: 0, hullBudgetForced: false };
      const res = await bench.hullBudget(req.budget, req.focus);
      return { active: true, hullBudget: res.hullBudget, hullBodiesActive: res.hullBodiesActive, hullBudgetForced: res.hullBudgetForced };
    },
    'dice.spikeStats': async (input) => {
      parseInput('dice.spikeStats', input);
      const bench = (globalThis as unknown as {
        __diceBench?: {
          getStats: () => Promise<{
            active: boolean;
            mode: 'worker' | 'main';
            bodyCount: number;
            sleepingCount: number;
            settledCount: number;
            heroDieCap: number;
            lastStepMs: number;
            meanStepMs: number;
            p95StepMs: number;
            maxStepMs: number;
            totalSteps: number;
            fluidMass: number;
          }>;
        };
      }).__diceBench;
      if (!bench) {
        return {
          active: false,
          mode: 'none' as const,
          bodyCount: 0,
          sleepingCount: 0,
          settledCount: 0,
          heroDieCap: getHeroDieCap(),
          lastStepMs: 0,
          meanStepMs: 0,
          p95StepMs: 0,
          maxStepMs: 0,
          totalSteps: 0,
          fluidMass: 0,
        };
      }
      const s = await bench.getStats();
      return {
        active: s.active,
        mode: s.mode,
        bodyCount: s.bodyCount,
        sleepingCount: s.sleepingCount,
        settledCount: s.settledCount,
        heroDieCap: s.heroDieCap,
        lastStepMs: s.lastStepMs,
        meanStepMs: s.meanStepMs,
        p95StepMs: s.p95StepMs,
        maxStepMs: s.maxStepMs,
        totalSteps: s.totalSteps,
        fluidMass: s.fluidMass,
      };
    },
    'perf_guard.status': (input) => {
      parseInput('perf_guard.status', input);
      return runtime.perfGuard.status();
    },
    'perf_guard.set': (input) => {
      const req = parseInput<{
        enabled?: boolean;
        targetFrameMs?: number;
        minHeroCap?: number;
        maxHeroCap?: number;
        manualCap?: number;
      }>('perf_guard.set', input);
      const { manualCap, ...patch } = req;
      if (Object.keys(patch).length > 0) {
        runtime.perfGuard.updateSettings(patch);
      }
      if (manualCap !== undefined) {
        runtime.perfGuard.setManualCap(manualCap);
      }
      return runtime.perfGuard.status();
    },
    'fight.state': (input) => {
      parseInput('fight.state', input);
      return runtime.slice.snapshot();
    },
    'fight.roll': (input) => {
      parseInput('fight.roll', input);
      try {
        return runtime.slice.roll();
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'fight.reroll': (input) => {
      const req = parseInput<{ dieIndices: number[] }>('fight.reroll', input);
      try {
        return runtime.slice.reroll(req.dieIndices);
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'fight.setTray': (input) => {
      const req = parseInput<{ dieIndices: number[]; tray: DieTray }>('fight.setTray', input);
      try {
        return runtime.slice.setTray(req.dieIndices, req.tray);
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'fight.confirm': (input) => {
      parseInput('fight.confirm', input);
      try {
        return runtime.slice.confirm();
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'slice.pickHost': (input) => {
      const req = parseInput<{ hostClass: HostClassId }>('slice.pickHost', input);
      try {
        return runtime.slice.pickHost(req.hostClass);
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'slice.restart': (input) => {
      const req = parseInput<{ seed?: number }>('slice.restart', input);
      try {
        return runtime.slice.restart(req.seed);
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'slice.save': (input) => {
      const req = parseInput<{ slotId?: string; label?: string }>('slice.save', input);
      return runtime.saveSliceRun(req.slotId ?? 'slot-1', req.label);
    },
    'slice.load': (input) => {
      const req = parseInput<{ slotId?: string }>('slice.load', input);
      return runtime.loadSliceRun(req.slotId ?? 'slot-1');
    },
    'slice.saves': (input) => {
      parseInput('slice.saves', input);
      return { slots: runtime.sliceSaves.listSlots() };
    },
    'run.state': (input) => {
      parseInput('run.state', input);
      return runtime.floorRun.snapshot();
    },
    'run.start': (input) => {
      const req = parseInput<{ seed?: number; totalRooms?: number; crossroadsRoomIndex?: number; floor?: number }>('run.start', input);
      try {
        return runtime.floorRun.start(req);
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'run.pickHost': (input) => {
      const req = parseInput<{ candidateIndex: number }>('run.pickHost', input);
      try {
        return runtime.floorRun.pickHost(req.candidateIndex);
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'run.whisper': (input) => {
      parseInput('run.whisper', input);
      try {
        return runtime.floorRun.whisper();
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'run.enterRoom': (input) => {
      const req = parseInput<{ branch?: CrossroadsBranch }>('run.enterRoom', input);
      try {
        return runtime.floorRun.enterRoom(req.branch);
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'run.roll': (input) => {
      parseInput('run.roll', input);
      try {
        return runtime.floorRun.roll();
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'run.reroll': (input) => {
      const req = parseInput<{ dieIndices: number[] }>('run.reroll', input);
      try {
        return runtime.floorRun.reroll(req.dieIndices);
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'run.setTrays': (input) => {
      const req = parseInput<{ parryIndices: number[] }>('run.setTrays', input);
      try {
        return runtime.floorRun.setTrays(req.parryIndices);
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'run.confirm': (input) => {
      parseInput('run.confirm', input);
      try {
        return runtime.floorRun.confirm();
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'run.pickRune': (input) => {
      const req = parseInput<{ runeId: EdgeRuneId }>('run.pickRune', input);
      try {
        return runtime.floorRun.pickRune(req.runeId);
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'run.pickReward': (input) => {
      const req = parseInput<{ rewardId: RoomRewardId }>('run.pickReward', input);
      try {
        return runtime.floorRun.pickReward(req.rewardId);
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'run.chooseShrine': (input) => {
      const req = parseInput<{ choice: 'mercy' | 'bleed' | 'skip' }>('run.chooseShrine', input);
      try {
        return runtime.floorRun.chooseShrine(req.choice);
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'run.pickFloorHost': (input) => {
      const req = parseInput<{ candidateIndex: number }>('run.pickFloorHost', input);
      try {
        return runtime.floorRun.pickFloorHost(req.candidateIndex);
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
    'run.advanceFloor': (input) => {
      parseInput('run.advanceFloor', input);
      try {
        return runtime.floorRun.advanceFloor();
      } catch (err) {
        throw new DevloopError('INVALID_INPUT', err instanceof Error ? err.message : String(err));
      }
    },
  };

  async function handle(call: GameCall): Promise<void> {
    let reply: unknown;
    try {
      const def = findOperation(call.op);
      if (!def) throw new DevloopError('UNKNOWN_OPERATION', `Unknown operation "${call.op}"`);
      const handler = handlers[call.op];
      if (!handler) throw new DevloopError('UNKNOWN_OPERATION', `Operation "${call.op}" is handled by the dev server, not the game`);
      const output = await handler(call.input);
      reply = { type: 'result', id: call.id, ok: true, output };
    } catch (err) {
      reply = { type: 'result', id: call.id, ok: false, error: toToolError(err) };
    }
    socket?.send(JSON.stringify(reply));
  }

  function open(): void {
    if (closed) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}${BRIDGE_PATH}?role=game`);
    socket = ws;
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ type: 'hello', protocol: BRIDGE_PROTOCOL, page: location.href }));
    });
    ws.addEventListener('message', (e) => {
      let msg: GameCall;
      try { msg = JSON.parse(String(e.data)) as GameCall; } catch { return; }
      if (msg && msg.type === 'call') void handle(msg);
    });
    ws.addEventListener('close', () => {
      if (socket === ws) socket = null;
      if (!closed) retry = setTimeout(open, 1000);
    });
    ws.addEventListener('error', () => ws.close());
  }

  open();
  return () => {
    closed = true;
    if (retry) clearTimeout(retry);
    socket?.close();
  };
}
