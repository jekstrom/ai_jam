import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { SeededRng } from '../engine/rng.ts';
import { DIE_SIDES, DIE_TYPE_INDEX, INDEX_TO_DIE_TYPE, rollUniform, type DieType } from '../game/core/diceRoll.ts';
import { BIG_ZERO, addBigNum, fromNumber, normalizeBigNum, toNumber, type BigNum } from '../game/core/bigNum.ts';
import {
  HERO_DIE_CAP_DEFAULT,
  HERO_DIE_CAP_MAX,
  HERO_DIE_CAP_MIN,
  HeroDieBudget,
  defaultDieMass,
  getHeroDieCap,
  setHeroDieCap,
  type FluidTotals,
} from '../game/core/diceFlow.ts';
import {
  POLYHEDRA,
  computeFaceUpQuatForShape,
  computeSphereUpQuat,
  getDieShape,
  normalizeQuat,
  slerpQuatInto,
  type Quat,
} from './polyhedra.ts';
import { getBudgetedHullSpec, selectDieColliderSpec } from './colliderPolicy.ts';
import {
  HULL_REASSIGN_INTERVAL_TICKS,
  HullBudgetTuner,
  HullSlotSelector,
  isBudgetedHullBucket,
} from './hullBudget.ts';
import {
  buildRapierColliderDesc,
  swapBodyCollider,
  reshapeDiceBatch,
  type ReshapeRequest,
  type ReshapeResult,
} from './reshapeOps.ts';
export type { ReshapeRequest, ReshapeResult };
import {
  FLOATS_PER_DIE,
  GEOMETRY_FACE_CUTOFF,
  SPHERE_FACE_BUCKET,
  createEventRings,
  dieTypeIndexToFaceBucket,
  facesToFaceBucket,
  resetEventRings,
  type CarveEvent,
  type DiceEventRings,
  type DicePhysicsFrame,
  type DiceSimBackend,
} from './handoff.ts';
import { GranularDiceTier, type Tier2PromotedDie } from './granularTier.ts';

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
  /** Max new Rapier bodies created per simulation tick (0 = unthrottled). */
  spawnThrottlePerTick: number;
}

export const DEFAULT_SPAWN_THROTTLE_PER_TICK = 80;

export const OPTIMIZED_PHYSICS_OPTIONS: Readonly<PhysicsOptimizationOptions> = Object.freeze({
  simpleHulls: true,
  solverIterations: 2,
  frictionIterations: 1,
  fastSleep: true,
  ccdEnabled: false,
  freezeSettled: true,
  spawnThrottlePerTick: DEFAULT_SPAWN_THROTTLE_PER_TICK,
});

export const BASELINE_PHYSICS_OPTIONS: Readonly<PhysicsOptimizationOptions> = Object.freeze({
  simpleHulls: false,
  solverIterations: 4,
  frictionIterations: 1,
  fastSleep: false,
  ccdEnabled: false,
  freezeSettled: false,
  spawnThrottlePerTick: DEFAULT_SPAWN_THROTTLE_PER_TICK,
});

export interface SpawnDieSpec {
  id: number;
  type: DieType;
  /** Optional uncapped face count (integer >= 2 or BigNum). Defaults to DIE_SIDES[type]. */
  faces?: number | BigNum;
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
  tier2ActiveCount: number;
  pendingSpawnCount: number;
  sleepingCount: number;
  settledCount: number;
  heroDieCap: number;
  engineAutoTuneCap: number;
  renderCapLimit: number;
  lastStepMs: number;
  meanStepMs: number;
  p95StepMs: number;
  maxStepMs: number;
  workerMeanStepMs: number;
  workerP95StepMs: number;
  ticksPerSec: number;
  droppedSeconds: number;
  eventRingOverflows: number;
  /** Current budgeted-hull slot count (auto-tuned or forced). */
  hullBudget: number;
  /** Dice that currently hold a budgeted hull collider. */
  hullBodiesActive: number;
  hullBudgetForced: boolean;
  totalSteps: number;
  fluidMass: number;
  fluidValue: BigNum;
}

interface ActiveDieBody {
  id: number;
  type: DieType;
  typeIndex: number;
  faces: BigNum;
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
  /** Spawn order, used as the hull-slot tie-breaker. */
  throwOrder: number;
  /** True while this die holds a budgeted hull collider instead of its ball. */
  hullSlot: boolean;
}

