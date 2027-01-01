import { SeededRng } from '../engine/rng.ts';
import { FixedStepAccumulator } from '../game/core/fixedStep.ts';
import {
  clampHeroDieCap,
  HERO_DIE_CAP_MAX,
  getHeroDieCap,
  setHeroDieCap,
  FLOATS_PER_DIE,
  SPHERE_FACE_BUCKET,
  addBigNum,
  bigNumFromNumber,
  createEventRings,
  createFrameBuffers,
  mulBigNum,
  resetEventRings,
  type BigNumShape,
  type DiceEventRings,
  type DiceFeed,
  type DiceFrameTransforms,
  type DiceHandoffFrame,
  type FluidTotals,
} from './handoff.ts';

export interface StubFeedOptions {
  seed?: number;
  maxCapacity?: number;
  initialTier1?: number;
  initialTier2?: number;
  heroCap?: number;
}

const BUCKET_POOL = [4, 6, 8, 10, 12, 20] as const;

/** Crystallize event produced only by the optional stub feed. */
function writeStubCrystallize(events: DiceEventRings, radius: number, rng: SeededRng): void {
  if (events.crystallizeCount < events.capacity) {
    const idx = events.crystallizeCount++;
    events.crystallizeCounts[idx] = Math.min(180, Math.max(24, Math.round(radius * 28)));
    events.crystallizeBuckets[idx] = BUCKET_POOL[rng.intRange(0, BUCKET_POOL.length - 1)];
  }
}

/**
 * Zero-GC deterministic CPU kinematic stand-in behind the final DiceFeed contract.
 * Steps at fixed 60 Hz, maintains prevTransforms + transforms for high-Hz interpolation,
 * drives Tier 1 hero dice and Tier 2 avalanche dice (up to 150k), emits newlySettled
 * dice for the Tier 3 GPU dune target, and populates pooled event rings.
 */
export class StubDiceFeed implements DiceFeed {
  private rng: SeededRng;
  private readonly maxCapacity: number;
  private readonly frame: DiceFrameTransforms;
  private readonly events: DiceEventRings;
  private readonly fluid: FluidTotals;
  private readonly packet: DiceHandoffFrame;

  private targetTier1: number;
  private targetTier2: number;
  private activeTier1 = 0;
  private activeTier2 = 0;
  private tick = 0;
  private nextId = 1;
  private overflowRate = 0;
  private includeSpheres = false;

  // Preallocated SoA kinematic buffers (zero allocations in step()).
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly vz: Float32Array;
  private readonly ax: Float32Array;
  private readonly ay: Float32Array;
  private readonly az: Float32Array;
  private readonly settleTimer: Float32Array;

  // Preallocated scratch BigNum to avoid allocations in hot loop.
  private readonly scratchVal: BigNumShape = { mantissa: 0, exp10: 0 };

  constructor(options: StubFeedOptions = {}) {
    this.rng = new SeededRng(options.seed ?? 20270101);
    this.maxCapacity = Math.max(5000, Math.trunc(options.maxCapacity ?? 155_000));
    this.targetTier1 = Math.max(0, Math.trunc(options.initialTier1 ?? 500));
    this.targetTier2 = Math.max(0, Math.trunc(options.initialTier2 ?? 0));

    this.frame = createFrameBuffers(this.maxCapacity, 2048);
    this.events = createEventRings(512);
    this.fluid = { mass: 0, value: { mantissa: 0, exp10: 0 } };
    this.packet = {
      tick: 0,
      frame: this.frame,
      eventRings: this.events,
      events: [],
      fluid: this.fluid,
      heroCap: getHeroDieCap(),
    };

    this.vx = new Float32Array(this.maxCapacity);
    this.vy = new Float32Array(this.maxCapacity);
    this.vz = new Float32Array(this.maxCapacity);
    this.ax = new Float32Array(this.maxCapacity);
    this.ay = new Float32Array(this.maxCapacity);
    this.az = new Float32Array(this.maxCapacity);
    this.settleTimer = new Float32Array(this.maxCapacity);

    this.syncCounts(true);
    this.copyCurrToPrev();
  }

  getCurrentFrame(): DiceHandoffFrame {
    return this.packet;
  }

  private readonly driver = new FixedStepAccumulator();
  private readonly tickOnce = (dt: number): void => {
    // Keep events written by the user between ticks until the renderer reads them.
    const crystallize = this.events.crystallizeCount;
    this.step(dt);
    if (crystallize > 0 && this.events.crystallizeCount === 0) this.events.crystallizeCount = crystallize;
  };

