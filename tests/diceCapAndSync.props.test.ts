import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { DicePhysicsEngine, OPTIMIZED_PHYSICS_OPTIONS } from '../src/dice/physicsCore.ts';
import { DiceFrameDriver } from '../src/dice/frameDriver.ts';
import { HERO_DIE_CAP_MAX, HERO_DIE_CAP_MIN, setHeroDieCap } from '../src/game/core/diceFlow.ts';
import { toNumber } from '../src/game/core/bigNum.ts';

describe('dice cap ownership, crystallize conservation, Tier 2 interpolation, and event rings', () => {
  let engine: DicePhysicsEngine;

  beforeAll(async () => {
    engine = new DicePhysicsEngine('main', { ...OPTIMIZED_PHYSICS_OPTIONS });
    await engine.init();
    engine.setAutoTune(false);
  });

  afterAll(() => {
    engine.reset();
    setHeroDieCap(2000);
  });

  it('lowering the cap demotes hero dice to Tier 2, raising promotes with crystallize events, and total value is conserved', async () => {
    await check(
      'dice-cap-demote-promote-conservation',
      fc.property(
        fc.integer({ min: 1, max: 100000 }),
        fc.integer({ min: 140, max: 220 }),
        fc.integer({ min: HERO_DIE_CAP_MIN, max: 130 }),
        fc.integer({ min: 160, max: 260 }),
        (seed, spawnCount, lowCap, highCap) => {
          engine.reset();
          engine.setAutoTune(false);
          engine.setRenderCapLimit(HERO_DIE_CAP_MAX);
          engine.setHeroDieCap(Math.max(spawnCount, highCap));

          const specs = DicePhysicsEngine.makeSeededSpecs(spawnCount, seed);
          engine.spawnDice(specs, seed);

          // Step enough ticks for all queued spawns to materialize into Rapier.
          for (let t = 0; t < 4; t++) {
            engine.step();
            engine.consumeEventRings();
          }

          const initialValue = engine.getTotalConservedValue();
          expect(toNumber(initialValue)).toBeGreaterThan(0);

          // Lower the cap: excess hero dice must demote to Tier 2 (NOT deleted).
          engine.setHeroDieCap(lowCap);
          engine.step();
          engine.consumeEventRings();

          const statsAfterLower = engine.getStats();
          expect(statsAfterLower.bodyCount).toBeLessThanOrEqual(lowCap);
          expect(statsAfterLower.tier2ActiveCount).toBeGreaterThan(0);
          expect(toNumber(engine.getTotalConservedValue())).toBeCloseTo(toNumber(initialValue), 6);

          // Raise the cap back up: moving Tier 2 dice promote back to Rapier and emit crystallize events.
          engine.setHeroDieCap(highCap);
          let crystallizeTotal = 0;
          for (let t = 0; t < 4; t++) {
            engine.step();
            const rings = engine.consumeEventRings();
            for (let i = 0; i < rings.crystallizeCount; i++) {
              crystallizeTotal += rings.crystallizeCounts[i];
            }
          }

          const statsAfterRaise = engine.getStats();
          expect(statsAfterRaise.bodyCount).toBeGreaterThan(lowCap);
          expect(crystallizeTotal).toBeGreaterThan(0);
          expect(toNumber(engine.getTotalConservedValue())).toBeCloseTo(toNumber(initialValue), 6);
        },
      ),
      { numRuns: 8 },
    );
  });

  it('effectiveCap equals min(engineAutoTuneCap, renderCapLimit) and frame exposes rolling worker stats', async () => {
    await check(
      'dice-cap-ownership-and-stats',
      fc.property(
        fc.integer({ min: HERO_DIE_CAP_MIN, max: HERO_DIE_CAP_MAX }),
        fc.integer({ min: HERO_DIE_CAP_MIN, max: HERO_DIE_CAP_MAX }),
        (autoCap, renderLimit) => {
          engine.reset();
          engine.setAutoTune(false);
          engine.setHeroDieCap(autoCap);
          const effective = engine.setRenderCapLimit(renderLimit);
          const expected = Math.min(autoCap, renderLimit);
          expect(effective).toBe(expected);
          expect(engine.getEffectiveCap()).toBe(expected);

          engine.setLoopTelemetry(59.5, 0.05);
          const frame = engine.step();
          expect(frame.heroDieCap).toBe(expected);
          expect(frame.renderCapLimit).toBe(renderLimit);
          expect(frame.engineAutoTuneCap).toBe(autoCap);
          expect(frame.workerMeanStepMs).toBeGreaterThanOrEqual(0);
          expect(frame.workerP95StepMs).toBeGreaterThanOrEqual(0);
          expect(frame.ticksPerSec).toBeCloseTo(59.5, 3);
          expect(frame.droppedSeconds).toBeCloseTo(0.05, 3);
          expect(frame.eventRingOverflows).toBe(0);
        },
      ),
      { numRuns: 20 },
    );
  });

  it('Tier 2 appears in the initial snapshot and carries real previous transforms after stepping', async () => {
    await check(
      'dice-tier2-initial-snapshot-and-prev-transforms',
      fc.property(
        fc.integer({ min: 1, max: 50000 }),
        fc.integer({ min: 5, max: 40 }),
        (seed, tier2Count) => {
          engine.reset();
          engine.setAutoTune(false);
          engine.setRenderCapLimit(HERO_DIE_CAP_MAX);
          engine.setHeroDieCap(2000);
          engine.spawnTier2Burst(tier2Count, 'd6', 0, 0, seed);

          const snap = engine.snapshotBeforeFirstTick();
          expect(snap.tier2Count).toBe(tier2Count);
          expect(snap.count).toBe(tier2Count);

          const frame = engine.step();
          expect(frame.tier2Count).toBe(tier2Count);
          let moved = 0;
          for (let i = 0; i < frame.tier2Count; i++) {
            const b = (frame.tier1Count + i) * 7;
            const dx = Math.abs(frame.transforms[b] - frame.prevTransforms[b]);
            const dy = Math.abs(frame.transforms[b + 1] - frame.prevTransforms[b + 1]);
            const dz = Math.abs(frame.transforms[b + 2] - frame.prevTransforms[b + 2]);
            if (dx + dy + dz > 1e-5) moved += 1;
          }
          expect(moved).toBeGreaterThan(0);
        },
      ),
      { numRuns: 10 },
    );
  });

  it('event rings double-buffer without repeating and settled buffer sizes to HERO_DIE_CAP_MAX', async () => {
    await check(
      'dice-event-ring-double-buffer',
      fc.property(fc.integer({ min: 1, max: 50000 }), (seed) => {
        engine.reset();
        engine.setAutoTune(false);
        const driver = new DiceFrameDriver(engine);
        engine.spawnDice(DicePhysicsEngine.makeSeededSpecs(12, seed), seed);

        const f1 = driver.advance(1 / 60);
        expect(f1.eventRings.capacity).toBeGreaterThanOrEqual(HERO_DIE_CAP_MAX);
        expect(f1.eventRings.spawnCount).toBe(12);
        expect(f1.eventRings.overflowCount).toBe(0);

        // Next render frame with 0 ticks must NOT repeat the spawn events.
        const f2 = driver.advance(0);
        expect(f2.eventRings.spawnCount).toBe(0);
        expect(f2.eventRings.overflowCount).toBe(0);
      }),
      { numRuns: 10 },
    );
  });
});
