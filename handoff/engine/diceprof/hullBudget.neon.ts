import { COLLIDER_BALL_CUTOFF, RENDER_MESH_FACE_CUTOFF } from './colliderPolicy.ts';

/** Minimum face bucket eligible for a budgeted convex hull collider. */
export const HULL_BUDGET_FACE_MIN = COLLIDER_BALL_CUTOFF;

/** Maximum face bucket eligible for a budgeted convex hull collider. */
export const HULL_BUDGET_FACE_MAX = RENDER_MESH_FACE_CUTOFF;

/** Initial hull slot budget before runtime measurements tune it. */
export const DEFAULT_HULL_BUDGET = 200;

/** Minimum allowed hull slot budget. */
export const HULL_BUDGET_FLOOR = 0;

/** Maximum allowed hull slot budget. */
export const HULL_BUDGET_CAP = 2000;

/** Multiplicative factor applied when stepping the budget down under load. */
export const HULL_BUDGET_STEP_DOWN_FACTOR = 0.75;

/** Number of slots added when stepping the budget back up. */
export const HULL_BUDGET_STEP_UP = 25;

/** Rolling step p95 threshold (ms) above which the budget steps down. */
export const HULL_BUDGET_HIGH_WATER_MS = 14.0;

/** Rolling step p95 threshold (ms) below which the budget may step up. */
export const HULL_BUDGET_LOW_WATER_MS = 10.0;

/** Minimum ticks between consecutive budget adjustments. */
export const HULL_BUDGET_COOLDOWN_TICKS = 30;

/** Consecutive ticks below low water required before raising the budget. */
export const HULL_BUDGET_RAISE_DELAY_TICKS = 120;

/** Suggested tick cadence for re-evaluating hull slot assignments. */
export const HULL_REASSIGN_INTERVAL_TICKS = 6;

/** Distance ratio a challenger must beat to take a slot from a current holder. */
export const HULL_SWAP_MARGIN = 0.85;

/** Squared distance ratio corresponding to HULL_SWAP_MARGIN. */
const HULL_SWAP_MARGIN_SQ = HULL_SWAP_MARGIN * HULL_SWAP_MARGIN;

/** Threshold below which insertion sort outperforms heapsort on scratch index arrays. */
const INSERTION_SORT_THRESHOLD = 24;

/**
 * Returns true if dice in the given face bucket compete for budgeted hull colliders.
 * Dice below the cutoff already use hulls or primitives; spheres above the cutoff stay balls.
 */
export function isBudgetedHullBucket(faceBucket: number): boolean {
  return faceBucket >= HULL_BUDGET_FACE_MIN && faceBucket <= HULL_BUDGET_FACE_MAX;
}

/**
 * Computes the squared distance from a die position to the focus point.
 * Lower values represent higher priority for receiving a hull collider.
 */
export function hullPriority(
  x: number,
  y: number,
  z: number,
  focusX: number,
  focusY: number,
  focusZ: number,
): number {
  const dx = x - focusX;
  const dy = y - focusY;
  const dz = z - focusZ;
  return dx * dx + dy * dy + dz * dz;
}

/** Structure-of-arrays view over candidate dice for hull slot assignment. */
export interface HullCandidateView {
  readonly count: number;
  readonly faceBucket: Uint16Array;
  readonly settled: Uint8Array;
  readonly posX: Float32Array;
  readonly posY: Float32Array;
  readonly posZ: Float32Array;
  readonly throwOrder: Uint32Array;
  readonly hasHull: Uint8Array;
}

/**
 * Deterministically selects which unsettled budgeted-hull dice should receive
 * hull colliders, applying distance hysteresis to prevent slot thrashing.
 */
export class HullSlotSelector {
  private readonly capacity: number;
  private readonly priorities: Float64Array;
  private readonly holders: Int32Array;
  private readonly challengers: Int32Array;

  constructor(capacity: number) {
    const safeCapacity = Number.isFinite(capacity) && capacity > 0 ? Math.floor(capacity) : 0;
    this.capacity = safeCapacity;
    this.priorities = new Float64Array(safeCapacity);
    this.holders = new Int32Array(safeCapacity);
    this.challengers = new Int32Array(safeCapacity);
  }

