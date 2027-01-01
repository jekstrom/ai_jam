import { DicePhysicsClient, type PhysicsMode } from './physicsClient.ts';
import {
  BASELINE_PHYSICS_OPTIONS,
  DicePhysicsEngine,
  OPTIMIZED_PHYSICS_OPTIONS,
  type PhysicsEngineStats,
  type PhysicsOptimizationOptions,
  type ReshapeRequest,
  type ReshapeResult,
  type SpawnDieSpec,
} from './physicsCore.ts';
import type { BigNum } from '../game/core/bigNum.ts';
import { readTopFace } from './polyhedra.ts';
import { FLOATS_PER_DIE, type DicePhysicsFrame } from './handoff.ts';
import { getHeroDieCap } from '../game/core/diceFlow.ts';

export interface BenchCountResult {
  label: string;
  bodyCount: number;
  mode: PhysicsMode;
  stepsRun: number;
  meanStepMs: number;
  p95StepMs: number;
  maxStepMs: number;
  sleepRatioAt1s: number;
  sleepRatioAt2s: number;
  sleepRatioAt3s: number;
  sleepRatioAtEnd: number;
  settleTimeSeconds: number | null;
  settledCountAtEnd: number;
}

export interface LatencyDiagnostics {
  label: string;
  bodyCount: number;
  simulation: { mean: number; p95: number; max: number };
  fullTickIncludingSpawn: { mean: number; p95: number; max: number };
  ticksOverBudget: number;
  phases: Array<{ label: string; fromTick: number; toTick: number; mean: number; p95: number; max: number; meanAwake: number }>;
  bursts: Array<{ tick: number; spawned: number; spawnMs: number; simulationMs: number }>;
  slowestTicks: Array<{ tick: number; simulationMs: number; fullStepMs: number; spawnMs: number; awake: number }>;
  stepTimesMs: number[];
}

export interface MainThreadReceiveResult {
  bodyCount: number;
  frames: number;
  meanReceiveUnpackMs: number;
  p95ReceiveUnpackMs: number;
  maxReceiveUnpackMs: number;
  bytesTransferredPerFrame: number;
}

export interface Tier2BenchResult {
  diceCount: number;
  stepsRun: number;
  meanStepMs: number;
  p95StepMs: number;
  maxStepMs: number;
  impliedMaxFps: number;
  bakedAtEnd: number;
  activeAtEnd: number;
}

export interface DiceBenchApi {
  runLatencyDiagnostics(bodyCount: number, freezeSettled?: boolean, seed?: number): Promise<LatencyDiagnostics>;
  readonly ready: boolean;
  init(mode?: PhysicsMode): Promise<void>;
  spawnSeeded(count: number, seed?: number, capOverride?: number): Promise<SpawnDieSpec[]>;
  stepBatch(steps: number): Promise<{ count: number; sleepingCount: number; settledCount: number; meanStepMs: number }>;
  runBenchmark(
    counts: number[],
    mode: PhysicsMode,
    maxSteps?: number,
    seed?: number,
    options?: Partial<PhysicsOptimizationOptions>,
    burstCount?: number,
  ): Promise<BenchCountResult[]>;
  runOptimizationAblation(bodyCount?: number, maxSteps?: number, seed?: number): Promise<BenchCountResult[]>;
  measureMainThreadReceive(bodyCount?: number, frames?: number, seed?: number): Promise<MainThreadReceiveResult>;
  runTier2Benchmark(counts: number[], steps?: number, seed?: number): Promise<Tier2BenchResult[]>;
  verifyFaceAlignment(): { total: number; settled: number; matched: number; mismatches: Array<{ id: number; expected: number; actual: number }> };
  reshapeDice(requests: readonly ReshapeRequest[], seed?: number): Promise<ReshapeResult>;
  reshapeFirstN(count: number, newFaces: BigNum | number, seed?: number): Promise<ReshapeResult>;
  hullBudget(budget?: number | null, focus?: [number, number, number]): Promise<{ hullBudget: number; hullBodiesActive: number; hullBudgetForced: boolean }>;
  getStats(): Promise<PhysicsEngineStats>;
  getCachedStats(): PhysicsEngineStats;
  getLastFrame(): DicePhysicsFrame | null;
  setHeroDieCap(cap: number): Promise<number>;
}

