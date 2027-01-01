import { SeededRng } from '../engine/rng.ts';
import { DIE_TYPE_INDEX, INDEX_TO_DIE_TYPE, type DieType } from '../game/core/diceRoll.ts';
import { BIG_ZERO, addBigNum, normalizeBigNum, type BigNum } from '../game/core/bigNum.ts';
import { GranularTierConfigSchema, TRANSFORM_STRIDE, type CarveEvent, type GranularTierConfig } from './handoff.ts';

const TWO_PI = Math.PI * 2;
const DIE_HALF_EXTENT = 0.42;
const DIE_VOLUME_INCREMENT = 0.035;
const REST_SPEED_SQ_THRESHOLD = 0.12;
const NEAR_SURFACE_MARGIN = 0.08;
const WALL_RESTITUTION = -0.35;
const WALL_TANGENTIAL_DAMP = 0.9;
const FLOOR_RESTITUTION = -0.22;
const FLOOR_BOUNCE_CUTOFF = -0.5;
const HORIZ_FRICTION_RATE = 6.0;
const ANGULAR_DAMP_RATE = 5.0;
const AIR_DRAG_RATE = 0.35;
const AVALANCHE_ACCEL = 14.0;
const MIN_AVALANCHE_ACCEL = 7.5;
const AVALANCHE_SPIN = 1.5;
const MAX_STEP_DT = 0.1;
const MAX_BAKE_EVENT_IDS = 64;

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export interface GranularBakeEvent {
  kind: 'bake';
  type: DieType;
  ids: number[];
}

export interface Tier2PromotedDie {
  id: number;
  typeIndex: number;
  targetFace: number;
  valueMantissa: number;
  valueExp10: number;
  mass: number;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  angx: number;
  angy: number;
  angz: number;
}

export interface GranularStepResult {
  activeCount: number;
  newlyBakedCount: number;
  stepMs: number;
  bakeEvents: GranularBakeEvent[];
}

export class GranularDiceTier {
  readonly config: GranularTierConfig;

  private readonly posX: Float32Array;
  private readonly posY: Float32Array;
  private readonly posZ: Float32Array;
  private readonly prevPosX: Float32Array;
  private readonly prevPosY: Float32Array;
  private readonly prevPosZ: Float32Array;
  private readonly velX: Float32Array;
  private readonly velY: Float32Array;
  private readonly velZ: Float32Array;
  private readonly angX: Float32Array;
  private readonly angY: Float32Array;
  private readonly angZ: Float32Array;
  private readonly qx: Float32Array;
  private readonly qy: Float32Array;
  private readonly qz: Float32Array;
  private readonly qw: Float32Array;
  private readonly prevQx: Float32Array;
  private readonly prevQy: Float32Array;
  private readonly prevQz: Float32Array;
  private readonly prevQw: Float32Array;
  private readonly restTime: Float32Array;
  private readonly dieType: Uint8Array;
  private readonly dieId: Uint32Array;
  private readonly targetFace: Uint16Array;
  private readonly valueMantissa: Float64Array;
  private readonly valueExp10: Float64Array;
  private readonly dieMass: Float32Array;
  private _bakedMantissa = 0;
  private _bakedExp10 = 0;

  private readonly heightfield: Float32Array;

  private readonly newlyBakedTransforms: Float32Array;
  private readonly newlyBakedTypes: Uint8Array;
  private readonly newlyBakedIds: Uint32Array;

  private readonly bakeTypeEventIndex: Int32Array;
  private readonly bakeEventPool: GranularBakeEvent[] = INDEX_TO_DIE_TYPE.map((type) => ({ kind: 'bake', type, ids: [] }));
  private readonly stepResult: GranularStepResult = { activeCount: 0, newlyBakedCount: 0, stepMs: 0, bakeEvents: [] };

  private _activeCount = 0;
  private _totalBakedCount = 0;
  private _newlyBakedCount = 0;
  private nextAutoId = 1;

  constructor(config?: Partial<GranularTierConfig>) {
    this.config = GranularTierConfigSchema.parse(config ?? {});
    const maxDice = this.config.maxDice;
    const gridSize = this.config.gridCols * this.config.gridRows;

    this.posX = new Float32Array(maxDice);
    this.posY = new Float32Array(maxDice);
    this.posZ = new Float32Array(maxDice);
    this.prevPosX = new Float32Array(maxDice);
    this.prevPosY = new Float32Array(maxDice);
    this.prevPosZ = new Float32Array(maxDice);
    this.velX = new Float32Array(maxDice);
    this.velY = new Float32Array(maxDice);
    this.velZ = new Float32Array(maxDice);
    this.angX = new Float32Array(maxDice);
    this.angY = new Float32Array(maxDice);
    this.angZ = new Float32Array(maxDice);
    this.qx = new Float32Array(maxDice);
    this.qy = new Float32Array(maxDice);
    this.qz = new Float32Array(maxDice);
    this.qw = new Float32Array(maxDice);
    this.prevQx = new Float32Array(maxDice);
    this.prevQy = new Float32Array(maxDice);
    this.prevQz = new Float32Array(maxDice);
    this.prevQw = new Float32Array(maxDice);
    this.restTime = new Float32Array(maxDice);
    this.dieType = new Uint8Array(maxDice);
    this.dieId = new Uint32Array(maxDice);
    this.targetFace = new Uint16Array(maxDice);
    this.valueMantissa = new Float64Array(maxDice);
    this.valueExp10 = new Float64Array(maxDice);
    this.dieMass = new Float32Array(maxDice);

    this.heightfield = new Float32Array(gridSize);

    this.newlyBakedTransforms = new Float32Array(maxDice * TRANSFORM_STRIDE);
    this.newlyBakedTypes = new Uint8Array(maxDice);
    this.newlyBakedIds = new Uint32Array(maxDice);

    this.bakeTypeEventIndex = new Int32Array(INDEX_TO_DIE_TYPE.length);
  }

