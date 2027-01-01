import { SeededRng } from '../engine/rng.ts';
import { DicePhysicsClient } from './physicsClient.ts';
import type { PhysicsEngineStats, SpawnDieSpec } from './physicsCore.ts';
import {
  BIG_NUM_ZERO,
  DIE_SIDES,
  DIE_TYPES,
  FLOATS_PER_DIE,
  HERO_DIE_CAP_MAX,
  bigNumFromNumber,
  createEventRings,
  createFrameBuffers,
  getHeroDieCap,
  resetEventRings,
  setHeroDieCap,
  type DiceHandoffFrame,
  type DicePhysicsFrame,
} from './handoff.ts';
import { writeStubCrystallize } from './stubFeed.ts';

const SIM_STEP_MS = 1000 / 60;

export interface PhysicsFeedOptions {
  seed?: number;
  initialTier1?: number;
  initialTier2?: number;
}

export interface PhysicsFeedStatus {
  mode: 'worker' | 'main' | 'stub';
  tick: number;
  alpha: number;
  receivedFrames: number;
  workerStepMs: number;
  workerMeanMs: number;
  workerP95Ms: number;
  workerRoundTripMs: number;
  ticksPerSec: number;
  droppedSeconds: number;
  eventRingOverflows: number;
  sleeping: number;
  workerHeroCap: number;
  renderCapLimit: number;
  engineAutoTuneCap: number;
  backendHeroCap: number;
  spawnEvents: number;
  mergeEvents: number;
  crystallizeEvents: number;
  carveEvents: number;
  pendingElapsedMs: number;
  error: string | null;
}

/**
 * Adapts the autonomous 60 Hz Rapier worker to the renderer's pooled handoff packet.
 * The worker runs its own fixed-timestep loop independent of render frames; the main thread
 * interpolates between the latest two transforms using its own clock.
 */
export class PhysicsDiceFeed {
  private readonly client = new DicePhysicsClient('worker');
  private readonly rng: SeededRng;
  private readonly seed: number;
  private initialTier1: number;
  private initialTier2: number;
  private nextId = 1;
  private commands = 0;
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;
  private generation = 0;
  private lastRawTick = 0;
  private lastPacketTick = 0;
  private lastSnapshotAtMs = 0;
  private forceTick = true;
  private sentRenderLimit = HERO_DIE_CAP_MAX;
  private overflowRate = 0;
  private overflowDice = 0;

  // Main-thread staging buffer so settled dice are never dropped even if multiple worker snapshots arrive during a render stall.
  private readonly stagedSettledTransforms = new Float32Array(HERO_DIE_CAP_MAX * FLOATS_PER_DIE);
  private readonly stagedSettledFaces = new Uint16Array(HERO_DIE_CAP_MAX);
  private stagedSettledCount = 0;

  private readonly stats: PhysicsFeedStatus = {
    mode: 'worker',
    tick: 0,
    alpha: 0,
    receivedFrames: 0,
    workerStepMs: 0,
    workerMeanMs: 0,
    workerP95Ms: 0,
    workerRoundTripMs: 0,
    ticksPerSec: 60,
    droppedSeconds: 0,
    eventRingOverflows: 0,
    sleeping: 0,
    workerHeroCap: getHeroDieCap(),
    renderCapLimit: HERO_DIE_CAP_MAX,
    engineAutoTuneCap: getHeroDieCap(),
    backendHeroCap: getHeroDieCap(),
    spawnEvents: 0,
    mergeEvents: 0,
    crystallizeEvents: 0,
    carveEvents: 0,
    pendingElapsedMs: 0,
    error: null,
  };

  private readonly packet: DiceHandoffFrame = {
    tick: 0,
    frame: createFrameBuffers(0, 0),
    eventRings: createEventRings(HERO_DIE_CAP_MAX),
    events: [],
    fluid: { mass: 0, value: { ...BIG_NUM_ZERO } },
    heroCap: getHeroDieCap(),
  };

