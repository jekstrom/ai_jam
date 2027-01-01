import { beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { formatBigNum } from '../src/game/core/bigNum.ts';
import { setHeroDieCap } from '../src/game/core/diceFlow.ts';
import { DicePhysicsEngine, OPTIMIZED_PHYSICS_OPTIONS } from '../src/dice/physicsCore.ts';
import {
  DEFAULT_HULL_BUDGET,
  HULL_BUDGET_CAP,
  HULL_BUDGET_FLOOR,
  HullBudgetTuner,
  HullSlotSelector,
  hullPriority,
  isBudgetedHullBucket,
  type HullCandidateView,
} from '../src/dice/hullBudget.ts';

interface DieView {
  id: number;
  faceBucket: number;
  settled: boolean;
  hullSlot: boolean;
  throwOrder: number;
  targetFace: number;
  value: unknown;
  prevX: number;
  prevY: number;
  prevZ: number;
}

function diceOf(engine: DicePhysicsEngine): DieView[] {
  return (engine as unknown as { dies: DieView[] }).dies;
}

function makeView(count: number, bucket: number, settled: Uint8Array, hasHull: Uint8Array, pos: Float32Array, order: Uint32Array): HullCandidateView {
  const faceBucket = new Uint16Array(count);
  faceBucket.fill(bucket);
  return {
    count,
    faceBucket,
    settled,
    posX: pos.subarray(0, count),
    posY: pos.subarray(count, count * 2),
    posZ: pos.subarray(count * 2, count * 3),
    throwOrder: order,
    hasHull,
  };
}

describe('budgeted hull collider slots', () => {
  it('selects at most the budget, only unsettled budgeted dice, and the highest-priority dice when no slots are held', async () => {
    await check(
      'dice-hull-budget-prop-1',
      fc.property(
        fc.integer({ min: 1, max: 80 }),
        fc.integer({ min: 0, max: 90 }),
        fc.constantFrom(6, 12, 20, 30, 100, 101),
        fc.array(fc.tuple(fc.integer({ min: -20, max: 20 }), fc.integer({ min: -5, max: 5 }), fc.integer({ min: -20, max: 20 }), fc.boolean()), { minLength: 1, maxLength: 80 }),
        (countRaw, budget, bucket, samples) => {
          const count = Math.min(countRaw, samples.length);
          const settled = new Uint8Array(count);
          const hasHull = new Uint8Array(count);
          const pos = new Float32Array(count * 3);
          const order = new Uint32Array(count);
          for (let i = 0; i < count; i += 1) {
            pos[i] = samples[i][0];
            pos[count + i] = samples[i][1];
            pos[count * 2 + i] = samples[i][2];
            settled[i] = samples[i][3] ? 1 : 0;
            order[i] = i;
          }
          const view = makeView(count, bucket, settled, hasHull, pos, order);
          const out = new Uint8Array(count);
          const selector = new HullSlotSelector(count);
          const selected = selector.select(view, budget, 0, 0, 0, out);
          let marked = 0;
          const chosen: number[] = [];
          for (let i = 0; i < count; i += 1) {
            if (out[i] === 1) {
              marked += 1;
              chosen.push(i);
              expect(settled[i]).toBe(0);
              expect(isBudgetedHullBucket(bucket)).toBe(true);
            }
          }
          expect(marked).toBe(selected);
          expect(selected).toBeLessThanOrEqual(budget);
          if (!isBudgetedHullBucket(bucket)) {
            expect(selected).toBe(0);
            return;
          }
          const eligible: number[] = [];
          for (let i = 0; i < count; i += 1) if (settled[i] === 0) eligible.push(i);
          eligible.sort((a, b) => {
            const pa = hullPriority(pos[a], pos[count + a], pos[count * 2 + a], 0, 0, 0);
            const pb = hullPriority(pos[b], pos[count + b], pos[count * 2 + b], 0, 0, 0);
            if (pa !== pb) return pa - pb;
            return order[a] - order[b] || a - b;
          });
          const expectCount = Math.min(budget, eligible.length);
          expect(selected).toBe(expectCount);
          expect(chosen.slice().sort((a, b) => a - b)).toEqual(eligible.slice(0, expectCount).sort((a, b) => a - b));

          const again = new Uint8Array(count);
          const selectedAgain = new HullSlotSelector(count).select(view, budget, 0, 0, 0, again);
          expect(selectedAgain).toBe(selected);
          expect(Array.from(again)).toEqual(Array.from(out));
        },
      ),
      { numRuns: 40 },
    );
  });

  it('keeps the auto-tuned and forced budget between the floor and the cap', async () => {
    await check(
      'dice-hull-budget-prop-2',
      fc.property(
        fc.array(fc.oneof(fc.double({ min: -5, max: 40, noNaN: true }), fc.constant(Number.NaN)), { minLength: 1, maxLength: 400 }),
        fc.oneof(fc.integer({ min: -50, max: 4000 }), fc.constant(null)),
        (samples, forced) => {
          const tuner = new HullBudgetTuner();
          expect(tuner.budget).toBe(DEFAULT_HULL_BUDGET);
          for (const sample of samples) {
            const budget = tuner.recordStepP95(sample);
            expect(budget).toBeGreaterThanOrEqual(HULL_BUDGET_FLOOR);
            expect(budget).toBeLessThanOrEqual(HULL_BUDGET_CAP);
            expect(budget).toBeLessThanOrEqual(DEFAULT_HULL_BUDGET);
          }
          const afterForce = tuner.forceBudget(forced);
          expect(afterForce).toBeGreaterThanOrEqual(HULL_BUDGET_FLOOR);
          expect(afterForce).toBeLessThanOrEqual(HULL_BUDGET_CAP);
          if (forced !== null) expect(tuner.forced).toBe(true);
          tuner.forceBudget(null);
          expect(tuner.forced).toBe(false);
          expect(tuner.budget).toBeGreaterThanOrEqual(HULL_BUDGET_FLOOR);
          expect(tuner.budget).toBeLessThanOrEqual(HULL_BUDGET_CAP);
        },
      ),
      { numRuns: 30 },
    );
  });

  const engine = new DicePhysicsEngine('main', { ...OPTIMIZED_PHYSICS_OPTIONS });

  beforeAll(async () => {
    await engine.init();
  });

  function snapshot(e: DicePhysicsEngine) {
    return diceOf(e).map((d) => ({
      id: d.id,
      hull: d.hullSlot,
      bucket: d.faceBucket,
      target: d.targetFace,
      value: formatBigNum(d.value as never),
    }));
  }

  it('never exceeds the budget, prefers nearer dice, keeps results and values across swaps, and repeats for a seed', async () => {
    await check(
      'dice-hull-budget-prop-3',
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 0, max: 24 }),
        fc.constantFrom(12, 20),
        fc.integer({ min: 12, max: 36 }),
        (seed, budget, faces, dieCount) => {
          const run = () => {
            engine.reset();
            engine.setAutoTune(false);
            setHeroDieCap(3000);
            engine.setRenderCapLimit(3000);
            engine.forceHullBudget(budget);
            engine.setHullFocusPoint(0, 0, 0);
            engine.spawnDice(DicePhysicsEngine.makeSeededNFaceSpecs(dieCount, faces, seed), seed);
            let reshapeEvents = 0;
            for (let t = 0; t < 18; t += 1) {
              const frame = engine.step(1 / 60);
              reshapeEvents += frame.eventRings.reshapeCount;
              const dice = diceOf(engine);
              const hulls = dice.filter((d) => d.hullSlot);
              expect(hulls.length).toBeLessThanOrEqual(engine.getHullBudget());
              expect(engine.getHullBodiesActive()).toBe(hulls.length);
              expect(engine.getHullBudget()).toBe(budget);
              for (const d of hulls) {
                expect(d.settled).toBe(false);
                expect(isBudgetedHullBucket(d.faceBucket)).toBe(true);
              }
            }
            return { snap: snapshot(engine), reshapeEvents };
          };

          const first = run();
          expect(first.reshapeEvents).toBe(0);
          const second = run();
          expect(second.snap).toEqual(first.snap);

          const dice = diceOf(engine);
          const holders = dice.filter((d) => d.hullSlot && !d.settled);
          const others = dice.filter((d) => !d.hullSlot && !d.settled && isBudgetedHullBucket(d.faceBucket));
          if (holders.length > 0 && holders.length >= budget) {
            const worst = Math.max(...holders.map((d) => hullPriority(d.prevX, d.prevY, d.prevZ, 0, 0, 0)));
            for (const d of others) {
              const p = hullPriority(d.prevX, d.prevY, d.prevZ, 0, 0, 0);
              // A challenger may wait only while it is not clearly closer than the worst holder.
              expect(p).toBeGreaterThanOrEqual(worst * 0.85 * 0.85 - 1e-6);
            }
          }

          const before = snapshot(engine).map((d) => ({ id: d.id, target: d.target, value: d.value, bucket: d.bucket }));
          engine.forceHullBudget(budget === 0 ? 24 : 0);
          let reshapeAfter = 0;
          for (let t = 0; t < 8; t += 1) {
            const frame = engine.step(1 / 60);
            reshapeAfter += frame.eventRings.reshapeCount;
            expect(diceOf(engine).filter((d) => d.hullSlot).length).toBeLessThanOrEqual(engine.getHullBudget());
          }
          expect(reshapeAfter).toBe(0);
          const after = snapshot(engine).map((d) => ({ id: d.id, target: d.target, value: d.value, bucket: d.bucket }));
          expect(after).toEqual(before);
        },
      ),
      { numRuns: 8 },
    );
  });
});