  get activeCount(): number {
    return this._activeCount;
  }

  get totalBakedCount(): number {
    return this._totalBakedCount;
  }

  reset(): void {
    this._activeCount = 0;
    this._totalBakedCount = 0;
    this._newlyBakedCount = 0;
    this.nextAutoId = 1;
    this._bakedMantissa = 0;
    this._bakedExp10 = 0;
    this.heightfield.fill(0);
  }

  /** Demotes an active hero die into Tier 2, preserving position, velocity, orientation and value. */
  /** @hotpath */
  addDie(
    id: number,
    typeIndex: number,
    targetFace: number,
    valueMantissa: number,
    valueExp10: number,
    mass: number,
    px: number,
    py: number,
    pz: number,
    vx: number,
    vy: number,
    vz: number,
    qx: number,
    qy: number,
    qz: number,
    qw: number,
    angx: number,
    angy: number,
    angz: number,
  ): boolean {
    const idx = this._activeCount;
    if (idx >= this.config.maxDice) return false;
    this.posX[idx] = px;
    this.posY[idx] = py;
    this.posZ[idx] = pz;
    this.prevPosX[idx] = px;
    this.prevPosY[idx] = py;
    this.prevPosZ[idx] = pz;
    this.velX[idx] = vx;
    this.velY[idx] = vy;
    this.velZ[idx] = vz;
    this.angX[idx] = angx;
    this.angY[idx] = angy;
    this.angZ[idx] = angz;
    this.qx[idx] = qx;
    this.qy[idx] = qy;
    this.qz[idx] = qz;
    this.qw[idx] = qw;
    this.prevQx[idx] = qx;
    this.prevQy[idx] = qy;
    this.prevQz[idx] = qz;
    this.prevQw[idx] = qw;
    this.restTime[idx] = 0;
    this.dieType[idx] = typeIndex;
    this.dieId[idx] = id >>> 0;
    this.targetFace[idx] = targetFace;
    this.valueMantissa[idx] = valueMantissa;
    this.valueExp10[idx] = valueExp10;
    this.dieMass[idx] = mass;
    this._activeCount = idx + 1;
    return true;
  }

  /** Pops one moving Tier 2 die into the caller's scratch object for promotion back to Rapier. */
  /** @hotpath */
  popMovingDie(out: Tier2PromotedDie): boolean {
    if (this._activeCount <= 0) return false;
    const idx = this._activeCount - 1;
    out.id = this.dieId[idx]!;
    out.typeIndex = this.dieType[idx]!;
    out.targetFace = this.targetFace[idx] || 1;
    out.valueMantissa = this.valueMantissa[idx]!;
    out.valueExp10 = this.valueExp10[idx]!;
    out.mass = this.dieMass[idx] || 1;
    out.px = this.posX[idx]!;
    out.py = this.posY[idx]!;
    out.pz = this.posZ[idx]!;
    out.vx = this.velX[idx]!;
    out.vy = this.velY[idx]!;
    out.vz = this.velZ[idx]!;
    out.qx = this.qx[idx]!;
    out.qy = this.qy[idx]!;
    out.qz = this.qz[idx]!;
    out.qw = this.qw[idx]!;
    out.angx = this.angX[idx]!;
    out.angy = this.angY[idx]!;
    out.angz = this.angZ[idx]!;
    this._activeCount = idx;
    return true;
  }

  getActiveValueTotal(): BigNum {
    let total: BigNum = BIG_ZERO;
    for (let i = 0; i < this._activeCount; i++) {
      const m = this.valueMantissa[i]!;
      const e = this.valueExp10[i]!;
      if (m > 0) {
        total = addBigNum(total, normalizeBigNum(m, e));
      }
    }
    return total;
  }

  getBakedValueTotal(): BigNum {
    return this._bakedMantissa > 0 ? normalizeBigNum(this._bakedMantissa, this._bakedExp10) : BIG_ZERO;
  }

