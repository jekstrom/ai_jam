import { z } from 'zod';
import {
  BIG_ZERO,
  BigNumSchema,
  addBigNum,
  compareBigNum,
  formatBigNum,
  fromNumber,
  mulBigNum,
  normalizeBigNum,
  toNumber,
  type BigNum,
} from '../game/core/bigNum.ts';
import {
  DIE_SIDES,
  DIE_TYPES,
  DIE_TYPE_INDEX,
  DieTypeSchema,
  INDEX_TO_DIE_TYPE,
  type DieType,
} from '../game/core/diceRoll.ts';
import {
  HERO_DIE_CAP_DEFAULT,
  HERO_DIE_CAP_MAX,
  HERO_DIE_CAP_MIN,
  getHeroDieCap,
  setHeroDieCap,
} from '../game/core/diceFlow.ts';

/**
 * Shared contract between the dice physics worker (Engine Programmer) and
 * the 3D/fluid renderer (Frontend Programmer).
 *
 * Kept DOM-free and free of Three.js imports so headless benchmarks and
 * worker code can import it directly.
 * All hot-path frame data uses preallocated pooled typed arrays (zero per-frame allocations).
 */

export {
  BigNumSchema,
  DIE_TYPES,
  DIE_SIDES,
  DIE_TYPE_INDEX,
  DieTypeSchema,
  INDEX_TO_DIE_TYPE,
  HERO_DIE_CAP_MIN,
  HERO_DIE_CAP_MAX,
  HERO_DIE_CAP_DEFAULT,
  normalizeBigNum,
  addBigNum,
  mulBigNum,
  compareBigNum,
  formatBigNum,
  setHeroDieCap,
  getHeroDieCap,
};

export type { BigNum, DieType };

export type DieTypeName = (typeof DIE_TYPES)[number];
export type DieTypeIndex = 0 | 1 | 2 | 3 | 4 | 5;
export const DIE_TYPE_COUNT = DIE_TYPES.length;

/** 7 floats per die: px, py, pz, qx, qy, qz, qw. */
export const FLOATS_PER_DIE = 7;
export const TRANSFORM_STRIDE = FLOATS_PER_DIE;

/** Geometry cutoff for polyhedral dice; face counts > cutoff use SPHERE_FACE_BUCKET. */
export const GEOMETRY_FACE_CUTOFF = 100;
/** Reserved faceBucket value for dice with face counts past the polyhedron geometry cutoff. */
export const SPHERE_FACE_BUCKET = 0xffff;

export const DieTypeIndexSchema = z.number().int().min(0).max(DIE_TYPE_COUNT - 1);
export const DieTypeNameSchema = z.enum(DIE_TYPES);
export const FaceBucketSchema = z.number().int().min(2).max(SPHERE_FACE_BUCKET);

export type BigNumShape = BigNum;
export const BIG_NUM_ZERO: Readonly<BigNumShape> = BIG_ZERO;
export const bigNumFromNumber = fromNumber;
export const bigNumToNumber = toNumber;

/** Maps any BigNum or numeric face count N >= 2 to its geometry bucket (2..GEOMETRY_FACE_CUTOFF or SPHERE_FACE_BUCKET). */
export function facesToFaceBucket(faces: BigNum | number): number {
  const n = typeof faces === 'number' ? Math.floor(faces) : faces.exp10 > 6 ? Infinity : Math.floor(toNumber(faces));
  if (!Number.isFinite(n) || n > GEOMETRY_FACE_CUTOFF) return SPHERE_FACE_BUCKET;
  if (n < 2) return 2;
  return n;
}

export function dieTypeIndexToFaceBucket(typeIndex: number): number {
  const name = INDEX_TO_DIE_TYPE[typeIndex];
  return name ? DIE_SIDES[name] : SPHERE_FACE_BUCKET;
}

export function faceBucketToDieTypeIndex(bucket: number): number {
  switch (bucket) {
    case 4: return 0;
    case 6: return 1;
    case 8: return 2;
    case 10: return 3;
    case 12: return 4;
    case 20: return 5;
    default: return 1;
  }
}

/** Unit-scale polyhedron geometry returned by getDieShape(N). */
export interface DieShapeGeometry {
  readonly faces: number;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly faceIndex: Uint16Array;
  readonly faceCenters: Float32Array;
  readonly faceNormals: Float32Array;
  readonly faceValues: Uint16Array;
  readonly indices: Uint32Array;
}

// --- Zod schemas for validation outside the hot path ---

export const SpawnEventSchema = z
  .object({
    kind: z.literal('spawn'),
    id: z.number().int().min(0),
    type: DieTypeIndexSchema,
    value: BigNumSchema,
  })
  .strict();

