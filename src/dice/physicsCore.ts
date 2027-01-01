import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { SeededRng } from '../engine/rng.ts';
import { DIE_SIDES, DIE_TYPE_INDEX, INDEX_TO_DIE_TYPE, type DieType } from '../game/core/diceRoll.ts';
import { BIG_ZERO, type BigNum } from '../game/core/bigNum.ts';
import {
  HeroDieBudget,
  defaultDieMass,
  getHeroDieCap,
  setHeroDieCap,
  type FluidTotals,
  type IncomingDieRequest,
  type TrackedPhysicalDie,
} from '../game/core/diceFlow.ts';
import {
  POLYHEDRA,
  computeFaceUpQuat,
  normalizeQuat,
  slerpQuatInto,
  type Quat,
} from './polyhedra.ts';
import {
  FLOATS_PER_DIE,
  createEventRings,
  dieTypeIndexToFaceBucket,
  resetEventRings,
  type CarveEvent,
  type DiceEventRings,
  type DicePhysicsFrame,
  type DiceSimBackend,
} from './handoff.ts';
import { GranularDiceTier } from './granularTier.ts';

type RapierModule = typeof RAPIER_NS;

export interface PhysicsOptimizationOptions {
  /** Use cuboid for d6 and low-vertex/sphere stand-ins for d10/d12/d20 while keeping exact face snaps. */
  simpleHulls: boolean;
  /** Number of Rapier velocity solver iterations (default 2 optimized, 4 baseline). */
  solverIterations: number;
  /** Additional friction iterations (0 optimized, 1 baseline). */
  frictionIterations: number;
  /** Aggressive sleep threshold and snap-to-rest on nearly still bodies. */
  fastSleep: boolean;
  /** Continuous collision detection (always false for dice). */
  ccdEnabled: boolean;
  /** Turn settled, locked dice into fixed colliders and step only the rigid-body pipeline. */
  freezeSettled: boolean;
}

export const OPTIMIZED_PHYSICS_OPTIONS: Readonly<PhysicsOptimizationOptions> = Object.freeze({
  simpleHulls: true,
  solverIterations: 2,
  frictionIterations: 1,
  fastSleep: true,
  ccdEnabled: false,
  freezeSettled: true,
});

export const BASELINE_PHYSICS_OPTIONS: Readonly<PhysicsOptimizationOptions> = Object.freeze({
  simpleHulls: false,
  solverIterations: 4,
  frictionIterations: 1,
  fastSleep: false,
  ccdEnabled: false,
  freezeSettled: false,
});

export interface SpawnDieSpec {
  id: number;
  type: DieType;
  targetFace: number;
  value: BigNum;
  mass?: number;
  position?: [number, number, number];
  linvel?: [number, number, number];
  angvel?: [number, number, number];
}

export interface PhysicsEngineStats {
  active: boolean;
  mode: 'worker' | 'main';
  bodyCount: number;
  sleepingCount: number;
  settledCount: number;
  heroDieCap: number;
  lastStepMs: number;
  meanStepMs: number;
  p95StepMs: number;
  maxStepMs: number;
  totalSteps: number;
  fluidMass: number;
  fluidValue: BigNum;
}

interface ActiveDieBody {
  id: number;
  type: DieType;
  typeIndex: number;
  faceBucket: number;
  targetFace: number;
  value: BigNum;
  mass: number;
  body: RAPIER_NS.RigidBody;
  lowSpeedFrames: number;
  settling: boolean;
  settled: boolean;
  stamped: boolean;
  slerpT: number;
  startQuat: Quat;
  targetQuat: Quat;
  prevX: number;
  prevY: number;
  prevZ: number;
  prevQx: number;
  prevQy: number;
  prevQz: number;
  prevQw: number;
}

const FIXED_DT = 1 / 60;
const GRAVITY_Y = -30;
const TRAY_HALF_X = 16;
const TRAY_HALF_Z = 11;
const TRAY_WALL_HEIGHT = 14;
const MAX_STEP_SAMPLES = 360;
const POOL_CAPACITY = 3072;
const SETTLED_POOL_CAPACITY = 2048;

/**
 * Three-tier Rapier 3D + Granular Heightfield dice simulation backend.
 * Pre-allocates pooled typed arrays and event rings to minimize per-frame GC pressure.
 */
function failNotInitialized(): never {
  throw new Error('DicePhysicsEngine not initialized');
}

export class DicePhysicsEngine implements DiceSimBackend {
  private rapier: RapierModule | null = null;
  private world: RAPIER_NS.World | null = null;
  private dies: ActiveDieBody[] = [];
  private byId = new Map<number, ActiveDieBody>();
  private readonly budget = new HeroDieBudget();
  private readonly tier2 = new GranularDiceTier();
  private readonly mode: 'worker' | 'main';
  private options: PhysicsOptimizationOptions = { ...OPTIMIZED_PHYSICS_OPTIONS };
  private autoTuneEnabled = true;