  /** Zero-allocation in-place BigNum addition for the baking hot path. */
  /** @hotpath */
  private addBakedValueInPlace(bm: number, be: number): void {
    if (bm <= 0) return;
    if (this._bakedMantissa <= 0) {
      this._bakedMantissa = bm;
      this._bakedExp10 = be;
      return;
    }
    let am = this._bakedMantissa;
    let ae = this._bakedExp10;
    if (ae < be) {
      const tm = am; am = bm; bm = tm;
      const te = ae; ae = be; be = te;
    }
    const diff = ae - be;
    if (diff > 15) {
      this._bakedMantissa = am;
      this._bakedExp10 = ae;
      return;
    }
    let sum = am + bm * Math.pow(10, -diff);
    let exp = ae;
    while (sum >= 10) {
      sum *= 0.1;
      exp += 1;
    }
    this._bakedMantissa = sum;
    this._bakedExp10 = exp;
  }

  spawnBurst(
    count: number,
    type: DieType,
    originX: number,
    originZ: number,
    seed: number,
    startId?: number,
  ): number {
    if (count <= 0) {
      return 0;
    }

    const cfg = this.config;
    const capacity = cfg.maxDice - this._activeCount;
    const requested = count | 0;
    const toSpawn = requested < capacity ? requested : capacity;
    if (toSpawn <= 0) {
      return 0;
    }

    const typeIndex = DIE_TYPE_INDEX[type];
    const rng = new SeededRng(seed);

    let currentId = startId !== undefined ? (startId >>> 0) : this.nextAutoId;

    const arenaHalfX = cfg.arenaHalfX;
    const arenaHalfZ = cfg.arenaHalfZ;
    const wallInsetX = arenaHalfX > DIE_HALF_EXTENT ? DIE_HALF_EXTENT : 0;
    const wallInsetZ = arenaHalfZ > DIE_HALF_EXTENT ? DIE_HALF_EXTENT : 0;
    const minWallX = -arenaHalfX + wallInsetX;
    const maxWallX = arenaHalfX - wallInsetX;
    const minWallZ = -arenaHalfZ + wallInsetZ;
    const maxWallZ = arenaHalfZ - wallInsetZ;

    const gridCols = cfg.gridCols;
    const gridRows = cfg.gridRows;
    const maxCol = gridCols - 1;
    const maxRow = gridRows - 1;
    const invCellW = gridCols / (arenaHalfX * 2);
    const invCellD = gridRows / (arenaHalfZ * 2);

    const minHalf = arenaHalfX < arenaHalfZ ? arenaHalfX : arenaHalfZ;
    const spreadRadius = minHalf * 0.35 < 2.5 ? minHalf * 0.35 : 2.5;

    const posX = this.posX;
    const posY = this.posY;
    const posZ = this.posZ;
    const velX = this.velX;
    const velY = this.velY;
    const velZ = this.velZ;
    const angX = this.angX;
    const angY = this.angY;
    const angZ = this.angZ;
    const qx = this.qx;
    const qy = this.qy;
    const qz = this.qz;
    const qw = this.qw;
    const restTime = this.restTime;
    const dieType = this.dieType;
    const dieId = this.dieId;
    const heightfield = this.heightfield;

    let idx = this._activeCount;
    const endIdx = idx + toSpawn;

    while (idx < endIdx) {
      const theta = rng.nextFloat() * TWO_PI;
      const radialDist = Math.sqrt(rng.nextFloat()) * spreadRadius;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      let px = originX + cosT * radialDist;
      let pz = originZ + sinT * radialDist;
      if (px < minWallX) px = minWallX;
      else if (px > maxWallX) px = maxWallX;
      if (pz < minWallZ) pz = minWallZ;
      else if (pz > maxWallZ) pz = maxWallZ;

      let col = ((px + arenaHalfX) * invCellW) | 0;
      if (col < 0) col = 0;
      else if (col > maxCol) col = maxCol;
      let row = ((pz + arenaHalfZ) * invCellD) | 0;
      if (row < 0) row = 0;
      else if (row > maxRow) row = maxRow;

      const baseHeight = heightfield[row * gridCols + col]!;
      const py = baseHeight + DIE_HALF_EXTENT + 1.0 + rng.nextFloat() * 4.5;

      const horizSpeed = 1.5 + rng.nextFloat() * 5.0;
      posX[idx] = px;
      posY[idx] = py;
      posZ[idx] = pz;

      velX[idx] = cosT * horizSpeed;
      velY[idx] = 3.0 + rng.nextFloat() * 6.5;
      velZ[idx] = sinT * horizSpeed;

      angX[idx] = (rng.nextFloat() - 0.5) * 20.0;
      angY[idx] = (rng.nextFloat() - 0.5) * 20.0;
      angZ[idx] = (rng.nextFloat() - 0.5) * 20.0;

      const u1 = rng.nextFloat();
      const u2 = rng.nextFloat() * TWO_PI;
      const u3 = rng.nextFloat() * TWO_PI;
      const s1 = Math.sqrt(1 - u1);
      const s2 = Math.sqrt(u1);
      qx[idx] = s1 * Math.sin(u2);
      qy[idx] = s1 * Math.cos(u2);
      qz[idx] = s2 * Math.sin(u3);
      qw[idx] = s2 * Math.cos(u3);

      this.prevPosX[idx] = px;
      this.prevPosY[idx] = py;
      this.prevPosZ[idx] = pz;
      this.prevQx[idx] = qx[idx]!;
      this.prevQy[idx] = qy[idx]!;
      this.prevQz[idx] = qz[idx]!;
      this.prevQw[idx] = qw[idx]!;
      restTime[idx] = 0;
      dieType[idx] = typeIndex;
      dieId[idx] = currentId;
      this.targetFace[idx] = 1;
      this.valueMantissa[idx] = 1;
      this.valueExp10[idx] = 0;
      this.dieMass[idx] = 1;
      currentId = (currentId + 1) >>> 0;

      idx++;
    }

    this._activeCount = endIdx;
    if (startId === undefined || currentId > this.nextAutoId) {
      this.nextAutoId = currentId;
    }

    return toSpawn;
  }

