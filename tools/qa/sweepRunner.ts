import { Worker } from 'node:worker_threads';
import { ToolExecutionError } from '../core/types.ts';
import type { SweepCombo, SweepComboDimension } from './adapter.ts';
import { loadAdapter, loadEntries, type AdapterLoadContext } from './adapters.ts';
import { createPolicy, type PolicySpec } from './policies.ts';
import {
  aggregateSweep,
  resolveComboDimensions,
  sampleCombo,
  type SweepReport,
  type SweepRunOptions,
  type SweepRunResult,
} from './sweep.ts';
import type { SweepWorkerJob, SweepWorkerMessage } from './sweepWorker.ts';

export interface SweepRequest {
  adapterRef: string;
  loadContext: AdapterLoadContext;
  seeds: number[];
  masterSeed: number;
  workers: number;
  stepBudget: number;
  maxWallMsPerRun: number;
  policy: PolicySpec;
  config: unknown;
  comboPool?: readonly SweepComboDimension[];
  fixedCombo?: SweepCombo;
}

/**
 * Run one chunk of seeds in a worker thread guarded by a SharedArrayBuffer watchdog.
 * If a run freezes inside synchronous adapter code past maxWallMsPerRun, the worker
 * is terminated, that exact seed + combo is recorded as hang_wall_clock, and a fresh
 * worker finishes any unbatched prior seeds plus the remaining seeds in the chunk.
 */
async function runChunkWithWatchdog(
  adapterRef: string,
  loadContext: AdapterLoadContext,
  seeds: number[],
  masterSeed: number,
  options: SweepRunOptions,
): Promise<SweepRunResult[]> {
  const resultsBySeed = new Map<number, SweepRunResult>();
  let pending = [...seeds];

  while (pending.length > 0) {
    const outcome = await runSingleWorkerAttempt(adapterRef, loadContext, pending, masterSeed, options);
    for (const r of outcome.completed) resultsBySeed.set(r.seed, r);
    if (outcome.timedOutIndex !== null) {
      const hungSeed = pending[outcome.timedOutIndex];
      const combo = sampleCombo(options.dimensions, masterSeed, hungSeed, options.fixedCombo);
      resultsBySeed.set(hungSeed, {
        seed: hungSeed,
        combo,
        status: 'incomplete',
        win: false,
        reachedEnding: false,
        actions: 0,
        gameTimeSeconds: null,
        location: 'unknown',
        flags: ['hang_wall_clock'],
        flagStep: 0,
        flagDetail: `worker preempted after exceeding maxWallMsPerRun (${options.maxWallMsPerRun} ms)`,
      });
      pending = pending.filter((s) => !resultsBySeed.has(s));
    } else {
      break;
    }
  }

  return seeds.map((s) => resultsBySeed.get(s)!).filter(Boolean);
}

function runSingleWorkerAttempt(
  adapterRef: string,
  loadContext: AdapterLoadContext,
  seeds: number[],
  masterSeed: number,
  options: SweepRunOptions,
): Promise<{ completed: SweepRunResult[]; timedOutIndex: number | null }> {
  return new Promise((resolvePromise, reject) => {
    const progressBuffer = new SharedArrayBuffer(16);
    const idxView = new Int32Array(progressBuffer, 0, 2);
    const tsView = new Float64Array(progressBuffer, 8, 1);
    Atomics.store(idxView, 0, -1);

    const job: SweepWorkerJob = {
      adapterRef,
      loadContext,
      seeds,
      masterSeed,
      options,
      progressBuffer,
    };

    const worker = new Worker(new URL('./sweepWorker.ts', import.meta.url), { workerData: job });
    const completedByIndex = new Map<number, SweepRunResult>();
    let settled = false;

    const pollMs = Math.min(25, Math.max(5, Math.floor(options.maxWallMsPerRun / 4)));
    const watchdog = setInterval(() => {
      if (settled) return;
      const currentIdx = Atomics.load(idxView, 0);
      if (currentIdx >= 0 && !completedByIndex.has(currentIdx)) {
        const startedAt = tsView[0];
        if (startedAt > 0 && Date.now() - startedAt > options.maxWallMsPerRun) {
          settled = true;
          clearInterval(watchdog);
          const completed = [...completedByIndex.values()];
          void worker.terminate().finally(() => {
            resolvePromise({ completed, timedOutIndex: currentIdx });
          });
        }
      }
    }, pollMs);

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearInterval(watchdog);
      fn();
    };

    worker.on('message', (msg: SweepWorkerMessage) => {
      if (msg.type === 'batch') {
        for (const item of msg.items) completedByIndex.set(item.index, item.result);
      } else if (msg.type === 'done') {
        finish(() => {
          const completed = seeds.map((_, i) => completedByIndex.get(i)!).filter(Boolean);
          resolvePromise({ completed, timedOutIndex: null });
        });
      } else if (msg.type === 'error') {
        finish(() => reject(new ToolExecutionError('INTERNAL_ERROR', `Sweep worker failed: ${msg.message}`)));
      }
    });

    worker.on('error', (err) => {
      finish(() => reject(new ToolExecutionError('INTERNAL_ERROR', `Sweep worker error: ${err.message}`)));
    });

    worker.on('exit', (code) => {
      if (!settled) {
        finish(() => reject(new ToolExecutionError('INTERNAL_ERROR', `Sweep worker exited with code ${code}`)));
      }
    });
  });
}

export async function runSweep(req: SweepRequest): Promise<SweepReport> {
  const adapter = await loadAdapter(req.adapterRef, req.loadContext);
  const parsedConfig = adapter.configSchema.safeParse(req.config ?? {});
  if (!parsedConfig.success) {
    throw new ToolExecutionError(
      'INVALID_INPUT',
      `Invalid adapter config: ${parsedConfig.error.issues[0]?.message ?? 'invalid'}`,
      {
        path: 'config',
        details: { issues: parsedConfig.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
      },
    );
  }
  createPolicy(req.policy, adapter);

  const entries = await loadEntries(req.loadContext);
  const dimensions = resolveComboDimensions(
    adapter,
    parsedConfig.data,
    req.comboPool,
    entries.map((e) => e.id as string),
  );

  const workers = Math.max(1, Math.min(req.workers, req.seeds.length));
  const options: SweepRunOptions = {
    stepBudget: req.stepBudget,
    maxWallMsPerRun: req.maxWallMsPerRun,
    policy: req.policy,
    baseConfig: parsedConfig.data,
    dimensions,
    ...(req.fixedCombo ? { fixedCombo: req.fixedCombo } : {}),
  };

  const chunks: number[][] = Array.from({ length: workers }, () => []);
  req.seeds.forEach((seed, i) => chunks[i % workers].push(seed));

  const chunkResults = await Promise.all(
    chunks
      .filter((c) => c.length > 0)
      .map((chunkSeeds) =>
        runChunkWithWatchdog(req.adapterRef, req.loadContext, chunkSeeds, req.masterSeed, options),
      ),
  );

  return aggregateSweep(chunkResults.flat(), {
    adapterId: adapter.id,
    adapterRef: req.adapterRef,
    policy: req.policy,
    masterSeed: req.masterSeed,
    workers,
    stepBudget: req.stepBudget,
    maxWallMsPerRun: req.maxWallMsPerRun,
    config: parsedConfig.data,
  });
}