export const MergeEventSchema = z
  .object({
    kind: z.literal('merge'),
    ids: z.array(z.number().int().min(0)).min(1),
    into: z.literal('fluid'),
    mass: z.number().finite().min(0),
    value: BigNumSchema,
  })
  .strict();

export const CrystallizeEventSchema = z
  .object({
    kind: z.literal('crystallize'),
    count: z.number().int().min(1),
    type: DieTypeIndexSchema,
    origin: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
    radius: z.number().finite().positive().optional(),
  })
  .strict();

export const CarveEventSchema = z
  .object({
    kind: z.literal('carve'),
    center: z.tuple([z.number().finite(), z.number().finite()]),
    radius: z.number().finite().positive(),
  })
  .strict();

export const ReshapeEventSchema = z
  .object({
    kind: z.literal('reshape'),
    ids: z.array(z.number().int().min(0)).min(1),
    fromBucket: FaceBucketSchema,
    toBucket: FaceBucketSchema,
  })
  .strict();

/**
 * Legacy bake event schema retained for non-hot-path schema compatibility;
 * in the hot frame path, newlySettledCount + settledTransforms + settledFaces replace bake events.
 */
export const BakeEventSchema = z
  .object({
    kind: z.literal('bake'),
    ids: z.array(z.number().int().min(0)).min(1),
    transforms: z.array(z.number().finite()).optional(),
    types: z.array(DieTypeIndexSchema).optional(),
    mass: z.number().finite().min(0),
    value: BigNumSchema,
  })
  .strict();

export const DiceHandoffEventSchema = z.discriminatedUnion('kind', [
  SpawnEventSchema,
  MergeEventSchema,
  CrystallizeEventSchema,
  CarveEventSchema,
  ReshapeEventSchema,
  BakeEventSchema,
]);

export type SpawnEvent = z.infer<typeof SpawnEventSchema>;
export type MergeEvent = z.infer<typeof MergeEventSchema>;
export type CrystallizeEvent = z.infer<typeof CrystallizeEventSchema>;
export type CarveEvent = z.infer<typeof CarveEventSchema>;
export type ReshapeEvent = z.infer<typeof ReshapeEventSchema>;
export type BakeEvent = z.infer<typeof BakeEventSchema>;
export type DiceHandoffEvent = z.infer<typeof DiceHandoffEventSchema>;

export const FluidTotalsSchema = z
  .object({
    mass: z.number().finite().min(0),
    value: BigNumSchema,
  })
  .strict();

export type FluidTotals = z.infer<typeof FluidTotalsSchema>;

export const DiceTierRangeSchema = z
  .object({
    offset: z.number().int().min(0),
    count: z.number().int().min(0),
  })
  .strict();

export const DiceTierRangesSchema = z
  .object({
    tier1: DiceTierRangeSchema,
    tier2: DiceTierRangeSchema,
  })
  .strict();

export type DiceTierRange = z.infer<typeof DiceTierRangeSchema>;
export type DiceTierRanges = z.infer<typeof DiceTierRangesSchema>;

/**
 * Fixed-capacity typed-array event rings (zero per-frame object allocations).
 * Counts reset to 0 at the start of each frame.
 */
export interface DiceEventRings {
  readonly capacity: number;
  /** Number of events dropped because a ring was full (never silent). */
  overflowCount: number;
  spawnCount: number;
  spawnIds: Uint32Array;
  spawnBuckets: Uint16Array;
  spawnMantissa: Float64Array;
  spawnExp10: Float64Array;

  mergeCount: number;
  mergeIds: Uint32Array;
  mergeMass: Float32Array;
  mergeMantissa: Float64Array;
  mergeExp10: Float64Array;

  crystallizeCount: number;
  crystallizeCounts: Uint32Array;
  crystallizeBuckets: Uint16Array;

  carveCount: number;
  carveCentersX: Float32Array;
  carveCentersZ: Float32Array;
  carveRadii: Float32Array;

  reshapeCount: number;
  reshapeIds: Uint32Array;
  reshapeFromBucket: Uint16Array;
  reshapeToBucket: Uint16Array;
}

export function createEventRings(capacity = HERO_DIE_CAP_MAX): DiceEventRings {
  const cap = Math.max(16, Math.trunc(capacity));
  return {
    capacity: cap,
    overflowCount: 0,
    spawnCount: 0,
    spawnIds: new Uint32Array(cap),
    spawnBuckets: new Uint16Array(cap),
    spawnMantissa: new Float64Array(cap),
    spawnExp10: new Float64Array(cap),

    mergeCount: 0,
    mergeIds: new Uint32Array(cap),
    mergeMass: new Float32Array(cap),
    mergeMantissa: new Float64Array(cap),
    mergeExp10: new Float64Array(cap),

    crystallizeCount: 0,
    crystallizeCounts: new Uint32Array(cap),
    crystallizeBuckets: new Uint16Array(cap),

    carveCount: 0,
    carveCentersX: new Float32Array(cap),
    carveCentersZ: new Float32Array(cap),
    carveRadii: new Float32Array(cap),

    reshapeCount: 0,
    reshapeIds: new Uint32Array(cap),
    reshapeFromBucket: new Uint16Array(cap),
    reshapeToBucket: new Uint16Array(cap),
  };
}