  /** Advances only the optional headless stub feed. */
  advance(frameDtSeconds: number): DiceHandoffFrame {
    this.driver.advance(frameDtSeconds, this.tickOnce);
    this.setAlpha(this.driver.alpha);
    return this.packet;
  }

  setAlpha(alpha: number): void {
    this.frame.alpha = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
  }

  setHeroDieCap(n: number): number {
    this.packet.heroCap = setHeroDieCap(n);
    return this.packet.heroCap;
  }

  getHeroDieCap(): number {
    return getHeroDieCap();
  }

  setRenderCapLimit(limit: number): number {
    this.packet.heroCap = setHeroDieCap(Number.isFinite(limit) ? clampHeroDieCap(limit) : getHeroDieCap());
    return this.packet.heroCap;
  }

  getRenderCapLimit(): number {
    return getHeroDieCap();
  }

  getEngineAutoTuneCap(): number {
    return HERO_DIE_CAP_MAX;
  }

  getEffectiveCap(): number {
    return Math.min(this.getRenderCapLimit(), this.getEngineAutoTuneCap());
  }

  setTargetCounts(tier1Count: number, tier2Count: number): void {
    this.targetTier1 = Math.max(0, Math.min(this.maxCapacity, Math.trunc(tier1Count)));
    this.targetTier2 = Math.max(0, Math.min(this.maxCapacity - this.targetTier1, Math.trunc(tier2Count)));
  }

  setOverflowRate(dicePerSecond: number): void {
    this.overflowRate = Math.max(0, dicePerSecond);
  }

  setIncludeSpheres(enabled: boolean): void {
    this.includeSpheres = enabled;
  }

  triggerNewlySettled(count = 240): void {
    const cap = this.frame.settledFaces.length;
    const n = Math.max(1, Math.min(cap - this.frame.newlySettledCount, Math.trunc(count)));
    const st = this.frame.settledTransforms;
    const sf = this.frame.settledFaces;
    for (let i = 0; i < n; i++) {
      const idx = this.frame.newlySettledCount;
      const off = idx * FLOATS_PER_DIE;
      const angle = this.rng.nextFloat() * Math.PI * 2;
      const rad = Math.sqrt(this.rng.nextFloat()) * 16.5;
      st[off] = Math.cos(angle) * rad;
      st[off + 1] = 0.25 + (1 - rad / 18) * 1.4;
      st[off + 2] = Math.sin(angle) * rad * 0.72;
      const yaw = this.rng.nextFloat() * Math.PI * 2;
      const half = yaw * 0.5;
      st[off + 3] = 0;
      st[off + 4] = Math.sin(half);
      st[off + 5] = 0;
      st[off + 6] = Math.cos(half);
      sf[idx] = BUCKET_POOL[this.rng.intRange(0, BUCKET_POOL.length - 1)];
      this.frame.newlySettledCount = idx + 1;
    }
    this.fluid.mass += n * 0.2;
    const v = mulBigNum(bigNumFromNumber(n), { mantissa: 4.5, exp10: 3 });
    Object.assign(this.fluid.value, addBigNum(this.fluid.value, v));
  }