  // Pre-allocated pooled frame buffers (zero per-frame allocation in hot step).
  private poolCapacity = POOL_CAPACITY;
  private prevTransformsPool = new Float32Array(POOL_CAPACITY * FLOATS_PER_DIE);
  private transformsPool = new Float32Array(POOL_CAPACITY * FLOATS_PER_DIE);
  private faceBucketPool = new Uint16Array(POOL_CAPACITY);
  private typesPool = new Uint8Array(POOL_CAPACITY);
  private idsPool = new Uint32Array(POOL_CAPACITY);
  private settledPool = new Uint8Array(POOL_CAPACITY);
  private resultMantissaPool = new Float64Array(POOL_CAPACITY);
  private resultExp10Pool = new Float64Array(POOL_CAPACITY);

  private settledTransformsPool = new Float32Array(SETTLED_POOL_CAPACITY * FLOATS_PER_DIE);
  private settledFacesPool = new Uint16Array(SETTLED_POOL_CAPACITY);
  private eventRings: DiceEventRings = createEventRings(512);

  private readonly posScratch = { x: 0, y: 0, z: 0 };
  private readonly linvelScratch = { x: 0, y: 0, z: 0 };
  private readonly angvelScratch = { x: 0, y: 0, z: 0 };
  private readonly rotScratch = { x: 0, y: 0, z: 0, w: 0 };
  private readonly zeroVector = { x: 0, y: 0, z: 0 };
  private readonly slerpScratch: [number, number, number, number] = [0, 0, 0, 1];
  private cachedFrame: DicePhysicsFrame | null = null;
  private readonly fluidFrame: FluidTotals = { mass: 0, value: BIG_ZERO };
  private readonly settledViewCache: Array<Float32Array | undefined> = [];
  private readonly settledFaceViewCache: Array<Uint16Array | undefined> = [];

  private readonly stepSamples = new Float64Array(MAX_STEP_SAMPLES);
  private stepSampleCount = 0;
  private stepSampleCursor = 0;
  private lastStepMs = 0;
  private totalSteps = 0;
  private tier3StampedTotal = 0;

  constructor(mode: 'worker' | 'main', options?: Partial<PhysicsOptimizationOptions>) {
    this.mode = mode;
    if (options) {
      this.options = { ...this.options, ...options };
    }
  }

  async init(): Promise<void> {
    if (this.rapier && this.world) return;
    const mod = await import('@dimforge/rapier3d-compat');
    const RAPIER = (mod.default ?? mod) as RapierModule;
    await RAPIER.init();
    this.rapier = RAPIER;
    this.createWorld();
  }

  setOptions(options: Partial<PhysicsOptimizationOptions>): void {
    this.options = { ...this.options, ...options };
    if (this.world) {
      this.world.integrationParameters.numSolverIterations = this.options.solverIterations;
      this.world.integrationParameters.numInternalPgsIterations = this.options.frictionIterations;
    }
  }

  getOptions(): PhysicsOptimizationOptions {
    return { ...this.options };
  }

  setAutoTune(enabled: boolean): void {
    this.autoTuneEnabled = enabled;
  }

  setHeroDieCap(cap: number): number {
    this.budget.resetCooldown();
    return setHeroDieCap(cap);
  }

  getHeroDieCap(): number {
    return getHeroDieCap();
  }

  spawnTier2Burst(count: number, type: DieType, originX: number, originZ: number, seed: number): number {
    return this.tier2.spawnBurst(count, type, originX, originZ, seed);
  }

  /** Tier 2 dice that the granular tier removed on its latest step. */
  /** @hotpath */
  getTier2Bakes(): ReturnType<GranularDiceTier['peekNewlyBaked']> {
    return this.tier2.peekNewlyBaked();
  }

  carveCrater(centerX: number, centerZ: number, radius: number, burstCount: number, type: DieType, seed: number): CarveEvent {
    const ev = this.tier2.carveCrater(centerX, centerZ, radius, burstCount, type, seed);
    if (this.eventRings.carveCount < this.eventRings.capacity) {
      const idx = this.eventRings.carveCount++;
      this.eventRings.carveCentersX[idx] = centerX;
      this.eventRings.carveCentersZ[idx] = centerZ;
      this.eventRings.carveRadii[idx] = radius;
    }
    return ev;
  }

  private ensurePoolCapacity(needed: number): void {
    if (needed <= this.poolCapacity) return;
    let nextCap = this.poolCapacity;
    while (nextCap < needed) nextCap *= 2;
    this.poolCapacity = nextCap;
    this.prevTransformsPool = new Float32Array(nextCap * FLOATS_PER_DIE);
    this.transformsPool = new Float32Array(nextCap * FLOATS_PER_DIE);
    this.faceBucketPool = new Uint16Array(nextCap);
    this.typesPool = new Uint8Array(nextCap);
    this.idsPool = new Uint32Array(nextCap);
    this.settledPool = new Uint8Array(nextCap);
    this.resultMantissaPool = new Float64Array(nextCap);
    this.resultExp10Pool = new Float64Array(nextCap);
  }

