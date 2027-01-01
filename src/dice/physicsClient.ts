import { DicePhysicsEngine, type PhysicsEngineStats, type PhysicsOptimizationOptions, type SpawnDieSpec } from './physicsCore.ts';
import type { DicePhysicsFrame, DieType } from './handoff.ts';
import { DiceFrameDriver } from './frameDriver.ts';
import type { StepTrace, WorkerRequest, WorkerResponse } from './physicsWorker.ts';
import { setHeroDieCap } from '../game/core/diceFlow.ts';

export type PhysicsMode = 'worker' | 'main';
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type WorkerPayload = DistributiveOmit<WorkerRequest, 'id'>;

export interface StepBatchResult {
  trace?: StepTrace;
  frame: DicePhysicsFrame;
  stepTimesMs: number[];
  sleepRatios: number[];
  settledCounts: number[];
}

/**
 * Main-thread client for Rapier dice physics.
 * Defaults to a Web Worker using transferable ArrayBuffers (no SharedArrayBuffer),
 * with a direct main-thread fallback for comparison benchmarks or restricted environments.
 */
export class DicePhysicsClient {
  readonly mode: PhysicsMode;
  private worker: Worker | null = null;
  private mainEngine: DicePhysicsEngine | null = null;
  private mainDriver: DiceFrameDriver | null = null;
  private nextReqId = 1;
  private pending = new Map<number, { resolve: (r: WorkerResponse) => void; reject: (e: Error) => void }>();
  private lastFrame: DicePhysicsFrame | null = null;
  private lastStats: PhysicsEngineStats | null = null;

  constructor(mode: PhysicsMode = 'worker') {
    this.mode = mode;
  }

  async init(): Promise<void> {
    if (this.mode === 'worker' && typeof Worker !== 'undefined') {
      this.worker = new Worker(new URL('./physicsWorker.ts', import.meta.url), { type: 'module' });
      this.worker.addEventListener('message', (ev: MessageEvent<WorkerResponse>) => {
        const res = ev.data;
        const slot = this.pending.get(res.id);
        if (!slot) return;
        this.pending.delete(res.id);
        if (res.ok) {
          slot.resolve(res);
        } else {
          slot.reject(new Error(res.error));
        }
      });
      this.worker.addEventListener('error', (ev) => {
        const err = new Error(ev.message || 'Physics worker error');
        for (const [, slot] of this.pending) {
          slot.reject(err);
        }
        this.pending.clear();
      });
      await this.send({ kind: 'init' });
    } else {
      this.mainEngine = new DicePhysicsEngine('main');
      await this.mainEngine.init();
      this.mainDriver = new DiceFrameDriver(this.mainEngine);
    }
  }

