import { GEOMETRY_FACE_CUTOFF, SPHERE_FACE_BUCKET } from './handoff.ts';

/** Maximum number of live polyhedral geometry buckets. Extra face counts use the sphere path. */
export const MAX_LIVE_POLY_BUCKETS = 32;

export const SPHERE_RENDER_BUCKET = SPHERE_FACE_BUCKET;

/**
 * Assigns face counts to render buckets.
 *
 * - N above the geometry cutoff, and the sphere bucket itself, always use the sphere path.
 * - Each distinct N from 2 to 100 gets its own bucket until MAX_LIVE_POLY_BUCKETS are live.
 * - When the cap is reached, an unused bucket may be reused (least recently used).
 * - If every live bucket is still visible, the new N is merged into the sphere path.
 *
 * Assignment is deterministic for a given sequence of requests and visibility.
 */
export class BucketManager {
  readonly maxLivePolyBuckets: number;
  private readonly slotByFace = new Int16Array(65536).fill(-1);
  private readonly faceBySlot: number[] = [];
  private readonly lastUsed: number[] = [];
  private readonly visible: Uint8Array;
  private clock = 0;
  private livePoly = 0;
  private sphereSlot = -1;

  constructor(maxLivePolyBuckets = MAX_LIVE_POLY_BUCKETS) {
    this.maxLivePolyBuckets = Math.max(1, Math.trunc(maxLivePolyBuckets));
    this.visible = new Uint8Array(this.maxLivePolyBuckets + 1);
  }

  get livePolyBuckets(): number {
    return this.livePoly;
  }

  get slotCount(): number {
    return this.faceBySlot.length;
  }

  /** Marks which slots currently have instances. Call before assigning a new frame. */
  setVisibleSlots(visibleSlots: ArrayLike<number>): void {
    this.visible.fill(0);
    const n = Math.min(visibleSlots.length, this.visible.length);
    for (let i = 0; i < n; i++) this.visible[i] = visibleSlots[i] ? 1 : 0;
  }

  /**
   * Returns the render slot for a face bucket, creating or reusing a slot when needed.
   * The returned slot is stable until that bucket is reused.
   */
  assign(faceBucket: number): number {
    this.clock += 1;
    if (this.usesSphere(faceBucket)) return this.ensureSphere();

    const existing = this.slotByFace[faceBucket];
    if (existing >= 0) {
      this.lastUsed[existing] = this.clock;
      return existing;
    }

    if (this.livePoly < this.maxLivePolyBuckets) {
      const slot = this.faceBySlot.length;
      this.faceBySlot.push(faceBucket);
      this.lastUsed.push(this.clock);
      this.slotByFace[faceBucket] = slot;
      this.livePoly += 1;
      return slot;
    }

    const reuse = this.findReusableSlot();
    if (reuse >= 0) {
      const oldFace = this.faceBySlot[reuse];
      if (oldFace >= 0 && oldFace < this.slotByFace.length) this.slotByFace[oldFace] = -1;
      this.faceBySlot[reuse] = faceBucket;
      this.lastUsed[reuse] = this.clock;
      this.slotByFace[faceBucket] = reuse;
      return reuse;
    }

    // Remember the merge so the same N stays on the sphere path.
    const sphere = this.ensureSphere();
    this.slotByFace[faceBucket] = sphere;
    return sphere;
  }

  slotFace(slot: number): number {
    return this.faceBySlot[slot] ?? SPHERE_RENDER_BUCKET;
  }

  isSphereSlot(slot: number): boolean {
    return slot === this.sphereSlot;
  }

  reset(): void {
    this.slotByFace.fill(-1);
    this.faceBySlot.length = 0;
    this.lastUsed.length = 0;
    this.visible.fill(0);
    this.clock = 0;
    this.livePoly = 0;
    this.sphereSlot = -1;
  }

  private usesSphere(faceBucket: number): boolean {
    return faceBucket === SPHERE_FACE_BUCKET || faceBucket < 2 || faceBucket > GEOMETRY_FACE_CUTOFF;
  }

  private ensureSphere(): number {
    if (this.sphereSlot >= 0) return this.sphereSlot;
    const slot = this.faceBySlot.length;
    this.faceBySlot.push(SPHERE_RENDER_BUCKET);
    this.lastUsed.push(this.clock);
    this.sphereSlot = slot;
    this.slotByFace[SPHERE_FACE_BUCKET] = slot;
    return slot;
  }

  private findReusableSlot(): number {
    let best = -1;
    let bestUsed = Infinity;
    for (let slot = 0; slot < this.faceBySlot.length; slot++) {
      if (slot === this.sphereSlot) continue;
      if (this.visible[slot]) continue;
      const used = this.lastUsed[slot];
      if (used < bestUsed) {
        bestUsed = used;
        best = slot;
      }
    }
    return best;
  }
}

export const RESHAPE_MORPH_SECONDS = 0.3;
export const RESHAPE_GLINT_SECONDS = 0.18;

export interface MorphSample {
  /** 0 = source mesh, 1 = sphere. */
  sphereBlend: number;
  /** True once the die should be drawn with the destination bucket. */
  useDestination: boolean;
  glint: number;
  done: boolean;
}

/** Morph timing for a reshape. Age is seconds since the reshape event. */
export function sampleReshapeMorph(ageSeconds: number, duration = RESHAPE_MORPH_SECONDS): MorphSample {
  const durationSafe = duration > 0 ? duration : RESHAPE_MORPH_SECONDS;
  const age = Number.isFinite(ageSeconds) ? Math.max(0, ageSeconds) : 0;
  const half = durationSafe * 0.5;
  if (age >= durationSafe + RESHAPE_GLINT_SECONDS) {
    return { sphereBlend: 0, useDestination: true, glint: 0, done: true };
  }
  if (age >= durationSafe) {
    const g = 1 - (age - durationSafe) / RESHAPE_GLINT_SECONDS;
    return { sphereBlend: 0, useDestination: true, glint: Math.max(0, g), done: false };
  }
  if (age < half) {
    return { sphereBlend: age / half, useDestination: false, glint: 0, done: false };
  }
  return { sphereBlend: (durationSafe - age) / half, useDestination: true, glint: 0, done: false };
}
