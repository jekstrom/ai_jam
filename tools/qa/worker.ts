import { parentPort, workerData } from 'node:worker_threads';
import { loadAdapter, type AdapterLoadContext } from './adapters.ts';
import { playRun, type RunOptions, type RunRecord } from './simulate.ts';

export interface WorkerJob {
  adapterRef: string;
  loadContext: AdapterLoadContext;
  seeds: number[];
  masterSeed: number;
  options: RunOptions;
}

export type WorkerReply = { ok: true; records: RunRecord[] } | { ok: false; message: string };

async function main(): Promise<void> {
  const job = workerData as WorkerJob;
  try {
    const adapter = await loadAdapter(job.adapterRef, job.loadContext);
    const records = job.seeds.map((seed) => playRun(adapter, seed, job.masterSeed, job.options).record);
    parentPort?.postMessage({ ok: true, records } satisfies WorkerReply);
  } catch (err) {
    parentPort?.postMessage({ ok: false, message: err instanceof Error ? err.message : String(err) } satisfies WorkerReply);
  }
}

await main();