export function resetEventRings(rings: DiceEventRings): void {
  rings.overflowCount = 0;
  rings.spawnCount = 0;
  rings.mergeCount = 0;
  rings.crystallizeCount = 0;
  rings.carveCount = 0;
  rings.reshapeCount = 0;
}

/**
 * Per-frame pooled transferable typed arrays produced by the physics worker.
 *
 * Each active die i in [0, count) occupies:
 * - prevTransforms[i*7 .. i*7+6]: previous 60 Hz step (px, py, pz, qx, qy, qz, qw)
 * - transforms[i*7 .. i*7+6]: current 60 Hz step (px, py, pz, qx, qy, qz, qw)
 * - alpha: interpolation factor in [0, 1] for 120/144/240 Hz rendering
 * - faceBucket[i]: N for N <= 20 (4, 6, 8, 10, 12, 20), or 0xFFFF for sphere
 * - ids[i]: stable unsigned 32-bit id
 * - settled[i]: 1 once face has snapped up, 0 while tumbling
 * - resultMantissa[i], resultExp10[i]: per-die BigNum value (zero object allocation)
 *
 * Settled dice graduating to Tier 3 GPU texture (replaces bake event):
 * - newlySettledCount: number of dice to stamp this frame (reset to 0 after stamping)
 * - settledTransforms: 7 floats per newly settled die
 * - settledFaces: faceBucket value (4..20 or 0xFFFF) per newly settled die
 */
export interface DiceFrameTransforms {
  prevTransforms: Float32Array;
  transforms: Float32Array;
  alpha: number;
  faceBucket: Uint16Array;
  /** Legacy 0..5 view kept in sync for callers not yet migrated to faceBucket. */
  types: Uint8Array;
  ids: Uint32Array;
  settled: Uint8Array;
  resultMantissa: Float64Array;
  resultExp10: Float64Array;
  count: number;
  tiers?: DiceTierRanges;
  newlySettledCount: number;
  settledTransforms: Float32Array;
  settledFaces: Uint16Array;
}

export interface DiceHandoffFrame {
  tick: number;
  frame: DiceFrameTransforms;
  eventRings: DiceEventRings;
  events: DiceHandoffEvent[];
  fluid: FluidTotals;
  heroCap: number;
}

export interface DicePhysicsFrame {
  /** Simulation tick of this frame when produced by DiceFrameDriver. */
  tick?: number;
  prevTransforms: Float32Array;
  transforms: Float32Array;
  alpha: number;
  faceBucket: Uint16Array;
  types: Uint8Array;
  ids: Uint32Array;
  settled: Uint8Array;
  resultMantissa: Float64Array;
  resultExp10: Float64Array;
  count: number;
  tier1Count: number;
  tier2Count: number;
  tier3BakedCount: number;
  newlySettledCount: number;
  settledTransforms: Float32Array;
  settledFaces: Uint16Array;
  eventRings: DiceEventRings;
  fluidTotals: FluidTotals;
  stepMs: number;
  tier1StepMs: number;
  tier2StepMs: number;
  sleepingCount: number;
  heroDieCap: number;
  /** Rolling 1-second mean worker step time in ms. */
  workerMeanStepMs?: number;
  /** Rolling 1-second p95 worker step time in ms. */
  workerP95StepMs?: number;
  /** Measured simulation ticks per second over the last second. */
  ticksPerSec?: number;
  /** Cumulative dropped wall-clock seconds when worker catch-up hit MAX_CATCHUP_TICKS. */
  droppedSeconds?: number;
  /** Cumulative event ring overflow count (never silent). */
  eventRingOverflows?: number;
  /** Current budgeted-hull slot count. */
  hullBudget?: number;
  /** Dice that currently hold a budgeted hull collider. */
  hullBodiesActive?: number;
  /** Current frontend render-guard cap limit. */
  renderCapLimit?: number;
  /** Current engine auto-tune cap before min(autoTune, renderCapLimit). */
  engineAutoTuneCap?: number;
}

