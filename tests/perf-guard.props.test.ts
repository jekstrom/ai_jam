import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import {
  HERO_DIE_CAP_MAX,
  HERO_DIE_CAP_MIN,
} from '../src/dice/handoff.ts';
import {
  PerfGuard,
  PerfGuardSettingsSchema,
  defaultPerfGuardSettings,
  type PerfGuardStorage,
} from '../src/dice/perfGuard.ts';

function createMemoryStorage(): PerfGuardStorage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe('perf guard properties', () => {
  it('always keeps hero cap within [minHeroCap, maxHeroCap] and [100, 3000]', async () => {
    await check(
      'perfGuard.bounds',
      fc.property(
        fc.integer({ min: HERO_DIE_CAP_MIN, max: 1500 }),
        fc.integer({ min: 1500, max: HERO_DIE_CAP_MAX }),
        fc.array(fc.double({ min: 1, max: 120, noNaN: true, noDefaultInfinity: true }), { minLength: 10, maxLength: 120 }),
        (minHeroCap, maxHeroCap, frameTimes) => {
          const applied: number[] = [];
          const guard = new PerfGuard({
            storage: createMemoryStorage(),
            applyCap: (cap) => {
              applied.push(cap);
              return cap;
            },
          });
          guard.updateSettings({ minHeroCap, maxHeroCap, cooldownFrames: 5, windowSize: 10 });
          for (const ms of frameTimes) {
            const st = guard.recordFrame(ms);
            expect(st.currentCap).toBeGreaterThanOrEqual(minHeroCap);
            expect(st.currentCap).toBeLessThanOrEqual(maxHeroCap);
            expect(st.currentCap).toBeGreaterThanOrEqual(HERO_DIE_CAP_MIN);
            expect(st.currentCap).toBeLessThanOrEqual(HERO_DIE_CAP_MAX);
          }
        },
      ),
    );
  });

  it('lowers the hero cap monotonically under sustained frame times above targetFrameMs', async () => {
    await check(
      'perfGuard.monotonicDown',
      fc.property(
        fc.double({ min: 20, max: 50, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 1, max: 40, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 5, max: 20 }),
        (targetFrameMs, excessMs, cooldownFrames) => {
          const guard = new PerfGuard({
            storage: createMemoryStorage(),
            applyCap: (c) => c,
          });
          guard.updateSettings({
            targetFrameMs,
            minHeroCap: 400,
            maxHeroCap: 2000,
            windowSize: 10,
            cooldownFrames,
          });

          let prevCap = guard.getCurrentCap();
          for (let i = 0; i < cooldownFrames * 6; i++) {
            const st = guard.recordFrame(targetFrameMs + excessMs);
            expect(st.currentCap).toBeLessThanOrEqual(prevCap);
            prevCap = st.currentCap;
          }
          expect(guard.getCurrentCap()).toBeLessThan(2000);
        },
      ),
    );
  });

  it('hysteresis deadband prevents cap oscillation between recoverThreshold and targetFrameMs', async () => {
    await check(
      'perfGuard.hysteresis',
      fc.property(
        fc.double({ min: 25, max: 45, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.55, max: 0.85, noNaN: true, noDefaultInfinity: true }),
        (targetFrameMs, hysteresisLowRatio) => {
          const guard = new PerfGuard({
            storage: createMemoryStorage(),
            applyCap: (c) => c,
          });
          guard.updateSettings({
            targetFrameMs,
            hysteresisLowRatio,
            minHeroCap: 600,
            maxHeroCap: 2000,
            windowSize: 10,
            cooldownFrames: 5,
          });
          guard.setManualCap(1200);
          const before = guard.status().adjustments;
          const midMs = targetFrameMs * ((1 + hysteresisLowRatio) * 0.5);
          for (let i = 0; i < 60; i++) {
            guard.recordFrame(midMs);
          }
          expect(guard.getCurrentCap()).toBe(1200);
          expect(guard.status().adjustments).toBe(before);
        },
      ),
    );
  });

  it('settings persist through storage and reject unknown keys strictly', async () => {
    await check(
      'perfGuard.persistence',
      fc.property(
        fc.boolean(),
        fc.double({ min: 16, max: 60, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 200, max: 1000 }),
        fc.integer({ min: 1000, max: 2800 }),
        (enabled, targetFrameMs, minHeroCap, maxHeroCap) => {
          const storage = createMemoryStorage();
          const g1 = new PerfGuard({ storage, applyCap: (c) => c });
          g1.updateSettings({ enabled, targetFrameMs, minHeroCap, maxHeroCap });

          const g2 = new PerfGuard({ storage, applyCap: (c) => c });
          expect(g2.getSettings()).toEqual(g1.getSettings());

          expect(
            PerfGuardSettingsSchema.safeParse({ ...defaultPerfGuardSettings(), unknownFlag: true }).success,
          ).toBe(false);
        },
      ),
    );
  });
});