  private send(req: WorkerPayload): Promise<WorkerResponse> {
    if (!this.worker) return Promise.reject(new Error('Worker not initialized'));
    const id = this.nextReqId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker!.postMessage({ ...req, id });
    });
  }

  async reset(): Promise<void> {
    if (this.worker) {
      await this.send({ kind: 'reset' });
    } else {
      this.mainEngine?.reset();
      this.mainDriver?.reset();
    }
    this.lastFrame = null;
  }

  async setOptions(options: Partial<PhysicsOptimizationOptions>): Promise<void> {
    if (this.worker) {
      await this.send({ kind: 'setOptions', options });
    } else {
      this.mainEngine?.setOptions(options);
    }
  }

  async setAutoTune(enabled: boolean): Promise<void> {
    if (this.worker) {
      await this.send({ kind: 'setAutoTune', enabled });
    } else {
      this.mainEngine?.setAutoTune(enabled);
    }
  }

  async setHeroDieCap(cap: number): Promise<number> {
    const clamped = setHeroDieCap(cap);
    if (this.worker) {
      await this.send({ kind: 'setHeroDieCap', cap: clamped });
    } else {
      this.mainEngine?.setHeroDieCap(clamped);
    }
    return clamped;
  }

  async spawn(specs: SpawnDieSpec[], seed = 1337, capOverride?: number): Promise<void> {
    if (this.worker) {
      await this.send({ kind: 'spawn', specs, seed, capOverride });
    } else {
      this.mainEngine?.spawnDice(specs, seed, capOverride);
    }
  }

  async spawnTier2(count: number, type: DieType, x = 0, z = 0, seed = 1337): Promise<void> {
    if (this.worker) {
      await this.send({ kind: 'spawnTier2', count, type, x, z, seed });
    } else {
      this.mainEngine?.spawnTier2Burst(count, type, x, z, seed);
    }
  }

  async carve(x: number, z: number, radius: number, seed = 1337): Promise<void> {
    if (this.worker) {
      await this.send({ kind: 'carve', x, z, radius, seed });
    } else {
      this.mainEngine?.carveCrater(x, z, radius, 0, 'd6', seed);
    }
  }

  async step(): Promise<DicePhysicsFrame> {
    if (this.worker) {
      const res = await this.send({ kind: 'step' });
      if (res.ok && res.kind === 'frame') {
        this.lastFrame = res.frame;
        return res.frame;
      }
      throw new Error('Unexpected worker response for step');
    }
    const frame = this.mainEngine!.step();
    this.lastFrame = frame;
    return frame;
  }

  /** Advances by a rendered frame's elapsed time using fixed 60 Hz ticks and returns interpolation alpha. */
  async advance(frameDtSeconds: number): Promise<DicePhysicsFrame> {
    if (this.worker) {
      const res = await this.send({ kind: 'advance', frameDtSeconds });
      if (res.ok && res.kind === 'frame') {
        this.lastFrame = res.frame;
        return res.frame;
      }
      throw new Error('Unexpected worker response for advance');
    }
    const frame = this.mainDriver!.advance(frameDtSeconds);
    this.lastFrame = frame;
    return frame;
  }

  async stepBatch(
    steps: number,
    bursts?: { burstSpecs: SpawnDieSpec[][]; burstIntervalSteps: number; seed: number; capOverride?: number; trace?: boolean },
  ): Promise<StepBatchResult> {
    if (this.worker) {
      const res = await this.send({
        kind: 'stepBatch',
        steps,
        ...(bursts ?? {}),
      });
      if (res.ok && res.kind === 'batch') {
        this.lastFrame = res.frame;
        return {
          frame: res.frame,
          stepTimesMs: res.stepTimesMs,
          sleepRatios: res.sleepRatios,
          settledCounts: res.settledCounts,
          ...(res.trace ? { trace: res.trace } : {}),
        };
      }
      throw new Error('Unexpected worker response for stepBatch');
    }
    const n = Math.max(1, Math.trunc(steps));
    const stepTimesMs: number[] = new Array(n);
    const sleepRatios: number[] = new Array(n);
    const settledCounts: number[] = new Array(n);
    let lastFrame!: DicePhysicsFrame;
    let nextBurst = 0;
    const bSpecs = bursts?.burstSpecs ?? [];
    const bInt = Math.max(1, Math.trunc(bursts?.burstIntervalSteps ?? 20));
    for (let i = 0; i < n; i++) {
      if (nextBurst < bSpecs.length && i === nextBurst * bInt) {
        this.mainEngine!.spawnDice(bSpecs[nextBurst], (bursts?.seed ?? 2027) + nextBurst * 97, bursts?.capOverride);
        nextBurst += 1;
      }
      lastFrame = this.mainEngine!.step();
      stepTimesMs[i] = lastFrame.stepMs;
      sleepRatios[i] = lastFrame.count > 0 ? lastFrame.sleepingCount / lastFrame.count : 1;
      let sCount = 0;
      for (let j = 0; j < lastFrame.count; j++) {
        if (lastFrame.settled[j] === 1) sCount += 1;
      }
      settledCounts[i] = sCount;
    }
    this.lastFrame = lastFrame;
    return { frame: lastFrame, stepTimesMs, sleepRatios, settledCounts };
  }

  async getStats(): Promise<PhysicsEngineStats> {
    if (this.worker) {
      const res = await this.send({ kind: 'getStats' });
      if (res.ok && res.kind === 'stats') {
        this.lastStats = res.stats;
        return res.stats;
      }
      throw new Error('Unexpected worker response for getStats');
    }
    const stats = this.mainEngine!.getStats();
    this.lastStats = stats;
    return stats;
  }

  getCachedStats(): PhysicsEngineStats | null {
    if (this.mainEngine) return this.mainEngine.getStats();
    return this.lastStats;
  }

  getLastFrame(): DicePhysicsFrame | null {
    return this.lastFrame;
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pending.clear();
  }
}
