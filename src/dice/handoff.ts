import { z } from 'zod';

/**
 * Shared contract between the dice physics worker (Engine Programmer) and
 * the 3D/fluid renderer (Frontend Programmer).
 *
 * Kept DOM-free and free of Three.js imports so headless benchmarks and
 * worker code can import it directly.
 */

export const DIE_TYPES = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20'] as const;
export type DieTypeName = (typeof DIE_TYPES)[number];
export type DieTypeIndex = 0 | 1 | 2 | 3 | 4 | 5;
export const DIE_TYPE_COUNT = DIE_TYPES.length;

/** 7 floats per die: px, py, pz, qx, qy, qz, qw. */
export const FLOATS_PER_DIE = 7;

export const HERO_DIE_CAP_MIN = 100;
export const HERO_DIE_CAP_MAX = 3000;
export const HERO_DIE_CAP_DEFAULT = 2000;

export const DieTypeIndexSchema = z.number().int().min(0).max(DIE_TYPE_COUNT - 1);
export const DieTypeNameSchema = z.enum(DIE_TYPES);

/**
 * Normalized base-10 scientific number.
 * Either mantissa === 0 and exp10 === 0, or 1 <= |mantissa| < 10 with integer exp10.
 * Declared locally here until src/game/core/bigNum.ts lands, then switch to importing theirs.
 */
export const BigNumSchema = z
  .object({
    mantissa: z.number().finite(),
    exp10: z.number().int().finite(),
  })
  .strict()
  .refine(
    (v) =>
      (v.mantissa === 0 && v.exp10 === 0) ||
      (Math.abs(v.mantissa) >= 1 && Math.abs(v.mantissa) < 10),
    {
      message: 'BigNumShape must be { mantissa: 0, exp10: 0 } or have 1 <= |mantissa| < 10',
    },
  );

export type BigNumShape = z.infer<typeof BigNumSchema>;

export const BIG_NUM_ZERO: Readonly<BigNumShape> = Object.freeze({ mantissa: 0, exp10: 0 });

export function normalizeBigNum(mantissa: number, exp10: number): BigNumShape {
  if (!Number.isFinite(mantissa) || !Number.isFinite(exp10) || mantissa === 0) {
    return { mantissa: 0, exp10: 0 };
  }
  const sign = mantissa < 0 ? -1 : 1;
  const abs = Math.abs(mantissa);
  const parts = abs.toExponential().split('e');
  let m = Number(parts[0]);
  let exp = Math.trunc(exp10) + Number(parts[1] ?? 0);
  if (!Number.isFinite(m) || !Number.isFinite(exp) || m === 0) {
    return { mantissa: 0, exp10: 0 };
  }
  if (m >= 10) {
    m /= 10;
    exp += 1;
  } else if (m < 1) {
    m *= 10;
    exp -= 1;
  }
  return { mantissa: sign * m, exp10: exp };
}

export function bigNumFromNumber(n: number): BigNumShape {
  if (!Number.isFinite(n) || n === 0) return { mantissa: 0, exp10: 0 };
  return normalizeBigNum(n, 0);
}

export function bigNumToNumber(v: BigNumShape): number {
  if (v.mantissa === 0) return 0;
  return v.mantissa * Math.pow(10, v.exp10);
}

export function compareBigNum(a: BigNumShape, b: BigNumShape): -1 | 0 | 1 {
  const aZero = a.mantissa === 0;
  const bZero = b.mantissa === 0;
  if (aZero && bZero) return 0;
  if (aZero) return b.mantissa > 0 ? -1 : 1;
  if (bZero) return a.mantissa > 0 ? 1 : -1;

  const aSign = a.mantissa > 0 ? 1 : -1;
  const bSign = b.mantissa > 0 ? 1 : -1;
  if (aSign !== bSign) return aSign > bSign ? 1 : -1;

  if (a.exp10 !== b.exp10) {
    const cmp = a.exp10 > b.exp10 ? 1 : -1;
    return (cmp * aSign) as -1 | 1;
  }
  if (a.mantissa === b.mantissa) return 0;
  return a.mantissa > b.mantissa ? 1 : -1;
}

export function addBigNum(a: BigNumShape, b: BigNumShape): BigNumShape {
  if (a.mantissa === 0) return normalizeBigNum(b.mantissa, b.exp10);
  if (b.mantissa === 0) return normalizeBigNum(a.mantissa, a.exp10);

  const [hi, lo] = a.exp10 >= b.exp10 ? [a, b] : [b, a];
  const diff = hi.exp10 - lo.exp10;
  if (diff > 16) {
    return normalizeBigNum(hi.mantissa, hi.exp10);
  }
  const sumMantissa = hi.mantissa + lo.mantissa * Math.pow(10, -diff);
  if (Math.abs(sumMantissa) < 1e-15) {
    return { mantissa: 0, exp10: 0 };
  }
  return normalizeBigNum(sumMantissa, hi.exp10);
}

export function mulBigNum(a: BigNumShape, b: BigNumShape): BigNumShape {
  if (a.mantissa === 0 || b.mantissa === 0) return { mantissa: 0, exp10: 0 };
  return normalizeBigNum(a.mantissa * b.mantissa, a.exp10 + b.exp10);
}