  carveCrater(
    centerX: number,
    centerZ: number,
    radius: number,
    burstCount: number,
    type: DieType,
    seed: number,
    startId?: number,
  ): CarveEvent {
    const cfg = this.config;
    const arenaHalfX = cfg.arenaHalfX;
    const arenaHalfZ = cfg.arenaHalfZ;
    const gridCols = cfg.gridCols;
    const gridRows = cfg.gridRows;
    const maxCol = gridCols - 1;
    const maxRow = gridRows - 1;
    const cellW = (arenaHalfX * 2) / gridCols;
    const cellD = (arenaHalfZ * 2) / gridRows;
    const invCellW = 1 / cellW;
    const invCellD = 1 / cellD;

    if (radius > 0) {
      const radiusSq = radius * radius;
      const invRadiusSq = 1 / radiusSq;
      const maxDepth = radius * 0.45 > 0.5 ? radius * 0.45 : 0.5;

      let minCol = ((centerX - radius + arenaHalfX) * invCellW) | 0;
      let maxColBound = ((centerX + radius + arenaHalfX) * invCellW) | 0;
      let minRow = ((centerZ - radius + arenaHalfZ) * invCellD) | 0;
      let maxRowBound = ((centerZ + radius + arenaHalfZ) * invCellD) | 0;

      if (minCol < 0) minCol = 0;
      if (maxColBound > maxCol) maxColBound = maxCol;
      if (minRow < 0) minRow = 0;
      if (maxRowBound > maxRow) maxRowBound = maxRow;

      const heightfield = this.heightfield;
      for (let row = minRow; row <= maxRowBound; row++) {
        const cz = -arenaHalfZ + (row + 0.5) * cellD;
        const dz = cz - centerZ;
        const dzSq = dz * dz;
        const rowOffset = row * gridCols;
        for (let col = minCol; col <= maxColBound; col++) {
          const cx = -arenaHalfX + (col + 0.5) * cellW;
          const dx = cx - centerX;
          const distSq = dx * dx + dzSq;
          if (distSq <= radiusSq) {
            const falloff = 1 - distSq * invRadiusSq;
            const cellIdx = rowOffset + col;
            const nextH = heightfield[cellIdx]! - maxDepth * falloff;
            heightfield[cellIdx] = nextH > 0 ? nextH : 0;
          }
        }
      }

      const active = this._activeCount;
      const posX = this.posX;
      const posZ = this.posZ;
      const velX = this.velX;
      const velY = this.velY;
      const velZ = this.velZ;
      const restTime = this.restTime;

      for (let i = 0; i < active; i++) {
        const dx = posX[i]! - centerX;
        const dz = posZ[i]! - centerZ;
        const distSq = dx * dx + dz * dz;
        if (distSq <= radiusSq) {
          const falloff = 1 - distSq * invRadiusSq;
          const invDist = distSq > 1e-6 ? 1 / Math.sqrt(distSq) : 0;
          const push = (4.0 + radius * 1.2) * falloff;
          velX[i] = velX[i]! + dx * invDist * push;
          velY[i] = velY[i]! + (5.0 + radius * 1.5) * falloff;
          velZ[i] = velZ[i]! + dz * invDist * push;
          restTime[i] = 0;
        }
      }
    }

    this.spawnBurst(burstCount, type, centerX, centerZ, seed, startId);

    return {
      kind: 'carve',
      center: [centerX, centerZ],
      radius,
    };
  }

