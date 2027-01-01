import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { SeededRng } from '../engine/rng.ts';
import { DIE_TYPE_INDEX, INDEX_TO_DIE_TYPE, type DieType } from '../game/core/diceRoll.ts';
import { BIG_ZERO, type BigNum } from '../game/core/bigNum.ts';
import {
  HeroDieBudget,
  defaultDieMass,
  getHeroDieCap,
  setHeroDieCap,
  type DiceFlowEvent,
  type FluidTotals,
  type IncomingDieRequest,
  type TrackedPhysicalDie,
} from '../game/core/diceFlow.ts';
import {
  POLYHEDRA,
  computeFaceUpQuat,
  normalizeQuat,
  slerpQuat,
  type Quat,
} from './polyhedra.ts';
import {
  TRANSFORM_STRIDE,
  type CarveEvent,
  type DicePhysicsFrame,
  type DiceSimBackend,
} from './handoff.ts';
import { GranularDiceTier } from './granularTier.ts';

type RapierModule = typeof RAPIER_NS;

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
  targetFace: number;
  value: BigNum;
  mass: number;
  body: RAPIER_NS.RigidBody;
  lowSpeedFrames: number;
  settling: boolean;
  settled: boolean;
  slerpT: number;
  startQuat: Quat;
  targetQuat: Quat;
}

const FIXED_DT = 1 / 60;
const GRAVITY_Y = -28;
const TRAY_HALF_X = 14;
const TRAY_HALF_Z = 10;
const TRAY_WALL_HEIGHT = 12;
const LOW_SPEED_LIN_SQ = 0.08;
const LOW_SPEED_ANG_SQ = 0.12;
const SLEEP_CONFIRM_FRAMES = 8;
const SLERP_STEPS = 6;
const MAX_STEP_SAMPLES = 240;

/**
 * Rapier 3D physics world managing up to 3,000 polyhedral dice in a walled tray.
 * Runs identically inside a Web Worker or on the main thread (fallback).
 */
export class DicePhysicsEngine implements DiceSimBackend {
  private rapier: RapierModule | null = null;
  private world: RAPIER_NS.World | null = null;
  private dies: ActiveDieBody[] = [];
  private byId = new Map<number, ActiveDieBody>();
  private readonly budget = new HeroDieBudget();
  private readonly tier2 = new GranularDiceTier();
  private readonly mode: 'worker' | 'main';
  private autoTuneEnabled = true;

  private stepSamples: number[] = [];
  private lastStepMs = 0;
  private totalSteps = 0;
  private lastEvents: DiceFlowEvent[] = [];

  constructor(mode: 'worker' | 'main') {
    this.mode = mode;
  }

  async init(): Promise<void> {
    if (this.rapier && this.world) return;
    const mod = await import('@dimforge/rapier3d-compat');
    const RAPIER = (mod.default ?? mod) as RapierModule;
    await RAPIER.init();
    this.rapier = RAPIER;
    this.createWorld();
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

  carveCrater(centerX: number, centerZ: number, radius: number, burstCount: number, type: DieType, seed: number): CarveEvent {
    const ev = this.tier2.carveCrater(centerX, centerZ, radius, burstCount, type, seed);
    this.lastEvents.push(ev);
    return ev;
  }

  setCap(cap: number): number {
    this.budget.resetCooldown();
    return setHeroDieCap(cap);
  }

  getCap(): number {
    return getHeroDieCap();
  }

  private createWorld(): void {
    if (!this.rapier) throw new Error('Rapier not initialized');
    const RAPIER = this.rapier;
    if (this.world) {
      this.world.free();
    }
    const world = new RAPIER.World({ x: 0, y: GRAVITY_Y, z: 0 });
    world.integrationParameters.dt = FIXED_DT;
    // Slightly faster sleep convergence for dense piles of dice.
    world.integrationParameters.numSolverIterations = 4;
    this.world = world;
    this.dies = [];
    this.byId.clear();
    this.stepSamples = [];
    this.lastStepMs = 0;
    this.totalSteps = 0;
    this.lastEvents = [];
    this.budget.resetFluidTotals();
    this.tier2.reset();

    // Static walled tray: floor + 4 walls.
    const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const floorCol = RAPIER.ColliderDesc.cuboid(TRAY_HALF_X + 1, 0.5, TRAY_HALF_Z + 1)
      .setTranslation(0, -0.5, 0)
      .setFriction(0.6)
      .setRestitution(0.25);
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
        .setFriction(0.4)
        .setRestitution(0.35);
      world.createCollider(col, floorBody);
    }
  }

  reset(): void {
    if (!this.rapier) return;
    this.createWorld();
  }