  private readonly onSnapshot = (f: DicePhysicsFrame, sentAtMs: number): void => {
    if (this.disposed) return;
    const now = performance.now();
    const p = this.packet;
    const t = p.frame;
    t.prevTransforms = f.prevTransforms;
    t.transforms = f.transforms;
    t.alpha = 0;
    t.faceBucket = f.faceBucket;
    t.types = f.types;
    t.ids = f.ids;
    t.settled = f.settled;
    t.resultMantissa = f.resultMantissa;
    t.resultExp10 = f.resultExp10;
    t.count = f.count;

    // Accumulate newly settled dice so a slow render frame never loses a dune stamp.
    if (f.newlySettledCount > 0) {
      const room = Math.max(0, HERO_DIE_CAP_MAX - this.stagedSettledCount);
      const copyCount = Math.min(room, f.newlySettledCount);
      if (copyCount > 0) {
        const dstOffset = this.stagedSettledCount * FLOATS_PER_DIE;
        const floatCount = copyCount * FLOATS_PER_DIE;
        for (let i = 0; i < floatCount; i++) {
          this.stagedSettledTransforms[dstOffset + i] = f.settledTransforms[i];
        }
        for (let i = 0; i < copyCount; i++) {
          this.stagedSettledFaces[this.stagedSettledCount + i] = f.settledFaces[i];
        }
        this.stagedSettledCount += copyCount;
      }
    }
    t.newlySettledCount = this.stagedSettledCount;
    t.settledTransforms = this.stagedSettledTransforms.subarray(0, this.stagedSettledCount * FLOATS_PER_DIE);
    t.settledFaces = this.stagedSettledFaces.subarray(0, this.stagedSettledCount);

    const tiers = t.tiers!;
    tiers.tier1.count = f.tier1Count;
    tiers.tier2.offset = f.tier1Count;
    tiers.tier2.count = f.tier2Count;
    p.eventRings = f.eventRings;
    p.fluid = f.fluidTotals;
    p.heroCap = f.heroDieCap;

    const rawTick = f.tick ?? this.lastRawTick + 1;
    if (this.forceTick || rawTick !== this.lastRawTick) {
      this.lastPacketTick += 1;
      this.forceTick = false;
    }
    this.lastRawTick = rawTick;
    this.lastSnapshotAtMs = now;
    p.tick = this.lastPacketTick;

    const e = f.eventRings;
    if (e.crystallizeCount === 0) {
      for (let i = 0; i < e.carveCount; i++) writeStubCrystallize(e, e.carveRadii[i], this.rng);
    }

    const s = this.stats;
    s.tick = rawTick;
    s.alpha = 0;
    s.receivedFrames += 1;
    s.workerStepMs = f.stepMs;
    s.workerMeanMs = f.workerMeanStepMs ?? s.workerMeanMs;
    s.workerP95Ms = f.workerP95StepMs ?? s.workerP95Ms;
    s.workerRoundTripMs = Math.max(0, now - sentAtMs);
    s.ticksPerSec = f.ticksPerSec ?? s.ticksPerSec;
    s.droppedSeconds = f.droppedSeconds ?? s.droppedSeconds;
    s.eventRingOverflows = f.eventRingOverflows ?? s.eventRingOverflows;
    s.sleeping = f.sleepingCount;
    s.workerHeroCap = f.heroDieCap;
    s.renderCapLimit = f.renderCapLimit ?? this.sentRenderLimit;
    s.engineAutoTuneCap = f.engineAutoTuneCap ?? f.heroDieCap;
    s.spawnEvents += e.spawnCount;
    s.mergeEvents += e.mergeCount;
    s.crystallizeEvents += e.crystallizeCount;
    s.carveEvents += e.carveCount;
  };

  private readonly onError = (err: unknown): void => {
    if (this.disposed) return;
    this.stats.error = err instanceof Error ? err.message : String(err);
    console.error('[dice-spike] physics worker failed', err);
  };