  private createWorld(): void {
    if (!this.rapier) throw new Error('Rapier not initialized');
    const RAPIER = this.rapier;
    if (this.world) {
      this.world.free();
    }
    const world = new RAPIER.World({ x: 0, y: GRAVITY_Y, z: 0 });
    world.integrationParameters.dt = FIXED_DT;
    world.integrationParameters.numSolverIterations = this.options.solverIterations;
    world.integrationParameters.numInternalPgsIterations = this.options.frictionIterations;
    this.world = world;
    this.dies = [];
    this.byId.clear();
    this.stepSampleCount = 0;
    this.stepSampleCursor = 0;
    this.lastStepMs = 0;
    this.totalSteps = 0;
    this.tier3StampedTotal = 0;
    this.budget.resetFluidTotals();
    this.tier2.reset();
    resetEventRings(this.eventRings);

    // Static walled tray: floor + 4 walls.
    const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const floorCol = RAPIER.ColliderDesc.cuboid(TRAY_HALF_X + 1, 0.5, TRAY_HALF_Z + 1)
      .setTranslation(0, -0.5, 0)
      .setFriction(0.65)
      .setRestitution(0.22);
    world.createCollider(floorCol, floorBody);

    const wallThick = 0.5;
    const walls: Array<[number, number, number, number, number, number]> = [
      [TRAY_HALF_X + wallThick, TRAY_WALL_HEIGHT / 2, 0, wallThick, TRAY_WALL_HEIGHT / 2, TRAY_HALF_Z + 1],
      [-(TRAY_HALF_X + wallThick), TRAY_WALL_HEIGHT / 2, 0, wallThick, TRAY_WALL_HEIGHT / 2, TRAY_HALF_Z + 1],
      [0, TRAY_WALL_HEIGHT / 2, TRAY_HALF_Z + wallThick, TRAY_HALF_X + 1, TRAY_WALL_HEIGHT / 2, wallThick],
      [0, TRAY_WALL_HEIGHT / 2, -(TRAY_HALF_Z + wallThick), TRAY_HALF_X + 1, TRAY_WALL_HEIGHT / 2, wallThick],
    ];
    for (const [x, y, z, hx, hy, hz] of walls) {
      const col = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
        .setTranslation(x, y, z)
        .setFriction(0.45)
        .setRestitution(0.3);
      world.createCollider(col, floorBody);
    }
  }

  reset(): void {
    if (!this.rapier) return;
    this.createWorld();
  }

  /**
   * Builds the physics collider for a die type.
   * When simpleHulls is true, uses native cuboids for d6, 6-vertex octahedron for d8/d10,
   * and sphere stand-ins for d12/d20 (much faster broad/narrow phase while preserving visual face snaps).
   */
  private createColliderDesc(typeIndex: number): RAPIER_NS.ColliderDesc {
    const RAPIER = this.rapier!;
    let desc: RAPIER_NS.ColliderDesc | null = null;
    if (this.options.simpleHulls) {
      switch (typeIndex) {
        case 0: // d4: 4-vertex tetrahedron (already minimal)
          desc = RAPIER.ColliderDesc.convexHull(POLYHEDRA[0].vertices);
          break;
        case 1: // d6: native cuboid avoids convex-hull GJK overhead
          desc = RAPIER.ColliderDesc.cuboid(0.42, 0.42, 0.42);
          break;
        case 2: // d8: 6-vertex octahedron
          desc = RAPIER.ColliderDesc.convexHull(POLYHEDRA[2].vertices);
          break;
        case 3: // d10: 6-vertex octahedron stand-in (vs 12-vertex hull)
          desc = RAPIER.ColliderDesc.convexHull(POLYHEDRA[2].vertices);
          break;
        case 4: // d12: sphere stand-in (vs 20-vertex hull)
        case 5: // d20: sphere stand-in (vs 12-vertex hull)
          desc = RAPIER.ColliderDesc.ball(0.46);
          break;
      }
    } else {
      const spec = POLYHEDRA[typeIndex] ?? POLYHEDRA[1];
      desc = RAPIER.ColliderDesc.convexHull(spec.vertices);
    }
    const finalDesc = desc ?? RAPIER.ColliderDesc.cuboid(0.42, 0.42, 0.42);
    return finalDesc.setRestitution(0.28).setFriction(0.6).setDensity(1.0);
  }

  private trackedList(): TrackedPhysicalDie[] {
    return this.dies.map((d) => ({
      id: d.id,
      type: d.type,
      value: d.value,
      mass: d.mass,
      settled: d.settled,
    }));
  }

