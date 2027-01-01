import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { SeededRng } from '../src/engine/rng.ts';
import {
  BIG_ONE,
  BIG_ZERO,
  BigNumSchema,
  MAX_EXP10,
  addBigNum,
  compareBigNum,
  divBigNum,
  floorBigNum,
  formatBigNum,
  fromBigInt,
  fromNumber,
  isValidBigNum,
  mulBigNum,
  normalizeBigNum,
  powBigNum,
  sqrtBigNum,
  subBigNum,
  toBigInt,
  toNumber,
  type BigNum,
} from '../src/game/core/bigNum.ts';
import {
  DIE_SIDES,
  DIE_TYPES,
  EXACT_ROLL_THRESHOLD,
  resolveFacesBigNum,
  rollDicePool,
  rollUniform,
  type DieType,
} from '../src/game/core/diceRoll.ts';
import {
  DiceFlowEventSchema,
  FluidTotalsSchema,
  HERO_DIE_CAP_MAX,
  HERO_DIE_CAP_MIN,
  HeroDieBudget,
  defaultDieMass,
  getHeroDieCap,
  setHeroDieCap,
  type IncomingDieRequest,
  type TrackedPhysicalDie,
} from '../src/game/core/diceFlow.ts';
import { GranularDiceTier } from '../src/dice/granularTier.ts';
import { FIXED_SIM_DT, FixedStepAccumulator } from '../src/game/core/fixedStep.ts';
import { getDieShape } from '../src/dice/polyhedra.ts';

const arbDieType: fc.Arbitrary<DieType> = fc.constantFrom(...DIE_TYPES);

const arbBigNum: fc.Arbitrary<BigNum> = fc.oneof(
  fc.constant(BIG_ZERO),
  fc.record({
    sign: fc.constantFrom(-1, 1),
    mantissa: fc.double({ min: 1, max: 9.999999, noNaN: true, noDefaultInfinity: true }),
    exp10: fc.oneof(
      fc.integer({ min: -50, max: 50 }),
      fc.integer({ min: 300, max: 1_000_000 }),
      fc.integer({ min: -1_000_000, max: -300 }),
    ),
  }).map(({ sign, mantissa, exp10 }) => normalizeBigNum(sign * mantissa, exp10)),
);

const arbPositiveBigNum: fc.Arbitrary<BigNum> = fc.record({
  mantissa: fc.double({ min: 1, max: 9.999999, noNaN: true, noDefaultInfinity: true }),
  exp10: fc.oneof(
    fc.integer({ min: 0, max: 20 }),
    fc.integer({ min: 308, max: 1_000_000 }),
  ),
}).map(({ mantissa, exp10 }) => normalizeBigNum(mantissa, exp10));