  /**
   * Writes 1/0 into outWantHull[0..count) and returns the number of dice that should have a hull.
   * Performs zero heap allocations after construction.
   */
  /** @hotpath */
  select(
    view: HullCandidateView,
    budget: number,
    focusX: number,
    focusY: number,
    focusZ: number,
    outWantHull: Uint8Array,
  ): number {
    const count = view.count;
    if (count <= 0) {
      return 0;
    }
    if (count > this.capacity) {
      throw new RangeError(
        `HullSlotSelector capacity (${this.capacity}) exceeded by view.count (${count})`,
      );
    }

    for (let i = 0; i < count; i++) {
      outWantHull[i] = 0;
    }

    const limit = budget > 0 ? (budget < count ? Math.floor(budget) : count) : 0;
    if (limit <= 0) {
      return 0;
    }

    const faceBucket = view.faceBucket;
    const settled = view.settled;
    const posX = view.posX;
    const posY = view.posY;
    const posZ = view.posZ;
    const throwOrder = view.throwOrder;
    const hasHull = view.hasHull;

    const priorities = this.priorities;
    const holders = this.holders;
    const challengers = this.challengers;

    let holderCount = 0;
    let challengerCount = 0;

    // Partition eligible unsettled dice into current hull holders and challengers.
    for (let i = 0; i < count; i++) {
      if (settled[i] !== 0 || !isBudgetedHullBucket(faceBucket[i])) {
        continue;
      }
      const p = hullPriority(posX[i], posY[i], posZ[i], focusX, focusY, focusZ);
      priorities[i] = p === p ? p : Infinity;
      if (hasHull[i] !== 0) {
        holders[holderCount] = i;
        holderCount++;
      } else {
        challengers[challengerCount] = i;
        challengerCount++;
      }
    }

    if (holderCount === 0 && challengerCount === 0) {
      return 0;
    }

    this.sortIndices(holders, holderCount, throwOrder);
    this.sortIndices(challengers, challengerCount, throwOrder);

    // Keep the highest-priority current holders up to the budget.
    let keptHolders = holderCount < limit ? holderCount : limit;

    // Fill any remaining free slots with the highest-priority challengers.
    const freeSlots = limit - keptHolders;
    let selectedChallengers = challengerCount < freeSlots ? challengerCount : freeSlots;

    // Allow remaining challengers to displace the worst kept holder when strictly
    // closer than HULL_SWAP_MARGIN times the holder's distance.
    while (keptHolders > 0 && selectedChallengers < challengerCount) {
      const challengerIdx = challengers[selectedChallengers];
      const worstHolderIdx = holders[keptHolders - 1];
      if (priorities[challengerIdx] < HULL_SWAP_MARGIN_SQ * priorities[worstHolderIdx]) {
        keptHolders--;
        selectedChallengers++;
      } else {
        break;
      }
    }

    for (let i = 0; i < keptHolders; i++) {
      outWantHull[holders[i]] = 1;
    }
    for (let i = 0; i < selectedChallengers; i++) {
      outWantHull[challengers[i]] = 1;
    }

    return keptHolders + selectedChallengers;
  }

  /**
   * Returns true if die index `a` has worse (greater) sort order than die index `b`.
   * Order: priority ascending, then throwOrder ascending, then index ascending.
   */
  private isGreater(a: number, b: number, throwOrder: Uint32Array): boolean {
    const pa = this.priorities[a];
    const pb = this.priorities[b];
    if (pa !== pb) {
      return pa > pb;
    }
    const ta = throwOrder[a];
    const tb = throwOrder[b];
    if (ta !== tb) {
      return ta > tb;
    }
    return a > b;
  }

  /** Sorts indices[0..length) in-place with zero allocations. */
  private sortIndices(indices: Int32Array, length: number, throwOrder: Uint32Array): void {
    if (length <= 1) {
      return;
    }

    if (length <= INSERTION_SORT_THRESHOLD) {
      for (let i = 1; i < length; i++) {
        const key = indices[i];
        let j = i - 1;
        while (j >= 0 && this.isGreater(indices[j], key, throwOrder)) {
          indices[j + 1] = indices[j];
          j--;
        }
        indices[j + 1] = key;
      }
      return;
    }

    for (let start = (length >> 1) - 1; start >= 0; start--) {
      this.siftDown(indices, start, length, throwOrder);
    }

    for (let end = length - 1; end > 0; end--) {
      const maxIdx = indices[0];
      indices[0] = indices[end];
      indices[end] = maxIdx;
      this.siftDown(indices, 0, end, throwOrder);
    }
  }

  /** Restores the max-heap invariant for indices[root..heapSize). */
  private siftDown(
    indices: Int32Array,
    root: number,
    heapSize: number,
    throwOrder: Uint32Array,
  ): void {
    const value = indices[root];
    let idx = root;
    const half = heapSize >> 1;
    while (idx < half) {
      let child = (idx << 1) + 1;
      const right = child + 1;
      if (right < heapSize && this.isGreater(indices[right], indices[child], throwOrder)) {
        child = right;
      }
      if (!this.isGreater(indices[child], value, throwOrder)) {
        break;
      }
      indices[idx] = indices[child];
      idx = child;
    }
    indices[idx] = value;
  }
}