  private removeBodiesById(ids: readonly number[]): void {
    if (!this.world || ids.length === 0) return;
    const removeSet = new Set(ids);
    for (const id of removeSet) {
      const die = this.byId.get(id);
      if (die) {
        this.world.removeRigidBody(die.body);
        this.byId.delete(id);
      }
    }
    this.dies = this.dies.filter((d) => !removeSet.has(d.id));
  }

  /**
   * Spawns dice subject to the active hero-die cap; overflow merges into fluid rings.
   */
  spawnDice(specs: readonly SpawnDieSpec[], seed = 1337, capOverride?: number): void {
    if (!this.rapier || !this.world) throw new Error('DicePhysicsEngine not initialized');
    const RAPIER = this.rapier;
    const rng = new SeededRng(seed);

    const incoming: IncomingDieRequest[] = specs.map((s) => ({
      id: s.id,
      type: s.type,
      value: s.value,
      mass: s.mass ?? defaultDieMass(s.type),
    }));
    const specById = new Map<number, SpawnDieSpec>();
    for (const s of specs) specById.set(s.id, s);

    const plan = this.budget.planFrame(this.trackedList(), incoming, capOverride);
    if (plan.removeIds.length > 0) {
      this.removeBodiesById(plan.removeIds);
    }

    // Record spawn / merge events in typed-array rings
    for (const ev of plan.events) {
      if (ev.kind === 'spawn' && this.eventRings.spawnCount < this.eventRings.capacity) {
        const idx = this.eventRings.spawnCount++;
        this.eventRings.spawnIds[idx] = ev.id;
        this.eventRings.spawnBuckets[idx] = DIE_SIDES[ev.type];
        this.eventRings.spawnMantissa[idx] = ev.value.mantissa;
        this.eventRings.spawnExp10[idx] = ev.value.exp10;
      } else if (ev.kind === 'merge') {
        for (let k = 0; k < ev.ids.length && this.eventRings.mergeCount < this.eventRings.capacity; k++) {
          const idx = this.eventRings.mergeCount++;
          this.eventRings.mergeIds[idx] = ev.ids[k];
          this.eventRings.mergeMass[idx] = ev.mass / ev.ids.length;
          this.eventRings.mergeMantissa[idx] = ev.value.mantissa;
          this.eventRings.mergeExp10[idx] = ev.value.exp10;
        }
      }
    }

    const totalNew = plan.spawnPhysical.length;
    const cols = Math.max(1, Math.ceil(Math.sqrt(totalNew * (TRAY_HALF_X / TRAY_HALF_Z))));
    const spacing = 1.2;

    for (let i = 0; i < totalNew; i++) {
      const req = plan.spawnPhysical[i];
      const spec = specById.get(req.id)!;
      const typeIndex = DIE_TYPE_INDEX[spec.type];
      const faceBucket = dieTypeIndexToFaceBucket(typeIndex);

      let px: number;
      let py: number;
      let pz: number;
      if (spec.position) {
        [px, py, pz] = spec.position;
      } else {
        const layerSize = Math.max(1, cols * Math.max(1, Math.floor((TRAY_HALF_Z * 1.75) / spacing)));
        const layer = Math.floor(i / layerSize);
        const idxInLayer = i % layerSize;
        const col = idxInLayer % cols;
        const row = Math.floor(idxInLayer / cols);
        px = (col - cols / 2) * spacing + (rng.nextFloat() - 0.5) * 0.25;
        pz = (row - Math.floor(layerSize / cols) / 2) * spacing + (rng.nextFloat() - 0.5) * 0.25;
        px = Math.max(-(TRAY_HALF_X - 1.2), Math.min(TRAY_HALF_X - 1.2, px));
        pz = Math.max(-(TRAY_HALF_Z - 1.2), Math.min(TRAY_HALF_Z - 1.2, pz));
        py = 1.8 + layer * 1.15 + rng.nextFloat() * 0.45;
      }

      const [qx, qy, qz, qw] = normalizeQuat([
        rng.nextFloat() * 2 - 1,
        rng.nextFloat() * 2 - 1,
        rng.nextFloat() * 2 - 1,
        rng.nextFloat() * 2 - 1,
      ]);

      const rbDesc = RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(px, py, pz)
        .setRotation({ x: qx, y: qy, z: qz, w: qw })
        .setLinearDamping(this.options.fastSleep ? 0.45 : 0.25)
        .setAngularDamping(this.options.simpleHulls && typeIndex >= 4 ? 1.4 : (this.options.fastSleep ? 0.65 : 0.35))
        .setCcdEnabled(this.options.ccdEnabled)
        .setCanSleep(true);

      const body = this.world.createRigidBody(rbDesc);
      const colDesc = this.createColliderDesc(typeIndex);
      this.world.createCollider(colDesc, body);

      if (spec.linvel) {
        body.setLinvel({ x: spec.linvel[0], y: spec.linvel[1], z: spec.linvel[2] }, true);
      } else {
        body.setLinvel(
          {
            x: (rng.nextFloat() - 0.5) * 5,
            y: -2 - rng.nextFloat() * 3.5,
            z: (rng.nextFloat() - 0.5) * 5,
          },
          true,
        );
      }
      if (spec.angvel) {
        body.setAngvel({ x: spec.angvel[0], y: spec.angvel[1], z: spec.angvel[2] }, true);
      } else {
        body.setAngvel(
          {
            x: (rng.nextFloat() - 0.5) * 12,
            y: (rng.nextFloat() - 0.5) * 12,
            z: (rng.nextFloat() - 0.5) * 12,
          },
          true,
        );
      }

      const activeDie: ActiveDieBody = {
        id: spec.id,
        type: spec.type,
        typeIndex,
        faceBucket,
        targetFace: spec.targetFace,
        value: spec.value,
        mass: req.mass ?? defaultDieMass(spec.type),
        body,
        lowSpeedFrames: 0,
        settling: false,
        settled: false,
        stamped: false,
        slerpT: 0,
        startQuat: [qx, qy, qz, qw],
        targetQuat: [qx, qy, qz, qw],
        prevX: px,
        prevY: py,
        prevZ: pz,
        prevQx: qx,
        prevQy: qy,
        prevQz: qz,
        prevQw: qw,
      };
      this.dies.push(activeDie);
      this.byId.set(activeDie.id, activeDie);
    }
  }