describe('BigNum properties', () => {
  it('normalization and schema invariants hold for any finite or edge-case input', async () => {
    await check(
      'bignum-normalize-never-nan-or-inf',
      fc.property(
        fc.oneof(
          fc.double({ noNaN: false, noDefaultInfinity: false }),
          fc.constantFrom(0, -0, NaN, Infinity, -Infinity, Number.MAX_VALUE, -Number.MAX_VALUE, Number.MIN_VALUE),
        ),
        fc.oneof(
          fc.integer({ min: -2_000_000_000, max: 2_000_000_000 }),
          fc.constantFrom(0, NaN, Infinity, -Infinity, MAX_EXP10 + 100, -MAX_EXP10 - 100),
        ),
        (m, e) => {
          const b = normalizeBigNum(m, e);
          expect(isValidBigNum(b)).toBe(true);
          expect(BigNumSchema.safeParse(b).success).toBe(true);
          const asNum = toNumber(b);
          expect(Number.isFinite(asNum)).toBe(true);
          expect(Number.isNaN(asNum)).toBe(false);
          const formatted = formatBigNum(b);
          expect(formatted.includes('NaN')).toBe(false);
          expect(formatted.includes('Infinity')).toBe(false);
        },
      ),
    );
  });

  it('arithmetic operations never produce NaN or Infinity, including beyond 1e308 and 1e1000000', async () => {
    await check(
      'bignum-arithmetic-finite',
      fc.property(
        arbBigNum,
        arbBigNum,
        fc.double({ min: -1000, max: 1000, noNaN: false, noDefaultInfinity: false }),
        (a, b, p) => {
          for (const res of [
            addBigNum(a, b),
            subBigNum(a, b),
            mulBigNum(a, b),
            divBigNum(a, b),
            powBigNum(a, p),
            sqrtBigNum(a),
            floorBigNum(a),
          ]) {
            expect(isValidBigNum(res)).toBe(true);
            expect(BigNumSchema.safeParse(res).success).toBe(true);
          }
        },
      ),
    );
  });

  it('add and mul are commutative and respect zero/one identities', async () => {
    await check(
      'bignum-algebraic-laws',
      fc.property(arbBigNum, arbBigNum, (a, b) => {
        expect(compareBigNum(addBigNum(a, b), addBigNum(b, a))).toBe(0);
        expect(compareBigNum(mulBigNum(a, b), mulBigNum(b, a))).toBe(0);
        expect(compareBigNum(addBigNum(a, BIG_ZERO), a)).toBe(0);
        expect(compareBigNum(mulBigNum(a, BIG_ONE), a)).toBe(0);
        expect(compareBigNum(mulBigNum(a, BIG_ZERO), BIG_ZERO)).toBe(0);
        expect(compareBigNum(subBigNum(a, a), BIG_ZERO)).toBe(0);
      }),
    );
  });

  it('compareBigNum is a total order and matches JS number ordering in finite range', async () => {
    await check(
      'bignum-total-order',
      fc.property(
        fc.double({ min: -1e100, max: 1e100, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -1e100, max: 1e100, noNaN: true, noDefaultInfinity: true }),
        (x, y) => {
          const bx = fromNumber(x);
          const by = fromNumber(y);
          const cmp = compareBigNum(bx, by);
          const rev = compareBigNum(by, bx);
          expect(cmp).toBe(-rev === 0 ? 0 : -rev);
          if (x < y && Math.abs(x - y) > Math.max(Math.abs(x), Math.abs(y)) * 1e-12) {
            expect(cmp).toBe(-1);
          } else if (x > y && Math.abs(x - y) > Math.max(Math.abs(x), Math.abs(y)) * 1e-12) {
            expect(cmp).toBe(1);
          }
        },
      ),
    );
  });

  it('powBigNum handles extreme exponents up to 1e1000000 without overflow', async () => {
    await check(
      'bignum-huge-pow',
      fc.property(fc.integer({ min: 1, max: 1_000_000 }), (exp) => {
        const p = powBigNum(fromNumber(10), exp);
        expect(isValidBigNum(p)).toBe(true);
        expect(p.exp10).toBe(exp);
        expect(p.mantissa).toBeCloseTo(1, 6);
      }),
    );
  });

  it('BigInt round-trips accurately for integers within safe mantissa precision', async () => {
    await check(
      'bignum-bigint-roundtrip',
      fc.property(fc.bigInt({ min: -10_000_000_000_000n, max: 10_000_000_000_000n }), (n) => {
        const b = fromBigInt(n);
        expect(isValidBigNum(b)).toBe(true);
        expect(toBigInt(b)).toBe(n);
      }),
    );
  });

  it('floorBigNum never exceeds the original value', async () => {
    await check(
      'bignum-floor-le',
      fc.property(arbBigNum, (a) => {
        const f = floorBigNum(a);
        expect(isValidBigNum(f)).toBe(true);
        expect(compareBigNum(f, a)).toBeLessThanOrEqual(0);
      }),
    );
  });

  it('floorBigNum and resolveFacesBigNum are exact for all integers 1..1000 and safe integers below 1e15', async () => {
    // Exhaustive check across 1..1000 (catches prior 113 -> 112 and 201 -> 200 drift)
    for (let n = 1; n <= 1000; n++) {
      const bn = fromNumber(n);
      const floored = floorBigNum(bn);
      expect(toNumber(bn)).toBe(n);
      expect(toNumber(floored)).toBe(n);
      expect(compareBigNum(floored, bn)).toBe(0);
      expect(toNumber(resolveFacesBigNum(n))).toBe(n);
      expect(toNumber(resolveFacesBigNum(bn))).toBe(n);
    }

    await check(
      'bignum-exact-int-floor-add-sub-mul',
      fc.property(
        fc.integer({ min: -1_000_000_000, max: 1_000_000_000 }),
        fc.integer({ min: -1_000_000_000, max: 1_000_000_000 }),
        (a, b) => {
          const ba = fromNumber(a);
          const bb = fromNumber(b);
          expect(toNumber(ba)).toBe(a);
          expect(toNumber(floorBigNum(ba))).toBe(a);
          expect(toNumber(addBigNum(ba, bb))).toBe(a + b);
          expect(toNumber(subBigNum(ba, bb))).toBe(a - b);
          expect(toNumber(floorBigNum(subBigNum(ba, bb)))).toBe(a - b);
          const smallA = a % 10_000_000;
          const smallB = b % 10_000_000;
          expect(toNumber(mulBigNum(fromNumber(smallA), fromNumber(smallB)))).toBe(smallA * smallB);
        },
      ),
    );
    // Regression: subBigNum(fromNumber(12), fromNumber(4)) must be exact 8, not 7.999999999999999
    const diff = subBigNum(fromNumber(12), fromNumber(4));
    expect(diff).toEqual({ mantissa: 8, exp10: 0 });
    expect(toNumber(floorBigNum(diff))).toBe(8);
  });
});

