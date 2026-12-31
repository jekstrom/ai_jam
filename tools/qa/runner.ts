import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { ToolExecutionError } from '../core/types.ts';
import { loadAdapter, type AdapterLoadContext } from './adapters.ts';
import { aggregate, playRun, type RunRecord, type SimulationReport } from './simulate.ts';
import type { PolicySpec } from './policies.ts';
import type { WorkerJob, WorkerReply } from './worker.ts';

export interface SimulateRequest {
  adapterRef: string;
  loadContext: AdapterLoadContext;
  seeds: number[];
  masterSeed: number;
  workers: number;
  maxActions: number;
  policy: PolicySpec;
  config: unknown;
  outlierZ: number;
}

export function defaultWorkerCount(seeds: number): number {
  return Math.max(1, Math.min(availableParallelism(), seeds, 8));
}

function runInWorker(job: WorkerJob): Promise<RunRecord[]> {
  return new Promise((resolvePromise, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { workerData: job });
    let settled = false;
    worker.on('message', (msg: WorkerReply) => {
      settled = true;
      if (msg.ok) resolvePromise(msg.records);
      else reject(new ToolExecutionError('INTERNAL_ERROR', `Simulation worker failed: ${msg.message}`));
    });
    worker.on('error', (err) => {
      settled = true;
      reject(new ToolExecutionError('INTERNAL_ERROR', `Simulation worker error: ${err.message}`));
    });
    worker.on('exit', (code) => {
      if (!settled) reject(new ToolExecutionError('INTERNAL_ERROR', `Simulation worker exited with code ${code}`));
    });
  });
}

/**
 * Run all seeds, split round-robin across worker threads. Each run is fully determined by
 * (masterSeed, runSeed, policy, config), so the result does not depend on the worker count.
 */
export async function simulate(req: SimulateRequest): Promise<SimulationReport> {
  // Validate adapter and config in the main thread first for clean structured errors.
  const adapter = await loadAdapter(req.adapterRef, req.loadContext);
  const parsedConfig = adapter.configSchema.safeParse(req.config ?? {});
  if (!parsedConfig.success) {
    throw new ToolExecutionError('INVALID_INPUT', `Invalid adapter config: ${parsedConfig.error.issues[0]?.message ?? 'invalid'}`, {
      path: 'config',
      details: { issues: parsedConfig.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
    });
  }
  // Validate the policy (e.g. scripted actions) early.
  playRun(adapter, req.seeds[0] ?? 1, req.masterSeed, { maxActions: 1, policy: req.policy, config: parsedConfig.data });

  const workers = Math.max(1, Math.min(req.workers, req.seeds.length));
  const options = { maxActions: req.maxActions, policy: req.policy, config: parsedConfig.data };
  let records: RunRecord[];
  if (workers === 1) {
    records = req.seeds.map((seed) => playRun(adapter, seed, req.masterSeed, options).record);
  } else {
    const chunks: number[][] = Array.from({ length: workers }, () => []);
    req.seeds.forEach((seed, i) => chunks[i % workers].push(seed));
    const results = await Promise.all(
      chunks
        .filter((c) => c.length > 0)
        .map((seeds) =>
          runInWorker({
            adapterRef: req.adapterRef,
            loadContext: req.loadContext,
            seeds,
            masterSeed: req.masterSeed,
            options,
          }),
        ),
    );
    records = results.flat();
  }

  return aggregate(records, {
    adapter: adapter.id,
    policy: req.policy,
    masterSeed: req.masterSeed,
    workers,
    maxActions: req.maxActions,
    config: parsedConfig.data,
    outlierZ: req.outlierZ,
  });
}