/** Clamps a numeric budget value to an integer within [HULL_BUDGET_FLOOR, HULL_BUDGET_CAP]. */
function clampBudget(value: number): number {
  if (!Number.isFinite(value)) {
    return HULL_BUDGET_FLOOR;
  }
  const integer = Math.floor(value);
  if (integer < HULL_BUDGET_FLOOR) {
    return HULL_BUDGET_FLOOR;
  }
  if (integer > HULL_BUDGET_CAP) {
    return HULL_BUDGET_CAP;
  }
  return integer;
}

/**
 * Dynamically adjusts the hull slot budget based on rolling physics step p95 timings,
 * with cooldown and hysteresis to avoid oscillation.
 */
export class HullBudgetTuner {
  private readonly initialBudget: number;
  private currentBudget: number;
  private isForced: boolean;
  private ticksSinceChange: number;
  private lowWaterStreak: number;

  constructor(defaultBudget: number = DEFAULT_HULL_BUDGET) {
    this.initialBudget = clampBudget(defaultBudget);
    this.currentBudget = this.initialBudget;
    this.isForced = false;
    this.ticksSinceChange = HULL_BUDGET_COOLDOWN_TICKS;
    this.lowWaterStreak = 0;
  }

  /** Current hull slot budget in dice. */
  get budget(): number {
    return this.currentBudget;
  }

  /** True while an explicit forced budget override is active. */
  get forced(): boolean {
    return this.isForced;
  }

  /** Clamped default budget that auto-tuning starts at and recovers toward. */
  get defaultBudget(): number {
    return this.initialBudget;
  }

  /**
   * Forces the budget to a clamped value in [HULL_BUDGET_FLOOR, HULL_BUDGET_CAP].
   * Pass null to clear the override and resume auto-tuning from the current value.
   */
  forceBudget(budget: number | null): number {
    if (budget === null) {
      this.isForced = false;
      this.lowWaterStreak = 0;
      this.ticksSinceChange = HULL_BUDGET_COOLDOWN_TICKS;
      return this.currentBudget;
    }

    this.isForced = true;
    this.currentBudget = clampBudget(budget);
    this.lowWaterStreak = 0;
    this.ticksSinceChange = HULL_BUDGET_COOLDOWN_TICKS;
    return this.currentBudget;
  }

  /**
   * Feeds the rolling worker step p95 (ms) once per tick and returns the current budget.
   * Does nothing while forced or when given a non-finite or negative measurement.
   * Performs zero heap allocations.
   */
  /** @hotpath */
  recordStepP95(p95Ms: number): number {
    if (this.isForced) {
      return this.currentBudget;
    }
    if (!Number.isFinite(p95Ms) || p95Ms < 0) {
      return this.currentBudget;
    }

    if (this.ticksSinceChange < HULL_BUDGET_COOLDOWN_TICKS) {
      this.ticksSinceChange++;
    }

    if (p95Ms > HULL_BUDGET_HIGH_WATER_MS) {
      this.lowWaterStreak = 0;
      if (
        this.ticksSinceChange >= HULL_BUDGET_COOLDOWN_TICKS &&
        this.currentBudget > HULL_BUDGET_FLOOR
      ) {
        let next = Math.floor(this.currentBudget * HULL_BUDGET_STEP_DOWN_FACTOR);
        if (next < HULL_BUDGET_FLOOR) {
          next = HULL_BUDGET_FLOOR;
        }
        if (next === this.currentBudget) {
          next = this.currentBudget - 1;
        }
        if (next < HULL_BUDGET_FLOOR) {
          next = HULL_BUDGET_FLOOR;
        }
        if (next !== this.currentBudget) {
          this.currentBudget = next;
          this.ticksSinceChange = 0;
        }
      }
      return this.currentBudget;
    }

    if (p95Ms < HULL_BUDGET_LOW_WATER_MS) {
      this.lowWaterStreak++;
      const target = this.initialBudget < HULL_BUDGET_CAP ? this.initialBudget : HULL_BUDGET_CAP;
      if (
        this.lowWaterStreak >= HULL_BUDGET_RAISE_DELAY_TICKS &&
        this.ticksSinceChange >= HULL_BUDGET_COOLDOWN_TICKS &&
        this.currentBudget < target
      ) {
        const raised = this.currentBudget + HULL_BUDGET_STEP_UP;
        this.currentBudget = raised < target ? raised : target;
        this.ticksSinceChange = 0;
        this.lowWaterStreak = 0;
      }
      return this.currentBudget;
    }

    // Measurement is at or above low water and not above high water.
    this.lowWaterStreak = 0;
    return this.currentBudget;
  }

  /** Resets the tuner to its default budget and clears forced overrides and timers. */
  reset(): void {
    this.currentBudget = this.initialBudget;
    this.isForced = false;
    this.ticksSinceChange = HULL_BUDGET_COOLDOWN_TICKS;
    this.lowWaterStreak = 0;
  }
}
