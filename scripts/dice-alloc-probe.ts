import { Session } from 'node:inspector/promises';
import { INDEX_TO_DIE_TYPE } from '../src/game/core/diceRoll.ts';
import { DicePhysicsEngine } from '../src/dice/physicsCore.ts';
import { GranularDiceTier } from '../src/dice/granularTier.ts';
import { FixedStepAccumulator } from '../src/game/core/fixedStep.ts';
import { DiceFrameDriver, interpolateDiceFrame } from '../src/dice/frameDriver.ts';

interface SampleNode {
  selfSize: number;
  callFrame: { functionName: string; url: string };
  children: SampleNode[];
}

const args = process.argv.slice(2);
const mode = args[0] ?? 'full';
const n = Number(args[1] ?? 2000);
const seed = Number(args[2] ?? 2027);
const session = new Session();
session.connect();

let sink = 0;

async function measure(label: string, fn: () => void, iterations: number) {
  await session.post('HeapProfiler.startSampling', {
    samplingInterval: 512,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  for (let i = 0; i < iterations; i++) fn();
  const { profile } = (await session.post('HeapProfiler.stopSampling')) as { profile: { head: SampleNode } };
  let total = 0;
  const stack = [profile.head];
  while (stack.length > 0) {
    const node = stack.pop()!;
    total += node.selfSize;
    for (const child of node.children) stack.push(child);
  }
  return { label, bytesPerFrame: Math.round(total / iterations) };
}

// V8 can deoptimize between runs. Measure steady paths in several windows, yielding so
// background compilation can finish, and report the lowest window. A per-frame allocation
// that occurs in our code still appears in every window.
async function measureSteady(label: string, fn: () => void, iterations: number, prepare?: () => void) {
  const windows: number[] = [];
  for (let w = 0; w < 3; w++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    if (prepare) prepare();
    else for (let i = 0; i < 20; i++) fn();
    const result = await measure(label, fn, iterations);
    windows.push(result.bytesPerFrame);
  }
  return { label, bytesPerFrame: Math.min(...windows), windows };
}

const engine = new DicePhysicsEngine('main');
await engine.init();
engine.setAutoTune(false);
engine.setHeroDieCap(3000);
engine.spawnDice(DicePhysicsEngine.makeSeededSpecs(n, seed), seed, 3000);
for (let i = 0; i < 8; i++) engine.step();

const internals = engine as unknown as {
  dies: Array<{ body: {
    translation(out?: { x: number; y: number; z: number }): { x: number; y: number; z: number };
    rotation(out?: { x: number; y: number; z: number; w: number }): { x: number; y: number; z: number; w: number };
    linvel(out?: { x: number; y: number; z: number }): { x: number; y: number; z: number };
    angvel(out?: { x: number; y: number; z: number }): { x: number; y: number; z: number };
  } }>;
  world: import('@dimforge/rapier3d-compat').World;
};
const bodies = internals.dies.map((d) => d.body);
const vec = { x: 0, y: 0, z: 0 };
const rot = { x: 0, y: 0, z: 0, w: 0 };

function readDefault() {
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    const p = b.translation();
    const r = b.rotation();
    const l = b.linvel();
    const a = b.angvel();
    sink += p.x + r.x + l.x + a.x;
  }
}
function readInto() {
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    sink += b.translation(vec).x;
    sink += b.rotation(rot).x;
    sink += b.linvel(vec).x;
    sink += b.angvel(vec).x;
  }
}
for (let i = 0; i < 20; i++) {
  readDefault();
  readInto();
}

const iterations = mode === 'full' ? 40 : 30;
const results = [];
results.push(await measure('rapierReadsDefault', readDefault, iterations));
results.push(await measure('rapierReadsIntoTarget', readInto, iterations));
results.push(await measure('engineActive', () => { engine.step(); }, 6));

for (let i = 0; i < 300; i++) engine.step();
for (let i = 0; i < 30; i++) engine.step();

results.push(await measureSteady('engineSettled', () => { engine.step(); }, iterations));

const w = internals.world;
results.push(await measure('rapierPipelineSettled', () => {
  w.physicsPipeline.step(w.gravity, w.integrationParameters, w.islands, w.broadPhase, w.narrowPhase,
    w.bodies, w.colliders, w.softBodies, w.impulseJoints, w.multibodyJoints, w.ccdSolver);
}, iterations));

const driver = new DiceFrameDriver(engine);
const output = new Float32Array(n * 7);
for (let i = 0; i < 200; i++) {
  const f = driver.advance(1 / 120);
  interpolateDiceFrame(f, output);
}
results.push(await measureSteady('driverAndInterpolation', () => {
  const f = driver.advance(1 / 120);
  interpolateDiceFrame(f, output);
}, iterations));

const moving = {
  prevTransforms: new Float32Array(n * 7),
  transforms: new Float32Array(n * 7),
  alpha: 0.37,
  count: n,
};
for (let i = 0; i < n; i++) {
  moving.prevTransforms[i * 7 + 6] = 1;
  moving.transforms[i * 7 + 3] = Math.sin(0.3);
  moving.transforms[i * 7 + 6] = Math.cos(0.3);
}
for (let i = 0; i < 300; i++) interpolateDiceFrame(moving, output);
results.push(await measureSteady('movingInterpolation', () => { interpolateDiceFrame(moving, output); }, 100));

const acc = new FixedStepAccumulator();
const noop = () => { sink++; };
for (let i = 0; i < 1000; i++) acc.advance(1 / 60, noop);
results.push(await measure('accumulator', () => { acc.advance(1 / 120, noop); }, 1000));

const tier = new GranularDiceTier({ maxDice: 2000 });
function cycleTier() {
  tier.reset();
  for (let t = 0; t < 6; t++) {
    tier.spawnBurst(150, INDEX_TO_DIE_TYPE[t], 0, 0, seed + t);
  }
}
cycleTier();
for (let c = 0; c < 4; c++) {
  cycleTier();
  for (let i = 0; i < 180; i++) tier.step(1 / 60);
}
cycleTier();
for (let i = 0; i < 3; i++) tier.step(1 / 60);
results.push(await measureSteady('granular', () => { tier.step(1 / 60); }, 10, () => {
  cycleTier();
  for (let i = 0; i < 3; i++) tier.step(1 / 60);
}));

let baked = 0;
results.push(await measureSteady('granularWithBaking', () => { baked += tier.step(1 / 60).newlyBakedCount; }, 167, () => {
  cycleTier();
  for (let i = 0; i < 3; i++) tier.step(1 / 60);
}));

const control: object[] = [];
results.push(await measure('allocatingControl', () => {
  control.length = 0;
  for (let i = 0; i < 2000; i++) control.push({ i, x: i * 0.5 });
  sink += control.length;
}, 10));

const settled = engine.getStats().settledCount;
w.free();
session.disconnect();
console.log(JSON.stringify({ bodies: n, settled, baked, sink: Number.isFinite(sink), results }));
