import RAPIER from '/workspace/repos/ai_jam-spike/node_modules/@dimforge/rapier3d-compat/dist/rapier.mjs';
import { getDieShape, extractUniqueVertices } from '/workspace/repos/ai_jam-spike/src/dice/nFaceGeometry.ts';
import { SeededRng } from '/workspace/repos/ai_jam-spike/src/engine/rng.ts';

await RAPIER.init();

const FIXED_DT = 1 / 60;
const BODY_COUNT = 2000;
const BURST_SIZE = 400;
const BURST_INTERVAL = 18;
const TOTAL_TICKS = 240;

interface CaseSpec {
  label: string;
  kind: 'exact' | 'standin' | 'ball' | 'cuboid';
  n: number;
  standinN?: number;
  angDamp: number;
  linDamp: number;
}

function runCase(spec: CaseSpec) {
  const world = new RAPIER.World({ x: 0, y: -28, z: 0 });
  world.integrationParameters.dt = FIXED_DT;
  world.integrationParameters.numSolverIterations = 2;
  world.integrationParameters.numInternalPgsIterations = 1;

  const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(RAPIER.ColliderDesc.cuboid(12.5, 0.5, 9.5).setTranslation(0, -0.5, 0).setFriction(0.65).setRestitution(0.22), floorBody);
  const walls: [number,number,number,number,number,number][] = [
    [12, 4, 0, 0.5, 4, 9.5], [-12, 4, 0, 0.5, 4, 9.5],
    [0, 4, 9, 12.5, 4, 0.5], [0, 4, -9, 12.5, 4, 0.5],
  ];
  for (const [x,y,z,hx,hy,hz] of walls) {
    world.createCollider(RAPIER.ColliderDesc.cuboid(hx,hy,hz).setTranslation(x,y,z).setFriction(0.45).setRestitution(0.3), floorBody);
  }

  let hullVerts: Float32Array | null = null;
  if (spec.kind === 'exact') {
    hullVerts = extractUniqueVertices(getDieShape(spec.n));
  } else if (spec.kind === 'standin') {
    hullVerts = extractUniqueVertices(getDieShape(spec.standinN!));
  }

  const rng = new SeededRng(2027);
  const bodies: { body: RAPIER.RigidBody; lowFrames: number; settled: boolean }[] = [];
  const stepTimes: number[] = [];
  const lvScratch = { x: 0, y: 0, z: 0 };
  const avScratch = { x: 0, y: 0, z: 0 };
  let settle95Tick: number | null = null;

  for (let tick = 0; tick < TOTAL_TICKS; tick++) {
    if (tick % BURST_INTERVAL === 0 && bodies.length < BODY_COUNT) {
      const toSpawn = Math.min(BURST_SIZE, BODY_COUNT - bodies.length);
      for (let i = 0; i < toSpawn; i++) {
        const px = (rng.nextFloat() - 0.5) * 18;
        const py = 2.5 + rng.nextFloat() * 7;
        const pz = (rng.nextFloat() - 0.5) * 12;
        const rb = world.createRigidBody(
          RAPIER.RigidBodyDesc.dynamic()
            .setTranslation(px, py, pz)
            .setLinearDamping(spec.linDamp)
            .setAngularDamping(spec.angDamp)
            .setCcdEnabled(false)
            .setCanSleep(true)
        );
        let cd: RAPIER.ColliderDesc | null = null;
        if (spec.kind === 'ball') cd = RAPIER.ColliderDesc.ball(0.46);
        else if (spec.kind === 'cuboid') cd = RAPIER.ColliderDesc.cuboid(0.42, 0.42, 0.42);
        else cd = RAPIER.ColliderDesc.convexHull(hullVerts!);
        world.createCollider(cd!.setRestitution(0.28).setFriction(0.6).setDensity(1.0), rb);
        rb.setLinvel({ x: (rng.nextFloat()-0.5)*5, y: -2 - rng.nextFloat()*3.5, z: (rng.nextFloat()-0.5)*5 }, true);
        rb.setAngvel({ x: (rng.nextFloat()-0.5)*12, y: (rng.nextFloat()-0.5)*12, z: (rng.nextFloat()-0.5)*12 }, true);
        bodies.push({ body: rb, lowFrames: 0, settled: false });
      }
    }

    const t0 = performance.now();
    world.physicsPipeline.step(
      world.gravity, world.integrationParameters, world.islands, world.broadPhase, world.narrowPhase,
      world.bodies, world.colliders, world.softBodies, world.impulseJoints, world.multibodyJoints, world.ccdSolver
    );
    const dt = performance.now() - t0;
    stepTimes.push(dt);

    let settledCount = 0;
    for (let i = 0; i < bodies.length; i++) {
      const d = bodies[i];
      if (d.settled) { settledCount++; continue; }
      const asleep = d.body.isSleeping();
      if (asleep) {
        d.lowFrames = 4;
      } else {
        const lv = d.body.linvel(lvScratch);
        const av = d.body.angvel(avScratch);
        if (lv.x*lv.x + lv.y*lv.y + lv.z*lv.z < 0.25 && av.x*av.x + av.y*av.y + av.z*av.z < 0.35) {
          d.lowFrames++;
        } else {
          d.lowFrames = 0;
        }
      }
      if (d.lowFrames >= 4) {
        d.settled = true;
        d.body.sleep();
        d.body.setBodyType(RAPIER.RigidBodyType.Fixed, false);
        settledCount++;
      }
    }
    if (settle95Tick === null && bodies.length === BODY_COUNT && settledCount >= BODY_COUNT * 0.95) {
      settle95Tick = tick;
    }
  }

  world.free();
  const sorted = [...stepTimes].sort((a, b) => a - b);
  const mean = stepTimes.reduce((a, b) => a + b, 0) / stepTimes.length;
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  const max = sorted[sorted.length - 1];
  const settledEnd = bodies.filter(b => b.settled).length;
  return {
    label: spec.label,
    verts: hullVerts ? hullVerts.length / 3 : 0,
    meanMs: Number(mean.toFixed(2)),
    p95Ms: Number(p95.toFixed(2)),
    maxMs: Number(max.toFixed(2)),
    settle95Sec: settle95Tick !== null ? Number((settle95Tick / 60).toFixed(2)) : null,
    settledPct: Number(((settledEnd / BODY_COUNT) * 100).toFixed(1)),
  };
}

