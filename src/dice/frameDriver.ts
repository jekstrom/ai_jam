import { FIXED_SIM_DT, FixedStepAccumulator } from '../game/core/fixedStep.ts';
import {
  FLOATS_PER_DIE,
  HERO_DIE_CAP_MAX,
  dieTypeIndexToFaceBucket,
  type DicePhysicsFrame,
} from './handoff.ts';
import type { DicePhysicsEngine } from './physicsCore.ts';
import { slerpQuatInto } from './polyhedra.ts';

const SETTLED_CAPACITY = HERO_DIE_CAP_MAX;

/**
 * Drives the physics engine in fixed 1/60 s simulation ticks.
 * Supports both variable render-frame driving (advance) and autonomous worker ticks (stepTicks).
 * Aggregates Tier 1 settled dice and Tier 2 bakes, and delivers double-buffered events once.
 */
export class DiceFrameDriver {
  readonly accumulator = new FixedStepAccumulator();
  private frame: DicePhysicsFrame | null = null;
  private settledTransforms = new Float32Array(SETTLED_CAPACITY * FLOATS_PER_DIE);
  private settledFaces = new Uint16Array(SETTLED_CAPACITY);
  private tier2BakedTotal = 0;
  private settledCount = 0;
  private manualTotalTicks = 0;
  private outputTransforms = this.settledTransforms.subarray(0, 0);
  private outputFaces = this.settledFaces.subarray(0, 0);

  constructor(engine: DicePhysicsEngine) {
    this.engine = engine;
  }

  private readonly engine: DicePhysicsEngine;

  /** @hotpath */
  private readonly tick = (dt: number): void => {
    const f = this.engine.step(dt, 0);
    this.frame = f;
    const baked = this.engine.getTier2Bakes();
    if (baked.total < this.tier2BakedTotal) this.tier2BakedTotal = 0;
    const tier2Baked = Math.min(baked.count, baked.total - this.tier2BakedTotal);
    this.tier2BakedTotal = baked.total;
    const tier1Settled = f.newlySettledCount;
    this.ensureSettledCapacity(this.settledCount + tier1Settled + tier2Baked);
    for (let i = 0; i < tier1Settled; i++) {
      const src = i * FLOATS_PER_DIE;
      const dst = (this.settledCount + i) * FLOATS_PER_DIE;
      for (let k = 0; k < FLOATS_PER_DIE; k++) {
        this.settledTransforms[dst + k] = f.settledTransforms[src + k];
      }
      this.settledFaces[this.settledCount + i] = f.settledFaces[i];
    }
    this.settledCount += tier1Settled;
    // The granular tier removes baked dice from its active list; send them to the dune too.
    for (let i = 0; i < tier2Baked; i++) {
      const src = i * FLOATS_PER_DIE;
      const dst = this.settledCount * FLOATS_PER_DIE;
      for (let k = 0; k < FLOATS_PER_DIE; k++) {
        this.settledTransforms[dst + k] = baked.transforms[src + k];
      }
      this.settledFaces[this.settledCount] = dieTypeIndexToFaceBucket(baked.types[i]);
      this.settledCount += 1;
    }
  };

  /** @hotpath */
  private ensureSettledCapacity(needed: number): void {
    if (needed <= this.settledFaces.length) return;
    this.growSettled(needed);
  }

  private growSettled(needed: number): void {
    let capacity = this.settledFaces.length * 2;
    while (capacity < needed) capacity *= 2;
    const transforms = new Float32Array(capacity * FLOATS_PER_DIE);
    const faces = new Uint16Array(capacity);
    transforms.set(this.settledTransforms);
    faces.set(this.settledFaces);
    this.settledTransforms = transforms;
    this.settledFaces = faces;
    this.cachedTransforms.length = 0;
    this.cachedFaces.length = 0;
    this.outputTransforms = this.settledTransforms.subarray(0, 0);
  }

  reset(): void {
    this.accumulator.reset();
    this.frame = null;
    this.settledCount = 0;
    this.manualTotalTicks = 0;
    this.tier2BakedTotal = this.engine.getTier2Bakes().total;
  }

