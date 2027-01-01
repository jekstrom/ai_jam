import { SeededRng } from '../engine/rng.ts';
import { DicePhysicsClient } from './physicsClient.ts';
import type { PhysicsEngineStats, SpawnDieSpec } from './physicsCore.ts';
import {
  BIG_NUM_ZERO,
  DIE_SIDES,
  DIE_TYPES,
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
  sleeping: number;
  workerHeroCap: number;
  backendHeroCap: number;
  spawnEvents: number;
  mergeEvents: number;
  crystallizeEvents: number;
  carveEvents: number;
  pendingElapsedMs: number;
  error: string | null;
}

/** Adapts the Rapier worker to the renderer's pooled handoff packet. The worker owns the only accumulator. */
export class PhysicsDiceFeed {
  private readonly client = new DicePhysicsClient('worker');
  private readonly rng: SeededRng;
  private readonly seed: number;
  private initialTier1: number;
  private initialTier2: number;
  private nextId = 1;
  private commands = 0;
  private queue: Promise<void> = Promise.resolve();
  private inFlight = false;
  private consumed = true;
  private disposed = false;
  private pendingSeconds = 0;
  private sentAt = 0;
  private generation = 0;
  private lastRawTick = 0;
  private lastPacketTick = 0;
  private forceTick = true;
  private sentCap = -1;
  private overflowRate = 0;
  private overflowDice = 0;

  private readonly stats = {
    mode: 'worker' as 'worker' | 'main' | 'stub',
    tick: 0,
    alpha: 0,
    receivedFrames: 0,
    workerStepMs: 0,
    workerMeanMs: 0,
    workerP95Ms: 0,
    workerRoundTripMs: 0,
    sleeping: 0,
    workerHeroCap: getHeroDieCap(),
    backendHeroCap: getHeroDieCap(),
    spawnEvents: 0,
    mergeEvents: 0,
    crystallizeEvents: 0,
    carveEvents: 0,
    pendingElapsedMs: 0,
    error: null as string | null,
  };

  private readonly packet: DiceHandoffFrame = {
    tick: 0,
    frame: createFrameBuffers(0, 0),
    eventRings: createEventRings(512),
    events: [],
    fluid: { mass: 0, value: { ...BIG_NUM_ZERO } },
    heroCap: getHeroDieCap(),
  };

  private readonly onFrame = (f: DicePhysicsFrame): void => {
    this.inFlight = false;
    if (this.disposed) return;
    const p = this.packet;
    const t = p.frame;
    t.prevTransforms = f.prevTransforms;
    t.transforms = f.transforms;
    t.alpha = f.alpha;
    t.faceBucket = f.faceBucket;
    t.types = f.types;
    t.ids = f.ids;
    t.settled = f.settled;
    t.resultMantissa = f.resultMantissa;
    t.resultExp10 = f.resultExp10;
    t.count = f.count;
    t.newlySettledCount = f.newlySettledCount;
    t.settledTransforms = f.settledTransforms;
    t.settledFaces = f.settledFaces;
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
    p.tick = this.lastPacketTick;

    const e = f.eventRings;
    // The engine does not emit crystallize events yet; keep the stub's crystallize events for carves.
    if (e.crystallizeCount === 0) {
      for (let i = 0; i < e.carveCount; i++) writeStubCrystallize(e, e.carveRadii[i], this.rng);
    }
    const s = this.stats;
    s.tick = rawTick;
    s.alpha = f.alpha;
    s.receivedFrames += 1;
    s.workerStepMs = f.stepMs;
    s.workerRoundTripMs = performance.now() - this.sentAt;
    s.sleeping = f.sleepingCount;
    s.workerHeroCap = f.heroDieCap;
    s.spawnEvents += e.spawnCount;
    s.mergeEvents += e.mergeCount;
    s.crystallizeEvents += e.crystallizeCount;
    s.carveEvents += e.carveCount;
    this.consumed = false;
  };