  private createColliderDesc(typeIndex: number): RAPIER_NS.ColliderDesc {
    const RAPIER = this.rapier!;
    const spec = POLYHEDRA[typeIndex] ?? POLYHEDRA[1];
    const hull = RAPIER.ColliderDesc.convexHull(spec.vertices);
    const desc = hull ?? RAPIER.ColliderDesc.cuboid(0.42, 0.42, 0.42);
    return desc.setRestitution(0.32).setFriction(0.55).setDensity(1.0);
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
   * Spawns dice subject to the active hero-die cap; overflow merges immediately into fluid.
   */
  spawnDice(specs: readonly SpawnDieSpec[], seed = 1337, capOverride?: number): DiceFlowEvent[] {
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

    const totalNew = plan.spawnPhysical.length;
    const cols = Math.max(1, Math.ceil(Math.sqrt(totalNew * (TRAY_HALF_X / TRAY_HALF_Z))));
    const spacing = 1.25;

    for (let i = 0; i < totalNew; i++) {
      const req = plan.spawnPhysical[i];
      const spec = specById.get(req.id)!;
      const typeIndex = DIE_TYPE_INDEX[spec.type];

      let px: number;
      let py: number;
      let pz: number;
      if (spec.position) {
        [px, py, pz] = spec.position;
      } else {
        const layerSize = Math.max(1, cols * Math.max(1, Math.floor((TRAY_HALF_Z * 1.7) / spacing)));
        const layer = Math.floor(i / layerSize);
        const idxInLayer = i % layerSize;
        const col = idxInLayer % cols;
        const row = Math.floor(idxInLayer / cols);
        px = ((col - cols / 2) * spacing) + (rng.nextFloat() - 0.5) * 0.25;
        pz = ((row - Math.floor(layerSize / cols) / 2) * spacing) + (rng.nextFloat() - 0.5) * 0.25;
        px = Math.max(-(TRAY_HALF_X - 1.2), Math.min(TRAY_HALF_X - 1.2, px));
        pz = Math.max(-(TRAY_HALF_Z - 1.2), Math.min(TRAY_HALF_Z - 1.2, pz));
        py = 2.0 + layer * 1.3 + rng.nextFloat() * 0.6;
      }

      const rx = rng.nextFloat() * 2 - 1;
      const ry = rng.nextFloat() * 2 - 1;
      const rz = rng.nextFloat() * 2 - 1;
      const rw = rng.nextFloat() * 2 - 1;
      const [qx, qy, qz, qw] = normalizeQuat([rx, ry, rz, rw]);

      const rbDesc = RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(px, py, pz)
        .setRotation({ x: qx, y: qy, z: qz, w: qw })
        .setLinearDamping(0.25)
        .setAngularDamping(0.35)
        .setCanSleep(true);

      const body = this.world.createRigidBody(rbDesc);
      const colDesc = this.createColliderDesc(typeIndex);
      this.world.createCollider(colDesc, body);

      if (spec.linvel) {
        body.setLinvel({ x: spec.linvel[0], y: spec.linvel[1], z: spec.linvel[2] }, true);
      } else {
        body.setLinvel(
          {
            x: (rng.nextFloat() - 0.5) * 6,
            y: -2 - rng.nextFloat() * 4,
            z: (rng.nextFloat() - 0.5) * 6,
          },
          true,
        );
      }
      if (spec.angvel) {
        body.setAngvel({ x: spec.angvel[0], y: spec.angvel[1], z: spec.angvel[2] }, true);
      } else {
        body.setAngvel(
          {
            x: (rng.nextFloat() - 0.5) * 14,
            y: (rng.nextFloat() - 0.5) * 14,
            z: (rng.nextFloat() - 0.5) * 14,
          },
          true,
        );
      }

      const activeDie: ActiveDieBody = {
        id: spec.id,
        type: spec.type,
        typeIndex,
        targetFace: spec.targetFace,
        value: spec.value,
        mass: req.mass ?? defaultDieMass(spec.type),
        body,
        lowSpeedFrames: 0,
        settling: false,
        settled: false,
        slerpT: 0,
        startQuat: [qx, qy, qz, qw],
        targetQuat: [qx, qy, qz, qw],
      };
      this.dies.push(activeDie);
      this.byId.set(activeDie.id, activeDie);
    }

    this.lastEvents = plan.events;
    return plan.events;
  }

  /**
   * Advances physics by one fixed step (1/60s), enforces hero-die cap merges,
   * runs post-sleep face-up slerp alignment, and packs transferable frame buffers.
   */
  step(fixedDt = FIXED_DT): DicePhysicsFrame {
    if (!this.world) throw new Error('DicePhysicsEngine not initialized');

    // Enforce cap if heroDieCap was lowered since the last frame.
    let frameEvents: DiceFlowEvent[] = this.lastEvents;
    this.lastEvents = [];
    if (this.dies.length > getHeroDieCap()) {
      const plan = this.budget.planFrame(this.trackedList(), []);
      if (plan.removeIds.length > 0) {
        this.removeBodiesById(plan.removeIds);
      }
      frameEvents = frameEvents.length > 0 ? [...frameEvents, ...plan.events] : plan.events;
    }

    const t0 = performance.now();
    this.world.step();
    const tier1StepMs = performance.now() - t0;

    const tier2Res = this.tier2.activeCount > 0 ? this.tier2.step(fixedDt) : null;
    const tier2StepMs = tier2Res ? tier2Res.stepMs : 0;
    const stepMs = tier1StepMs + tier2StepMs;
    if (tier2Res && tier2Res.bakeEvents.length > 0) {
      frameEvents = frameEvents.length > 0 ? [...frameEvents, ...tier2Res.bakeEvents] : tier2Res.bakeEvents;
    }

    this.lastStepMs = stepMs;
    this.totalSteps += 1;
    this.stepSamples.push(stepMs);
    if (this.stepSamples.length > MAX_STEP_SAMPLES) {
      this.stepSamples.shift();
    }

    if (this.autoTuneEnabled) {
      this.budget.recordStepTime(stepMs, this.dies.length);
    }

    const tier1Count = this.dies.length;
    const tier2Count = this.tier2.activeCount;
    const count = tier1Count + tier2Count;
    const transforms = new Float32Array(count * TRANSFORM_STRIDE);
    const types = new Uint8Array(count);
    const ids = new Uint32Array(count);
    const settled = new Uint8Array(count);
    let sleepingCount = 0;

    for (let i = 0; i < tier1Count; i++) {
      const die = this.dies[i];
      const b = die.body;
      const isAsleep = b.isSleeping();
      if (isAsleep || die.settled) {
        sleepingCount += 1;
      }

      const pos = b.translation();
      let rot = b.rotation();

      if (die.settled) {
        rot = { x: die.targetQuat[0], y: die.targetQuat[1], z: die.targetQuat[2], w: die.targetQuat[3] };
        if (!isAsleep) {
          b.setRotation(rot, false);
          b.setLinvel({ x: 0, y: 0, z: 0 }, false);
          b.setAngvel({ x: 0, y: 0, z: 0 }, false);
          b.sleep();
        }
      } else {
        if (!die.settling) {
          const lv = b.linvel();
          const av = b.angvel();
          const linSq = lv.x * lv.x + lv.y * lv.y + lv.z * lv.z;
          const angSq = av.x * av.x + av.y * av.y + av.z * av.z;
          if (isAsleep || (linSq < LOW_SPEED_LIN_SQ && angSq < LOW_SPEED_ANG_SQ)) {
            die.lowSpeedFrames += 1;
          } else {
            die.lowSpeedFrames = 0;
          }

          if (isAsleep || die.lowSpeedFrames >= SLEEP_CONFIRM_FRAMES) {
            die.settling = true;
            die.slerpT = 0;
            die.startQuat = normalizeQuat([rot.x, rot.y, rot.z, rot.w]);
            die.targetQuat = computeFaceUpQuat(die.typeIndex, die.startQuat, die.targetFace);
            b.setLinvel({ x: 0, y: 0, z: 0 }, false);
            b.setAngvel({ x: 0, y: 0, z: 0 }, false);
          }
        }

        if (die.settling) {
          die.slerpT = Math.min(1, die.slerpT + 1 / SLERP_STEPS);
          const q = slerpQuat(die.startQuat, die.targetQuat, die.slerpT);
          b.setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] }, false);
          rot = { x: q[0], y: q[1], z: q[2], w: q[3] };
          if (die.slerpT >= 1) {
            die.settled = true;
            die.settling = false;
            b.sleep();
          }
        }
      }