const EMPTY_STATS: PhysicsEngineStats = {
  active: false,
  mode: 'worker',
  bodyCount: 0,
  tier2ActiveCount: 0,
  pendingSpawnCount: 0,
  sleepingCount: 0,
  settledCount: 0,
  heroDieCap: getHeroDieCap(),
  engineAutoTuneCap: getHeroDieCap(),
  renderCapLimit: 3000,
  lastStepMs: 0,
  meanStepMs: 0,
  p95StepMs: 0,
  maxStepMs: 0,
  workerMeanStepMs: 0,
  workerP95StepMs: 0,
  ticksPerSec: 0,
  droppedSeconds: 0,
  eventRingOverflows: 0,
  hullBudget: 0,
  hullBodiesActive: 0,
  hullBudgetForced: false,
  totalSteps: 0,
  fluidMass: 0,
  fluidValue: { mantissa: 0, exp10: 0 },
};

function summarizeTimes(times: readonly number[]): { mean: number; p95: number; max: number } {
  if (times.length === 0) return { mean: 0, p95: 0, max: 0 };
  const sorted = [...times].sort((a, b) => a - b);
  let sum = 0;
  for (const t of sorted) sum += t;
  return {
    mean: sum / sorted.length,
    p95: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))],
    max: sorted[sorted.length - 1],
  };
}

function splitIntoBursts(specs: SpawnDieSpec[], burstCount: number): SpawnDieSpec[][] {
  const b = Math.max(1, Math.trunc(burstCount));
  if (b === 1) return [specs];
  const out: SpawnDieSpec[][] = [];
  const per = Math.ceil(specs.length / b);
  for (let i = 0; i < specs.length; i += per) {
    out.push(specs.slice(i, i + per));
  }
  return out;
}

/**
 * Mounts the headless & interactive benchmark harness for ?spike=dicebench.
 * Lazy-loaded only on that query param so starter builds and headless sims never bundle Rapier.
 */