describe('rollUniform properties (unbounded BigNum faces)', () => {
  it('stays in [1, n] and is deterministic per seed across small and astronomical n', async () => {
    await check(
      'roll-uniform-bounds-and-determinism',
      fc.property(
        fc.oneof(
          fc.integer({ min: 1, max: 1000 }).map(fromNumber),
          fc.constantFrom(
            normalizeBigNum(1, 6),
            normalizeBigNum(1, 100),
            normalizeBigNum(1, 100_000),
            normalizeBigNum(9.007199254740991, 15),
          ),
          arbPositiveBigNum,
        ),
        fc.integer({ min: 1, max: 0x7fffffff }),
        (n, seed) => {
          const floored = floorBigNum(n);
          const r1 = rollUniform(new SeededRng(seed), floored);
          const r2 = rollUniform(new SeededRng(seed), floored);
          expect(r1).toEqual(r2);
          expect(isValidBigNum(r1)).toBe(true);
          expect(compareBigNum(r1, BIG_ONE)).toBeGreaterThanOrEqual(0);
          expect(compareBigNum(r1, floored)).toBeLessThanOrEqual(0);
        },
      ),
    );
  });

  it('passes chi-square uniformity test for small n (rejection sampling, no modulo bias)', async () => {
    await check(
      'roll-uniform-chi-square-small-n',
      fc.property(
        fc.integer({ min: 2, max: 20 }),
        fc.integer({ min: 1, max: 0x7fffffff }),
        (n, seed) => {
          const rng = new SeededRng(seed);
          const samples = 4000;
          const counts = new Array<number>(n).fill(0);
          const nBig = fromNumber(n);
          for (let i = 0; i < samples; i++) {
            const v = Math.trunc(toNumber(rollUniform(rng, nBig)));
            expect(v).toBeGreaterThanOrEqual(1);
            expect(v).toBeLessThanOrEqual(n);
            counts[v - 1] += 1;
          }
          const expected = samples / n;
          let chi2 = 0;
          for (let i = 0; i < n; i++) {
            const diff = counts[i] - expected;
            chi2 += (diff * diff) / expected;
          }
          // Generous upper critical bound (p < 1e-6 for df <= 19 is ~56; catches any bias cleanly)
          expect(chi2).toBeLessThan(65);
        },
      ),
      { numRuns: 25 },
    );
  });

  it('shows rough uniformity across quartiles for huge n (1e6, 1e100, 1e100000)', async () => {
    await check(
      'roll-uniform-huge-n-quartiles',
      fc.property(
        fc.constantFrom(
          normalizeBigNum(1, 6),
          normalizeBigNum(1, 100),
          normalizeBigNum(1, 100_000),
        ),
        fc.integer({ min: 1, max: 0x7fffffff }),
        (nBig, seed) => {
          const rng = new SeededRng(seed);
          const samples = 800;
          const quartiles = [0, 0, 0, 0];
          let sumRatio = 0;
          for (let i = 0; i < samples; i++) {
            const r = rollUniform(rng, nBig);
            expect(compareBigNum(r, BIG_ONE)).toBeGreaterThanOrEqual(0);
            expect(compareBigNum(r, nBig)).toBeLessThanOrEqual(0);
            const ratio = toNumber(divBigNum(r, nBig));
            expect(ratio).toBeGreaterThanOrEqual(0);
            expect(ratio).toBeLessThanOrEqual(1);
            sumRatio += ratio;
            const q = Math.min(3, Math.floor(ratio * 4));
            quartiles[q] += 1;
          }
          const meanRatio = sumRatio / samples;
          expect(Math.abs(meanRatio - 0.5)).toBeLessThan(0.08);
          for (const qCount of quartiles) {
            expect(qCount).toBeGreaterThan(samples * 0.15);
            expect(qCount).toBeLessThan(samples * 0.35);
          }
        },
      ),
      { numRuns: 15 },
    );
  });
});

