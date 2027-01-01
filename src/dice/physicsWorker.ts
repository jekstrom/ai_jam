import {
  DicePhysicsEngine,
  type PhysicsEngineStats,
  type PhysicsOptimizationOptions,
  type ReshapeRequest,
  type ReshapeResult,
  type SpawnDieSpec,
} from './physicsCore.ts';
import {
  FLOATS_PER_DIE,
  HERO_DIE_CAP_MAX,
  type DicePhysicsFrame,
  type DieType,
} from './handoff.ts';
import { DiceFrameDriver } from './frameDriver.ts';

/** Pooled transferable typed-array packet ping-ponged between worker and main thread (zero per-frame alloc). */
export interface TransferBufferSlot {
  capacity: number;
  settledCapacity: number;
  prevTransforms: Float32Array;
  transforms: Float32Array;
  faceBucket: Uint16Array;
  types: Uint8Array;
  ids: Uint32Array;
  settled: Uint8Array;
  resultMantissa: Float64Array;
  resultExp10: Float64Array;
  settledTransforms: Float32Array;
  settledFaces: Uint16Array;
}

export type WorkerRequest =
  | { id: number; kind: 'init' }
  | { id: number; kind: 'reset' }
  | { id: number; kind: 'setOptions'; options: Partial<PhysicsOptimizationOptions> }
  | { id: number; kind: 'setAutoTune'; enabled: boolean }
  | { id: number; kind: 'setHeroDieCap'; cap: number }
  | { id: number; kind: 'setRenderCapLimit'; limit: number }
  | { id: number; kind: 'startLoop' }
  | { id: number; kind: 'stopLoop' }
  | { id: number; kind: 'recycleBuffers'; slot: TransferBufferSlot }
  | { id: number; kind: 'spawn'; specs: SpawnDieSpec[]; seed: number; capOverride?: number }
  | { id: number; kind: 'spawnTier2'; count: number; type: DieType; x: number; z: number; seed: number }
  | { id: number; kind: 'carve'; x: number; z: number; radius: number; seed: number }
  | { id: number; kind: 'reshape'; requests: ReshapeRequest[]; seed?: number }
  | { id: number; kind: 'hullBudget'; budget?: number | null; focus?: [number, number, number] }
  | { id: number; kind: 'step' }
  | { id: number; kind: 'advance'; frameDtSeconds: number }
  | { id: number; kind: 'stepBatch'; steps: number; burstSpecs?: SpawnDieSpec[][]; burstIntervalSteps?: number; seed?: number; capOverride?: number; trace?: boolean }
  | { id: number; kind: 'getStats' };

export type WorkerResponse =
  | { id: number; ok: true; kind: 'ack'; value?: number }
  | { id: number; ok: true; kind: 'frame'; frame: DicePhysicsFrame; slot?: TransferBufferSlot }
  | { id: number; ok: true; kind: 'snapshot'; frame: DicePhysicsFrame; slot: TransferBufferSlot; sentAtMs: number }
  | { id: number; ok: true; kind: 'batch'; frame: DicePhysicsFrame; slot?: TransferBufferSlot; stepTimesMs: number[]; sleepRatios: number[]; settledCounts: number[]; trace?: StepTrace }
  | { id: number; ok: true; kind: 'reshape'; result: ReshapeResult }
  | { id: number; ok: true; kind: 'hullBudget'; status: HullBudgetStatus }
  | { id: number; ok: true; kind: 'stats'; stats: PhysicsEngineStats }
  | { id: number; ok: false; error: string };

export interface HullBudgetStatus {
  hullBudget: number;
  hullBodiesActive: number;
  hullBudgetForced: boolean;
}

export interface StepTrace {
  spawnMs: number[];
  fullStepMs: number[];
  spawned: number[];
}

export function getSlotTransferList(slot: TransferBufferSlot): ArrayBuffer[] {
  return [
    slot.prevTransforms.buffer as ArrayBuffer,
    slot.transforms.buffer as ArrayBuffer,
    slot.faceBucket.buffer as ArrayBuffer,
    slot.types.buffer as ArrayBuffer,
    slot.ids.buffer as ArrayBuffer,
    slot.settled.buffer as ArrayBuffer,
    slot.resultMantissa.buffer as ArrayBuffer,
    slot.resultExp10.buffer as ArrayBuffer,
    slot.settledTransforms.buffer as ArrayBuffer,
    slot.settledFaces.buffer as ArrayBuffer,
  ];
}