export async function mountDiceBenchHarness(): Promise<DiceBenchApi> {
  let client: DicePhysicsClient | null = null;
  let lastSpecs: SpawnDieSpec[] = [];
  let isReady = false;

  const panel = document.createElement('div');
  panel.id = 'dice-bench-panel';
  panel.style.cssText = 'position:fixed;top:8px;left:8px;z-index:9999;background:#0e1116;color:#e6edf3;padding:12px 14px;font:12px/1.4 monospace;border:1px solid #30363d;border-radius:6px;max-width:760px;max-height:90vh;overflow:auto;';

  const btn = document.createElement('button');
  btn.textContent = 'Run Full Dice Benchmark (2k Ablation + Scaling + Tier 2)';
  btn.style.cssText = 'margin-bottom:8px;padding:6px 10px;background:#238636;color:#fff;border:0;border-radius:4px;cursor:pointer;font:12px monospace;';

  const statusEl = document.createElement('pre');
  statusEl.id = 'dice-bench-status';
  statusEl.style.cssText = 'margin:0;white-space:pre-wrap;';
  statusEl.textContent = 'dicebench: initializing Rapier worker...';

  panel.appendChild(btn);
  panel.appendChild(statusEl);
  document.body.appendChild(panel);

  async function runOneConfig(
    label: string,
    n: number,
    mode: PhysicsMode,
    maxSteps: number,
    seed: number,
    options: Partial<PhysicsOptimizationOptions>,
    burstCount: number,
    burstIntervalSteps = 18,
  ): Promise<BenchCountResult> {
    if (!client || client.mode !== mode) {
      await api.init(mode);
    }
    await client!.setAutoTune(false);
    await client!.setHeroDieCap(3000);
    await client!.setOptions(options);
    await client!.reset();

    const specs = DicePhysicsEngine.makeSeededSpecs(n, seed);
    lastSpecs = specs;

    let batch;
    if (burstCount > 1) {
      const burstSpecs = splitIntoBursts(specs, burstCount);
      batch = await client!.stepBatch(maxSteps, {
        burstSpecs,
        burstIntervalSteps,
        seed,
        capOverride: 3000,
      });
    } else {
      await client!.spawn(specs, seed, 3000);
      batch = await client!.stepBatch(maxSteps);
    }

    const stats = summarizeTimes(batch.stepTimesMs);
    let settleStep: number | null = null;
    for (let i = 0; i < batch.settledCounts.length; i++) {
      if (batch.settledCounts[i] >= Math.ceil(n * 0.95)) {
        settleStep = i + 1;
        break;
      }
    }
    const ratioAt = (stepIdx: number) =>
      batch.sleepRatios[Math.min(batch.sleepRatios.length - 1, stepIdx)] ?? 0;

    return {
      label,
      bodyCount: n,
      mode,
      stepsRun: maxSteps,
      meanStepMs: Number(stats.mean.toFixed(3)),
      p95StepMs: Number(stats.p95.toFixed(3)),
      maxStepMs: Number(stats.max.toFixed(3)),
      sleepRatioAt1s: Number(ratioAt(59).toFixed(3)),
      sleepRatioAt2s: Number(ratioAt(119).toFixed(3)),
      sleepRatioAt3s: Number(ratioAt(179).toFixed(3)),
      sleepRatioAtEnd: Number(ratioAt(batch.sleepRatios.length - 1).toFixed(3)),
      settleTimeSeconds: settleStep !== null ? Number((settleStep / 60).toFixed(2)) : null,
      settledCountAtEnd: batch.settledCounts[batch.settledCounts.length - 1] ?? 0,
    };
  }

  const api: DiceBenchApi = {
    async runLatencyDiagnostics(bodyCount: number, freezeSettled = true, seed = 2027) {
      if (!client || client.mode !== 'worker') await api.init('worker');
      await client!.setAutoTune(false);
      await client!.setHeroDieCap(3000);
      await client!.setOptions({ ...OPTIMIZED_PHYSICS_OPTIONS, freezeSettled });
      await client!.reset();
      const specs = DicePhysicsEngine.makeSeededSpecs(bodyCount, seed);
      const result = await client!.stepBatch(240, {
        burstSpecs: bodyCount >= 1000 ? splitIntoBursts(specs, 5) : [specs],
        burstIntervalSteps: 18,
        seed,
        capOverride: 3000,
        trace: true,
      });
      const trace = result.trace!;
      const times = result.stepTimesMs;
      const total = times.map((_, i) => trace.spawnMs[i] + trace.fullStepMs[i]);
      const round = (v: number) => Number(v.toFixed(3));
      const summary = (values: number[]) => {
        const s = summarizeTimes(values);
        return { mean: round(s.mean), p95: round(s.p95), max: round(s.max) };
      };
      let spawnedSoFar = 0;
      const awake = result.sleepRatios.map((ratio, i) => {
        spawnedSoFar += trace.spawned[i];
        return Math.round(spawnedSoFar * (1 - ratio));
      });
      const ranges: Array<[string, number, number]> = [
        ['initial tick', 0, 1],
        ['remaining spawning ticks', 1, 72],
        ['peak load after final burst', 72, 120],
        ['settling', 120, 180],
        ['mostly settled', 180, 240],
      ];
      return {
        label: freezeSettled ? 'settled dice fixed' : 'settled dice sleeping dynamic',
        bodyCount,
        simulation: summary(times),
        fullTickIncludingSpawn: summary(total),
        ticksOverBudget: times.filter((t) => t > 1000 / 60).length,
        phases: ranges.map(([label, fromTick, toTick]) => ({
          label,
          fromTick,
          toTick,
          ...summary(times.slice(fromTick, toTick)),
          meanAwake: Math.round(awake.slice(fromTick, toTick).reduce((a, n) => a + n, 0) / (toTick - fromTick)),
        })),
        bursts: trace.spawned.flatMap((spawned, tick) => spawned > 0
          ? [{ tick, spawned, spawnMs: round(trace.spawnMs[tick]), simulationMs: round(times[tick]) }]
          : []),
        slowestTicks: times.map((_, i) => i).sort((x, y) => times[y] - times[x]).slice(0, 12).map((tick) => ({
          tick,
          simulationMs: round(times[tick]),
          fullStepMs: round(trace.fullStepMs[tick]),
          spawnMs: round(trace.spawnMs[tick]),
          awake: awake[tick],
        })),
        stepTimesMs: times.map(round),
      };
    },
    get ready() {
      return isReady;
    },
    async init(mode: PhysicsMode = 'worker') {
      client?.dispose();
      client = new DicePhysicsClient(mode);
      await client.init();
      isReady = true;
      statusEl.textContent = `dicebench: ready (mode=${mode}). Click button or drive via window.__diceBench.`;
    },
    async spawnSeeded(count: number, seed = 42, capOverride?: number) {
      if (!client) await api.init('worker');
      await client!.reset();
      const specs = DicePhysicsEngine.makeSeededSpecs(count, seed);
      lastSpecs = specs;
      await client!.spawn(specs, seed, capOverride);
      await client!.getStats();
      statusEl.textContent = `dicebench: spawned ${count} (seed=${seed})`;
      return specs;
    },
    async stepBatch(steps: number) {
      if (!client) await api.init('worker');
      const res = await client!.stepBatch(steps);
      await client!.getStats();
      const summary = summarizeTimes(res.stepTimesMs);
      const settledCount = res.settledCounts[res.settledCounts.length - 1] ?? 0;
      statusEl.textContent = `dicebench: count=${res.frame.count} settled=${settledCount} mean=${summary.mean.toFixed(2)}ms`;
      return {
        count: res.frame.count,
        sleepingCount: res.frame.sleepingCount,
        settledCount,
        meanStepMs: summary.mean,
      };
    },
    async runBenchmark(
      counts: number[],
      mode: PhysicsMode,
      maxSteps = 240,
      seed = 2027,
      options: Partial<PhysicsOptimizationOptions> = OPTIMIZED_PHYSICS_OPTIONS,
      burstCount = 5,
    ) {
      const results: BenchCountResult[] = [];
      for (const n of counts) {
        const useBursts = n >= 1000 ? burstCount : 1;
        const r = await runOneConfig(`${mode}-${n}`, n, mode, maxSteps, seed, options, useBursts);
        results.push(r);
      }
      await client!.getStats();
      return results;
    },
    async runOptimizationAblation(bodyCount = 2000, maxSteps = 240, seed = 2027) {
      const configs: Array<{ label: string; options: Partial<PhysicsOptimizationOptions>; bursts: number }> = [
        { label: '0-baseline', options: BASELINE_PHYSICS_OPTIONS, bursts: 1 },
        { label: '1-+simpleHulls', options: { ...BASELINE_PHYSICS_OPTIONS, simpleHulls: true }, bursts: 1 },
        { label: '2-+tunedSolver', options: { ...BASELINE_PHYSICS_OPTIONS, simpleHulls: true, solverIterations: 2, frictionIterations: 1 }, bursts: 1 },
        { label: '3-+fastSleep', options: { ...OPTIMIZED_PHYSICS_OPTIONS, freezeSettled: false }, bursts: 1 },
        { label: '4-+burstSpawn(5x400)', options: { ...OPTIMIZED_PHYSICS_OPTIONS, freezeSettled: false }, bursts: 5 },
        { label: '5-+freezeSettled', options: OPTIMIZED_PHYSICS_OPTIONS, bursts: 5 },
      ];
      const out: BenchCountResult[] = [];
      for (const cfg of configs) {
        out.push(await runOneConfig(cfg.label, bodyCount, 'worker', maxSteps, seed, cfg.options, cfg.bursts));
      }
      return out;
    },
    async measureMainThreadReceive(bodyCount = 2000, frames = 30, seed = 2027) {
      await api.init('worker');
      await client!.setAutoTune(false);
      await client!.setHeroDieCap(3000);
      await client!.setOptions(OPTIMIZED_PHYSICS_OPTIONS);
      await client!.reset();
      const specs = DicePhysicsEngine.makeSeededSpecs(bodyCount, seed);
      await client!.spawn(specs, seed, 3000);
      // Warm up 10 steps
      await client!.stepBatch(10);

      const unpackTimes: number[] = [];
      let bytesPerFrame = 0;
      const dummyOut = new Float32Array(bodyCount * FLOATS_PER_DIE);

      for (let f = 0; f < frames; f++) {
        const frame = await client!.step();
        const t0 = performance.now();
        // Simulate main-thread receive + linear interpolation unpack into GPU instance buffer
        const prev = frame.prevTransforms;
        const curr = frame.transforms;
        const alpha = frame.alpha;
        const invAlpha = 1 - alpha;
        const len = frame.count * FLOATS_PER_DIE;
        for (let i = 0; i < len; i++) {
          dummyOut[i] = prev[i] * invAlpha + curr[i] * alpha;
        }
        unpackTimes.push(performance.now() - t0);
        bytesPerFrame =
          frame.prevTransforms.byteLength +
          frame.transforms.byteLength +
          frame.faceBucket.byteLength +
          frame.ids.byteLength +
          frame.settled.byteLength +
          frame.resultMantissa.byteLength +
          frame.resultExp10.byteLength;
      }
      // Prevent dead-code elimination of dummyOut
      if (dummyOut[0] === 999999) console.log(dummyOut[0]);

      const stats = summarizeTimes(unpackTimes);
      return {
        bodyCount,
        frames,
        meanReceiveUnpackMs: Number(stats.mean.toFixed(4)),
        p95ReceiveUnpackMs: Number(stats.p95.toFixed(4)),
        maxReceiveUnpackMs: Number(stats.max.toFixed(4)),
        bytesTransferredPerFrame: bytesPerFrame,
      };
    },
    async runTier2Benchmark(counts: number[], steps = 60, seed = 2027) {
      const { GranularDiceTier } = await import('./granularTier.ts');
      const results: Tier2BenchResult[] = [];
      for (const n of counts) {
        const tier2 = new GranularDiceTier({ maxDice: Math.max(n, 150_000) });
        tier2.spawnBurst(n, 'd6', 0, 0, seed);
        const times: number[] = new Array(steps);
        for (let i = 0; i < steps; i++) {
          const r = tier2.step(1 / 60);
          times[i] = r.stepMs;
        }
        const stats = summarizeTimes(times);
        results.push({
          diceCount: n,
          stepsRun: steps,
          meanStepMs: Number(stats.mean.toFixed(3)),
          p95StepMs: Number(stats.p95.toFixed(3)),
          maxStepMs: Number(stats.max.toFixed(3)),
          impliedMaxFps: stats.mean > 0 ? Math.round(1000 / stats.mean) : 9999,
          bakedAtEnd: tier2.totalBakedCount,
          activeAtEnd: tier2.activeCount,
        });
      }
      return results;
    },
    verifyFaceAlignment() {
      const frame = client?.getLastFrame();
      if (!frame) {
        return { total: 0, settled: 0, matched: 0, mismatches: [] };
      }
      const specById = new Map<number, SpawnDieSpec>();
      for (const s of lastSpecs) specById.set(s.id, s);

      let settled = 0;
      let matched = 0;
      const mismatches: Array<{ id: number; expected: number; actual: number }> = [];

      for (let i = 0; i < frame.count; i++) {
        if (frame.settled[i] !== 1) continue;
        settled += 1;
        const id = frame.ids[i];
        const spec = specById.get(id);
        if (!spec) continue;
        const base = i * FLOATS_PER_DIE;
        const q: [number, number, number, number] = [
          frame.transforms[base + 3],
          frame.transforms[base + 4],
          frame.transforms[base + 5],
          frame.transforms[base + 6],
        ];
        const actual = readTopFace(frame.types[i], q);
        if (actual === spec.targetFace) {
          matched += 1;
        } else {
          mismatches.push({ id, expected: spec.targetFace, actual });
        }
      }
      return { total: frame.count, settled, matched, mismatches };
    },
    async hullBudget(budget?: number | null, focus?: [number, number, number]) {
      return client!.hullBudget(budget, focus);
    },
    async reshapeDice(requests: readonly ReshapeRequest[], seed = 2027) {
      if (!client) await api.init('worker');
      return client!.reshapeDice(requests, seed);
    },
    async reshapeFirstN(count: number, newFaces: BigNum | number, seed = 2027) {
      if (!client) await api.init('worker');
      const frame = client!.getLastFrame();
      const n = frame ? Math.min(count, frame.count) : Math.min(count, lastSpecs.length);
      const requests: ReshapeRequest[] = [];
      for (let i = 0; i < n; i++) {
        const id = frame ? frame.ids[i] : lastSpecs[i].id;
        requests.push({ id, newFaces });
      }
      return client!.reshapeDice(requests, seed);
    },
    async getStats() {
      if (!client) return EMPTY_STATS;
      return client.getStats();
    },
    getCachedStats() {
      return client?.getCachedStats() ?? EMPTY_STATS;
    },
    getLastFrame() {
      return client?.getLastFrame() ?? null;
    },
    async setHeroDieCap(cap: number) {
      if (!client) await api.init('worker');
      return client!.setHeroDieCap(cap);
    },
  };

  btn.addEventListener('click', () => {
    btn.disabled = true;
    statusEl.textContent = 'Running 2k optimization ablation, scaling (300..3000), main-thread unpack, and Tier 2 (10k..150k)...';
    void (async () => {
      try {
        const ablation = await api.runOptimizationAblation(2000, 240, 2027);
        const scaling = await api.runBenchmark([300, 500, 1000, 2000, 3000], 'worker', 240, 2027);
        const unpack = await api.measureMainThreadReceive(2000, 30, 2027);
        const tier2 = await api.runTier2Benchmark([10000, 50000, 150000], 60, 2027);
        const lines: string[] = [
          '=== 2,000-Body Optimization Ablation (Worker) ===',
          ...ablation.map((r) => `${r.label.padEnd(22)} mean=${r.meanStepMs}ms  p95=${r.p95StepMs}ms  max=${r.maxStepMs}ms  sleep@4s=${(r.sleepRatioAtEnd * 100).toFixed(0)}%  settle=${r.settleTimeSeconds ?? '>4'}s`),
          '',
          '=== Tier 1 Scaling (Optimized Worker) ===',
          ...scaling.map((r) => `${String(r.bodyCount).padStart(4)} bodies  mean=${r.meanStepMs}ms  p95=${r.p95StepMs}ms  max=${r.maxStepMs}ms  sleep@4s=${(r.sleepRatioAtEnd * 100).toFixed(0)}%  settle=${r.settleTimeSeconds ?? '>4'}s`),
          '',
          `=== Main-Thread Receive + Unpack (2k) ===\nmean=${unpack.meanReceiveUnpackMs}ms  p95=${unpack.p95ReceiveUnpackMs}ms  bytes/frame=${unpack.bytesTransferredPerFrame}`,
          '',
          '=== Tier 2 Granular Heightfield ===',
          ...tier2.map((r) => `${String(r.diceCount).padStart(6)} dice  mean=${r.meanStepMs}ms  p95=${r.p95StepMs}ms  implied=${r.impliedMaxFps} FPS`),
        ];
        statusEl.textContent = lines.join('\n');
      } catch (err) {
        statusEl.textContent = `Error: ${String(err)}`;
      } finally {
        btn.disabled = false;
      }
    })();
  });

  (globalThis as unknown as { __diceBench?: DiceBenchApi }).__diceBench = api;
  await api.init('worker');
  return api;
}