describe('Seeded dice-roll pool properties', () => {
  it('is deterministic and strictly bounded in [count, count * faces] for arbitrary BigNum faces and counts', async () => {
    await check(
      'dice-roll-determinism-and-bounds',
      fc.property(
        fc.oneof(
          arbDieType.map((t) => fromNumber(DIE_SIDES[t])),
          arbPositiveBigNum,
        ),
        fc.oneof(
          fc.integer({ min: 0, max: EXACT_ROLL_THRESHOLD * 3 }).map(fromNumber),
          arbPositiveBigNum,
        ),
        fc.integer({ min: 1, max: 0x7fffffff }),
        (faces, count, seed) => {
          const r1 = rollDicePool(faces, count, new SeededRng(seed));
          const r2 = rollDicePool(faces, count, new SeededRng(seed));
          expect(r1).toEqual(r2);

          const flooredCount = floorBigNum(count);
          const flooredFaces = floorBigNum(faces);
          if (compareBigNum(flooredCount, BIG_ZERO) <= 0 || compareBigNum(flooredFaces, BIG_ZERO) <= 0) {
            expect(compareBigNum(r1.total, BIG_ZERO)).toBe(0);
            expect(r1.rolls.length).toBe(0);
            return;
          }

          const minTotal = flooredCount;
          const maxTotal = mulBigNum(flooredCount, flooredFaces);
          expect(compareBigNum(r1.total, minTotal)).toBeGreaterThanOrEqual(0);
          expect(compareBigNum(r1.total, maxTotal)).toBeLessThanOrEqual(0);

          if (r1.mode === 'exact') {
            let sum: BigNum = BIG_ZERO;
            for (const f of r1.rolls) {
              expect(compareBigNum(f, BIG_ONE)).toBeGreaterThanOrEqual(0);
              expect(compareBigNum(f, flooredFaces)).toBeLessThanOrEqual(0);
              sum = addBigNum(sum, f);
            }
            expect(compareBigNum(r1.total, sum)).toBe(0);
          } else {
            expect(r1.rolls.length).toBe(0);
          }
        },
      ),
    );
  });

  it('statistical roll average converges near the theoretical mean (faces + 1) / 2', async () => {
    await check(
      'dice-roll-distribution-sanity',
      fc.property(arbDieType, fc.integer({ min: 1, max: 0x7fffffff }), (dieType, seed) => {
        const rng = new SeededRng(seed);
        const n = 10_000;
        const trials = 40;
        const expectedPerDie = (DIE_SIDES[dieType] + 1) / 2;
        let sumMean = 0;
        for (let i = 0; i < trials; i++) {
          const res = rollDicePool(dieType, n, rng);
          expect(res.mode).toBe('statistical');
          sumMean += toNumber(res.total) / n;
        }
        expect(Math.abs(sumMean / trials - expectedPerDie)).toBeLessThan(0.25);
      }),
      { numRuns: 30 },
    );
  });
});

