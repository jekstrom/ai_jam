import {
  DicePhysicsEngine,
  type PhysicsEngineStats,
  type PhysicsOptimizationOptions,
  type SpawnDieSpec,
} from './physicsCore.ts';
import type { DicePhysicsFrame, DieType } from './handoff.ts';
import { DiceFrameDriver } from './frameDriver.ts';

export type WorkerRequest =
  | { id: number; kind: 'init' }
  | { id: number; kind: 'reset' }
  | { id: number; kind: 'setOptions'; options: Partial<PhysicsOptimizationOptions> }
  | { id: number; kind: 'setAutoTune'; enabled: boolean }
  | { id: number; kind: 'setHeroDieCap'; cap: number }
  | { id: number; kind: 'spawn'; specs: SpawnDieSpec[]; seed: number; capOverride?: number }
  | { id: number; kind: 'spawnTier2'; count: number; type: DieType; x: number; z: number; seed: number }
  | { id: number; kind: 'carve'; x: number; z: number; radius: number; seed: number }
  | { id: number; kind: 'step' }
  | { id: number; kind: 'advance'; frameDtSeconds: number }
  | { id: number; kind: 'stepBatch'; steps: number; burstSpecs?: SpawnDieSpec[][]; burstIntervalSteps?: number; seed?: number; capOverride?: number; trace?: boolean }
  | { id: number; kind: 'getStats' };

export type WorkerResponse =
  | { id: number; ok: true; kind: 'ack'; value?: number }
  | { id: number; ok: true; kind: 'frame'; frame: DicePhysicsFrame }
  | { id: number; ok: true; kind: 'batch'; frame: DicePhysicsFrame; stepTimesMs: number[]; sleepRatios: number[]; settledCounts: number[]; trace?: StepTrace }
  | { id: number; ok: true; kind: 'stats'; stats: PhysicsEngineStats }
  | { id: number; ok: false; error: string };

export interface StepTrace {
  spawnMs: number[];
  fullStepMs: number[];
  spawned: number[];
}

const engine = new DicePhysicsEngine('worker');
const driver = new DiceFrameDriver(engine);

/**
 * Clones only the active slices into tightly-sized transferable buffers so the engine's
 * internal pools stay intact across steps (zero SharedArrayBuffer, works without COOP/COEP).
 */
function cloneForTransfer(frame: DicePhysicsFrame): { cloned: DicePhysicsFrame; transfer: ArrayBuffer[] } {
  const prevTransforms = new Float32Array(frame.prevTransforms);
  const transforms = new Float32Array(frame.transforms);
  const faceBucket = new Uint16Array(frame.faceBucket);
  const types = new Uint8Array(frame.types);
  const ids = new Uint32Array(frame.ids);
  const settled = new Uint8Array(frame.settled);
  const resultMantissa = new Float64Array(frame.resultMantissa);
  const resultExp10 = new Float64Array(frame.resultExp10);
  const settledTransforms = new Float32Array(frame.settledTransforms);
  const settledFaces = new Uint16Array(frame.settledFaces);

  const cloned: DicePhysicsFrame = {
    ...frame,
    prevTransforms,
    transforms,
    faceBucket,
    types,
    ids,
    settled,
    resultMantissa,
    resultExp10,
    settledTransforms,
    settledFaces,
  };
  return {
    cloned,
    transfer: [
      prevTransforms.buffer,
      transforms.buffer,
      faceBucket.buffer,
      types.buffer,
      ids.buffer,
      settled.buffer,
      resultMantissa.buffer,
      resultExp10.buffer,
      settledTransforms.buffer,
      settledFaces.buffer,
    ],
  };
}

