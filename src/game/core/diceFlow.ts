import { z } from 'zod';
import { BIG_ZERO, BigNumSchema, addBigNum, fromNumber, type BigNum } from './bigNum.ts';
import { DieTypeSchema, type DieType } from './diceRoll.ts';

export const HERO_DIE_CAP_MIN = 100;
export const HERO_DIE_CAP_MAX = 3000;
export const HERO_DIE_CAP_DEFAULT = 2000;

let currentHeroDieCap = HERO_DIE_CAP_DEFAULT;

/** Clamps and updates the global hero-die physical cap (100..3000, default 2000). */
export function setHeroDieCap(n: number): number {
  if (!Number.isFinite(n)) return currentHeroDieCap;
  const clamped = Math.max(HERO_DIE_CAP_MIN, Math.min(HERO_DIE_CAP_MAX, Math.round(n)));
  currentHeroDieCap = clamped;
  return currentHeroDieCap;
}

/** Returns the active hero-die physical cap. */
export function getHeroDieCap(): number {
  return currentHeroDieCap;
}

export const SpawnEventSchema = z.strictObject({
  kind: z.literal('spawn'),
  id: z.number().int().nonnegative(),
  type: DieTypeSchema,
  value: BigNumSchema,
});

export const MergeEventSchema = z.strictObject({
  kind: z.literal('merge'),
  ids: z.array(z.number().int().nonnegative()),
  into: z.literal('fluid'),
  mass: z.number().nonnegative().finite(),
  value: BigNumSchema,
});

export const CrystallizeEventSchema = z.strictObject({
  kind: z.literal('crystallize'),
  count: z.number().int().positive(),
  type: DieTypeSchema,
});

export const BakeEventSchema = z.strictObject({
  kind: z.literal('bake'),
  ids: z.array(z.number().int().nonnegative()),
  type: DieTypeSchema,
  transforms: z.array(z.number().finite()).optional(),
});

export const CarveEventSchema = z.strictObject({
  kind: z.literal('carve'),
  center: z.tuple([z.number().finite(), z.number().finite()]),
  radius: z.number().positive().finite(),
});

export const DiceFlowEventSchema = z.discriminatedUnion('kind', [
  SpawnEventSchema,
  MergeEventSchema,
  CrystallizeEventSchema,
  BakeEventSchema,
  CarveEventSchema,
]);

export const FluidTotalsSchema = z.strictObject({
  mass: z.number().nonnegative().finite(),
  value: BigNumSchema,
});

export const HeroDieBudgetConfigSchema = z.strictObject({
  targetStepMs: z.number().positive().default(6.0),
  highWaterMs: z.number().positive().default(8.0),
  lowWaterMs: z.number().positive().default(4.0),
  stepDownFactor: z.number().min(0.5).max(0.99).default(0.85),
  stepUpAmount: z.number().int().min(10).max(500).default(100),
  emaAlpha: z.number().min(0.01).max(1).default(0.2),
  cooldownFrames: z.number().int().min(1).max(300).default(20),
});

export type SpawnEvent = z.infer<typeof SpawnEventSchema>;
export type MergeEvent = z.infer<typeof MergeEventSchema>;
export type CrystallizeEvent = z.infer<typeof CrystallizeEventSchema>;
export type BakeEvent = z.infer<typeof BakeEventSchema>;
export type CarveEvent = z.infer<typeof CarveEventSchema>;
export type DiceFlowEvent = z.infer<typeof DiceFlowEventSchema>;
export type FluidTotals = z.infer<typeof FluidTotalsSchema>;
export type HeroDieBudgetConfig = z.infer<typeof HeroDieBudgetConfigSchema>;

export interface TrackedPhysicalDie {
  id: number;
  type: DieType;
  value: BigNum;
  mass: number;
  settled: boolean;
}

export interface IncomingDieRequest {
  id: number;
  type: DieType;
  value: BigNum;
  mass?: number;
}

export interface FrameBudgetPlan {
  spawnPhysical: IncomingDieRequest[];
  removeIds: number[];
  events: DiceFlowEvent[];
  fluidTotals: FluidTotals;
  heroDieCap: number;
}

/**
 * Pure-core manager for the hero-die physical cap, auto-tuning from measured step time,
 * and routing excess dice into fluid merge events.
 */
export class HeroDieBudget {
  readonly config: HeroDieBudgetConfig;
  private emaStepMs = 0;
  private framesSinceAdjust = 0;
  private fluidMass = 0;
  private fluidValue: BigNum = BIG_ZERO;

  constructor(config?: Partial<HeroDieBudgetConfig>) {
    this.config = HeroDieBudgetConfigSchema.parse(config ?? {});
  }

  getFluidMass(): number {
    return this.fluidMass;
  }

  getFluidValue(): BigNum {
    return this.fluidValue;
  }

  addFluidOverflow(mass: number, value: BigNum): void {
    this.fluidMass += Math.max(0, mass);
    this.fluidValue = addBigNum(this.fluidValue, value);
  }

  getFluidTotals(): FluidTotals {
    return { mass: this.fluidMass, value: this.fluidValue };
  }

  resetCooldown(): void {
    this.framesSinceAdjust = 0;
  }

