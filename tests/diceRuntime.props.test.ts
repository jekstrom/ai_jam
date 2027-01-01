import { beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import * as fc from 'fast-check';
import { ESLint } from 'eslint';
import { check, checkAsync } from './support/params.ts';
import { SeededRng } from '../src/engine/rng.ts';
import { DicePhysicsEngine } from '../src/dice/physicsCore.ts';
import { DiceFrameDriver, interpolateDiceFrame } from '../src/dice/frameDriver.ts';
import { FixedStepAccumulator, FIXED_SIM_DT, MAX_STEPS_PER_FRAME } from '../src/game/core/fixedStep.ts';
import { slerpQuat } from '../src/dice/polyhedra.ts';
import type { DicePhysicsFrame } from '../src/dice/handoff.ts';

function hashInto(hash: ReturnType<typeof createHash>, array: Float32Array | Uint16Array | Uint8Array | Uint32Array | Float64Array): void {
  hash.update(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
}

function stateHash(f: DicePhysicsFrame): string {
  const h = createHash('sha256');
  hashInto(h, f.prevTransforms);
  hashInto(h, f.transforms);
  hashInto(h, f.ids);
  hashInto(h, f.faceBucket);
  hashInto(h, f.settled);
  hashInto(h, f.resultMantissa);
  hashInto(h, f.resultExp10);
  h.update(String(f.count));
  return h.digest('hex');
}

describe('Dice fixed-step rendering and allocation properties', () => {
  let engine: DicePhysicsEngine;

  beforeAll(async () => {
    engine = new DicePhysicsEngine('main');
    await engine.init();
    engine.setAutoTune(false);
    engine.setHeroDieCap(2000);
  });

  it('real Rapier dice produce identical state hashes at 60, 120, 144 and 240 Hz with jitter', async () => {
    await checkAsync(
      'rapier-refresh-rate-invariance',
      fc.asyncProperty(fc.integer({ min: 1, max: 1_000_000 }), fc.constantFrom(90, 150), async (seed, targetTicks) => {
        const specs = DicePhysicsEngine.makeSeededSpecs(12, seed);
        const hashes: string[] = [];
        const settledHashes: string[] = [];

        for (const hz of [60, 120, 144, 240]) {
          engine.reset();
          engine.spawnDice(specs, seed);
          const driver = new DiceFrameDriver(engine);
          const jitter = new SeededRng(seed + hz);
          let captured = '';
          const settled = createHash('sha256');
          const engineSettled: number[] = [];
          const renderedSettled: number[] = [];
          const originalStep = engine.step.bind(engine);
          let ticks = 0;
          engine.step = (dt?: number, alpha?: number) => {
            expect(dt).toBe(FIXED_SIM_DT);
            const frame = originalStep(dt, alpha);
            ticks += 1;
            for (const v of frame.settledTransforms) engineSettled.push(v);
            for (const v of frame.settledFaces) engineSettled.push(v + 1000);
            if (ticks <= targetTicks) {
              hashInto(settled, frame.settledTransforms);
              hashInto(settled, frame.settledFaces);
            }
            if (ticks === targetTicks) captured = stateHash(frame);
            return frame;
          };
          try {
            while (driver.accumulator.totalTicks < targetTicks) {
              const frameDt = (1 / hz) * (0.65 + jitter.nextFloat() * 0.7);
              const before = driver.accumulator.totalTicks;
              const f = driver.advance(frameDt);
              expect(f.alpha).toBeGreaterThanOrEqual(0);
              expect(f.alpha).toBeLessThanOrEqual(1);
              if (driver.accumulator.totalTicks === before) {
                expect(f.newlySettledCount).toBe(0);
              }
              for (const v of f.settledTransforms) renderedSettled.push(v);
              for (const v of f.settledFaces) renderedSettled.push(v + 1000);
              // Every render frame must deliver all dice that settled during its ticks.
              if (renderedSettled.length !== engineSettled.length) {
                throw new Error('Render frame lost or duplicated a settled die');
              }
            }
          } finally {
            delete (engine as Partial<DicePhysicsEngine>).step;
          }
          expect(captured).not.toBe('');
          hashes.push(captured);
          // Compare the multiset because an aggregate frame stores all transforms before all faces.
          expect([...renderedSettled].sort((a, b) => a - b)).toEqual([...engineSettled].sort((a, b) => a - b));
          settledHashes.push(settled.digest('hex'));
          expect(engineSettled.length).toBeGreaterThan(0);
        }
        expect(hashes).toHaveLength(4);
        for (const h of hashes) expect(h).toBe(hashes[0]);
        for (const h of settledHashes) expect(h).toBe(settledHashes[0]);

      }),
      { numRuns: 2 },
    );
  });

  it('caps catch-up work after long frames and discards excess simulation time', async () => {
    await check(
      'fixed-step-overrun-cap',
      fc.property(fc.double({ min: 0.001, max: 10, noNaN: true }), (dt) => {
        const acc = new FixedStepAccumulator();
        let calls = 0;
        const steps = acc.advance(dt, (fixed) => {
          expect(fixed).toBe(FIXED_SIM_DT);
          calls += 1;
        });
        expect(steps).toBe(calls);
        expect(steps).toBeLessThanOrEqual(MAX_STEPS_PER_FRAME);
        expect(calls * FIXED_SIM_DT + acc.droppedSeconds + acc.alpha * FIXED_SIM_DT).toBeCloseTo(dt, 6);
        const next = acc.advance(FIXED_SIM_DT / 100, () => {});
        expect(next).toBeLessThanOrEqual(1);
      }),
    );
  });

  it('interpolates positions and rotations between the previous and current ticks', async () => {
    await check(
      'dice-frame-interpolation',
      fc.property(
        fc.double({ min: -5, max: 5, noNaN: true }),
        fc.double({ min: -5, max: 5, noNaN: true }),
        fc.double({ min: 0.01, max: 2.5, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (x0, x1, angle, alpha) => {
          const prev = new Float32Array([x0, 1, 2, 0, 0, 0, 1]);
          const curr = new Float32Array([x1, 3, 4, 0, Math.sin(angle / 2), 0, Math.cos(angle / 2)]);
          const out = new Float32Array(7);
          const result = interpolateDiceFrame({ prevTransforms: prev, transforms: curr, alpha, count: 1 }, out);
          expect(result).toBe(out);
          expect(out[0]).toBeCloseTo(prev[0] + (curr[0] - prev[0]) * alpha, 5);
          const expected = slerpQuat([prev[3], prev[4], prev[5], prev[6]], [curr[3], curr[4], curr[5], curr[6]], alpha);
          for (let k = 0; k < 4; k++) expect(out[3 + k]).toBeCloseTo(expected[k], 4);
        },
      ),
    );
  });

  it('settled dice become fixed colliders and retain their chosen faces', async () => {
    await checkAsync(
      'settled-dice-fixed',
      fc.asyncProperty(fc.integer({ min: 1, max: 100000 }), async (seed) => {
        engine.reset();
        engine.setHeroDieCap(2000);
        engine.spawnDice(DicePhysicsEngine.makeSeededSpecs(18, seed), seed);
        let f = engine.step();
        for (let i = 0; i < 240; i++) f = engine.step();
        const dies = (engine as unknown as {
          dies: Array<{ settled: boolean; prevX: number; prevY: number; prevZ: number; body: import('@dimforge/rapier3d-compat').RigidBody }>;
        }).dies;
        let fixed = 0;
        for (let i = 0; i < dies.length; i++) {
          const d = dies[i];
          if (d.settled) {
            fixed += 1;
            expect(d.body.isFixed()).toBe(true);
            expect(f.settled[i]).toBe(1);
            expect(d.body.translation().y).toBeCloseTo(d.prevY, 4);
          }
        }
        expect(fixed).toBeGreaterThanOrEqual(17);
        engine.setHeroDieCap(100);
        engine.reset();
        expect(engine.getStats().bodyCount).toBe(0);
      }),
      { numRuns: 2 },
    );
  });

  it('bounds measured JS allocations in warmed-up per-frame simulation', async () => {
   await check(
    'dice-allocation-bound',
    fc.property(fc.integer({ min: 120, max: 180 }), fc.integer({ min: 1, max: 100000 }), (bodyCount, seed) => {
    const root = resolve(import.meta.dirname, '..');
    const raw = execFileSync(process.execPath, [resolve(root, 'scripts/bench-dice-alloc.mjs'), 'quick', String(bodyCount), String(seed)], {
      cwd: root,
      encoding: 'utf8',
      timeout: 120000,
    });
    const data = JSON.parse(raw) as {
      settled: number;
      baked: number;
      results: Array<{ label: string; bytesPerFrame: number }>;
    };
    const bytes = Object.fromEntries(data.results.map((r) => [r.label, r.bytesPerFrame]));
    expect(data.settled).toBe(bodyCount);
    expect(data.baked).toBeGreaterThan(0);
    // The control loop allocates and proves that the profiler observes allocations.
    expect(bytes.allocatingControl).toBeGreaterThan(50_000);
    for (const label of ['engineSettled', 'driverAndInterpolation', 'movingInterpolation', 'accumulator', 'granular', 'granularWithBaking']) {
      expect(bytes[label], label).toBeLessThan(12_000);
    }
    expect(bytes.rapierReadsIntoTarget).toBeLessThan(bytes.rapierReadsDefault);
    }),
    { numRuns: 1 },
   );
  });

  it('lint rejects allocations in marked hot paths and missing hot-path markers', async () => {
    const eslint = new ESLint({ cwd: resolve(import.meta.dirname, '..') });
    const filePath = resolve(import.meta.dirname, '../src/game/core/fixedStep.ts');
    const lint = async (body: string, marked = true) => {
      const code =
        'class FixedStepAccumulator {\n' +
        (marked ? '/** @hotpath */\n' : '') +
        'advance(out: Float32Array) {\n' + body + '\n}\n}\n' +
        'export const accumulator = new FixedStepAccumulator();\n';
      const [result] = await eslint.lintText(code, { filePath });
      return result.messages.filter((m) => m.ruleId === 'dice-perf/no-hotpath-allocations').map((m) => m.message);
    };

    await checkAsync(
      'hotpath-lint-rejects-allocations',
      fc.asyncProperty(
        fc.constantFrom(
          'const a = new Float32Array(2);',
          'const a = [1, 2];',
          'const a = { x: 1 };',
          'const a = out.subarray(0, 1);',
          'const a = out.map((v) => v);',
          'for (const v of out) { sink(v); }',
          'const a = body.translation();',
          'const a = `value ${out[0]}`;',
        ),
        fc.integer({ min: 0, max: 10 }),
        async (statement, repeats) => {
          const prefix = Array.from({ length: repeats }, (_, i) => 'out[0] = ' + String(i) + ';').join('\n');
          expect(await lint(prefix)).toEqual([]);
          expect((await lint('out[0] = 1;', false)).some((m) => m.includes('must exist'))).toBe(true);
          expect((await lint(prefix + ';' + statement)).some((m) => m.includes('allocates'))).toBe(true);
        },
      ),
      { numRuns: 20 },
    );
  });
});