  /** @hotpath */
  private finalizeFrame(f: DicePhysicsFrame, alpha: number, tickNumber: number): DicePhysicsFrame {
    f.alpha = alpha;
    f.tick = tickNumber;
    // Double-buffered swap: deliver accumulated events once and switch engine to a fresh ring.
    f.eventRings = this.engine.consumeEventRings();
    if (this.outputTransforms.length !== this.settledCount * FLOATS_PER_DIE) {
      const cachedT = this.cachedTransforms[this.settledCount];
      const cachedF = this.cachedFaces[this.settledCount];
      if (cachedT && cachedF) {
        this.outputTransforms = cachedT;
        this.outputFaces = cachedF;
      } else {
        this.createSettledViews(this.settledCount);
      }
    }
    f.newlySettledCount = this.settledCount;
    f.settledTransforms = this.outputTransforms;
    f.settledFaces = this.outputFaces;
    return f;
  }

  /** Runs an exact number of 1/60 s simulation ticks (used by the autonomous worker loop). */
  /** @hotpath */
  stepTicks(ticks: number, alpha = 1): DicePhysicsFrame {
    this.settledCount = 0;
    for (let i = 0; i < ticks; i++) {
      this.tick(FIXED_SIM_DT);
      this.manualTotalTicks += 1;
    }
    let f = this.frame;
    if (!f || this.manualTotalTicks === 0) {
      f = this.ensureInitialFrame();
    }
    return this.finalizeFrame(f, alpha, this.manualTotalTicks);
  }

  /** @hotpath */
  advance(frameDtSeconds: number): DicePhysicsFrame {
    this.settledCount = 0;
    this.accumulator.advance(frameDtSeconds, this.tick);
    let f = this.frame;
    if (!f || this.accumulator.totalTicks === 0) {
      // Render the spawn positions until the first simulation tick.
      f = this.ensureInitialFrame();
    }
    return this.finalizeFrame(f, this.accumulator.alpha, this.accumulator.totalTicks);
  }

  private readonly cachedTransforms: Array<Float32Array<ArrayBuffer> | undefined> = [];
  private readonly cachedFaces: Array<Uint16Array<ArrayBuffer> | undefined> = [];

  private createSettledViews(n: number): void {
    this.outputTransforms = this.settledTransforms.subarray(0, n * FLOATS_PER_DIE);
    this.outputFaces = this.settledFaces.subarray(0, n);
    this.cachedTransforms[n] = this.outputTransforms;
    this.cachedFaces[n] = this.outputFaces;
  }

  private ensureInitialFrame(): DicePhysicsFrame {
    this.frame = this.engine.snapshotBeforeFirstTick();
    return this.frame;
  }

  /** Ticks are always this long, independent of display refresh rate. */
  get fixedDt(): number {
    return FIXED_SIM_DT;
  }
}

const quatA: [number, number, number, number] = [0, 0, 0, 1];
const quatB: [number, number, number, number] = [0, 0, 0, 1];
const quatOut: [number, number, number, number] = [0, 0, 0, 1];

/** @hotpath Interpolates positions linearly and rotations spherically into a preallocated array. */
export function interpolateDiceFrame(
  frame: Pick<DicePhysicsFrame, 'prevTransforms' | 'transforms' | 'alpha' | 'count'>,
  out: Float32Array,
  alpha = frame.alpha,
): Float32Array {
  const prev = frame.prevTransforms;
  const curr = frame.transforms;
  const t = alpha;
  for (let i = 0; i < frame.count; i++) {
    const b = i * FLOATS_PER_DIE;
    out[b] = prev[b] + (curr[b] - prev[b]) * t;
    out[b + 1] = prev[b + 1] + (curr[b + 1] - prev[b + 1]) * t;
    out[b + 2] = prev[b + 2] + (curr[b + 2] - prev[b + 2]) * t;
    if (
      prev[b + 3] === curr[b + 3] &&
      prev[b + 4] === curr[b + 4] &&
      prev[b + 5] === curr[b + 5] &&
      prev[b + 6] === curr[b + 6]
    ) {
      out[b + 3] = curr[b + 3];
      out[b + 4] = curr[b + 4];
      out[b + 5] = curr[b + 5];
      out[b + 6] = curr[b + 6];
    } else {
      for (let k = 0; k < 4; k++) {
        quatA[k] = prev[b + 3 + k];
        quatB[k] = curr[b + 3 + k];
      }
      slerpQuatInto(quatA, quatB, t, quatOut);
      out[b + 3] = quatOut[0];
      out[b + 4] = quatOut[1];
      out[b + 5] = quatOut[2];
      out[b + 6] = quatOut[3];
    }
  }
  return out;
}