  resetFluidTotals(): void {
    this.fluidMass = 0;
    this.fluidValue = BIG_ZERO;
  }

  /**
   * Feeds a measured physics step duration (ms) into the auto-tuner.
   * Returns the updated hero-die cap (clamped to 100..3000).
   */
  recordStepTime(stepMs: number, activeBodyCount: number): number {
    if (!Number.isFinite(stepMs) || stepMs < 0) return getHeroDieCap();
    this.emaStepMs = this.emaStepMs === 0
      ? stepMs
      : this.emaStepMs * (1 - this.config.emaAlpha) + stepMs * this.config.emaAlpha;
    this.framesSinceAdjust += 1;

    if (this.framesSinceAdjust < this.config.cooldownFrames) {
      return getHeroDieCap();
    }

    const cap = getHeroDieCap();
    if (this.emaStepMs > this.config.highWaterMs && cap > HERO_DIE_CAP_MIN) {
      this.framesSinceAdjust = 0;
      return setHeroDieCap(Math.floor(cap * this.config.stepDownFactor));
    }
    if (this.emaStepMs < this.config.lowWaterMs && activeBodyCount >= cap * 0.9 && cap < HERO_DIE_CAP_MAX) {
      this.framesSinceAdjust = 0;
      return setHeroDieCap(cap + this.config.stepUpAmount);
    }
    return cap;
  }

  /**
   * Plans one frame of spawns and excess merges against the active hero-die cap.
   * Guarantees active.length - removeIds.length + spawnPhysical.length <= cap.
   */
  planFrame(
    active: readonly TrackedPhysicalDie[],
    incoming: readonly IncomingDieRequest[],
    capOverride?: number,
  ): FrameBudgetPlan {
    const cap = capOverride !== undefined
      ? Math.max(HERO_DIE_CAP_MIN, Math.min(HERO_DIE_CAP_MAX, Math.round(capOverride)))
      : getHeroDieCap();

    const events: DiceFlowEvent[] = [];
    const removeIds: number[] = [];
    const spawnPhysical: IncomingDieRequest[] = [];

    // 1. If active bodies already exceed cap (e.g. cap was lowered), merge excess on this frame.
    let activeCount = active.length;
    if (activeCount > cap) {
      const excess = activeCount - cap;
      // Prefer merging settled dice first, then oldest active dice.
      const candidates = [
        ...active.filter((d) => d.settled),
        ...active.filter((d) => !d.settled),
      ];
      const toMerge = candidates.slice(0, excess);
      let mergedMass = 0;
      let mergedValue: BigNum = BIG_ZERO;
      const mergedIds: number[] = [];
      for (const die of toMerge) {
        mergedIds.push(die.id);
        removeIds.push(die.id);
        mergedMass += Math.max(0, die.mass);
        mergedValue = addBigNum(mergedValue, die.value);
      }
      if (mergedIds.length > 0) {
        this.fluidMass += mergedMass;
        this.fluidValue = addBigNum(this.fluidValue, mergedValue);
        events.push({
          kind: 'merge',
          ids: mergedIds,
          into: 'fluid',
          mass: mergedMass,
          value: mergedValue,
        });
        activeCount -= mergedIds.length;
      }
    }

    // 2. Admit incoming dice up to cap; overflow goes straight into the fluid layer.
    const available = Math.max(0, cap - activeCount);
    const overflowIds: number[] = [];
    let overflowMass = 0;
    let overflowValue: BigNum = BIG_ZERO;

    for (let i = 0; i < incoming.length; i++) {
      const req = incoming[i];
      if (spawnPhysical.length < available) {
        spawnPhysical.push(req);
        events.push({
          kind: 'spawn',
          id: req.id,
          type: req.type,
          value: req.value,
        });
      } else {
        overflowIds.push(req.id);
        overflowMass += Math.max(0, req.mass ?? 1);
        overflowValue = addBigNum(overflowValue, req.value);
      }
    }

    if (overflowIds.length > 0) {
      this.fluidMass += overflowMass;
      this.fluidValue = addBigNum(this.fluidValue, overflowValue);
      events.push({
        kind: 'merge',
        ids: overflowIds,
        into: 'fluid',
        mass: overflowMass,
        value: overflowValue,
      });
    }

    return {
      spawnPhysical,
      removeIds,
      events,
      fluidTotals: this.getFluidTotals(),
      heroDieCap: cap,
    };
  }

  /** Creates a crystallize event when fluid condenses back into physical dice. */
  crystallize(type: DieType, count: number): CrystallizeEvent | null {
    const n = Math.trunc(count);
    if (n <= 0) return null;
    return { kind: 'crystallize', count: n, type };
  }
}

/** Helper to turn a die face count into a default physical mass. */
export function defaultDieMass(type: DieType): number {
  switch (type) {
    case 'd4': return 0.7;
    case 'd6': return 1.0;
    case 'd8': return 0.9;
    case 'd10': return 1.0;
    case 'd12': return 1.2;
    case 'd20': return 1.35;
  }
}

/** Helper to convert a rolled face number into a BigNum value. */
export function faceToValue(face: number): BigNum {
  return fromNumber(face);
}