  /**
   * Advances physics by one fixed step (1/60 s), enforces hero-die cap merges,
   * runs post-sleep face-up slerp alignment, and populates pooled typed arrays.
   */
  /** @hotpath */
  step(fixedDt = FIXED_DT, alpha = 1): DicePhysicsFrame {
    if (!this.world) failNotInitialized();

    // Enforce cap if heroDieCap was lowered since the last frame.
    if (this.dies.length > getHeroDieCap()) {
      this.enforceLoweredCap();
    }

    const t0 = performance.now();
    const world = this.world;
    if (this.options.freezeSettled) {
      // This engine creates and removes only rigid bodies itself, and Rapier registers those
      // synchronously. World.step() would additionally rescan every body and collider to find
      // wrappers for soft-body fragments, which this simulation never creates.
      world.physicsPipeline.step(
        world.gravity,
        world.integrationParameters,
        world.islands,
        world.broadPhase,
        world.narrowPhase,
        world.bodies,
        world.colliders,
        world.softBodies,
        world.impulseJoints,
        world.multibodyJoints,
        world.ccdSolver,
      );
    } else {
      world.step();
    }
    const tier1StepMs = performance.now() - t0;

    const tier2Res = this.tier2.activeCount > 0 ? this.tier2.step(fixedDt) : null;
    const tier2StepMs = tier2Res ? tier2Res.stepMs : 0;
    const stepMs = tier1StepMs + tier2StepMs;

    this.lastStepMs = stepMs;
    this.totalSteps += 1;
    this.stepSamples[this.stepSampleCursor] = stepMs;
    this.stepSampleCursor = (this.stepSampleCursor + 1) % MAX_STEP_SAMPLES;
    if (this.stepSampleCount < MAX_STEP_SAMPLES) this.stepSampleCount += 1;

    if (this.autoTuneEnabled) {
      this.budget.recordStepTime(stepMs, this.dies.length);
    }

    const tier1Count = this.dies.length;
    const tier2Count = this.tier2.activeCount;
    const count = tier1Count + tier2Count;
    this.ensurePoolCapacity(count);

    const prevT = this.prevTransformsPool;
    const currT = this.transformsPool;
    const faceBuckets = this.faceBucketPool;
    const types = this.typesPool;
    const ids = this.idsPool;
    const settled = this.settledPool;
    const resM = this.resultMantissaPool;
    const resE = this.resultExp10Pool;

    const lowLinSq = this.options.fastSleep ? 0.25 : 0.08;
    const lowAngSq = this.options.fastSleep ? 0.35 : 0.12;
    const confirmFrames = this.options.fastSleep ? 4 : 8;
    const slerpStepInc = this.options.fastSleep ? 1 / 4 : 1 / 6;

    let sleepingCount = 0;
    let newlySettledCount = 0;

    for (let i = 0; i < tier1Count; i++) {
      const die = this.dies[i];
      const base = i * FLOATS_PER_DIE;

      // Write previous transform before updating.
      prevT[base] = die.prevX;
      prevT[base + 1] = die.prevY;
      prevT[base + 2] = die.prevZ;
      prevT[base + 3] = die.prevQx;
      prevT[base + 4] = die.prevQy;
      prevT[base + 5] = die.prevQz;
      prevT[base + 6] = die.prevQw;

      const b = die.body;
      const isAsleep = b.isSleeping();

      if (die.settled) {
        sleepingCount += 1;
        // Skip Rapier translation()/rotation() WASM->JS allocations for already-settled sleeping bodies!
        const px = die.prevX;
        const py = die.prevY;
        const pz = die.prevZ;
        const qx = die.targetQuat[0];
        const qy = die.targetQuat[1];
        const qz = die.targetQuat[2];
        const qw = die.targetQuat[3];

        if (!isAsleep && !b.isFixed()) {
          this.setBodyRotation(b, qx, qy, qz, qw);
          b.setLinvel(this.zeroVector, false);
          b.setAngvel(this.zeroVector, false);
          b.sleep();
        }

        currT[base] = px;
        currT[base + 1] = py;
        currT[base + 2] = pz;
        currT[base + 3] = qx;
        currT[base + 4] = qy;
        currT[base + 5] = qz;
        currT[base + 6] = qw;
      } else {
        if (isAsleep) sleepingCount += 1;
        const pos = b.translation(this.posScratch);
        let rx: number;
        let ry: number;
        let rz: number;
        let rw: number;

        if (!die.settling) {
          const rot = b.rotation(this.rotScratch);
          rx = rot.x;
          ry = rot.y;
          rz = rot.z;
          rw = rot.w;

          if (isAsleep) {
            die.lowSpeedFrames = confirmFrames;
          } else {
            const lv = b.linvel(this.linvelScratch);
            const av = b.angvel(this.angvelScratch);
            const linSq = lv.x * lv.x + lv.y * lv.y + lv.z * lv.z;
            const angSq = av.x * av.x + av.y * av.y + av.z * av.z;
            if (linSq < lowLinSq && angSq < lowAngSq) {
              die.lowSpeedFrames += 1;
            } else {
              die.lowSpeedFrames = 0;
            }
          }

          if (isAsleep || die.lowSpeedFrames >= confirmFrames) {
            die.settling = true;
            die.slerpT = 0;
            die.startQuat = this.startNormalizedQuat(rx, ry, rz, rw);
            die.targetQuat = computeFaceUpQuat(die.typeIndex, die.startQuat, die.targetFace);
            b.setLinvel(this.zeroVector, false);
            b.setAngvel(this.zeroVector, false);
          }
        } else {
          rx = die.prevQx;
          ry = die.prevQy;
          rz = die.prevQz;
          rw = die.prevQw;
        }

        if (die.settling) {
          die.slerpT = Math.min(1, die.slerpT + slerpStepInc);
          const q = this.slerpScratch;
          slerpQuatInto(die.startQuat, die.targetQuat, die.slerpT, q);
          rx = q[0];
          ry = q[1];
          rz = q[2];
          rw = q[3];
          this.setBodyRotation(b, rx, ry, rz, rw);
          if (die.slerpT >= 1) {
            die.settled = true;
            die.settling = false;
            b.sleep();
            if (this.options.freezeSettled) {
              // Settled dice are locked to their result face, so a fixed body behaves the same
              // toward other dice without keeping the whole pile in the dynamic solver.
              b.setBodyType(this.rapier!.RigidBodyType.Fixed, false);
            }
            if (!die.stamped && newlySettledCount < SETTLED_POOL_CAPACITY) {
              die.stamped = true;
              const sBase = newlySettledCount * FLOATS_PER_DIE;
              this.settledTransformsPool[sBase] = pos.x;
              this.settledTransformsPool[sBase + 1] = pos.y;
              this.settledTransformsPool[sBase + 2] = pos.z;
              this.settledTransformsPool[sBase + 3] = rx;
              this.settledTransformsPool[sBase + 4] = ry;
              this.settledTransformsPool[sBase + 5] = rz;
              this.settledTransformsPool[sBase + 6] = rw;
              this.settledFacesPool[newlySettledCount] = die.faceBucket;
              newlySettledCount += 1;
              this.tier3StampedTotal += 1;
            }
          }
        }

        die.prevX = pos.x;
        die.prevY = pos.y;
        die.prevZ = pos.z;
        die.prevQx = rx;
        die.prevQy = ry;
        die.prevQz = rz;
        die.prevQw = rw;

        currT[base] = pos.x;
        currT[base + 1] = pos.y;
        currT[base + 2] = pos.z;
        currT[base + 3] = rx;
        currT[base + 4] = ry;
        currT[base + 5] = rz;
        currT[base + 6] = rw;
      }

      faceBuckets[i] = die.faceBucket;
      types[i] = die.typeIndex;
      ids[i] = die.id;
      settled[i] = die.settled ? 1 : 0;
      resM[i] = die.value.mantissa;
      resE[i] = die.value.exp10;
    }

    if (tier2Count > 0) {
      this.tier2.packInto(currT, types, ids, settled, tier1Count);
      for (let i = tier1Count; i < count; i++) {
        faceBuckets[i] = dieTypeIndexToFaceBucket(types[i]);
        const b7 = i * FLOATS_PER_DIE;
        prevT[b7] = currT[b7];
        prevT[b7 + 1] = currT[b7 + 1];
        prevT[b7 + 2] = currT[b7 + 2];
        prevT[b7 + 3] = currT[b7 + 3];
        prevT[b7 + 4] = currT[b7 + 4];
        prevT[b7 + 5] = currT[b7 + 5];
        prevT[b7 + 6] = currT[b7 + 6];
      }
    }

    let frame = this.cachedFrame;
    if (!frame) {
      frame = this.createCachedFrame();
      this.resizeFrameViews(frame, count);
      this.resizeSettledViews(frame, newlySettledCount);
    } else {
      if (
        frame.transforms.length !== count * FLOATS_PER_DIE ||
        frame.transforms.buffer !== currT.buffer ||
        frame.prevTransforms.buffer !== prevT.buffer ||
        frame.ids.buffer !== ids.buffer
      ) {
        this.resizeFrameViews(frame, count);
      }
      // Always restore the engine's own views: the render driver aggregates several ticks
      // and may have attached its own settled-dice buffer to the previous frame.
      this.resizeSettledViews(frame, newlySettledCount);
    }
    const fluid = this.budget.getFluidMass();
    this.fluidFrame.mass = fluid;
    this.fluidFrame.value = this.budget.getFluidValue();
    frame.alpha = alpha;
    frame.eventRings = this.eventRings;
    frame.count = count;
    frame.tier1Count = tier1Count;
    frame.tier2Count = tier2Count;
    frame.tier3BakedCount = this.tier3StampedTotal + this.tier2.totalBakedCount;
    frame.newlySettledCount = newlySettledCount;
    frame.fluidTotals = this.fluidFrame;
    frame.stepMs = stepMs;
    frame.tier1StepMs = tier1StepMs;
    frame.tier2StepMs = tier2StepMs;
    frame.sleepingCount = sleepingCount;
    frame.heroDieCap = getHeroDieCap();
    return frame;
  }

