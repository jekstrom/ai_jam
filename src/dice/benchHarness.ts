import { DicePhysicsClient, type PhysicsMode } from './physicsClient.ts';
import { DicePhysicsEngine, type PhysicsEngineStats, type SpawnDieSpec } from './physicsCore.ts';
import { GranularDiceTier } from './granularTier.ts';
import { readTopFace } from './polyhedra.ts';
import { TRANSFORM_STRIDE, type DicePhysicsFrame } from './handoff.ts';
import { getHeroDieCap } from '../game/core/diceFlow.ts';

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

export interface BenchCountResult {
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

export interface DiceBenchApi {
  readonly ready: boolean;
  init(mode?: PhysicsMode): Promise<void>;
  spawnSeeded(count: number, seed?: number, capOverride?: number): Promise<SpawnDieSpec[]>;
  stepBatch(steps: number): Promise<{ count: number; sleepingCount: number; settledCount: number; meanStepMs: number }>;
  runBenchmark(counts: number[], mode: PhysicsMode, maxSteps?: number, seed?: number): Promise<BenchCountResult[]>;
  runTier2Benchmark(counts: number[], steps?: number, seed?: number): Promise<Tier2BenchResult[]>;
  verifyFaceAlignment(): { total: number; settled: number; matched: number; mismatches: Array<{ id: number; expected: number; actual: number }> };
  getStats(): Promise<PhysicsEngineStats>;
  getCachedStats(): PhysicsEngineStats;
  getLastFrame(): DicePhysicsFrame | null;
  setHeroDieCap(cap: number): Promise<number>;
}

const EMPTY_STATS: PhysicsEngineStats = {
  active: false,
  mode: 'worker',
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

/**
 * Mounts the headless benchmark & e2e harness for ?spike=dicebench.
 * Lazy-loaded only on that query param so starter builds and headless sims never bundle Rapier.
 */
export async function mountDiceBenchHarness(): Promise<DiceBenchApi> {
  let client: DicePhysicsClient | null = null;
  let lastSpecs: SpawnDieSpec[] = [];
  let isReady = false;

  const statusEl = document.createElement('pre');
  statusEl.id = 'dice-bench-status';
  statusEl.style.cssText = 'position:fixed;top:8px;left:8px;z-index:9999;background:#111;color:#0f0;padding:8px 12px;font:12px monospace;border-radius:4px;';
  statusEl.textContent = 'dicebench: initializing...';
  document.body.appendChild(statusEl);

  const api: DiceBenchApi = {
    get ready() {
      return isReady;
    },
    async init(mode: PhysicsMode = 'worker') {
      client?.dispose();
      client = new DicePhysicsClient(mode);
      await client.init();
      isReady = true;
      statusEl.textContent = `dicebench: ready (mode=${mode})`;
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
    async runBenchmark(counts: number[], mode: PhysicsMode, maxSteps = 240, seed = 2027) {
      const results: BenchCountResult[] = [];
      await api.init(mode);
      await client!.setAutoTune(false);
      await client!.setHeroDieCap(3000);

      for (const n of counts) {
        await client!.reset();
        const specs = DicePhysicsEngine.makeSeededSpecs(n, seed);
        lastSpecs = specs;
        await client!.spawn(specs, seed, 3000);
        const batch = await client!.stepBatch(maxSteps);
        const stats = summarizeTimes(batch.stepTimesMs);

        // Settle time: first step where >= 95% of bodies are settled (or null if not reached).
        let settleStep: number | null = null;
        for (let i = 0; i < batch.settledCounts.length; i++) {
          if (batch.settledCounts[i] >= Math.ceil(n * 0.95)) {
            settleStep = i + 1;
            break;
          }
        }

        const ratioAt = (stepIdx: number) =>
          batch.sleepRatios[Math.min(batch.sleepRatios.length - 1, stepIdx)] ?? 0;

        results.push({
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
        });
      }
      await client!.getStats();
      statusEl.textContent = `dicebench: benchmark done (${mode}, ${counts.join(',')})`;
      return results;
    },
    async runTier2Benchmark(counts: number[], steps = 60, seed = 2027) {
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
      statusEl.textContent = `dicebench: tier2 benchmark done (${counts.join(',')})`;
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
        const base = i * TRANSFORM_STRIDE;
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

  (globalThis as unknown as { __diceBench?: DiceBenchApi }).__diceBench = api;
  await api.init('worker');
  return api;
}
