import { parentPort, workerData } from 'node:worker_threads';
import { loadAdapter, type AdapterLoadContext } from './adapters.ts';
import { playSweepRun, type SweepRunOptions, type SweepRunResult } from './sweep.ts';

export interface SweepWorkerJob {
  adapterRef: string;
  loadContext: AdapterLoadContext;
  seeds: number[];
  masterSeed: number;
  options: SweepRunOptions;
  progressBuffer: SharedArrayBuffer;
}

export type SweepWorkerMessage =
  | { type: 'batch'; items: Array<{ index: number; result: SweepRunResult }> }
  | { type: 'done' }
  | { type: 'error'; message: string };

const BATCH_SIZE = 64;

async function main(): Promise<void> {
  const job = workerData as SweepWorkerJob;
  const idxView = new Int32Array(job.progressBuffer, 0, 2);
  const tsView = new Float64Array(job.progressBuffer, 8, 1);

  try {
    const adapter = await loadAdapter(job.adapterRef, job.loadContext);
    let batch: Array<{ index: number; result: SweepRunResult }> = [];
    for (let i = 0; i < job.seeds.length; i++) {
      tsView[0] = Date.now();
      Atomics.store(idxView, 0, i);
      const result = playSweepRun(adapter, job.seeds[i], job.masterSeed, job.options);
      batch.push({ index: i, result });
      if (batch.length >= BATCH_SIZE) {
        parentPort?.postMessage({ type: 'batch', items: batch } satisfies SweepWorkerMessage);
        batch = [];
      }
    }
    if (batch.length > 0) {
      parentPort?.postMessage({ type: 'batch', items: batch } satisfies SweepWorkerMessage);
    }
    Atomics.store(idxView, 0, -1);
    parentPort?.postMessage({ type: 'done' } satisfies SweepWorkerMessage);
  } catch (err) {
    Atomics.store(idxView, 0, -1);
    parentPort?.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    } satisfies SweepWorkerMessage);
  }
}

await main();