  /** @hotpath */
  private setBodyRotation(b: RAPIER_NS.RigidBody, x: number, y: number, z: number, w: number): void {
    const q = this.rotScratch;
    q.x = x;
    q.y = y;
    q.z = z;
    q.w = w;
    b.setRotation(q, false);
  }

  // Called once per die when it begins settling; each die stores its own starting quaternion.
  private startNormalizedQuat(x: number, y: number, z: number, w: number): Quat {
    return normalizeQuat([x, y, z, w]);
  }

  private enforceLoweredCap(): void {
    const plan = this.budget.planFrame(this.trackedList(), []);
    if (plan.removeIds.length > 0) {
      this.removeBodiesById(plan.removeIds);
    }
    for (const ev of plan.events) {
      if (ev.kind === 'merge') {
        for (let k = 0; k < ev.ids.length && this.eventRings.mergeCount < this.eventRings.capacity; k++) {
          const idx = this.eventRings.mergeCount++;
          this.eventRings.mergeIds[idx] = ev.ids[k];
          this.eventRings.mergeMass[idx] = ev.mass / ev.ids.length;
          this.eventRings.mergeMantissa[idx] = ev.value.mantissa;
          this.eventRings.mergeExp10[idx] = ev.value.exp10;
        }
      }
    }
  }

