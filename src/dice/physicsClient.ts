import { DicePhysicsEngine, type PhysicsEngineStats, type PhysicsOptimizationOptions, type ReshapeRequest, type ReshapeResult, type SpawnDieSpec } from './physicsCore.ts';
import type { DicePhysicsFrame, DieType } from './handoff.ts';
import { DiceFrameDriver } from './frameDriver.ts';
import {
  getSlotTransferList,
  type StepTrace,
  type TransferBufferSlot,
  type WorkerRequest,
  type WorkerResponse,
  type HullBudgetStatus,
} from './physicsWorker.ts';
import { setHeroDieCap } from '../game/core/diceFlow.ts';
import { HERO_DIE_CAP_DEFAULT, HERO_DIE_CAP_MAX, HERO_DIE_CAP_MIN } from './handoff.ts';
import type { PerfGuardWorkerStats } from './perfGuard.ts';

export type PhysicsMode = 'worker' | 'main';

export interface StepBatchResult {
  frame: DicePhysicsFrame;
  stepTimesMs: number[];
  sleepRatios: number[];
  settledCounts: number[];
  trace?: StepTrace;
}

type PendingResolver = {
  resolve: (res: WorkerResponse) => void;
  reject: (err: Error) => void;
};

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

/**
 * Unified async client for Rapier dice physics.
 * Uses a dedicated Web Worker with an autonomous 60 Hz loop and zero-copy pooled
 * transfer buffers by default, with a deterministic main-thread fallback.
 */
export class DicePhysicsClient {
  readonly mode: PhysicsMode;
  private worker: Worker | null = null;
  private mainEngine: DicePhysicsEngine | null = null;
  private mainDriver: DiceFrameDriver | null = null;
  private mainLoopTimer: ReturnType<typeof setTimeout> | null = null;
  private mainLoopRunning = false;
  private mainLastWakeMs = 0;
  private mainAccSec = 0;
  private mainDroppedSec = 0;
  private nextId = 1;
  private pending = new Map<number, PendingResolver>();
  private initialized = false;
  private onSnapshot: ((frame: DicePhysicsFrame, sentAtMs: number) => void) | null = null;
  private activeSlot: TransferBufferSlot | null = null;
  private lastFrame: DicePhysicsFrame | null = null;
  private lastStats: PhysicsEngineStats | null = null;
  private renderCapLimit = HERO_DIE_CAP_MAX;
  readonly guardWorkerStats: PerfGuardWorkerStats = {
    workerMeanStepMs: 0,
    workerP95StepMs: 0,
    ticksPerSec: 0,
    droppedSeconds: 0,
    eventRingOverflows: 0,
    heroDieCap: HERO_DIE_CAP_DEFAULT,
  };

  private recordFrame(frame: DicePhysicsFrame): void {
    this.lastFrame = frame;
    const w = this.guardWorkerStats;
    w.workerMeanStepMs = frame.workerMeanStepMs ?? w.workerMeanStepMs;
    w.workerP95StepMs = frame.workerP95StepMs ?? w.workerP95StepMs;
    w.ticksPerSec = frame.ticksPerSec ?? w.ticksPerSec;
    w.droppedSeconds = frame.droppedSeconds ?? w.droppedSeconds;
    w.eventRingOverflows = frame.eventRingOverflows ?? w.eventRingOverflows;
    w.heroDieCap = frame.heroDieCap;
  }

  constructor(mode: PhysicsMode = 'worker') {
    this.mode = mode;
  }

  private recycleSlot(slot: TransferBufferSlot | null): void {
    if (!slot || !this.worker) return;
    if (slot.prevTransforms.buffer.byteLength === 0) return;
    const transfer = getSlotTransferList(slot);
    this.worker.postMessage({ id: 0, kind: 'recycleBuffers', slot } satisfies WorkerRequest, transfer);
  }