// Warm up WASM
runCase({ label: 'warmup', kind: 'ball', n: 100, angDamp: 3.0, linDamp: 0.65 });

const cases: CaseSpec[] = [
  { label: 'exact-d6 (cuboid)', kind: 'cuboid', n: 6, angDamp: 1.4, linDamp: 0.65 },
  { label: 'exact-d8 (6v)', kind: 'exact', n: 8, angDamp: 1.4, linDamp: 0.65 },
  { label: 'exact-d10 (12v)', kind: 'exact', n: 10, angDamp: 1.4, linDamp: 0.65 },
  { label: 'exact-d12 (20v)', kind: 'exact', n: 12, angDamp: 1.4, linDamp: 0.65 },
  { label: 'exact-d20 (12v)', kind: 'exact', n: 20, angDamp: 1.4, linDamp: 0.65 },
  { label: 'exact-d30 (56v)', kind: 'exact', n: 30, angDamp: 1.4, linDamp: 0.65 },
  { label: 'exact-d48 (92v)', kind: 'exact', n: 48, angDamp: 1.4, linDamp: 0.65 },
  { label: 'exact-d60 (116v)', kind: 'exact', n: 60, angDamp: 1.4, linDamp: 0.65 },
  { label: 'exact-d100 (196v)', kind: 'exact', n: 100, angDamp: 1.4, linDamp: 0.65 },
  { label: 'standin-d8 (6v)', kind: 'standin', n: 60, standinN: 8, angDamp: 1.4, linDamp: 0.65 },
  { label: 'standin-d20 (12v)', kind: 'standin', n: 60, standinN: 20, angDamp: 1.4, linDamp: 0.65 },
  { label: 'ball (angDamp=1.4)', kind: 'ball', n: 100, angDamp: 1.4, linDamp: 0.65 },
  { label: 'ball (angDamp=2.6)', kind: 'ball', n: 100, angDamp: 2.6, linDamp: 0.65 },
  { label: 'ball (angDamp=3.5)', kind: 'ball', n: 100, angDamp: 3.5, linDamp: 0.65 },
];

const rows = [];
for (const c of cases) {
  const r = runCase(c);
  rows.push(r);
  console.log(JSON.stringify(r));
}