  /** @hotpath */
  step(dt: number): GranularStepResult {
    const t0 = nowMs();

    if (dt <= 0 || !Number.isFinite(dt)) {
      this._newlyBakedCount = 0;
      const result = this.stepResult;
      result.activeCount = this._activeCount;
      result.newlyBakedCount = 0;
      result.stepMs = nowMs() - t0;
      result.bakeEvents.length = 0;
      return result;
    }

    const simDt = dt > MAX_STEP_DT ? MAX_STEP_DT : dt;
    const cfg = this.config;

    const posX = this.posX;
    const posY = this.posY;
    const posZ = this.posZ;
    const velX = this.velX;
    const velY = this.velY;
    const velZ = this.velZ;
    const angX = this.angX;
    const angY = this.angY;
    const angZ = this.angZ;
    const qx = this.qx;
    const qy = this.qy;
    const qz = this.qz;
    const qw = this.qw;
    const restTime = this.restTime;
    const dieType = this.dieType;
    const dieId = this.dieId;

    const heightfield = this.heightfield;
    const newlyBakedTransforms = this.newlyBakedTransforms;
    const newlyBakedTypes = this.newlyBakedTypes;
    const newlyBakedIds = this.newlyBakedIds;

    const arenaHalfX = cfg.arenaHalfX;
    const arenaHalfZ = cfg.arenaHalfZ;
    const wallInsetX = arenaHalfX > DIE_HALF_EXTENT ? DIE_HALF_EXTENT : 0;
    const wallInsetZ = arenaHalfZ > DIE_HALF_EXTENT ? DIE_HALF_EXTENT : 0;
    const minWallX = -arenaHalfX + wallInsetX;
    const maxWallX = arenaHalfX - wallInsetX;
    const minWallZ = -arenaHalfZ + wallInsetZ;
    const maxWallZ = arenaHalfZ - wallInsetZ;

    const gridCols = cfg.gridCols;
    const gridRows = cfg.gridRows;
    const maxCol = gridCols - 1;
    const maxRow = gridRows - 1;
    const invCellW = gridCols / (arenaHalfX * 2);
    const invCellD = gridRows / (arenaHalfZ * 2);
    const cellW = (arenaHalfX * 2) / gridCols;
    const cellD = (arenaHalfZ * 2) / gridRows;

    // Grid bounds reachable by die centers inside the physical walls.
    // Border cells outside these bounds cannot receive baked dice and must behave as walls,
    // not as permanent 0-height cliffs that trap avalanching dice against the walls.
    let minReachCol = ((minWallX + arenaHalfX) * invCellW) | 0;
    if (minReachCol < 0) minReachCol = 0;
    else if (minReachCol > maxCol) minReachCol = maxCol;
    let maxReachCol = ((maxWallX + arenaHalfX) * invCellW) | 0;
    if (maxReachCol < minReachCol) maxReachCol = minReachCol;
    else if (maxReachCol > maxCol) maxReachCol = maxCol;

    let minReachRow = ((minWallZ + arenaHalfZ) * invCellD) | 0;
    if (minReachRow < 0) minReachRow = 0;
    else if (minReachRow > maxRow) minReachRow = maxRow;
    let maxReachRow = ((maxWallZ + arenaHalfZ) * invCellD) | 0;
    if (maxReachRow < minReachRow) maxReachRow = minReachRow;
    else if (maxReachRow > maxRow) maxReachRow = maxRow;

    const gravityY = cfg.gravity > 0 ? -cfg.gravity : cfg.gravity;
    const gravityDt = gravityY * simDt;
    const avalancheSlope = cfg.avalancheSlope;
    const settleTime = cfg.settleTimeSeconds;
    const maxStepHCol = avalancheSlope * cellW;
    const maxStepHRow = avalancheSlope * cellD;

    const halfDt = 0.5 * simDt;
    const horizFriction = Math.exp(-HORIZ_FRICTION_RATE * simDt);
    const angDamping = Math.exp(-ANGULAR_DAMP_RATE * simDt);
    const airDrag = Math.exp(-AIR_DRAG_RATE * simDt);
    const avalancheAccelDt = AVALANCHE_ACCEL * simDt;
    const minAvalancheAccelDt = MIN_AVALANCHE_ACCEL * simDt;

    let active = this._activeCount;
    let bakedThisStep = 0;
    let i = 0;

    const prevPosX = this.prevPosX;
    const prevPosY = this.prevPosY;
    const prevPosZ = this.prevPosZ;
    const prevQx = this.prevQx;
    const prevQy = this.prevQy;
    const prevQz = this.prevQz;
    const prevQw = this.prevQw;
    const targetFace = this.targetFace;
    const valueMantissa = this.valueMantissa;
    const valueExp10 = this.valueExp10;
    const dieMass = this.dieMass;

    while (i < active) {
      prevPosX[i] = posX[i]!;
      prevPosY[i] = posY[i]!;
      prevPosZ[i] = posZ[i]!;
      prevQx[i] = qx[i]!;
      prevQy[i] = qy[i]!;
      prevQz[i] = qz[i]!;
      prevQw[i] = qw[i]!;
      let vx = velX[i]! * airDrag;
      let vy = velY[i]! + gravityDt;
      let vz = velZ[i]! * airDrag;

      let px = posX[i]! + vx * simDt;
      let py = posY[i]! + vy * simDt;
      let pz = posZ[i]! + vz * simDt;

      if (px < minWallX) {
        px = minWallX;
        if (vx < 0) vx *= WALL_RESTITUTION;
        vz *= WALL_TANGENTIAL_DAMP;
      } else if (px > maxWallX) {
        px = maxWallX;
        if (vx > 0) vx *= WALL_RESTITUTION;
        vz *= WALL_TANGENTIAL_DAMP;
      }

      if (pz < minWallZ) {
        pz = minWallZ;
        if (vz < 0) vz *= WALL_RESTITUTION;
        vx *= WALL_TANGENTIAL_DAMP;
      } else if (pz > maxWallZ) {
        pz = maxWallZ;
        if (vz > 0) vz *= WALL_RESTITUTION;
        vx *= WALL_TANGENTIAL_DAMP;
      }

      let col = ((px + arenaHalfX) * invCellW) | 0;
      if (col < 0) col = 0;
      else if (col > maxCol) col = maxCol;

      let row = ((pz + arenaHalfZ) * invCellD) | 0;
      if (row < 0) row = 0;
      else if (row > maxRow) row = maxRow;

      const cellIdx = row * gridCols + col;
      const cellHeight = heightfield[cellIdx]!;
      const surfaceY = cellHeight + DIE_HALF_EXTENT;

      let ax = angX[i]!;
      let ay = angY[i]!;
      let az = angZ[i]!;

      let nearSurface = false;
      let avalanching = false;

      if (py <= surfaceY) {
        py = surfaceY;
        nearSurface = true;

        if (vy < 0) {
          vy = vy < FLOOR_BOUNCE_CUTOFF ? vy * FLOOR_RESTITUTION : 0;
        }

        const hL = col > minReachCol ? heightfield[cellIdx - 1]! : cellHeight;
        const hR = col < maxReachCol ? heightfield[cellIdx + 1]! : cellHeight;
        const hD = row > minReachRow ? heightfield[cellIdx - gridCols]! : cellHeight;
        const hU = row < maxReachRow ? heightfield[cellIdx + gridCols]! : cellHeight;

        const slopeL = (cellHeight - hL) * invCellW;
        const slopeR = (cellHeight - hR) * invCellW;
        const slopeD = (cellHeight - hD) * invCellD;
        const slopeU = (cellHeight - hU) * invCellD;

        const maxSlopeX = slopeL > slopeR ? slopeL : slopeR;
        const maxSlopeZ = slopeD > slopeU ? slopeD : slopeU;
        const maxSlope = maxSlopeX > maxSlopeZ ? maxSlopeX : maxSlopeZ;

        if (maxSlope > avalancheSlope) {
          avalanching = true;
          const tie = dieId[i]!;
          let dirX = 0;
          if (slopeR > 0 && slopeL > 0) {
            if (slopeR > slopeL) dirX = slopeR;
            else if (slopeL > slopeR) dirX = -slopeL;
            else dirX = (tie & 1) === 0 ? slopeR : -slopeL;
          } else if (slopeR > 0) {
            dirX = slopeR;
          } else if (slopeL > 0) {
            dirX = -slopeL;
          }

          let dirZ = 0;
          if (slopeU > 0 && slopeD > 0) {
            if (slopeU > slopeD) dirZ = slopeU;
            else if (slopeD > slopeU) dirZ = -slopeD;
            else dirZ = (tie & 2) === 0 ? slopeU : -slopeD;
          } else if (slopeU > 0) {
            dirZ = slopeU;
          } else if (slopeD > 0) {
            dirZ = -slopeD;
          }

          const dirLenSq = dirX * dirX + dirZ * dirZ;
          const invDirLen = dirLenSq > 1e-8 ? 1 / Math.sqrt(dirLenSq) : 0;
          const push = (minAvalancheAccelDt + (maxSlope - avalancheSlope) * avalancheAccelDt) * invDirLen;
          vx += dirX * push;
          vz += dirZ * push;
          ax += dirZ * push * AVALANCHE_SPIN;
          az -= dirX * push * AVALANCHE_SPIN;
        }

        vx *= horizFriction;
        vz *= horizFriction;
        ax *= angDamping;
        ay *= angDamping;
        az *= angDamping;
      } else if (py <= surfaceY + NEAR_SURFACE_MARGIN) {
        nearSurface = true;
      }

      let lx = qx[i]!;
      let ly = qy[i]!;
      let lz = qz[i]!;
      let lw = qw[i]!;

      const dqX = halfDt * (ax * lw + ay * lz - az * ly);
      const dqY = halfDt * (ay * lw + az * lx - ax * lz);
      const dqZ = halfDt * (az * lw + ax * ly - ay * lx);
      const dqW = halfDt * (-ax * lx - ay * ly - az * lz);

      lx += dqX;
      ly += dqY;
      lz += dqZ;
      lw += dqW;

      const qLenSq = lx * lx + ly * ly + lz * lz + lw * lw;
      if (qLenSq > 1e-12) {
        const invQLen = 1 / Math.sqrt(qLenSq);
        lx *= invQLen;
        ly *= invQLen;
        lz *= invQLen;
        lw *= invQLen;
      } else {
        lx = 0;
        ly = 0;
        lz = 0;
        lw = 1;
      }

      const speedSq = vx * vx + vy * vy + vz * vz;
      let rt = restTime[i]!;
      if (nearSurface && !avalanching && speedSq < REST_SPEED_SQ_THRESHOLD) {
        rt += simDt;
      } else {
        rt = 0;
      }

      if (rt >= settleTime) {
        const nextH = cellHeight + DIE_VOLUME_INCREMENT;
        // Local volume-conserving slope relaxation into the steepest reachable neighbor
        // keeps baked piles near the angle of repose without forming needle spikes.
        let relaxIdx = -1;
        let relaxExcess = 0;
        if (col > minReachCol) {
          const ex = nextH - heightfield[cellIdx - 1]! - maxStepHCol;
          if (ex > relaxExcess) {
            relaxExcess = ex;
            relaxIdx = cellIdx - 1;
          }
        }
        if (col < maxReachCol) {
          const ex = nextH - heightfield[cellIdx + 1]! - maxStepHCol;
          if (ex > relaxExcess) {
            relaxExcess = ex;
            relaxIdx = cellIdx + 1;
          }
        }
        if (row > minReachRow) {
          const ex = nextH - heightfield[cellIdx - gridCols]! - maxStepHRow;
          if (ex > relaxExcess) {
            relaxExcess = ex;
            relaxIdx = cellIdx - gridCols;
          }
        }
        if (row < maxReachRow) {
          const ex = nextH - heightfield[cellIdx + gridCols]! - maxStepHRow;
          if (ex > relaxExcess) {
            relaxExcess = ex;
            relaxIdx = cellIdx + gridCols;
          }
        }
        if (relaxIdx !== -1) {
          const transfer = relaxExcess * 0.5;
          heightfield[cellIdx] = nextH - transfer;
          heightfield[relaxIdx] = heightfield[relaxIdx]! + transfer;
        } else {
          heightfield[cellIdx] = nextH;
        }

        const tOff = bakedThisStep * TRANSFORM_STRIDE;
        newlyBakedTransforms[tOff] = px;
        newlyBakedTransforms[tOff + 1] = py;
        newlyBakedTransforms[tOff + 2] = pz;
        newlyBakedTransforms[tOff + 3] = lx;
        newlyBakedTransforms[tOff + 4] = ly;
        newlyBakedTransforms[tOff + 5] = lz;
        newlyBakedTransforms[tOff + 6] = lw;
        newlyBakedTypes[bakedThisStep] = dieType[i]!;
        newlyBakedIds[bakedThisStep] = dieId[i]!;
        const bm = valueMantissa[i]!;
        if (bm > 0) {
          this.addBakedValueInPlace(bm, valueExp10[i]!);
        }
        bakedThisStep++;

        active--;
        if (i < active) {
          posX[i] = posX[active]!;
          posY[i] = posY[active]!;
          posZ[i] = posZ[active]!;
          prevPosX[i] = prevPosX[active]!;
          prevPosY[i] = prevPosY[active]!;
          prevPosZ[i] = prevPosZ[active]!;
          velX[i] = velX[active]!;
          velY[i] = velY[active]!;
          velZ[i] = velZ[active]!;
          angX[i] = angX[active]!;
          angY[i] = angY[active]!;
          angZ[i] = angZ[active]!;
          qx[i] = qx[active]!;
          qy[i] = qy[active]!;
          qz[i] = qz[active]!;
          qw[i] = qw[active]!;
          prevQx[i] = prevQx[active]!;
          prevQy[i] = prevQy[active]!;
          prevQz[i] = prevQz[active]!;
          prevQw[i] = prevQw[active]!;
          restTime[i] = restTime[active]!;
          dieType[i] = dieType[active]!;
          dieId[i] = dieId[active]!;
          targetFace[i] = targetFace[active]!;
          valueMantissa[i] = valueMantissa[active]!;
          valueExp10[i] = valueExp10[active]!;
          dieMass[i] = dieMass[active]!;
        }
        continue;
      }

      posX[i] = px;
      posY[i] = py;
      posZ[i] = pz;
      velX[i] = vx;
      velY[i] = vy;
      velZ[i] = vz;
      angX[i] = ax;
      angY[i] = ay;
      angZ[i] = az;
      qx[i] = lx;
      qy[i] = ly;
      qz[i] = lz;
      qw[i] = lw;
      restTime[i] = rt;

      i++;
    }

    this._activeCount = active;
    this._newlyBakedCount = bakedThisStep;
    this._totalBakedCount += bakedThisStep;

    const bakeEvents = this.stepResult.bakeEvents;
    bakeEvents.length = 0;
    if (bakedThisStep > 0) {
      const typeCount = INDEX_TO_DIE_TYPE.length;
      const typeEventIdx = this.bakeTypeEventIndex;
      for (let t = 0; t < typeCount; t++) {
        typeEventIdx[t] = -1;
      }

      for (let b = 0; b < bakedThisStep; b++) {
        const tIdx = newlyBakedTypes[b]!;
        let evIdx = typeEventIdx[tIdx]!;
        if (evIdx === -1) {
          const dieTypeName = INDEX_TO_DIE_TYPE[tIdx];
          if (dieTypeName === undefined) {
            continue;
          }
          evIdx = bakeEvents.length;
          typeEventIdx[tIdx] = evIdx;
          const pooled = this.bakeEventPool[tIdx]!;
          pooled.ids.length = 0;
          pooled.ids.push(newlyBakedIds[b]!);
          bakeEvents[bakeEvents.length] = pooled;
        } else {
          const ev = bakeEvents[evIdx]!;
          if (ev.ids.length < MAX_BAKE_EVENT_IDS) {
            ev.ids.push(newlyBakedIds[b]!);
          }
        }
      }
    }

    this.stepResult.activeCount = active;
    this.stepResult.newlyBakedCount = bakedThisStep;
    this.stepResult.stepMs = nowMs() - t0;
    return this.stepResult;
  }