  private adoptSlot(slot?: TransferBufferSlot): void {
    if (!slot) return;
    const prev = this.activeSlot;
    this.activeSlot = slot;
    if (prev && prev !== slot) {
      this.recycleSlot(prev);
    }
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.mode === 'worker' && typeof Worker !== 'undefined') {
      const worker = new Worker(new URL('./physicsWorker.ts', import.meta.url), { type: 'module' });
      worker.addEventListener('message', (ev: MessageEvent<WorkerResponse>) => {
        const res = ev.data;
        if (res.ok && res.kind === 'snapshot') {
          this.adoptSlot(res.slot);
          this.recordFrame(res.frame);
          this.onSnapshot?.(res.frame, res.sentAtMs);
          return;
        }
        if (res.ok && (res.kind === 'frame' || res.kind === 'batch')) {
          this.adoptSlot(res.slot);
          this.recordFrame(res.frame);
        }
        if (res.ok && res.kind === 'stats') {
          this.lastStats = res.stats;
        }
        const entry = this.pending.get(res.id);
        if (!entry) return;
        this.pending.delete(res.id);
        if (!res.ok) {
          entry.reject(new Error(res.error));
        } else {
          entry.resolve(res);
        }
      });
      worker.addEventListener('error', (ev: ErrorEvent) => {
        const err = new Error(ev.message || 'Physics worker error');
        for (const [, p] of this.pending) p.reject(err);
        this.pending.clear();
      });
      this.worker = worker;
      await this.send({ kind: 'init' });
    } else {
      this.mainEngine = new DicePhysicsEngine('main');
      await this.mainEngine.init();
      this.mainDriver = new DiceFrameDriver(this.mainEngine);
    }
    this.initialized = true;
  }

  private send(req: DistributiveOmit<WorkerRequest, 'id'>): Promise<WorkerResponse> {
    if (!this.worker) throw new Error('Worker not initialized');
    const id = this.nextId++;
    return new Promise<WorkerResponse>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker!.postMessage({ ...req, id } as WorkerRequest);
    });
  }

  async startLoop(onSnapshot: (frame: DicePhysicsFrame, sentAtMs: number) => void): Promise<void> {
    this.onSnapshot = onSnapshot;
    if (this.worker) {
      await this.send({ kind: 'startLoop' });
      return;
    }
    if (!this.mainEngine || !this.mainDriver) return;
    if (this.mainLoopRunning) return;
    this.mainLoopRunning = true;
    this.mainLastWakeMs = performance.now();
    this.mainAccSec = 0;
    this.mainDroppedSec = 0;
    onSnapshot(this.mainDriver.stepTicks(0, 1), performance.now());
    const FIXED_DT = 1 / 60;
    const wake = () => {
      this.mainLoopTimer = null;
      if (!this.mainLoopRunning || !this.mainDriver || !this.mainEngine) return;
      const now = performance.now();
      this.mainAccSec += Math.max(0, (now - this.mainLastWakeMs) / 1000);
      this.mainLastWakeMs = now;
      let ticks = 0;
      while (this.mainAccSec >= FIXED_DT && ticks < 4) {
        this.mainAccSec -= FIXED_DT;
        ticks += 1;
      }
      if (this.mainAccSec >= FIXED_DT) {
        const drop = Math.floor(this.mainAccSec / FIXED_DT) * FIXED_DT;
        this.mainDroppedSec += drop;
        this.mainAccSec -= drop;
      }
      this.mainEngine.setLoopTelemetry(60, this.mainDroppedSec);
      if (ticks > 0) {
        this.onSnapshot?.(this.mainDriver.stepTicks(ticks, 1), performance.now());
      }
      this.mainLoopTimer = setTimeout(wake, Math.max(1, Math.round((FIXED_DT - this.mainAccSec) * 1000)));
    };
    this.mainLoopTimer = setTimeout(wake, 16);
  }

  async stopLoop(): Promise<void> {
    this.onSnapshot = null;
    if (this.worker) {
      await this.send({ kind: 'stopLoop' });
      return;
    }
    this.mainLoopRunning = false;
    if (this.mainLoopTimer !== null) {
      clearTimeout(this.mainLoopTimer);
      this.mainLoopTimer = null;
    }
  }

  async reset(): Promise<void> {
    if (this.worker) {
      await this.send({ kind: 'reset' });
    } else {
      this.mainEngine?.reset();
      this.mainDriver?.reset();
    }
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
      const res = await this.send({ kind: 'setHeroDieCap', cap: clamped });
      if (res.ok && res.kind === 'ack' && typeof res.value === 'number') {
        return setHeroDieCap(res.value);
      }
    } else if (this.mainEngine) {
      return this.mainEngine.setHeroDieCap(clamped);
    }
    return clamped;
  }

  getRenderCapLimit(): number {
    return this.renderCapLimit;
  }

  getEngineAutoTuneCap(): number {
    if (this.mainEngine) return this.mainEngine.getEngineAutoTuneCap();
    return this.lastFrame?.engineAutoTuneCap ?? HERO_DIE_CAP_DEFAULT;
  }

  getEffectiveCap(): number {
    return Math.min(this.getRenderCapLimit(), this.getEngineAutoTuneCap());
  }

  async setRenderCapLimit(limit: number): Promise<number> {
    if (Number.isFinite(limit)) {
      this.renderCapLimit = Math.max(HERO_DIE_CAP_MIN, Math.min(HERO_DIE_CAP_MAX, Math.round(limit)));
    }
    const sent = this.renderCapLimit;
    if (this.worker) {
      const res = await this.send({ kind: 'setRenderCapLimit', limit: Number.isFinite(limit) ? sent : limit });
      if (res.ok && res.kind === 'ack' && typeof res.value === 'number') {
        return res.value;
      }
      return sent;
    }
    if (this.mainEngine) {
      return this.mainEngine.setRenderCapLimit(limit);
    }
    return this.getEffectiveCap();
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

  /** Reads the hull budget, and optionally forces it (null resumes auto-tuning) or moves the focus point. */
  async hullBudget(budget?: number | null, focus?: [number, number, number]): Promise<HullBudgetStatus> {
    if (this.worker) {
      const res = await this.send({ kind: 'hullBudget', budget, focus });
      if (res.ok && res.kind === 'hullBudget') return res.status;
      throw new Error('Unexpected worker response for hullBudget');
    }
    if (!this.mainEngine) throw new Error('Main engine not initialized');
    if (budget !== undefined) this.mainEngine.forceHullBudget(budget);
    if (focus) this.mainEngine.setHullFocusPoint(focus[0], focus[1], focus[2]);
    const st = this.mainEngine.getStats();
    return { hullBudget: st.hullBudget, hullBodiesActive: st.hullBodiesActive, hullBudgetForced: st.hullBudgetForced };
  }

  async reshapeDice(requests: readonly ReshapeRequest[], seed?: number): Promise<ReshapeResult> {
    if (this.worker) {
      const res = await this.send({ kind: 'reshape', requests: [...requests], seed });
      if (res.ok && res.kind === 'reshape') return res.result;
      throw new Error('Unexpected worker response for reshape');
    }
    if (!this.mainEngine) throw new Error('Main engine not initialized');
    return this.mainEngine.reshapeDice(requests, seed);
  }

  async step(): Promise<DicePhysicsFrame> {
    if (this.worker) {
      const res = await this.send({ kind: 'step' });
      if (res.ok && res.kind === 'frame') return res.frame;
      throw new Error('Unexpected worker response for step');
    }
    if (!this.mainEngine) throw new Error('Main engine not initialized');
    return this.mainEngine.step();
  }

  async advance(frameDtSeconds: number): Promise<DicePhysicsFrame> {
    if (this.worker) {
      const res = await this.send({ kind: 'advance', frameDtSeconds });
      if (res.ok && res.kind === 'frame') return res.frame;
      throw new Error('Unexpected worker response for advance');
    }
    if (!this.mainDriver) throw new Error('Main driver not initialized');
    return this.mainDriver.advance(frameDtSeconds);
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
    this.onSnapshot = null;
    this.activeSlot = null;
    if (this.mainLoopTimer !== null) {
      clearTimeout(this.mainLoopTimer);
      this.mainLoopTimer = null;
    }
    this.mainLoopRunning = false;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.mainEngine) {
      this.mainEngine.reset();
      this.mainEngine = null;
    }
    this.mainDriver = null;
    this.pending.clear();
    this.initialized = false;
  }
}