  triggerCarve(x: number, z: number, radius: number): void {
    if (this.events.carveCount < this.events.capacity) {
      const idx = this.events.carveCount++;
      this.events.carveCentersX[idx] = x;
      this.events.carveCentersZ[idx] = z;
      this.events.carveRadii[idx] = radius;
    }
    writeStubCrystallize(this.events, radius, this.rng);

    // Launch nearby Tier 1 dice upward out of the crater.
    const t = this.frame.transforms;
    const r2 = Math.max(1, radius * radius * 1.8);
    for (let i = 0; i < this.activeTier1; i++) {
      const off = i * FLOATS_PER_DIE;
      const dx = t[off] - x;
      const dz = t[off + 2] - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < r2) {
        const inv = 1 / Math.max(0.4, Math.sqrt(d2));
        this.vx[i] = dx * inv * (6 + this.rng.nextFloat() * 8);
        this.vy[i] = 9 + this.rng.nextFloat() * 9;
        this.vz[i] = dz * inv * (6 + this.rng.nextFloat() * 8);
        this.frame.settled[i] = 0;
        this.settleTimer[i] = 0;
      }
    }
    this.fluid.mass = Math.max(0, this.fluid.mass - radius * 12);
  }

  reset(seed = 20270101): void {
    this.rng = new SeededRng(seed);
    this.tick = 0;
    this.nextId = 1;
    this.activeTier1 = 0;
    this.activeTier2 = 0;
    this.fluid.mass = 0;
    this.fluid.value.mantissa = 0;
    this.fluid.value.exp10 = 0;
    this.frame.newlySettledCount = 0;
    resetEventRings(this.events);
    this.syncCounts(true);
    this.copyCurrToPrev();
  }

  private copyCurrToPrev(): void {
    const len = (this.activeTier1 + this.activeTier2) * FLOATS_PER_DIE;
    const prev = this.frame.prevTransforms;
    const curr = this.frame.transforms;
    for (let i = 0; i < len; i++) {
      prev[i] = curr[i];
    }
  }

  private initDie(index: number, tier: 1 | 2): void {
    const off = index * FLOATS_PER_DIE;
    const t = this.frame.transforms;
    const p = this.frame.prevTransforms;
    const angle = this.rng.nextFloat() * Math.PI * 2;
    const spread = tier === 1 ? 12 : 22;
    const r = Math.sqrt(this.rng.nextFloat()) * spread;
    const px = Math.cos(angle) * r;
    const py = tier === 1 ? 2.5 + this.rng.nextFloat() * 11 : 0.6 + this.rng.nextFloat() * 9;
    const pz = Math.sin(angle) * r * 0.8;

    const qx = this.rng.nextFloat() * 2 - 1;
    const qy = this.rng.nextFloat() * 2 - 1;
    const qz = this.rng.nextFloat() * 2 - 1;
    const qw = this.rng.nextFloat() * 2 - 1;
    const qLen = Math.hypot(qx, qy, qz, qw) || 1;
    const nqx = qx / qLen;
    const nqy = qy / qLen;
    const nqz = qz / qLen;
    const nqw = qw / qLen;

    t[off] = px; t[off + 1] = py; t[off + 2] = pz;
    t[off + 3] = nqx; t[off + 4] = nqy; t[off + 5] = nqz; t[off + 6] = nqw;
    p[off] = px; p[off + 1] = py; p[off + 2] = pz;
    p[off + 3] = nqx; p[off + 4] = nqy; p[off + 5] = nqz; p[off + 6] = nqw;

    const bucket =
      this.includeSpheres && tier === 1 && index % 40 === 0
        ? SPHERE_FACE_BUCKET
        : BUCKET_POOL[this.rng.intRange(0, BUCKET_POOL.length - 1)];
    this.frame.faceBucket[index] = bucket;
    this.frame.ids[index] = this.nextId++;
    this.frame.settled[index] = 0;

    if (bucket === SPHERE_FACE_BUCKET) {
      this.frame.resultMantissa[index] = 1 + this.rng.nextFloat() * 8.9;
      this.frame.resultExp10[index] = 6 + (index % 15);
    } else {
      const rolled = this.rng.intRange(1, bucket);
      const bn = bigNumFromNumber(rolled);
      this.frame.resultMantissa[index] = bn.mantissa;
      this.frame.resultExp10[index] = bn.exp10;
    }

    this.vx[index] = (this.rng.nextFloat() - 0.5) * (tier === 1 ? 7 : 5);
    this.vy[index] = tier === 1 ? -1 - this.rng.nextFloat() * 4 : -2 - this.rng.nextFloat() * 3;
    this.vz[index] = (this.rng.nextFloat() - 0.5) * (tier === 1 ? 7 : 5);
    this.ax[index] = (this.rng.nextFloat() - 0.5) * 6;
    this.ay[index] = (this.rng.nextFloat() - 0.5) * 6;
    this.az[index] = (this.rng.nextFloat() - 0.5) * 6;
    this.settleTimer[index] = 0;
  }

  private syncCounts(silent: boolean): void {
    const desiredT1 = Math.min(this.targetTier1, getHeroDieCap());
    const excessT1 = Math.max(0, this.targetTier1 - getHeroDieCap());
    const desiredT2 = Math.min(this.targetTier2, this.maxCapacity - desiredT1);

    if (this.activeTier1 > desiredT1) {
      const removed = this.activeTier1 - desiredT1;
      if (!silent) {
        const mass = removed * 1.1;
        const val = mulBigNum(bigNumFromNumber(removed), { mantissa: 6.4, exp10: 2 });
        this.fluid.mass += mass;
        Object.assign(this.fluid.value, addBigNum(this.fluid.value, val));

        const cap = this.events.capacity;
        const toPush = Math.min(removed, cap - this.events.mergeCount);
        for (let i = 0; i < toPush; i++) {
          const idx = this.events.mergeCount++;
          this.events.mergeIds[idx] = this.frame.ids[desiredT1 + i];
          this.events.mergeMass[idx] = 1.1;
          this.events.mergeMantissa[idx] = val.mantissa;
          this.events.mergeExp10[idx] = val.exp10;
        }
      }
      const prevT1 = this.activeTier1;
      this.activeTier1 = desiredT1;
      if (this.activeTier2 > 0 && prevT1 !== desiredT1) {
        this.activeTier2 = 0;
      }
    } else if (this.activeTier1 < desiredT1) {
      if (this.activeTier2 > 0) this.activeTier2 = 0;
      for (let i = this.activeTier1; i < desiredT1; i++) {
        this.initDie(i, 1);
        if (!silent && this.events.spawnCount < this.events.capacity) {
          const idx = this.events.spawnCount++;
          this.events.spawnIds[idx] = this.frame.ids[i];
          this.events.spawnBuckets[idx] = this.frame.faceBucket[i];
          this.events.spawnMantissa[idx] = this.frame.resultMantissa[i];
          this.events.spawnExp10[idx] = this.frame.resultExp10[i];
        }
      }
      this.activeTier1 = desiredT1;
    }

    if (excessT1 > 0 && !silent) {
      const flowMass = excessT1 * 0.04;
      const expScale = Math.min(30, Math.floor(Math.log10(Math.max(10, this.fluid.mass + excessT1)) * 2));
      this.scratchVal.mantissa = 2.5;
      this.scratchVal.exp10 = expScale;
      const flowVal = mulBigNum(bigNumFromNumber(excessT1), this.scratchVal);
      this.fluid.mass += flowMass;
      Object.assign(this.fluid.value, addBigNum(this.fluid.value, flowVal));
      if (this.tick % 4 === 0 && this.activeTier1 > 0) {
        const pick = Math.min(8, this.activeTier1, this.events.capacity - this.events.mergeCount);
        for (let k = 0; k < pick; k++) {
          const idx = this.events.mergeCount++;
          this.events.mergeIds[idx] = this.frame.ids[(this.tick * 7 + k) % this.activeTier1];
          this.events.mergeMass[idx] = flowMass / pick;
          this.events.mergeMantissa[idx] = flowVal.mantissa;
          this.events.mergeExp10[idx] = flowVal.exp10;
        }
      }
    }

    if (this.activeTier2 < desiredT2) {
      const base = this.activeTier1;
      for (let j = this.activeTier2; j < desiredT2; j++) {
        this.initDie(base + j, 2);
      }
      this.activeTier2 = desiredT2;
    } else if (this.activeTier2 > desiredT2) {
      this.activeTier2 = desiredT2;
    }
  }

  step(dtSeconds: number): DiceHandoffFrame {
    const dt = Math.min(0.05, Math.max(0.001, dtSeconds));
    this.tick += 1;
    // Reset spawn/crystallize/reshape rings; newlySettledCount, mergeCount and carveCount are cleared by the renderer upon consumption.
    this.events.spawnCount = 0;
    this.events.crystallizeCount = 0;
    this.events.reshapeCount = 0;
    this.copyCurrToPrev();
    this.syncCounts(false);

    if (this.overflowRate > 0) {
      const deltaMass = this.overflowRate * dt;
      const expBoost = Math.min(48, Math.floor(this.tick / 25) + 3);
      this.scratchVal.mantissa = 3.14;
      this.scratchVal.exp10 = expBoost;
      const deltaVal = mulBigNum(bigNumFromNumber(Math.max(1, deltaMass)), this.scratchVal);
      this.fluid.mass += deltaMass;
      Object.assign(this.fluid.value, addBigNum(this.fluid.value, deltaVal));
    }

    const t = this.frame.transforms;
    const settled = this.frame.settled;
    const st = this.frame.settledTransforms;
    const sf = this.frame.settledFaces;
    const settledCap = sf.length;
    const gravity = -22;
    const halfDt = 0.5 * dt;

    for (let i = 0; i < this.activeTier1; i++) {
      const off = i * FLOATS_PER_DIE;
      let px = t[off];
      let py = t[off + 1];
      let pz = t[off + 2];

      if (settled[i] === 1) {
        if ((i + this.tick) % 360 === 0) {
          py = 7 + (i % 7);
          this.vy[i] = -2;
          this.vx[i] = ((i % 11) - 5) * 0.9;
          this.vz[i] = ((i % 13) - 6) * 0.9;
          settled[i] = 0;
          this.settleTimer[i] = 0;
          t[off + 1] = py;
          this.frame.prevTransforms[off + 1] = py;
        }
        continue;
      }

      let vy = this.vy[i] + gravity * dt;
      let vx = this.vx[i];
      let vz = this.vz[i];

      px += vx * dt;
      py += vy * dt;
      pz += vz * dt;

      if (py < 0.5) {
        py = 0.5;
        vy = -vy * 0.42;
        vx *= 0.82;
        vz *= 0.82;
        this.ax[i] *= 0.75;
        this.ay[i] *= 0.75;
        this.az[i] *= 0.75;
        if (Math.abs(vy) < 0.6 && Math.hypot(vx, vz) < 0.5) {
          this.settleTimer[i] += dt;
          if (this.settleTimer[i] > 0.25) {
            settled[i] = 1;
            vy = 0;
            vx = 0;
            vz = 0;
            t[off + 3] = 0;
            t[off + 4] = 0;
            t[off + 5] = 0;
            t[off + 6] = 1;
            if (this.frame.newlySettledCount < settledCap) {
              const sIdx = this.frame.newlySettledCount++;
              const sOff = sIdx * FLOATS_PER_DIE;
              st[sOff] = px; st[sOff + 1] = py; st[sOff + 2] = pz;
              st[sOff + 3] = 0; st[sOff + 4] = 0; st[sOff + 5] = 0; st[sOff + 6] = 1;
              sf[sIdx] = this.frame.faceBucket[i];
            }
          }
        }
      }

      if (px > 16 || px < -16) {
        px = px > 16 ? 16 : -16;
        vx = -vx * 0.6;
      }
      if (pz > 13 || pz < -13) {
        pz = pz > 13 ? 13 : -13;
        vz = -vz * 0.6;
      }

      t[off] = px;
      t[off + 1] = py;
      t[off + 2] = pz;
      this.vx[i] = vx;
      this.vy[i] = vy;
      this.vz[i] = vz;

      if (settled[i] === 0) {
        const qx = t[off + 3];
        const qy = t[off + 4];
        const qz = t[off + 5];
        const qw = t[off + 6];
        const wx = this.ax[i] * halfDt;
        const wy = this.ay[i] * halfDt;
        const wz = this.az[i] * halfDt;
        const nx = qx + (wx * qw + wy * qz - wz * qy);
        const ny = qy + (wy * qw + wz * qx - wx * qz);
        const nz = qz + (wz * qw + wx * qy - wy * qx);
        const nw = qw - (wx * qx + wy * qy + wz * qz);
        const invLen = 1 / (Math.hypot(nx, ny, nz, nw) || 1);
        t[off + 3] = nx * invLen;
        t[off + 4] = ny * invLen;
        t[off + 5] = nz * invLen;
        t[off + 6] = nw * invLen;
      }
    }

    const t2Start = this.activeTier1;
    const t2End = t2Start + this.activeTier2;
    for (let i = t2Start; i < t2End; i++) {
      const off = i * FLOATS_PER_DIE;
      let py = t[off + 1] + this.vy[i] * dt;
      let px = t[off] + this.vx[i] * dt;
      let pz = t[off + 2] + this.vz[i] * dt;
      this.vy[i] -= 14 * dt;
      if (py < 0.35) {
        py = 0.35 + ((i * 17) % 100) * 0.04;
        const a = ((i * 2654435761) >>> 0) * (1 / 4294967296) * Math.PI * 2;
        const r = 1.5 + ((i * 31 + this.tick) % 190) * 0.1;
        px = Math.cos(a) * r;
        pz = Math.sin(a) * r * 0.78;
        this.vy[i] = 2.5 + (i % 5);
        this.vx[i] = Math.cos(a) * 1.6;
        this.vz[i] = Math.sin(a) * 1.6;
        this.frame.prevTransforms[off] = px;
        this.frame.prevTransforms[off + 1] = py;
        this.frame.prevTransforms[off + 2] = pz;
      }
      t[off] = px;
      t[off + 1] = py;
      t[off + 2] = pz;
    }

    const totalCount = this.activeTier1 + this.activeTier2;
    this.frame.count = totalCount;
    if (!this.frame.tiers) this.frame.tiers = { tier1: { offset: 0, count: 0 }, tier2: { offset: 0, count: 0 } };
    this.frame.tiers.tier1.offset = 0;
    this.frame.tiers.tier1.count = this.activeTier1;
    this.frame.tiers.tier2.offset = this.activeTier1;
    this.frame.tiers.tier2.count = this.activeTier2;
    this.packet.tick = this.tick;
    this.packet.heroCap = getHeroDieCap();
    return this.packet;
  }
}
