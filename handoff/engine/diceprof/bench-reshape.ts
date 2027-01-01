import { DicePhysicsEngine, OPTIMIZED_PHYSICS_OPTIONS, type ReshapeRequest } from '/workspace/repos/ai_jam-spike/src/dice/physicsCore.ts';
import { getDieShape } from '/workspace/repos/ai_jam-spike/src/dice/polyhedra.ts';
import { fromNumber } from '/workspace/repos/ai_jam-spike/src/game/core/bigNum.ts';

const engine = new DicePhysicsEngine('main');
await engine.init();
engine.setAutoTune(false);
engine.setHeroDieCap(2000);
engine.setOptions(OPTIMIZED_PHYSICS_OPTIONS);

// Pre-warm shapes
for (const n of [4, 6, 8, 10, 12, 20, 24, 60, 100]) getDieShape(n);

const specs = DicePhysicsEngine.makeSeededSpecs(2000, 2027);
engine.spawnDice(specs, 2027, 2000);
for (let i = 0; i < 60; i++) engine.step();

const allIds = engine.getActiveDieIds();

function benchReshape(label: string, count: number, newFaces: number | { mantissa: number; exp10: number }, runs = 20) {
  const times: number[] = [];
  const stepAfterTimes: number[] = [];
  for (let r = 0; r < runs; r++) {
    const reqs: ReshapeRequest[] = [];
    const offset = (r * count) % Math.max(1, allIds.length - count);
    for (let i = 0; i < count; i++) {
      reqs.push({ id: allIds[offset + i], newFaces });
    }
    const res = engine.reshapeDice(reqs, 2027 + r);
    times.push(res.elapsedMs);
    const frame = engine.step();
    stepAfterTimes.push(frame.stepMs);
  }
  const sorted = [...times].sort((a, b) => a - b);
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  const max = sorted[sorted.length - 1];
  const stepMean = stepAfterTimes.reduce((a, b) => a + b, 0) / stepAfterTimes.length;
  return {
    label,
    count,
    meanReshapeMs: Number(mean.toFixed(3)),
    p95ReshapeMs: Number(p95.toFixed(3)),
    maxReshapeMs: Number(max.toFixed(3)),
    meanNextStepMs: Number(stepMean.toFixed(2)),
  };
}

// Warmup
benchReshape('warmup', 50, 24, 3);

const scenarios = [
  benchReshape('10 dice -> d24 (ball)', 10, 24),
  benchReshape('50 dice -> d24 (ball)', 50, 24),
  benchReshape('100 dice -> d24 (ball)', 100, 24),
  benchReshape('100 dice -> d8 (convex hull)', 100, 8),
  benchReshape('100 dice -> d6 (cuboid)', 100, 6),
  benchReshape('100 dice -> d2 (coin cylinder)', 100, 2),
  benchReshape('100 dice -> 1e6 (sphere)', 100, fromNumber(1_000_000)),
  benchReshape('200 dice -> d60 (ball)', 200, 60),
];
console.log(JSON.stringify(scenarios, null, 2));
