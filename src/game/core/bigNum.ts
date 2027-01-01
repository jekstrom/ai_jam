import { z } from 'zod';

/**
 * Maximum supported base-10 exponent. Kept well below Number.MAX_SAFE_INTEGER
 * (9e15) so exponent arithmetic stays exact in IEEE-754 doubles.
 */
export const MAX_EXP10 = 1_000_000_000_000;

/**
 * Canonical big-number representation shared across pure core, physics worker
 * and fluid handoff.
 *
 * Invariant:
 * - Zero is always { mantissa: 0, exp10: 0 }.
 * - Non-zero values have 1 <= |mantissa| < 10 and finite integer exp10 in [-MAX_EXP10, MAX_EXP10].
 * - Neither field is ever NaN or Infinity.
 */
export const BigNumSchema = z.strictObject({
  mantissa: z.number().finite(),
  exp10: z.number().int().finite(),
});

export type BigNum = z.infer<typeof BigNumSchema>;

export const BIG_ZERO: BigNum = Object.freeze({ mantissa: 0, exp10: 0 });
export const BIG_ONE: BigNum = Object.freeze({ mantissa: 1, exp10: 0 });

const MAX_MANTISSA = 9.999999999999;
/**
 * Exact integer threshold below which every integer has a unique, lossless
 * IEEE-754 mantissa in [1, 10) at its base-10 exponent (1e15: spacing at
 * exp10 <= 14 is at most 8 * 2^-52 ≈ 1.78e-15 < 1e-14).
 */
const MAX_EXACT_INT = 1_000_000_000_000_000;
/** Threshold at exp10 === 15 below which doubles can still have fractional parts (2^52). */
const TWO_POW_52 = 4_503_599_627_370_496;

function clampExp(exp10: number): number {
  if (!Number.isFinite(exp10)) {
    return exp10 > 0 ? MAX_EXP10 : -MAX_EXP10;
  }
  const rounded = Math.trunc(exp10);
  if (rounded > MAX_EXP10) return MAX_EXP10;
  if (rounded < -MAX_EXP10) return -MAX_EXP10;
  return rounded === 0 ? 0 : rounded;
}

/** Normalizes any (mantissa, exp10) pair into canonical form without producing NaN or Infinity. */
export function normalizeBigNum(mantissa: number, exp10: number): BigNum {
  if (Number.isNaN(mantissa) || Number.isNaN(exp10)) {
    return BIG_ZERO;
  }
  if (!Number.isFinite(mantissa)) {
    return { mantissa: mantissa > 0 ? MAX_MANTISSA : -MAX_MANTISSA, exp10: MAX_EXP10 };
  }
  if (mantissa === 0) {
    return BIG_ZERO;
  }
  if (!Number.isFinite(exp10)) {
    if (exp10 < 0) return BIG_ZERO;
    return { mantissa: mantissa > 0 ? MAX_MANTISSA : -MAX_MANTISSA, exp10: MAX_EXP10 };
  }

  let m = mantissa;
  let e = Math.trunc(exp10);
  const sign = m < 0 ? -1 : 1;
  let absM = Math.abs(m);

  if (absM >= 10 || absM < 1) {
    const shift = Math.floor(Math.log10(absM));
    if (!Number.isFinite(shift)) {
      return BIG_ZERO;
    }
    const scale = Math.pow(10, shift);
    if (scale === 0 || !Number.isFinite(scale)) {
      // Fallback for extreme subnormal mantissa values (e.g. 1e-320)
      absM = absM * 1e16;
      e -= 16;
      const shift2 = Math.floor(Math.log10(absM));
      absM = absM / Math.pow(10, shift2);
      e += shift2;
    } else {
      absM = absM / scale;
      e += shift;
    }
  }

  // Guard floating-point rounding right at the 10 or 1 boundaries.
  if (absM >= 10) {
    absM /= 10;
    e += 1;
  } else if (absM < 1) {
    absM *= 10;
    e -= 1;
  }

  if (e > MAX_EXP10) {
    return { mantissa: sign * MAX_MANTISSA, exp10: MAX_EXP10 };
  }
  if (e < -MAX_EXP10) {
    return BIG_ZERO;
  }

  m = sign * absM;
  if (!Number.isFinite(m) || m === 0) {
    return BIG_ZERO;
  }
  return { mantissa: m, exp10: e === 0 ? 0 : e };
}