  /** @hotpath */
  packInto(
    transforms: Float32Array,
    types: Uint8Array,
    ids: Uint32Array,
    settled: Uint8Array,
    destOffset: number,
  ): number {
    if (destOffset < 0) {
      return 0;
    }

    const maxByTransforms = Math.floor(transforms.length / TRANSFORM_STRIDE) - destOffset;
    const maxByTypes = types.length - destOffset;
    const maxByIds = ids.length - destOffset;
    const maxBySettled = settled.length - destOffset;

    let maxWrite = maxByTransforms;
    if (maxByTypes < maxWrite) maxWrite = maxByTypes;
    if (maxByIds < maxWrite) maxWrite = maxByIds;
    if (maxBySettled < maxWrite) maxWrite = maxBySettled;

    if (maxWrite <= 0) {
      return 0;
    }

    const count = this._activeCount < maxWrite ? this._activeCount : maxWrite;
    const posX = this.posX;
    const posY = this.posY;
    const posZ = this.posZ;
    const qx = this.qx;
    const qy = this.qy;
    const qz = this.qz;
    const qw = this.qw;
    const dieType = this.dieType;
    const dieId = this.dieId;

    for (let i = 0; i < count; i++) {
      const dstIdx = destOffset + i;
      const tOff = dstIdx * TRANSFORM_STRIDE;
      transforms[tOff] = posX[i]!;
      transforms[tOff + 1] = posY[i]!;
      transforms[tOff + 2] = posZ[i]!;
      transforms[tOff + 3] = qx[i]!;
      transforms[tOff + 4] = qy[i]!;
      transforms[tOff + 5] = qz[i]!;
      transforms[tOff + 6] = qw[i]!;
      types[dstIdx] = dieType[i]!;
      ids[dstIdx] = dieId[i]!;
      settled[dstIdx] = 0;
    }

    return count;
  }