describe('Hero-die budget, fluid handoff & Tier 2 granular properties', () => {
  it('setHeroDieCap always clamps to [100, 3000]', async () => {
    await check(
      'hero-die-cap-clamp',
      fc.property(
        fc.oneof(
          fc.integer({ min: -5000, max: 10000 }),
          fc.double({ noNaN: false, noDefaultInfinity: false }),
        ),
        (raw) => {
          const cap = setHeroDieCap(raw);
          expect(cap).toBeGreaterThanOrEqual(HERO_DIE_CAP_MIN);
          expect(cap).toBeLessThanOrEqual(HERO_DIE_CAP_MAX);
          expect(getHeroDieCap()).toBe(cap);
        },
      ),
    );
    setHeroDieCap(2000);
  });

  it('planFrame never exceeds hero-die cap and emits schema-valid fluid events', async () => {
    await check(
      'hero-die-budget-invariants',
      fc.property(
        fc.integer({ min: HERO_DIE_CAP_MIN, max: 600 }),
        fc.integer({ min: 0, max: 400 }),
        fc.integer({ min: 0, max: 400 }),
        arbDieType,
        (cap, activeCount, incomingCount, dieType) => {
          const budget = new HeroDieBudget();
          const active: TrackedPhysicalDie[] = [];
          for (let i = 0; i < activeCount; i++) {
            active.push({
              id: i + 1,
              type: dieType,
              value: fromNumber((i % DIE_SIDES[dieType]) + 1),
              mass: defaultDieMass(dieType),
              settled: i % 2 === 0,
            });
          }
          const incoming: IncomingDieRequest[] = [];
          for (let i = 0; i < incomingCount; i++) {
            incoming.push({
              id: activeCount + i + 1,
              type: dieType,
              value: fromNumber((i % DIE_SIDES[dieType]) + 1),
              mass: defaultDieMass(dieType),
            });
          }

          const plan = budget.planFrame(active, incoming, cap);
          const nextActive = active.length - plan.removeIds.length + plan.spawnPhysical.length;
          expect(nextActive).toBeLessThanOrEqual(cap);
          expect(FluidTotalsSchema.safeParse(plan.fluidTotals).success).toBe(true);
          for (const ev of plan.events) {
            expect(DiceFlowEventSchema.safeParse(ev).success).toBe(true);
          }

          const expectedOverflow = Math.max(0, activeCount + incomingCount - cap);
          const mergedCount = plan.events
            .filter((e) => e.kind === 'merge')
            .reduce((acc, e) => acc + e.ids.length, 0);
          expect(mergedCount).toBe(expectedOverflow);
        },
      ),
    );
  });

  it('GranularDiceTier preserves finite transforms, honors maxDice, and emits schema-valid bake/carve events', async () => {
    await check(
      'granular-tier-invariants',
      fc.property(
        fc.integer({ min: 10, max: 500 }),
        arbDieType,
        fc.integer({ min: 1, max: 0x7fffffff }),
        (count, dieType, seed) => {
          const tier2 = new GranularDiceTier({ maxDice: 1000 });
          const spawned = tier2.spawnBurst(count, dieType, 0, 0, seed);
          expect(spawned).toBe(count);
          expect(tier2.activeCount).toBe(count);

          const carveEv = tier2.carveCrater(0, 0, 2.5, 10, dieType, seed + 1);
          expect(DiceFlowEventSchema.safeParse(carveEv).success).toBe(true);

          for (let s = 0; s < 5; s++) {
            const res = tier2.step(1 / 60);
            expect(res.activeCount).toBeLessThanOrEqual(1000);
            expect(Number.isFinite(res.stepMs)).toBe(true);
            for (const ev of res.bakeEvents) {
              expect(DiceFlowEventSchema.safeParse(ev).success).toBe(true);
            }
          }

          const n = tier2.activeCount;
          const transforms = new Float32Array(n * 7);
          const types = new Uint8Array(n);
          const ids = new Uint32Array(n);
          const settled = new Uint8Array(n);
          const packed = tier2.packInto(transforms, types, ids, settled, 0);
          expect(packed).toBe(n);
          for (let i = 0; i < n * 7; i++) {
            expect(Number.isFinite(transforms[i])).toBe(true);
          }
        },
      ),
      { numRuns: 20 },
    );
  });
});