self.addEventListener('message', async (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  try {
    switch (req.kind) {
      case 'init': {
        await engine.init();
        self.postMessage({ id: req.id, ok: true, kind: 'ack' } satisfies WorkerResponse);
        break;
      }
      case 'reset': {
        engine.reset();
        driver.reset();
        self.postMessage({ id: req.id, ok: true, kind: 'ack' } satisfies WorkerResponse);
        break;
      }
      case 'setOptions': {
        engine.setOptions(req.options);
        self.postMessage({ id: req.id, ok: true, kind: 'ack' } satisfies WorkerResponse);
        break;
      }
      case 'setAutoTune': {
        engine.setAutoTune(req.enabled);
        self.postMessage({ id: req.id, ok: true, kind: 'ack' } satisfies WorkerResponse);
        break;
      }
      case 'setHeroDieCap': {
        const cap = engine.setHeroDieCap(req.cap);
        self.postMessage({ id: req.id, ok: true, kind: 'ack', value: cap } satisfies WorkerResponse);
        break;
      }
      case 'spawn': {
        engine.spawnDice(req.specs, req.seed, req.capOverride);
        self.postMessage({ id: req.id, ok: true, kind: 'ack' } satisfies WorkerResponse);
        break;
      }
      case 'spawnTier2': {
        const spawned = engine.spawnTier2Burst(req.count, req.type, req.x, req.z, req.seed);
        self.postMessage({ id: req.id, ok: true, kind: 'ack', value: spawned } satisfies WorkerResponse);
        break;
      }
      case 'carve': {
        engine.carveCrater(req.x, req.z, req.radius, 0, 'd6', req.seed);
        self.postMessage({ id: req.id, ok: true, kind: 'ack' } satisfies WorkerResponse);
        break;
      }
      case 'advance': {
        const frame = driver.advance(req.frameDtSeconds);
        const { cloned, transfer } = cloneForTransfer(frame);
        self.postMessage({ id: req.id, ok: true, kind: 'frame', frame: cloned } satisfies WorkerResponse, { transfer });
        break;
      }
      case 'step': {
        const frame = engine.step();
        const { cloned, transfer } = cloneForTransfer(frame);
        self.postMessage({ id: req.id, ok: true, kind: 'frame', frame: cloned } satisfies WorkerResponse, { transfer });
        break;
      }
      case 'stepBatch': {
        const steps = Math.max(1, Math.trunc(req.steps));
        const stepTimesMs: number[] = new Array(steps);
        const sleepRatios: number[] = new Array(steps);
        const settledCounts: number[] = new Array(steps);
        const bursts = req.burstSpecs ?? [];
        const interval = Math.max(1, Math.trunc(req.burstIntervalSteps ?? 20));
        let nextBurstIdx = 0;
        let lastFrame!: DicePhysicsFrame;
        const trace: StepTrace | undefined = req.trace ? { spawnMs: [], fullStepMs: [], spawned: [] } : undefined;

        for (let i = 0; i < steps; i++) {
          let spawned = 0;
          const spawnStart = req.trace ? performance.now() : 0;
          if (nextBurstIdx < bursts.length && i === nextBurstIdx * interval) {
            spawned = bursts[nextBurstIdx].length;
            engine.spawnDice(bursts[nextBurstIdx], (req.seed ?? 2027) + nextBurstIdx * 97, req.capOverride);
            nextBurstIdx += 1;
          }
          const stepStart = req.trace ? performance.now() : 0;
          lastFrame = engine.step();
          if (trace) {
            trace.spawnMs.push(stepStart - spawnStart);
            trace.fullStepMs.push(performance.now() - stepStart);
            trace.spawned.push(spawned);
          }
          stepTimesMs[i] = lastFrame.stepMs;
          sleepRatios[i] = lastFrame.count > 0 ? lastFrame.sleepingCount / lastFrame.count : 1;
          let sCount = 0;
          for (let j = 0; j < lastFrame.count; j++) {
            if (lastFrame.settled[j] === 1) sCount += 1;
          }
          settledCounts[i] = sCount;
        }
        const { cloned, transfer } = cloneForTransfer(lastFrame);
        self.postMessage(
          {
            id: req.id,
            ok: true,
            kind: 'batch',
            frame: cloned,
            stepTimesMs,
            sleepRatios,
            settledCounts,
            ...(trace ? { trace } : {}),
          } satisfies WorkerResponse,
          { transfer },
        );
        break;
      }
      case 'getStats': {
        const stats = engine.getStats();
        self.postMessage({ id: req.id, ok: true, kind: 'stats', stats } satisfies WorkerResponse);
        break;
      }
    }
  } catch (err) {
    self.postMessage({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies WorkerResponse);
  }
});
