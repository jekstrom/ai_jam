import { DicePhysicsEngine, type PhysicsEngineStats, type SpawnDieSpec } from './physicsCore.ts';
import type { DicePhysicsFrame } from './handoff.ts';

export type WorkerRequest =
  | { id: number; kind: 'init' }
  | { id: number; kind: 'reset' }
  | { id: number; kind: 'setAutoTune'; enabled: boolean }
  | { id: number; kind: 'setHeroDieCap'; cap: number }
  | { id: number; kind: 'spawn'; specs: SpawnDieSpec[]; seed: number; capOverride?: number }
  | { id: number; kind: 'step' }
  | { id: number; kind: 'stepBatch'; steps: number }
  | { id: number; kind: 'getStats' };

export type WorkerResponse =
  | { id: number; ok: true; kind: 'ack'; value?: number }
  | { id: number; ok: true; kind: 'frame'; frame: DicePhysicsFrame }
  | { id: number; ok: true; kind: 'batch'; frame: DicePhysicsFrame; stepTimesMs: number[]; sleepRatios: number[]; settledCounts: number[] }
  | { id: number; ok: true; kind: 'stats'; stats: PhysicsEngineStats }
  | { id: number; ok: false; error: string };

const engine = new DicePhysicsEngine('worker');

function postFrame(id: number, frame: DicePhysicsFrame): void {
  const msg: WorkerResponse = { id, ok: true, kind: 'frame', frame };
  self.postMessage(msg, {
    transfer: [
      frame.transforms.buffer,
      frame.types.buffer,
      frame.ids.buffer,
      frame.settled.buffer,
    ],
  });
}

self.addEventListener('message', async (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  try {
    switch (req.kind) {
      case 'init': {
        await engine.init();
        const msg: WorkerResponse = { id: req.id, ok: true, kind: 'ack' };
        self.postMessage(msg);
        break;
      }
      case 'reset': {
        engine.reset();
        const msg: WorkerResponse = { id: req.id, ok: true, kind: 'ack' };
        self.postMessage(msg);
        break;
      }
      case 'setAutoTune': {
        engine.setAutoTune(req.enabled);
        const msg: WorkerResponse = { id: req.id, ok: true, kind: 'ack' };
        self.postMessage(msg);
        break;
      }
      case 'setHeroDieCap': {
        const cap = engine.setCap(req.cap);
        const msg: WorkerResponse = { id: req.id, ok: true, kind: 'ack', value: cap };
        self.postMessage(msg);
        break;
      }
      case 'spawn': {
        engine.spawnDice(req.specs, req.seed, req.capOverride);
        const msg: WorkerResponse = { id: req.id, ok: true, kind: 'ack' };
        self.postMessage(msg);
        break;
      }
      case 'step': {
        const frame = engine.step();
        postFrame(req.id, frame);
        break;
      }
      case 'stepBatch': {
        const steps = Math.max(1, Math.trunc(req.steps));
        const stepTimesMs: number[] = new Array(steps);
        const sleepRatios: number[] = new Array(steps);
        const settledCounts: number[] = new Array(steps);
        let lastFrame!: DicePhysicsFrame;
        for (let i = 0; i < steps; i++) {
          lastFrame = engine.step();
          stepTimesMs[i] = lastFrame.stepMs;
          sleepRatios[i] = lastFrame.count > 0 ? lastFrame.sleepingCount / lastFrame.count : 1;
          let sCount = 0;
          for (let j = 0; j < lastFrame.count; j++) {
            if (lastFrame.settled[j] === 1) sCount += 1;
          }
          settledCounts[i] = sCount;
        }
        const msg: WorkerResponse = {
          id: req.id,
          ok: true,
          kind: 'batch',
          frame: lastFrame,
          stepTimesMs,
          sleepRatios,
          settledCounts,
        };
        self.postMessage(msg, {
          transfer: [
            lastFrame.transforms.buffer,
            lastFrame.types.buffer,
            lastFrame.ids.buffer,
            lastFrame.settled.buffer,
          ],
        });
        break;
      }
      case 'getStats': {
        const stats = engine.getStats();
        const msg: WorkerResponse = { id: req.id, ok: true, kind: 'stats', stats };
        self.postMessage(msg);
        break;
      }
    }
  } catch (err) {
    const msg: WorkerResponse = {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(msg);
  }
});