  constructor(options: PhysicsFeedOptions = {}) {
    this.seed = options.seed ?? 20270101;
    this.rng = new SeededRng(this.seed);
    this.initialTier1 = Math.max(0, Math.trunc(options.initialTier1 ?? 2000));
    this.initialTier2 = Math.max(0, Math.trunc(options.initialTier2 ?? 0));
    this.packet.frame.tiers = {
      tier1: { offset: 0, count: 0 },
      tier2: { offset: 0, count: 0 },
    };
  }

  async init(): Promise<void> {
    try {
      await this.client.init();
      this.stats.mode = this.client.mode;
      // Engine budget owns auto-tuning; frontend guard sets upper bound via setRenderCapLimit(n).
      await this.client.setAutoTune(true);
      await this.syncRenderCapLimitNow();
      await this.fill(this.initialTier1, this.initialTier2);
      await this.client.startLoop(this.onSnapshot);
    } catch (err) {
      this.client.dispose();
      throw err;
    }
  }

  private async syncRenderCapLimitNow(): Promise<void> {
    const cap = getHeroDieCap();
    this.sentRenderLimit = cap;
    await this.client.setRenderCapLimit(cap);
  }

  private specs(count: number, low = false): SpawnDieSpec[] {
    const out: SpawnDieSpec[] = new Array(count);
    for (let i = 0; i < count; i++) {
      const type = DIE_TYPES[i % DIE_TYPES.length];
      const face = this.rng.intRange(1, DIE_SIDES[type]);
      const spec: SpawnDieSpec = { id: this.nextId++, type, targetFace: face, value: bigNumFromNumber(face) };
      if (low) {
        spec.position = [(this.rng.nextFloat() - 0.5) * 26, 1 + this.rng.nextFloat() * 2, (this.rng.nextFloat() - 0.5) * 16];
      }
      out[i] = spec;
    }
    return out;
  }

  private async fill(tier1: number, tier2: number): Promise<void> {
    const t1 = Math.min(3000, tier1);
    const t2 = Math.min(150_000, tier2 + Math.max(0, tier1 - 3000));
    if (t1 > 0) await this.client.spawn(this.specs(t1), this.seed);
    let remaining = t2;
    for (let i = 0; i < 3 && remaining > 0; i++) {
      const amount = i === 2 ? remaining : Math.floor(t2 / 3);
      if (amount > 0) {
        await this.client.spawnTier2(amount, DIE_TYPES[(i + 1) % DIE_TYPES.length], (i - 1) * 6, 0, this.seed + i + 1);
        remaining -= amount;
      }
    }
  }

  private enqueue(fn: () => Promise<void>): void {
    if (this.disposed) return;
    this.commands += 1;
    this.queue = this.queue
      .then(async () => { if (!this.disposed) await fn(); })
      .catch(this.onError)
      .finally(() => {
        this.commands -= 1;
        this.forceTick = true;
      });
  }

  private discardPending(): void {
    const p = this.packet;
    this.stagedSettledCount = 0;
    p.frame.newlySettledCount = 0;
    resetEventRings(p.eventRings);
    p.frame.count = 0;
    p.frame.tiers!.tier1.count = 0;
    p.frame.tiers!.tier2.count = 0;
    this.forceTick = true;
    this.generation += 1;
  }

  getCurrentFrame(): DiceHandoffFrame {
    return this.packet;
  }

