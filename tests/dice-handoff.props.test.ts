import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import {
  BIG_NUM_ZERO,
  BigNumSchema,
  DIE_TYPE_COUNT,
  DiceHandoffEventSchema,
  FLOATS_PER_DIE,
  FluidTotalsSchema,
  HERO_DIE_CAP_DEFAULT,
  HERO_DIE_CAP_MAX,
  HERO_DIE_CAP_MIN,
  addBigNum,
  bigNumFromNumber,
  clampHeroDieCap,
  compareBigNum,
  createFrameBuffers,
  formatBigNum,
  getFrameTransferables,
  getHeroDieCap,
  mulBigNum,
  normalizeBigNum,
  setHeroDieCap,
  validateFrameTransforms,
  type BigNumShape,
} from '../src/dice/handoff.ts';

const bigNumArb: fc.Arbitrary<BigNumShape> = fc.oneof(
  fc.constant({ mantissa: 0, exp10: 0 }),
  fc
    .tuple(
      fc.double({ min: 1, max: 9.999999, noNaN: true, noDefaultInfinity: true }),
      fc.constantFrom(-1, 1),
      fc.integer({ min: -50, max: 500 }),
    )
    .map(([m, sign, exp10]) => normalizeBigNum(sign * m, exp10)),
);

const positiveBigNumArb: fc.Arbitrary<BigNumShape> = fc
  .tuple(
    fc.double({ min: 1, max: 9.999999, noNaN: true, noDefaultInfinity: true }),
    fc.integer({ min: 0, max: 300 }),
  )
  .map(([m, exp10]) => normalizeBigNum(m, exp10));

