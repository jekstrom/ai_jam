import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { checkAsync } from './support/params.ts';
import { DicePhysicsEngine } from '../src/dice/physicsCore.ts';
import { DiceFrameDriver } from '../src/dice/frameDriver.ts';
import { setHeroDieCap } from '../src/game/core/diceFlow.ts';

describe('physics frame delivery', () => {
  let engine: DicePhysicsEngine;
  beforeAll(async () => {
    engine = new DicePhysicsEngine('main');
    await engine.init();
    engine.setAutoTune(false);
  });
  afterAll(() => {
    engine.reset();
    setHeroDieCap(2000);
  });

  it('delivers every baked Tier 2 die once and each carve event once', async () => {
    await checkAsync('dice-tier2-and-event-delivery',
      fc.asyncProperty(fc.integer({ min: 20, max: 2400 }), fc.integer({ min: 1, max: 100000 }),
        async (count, seed) => {
          engine.reset();
          setHeroDieCap(2000);
          const driver = new DiceFrameDriver(engine);
          engine.spawnTier2Burst(count, 'd8', 0, 0, seed);
          engine.carveCrater(1, -1, 3, 0, 'd6', seed);
          let delivered = 0;
          let carves = 0;
          let previousTick = 0;
          for (let i = 0; i < 100; i++) {
            const f = driver.advance(i % 2 === 0 ? 1 / 30 : 1 / 120);
            expect(f.tick).toBeGreaterThanOrEqual(previousTick);
            previousTick = f.tick ?? previousTick;
            expect(f.settledFaces.length).toBe(f.newlySettledCount);
            for (let j = 0; j < f.newlySettledCount; j++) expect(f.settledFaces[j]).toBe(8);
            delivered += f.newlySettledCount;
            carves += f.eventRings.carveCount;
            if (delivered === count) break;
          }
          expect(delivered).toBe(engine.getTier2Bakes().total);
          expect(delivered).toBe(count);
          expect(carves).toBe(1);
          const idle = driver.advance(1 / 60);
          expect(idle.newlySettledCount).toBe(0);
          expect(idle.eventRings.carveCount).toBe(0);
        }),
      { numRuns: 3 });
  });
});