  private readonly bakedView: {
    transforms: Float32Array;
    types: Uint8Array;
    count: number;
    total: number;
  } = {
    transforms: new Float32Array(0),
    types: new Uint8Array(0),
    count: 0,
    total: 0,
  };

  /** Returns a reusable view of the most recent baked Tier 2 dice without copying. */
  /** @hotpath */
  peekNewlyBaked(): { readonly transforms: Float32Array; readonly types: Uint8Array; readonly count: number; readonly total: number } {
    const v = this.bakedView;
    v.transforms = this.newlyBakedTransforms;
    v.types = this.newlyBakedTypes;
    v.count = this._newlyBakedCount;
    v.total = this._totalBakedCount;
    return v;
  }

  copyNewlyBaked(): {
    transforms: Float32Array;
    types: Uint8Array;
    ids: Uint32Array;
    count: number;
  } {
    const count = this._newlyBakedCount;
    return {
      transforms: this.newlyBakedTransforms.slice(0, count * TRANSFORM_STRIDE),
      types: this.newlyBakedTypes.slice(0, count),
      ids: this.newlyBakedIds.slice(0, count),
      count,
    };
  }

  /** Writes previous-step transforms for all active Tier 2 dice for smooth interpolation. */
  /** @hotpath */
  packPrevInto(prevTransforms: Float32Array, destOffset: number): number {
    if (destOffset < 0) return 0;
    const maxWrite = Math.floor(prevTransforms.length / TRANSFORM_STRIDE) - destOffset;
    if (maxWrite <= 0) return 0;
    const count = this._activeCount < maxWrite ? this._activeCount : maxWrite;
    const ppx = this.prevPosX;
    const ppy = this.prevPosY;
    const ppz = this.prevPosZ;
    const pqx = this.prevQx;
    const pqy = this.prevQy;
    const pqz = this.prevQz;
    const pqw = this.prevQw;
    for (let i = 0; i < count; i++) {
      const tOff = (destOffset + i) * TRANSFORM_STRIDE;
      prevTransforms[tOff] = ppx[i]!;
      prevTransforms[tOff + 1] = ppy[i]!;
      prevTransforms[tOff + 2] = ppz[i]!;
      prevTransforms[tOff + 3] = pqx[i]!;
      prevTransforms[tOff + 4] = pqy[i]!;
      prevTransforms[tOff + 5] = pqz[i]!;
      prevTransforms[tOff + 6] = pqw[i]!;
    }
    return count;
  }

  /** Writes per-die BigNum values for all active Tier 2 dice. */
  /** @hotpath */
  packValuesInto(outMantissa: Float64Array, outExp10: Float64Array, destOffset: number): number {
    if (destOffset < 0) return 0;
    const maxWrite = Math.min(outMantissa.length, outExp10.length) - destOffset;
    if (maxWrite <= 0) return 0;
    const count = this._activeCount < maxWrite ? this._activeCount : maxWrite;
    const vm = this.valueMantissa;
    const ve = this.valueExp10;
    for (let i = 0; i < count; i++) {
      const dst = destOffset + i;
      outMantissa[dst] = vm[i]!;
      outExp10[dst] = ve[i]!;
    }
    return count;
  }
}