function createTransferSlot(capacity: number, settledCapacity: number): TransferBufferSlot {
  const cap = Math.max(3072, capacity);
  const sCap = Math.max(HERO_DIE_CAP_MAX, settledCapacity);
  return {
    capacity: cap,
    settledCapacity: sCap,
    prevTransforms: new Float32Array(cap * FLOATS_PER_DIE),
    transforms: new Float32Array(cap * FLOATS_PER_DIE),
    faceBucket: new Uint16Array(cap),
    types: new Uint8Array(cap),
    ids: new Uint32Array(cap),
    settled: new Uint8Array(cap),
    resultMantissa: new Float64Array(cap),
    resultExp10: new Float64Array(cap),
    settledTransforms: new Float32Array(sCap * FLOATS_PER_DIE),
    settledFaces: new Uint16Array(sCap),
  };
}

function ensureSlotCapacity(slot: TransferBufferSlot, count: number, settledCount: number): TransferBufferSlot {
  if (count <= slot.capacity && settledCount <= slot.settledCapacity) {
    return slot;
  }
  return createTransferSlot(
    Math.max(slot.capacity, Math.ceil(count * 1.25)),
    Math.max(slot.settledCapacity, Math.ceil(settledCount * 1.25)),
  );
}

const engine = new DicePhysicsEngine('worker');
const driver = new DiceFrameDriver(engine);

// Pre-allocated transfer buffer pool (ownership alternates between worker and main thread).
const freeSlots: TransferBufferSlot[] = [
  createTransferSlot(3072, HERO_DIE_CAP_MAX),
  createTransferSlot(3072, HERO_DIE_CAP_MAX),
  createTransferSlot(3072, HERO_DIE_CAP_MAX),
];

function packFrameIntoPooledSlot(frame: DicePhysicsFrame): {
  cloned: DicePhysicsFrame;
  slot: TransferBufferSlot;
  transfer: ArrayBuffer[];
} {
  const rawSlot = freeSlots.pop() ?? createTransferSlot(frame.count, frame.newlySettledCount);
  const slot = ensureSlotCapacity(rawSlot, frame.count, frame.newlySettledCount);

  const count = frame.count;
  const settledCount = frame.newlySettledCount;

  if (count > 0) {
    slot.prevTransforms.set(frame.prevTransforms, 0);
    slot.transforms.set(frame.transforms, 0);
    slot.faceBucket.set(frame.faceBucket, 0);
    slot.types.set(frame.types, 0);
    slot.ids.set(frame.ids, 0);
    slot.settled.set(frame.settled, 0);
    slot.resultMantissa.set(frame.resultMantissa, 0);
    slot.resultExp10.set(frame.resultExp10, 0);
  }
  if (settledCount > 0) {
    slot.settledTransforms.set(frame.settledTransforms, 0);
    slot.settledFaces.set(frame.settledFaces, 0);
  }

  const cloned: DicePhysicsFrame = {
    ...frame,
    prevTransforms: slot.prevTransforms.subarray(0, count * FLOATS_PER_DIE),
    transforms: slot.transforms.subarray(0, count * FLOATS_PER_DIE),
    faceBucket: slot.faceBucket.subarray(0, count),
    types: slot.types.subarray(0, count),
    ids: slot.ids.subarray(0, count),
    settled: slot.settled.subarray(0, count),
    resultMantissa: slot.resultMantissa.subarray(0, count),
    resultExp10: slot.resultExp10.subarray(0, count),
    settledTransforms: slot.settledTransforms.subarray(0, settledCount * FLOATS_PER_DIE),
    settledFaces: slot.settledFaces.subarray(0, settledCount),
  };

  return { cloned, slot, transfer: getSlotTransferList(slot) };
}

// --- Autonomous fixed 60 Hz worker simulation loop (independent of render frames) ---
const FIXED_DT = 1 / 60;
const MAX_CATCHUP_TICKS = 4;
const TICK_TIME_RING = 128;

let loopRunning = false;
let loopTimer: ReturnType<typeof setTimeout> | null = null;
let lastWakeMs = 0;
let accumulatorSec = 0;
let droppedSeconds = 0;
const tickTimestamps = new Float64Array(TICK_TIME_RING);
let tickTimestampHead = 0;
let tickTimestampCount = 0;

function recordTickTimestamp(nowMs: number): void {
  tickTimestamps[tickTimestampHead] = nowMs;
  tickTimestampHead = (tickTimestampHead + 1) % TICK_TIME_RING;
  if (tickTimestampCount < TICK_TIME_RING) tickTimestampCount += 1;
}