describe('Fixed 60 Hz accumulator & polyhedra shape properties', () => {
  it('produces identical sim state hash across 60, 120, 144 and 240 Hz refresh rates with jitter', async () => {
    await check(
      'fixed-step-refresh-rate-invariance',
      fc.property(
        fc.integer({ min: 1, max: 0x7fffffff }),
        fc.integer({ min: 30, max: 180 }),
        (seed, targetTicks) => {
          const runAtHz = (hz: number, jitterSeed: number): number => {
            const acc = new FixedStepAccumulator(FIXED_SIM_DT);
            const simRng = new SeededRng(seed);
            const jitterRng = new SeededRng(jitterSeed);
            let x = 0;
            let y = 5;
            let vy = 0;
            let hash = 2166136261;

            const stepOne = (dt: number) => {
              vy += -28 * dt;
              y += vy * dt;
              x += (simRng.nextFloat() - 0.5) * 0.1;
              if (y < 0) {
                y = 0;
                vy = -vy * 0.45;
              }
              const qx = Math.round(x * 1e5);
              const qy = Math.round(y * 1e5);
              hash ^= qx;
              hash = Math.imul(hash, 16777619);
              hash ^= qy;
              hash = Math.imul(hash, 16777619);
            };

            const baseDt = 1 / hz;
            while (acc.totalTicks < targetTicks) {
              const jitter = 1 + (jitterRng.nextFloat() - 0.5) * 0.35;
              acc.advance(baseDt * jitter, (dt) => {
                if (acc.totalTicks <= targetTicks) {
                  stepOne(dt);
                }
              });
              expect(acc.alpha).toBeGreaterThanOrEqual(0);
              expect(acc.alpha).toBeLessThan(1);
            }
            return hash >>> 0;
          };

          const ref60 = runAtHz(60, seed + 1);
          expect(runAtHz(120, seed + 2)).toBe(ref60);
          expect(runAtHz(144, seed + 3)).toBe(ref60);
          expect(runAtHz(240, seed + 4)).toBe(ref60);
        },
      ),
      { numRuns: 40 },
    );
  });

  it('getDieShape(N) returns unit-scale typed arrays with opposite faces summing to N + 1', async () => {
    await check(
      'die-shape-opposite-faces',
      fc.property(fc.constantFrom(4, 6, 8, 10, 12, 20), (n) => {
        const shape = getDieShape(n);
        expect(shape.faces).toBe(n);
        expect(shape.faceValues.length).toBe(n);
        expect(shape.faceNormals.length).toBe(n * 3);
        expect(shape.faceCenters.length).toBe(n * 3);
        expect(shape.positions.length).toBeGreaterThan(0);
        expect(shape.indices.length).toBeGreaterThan(0);

        for (let i = 0; i < n; i++) {
          expect(shape.faceValues[i]).toBe(i + 1);
          const nx = shape.faceNormals[i * 3];
          const ny = shape.faceNormals[i * 3 + 1];
          const nz = shape.faceNormals[i * 3 + 2];
          expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 4);
        }

        // For symmetric polyhedra (d6, d8, d10, d12, d20), face i and face (N - 1 - i) are opposite
        // so faceValues[i] + faceValues[N - 1 - i] === N + 1 and their normals are antipodal.
        if (n >= 6) {
          for (let i = 0; i < n / 2; i++) {
            const j = n - 1 - i;
            expect(shape.faceValues[i] + shape.faceValues[j]).toBe(n + 1);
            const dot =
              shape.faceNormals[i * 3] * shape.faceNormals[j * 3] +
              shape.faceNormals[i * 3 + 1] * shape.faceNormals[j * 3 + 1] +
              shape.faceNormals[i * 3 + 2] * shape.faceNormals[j * 3 + 2];
            expect(dot).toBeLessThan(-0.95);
          }
        }
      }),
      { numRuns: 12 },
    );
  });

  it('GranularDiceTier step() reuses preallocated result buffers with zero per-step wrapper allocations', async () => {
    await check(
      'granular-zero-alloc-step',
      fc.property(fc.integer({ min: 100, max: 1000 }), fc.integer({ min: 1, max: 0x7fffffff }), (count, seed) => {
        const tier2 = new GranularDiceTier({ maxDice: 2000 });
        tier2.spawnBurst(count, 'd6', 0, 0, seed);
        const first = tier2.step(FIXED_SIM_DT);
        const firstEventsRef = first.bakeEvents;
        for (let i = 0; i < 30; i++) {
          const next = tier2.step(FIXED_SIM_DT);
          expect(next).toBe(first);
          expect(next.bakeEvents).toBe(firstEventsRef);
          expect(Number.isFinite(next.stepMs)).toBe(true);
        }
      }),
      { numRuns: 10 },
    );
  });

  it('GranularDiceTier settles 2,400-dice bursts deterministically within 280 frames without wall-trapped stragglers', async () => {
    await check(
      'granular-2400-bounded-settle',
      fc.property(fc.integer({ min: 1, max: 100_000 }), (seed) => {
        const run = (): { frames: number; baked: number } => {
          const tier2 = new GranularDiceTier();
          tier2.spawnBurst(2400, 'd8', 0, 0, seed);
          tier2.carveCrater(1, -1, 3, 0, 'd6', seed);
          let frames = 0;
          for (let f = 1; f <= 280; f++) {
            const res = tier2.step(FIXED_SIM_DT);
            if (res.activeCount === 0) {
              frames = f;
              break;
            }
          }
          return { frames, baked: tier2.totalBakedCount };
        };

        const a = run();
        const b = run();
        expect(a).toEqual(b);
        expect(a.frames).toBeGreaterThan(0);
        expect(a.frames).toBeLessThanOrEqual(280);
        expect(a.baked).toBe(2400);
      }),
      { numRuns: 15 },
    );
  });
});