/** Checks that a BigNum satisfies all canonical invariants. */
export function isValidBigNum(a: BigNum): boolean {
  if (!Number.isFinite(a.mantissa) || !Number.isFinite(a.exp10) || !Number.isInteger(a.exp10)) {
    return false;
  }
  if (a.mantissa === 0) {
    return a.exp10 === 0;
  }
  const absM = Math.abs(a.mantissa);
  return absM >= 1 && absM < 10 && a.exp10 >= -MAX_EXP10 && a.exp10 <= MAX_EXP10;
}

/** Converts a JS number into a canonical BigNum. NaN -> 0; +/-Infinity -> clamped finite max. */
export function fromNumber(n: number): BigNum {
  if (Number.isNaN(n) || n === 0) return BIG_ZERO;
  if (!Number.isFinite(n)) {
    return { mantissa: n > 0 ? MAX_MANTISSA : -MAX_MANTISSA, exp10: MAX_EXP10 };
  }
  const neg = n < 0;
  const expStr = Math.abs(n).toExponential();
  const eIdx = expStr.indexOf('e');
  const mantissa = Number(expStr.slice(0, eIdx));
  const exp10 = Number(expStr.slice(eIdx + 1));
  return normalizeBigNum(neg ? -mantissa : mantissa, exp10);
}

/** Converts a BigInt into a canonical BigNum. */
export function fromBigInt(n: bigint): BigNum {
  if (n === 0n) return BIG_ZERO;
  const neg = n < 0n;
  const digits = (neg ? -n : n).toString();
  const exp10 = digits.length - 1;
  const sig = digits.slice(0, 16);
  const mantissa = Number(sig.length === 1 ? sig : `${sig[0]}.${sig.slice(1)}`);
  return normalizeBigNum(neg ? -mantissa : mantissa, exp10);
}

/**
 * Converts a BigNum back to a finite JS number.
 * Values above Number.MAX_VALUE clamp to +/-Number.MAX_VALUE (never Infinity).
 * Values below 1e-324 underflow to 0.
 */
export function toNumber(a: BigNum): number {
  const n = normalizeBigNum(a.mantissa, a.exp10);
  if (n.mantissa === 0) return 0;
  if (n.exp10 > 308) {
    return n.mantissa > 0 ? Number.MAX_VALUE : -Number.MAX_VALUE;
  }
  if (n.exp10 === 308) {
    const val = n.mantissa * 1e308;
    if (!Number.isFinite(val)) {
      return n.mantissa > 0 ? Number.MAX_VALUE : -Number.MAX_VALUE;
    }
    return val;
  }
  if (n.exp10 < -324) {
    return 0;
  }
  const val = Number(`${n.mantissa}e${n.exp10 >= 0 ? '+' : ''}${n.exp10}`);
  if (!Number.isFinite(val)) {
    return n.mantissa > 0 ? Number.MAX_VALUE : -Number.MAX_VALUE;
  }
  return val === 0 ? 0 : val;
}

/**
 * Converts a BigNum with |exp10| <= maxExp10 into a truncated BigInt.
 * Returns null if the magnitude exceeds the BigInt conversion cap.
 */
export function toBigInt(a: BigNum, maxExp10 = 1000): bigint | null {
  const n = normalizeBigNum(a.mantissa, a.exp10);
  if (n.mantissa === 0 || n.exp10 < 0) return 0n;
  if (n.exp10 > maxExp10) return null;
  const neg = n.mantissa < 0;
  const absM = Math.abs(n.mantissa);
  let result: bigint;
  if (n.exp10 <= 15) {
    result = BigInt(Math.trunc(Number(`${absM}e+${n.exp10}`)));
  } else {
    const fixed = absM.toFixed(15).replace('.', '');
    const shift = n.exp10 - 15;
    result = BigInt(fixed) * (10n ** BigInt(shift));
  }
  return neg ? -result : result;
}

/** Compares two BigNums. Returns -1 if a < b, 0 if a == b, 1 if a > b. */
export function compareBigNum(a: BigNum, b: BigNum): -1 | 0 | 1 {
  const na = normalizeBigNum(a.mantissa, a.exp10);
  const nb = normalizeBigNum(b.mantissa, b.exp10);

  if (na.mantissa === 0 && nb.mantissa === 0) return 0;
  if (na.mantissa === 0) return nb.mantissa > 0 ? -1 : 1;
  if (nb.mantissa === 0) return na.mantissa > 0 ? 1 : -1;

  const signA = na.mantissa > 0 ? 1 : -1;
  const signB = nb.mantissa > 0 ? 1 : -1;
  if (signA !== signB) return signA < signB ? -1 : 1;

  if (na.exp10 !== nb.exp10) {
    const expCmp = na.exp10 < nb.exp10 ? -1 : 1;
    return (signA > 0 ? expCmp : -expCmp) as -1 | 1;
  }
  if (na.mantissa === nb.mantissa) return 0;
  return na.mantissa < nb.mantissa ? -1 : 1;
}