  /** Initial render state before any simulation tick. Does not advance physics. */
  snapshotBeforeFirstTick(): DicePhysicsFrame {
    const existing = this.cachedFrame;
    if (existing && this.totalSteps > 0) return existing;
    const frame = existing ?? this.createCachedFrame();
    this.ensurePoolCapacity(this.dies.length);
    const count = this.dies.length;
    for (let i = 0; i < count; i++) {
      const d = this.dies[i];
      const b = i * FLOATS_PER_DIE;
      this.transformsPool[b] = this.prevTransformsPool[b] = d.prevX;
      this.transformsPool[b + 1] = this.prevTransformsPool[b + 1] = d.prevY;
      this.transformsPool[b + 2] = this.prevTransformsPool[b + 2] = d.prevZ;
      this.transformsPool[b + 3] = this.prevTransformsPool[b + 3] = d.prevQx;
      this.transformsPool[b + 4] = this.prevTransformsPool[b + 4] = d.prevQy;
      this.transformsPool[b + 5] = this.prevTransformsPool[b + 5] = d.prevQz;
      this.transformsPool[b + 6] = this.prevTransformsPool[b + 6] = d.prevQw;
      this.faceBucketPool[i] = d.faceBucket;
      this.typesPool[i] = d.typeIndex;
      this.idsPool[i] = d.id;
      this.settledPool[i] = d.settled ? 1 : 0;
      this.resultMantissaPool[i] = d.value.mantissa;
      this.resultExp10Pool[i] = d.value.exp10;
    }
    this.resizeFrameViews(frame, count);
    frame.eventRings = this.eventRings;
    frame.count = count;
    frame.tier1Count = count;
    frame.tier2Count = 0;
    frame.newlySettledCount = 0;
    this.resizeSettledViews(frame, 0);
    return frame;
  }

