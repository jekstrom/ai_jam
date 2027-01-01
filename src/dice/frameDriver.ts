import { FIXED_SIM_DT, FixedStepAccumulator } from '../game/core/fixedStep.ts';
import { FLOATS_PER_DIE, type DicePhysicsFrame } from './handoff.ts';
import type { DicePhysicsEngine } from './physicsCore.ts';
import { slerpQuatInto } from './polyhedra.ts';

const SETTLED_CAPACITY = 2048;

/**
 * Drives the physics engine from variable render-frame times.
 * Every simulation tick is 1/60 s. On render frames with no tick, the previous
 * tick's transforms are returned again with the new interpolation alpha.
 */
export class DiceFrameDriver {
  readonly accumulator = new FixedStepAccumulator();
  private frame: DicePhysicsFrame | null = null;
  private readonly settledTransforms = new Float32Array(SETTLED_CAPACITY * FLOATS_PER_DIE);
  private readonly settledFaces = new Uint16Array(SETTLED_CAPACITY);
  private settledCount = 0;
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
    const copy = Math.min(f.newlySettledCount, SETTLED_CAPACITY - this.settledCount);
    for (let i = 0; i < copy; i++) {
      const src = i * FLOATS_PER_DIE;
      const dst = (this.settledCount + i) * FLOATS_PER_DIE;
      for (let k = 0; k < FLOATS_PER_DIE; k++) {
        this.settledTransforms[dst + k] = f.settledTransforms[src + k];
      }
      this.settledFaces[this.settledCount + i] = f.settledFaces[i];
    }
    this.settledCount += copy;
  };

  reset(): void {
    this.accumulator.reset();
    this.frame = null;
    this.settledCount = 0;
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
    f.alpha = this.accumulator.alpha;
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
