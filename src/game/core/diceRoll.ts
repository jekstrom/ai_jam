import { z } from 'zod';
import { SeededRng } from '../../engine/rng.ts';
import {
  BIG_ONE,
  BIG_ZERO,
  BigNumSchema,
  addBigNum,
  clampBigNum,
  compareBigNum,
  divBigNum,
  floorBigNum,
  fromNumber,
  mulBigNum,
  sqrtBigNum,
  subBigNum,
  toNumber,
  type BigNum,
} from './bigNum.ts';

export const DIE_TYPES = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20'] as const;
export const DieTypeSchema = z.enum(DIE_TYPES);
export type DieType = z.infer<typeof DieTypeSchema>;

export const DIE_SIDES: Readonly<Record<DieType, number>> = Object.freeze({
  d4: 4,
  d6: 6,
  d8: 8,
  d10: 10,
  d12: 12,
  d20: 20,
});

export const DIE_TYPE_INDEX: Readonly<Record<DieType, number>> = Object.freeze({
  d4: 0,
  d6: 1,
  d8: 2,
  d10: 3,
  d12: 4,
  d20: 5,
});

export const INDEX_TO_DIE_TYPE: readonly DieType[] = DIE_TYPES;

export const EXACT_ROLL_THRESHOLD = 64;

const TWO_POW_53 = 9007199254740992; // 2^53
const MAX_SAFE_BIG = fromNumber(Number.MAX_SAFE_INTEGER);
const TWO_BIG = fromNumber(2);
const TWELVE_BIG = fromNumber(12);

export const DiceRollResultSchema = z.strictObject({
  faces: BigNumSchema,
  count: BigNumSchema,
  mode: z.enum(['exact', 'statistical']),
  rolls: z.array(BigNumSchema),
  total: BigNumSchema,
});

export type DiceRollResult = z.infer<typeof DiceRollResultSchema>;

/** Draws a uniform 53-bit integer in [0, 2^53) from the seeded RNG. */
function nextUint53(rng: SeededRng): number {
  const hi = Math.floor(rng.nextFloat() * 0x200000); // 21 bits
  const lo = Math.floor(rng.nextFloat() * 0x100000000); // 32 bits
  return hi * 0x100000000 + lo;
}

/**
 * Rolls a single uniform integer in [1, n] for any BigNum face count n >= 1 in O(1) time.
 * - For n <= 2^53: exact rejection sampling over 53-bit integers (zero modulo bias).
 * - For n > 2^53: scales n by a 53-bit uniform U in [0, 1), rounded/floored and clamped to [1, n].
 */
export function rollUniform(rng: SeededRng, n: BigNum): BigNum {
  const floored = floorBigNum(n);
  if (compareBigNum(floored, BIG_ZERO) <= 0) {
    return BIG_ZERO;
  }
  if (compareBigNum(floored, BIG_ONE) <= 0) {
    return BIG_ONE;
  }

  if (compareBigNum(floored, MAX_SAFE_BIG) <= 0) {
    const nInt = Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(toNumber(floored))));
    if (nInt === 1) return BIG_ONE;
    const limit = Math.floor(TWO_POW_53 / nInt) * nInt;
    let u = nextUint53(rng);
    while (u >= limit) {
      u = nextUint53(rng);
    }
    return fromNumber((u % nInt) + 1);
  }

  // n > 2^53: U in [0, 1) with 53-bit resolution, then clamp(round(n * U), 1, n).
  const u = nextUint53(rng) / TWO_POW_53;
  const scaled = floorBigNum(addBigNum(mulBigNum(floored, fromNumber(u)), BIG_ONE));
  return clampBigNum(scaled, BIG_ONE, floored);
}

/** Resolves a DieType, number, or BigNum into a floored BigNum face count. */
export function resolveFacesBigNum(faces: BigNum | number | DieType): BigNum {
  if (typeof faces === 'string') {
    return fromNumber(DIE_SIDES[faces]);
  }
  if (typeof faces === 'number') {
    return floorBigNum(fromNumber(faces));
  }
  return floorBigNum(faces);
}

/** Rolls one die with any BigNum/number/DieType face count using the seeded RNG. */
export function rollSingleDie(faces: BigNum | number | DieType, rng: SeededRng): BigNum {
  return rollUniform(rng, resolveFacesBigNum(faces));
}

/**
 * Rolls N dice of arbitrary BigNum face count in O(1) time for large N.
 * - For count <= exactThreshold (default 64): rolls every die via rollUniform and returns exact rolls.
 * - For count > exactThreshold: samples a seeded normal approximation with exact mean and variance,
 *   clamped to [count, count * faces] and floored to an integer BigNum.
 */
export function rollDicePool(
  rawFaces: BigNum | number | DieType,
  rawCount: BigNum | number,
  rng: SeededRng,
  options?: { exactThreshold?: number },
): DiceRollResult {
  const threshold = Math.max(0, Math.min(1024, Math.trunc(options?.exactThreshold ?? EXACT_ROLL_THRESHOLD)));
  const faces = resolveFacesBigNum(rawFaces);
  const count = floorBigNum(typeof rawCount === 'number' ? fromNumber(rawCount) : rawCount);

  if (compareBigNum(count, BIG_ZERO) <= 0 || compareBigNum(faces, BIG_ZERO) <= 0) {
    return {
      faces: compareBigNum(faces, BIG_ZERO) > 0 ? faces : BIG_ZERO,
      count: BIG_ZERO,
      mode: 'exact',
      rolls: [],
      total: BIG_ZERO,
    };
  }

  const thresholdBig = fromNumber(threshold);
  if (compareBigNum(count, thresholdBig) <= 0) {
    const n = Math.max(0, Math.min(threshold, Math.trunc(toNumber(count))));
    const rolls: BigNum[] = new Array(n);
    let sum: BigNum = BIG_ZERO;
    for (let i = 0; i < n; i++) {
      const r = rollUniform(rng, faces);
      rolls[i] = r;
      sum = addBigNum(sum, r);
    }
    return {
      faces,
      count: fromNumber(n),
      mode: 'exact',
      rolls,
      total: sum,
    };
  }

  // O(1) statistical sample: N(count * mu1, count * var1) in BigNum arithmetic.
  // mu1 = (faces + 1) / 2, var1 = (faces^2 - 1) / 12
  const mu1 = divBigNum(addBigNum(faces, BIG_ONE), TWO_BIG);
  const facesSqMinus1 = subBigNum(mulBigNum(faces, faces), BIG_ONE);
  const var1 = divBigNum(facesSqMinus1, TWELVE_BIG);
  const std1 = sqrtBigNum(var1);

  const mean = mulBigNum(count, mu1);
  const sigma = mulBigNum(sqrtBigNum(count), std1);
  const zSample = Math.max(-6, Math.min(6, rng.nextGaussian()));
  const delta = mulBigNum(sigma, fromNumber(zSample));

  const minTotal = count;
  const maxTotal = mulBigNum(count, faces);
  const sampled = floorBigNum(addBigNum(mean, delta));
  const total = clampBigNum(sampled, minTotal, maxTotal);

  return {
    faces,
    count,
    mode: 'statistical',
    rolls: [],
    total,
  };
}