export function createFrameBuffers(capacity: number, settledCapacity = HERO_DIE_CAP_MAX): DiceFrameTransforms {
  const cap = Math.max(0, Math.trunc(capacity));
  const sCap = Math.max(0, Math.trunc(settledCapacity));
  return {
    prevTransforms: new Float32Array(cap * FLOATS_PER_DIE),
    transforms: new Float32Array(cap * FLOATS_PER_DIE),
    alpha: 1,
    faceBucket: new Uint16Array(cap),
    types: new Uint8Array(cap),
    ids: new Uint32Array(cap),
    settled: new Uint8Array(cap),
    resultMantissa: new Float64Array(cap),
    resultExp10: new Float64Array(cap),
    count: 0,
    newlySettledCount: 0,
    settledTransforms: new Float32Array(sCap * FLOATS_PER_DIE),
    settledFaces: new Uint16Array(sCap),
  };
}

export function validateFrameTransforms(frame: DiceFrameTransforms): boolean {
  if (!Number.isInteger(frame.count) || frame.count < 0) return false;
  if (frame.transforms.length < frame.count * FLOATS_PER_DIE) return false;
  if (frame.prevTransforms.length < frame.count * FLOATS_PER_DIE) return false;
  if (frame.faceBucket.length < frame.count) return false;
  if (frame.types.length < frame.count) return false;
  if (frame.ids.length < frame.count) return false;
  if (frame.settled.length < frame.count) return false;
  if (frame.resultMantissa.length < frame.count) return false;
  if (frame.resultExp10.length < frame.count) return false;
  if (!Number.isFinite(frame.alpha) || frame.alpha < 0 || frame.alpha > 1) return false;
  if (!Number.isInteger(frame.newlySettledCount) || frame.newlySettledCount < 0) return false;
  if (frame.settledTransforms.length < frame.newlySettledCount * FLOATS_PER_DIE) return false;
  if (frame.settledFaces.length < frame.newlySettledCount) return false;
  if (frame.tiers !== undefined) {
    const parsed = DiceTierRangesSchema.safeParse(frame.tiers);
    if (!parsed.success) return false;
    const { tier1, tier2 } = parsed.data;
    if (tier1.offset + tier1.count > frame.count) return false;
    if (tier2.offset + tier2.count > frame.count) return false;
  }
  for (let i = 0; i < frame.count; i++) {
    if (frame.types[i] >= DIE_TYPE_COUNT) return false;
    if (frame.settled[i] !== 0 && frame.settled[i] !== 1) return false;
  }
  return true;
}

export function getFrameTransferables(frame: DiceFrameTransforms): ArrayBuffer[] {
  const unique = new Set<ArrayBuffer>();
  for (const buf of [
    frame.transforms.buffer,
    frame.types.buffer,
    frame.ids.buffer,
    frame.settled.buffer,
  ]) {
    if (buf instanceof ArrayBuffer) {
      unique.add(buf);
    }
  }
  return Array.from(unique);
}

export function clampHeroDieCap(n: number): number {
  if (!Number.isFinite(n)) return HERO_DIE_CAP_DEFAULT;
  const rounded = Math.round(n);
  if (rounded < HERO_DIE_CAP_MIN) return HERO_DIE_CAP_MIN;
  if (rounded > HERO_DIE_CAP_MAX) return HERO_DIE_CAP_MAX;
  return rounded;
}

export const GranularTierConfigSchema = z.strictObject({
  maxDice: z.number().int().min(1000).max(200_000).default(150_000),
  arenaHalfX: z.number().positive().default(14),
  arenaHalfZ: z.number().positive().default(10),
  gridCols: z.number().int().min(16).max(256).default(64),
  gridRows: z.number().int().min(16).max(256).default(48),
  gravity: z.number().negative().default(-28),
  settleTimeSeconds: z.number().positive().default(0.35),
  avalancheSlope: z.number().positive().default(0.55),
});

export type GranularTierConfig = z.infer<typeof GranularTierConfigSchema>;

/** Flat typed-array simulation backend contract implemented by the three-tier dice engine. */
export interface DiceSimBackend {
  init(): Promise<void>;
  reset(): void;
  setHeroDieCap(cap: number): number;
  setRenderCapLimit?(limit: number): number;
  getHeroDieCap(): number;
  setAutoTune(enabled: boolean): void;
  spawnTier2Burst(count: number, type: DieType, originX: number, originZ: number, seed: number): number;
  carveCrater(centerX: number, centerZ: number, radius: number, burstCount: number, type: DieType, seed: number): CarveEvent;
  step(fixedDt?: number, alpha?: number): DicePhysicsFrame;
}

/** Source of per-frame dice transforms and events consumed by the renderer. */
export interface DiceFeed {
  step(dtSeconds: number): DiceHandoffFrame;
  setHeroDieCap(n: number): number;
  setRenderCapLimit?(n: number): number;
  getHeroDieCap(): number;
  setTargetCounts?(tier1Count: number, tier2Count: number): void;
  triggerCrater?(x: number, y: number, z: number, radius: number): void;
  reset?(seed?: number): void;
  dispose?(): void;
}