  /**
   * Computes main-thread render interpolation alpha between the latest two worker transforms.
   * Does NOT drive the worker — the worker ticks autonomously at 60 Hz regardless of render stalls.
   */
  /** @hotpath */
  advance(frameDtSeconds: number): DiceHandoffFrame {
    if (this.disposed) return this.packet;

    // Forward any frontend PerfGuard cap limit change via setRenderCapLimit(n).
    const guardCap = getHeroDieCap();
    if (guardCap !== this.sentRenderLimit && this.commands === 0) {
      this.sentRenderLimit = guardCap;
      this.queueRenderCapLimit(guardCap);
    }

    if (this.overflowRate > 0 && this.commands === 0) {
      this.overflowDice += this.overflowRate * frameDtSeconds;
      if (this.overflowDice >= 40) {
        const n = Math.min(200, Math.floor(this.overflowDice));
        this.overflowDice -= n;
        this.queueOverflow(n);
      }
    }

    const elapsedMs = this.lastSnapshotAtMs > 0 ? performance.now() - this.lastSnapshotAtMs : SIM_STEP_MS;
    const alpha = Math.max(0, Math.min(1, elapsedMs / SIM_STEP_MS));
    this.packet.frame.alpha = alpha;
    this.stats.alpha = alpha;
    return this.packet;
  }

  private queueRenderCapLimit(limit: number): void {
    this.enqueue(async () => { await this.client.setRenderCapLimit(limit); });
  }

  private queueOverflow(n: number): void {
    this.enqueue(async () => { await this.client.spawn(this.specs(n, true), this.seed); });
  }

  /** Marks the current packet's one-shot events and settled stamps as consumed by the renderer. */
  /** @hotpath */
  markRendered(): void {
    this.stagedSettledCount = 0;
    this.packet.frame.newlySettledCount = 0;
    resetEventRings(this.packet.eventRings);
  }

  setRenderCapLimit(n: number): number {
    const clamped = setHeroDieCap(n);
    this.sentRenderLimit = clamped;
    this.queueRenderCapLimit(clamped);
    return clamped;
  }

  setHeroDieCap(n: number): number {
    return this.setRenderCapLimit(n);
  }

  getHeroDieCap(): number {
    return this.packet.heroCap;
  }

  setTargetCounts(tier1Count: number, tier2Count: number): void {
    this.initialTier1 = Math.max(0, Math.trunc(tier1Count));
    this.initialTier2 = Math.max(0, Math.trunc(tier2Count));
    this.reset();
  }

  setOverflowRate(dicePerSecond: number): void {
    this.overflowRate = Math.max(0, dicePerSecond);
    this.overflowDice = 0;
  }

  /** Drops more real dice when the cap allows it, so they settle and stamp into the dune. */
  triggerNewlySettled(count = 360): void {
    this.enqueue(async () => {
      const room = Math.max(0, this.packet.heroCap - this.packet.frame.tiers!.tier1.count);
      const n = Math.min(room, Math.max(1, Math.trunc(count)));
      if (n > 0) await this.client.spawn(this.specs(n, true), this.seed + this.generation);
    });
  }

  triggerCarve(x: number, z: number, radius: number): void {
    this.enqueue(async () => { await this.client.carve(x, z, radius, this.seed); });
  }

  reset(): void {
    const t1 = this.initialTier1;
    const t2 = this.initialTier2;
    this.enqueue(async () => {
      if (this.disposed) return;
      this.discardPending();
      await this.client.reset();
      await this.syncRenderCapLimitNow();
      await this.fill(t1, t2);
      this.lastRawTick = 0;
      this.forceTick = true;
    });
  }

  getStatus(): PhysicsFeedStatus {
    this.stats.backendHeroCap = this.packet.heroCap;
    this.stats.pendingElapsedMs = this.lastSnapshotAtMs > 0 ? Math.max(0, performance.now() - this.lastSnapshotAtMs) : 0;
    return this.stats;
  }

  async refreshWorkerStats(): Promise<PhysicsEngineStats> {
    const st = await this.client.getStats();
    this.stats.workerMeanMs = st.workerMeanStepMs;
    this.stats.workerP95Ms = st.workerP95StepMs;
    this.stats.ticksPerSec = st.ticksPerSec;
    this.stats.droppedSeconds = st.droppedSeconds;
    this.stats.eventRingOverflows = st.eventRingOverflows;
    return st;
  }

  dispose(): void {
    this.disposed = true;
    void this.client.stopLoop().catch(() => {});
    this.client.dispose();
  }
}