      const base = i * TRANSFORM_STRIDE;
      transforms[base] = pos.x;
      transforms[base + 1] = pos.y;
      transforms[base + 2] = pos.z;
      transforms[base + 3] = rot.x;
      transforms[base + 4] = rot.y;
      transforms[base + 5] = rot.z;
      transforms[base + 6] = rot.w;

      types[i] = die.typeIndex;
      ids[i] = die.id;
      settled[i] = die.settled ? 1 : 0;
    }

    if (tier2Count > 0) {
      this.tier2.packInto(transforms, types, ids, settled, tier1Count);
    }
    const newlyBaked = tier2Res && tier2Res.newlyBakedCount > 0 ? this.tier2.copyNewlyBaked() : null;

    return {
      transforms,
      types,
      ids,
      settled,
      count,
      tier1Count,
      tier2Count,
      tier3BakedCount: this.tier2.totalBakedCount,
      ...(newlyBaked ? {
        newlyBakedTransforms: newlyBaked.transforms,
        newlyBakedTypes: newlyBaked.types,
        newlyBakedIds: newlyBaked.ids,
      } : {}),
      events: frameEvents,
      fluidTotals: this.budget.getFluidTotals(),
      stepMs,
      tier1StepMs,
      tier2StepMs,
      sleepingCount,
      heroDieCap: getHeroDieCap(),
    };
  }

  getStats(): PhysicsEngineStats {
    const samples = this.stepSamples;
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

  /** Helper to create deterministic mixed-polyhedra spawn specs for tests and benchmarks. */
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