function measureTicksPerSec(nowMs: number): number {
  const cutoff = nowMs - 1000;
  let recent = 0;
  for (let i = 0; i < tickTimestampCount; i++) {
    if (tickTimestamps[i] >= cutoff) recent += 1;
  }
  return recent;
}

function postSnapshot(frame: DicePhysicsFrame): void {
  const { cloned, slot, transfer } = packFrameIntoPooledSlot(frame);
  const msg: WorkerResponse = {
    id: 0,
    ok: true,
    kind: 'snapshot',
    frame: cloned,
    slot,
    sentAtMs: performance.now(),
  };
  self.postMessage(msg, { transfer });
}

function scheduleNextWake(): void {
  if (!loopRunning) return;
  const remainingMs = Math.max(1, Math.round((FIXED_DT - accumulatorSec) * 1000));
  loopTimer = setTimeout(runLoopWake, remainingMs);
}

function runLoopWake(): void {
  loopTimer = null;
  if (!loopRunning) return;

  const nowMs = performance.now();
  const elapsedSec = Math.max(0, (nowMs - lastWakeMs) / 1000);
  lastWakeMs = nowMs;
  accumulatorSec += elapsedSec;

  let ticks = 0;
  while (accumulatorSec >= FIXED_DT && ticks < MAX_CATCHUP_TICKS) {
    accumulatorSec -= FIXED_DT;
    ticks += 1;
    recordTickTimestamp(nowMs);
  }

  if (accumulatorSec >= FIXED_DT) {
    const wholeDropped = Math.floor(accumulatorSec / FIXED_DT) * FIXED_DT;
    droppedSeconds += wholeDropped;
    accumulatorSec -= wholeDropped;
  }

  const tps = measureTicksPerSec(nowMs);
  engine.setLoopTelemetry(tps, droppedSeconds);

  if (ticks > 0) {
    const frame = driver.stepTicks(ticks, 1);
    postSnapshot(frame);
  }

  scheduleNextWake();
}

function startSimLoop(): void {
  if (loopRunning) return;
  loopRunning = true;
  lastWakeMs = performance.now();
  accumulatorSec = 0;
  droppedSeconds = 0;
  tickTimestampCount = 0;
  tickTimestampHead = 0;
  engine.setLoopTelemetry(60, 0);
  // Post initial snapshot immediately (includes both Tier 1 and Tier 2).
  postSnapshot(driver.stepTicks(0, 1));
  scheduleNextWake();
}

function stopSimLoop(): void {
  loopRunning = false;
  if (loopTimer !== null) {
    clearTimeout(loopTimer);
    loopTimer = null;
  }
}