  private createCachedFrame(): DicePhysicsFrame {
    const frame: DicePhysicsFrame = {
      prevTransforms: this.prevTransformsPool.subarray(0, 0),
      transforms: this.transformsPool.subarray(0, 0),
      alpha: 1,
      faceBucket: this.faceBucketPool.subarray(0, 0),
      types: this.typesPool.subarray(0, 0),
      ids: this.idsPool.subarray(0, 0),
      settled: this.settledPool.subarray(0, 0),
      resultMantissa: this.resultMantissaPool.subarray(0, 0),
      resultExp10: this.resultExp10Pool.subarray(0, 0),
      count: 0,
      tier1Count: 0,
      tier2Count: 0,
      tier3BakedCount: 0,
      newlySettledCount: 0,
      settledTransforms: this.settledTransformsPool.subarray(0, 0),
      settledFaces: this.settledFacesPool.subarray(0, 0),
      eventRings: this.eventRings,
      fluidTotals: this.fluidFrame,
      stepMs: 0,
      tier1StepMs: 0,
      tier2StepMs: 0,
      sleepingCount: 0,
      heroDieCap: getHeroDieCap(),
    };
    this.cachedFrame = frame;
    return frame;
  }

  private resizeFrameViews(frame: DicePhysicsFrame, count: number): void {
    frame.prevTransforms = this.prevTransformsPool.subarray(0, count * FLOATS_PER_DIE);
    frame.transforms = this.transformsPool.subarray(0, count * FLOATS_PER_DIE);
    frame.faceBucket = this.faceBucketPool.subarray(0, count);
    frame.types = this.typesPool.subarray(0, count);
    frame.ids = this.idsPool.subarray(0, count);
    frame.settled = this.settledPool.subarray(0, count);
    frame.resultMantissa = this.resultMantissaPool.subarray(0, count);
    frame.resultExp10 = this.resultExp10Pool.subarray(0, count);
  }

  private resizeSettledViews(frame: DicePhysicsFrame, n: number): void {
    let transforms = this.settledViewCache[n];
    let faces = this.settledFaceViewCache[n];
    if (!transforms || !faces) {
      transforms = this.settledTransformsPool.subarray(0, n * FLOATS_PER_DIE);
      faces = this.settledFacesPool.subarray(0, n);
      this.settledViewCache[n] = transforms;
      this.settledFaceViewCache[n] = faces;
    }
    frame.settledTransforms = transforms;
    frame.settledFaces = faces;
  }

  getStats(): PhysicsEngineStats {
    const samples = Array.from(this.stepSamples.subarray(0, this.stepSampleCount));
    let mean = 0;
    let p95 = 0;
    let max = 0;
    if (samples.length > 0) {
      const sorted = [...samples].sort((a, b) => a - b);
      let sum = 0;
      for (const s of sorted) sum += s;
      mean = sum / sorted.length;
      p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
      max = sorted[sorted.length - 1];
    }

    let sleepingCount = 0;
    let settledCount = 0;
    for (const d of this.dies) {
      if (d.body.isSleeping() || d.settled) sleepingCount += 1;
      if (d.settled) settledCount += 1;
    }
    const fluid: FluidTotals = this.budget.getFluidTotals();

    return {
      active: this.world !== null,
      mode: this.mode,
      bodyCount: this.dies.length,
      sleepingCount,
      settledCount,
      heroDieCap: getHeroDieCap(),
      lastStepMs: this.lastStepMs,
      meanStepMs: mean,
      p95StepMs: p95,
      maxStepMs: max,
      totalSteps: this.totalSteps,
      fluidMass: fluid.mass,
      fluidValue: fluid.value ?? BIG_ZERO,
    };
  }

  static makeSeededSpecs(count: number, seed: number, startId = 1): SpawnDieSpec[] {
    const rng = new SeededRng(seed);
    const out: SpawnDieSpec[] = new Array(count);
    for (let i = 0; i < count; i++) {
      const type = INDEX_TO_DIE_TYPE[i % INDEX_TO_DIE_TYPE.length];
      const sides = POLYHEDRA[DIE_TYPE_INDEX[type]].sides;
      const targetFace = rng.intRange(1, sides);
      out[i] = {
        id: startId + i,
        type,
        targetFace,
        value: { mantissa: targetFace >= 10 ? targetFace / 10 : targetFace, exp10: targetFace >= 10 ? 1 : 0 },
      };
    }
    return out;
  }
}