describe('dice handoff contract properties', () => {
  it('normalizeBigNum always produces a valid BigNumSchema value', async () => {
    await check(
      'dice.bigNum.normalize',
      fc.property(
        fc.double({ min: -1e100, max: 1e100, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: -200, max: 200 }),
        (m, exp10) => {
          const v = normalizeBigNum(m, exp10);
          expect(BigNumSchema.safeParse(v).success).toBe(true);
          if (v.mantissa === 0) {
            expect(v.exp10).toBe(0);
          } else {
            expect(Math.abs(v.mantissa)).toBeGreaterThanOrEqual(1);
            expect(Math.abs(v.mantissa)).toBeLessThan(10);
          }
        },
      ),
    );
  });

  it('addBigNum and mulBigNum preserve normalization and commutativity', async () => {
    await check(
      'dice.bigNum.algebra',
      fc.property(positiveBigNumArb, positiveBigNumArb, (a, b) => {
        const ab = addBigNum(a, b);
        const ba = addBigNum(b, a);
        expect(BigNumSchema.safeParse(ab).success).toBe(true);
        expect(ab.exp10).toBe(ba.exp10);
        expect(ab.mantissa).toBeCloseTo(ba.mantissa, 10);

        const prodAB = mulBigNum(a, b);
        const prodBA = mulBigNum(b, a);
        expect(BigNumSchema.safeParse(prodAB).success).toBe(true);
        expect(prodAB.exp10).toBe(prodBA.exp10);
        expect(prodAB.mantissa).toBeCloseTo(prodBA.mantissa, 10);

        expect(addBigNum(a, BIG_NUM_ZERO)).toEqual(a);
        expect(mulBigNum(a, BIG_NUM_ZERO)).toEqual(BIG_NUM_ZERO);
        expect(mulBigNum(a, bigNumFromNumber(1)).exp10).toBe(a.exp10);
      }),
    );
  });

  it('compareBigNum is antisymmetric and formatBigNum produces non-empty strings', async () => {
    await check(
      'dice.bigNum.compareAndFormat',
      fc.property(bigNumArb, bigNumArb, (a, b) => {
        expect(compareBigNum(a, a)).toBe(0);
        expect(compareBigNum(a, b)).toBe(-compareBigNum(b, a) || 0);
        const text = formatBigNum(a);
        expect(text.length).toBeGreaterThan(0);
        expect(text.includes('NaN')).toBe(false);
      }),
    );
  });

  it('events and fluid totals schemas round-trip valid payloads and reject unknown keys', async () => {
    await check(
      'dice.handoff.schemas',
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 0, max: DIE_TYPE_COUNT - 1 }),
        fc.integer({ min: 1, max: 500 }),
        fc.double({ min: 0, max: 1e6, noNaN: true, noDefaultInfinity: true }),
        positiveBigNumArb,
        (id, type, count, mass, value) => {
          const spawn = { kind: 'spawn' as const, id, type, value };
          const merge = { kind: 'merge' as const, ids: [id], into: 'fluid' as const, mass, value };
          const crystal = {
            kind: 'crystallize' as const,
            count,
            type,
            origin: [0, 1, 0] as [number, number, number],
            radius: 2.5,
          };
          const bake = {
            kind: 'bake' as const,
            ids: [id],
            transforms: [0, 0, 0, 0, 0, 0, 1],
            types: [type],
            mass,
            value,
          };
          expect(DiceHandoffEventSchema.safeParse(spawn).success).toBe(true);
          expect(DiceHandoffEventSchema.safeParse(merge).success).toBe(true);
          expect(DiceHandoffEventSchema.safeParse(crystal).success).toBe(true);
          expect(DiceHandoffEventSchema.safeParse(bake).success).toBe(true);
          expect(DiceHandoffEventSchema.safeParse({ ...spawn, extra: 1 }).success).toBe(false);
          expect(DiceHandoffEventSchema.safeParse({ ...bake, extra: true }).success).toBe(false);

          const fluid = { mass, value };
          expect(FluidTotalsSchema.safeParse(fluid).success).toBe(true);
          expect(FluidTotalsSchema.safeParse({ ...fluid, extra: true }).success).toBe(false);
        },
      ),
    );
  });

  it('hero die cap clamps to [100, 3000] and is idempotent', async () => {
    await check(
      'dice.heroCap.clamp',
      fc.property(fc.double({ min: -10_000, max: 100_000, noNaN: true, noDefaultInfinity: true }), (raw) => {
        const clamped = clampHeroDieCap(raw);
        expect(clamped).toBeGreaterThanOrEqual(HERO_DIE_CAP_MIN);
        expect(clamped).toBeLessThanOrEqual(HERO_DIE_CAP_MAX);
        expect(Number.isInteger(clamped)).toBe(true);
        expect(clampHeroDieCap(clamped)).toBe(clamped);

        const applied = setHeroDieCap(raw);
        expect(applied).toBe(clamped);
        expect(getHeroDieCap()).toBe(clamped);
      }),
    );
    expect(clampHeroDieCap(Number.NaN)).toBe(HERO_DIE_CAP_DEFAULT);
    setHeroDieCap(HERO_DIE_CAP_DEFAULT);
  });

  it('frame buffers allocate transferable arrays and validate tier ranges', async () => {
    await check(
      'dice.frame.buffers',
      fc.property(fc.integer({ min: 0, max: 250 }), fc.integer({ min: 0, max: 250 }), (t1, t2) => {
        const total = t1 + t2;
        const frame = createFrameBuffers(total);
        frame.count = total;
        frame.tiers = {
          tier1: { offset: 0, count: t1 },
          tier2: { offset: t1, count: t2 },
        };
        expect(frame.transforms.length).toBe(total * FLOATS_PER_DIE);
        expect(frame.types.length).toBe(total);
        expect(frame.ids.length).toBe(total);
        expect(frame.settled.length).toBe(total);
        expect(validateFrameTransforms(frame)).toBe(true);
        const transferables = getFrameTransferables(frame);
        expect(transferables.length).toBe(4);

        frame.tiers = {
          tier1: { offset: 0, count: total + 1 },
          tier2: { offset: 0, count: 0 },
        };
        expect(validateFrameTransforms(frame)).toBe(false);
      }),
    );
  });
});