  private readonly onError = (err: unknown): void => {
    this.inFlight = false;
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
      // The perf guard controls the hero cap; don't let the engine's own auto-tune change it.
      await this.client.setAutoTune(false);
      await this.syncNow();
      await this.fill(this.initialTier1, this.initialTier2);
      this.sentAt = performance.now();
      this.onFrame(await this.client.advance(0));
    } catch (err) {
      this.client.dispose();
      throw err;
    }
  }

  private async syncNow(): Promise<void> {
    const cap = getHeroDieCap();
    this.sentCap = cap;
    await this.client.setHeroDieCap(cap);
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

  /** Sends elapsed render time to the worker. At most one advance is in flight, and each result is rendered once. */
  /** @hotpath */
  advance(frameDtSeconds: number): DiceHandoffFrame {
    if (this.disposed) return this.packet;
    this.pendingSeconds += frameDtSeconds;
    this.dispatch();
    return this.packet;
  }

  /** @hotpath */
  private dispatch(): void {
    if (this.disposed || this.commands > 0 || this.inFlight || !this.consumed || this.stats.error !== null || this.pendingSeconds <= 0) return;

    const cap = getHeroDieCap();
    if (cap !== this.sentCap) {
      this.sentCap = cap;
      this.queueCapChange(cap);
      return;
    }

    const dt = this.pendingSeconds;
    this.pendingSeconds = 0;
    if (this.overflowRate > 0) {
      this.overflowDice += this.overflowRate * dt;
      if (this.overflowDice >= 40) {
        const n = Math.min(200, Math.floor(this.overflowDice));
        this.overflowDice -= n;
        this.queueOverflow(n);
        this.pendingSeconds += dt;
        return;
      }
    }
    this.inFlight = true;
    this.sentAt = performance.now();
    this.client.advance(dt).then(this.onFrame, this.onError);
  }

  private queueCapChange(cap: number): void {
    this.enqueue(async () => { await this.client.setHeroDieCap(cap); });
  }

  private queueOverflow(n: number): void {
    this.enqueue(async () => { await this.client.spawn(this.specs(n, true), this.seed); });
  }

  /** Marks the current packet consumed, then starts the next worker step without losing a frame. */
  /** @hotpath */
  markRendered(): void {
    if (!this.consumed) {
      this.packet.frame.newlySettledCount = 0;
      resetEventRings(this.packet.eventRings);
      this.consumed = true;
    }
    this.dispatch();
  }

  setHeroDieCap(n: number): number {
    return setHeroDieCap(n);
  }

  getHeroDieCap(): number {
    return getHeroDieCap();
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
      const room = Math.max(0, getHeroDieCap() - this.packet.frame.tiers!.tier1.count);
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
      // Wait for an in-flight advance so its result cannot reappear after the reset.
      while (this.inFlight && !this.disposed) {
        await new Promise<void>((resolve) => setTimeout(resolve, 1));
      }
      if (this.disposed) return;
      this.discardPending();
      this.consumed = true;
      this.pendingSeconds = 0;
      await this.client.reset();
      await this.syncNow();
      await this.fill(t1, t2);
      this.lastRawTick = 0;
      this.forceTick = true;
      this.sentAt = performance.now();
      this.onFrame(await this.client.advance(0));
    });
  }

  getStatus(): PhysicsFeedStatus {
    this.stats.backendHeroCap = getHeroDieCap();
    this.stats.pendingElapsedMs = this.pendingSeconds * 1000;
    return this.stats;
  }

  async refreshWorkerStats(): Promise<PhysicsEngineStats> {
    const st = await this.client.getStats();
    this.stats.workerMeanMs = st.meanStepMs;
    this.stats.workerP95Ms = st.p95StepMs;
    return st;
  }

  dispose(): void {
    this.disposed = true;
    this.client.dispose();
  }
}