export function negateBigNum(a: BigNum): BigNum {
  const n = normalizeBigNum(a.mantissa, a.exp10);
  if (n.mantissa === 0) return BIG_ZERO;
  return { mantissa: -n.mantissa, exp10: n.exp10 };
}

export function absBigNum(a: BigNum): BigNum {
  const n = normalizeBigNum(a.mantissa, a.exp10);
  if (n.mantissa === 0) return BIG_ZERO;
  return { mantissa: Math.abs(n.mantissa), exp10: n.exp10 };
}

export function maxBigNum(a: BigNum, b: BigNum): BigNum {
  return compareBigNum(a, b) >= 0 ? normalizeBigNum(a.mantissa, a.exp10) : normalizeBigNum(b.mantissa, b.exp10);
}

export function minBigNum(a: BigNum, b: BigNum): BigNum {
  return compareBigNum(a, b) <= 0 ? normalizeBigNum(a.mantissa, a.exp10) : normalizeBigNum(b.mantissa, b.exp10);
}

export function clampBigNum(val: BigNum, min: BigNum, max: BigNum): BigNum {
  if (compareBigNum(val, min) < 0) return normalizeBigNum(min.mantissa, min.exp10);
  if (compareBigNum(val, max) > 0) return normalizeBigNum(max.mantissa, max.exp10);
  return normalizeBigNum(val.mantissa, val.exp10);
}

/** Adds two BigNums with exact integer fast-path below 1e15 and 17-digit exponent alignment. */
export function addBigNum(a: BigNum, b: BigNum): BigNum {
  const na = normalizeBigNum(a.mantissa, a.exp10);
  const nb = normalizeBigNum(b.mantissa, b.exp10);
  if (na.mantissa === 0) return nb;
  if (nb.mantissa === 0) return na;

  if (na.exp10 >= 0 && na.exp10 <= 15 && nb.exp10 >= 0 && nb.exp10 <= 15) {
    const va = toNumber(na);
    const vb = toNumber(nb);
    if (
      Number.isInteger(va) &&
      Number.isInteger(vb) &&
      Math.abs(va) <= MAX_EXACT_INT &&
      Math.abs(vb) <= MAX_EXACT_INT
    ) {
      const sum = va + vb;
      if (Math.abs(sum) < MAX_EXACT_INT) {
        return fromNumber(sum);
      }
    }
  }

  const diff = na.exp10 - nb.exp10;
  if (diff > 17) return na;
  if (diff < -17) return nb;

  if (diff >= 0) {
    const sumM = na.mantissa + nb.mantissa * Math.pow(10, -diff);
    return normalizeBigNum(sumM, na.exp10);
  }
  const sumM = nb.mantissa + na.mantissa * Math.pow(10, diff);
  return normalizeBigNum(sumM, nb.exp10);
}

/** Subtracts b from a. */
export function subBigNum(a: BigNum, b: BigNum): BigNum {
  return addBigNum(a, negateBigNum(b));
}

/** Multiplies two BigNums without overflowing IEEE-754 doubles. */
export function mulBigNum(a: BigNum, b: BigNum): BigNum {
  const na = normalizeBigNum(a.mantissa, a.exp10);
  const nb = normalizeBigNum(b.mantissa, b.exp10);
  if (na.mantissa === 0 || nb.mantissa === 0) return BIG_ZERO;

  if (na.exp10 >= 0 && na.exp10 < 15 && nb.exp10 >= 0 && nb.exp10 < 15 && na.exp10 + nb.exp10 < 15) {
    const va = toNumber(na);
    const vb = toNumber(nb);
    if (Number.isInteger(va) && Number.isInteger(vb)) {
      const prod = va * vb;
      if (Math.abs(prod) < MAX_EXACT_INT) {
        return fromNumber(prod);
      }
    }
  }

  const expSum = clampExp(na.exp10 + nb.exp10);
  return normalizeBigNum(na.mantissa * nb.mantissa, expSum);
}

/** Divides a by b. Division by zero returns BIG_ZERO so values never become Infinity or NaN. */
export function divBigNum(a: BigNum, b: BigNum): BigNum {
  const na = normalizeBigNum(a.mantissa, a.exp10);
  const nb = normalizeBigNum(b.mantissa, b.exp10);
  if (na.mantissa === 0 || nb.mantissa === 0) return BIG_ZERO;
  const expDiff = clampExp(na.exp10 - nb.exp10);
  return normalizeBigNum(na.mantissa / nb.mantissa, expDiff);
}