const COMPACT_SUFFIXES = ['', 'K', 'M', 'B', 'T', 'Qa', 'Qi'] as const;

export function formatBigNum(v: BigNumShape, precision = 2): string {
  if (v.mantissa === 0) return '0';
  const digits = Math.max(0, Math.min(6, Math.trunc(precision)));
  if (v.exp10 >= 0 && v.exp10 < 4) {
    const val = Math.round(v.mantissa * Math.pow(10, v.exp10));
    return val.toLocaleString('en-US');
  }
  if (v.exp10 >= 3 && v.exp10 < COMPACT_SUFFIXES.length * 3) {
    const tier = Math.floor(v.exp10 / 3);
    const scaled = v.mantissa * Math.pow(10, v.exp10 - tier * 3);
    return `${scaled.toFixed(digits)}${COMPACT_SUFFIXES[tier]}`;
  }
  return `${v.mantissa.toFixed(digits)}e${v.exp10 >= 0 ? '+' : ''}${v.exp10}`;
}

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

/**
 * Covers both fluid-to-die crystallization and dice bursting back out of a Tier 3 baked crater.
 * Optional crater origin/radius fields are owned by the Engine Programmer and may be finalized later.
 */
export const CrystallizeEventSchema = z
  .object({
    kind: z.literal('crystallize'),
    count: z.number().int().min(1),
    type: DieTypeIndexSchema,
    origin: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
    radius: z.number().finite().positive().optional(),
  })
  .strict();

/**
 * First-guess event for dice settling into the Tier 3 baked pile texture.
 * Owned by the Engine Programmer, who will finalize these fields.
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
  BakeEventSchema,
]);

export type SpawnEvent = z.infer<typeof SpawnEventSchema>;
export type MergeEvent = z.infer<typeof MergeEventSchema>;
export type CrystallizeEvent = z.infer<typeof CrystallizeEventSchema>;
export type BakeEvent = z.infer<typeof BakeEventSchema>;
export type DiceHandoffEvent = z.infer<typeof DiceHandoffEventSchema>;

export const FluidTotalsSchema = z
  .object({
    mass: z.number().finite().min(0),
    value: BigNumSchema,
  })
  .strict();

export type FluidTotals = z.infer<typeof FluidTotalsSchema>;

/**
 * First-guess per-tier index ranges inside the flat typed arrays.
 * Owned by the Engine Programmer, who will finalize these fields.
 * When omitted on a frame, all [0, count) entries are treated as Tier 1 hero dice.
 */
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
 * Per-frame transferable typed arrays produced by the physics worker.
 * Each die i in [0, count) occupies:
 * - transforms[i * 7 .. i * 7 + 6]: px, py, pz, qx, qy, qz, qw
 * - types[i]: 0..5 for d4, d6, d8, d10, d12, d20
 * - ids[i]: stable unsigned 32-bit id
 * - settled[i]: 1 once the die's face has snapped up, 0 while tumbling
 * - tiers (optional, finalized by Engine Programmer): index ranges for Tier 1 and Tier 2
 */
export interface DiceFrameTransforms {
  transforms: Float32Array;
  types: Uint8Array;
  ids: Uint32Array;
  settled: Uint8Array;
  count: number;
  tiers?: DiceTierRanges;
}

export interface DiceHandoffFrame {
  tick: number;
  frame: DiceFrameTransforms;
  events: DiceHandoffEvent[];
  fluid: FluidTotals;
  heroCap: number;
}

export function createFrameBuffers(capacity: number): DiceFrameTransforms {
  const cap = Math.max(0, Math.trunc(capacity));
  return {
    transforms: new Float32Array(cap * FLOATS_PER_DIE),
    types: new Uint8Array(cap),
    ids: new Uint32Array(cap),
    settled: new Uint8Array(cap),
    count: 0,
  };
}

export function validateFrameTransforms(frame: DiceFrameTransforms): boolean {
  if (!Number.isInteger(frame.count) || frame.count < 0) return false;
  if (frame.transforms.length < frame.count * FLOATS_PER_DIE) return false;
  if (frame.types.length < frame.count) return false;
  if (frame.ids.length < frame.count) return false;
  if (frame.settled.length < frame.count) return false;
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

let heroDieCapValue = HERO_DIE_CAP_DEFAULT;

/**
 * Local hero-die cap state matching the Engine Programmer's contract.
 * Clamped to [100, 3000], default 2000. Excess dice merge on the next frame.
 */
export function setHeroDieCap(n: number): number {
  heroDieCapValue = clampHeroDieCap(n);
  return heroDieCapValue;
}

export function getHeroDieCap(): number {
  return heroDieCapValue;
}

/** Source of per-frame dice transforms and events consumed by the renderer. */
export interface DiceFeed {
  step(dtSeconds: number): DiceHandoffFrame;
  setHeroDieCap(n: number): number;
  getHeroDieCap(): number;
  setTargetCounts?(tier1Count: number, tier2Count: number): void;
  triggerCrater?(x: number, y: number, z: number, radius: number): void;
  reset?(seed?: number): void;
  dispose?(): void;
}