self.addEventListener('message', async (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  try {
    switch (req.kind) {
      case 'recycleBuffers': {
        if (req.slot && req.slot.prevTransforms.buffer.byteLength > 0 && freeSlots.length < 6) {
          freeSlots.push(req.slot);
        }
        break;
      }
      case 'init': {
        await engine.init();
        self.postMessage({ id: req.id, ok: true, kind: 'ack' } satisfies WorkerResponse);
        break;
      }
      case 'reset': {
        engine.reset();
        driver.reset();
        accumulatorSec = 0;
        droppedSeconds = 0;
        lastWakeMs = performance.now();
        self.postMessage({ id: req.id, ok: true, kind: 'ack' } satisfies WorkerResponse);
        if (loopRunning) {
          postSnapshot(driver.stepTicks(0, 1));
        }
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
      case 'setRenderCapLimit': {
        const cap = engine.setRenderCapLimit(req.limit);
        self.postMessage({ id: req.id, ok: true, kind: 'ack', value: cap } satisfies WorkerResponse);
        break;
      }
      case 'startLoop': {
        startSimLoop();
        self.postMessage({ id: req.id, ok: true, kind: 'ack' } satisfies WorkerResponse);
        break;
      }
      case 'stopLoop': {
        stopSimLoop();
        self.postMessage({ id: req.id, ok: true, kind: 'ack' } satisfies WorkerResponse);
        break;
      }
      case 'spawn': {
        engine.spawnDice(req.specs, req.seed, req.capOverride);
        self.postMessage({ id: req.id, ok: true, kind: 'ack' } satisfies WorkerResponse);
        if (loopRunning) {
          postSnapshot(driver.stepTicks(0, 1));
        }
        break;
      }
      case 'spawnTier2': {
        const spawned = engine.spawnTier2Burst(req.count, req.type, req.x, req.z, req.seed);
        self.postMessage({ id: req.id, ok: true, kind: 'ack', value: spawned } satisfies WorkerResponse);
        if (loopRunning) {
          postSnapshot(driver.stepTicks(0, 1));
        }
        break;
      }
      case 'carve': {
        engine.carveCrater(req.x, req.z, req.radius, 0, 'd6', req.seed);
        self.postMessage({ id: req.id, ok: true, kind: 'ack' } satisfies WorkerResponse);
        break;
      }
      case 'hullBudget': {
        if (req.budget !== undefined) engine.forceHullBudget(req.budget);
        if (req.focus) engine.setHullFocusPoint(req.focus[0], req.focus[1], req.focus[2]);
        const st = engine.getStats();
        self.postMessage({ id: req.id, ok: true, kind: 'hullBudget', status: { hullBudget: st.hullBudget, hullBodiesActive: st.hullBodiesActive, hullBudgetForced: st.hullBudgetForced } } satisfies WorkerResponse);
        break;
      }
      case 'reshape': {
        const result = engine.reshapeDice(req.requests, req.seed);
        self.postMessage({ id: req.id, ok: true, kind: 'reshape', result } satisfies WorkerResponse);
        break;
      }
      case 'step': {
        const frame = engine.step();
        const { cloned, slot, transfer } = packFrameIntoPooledSlot(frame);
        self.postMessage(
          { id: req.id, ok: true, kind: 'frame', frame: cloned, slot } satisfies WorkerResponse,
          { transfer },
        );
        break;
      }
      case 'advance': {
        const frame = driver.advance(req.frameDtSeconds);
        const { cloned, slot, transfer } = packFrameIntoPooledSlot(frame);
        self.postMessage(
          { id: req.id, ok: true, kind: 'frame', frame: cloned, slot } satisfies WorkerResponse,
          { transfer },
        );
        break;
      }
      case 'stepBatch': {
        const stepTimesMs: number[] = [];
        const sleepRatios: number[] = [];
        const settledCounts: number[] = [];
        const spawnMs: number[] = [];
        const fullStepMs: number[] = [];
        const spawned: number[] = [];
        let lastFrame: DicePhysicsFrame | null = null;
        const burstSpecs = req.burstSpecs ?? [];
        const burstInterval = Math.max(1, req.burstIntervalSteps ?? 10);
        let burstCursor = 0;

        for (let i = 0; i < req.steps; i++) {
          let stepSpawnMs = 0;
          let stepSpawned = 0;
          if (burstCursor < burstSpecs.length && i % burstInterval === 0) {
            const batch = burstSpecs[burstCursor];
            const tSpawn0 = performance.now();
            engine.spawnDice(batch, (req.seed ?? 1337) + burstCursor * 97, req.capOverride);
            stepSpawnMs = performance.now() - tSpawn0;
            stepSpawned = batch.length;
            burstCursor += 1;
          }
          const tFull0 = performance.now();
          lastFrame = engine.step();
          const fullMs = performance.now() - tFull0 + stepSpawnMs;
          stepTimesMs.push(lastFrame.stepMs);
          sleepRatios.push(lastFrame.tier1Count > 0 ? lastFrame.sleepingCount / lastFrame.tier1Count : 1);
          let settled = 0;
          for (let j = 0; j < lastFrame.tier1Count; j++) {
            if (lastFrame.settled[j] === 1) settled += 1;
          }
          settledCounts.push(settled);
          if (req.trace) {
            spawnMs.push(stepSpawnMs);
            fullStepMs.push(fullMs);
            spawned.push(stepSpawned);
          }
        }

        const frame = lastFrame ?? engine.step();
        const { cloned, slot, transfer } = packFrameIntoPooledSlot(frame);
        self.postMessage(
          {
            id: req.id,
            ok: true,
            kind: 'batch',
            frame: cloned,
            slot,
            stepTimesMs,
            sleepRatios,
            settledCounts,
            trace: req.trace ? { spawnMs, fullStepMs, spawned } : undefined,
          } satisfies WorkerResponse,
          { transfer },
        );
        break;
      }
      case 'getStats': {
        self.postMessage({ id: req.id, ok: true, kind: 'stats', stats: engine.getStats() } satisfies WorkerResponse);
        break;
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    self.postMessage({ id: req.id, ok: false, error: message } satisfies WorkerResponse);
  }
});