/** Square root of a non-negative BigNum. Negative inputs return BIG_ZERO. */
export function sqrtBigNum(a: BigNum): BigNum {
  const n = normalizeBigNum(a.mantissa, a.exp10);
  if (n.mantissa <= 0) return BIG_ZERO;
  if (n.exp10 % 2 === 0) {
    return normalizeBigNum(Math.sqrt(n.mantissa), n.exp10 / 2);
  }
  return normalizeBigNum(Math.sqrt(n.mantissa * 10), (n.exp10 - 1) / 2);
}

/**
 * Raises a BigNum to a finite real exponent p.
 * Uses base-10 logarithms so huge powers (e.g. 10^1000000) never overflow.
 * Negative bases with non-integer exponents return BIG_ZERO (never NaN).
 */
export function powBigNum(a: BigNum, p: number): BigNum {
  const na = normalizeBigNum(a.mantissa, a.exp10);
  if (!Number.isFinite(p)) {
    if (Number.isNaN(p)) return BIG_ZERO;
    return p > 0 ? { mantissa: MAX_MANTISSA, exp10: MAX_EXP10 } : BIG_ZERO;
  }
  if (p === 0) return BIG_ONE;
  if (na.mantissa === 0) return BIG_ZERO;
  if (p === 1) return na;

  let sign = 1;
  if (na.mantissa < 0) {
    if (!Number.isInteger(p)) return BIG_ZERO;
    sign = Math.abs(p) % 2 === 1 ? -1 : 1;
  }

  const log10Base = Math.log10(Math.abs(na.mantissa)) + na.exp10;
  const log10Res = log10Base * p;
  if (!Number.isFinite(log10Res)) {
    return log10Res > 0 ? { mantissa: sign * MAX_MANTISSA, exp10: MAX_EXP10 } : BIG_ZERO;
  }
  if (log10Res > MAX_EXP10) {
    return { mantissa: sign * MAX_MANTISSA, exp10: MAX_EXP10 };
  }
  if (log10Res < -MAX_EXP10) {
    return BIG_ZERO;
  }

  const newExp = Math.floor(log10Res);
  const frac = log10Res - newExp;
  const newMantissa = sign * Math.pow(10, frac);
  return normalizeBigNum(newMantissa, newExp);
}

/** Floors a BigNum toward -Infinity, preserving exact integers below 1e15. */
export function floorBigNum(a: BigNum): BigNum {
  const n = normalizeBigNum(a.mantissa, a.exp10);
  if (n.mantissa === 0) return BIG_ZERO;
  if (n.exp10 >= 16) return n;
  if (n.exp10 < 0) {
    return n.mantissa > 0 ? BIG_ZERO : { mantissa: -1, exp10: 0 };
  }
  const scaled = toNumber(n);
  if (n.exp10 === 15 && Math.abs(scaled) >= TWO_POW_52) {
    return n;
  }
  const floored = Math.floor(scaled);
  const candidate = fromNumber(floored);
  if (compareBigNum(candidate, n) > 0) {
    return fromNumber(floored - 1);
  }
  return candidate;
}

const SHORT_SUFFIXES = ['', 'K', 'M', 'B', 'T', 'Qa', 'Qi', 'Sx', 'Sp', 'Oc', 'No', 'Dc'];

/** Formats a BigNum for display. Never outputs NaN or Infinity. */
export function formatBigNum(a: BigNum, decimals = 2): string {
  const n = normalizeBigNum(a.mantissa, a.exp10);
  if (n.mantissa === 0) return '0';
  const d = Math.max(0, Math.min(6, Math.trunc(decimals)));

  if (n.exp10 >= 0 && n.exp10 < 3) {
    const val = toNumber(n);
    return Number.isInteger(val) ? String(val) : val.toFixed(d).replace(/\.?0+$/, '');
  }
  if (n.exp10 >= 3 && n.exp10 < SHORT_SUFFIXES.length * 3) {
    const tier = Math.floor(n.exp10 / 3);
    const scaled = n.mantissa * Math.pow(10, n.exp10 - tier * 3);
    return `${scaled.toFixed(d).replace(/\.?0+$/, '')}${SHORT_SUFFIXES[tier]}`;
  }
  return `${n.mantissa.toFixed(d)}e${n.exp10 >= 0 ? '+' : ''}${n.exp10}`;
}
