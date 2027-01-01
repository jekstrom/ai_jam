import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { getHeroDieCap } from '../src/game/core/diceFlow.ts';
import {
  HERO_DIE_CAP_MAX,
  HERO_DIE_CAP_MIN,
} from '../src/dice/handoff.ts';
import {
  PerfGuard,
  PerfGuardSettingsSchema,
  defaultPerfGuardSettings,
  type PerfGuardCapChangeEvent,
  type PerfGuardCapSource,
  type PerfGuardStorage,
  type PerfGuardWorkerStats,
} from '../src/dice/perfGuard.ts';

class FakeCapSource implements PerfGuardCapSource {
  limit = 2000;
  autoTune = HERO_DIE_CAP_MAX;
  readonly writes: number[] = [];
  readonly guardWorkerStats: PerfGuardWorkerStats = {
    workerMeanStepMs: 2,
    workerP95StepMs: 3,
    ticksPerSec: 60,
    droppedSeconds: 0,
    eventRingOverflows: 0,
    heroDieCap: 2000,
  };
  setRenderCapLimit(limit: number): void {
    this.limit = limit;
    this.writes.push(limit);
    this.guardWorkerStats.heroDieCap = this.getEffectiveCap();
  }
  getEffectiveCap(): number { return Math.min(this.limit, this.autoTune); }
  getRenderCapLimit(): number { return this.limit; }
  getEngineAutoTuneCap(): number { return this.autoTune; }
}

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
          const source = new FakeCapSource();
          const guard = new PerfGuard({
            storage: createMemoryStorage(),
            source,
          });
          guard.updateSettings({ minHeroCap, maxHeroCap, cooldownFrames: 5, windowSize: 10 });
          for (const ms of frameTimes) {
            const st = guard.recordFrame(ms);
            expect(st.renderCapLimit).toBe(source.getRenderCapLimit());
            expect(st.effectiveCap).toBe(source.getEffectiveCap());
            expect(st.currentCap).toBe(source.getEffectiveCap());
            expect(st.renderCapLimit).toBeGreaterThanOrEqual(minHeroCap);
            expect(st.renderCapLimit).toBeLessThanOrEqual(maxHeroCap);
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
          const source = new FakeCapSource();
          const guard = new PerfGuard({
            storage: createMemoryStorage(),
            source,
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
          expect(source.getRenderCapLimit()).toBeLessThan(2000);
          let previousWrite = HERO_DIE_CAP_MAX;
          for (const w of source.writes) {
            // Settings are applied before sampling; after the 2000 maximum is set, writes only decrease.
            if (w <= 2000) {
              expect(w).toBeLessThanOrEqual(previousWrite);
              previousWrite = w;
            }
          }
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
          const source = new FakeCapSource();
          const guard = new PerfGuard({
            storage: createMemoryStorage(),
            source,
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
          expect(source.getRenderCapLimit()).toBe(1200);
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
          const g1 = new PerfGuard({ storage });
          g1.updateSettings({ enabled, targetFrameMs, minHeroCap, maxHeroCap });

          const g2 = new PerfGuard({ storage });
          expect(g2.getSettings()).toEqual(g1.getSettings());

          expect(
            PerfGuardSettingsSchema.safeParse({ ...defaultPerfGuardSettings(), unknownFlag: true }).success,
          ).toBe(false);
        },
      ),
    );
  });

  it('writes only render limits, respects engine auto-tune, and reports worker stats without changing the cap because of them', async () => {
    await check(
      'perfGuard.engineCaps',
      fc.property(
        fc.integer({ min: HERO_DIE_CAP_MIN, max: HERO_DIE_CAP_MAX }),
        fc.integer({ min: HERO_DIE_CAP_MIN, max: HERO_DIE_CAP_MAX }),
        fc.double({ min: 0.01, max: 200, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 0, max: 60 }),
        fc.integer({ min: 0, max: 1000 }),
        (engineA, engineB, workerMs, ticks, overflows) => {
          const globalBefore = getHeroDieCap();
          const heavy = new FakeCapSource();
          const light = new FakeCapSource();
          heavy.autoTune = engineA;
          light.autoTune = engineA;
          heavy.guardWorkerStats.workerMeanStepMs = workerMs;
          heavy.guardWorkerStats.workerP95StepMs = workerMs + 1;
          heavy.guardWorkerStats.ticksPerSec = ticks;
          heavy.guardWorkerStats.droppedSeconds = overflows / 10;
          heavy.guardWorkerStats.eventRingOverflows = overflows;

          const events: PerfGuardCapChangeEvent[] = [];
          const gHeavy = new PerfGuard({ storage: null, onCapChange: (e) => events.push(e) });
          const gLight = new PerfGuard({ storage: null });
          gHeavy.attach(heavy);
          gLight.attach(light);
          for (const g of [gHeavy, gLight]) {
            g.updateSettings({ minHeroCap: 600, maxHeroCap: 2000, windowSize: 10, cooldownFrames: 5 });
            g.setManualCap(2000);
          }

          const phases = [
            ...Array<number>(20).fill(50),
            ...Array<number>(20).fill(28),
            ...Array<number>(120).fill(10),
          ];
          for (let i = 0; i < phases.length; i++) {
            if (i === 30) {
              heavy.autoTune = engineB;
              light.autoTune = engineB;
            }
            const engineBefore = heavy.autoTune;
            const st = gHeavy.recordFrame(phases[i]);
            gLight.recordFrame(phases[i]);
            expect(st.renderCapLimit).toBe(heavy.getRenderCapLimit());
            expect(st.renderCapLimit).toBe(light.getRenderCapLimit());
            expect(st.engineAutoTuneCap).toBe(engineBefore);
            expect(heavy.getEngineAutoTuneCap()).toBe(engineBefore);
            expect(st.effectiveCap).toBe(Math.min(st.renderCapLimit, st.engineAutoTuneCap));
            expect(st.currentCap).toBe(st.effectiveCap);
            expect(st.renderCapLimit).toBeGreaterThanOrEqual(600);
            expect(st.renderCapLimit).toBeLessThanOrEqual(2000);
            if (i === 19) expect(st.renderCapLimit).toBeLessThan(2000);
          }

          const st = gHeavy.status();
          expect(st.renderCapLimit).toBe(2000);
          for (const report of [st, ...events]) {
            expect(report.workerMeanStepMs).toBe(workerMs);
            expect(report.workerP95StepMs).toBe(workerMs + 1);
            expect(report.ticksPerSec).toBe(ticks);
            expect(report.droppedSeconds).toBe(overflows / 10);
            expect(report.eventRingOverflows).toBe(overflows);
            expect(report.effectiveCap).toBe(Math.min(report.renderCapLimit, report.engineAutoTuneCap));
          }
          expect(events.length).toBeGreaterThan(0);
          for (const e of events) expect(heavy.writes).toContain(e.toCap);
          expect(getHeroDieCap()).toBe(globalBefore);

          gHeavy.detach(heavy);
          const writes = heavy.writes.length;
          gHeavy.setManualCap(900);
          expect(heavy.writes.length).toBe(writes);
          expect(gHeavy.status().renderCapLimit).toBe(900);
        },
      ),
    );
  });

  it('keeps cooldown between automatic changes and recovers gradually in 100-die steps', async () => {
    await check(
      'perfGuard.cooldownAndRecovery',
      fc.property(fc.integer({ min: 5, max: 40 }), fc.integer({ min: 34, max: 100 }), (cooldownFrames, slowMs) => {
        const source = new FakeCapSource();
        const guard = new PerfGuard({ storage: null, source });
        guard.updateSettings({ cooldownFrames, windowSize: 10 });
        guard.resetSamples();
        let lastChange = 0;
        let previous = source.getRenderCapLimit();
        const changes: number[] = [];
        for (let frame = 1; frame <= cooldownFrames * 4 + 10; frame++) {
          guard.sampleFrame(slowMs);
          const now = source.getRenderCapLimit();
          if (now !== previous) {
            expect(now).toBeLessThan(previous);
            if (lastChange > 0) expect(frame - lastChange).toBeGreaterThanOrEqual(cooldownFrames);
            lastChange = frame;
            changes.push(now);
            previous = now;
          }
        }
        expect(changes.length).toBeGreaterThan(0);
        let recovered = 0;
        for (let frame = 0; frame < 100 + cooldownFrames * 20 && previous < 2000; frame++) {
          guard.sampleFrame(10);
          const now = source.getRenderCapLimit();
          if (now !== previous) {
            expect(now).toBe(Math.min(2000, previous + 100));
            recovered += 1;
            previous = now;
          }
        }
        expect(recovered).toBeGreaterThan(0);
        expect(source.getRenderCapLimit()).toBe(2000);
      }),
    );
  });
});