const FIXED_DT = 1 / 60;
const GRAVITY_Y = -30;
const TRAY_HALF_X = 16;
const TRAY_HALF_Z = 11;
const TRAY_WALL_HEIGHT = 14;
const MAX_STEP_SAMPLES = 360;
const RECENT_WINDOW_TICKS = 60;
const POOL_CAPACITY = 3072;
const HULL_REASSIGN_TICKS = HULL_REASSIGN_INTERVAL_TICKS;
const SETTLED_POOL_CAPACITY = HERO_DIE_CAP_MAX;

interface PendingSpawn {
  id: number;
  type: DieType;
  typeIndex: number;
  faces: BigNum;
  faceBucket: number;
  targetFace: number;
  value: BigNum;
  mass: number;
  px: number;
  py: number;
  pz: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  vx: number;
  vy: number;
  vz: number;
  ax: number;
  ay: number;
  az: number;
}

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
  /** Owned by the engine budget alongside HeroDieBudget; scales the hull slot count from step p95. */
  private readonly hullTuner = new HullBudgetTuner();
  private readonly hullSelector = new HullSlotSelector(POOL_CAPACITY);
  private hullFaceBucket = new Uint16Array(POOL_CAPACITY);
  private hullSettled = new Uint8Array(POOL_CAPACITY);
  private hullPosX = new Float32Array(POOL_CAPACITY);
  private hullPosY = new Float32Array(POOL_CAPACITY);
  private hullPosZ = new Float32Array(POOL_CAPACITY);
  private hullThrowOrder = new Uint32Array(POOL_CAPACITY);
  private hullHasHull = new Uint8Array(POOL_CAPACITY);
  private hullWant = new Uint8Array(POOL_CAPACITY);
  private hullFocusX = 0;
  private hullFocusY = 0;
  private hullFocusZ = 0;
  private hullBodiesActive = 0;
  private nextThrowOrder = 0;
  private hullTicksSinceAssign = 0;
  private hullForceAssign = false;
  private readonly hullView: { count: number; faceBucket: Uint16Array; settled: Uint8Array; posX: Float32Array; posY: Float32Array; posZ: Float32Array; throwOrder: Uint32Array; hasHull: Uint8Array } = {
    count: 0,
    faceBucket: this.hullFaceBucket,
    settled: this.hullSettled,
    posX: this.hullPosX,
    posY: this.hullPosY,
    posZ: this.hullPosZ,
    throwOrder: this.hullThrowOrder,
    hasHull: this.hullHasHull,
  };
  private engineAutoTuneCap = HERO_DIE_CAP_DEFAULT;
  private renderCapLimit = HERO_DIE_CAP_MAX;
  private lastEffectiveCap = HERO_DIE_CAP_DEFAULT;
  private promotePendingCount = 0;
  private readonly recentSteps = new Float64Array(RECENT_WINDOW_TICKS);
  private readonly recentStepsScratch = new Float64Array(RECENT_WINDOW_TICKS);
  private recentStepCount = 0;
  private recentStepCursor = 0;
  private workerMeanStepMs = 0;
  private workerP95StepMs = 0;
  private ticksPerSec = 60;
  private droppedSeconds = 0;
  private totalEventRingOverflows = 0;
  private pendingSpawns: PendingSpawn[] = [];
  private pendingSpawnHead = 0;
  private readonly promoteScratch: Tier2PromotedDie = {
    id: 0, typeIndex: 0, targetFace: 1, valueMantissa: 1, valueExp10: 0, mass: 1,
    px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1, angx: 0, angy: 0, angz: 0,
  };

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
  private readonly ringsA: DiceEventRings = createEventRings(HERO_DIE_CAP_MAX);
  private readonly ringsB: DiceEventRings = createEventRings(HERO_DIE_CAP_MAX);
  private eventRings: DiceEventRings = this.ringsA;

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

  private computeEffectiveCap(): number {
    const prevCap = this.lastEffectiveCap;
    const raw = Math.min(this.engineAutoTuneCap, this.renderCapLimit);
    const clamped = Math.max(HERO_DIE_CAP_MIN, Math.min(HERO_DIE_CAP_MAX, Math.round(raw)));
    this.lastEffectiveCap = setHeroDieCap(clamped);
    if (this.lastEffectiveCap > prevCap && this.tier2.activeCount > 0) {
      const delta = this.lastEffectiveCap - prevCap;
      this.promotePendingCount = Math.min(this.tier2.activeCount, this.promotePendingCount + delta);
    } else if (this.lastEffectiveCap < prevCap) {
      this.promotePendingCount = 0;
    }
    return this.lastEffectiveCap;
  }

  getEffectiveCap(): number {
    return this.lastEffectiveCap;
  }

  getRenderCapLimit(): number {
    return this.renderCapLimit;
  }

  getEngineAutoTuneCap(): number {
    return this.engineAutoTuneCap;
  }

  /** Frontend render guard cap limit; effectiveCap = min(engineAutoTuneCap, renderCapLimit). */
  setRenderCapLimit(limit: number): number {
    if (!Number.isFinite(limit)) return this.lastEffectiveCap;
    this.renderCapLimit = Math.max(HERO_DIE_CAP_MIN, Math.min(HERO_DIE_CAP_MAX, Math.round(limit)));
    return this.computeEffectiveCap();
  }

  setHeroDieCap(cap: number): number {
    this.budget.resetCooldown();
    if (Number.isFinite(cap)) {
      this.engineAutoTuneCap = Math.max(HERO_DIE_CAP_MIN, Math.min(HERO_DIE_CAP_MAX, Math.round(cap)));
    }
    return this.computeEffectiveCap();
  }

  /** Updates worker loop telemetry (called by the autonomous 60 Hz worker loop). */
  setLoopTelemetry(ticksPerSec: number, droppedSeconds: number): void {
    this.ticksPerSec = ticksPerSec;
    this.droppedSeconds = droppedSeconds;
  }

  /**
   * Swaps the double-buffered event rings, returning the filled ring for delivery
   * and switching the engine to a freshly cleared ring so no event is ever repeated.
   */
  /** @hotpath */
  consumeEventRings(): DiceEventRings {
    const filled = this.eventRings;
    const next = filled === this.ringsA ? this.ringsB : this.ringsA;
    resetEventRings(next);
    this.eventRings = next;
    return filled;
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
    } else {
      this.eventRings.overflowCount += 1;
      this.totalEventRingOverflows += 1;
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
    this.recentStepCount = 0;
    this.recentStepCursor = 0;
    this.workerMeanStepMs = 0;
    this.workerP95StepMs = 0;
    this.lastStepMs = 0;
    this.totalSteps = 0;
    this.tier3StampedTotal = 0;
    this.totalEventRingOverflows = 0;
    this.pendingSpawns = [];
    this.pendingSpawnHead = 0;
    this.promotePendingCount = 0;
    this.budget.resetFluidTotals();
    this.hullBodiesActive = 0;
    this.nextThrowOrder = 0;
    this.hullTicksSinceAssign = 0;
    this.tier2.reset();
    resetEventRings(this.ringsA);
    resetEventRings(this.ringsB);
    this.eventRings = this.ringsA;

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
  private createColliderForFaces(faces: number | BigNum): { desc: RAPIER_NS.ColliderDesc; angularDamping: number } {
    const RAPIER = this.rapier!;
    const spec = selectDieColliderSpec(faces);
    const desc = buildRapierColliderDesc(RAPIER, spec)
      .setRestitution(0.28)
      .setFriction(0.6)
      .setDensity(1.0);
    return { desc, angularDamping: spec.angularDamping };
  }



  private recordSpawnEvent(id: number, faceBucket: number, value: BigNum): void {
    if (this.eventRings.spawnCount < this.eventRings.capacity) {
      const idx = this.eventRings.spawnCount++;
      this.eventRings.spawnIds[idx] = id;
      this.eventRings.spawnBuckets[idx] = faceBucket;
      this.eventRings.spawnMantissa[idx] = value.mantissa;
      this.eventRings.spawnExp10[idx] = value.exp10;
    } else {
      this.eventRings.overflowCount += 1;
      this.totalEventRingOverflows += 1;
    }
  }

  private recordMergeEvent(id: number, mass: number, value: BigNum): void {
    if (this.eventRings.mergeCount < this.eventRings.capacity) {
      const idx = this.eventRings.mergeCount++;
      this.eventRings.mergeIds[idx] = id;
      this.eventRings.mergeMass[idx] = mass;
      this.eventRings.mergeMantissa[idx] = value.mantissa;
      this.eventRings.mergeExp10[idx] = value.exp10;
    } else {
      this.eventRings.overflowCount += 1;
      this.totalEventRingOverflows += 1;
    }
  }

  private recordCrystallizeEvent(count: number, faceBucket: number): void {
    if (count <= 0) return;
    if (this.eventRings.crystallizeCount < this.eventRings.capacity) {
      const idx = this.eventRings.crystallizeCount++;
      this.eventRings.crystallizeCounts[idx] = count;
      this.eventRings.crystallizeBuckets[idx] = faceBucket;
    } else {
      this.eventRings.overflowCount += 1;
      this.totalEventRingOverflows += 1;
    }
  }

  private materializeBody(item: PendingSpawn): void {
    const RAPIER = this.rapier!;
    const world = this.world!;
    const { desc: colDesc, angularDamping } = this.createColliderForFaces(item.faces);
    const rbDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(item.px, item.py, item.pz)
      .setRotation({ x: item.qx, y: item.qy, z: item.qz, w: item.qw })
      .setLinearDamping(this.options.fastSleep ? 0.45 : 0.25)
      .setAngularDamping(angularDamping)
      .setCcdEnabled(this.options.ccdEnabled)
      .setCanSleep(true);

    const body = world.createRigidBody(rbDesc);
    world.createCollider(colDesc, body);

    body.setLinvel({ x: item.vx, y: item.vy, z: item.vz }, true);
    body.setAngvel({ x: item.ax, y: item.ay, z: item.az }, true);

    const activeDie: ActiveDieBody = {
      id: item.id,
      type: item.type,
      typeIndex: item.typeIndex,
      faces: item.faces,
      faceBucket: item.faceBucket,
      targetFace: item.targetFace,
      value: item.value,
      mass: item.mass,
      body,
      lowSpeedFrames: 0,
      settling: false,
      settled: false,
      stamped: false,
      slerpT: 0,
      startQuat: [item.qx, item.qy, item.qz, item.qw],
      targetQuat: [item.qx, item.qy, item.qz, item.qw],
      prevX: item.px,
      prevY: item.py,
      prevZ: item.pz,
      prevQx: item.qx,
      prevQy: item.qy,
      prevQz: item.qz,
      prevQw: item.qw,
      throwOrder: this.nextThrowOrder++,
      hullSlot: false,
    };
    this.dies.push(activeDie);
    this.byId.set(activeDie.id, activeDie);
    this.recordSpawnEvent(item.id, item.faceBucket, item.value);
  }

  private drainSpawnQueue(budgetLimit: number, capOverride?: number): number {
    const cap = capOverride !== undefined
      ? Math.max(HERO_DIE_CAP_MIN, Math.min(HERO_DIE_CAP_MAX, Math.round(capOverride)))
      : this.lastEffectiveCap;

    let created = 0;
    const maxCreate = budgetLimit > 0 ? budgetLimit : Number.MAX_SAFE_INTEGER;

    while (this.pendingSpawnHead < this.pendingSpawns.length && created < maxCreate) {
      const item = this.pendingSpawns[this.pendingSpawnHead];
      if (this.dies.length < cap) {
        this.pendingSpawnHead += 1;
        this.materializeBody(item);
        created += 1;
      } else {
        // Hero cap is full: route excess into Tier 2 (preserving position, velocity, value) or fluid if Tier 2 is full.
        this.pendingSpawnHead += 1;
        const addedToTier2 = this.tier2.addDie(
          item.id,
          item.typeIndex,
          item.targetFace,
          item.value.mantissa,
          item.value.exp10,
          item.mass,
          item.px,
          item.py,
          item.pz,
          item.vx,
          item.vy,
          item.vz,
          item.qx,
          item.qy,
          item.qz,
          item.qw,
          item.ax,
          item.ay,
          item.az,
        );
        if (!addedToTier2) {
          this.budget.addFluidOverflow(item.mass, item.value);
          this.recordMergeEvent(item.id, item.mass, item.value);
        }
      }
    }

    if (this.pendingSpawnHead > 0 && this.pendingSpawnHead >= this.pendingSpawns.length) {
      this.pendingSpawns.length = 0;
      this.pendingSpawnHead = 0;
    } else if (this.pendingSpawnHead >= 512) {
      this.pendingSpawns = this.pendingSpawns.slice(this.pendingSpawnHead);
      this.pendingSpawnHead = 0;
    }

    return created;
  }

  /**
   * Spawns dice subject to the active hero-die cap and per-tick spawn throttle.
   * Excess dice beyond the throttle are queued and drained at spawnThrottlePerTick per tick.
   * Overflow beyond the hero cap routes into Tier 2 (or fluid if Tier 2 is full) with values conserved.
   */
  spawnDice(specs: readonly SpawnDieSpec[], seed = 1337, capOverride?: number): void {
    if (!this.rapier || !this.world) throw new Error('DicePhysicsEngine not initialized');
    const rng = new SeededRng(seed);

    const spacing = 1.15;
    const cols = Math.max(1, Math.floor((TRAY_HALF_X * 1.75) / spacing));
    const layerSize = Math.max(1, cols * Math.max(1, Math.floor((TRAY_HALF_Z * 1.75) / spacing)));

    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      const typeIndex = DIE_TYPE_INDEX[spec.type];
      const rawFaces = spec.faces ?? DIE_SIDES[spec.type];
      const faces = typeof rawFaces === 'number' ? fromNumber(rawFaces) : rawFaces;
      const faceBucket = facesToFaceBucket(faces);
      const mass = spec.mass ?? defaultDieMass(spec.type);

      let px: number;
      let py: number;
      let pz: number;
      if (spec.position) {
        [px, py, pz] = spec.position;
      } else {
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

      const vx = spec.linvel ? spec.linvel[0] : (rng.nextFloat() - 0.5) * 5;
      const vy = spec.linvel ? spec.linvel[1] : -2 - rng.nextFloat() * 3.5;
      const vz = spec.linvel ? spec.linvel[2] : (rng.nextFloat() - 0.5) * 5;
      const ax = spec.angvel ? spec.angvel[0] : (rng.nextFloat() - 0.5) * 12;
      const ay = spec.angvel ? spec.angvel[1] : (rng.nextFloat() - 0.5) * 12;
      const az = spec.angvel ? spec.angvel[2] : (rng.nextFloat() - 0.5) * 12;

      this.pendingSpawns.push({
        id: spec.id,
        type: spec.type,
        typeIndex,
        faces,
        faceBucket,
        targetFace: spec.targetFace,
        value: spec.value,
        mass,
        px, py, pz,
        qx, qy, qz, qw,
        vx, vy, vz,
        ax, ay, az,
      });
    }

    const throttle = this.options.spawnThrottlePerTick;
    this.drainSpawnQueue(throttle, capOverride);
  }

  private promoteFromTier2(maxPromote: number): number {
    if (maxPromote <= 0 || this.tier2.activeCount <= 0) return 0;
    const room = this.lastEffectiveCap - this.dies.length;
    if (room <= 0) return 0;
    const toPromote = Math.min(room, maxPromote, this.tier2.activeCount);
    const scratch = this.promoteScratch;
    let promoted = 0;

    // Track per-bucket counts in small fixed local counters to emit compact crystallize events.
    const countsByType = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < toPromote; i++) {
      if (!this.tier2.popMovingDie(scratch)) break;
      const typeName = INDEX_TO_DIE_TYPE[scratch.typeIndex] ?? 'd6';
      const faceBucket = DIE_SIDES[typeName];
      const item: PendingSpawn = {
        id: scratch.id,
        type: typeName,
        typeIndex: scratch.typeIndex,
        faces: fromNumber(faceBucket),
        faceBucket,
        targetFace: scratch.targetFace,
        value: normalizeBigNum(scratch.valueMantissa, scratch.valueExp10),
        mass: scratch.mass,
        px: scratch.px,
        py: scratch.py,
        pz: scratch.pz,
        qx: scratch.qx,
        qy: scratch.qy,
        qz: scratch.qz,
        qw: scratch.qw,
        vx: scratch.vx,
        vy: scratch.vy,
        vz: scratch.vz,
        ax: scratch.angx,
        ay: scratch.angy,
        az: scratch.angz,
      };
      this.materializeBody(item);
      if (scratch.typeIndex >= 0 && scratch.typeIndex < countsByType.length) {
        countsByType[scratch.typeIndex] += 1;
      }
      promoted += 1;
    }

    for (let t = 0; t < countsByType.length; t++) {
      if (countsByType[t] > 0) {
        this.recordCrystallizeEvent(countsByType[t], dieTypeIndexToFaceBucket(t));
      }
    }
    return promoted;
  }


  /** Sets the camera or tray focus point used to rank dice for budgeted hull slots. */
  setHullFocusPoint(x: number, y: number, z: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    this.hullFocusX = x;
    this.hullFocusY = y;
    this.hullFocusZ = z;
  }

  /** Forces the hull budget (null returns to auto-tuning). Returns the budget. */
  forceHullBudget(budget: number | null): number {
    const b = this.hullTuner.forceBudget(budget);
    this.hullTicksSinceAssign = HULL_REASSIGN_TICKS;
    return b;
  }

  getHullBudget(): number {
    return this.hullTuner.budget;
  }

  getHullBodiesActive(): number {
    return this.hullBodiesActive;
  }

  /** @hotpath */
  private setHullSlot(die: ActiveDieBody, wantHull: boolean): void {
    if (die.hullSlot === wantHull) return;
    const spec = wantHull ? getBudgetedHullSpec() : selectDieColliderSpec(die.faces, this.options.simpleHulls);
    // Collider-only swap: the visual bucket, result and value stay the same, so no reshape event is written.
    swapBodyCollider(this.rapier!, this.world!, die.body, spec);
    die.hullSlot = wantHull;
  }

  /**
   * Assigns budgeted hull slots to the highest-priority unsettled dice with 12..100 faces.
   * Runs every few ticks, and swaps colliders only for dice whose slot changed.
   */
  /** @hotpath */
  private updateHullSlots(): void {
    const dice = this.dies;
    const n = dice.length;
    if (n > this.hullWant.length) return;
    const tuner = this.hullTuner;
    if (this.autoTuneEnabled || tuner.forced) {
      tuner.recordStepP95(this.workerP95StepMs);
    }
    this.hullTicksSinceAssign += 1;
    if (this.hullTicksSinceAssign < HULL_REASSIGN_TICKS && !this.hullForceAssign) return;
    this.hullTicksSinceAssign = 0;
    this.hullForceAssign = false;

    let candidates = 0;
    for (let i = 0; i < n; i++) {
      const d = dice[i];
      if (!isBudgetedHullBucket(d.faceBucket)) {
        if (d.hullSlot) this.setHullSlot(d, false);
        // Clear stale candidate data so a die that left the budgeted range cannot take a slot.
        this.hullFaceBucket[i] = 0;
        this.hullSettled[i] = 1;
        this.hullHasHull[i] = 0;
        continue;
      }
      this.hullFaceBucket[i] = d.faceBucket;
      this.hullSettled[i] = d.settled ? 1 : 0;
      this.hullPosX[i] = d.prevX;
      this.hullPosY[i] = d.prevY;
      this.hullPosZ[i] = d.prevZ;
      this.hullThrowOrder[i] = d.throwOrder;
      this.hullHasHull[i] = d.hullSlot ? 1 : 0;
      candidates += 1;
    }
    let active = 0;
    if (candidates === 0) {
      this.hullBodiesActive = 0;
      return;
    }
    const view = this.hullView;
    view.count = n;
    this.hullSelector.select(view, tuner.budget, this.hullFocusX, this.hullFocusY, this.hullFocusZ, this.hullWant);
    for (let i = 0; i < n; i++) {
      const d = dice[i];
      if (!isBudgetedHullBucket(d.faceBucket)) continue;
      const want = this.hullWant[i] === 1;
      if (want !== d.hullSlot) this.setHullSlot(d, want);
      if (d.hullSlot) active += 1;
    }
    this.hullBodiesActive = active;
  }

  /**
   * Immediately swaps colliders for the requested dice, updates angular damping,
   * re-rolls results via rollUniform(rng, newFaces), and writes reshape events to the event ring.
   */
  reshapeDice(requests: readonly ReshapeRequest[], seed = 20270101): ReshapeResult {
    if (!this.rapier || !this.world) throw new Error('DicePhysicsEngine not initialized');
    for (const req of requests) {
      const die = this.byId.get(req.id);
      if (die) die.hullSlot = false;
    }
    this.hullForceAssign = true;
    return reshapeDiceBatch(
      this.rapier,
      this.world,
      this.byId,
      requests,
      this.options.simpleHulls,
      seed,
      this.eventRings,
    );
  }

  /** Returns up to maxCount active Tier 1 die IDs. */
  getActiveDieIds(maxCount = this.dies.length): number[] {
    const n = Math.min(this.dies.length, Math.max(0, Math.trunc(maxCount)));
    const ids: number[] = new Array(n);
    for (let i = 0; i < n; i++) ids[i] = this.dies[i].id;
    return ids;
  }

  /** Builds seeded specs for any uncapped face count N (integer >= 2 or BigNum). */
  static makeSeededNFaceSpecs(count: number, faces: number | BigNum, seed: number, startId = 1): SpawnDieSpec[] {
    const rng = new SeededRng(seed);
    const facesBig = typeof faces === 'number' ? fromNumber(Math.max(2, Math.trunc(faces))) : faces;
    const bucket = facesToFaceBucket(faces);
    const specs: SpawnDieSpec[] = new Array(count);
    for (let i = 0; i < count; i++) {
      const value = rollUniform(rng, facesBig);
      const targetFace = bucket === SPHERE_FACE_BUCKET
        ? 1
        : Math.max(1, Math.min(Math.min(bucket, GEOMETRY_FACE_CUTOFF), Math.round(toNumber(value))));
      specs[i] = {
        id: startId + i,
        type: 'd6',
        faces,
        targetFace,
        value,
      };
    }
    return specs;
  }

  /** Total value conserved across Tier 1 active + queued spawns + Tier 2 active + Tier 2 baked + fluid. */
  getTotalConservedValue(): BigNum {
    let total: BigNum = this.budget.getFluidValue();
    for (const d of this.dies) {
      total = addBigNum(total, d.value);
    }
    for (let i = this.pendingSpawnHead; i < this.pendingSpawns.length; i++) {
      total = addBigNum(total, this.pendingSpawns[i].value);
    }
    total = addBigNum(total, this.tier2.getActiveValueTotal());
    total = addBigNum(total, this.tier2.getBakedValueTotal());
    return total;
  }

  /**
   * Advances physics by one fixed step (1/60 s), enforces hero-die cap merges,
   * runs post-sleep face-up slerp alignment, and populates pooled typed arrays.
   */
  /** @hotpath */
  step(fixedDt = FIXED_DT, alpha = 1): DicePhysicsFrame {
    if (!this.world) failNotInitialized();

    // Honor any direct setHeroDieCap() call from tests or legacy callers.
    const sharedCap = getHeroDieCap();
    if (sharedCap !== this.lastEffectiveCap) {
      this.engineAutoTuneCap = sharedCap;
      this.computeEffectiveCap();
    }

    // Enforce cap if effectiveCap was lowered: demote excess hero dice into Tier 2 (never delete).
    if (this.dies.length > this.lastEffectiveCap) {
      this.enforceLoweredCap();
    }

    // Drain throttled spawn queue, then promote moving Tier 2 dice if cap has headroom.
    const throttle = this.options.spawnThrottlePerTick;
    let spawnedThisTick = 0;
    if (this.pendingSpawnHead < this.pendingSpawns.length) {
      spawnedThisTick = this.drainSpawnQueue(throttle);
    }
    if (this.promotePendingCount > 0 && this.dies.length < this.lastEffectiveCap && this.tier2.activeCount > 0 && this.pendingSpawnHead >= this.pendingSpawns.length) {
      const throttleBudget = throttle > 0 ? Math.max(0, throttle - spawnedThisTick) : this.promotePendingCount;
      const promoteBudget = Math.min(this.promotePendingCount, throttleBudget);
      if (promoteBudget > 0) {
        const promoted = this.promoteFromTier2(promoteBudget);
        this.promotePendingCount = Math.max(0, this.promotePendingCount - promoted);
      }
    }

    this.updateHullSlots();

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

    this.recordRecentStep(stepMs);

    if (this.autoTuneEnabled) {
      setHeroDieCap(this.engineAutoTuneCap);
      this.engineAutoTuneCap = this.budget.recordStepTime(stepMs, this.dies.length);
      this.computeEffectiveCap();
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
            die.targetQuat = die.faceBucket === SPHERE_FACE_BUCKET
              ? computeSphereUpQuat(die.startQuat)
              : computeFaceUpQuatForShape(getDieShape(die.faceBucket), die.startQuat, die.targetFace);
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
      this.tier2.packPrevInto(prevT, tier1Count);
      this.tier2.packValuesInto(resM, resE, tier1Count);
      for (let i = tier1Count; i < count; i++) {
        faceBuckets[i] = dieTypeIndexToFaceBucket(types[i]);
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
    frame.heroDieCap = this.lastEffectiveCap;
    frame.workerMeanStepMs = this.workerMeanStepMs;
    frame.workerP95StepMs = this.workerP95StepMs;
    frame.ticksPerSec = this.ticksPerSec;
    frame.droppedSeconds = this.droppedSeconds;
    frame.eventRingOverflows = this.totalEventRingOverflows;
    frame.hullBudget = this.hullTuner.budget;
    frame.hullBodiesActive = this.hullBodiesActive;
    frame.renderCapLimit = this.renderCapLimit;
    frame.engineAutoTuneCap = this.engineAutoTuneCap;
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

  /** @hotpath */
  private recordRecentStep(stepMs: number): void {
    this.recentSteps[this.recentStepCursor] = stepMs;
    this.recentStepCursor = (this.recentStepCursor + 1) % RECENT_WINDOW_TICKS;
    if (this.recentStepCount < RECENT_WINDOW_TICKS) this.recentStepCount += 1;

    const n = this.recentStepCount;
    const scratch = this.recentStepsScratch;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const v = this.recentSteps[i];
      sum += v;
      // Insertion sort into scratch (n <= 60, zero allocation).
      let j = i - 1;
      while (j >= 0 && scratch[j] > v) {
        scratch[j + 1] = scratch[j];
        j -= 1;
      }
      scratch[j + 1] = v;
    }
    this.workerMeanStepMs = n > 0 ? sum / n : 0;
    const p95Idx = n > 0 ? Math.min(n - 1, Math.floor(n * 0.95)) : 0;
    this.workerP95StepMs = n > 0 ? scratch[p95Idx] : 0;
  }

  /**
   * Lowering the hero cap demotes excess hero dice into Tier 2 (keeping position, velocity,
   * orientation, angular velocity, id, and value) instead of deleting them. Only overflows into
   * fluid if Tier 2 itself is full.
   */
  private enforceLoweredCap(): void {
    if (!this.world) return;
    const cap = this.lastEffectiveCap;
    const excess = this.dies.length - cap;
    if (excess <= 0) return;

    // Prefer demoting active moving dice or oldest excess dice from the tail; preserve settled dice first or demote tail cleanly.
    let remaining = excess;
    while (remaining > 0 && this.dies.length > cap) {
      const die = this.dies.pop()!;
      this.byId.delete(die.id);
      const b = die.body;
      const pos = b.translation(this.posScratch);
      const rot = b.rotation(this.rotScratch);
      const lv = b.linvel(this.linvelScratch);
      const av = b.angvel(this.angvelScratch);
      const added = this.tier2.addDie(
        die.id,
        die.typeIndex,
        die.targetFace,
        die.value.mantissa,
        die.value.exp10,
        die.mass,
        pos.x,
        pos.y,
        pos.z,
        lv.x,
        lv.y,
        lv.z,
        rot.x,
        rot.y,
        rot.z,
        rot.w,
        av.x,
        av.y,
        av.z,
      );
      this.world.removeRigidBody(b);
      if (!added) {
        this.budget.addFluidOverflow(die.mass, die.value);
        this.recordMergeEvent(die.id, die.mass, die.value);
      }
      remaining -= 1;
    }
  }

  /** Initial render state before any simulation tick. Does not advance physics. */
  snapshotBeforeFirstTick(): DicePhysicsFrame {
    const existing = this.cachedFrame;
    if (existing && this.totalSteps > 0) return existing;
    const frame = existing ?? this.createCachedFrame();
    const tier1Count = this.dies.length;
    const tier2Count = this.tier2.activeCount;
    const count = tier1Count + tier2Count;
    this.ensurePoolCapacity(count);
    for (let i = 0; i < tier1Count; i++) {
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
    if (tier2Count > 0) {
      this.tier2.packInto(this.transformsPool, this.typesPool, this.idsPool, this.settledPool, tier1Count);
      this.tier2.packPrevInto(this.prevTransformsPool, tier1Count);
      this.tier2.packValuesInto(this.resultMantissaPool, this.resultExp10Pool, tier1Count);
      for (let i = tier1Count; i < count; i++) {
        this.faceBucketPool[i] = dieTypeIndexToFaceBucket(this.typesPool[i]);
      }
    }
    this.resizeFrameViews(frame, count);
    frame.eventRings = this.eventRings;
    frame.count = count;
    frame.tier1Count = tier1Count;
    frame.tier2Count = tier2Count;
    frame.newlySettledCount = 0;
    frame.heroDieCap = this.lastEffectiveCap;
    frame.workerMeanStepMs = this.workerMeanStepMs;
    frame.workerP95StepMs = this.workerP95StepMs;
    frame.ticksPerSec = this.ticksPerSec;
    frame.droppedSeconds = this.droppedSeconds;
    frame.eventRingOverflows = this.totalEventRingOverflows;
    frame.hullBudget = this.hullTuner.budget;
    frame.hullBodiesActive = this.hullBodiesActive;
    frame.renderCapLimit = this.renderCapLimit;
    frame.engineAutoTuneCap = this.engineAutoTuneCap;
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
      tier2ActiveCount: this.tier2.activeCount,
      pendingSpawnCount: Math.max(0, this.pendingSpawns.length - this.pendingSpawnHead),
      sleepingCount,
      settledCount,
      heroDieCap: this.lastEffectiveCap,
      engineAutoTuneCap: this.engineAutoTuneCap,
      renderCapLimit: this.renderCapLimit,
      lastStepMs: this.lastStepMs,
      meanStepMs: mean,
      p95StepMs: p95,
      maxStepMs: max,
      workerMeanStepMs: this.workerMeanStepMs,
      workerP95StepMs: this.workerP95StepMs,
      ticksPerSec: this.ticksPerSec,
      droppedSeconds: this.droppedSeconds,
      eventRingOverflows: this.totalEventRingOverflows,
      hullBudget: this.hullTuner.budget,
      hullBodiesActive: this.hullBodiesActive,
      hullBudgetForced: this.hullTuner.forced,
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
