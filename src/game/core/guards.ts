/**
 * ENG-G1: Sword guard definitions, alignment-band forge resolution (floors 4 & 7),
 * and effect parameters read from live content entries.
 *
 * Pure leaf module (no circular imports with fightResolver or runProgression).
 */
import { z } from 'zod';

export const GuardIdSchema = z.enum([
  'guard_plain',
  'guard_chapel_cross',
  'guard_coiled_serpents',
  'guard_nightbird_wings',
]);
export type GuardId = z.infer<typeof GuardIdSchema>;

export const OrnateGuardIdSchema = z.enum([
  'guard_chapel_cross',
  'guard_coiled_serpents',
  'guard_nightbird_wings',
]);
export type OrnateGuardId = z.infer<typeof OrnateGuardIdSchema>;

export const GuardAlignmentBandSchema = z.enum(['vow', 'mixed', 'devour']);
export type GuardAlignmentBand = z.infer<typeof GuardAlignmentBandSchema>;

export const GuardConfigSchema = z.strictObject({
  id: GuardIdSchema,
  name: z.string().min(1),
  parrySteelReduction: z.number().int().min(0),
  bladeHeatMultiplier: z.number().int().min(1).max(2),
  floorModeCandidates: z.number().int().min(1).max(12),
});
export type GuardConfig = z.infer<typeof GuardConfigSchema>;

export const GuardForgeRuleSchema = z.strictObject({
  id: z.string().min(1),
  floor: z.number().int().min(1),
  vowAlignmentMin: z.number().int().min(1).max(10),
  devourAlignmentMax: z.number().int().min(-10).max(-1),
  vowGuardId: OrnateGuardIdSchema,
  mixedGuardId: OrnateGuardIdSchema,
  devourGuardId: OrnateGuardIdSchema,
  allowOrnateFlip: z.boolean(),
  steelRepair: z.literal(0),
});
export type GuardForgeRule = z.infer<typeof GuardForgeRuleSchema>;

export interface GuardContentEntryLike {
  id: string;
  name?: string;
  stats?: Readonly<Record<string, number>>;
  refs?: readonly string[];
}

export const DEFAULT_GUARDS: Readonly<Record<GuardId, GuardConfig>> = {
  guard_plain: {
    id: 'guard_plain',
    name: 'Plain Guard',
    parrySteelReduction: 0,
    bladeHeatMultiplier: 1,
    floorModeCandidates: 3,
  },
  guard_chapel_cross: {
    id: 'guard_chapel_cross',
    name: 'Chapel Cross Guard',
    parrySteelReduction: 1,
    bladeHeatMultiplier: 1,
    floorModeCandidates: 3,
  },
  guard_coiled_serpents: {
    id: 'guard_coiled_serpents',
    name: 'Coiled Serpents Guard',
    parrySteelReduction: 0,
    bladeHeatMultiplier: 2,
    floorModeCandidates: 3,
  },
  guard_nightbird_wings: {
    id: 'guard_nightbird_wings',
    name: 'Night-bird Wings Guard',
    parrySteelReduction: 0,
    bladeHeatMultiplier: 1,
    floorModeCandidates: 4,
  },
};

export const DEFAULT_GUARD_FORGES: Readonly<Record<number, GuardForgeRule>> = {
  4: {
    id: 'forge_floor_4',
    floor: 4,
    vowAlignmentMin: 3,
    devourAlignmentMax: -3,
    vowGuardId: 'guard_chapel_cross',
    mixedGuardId: 'guard_nightbird_wings',
    devourGuardId: 'guard_coiled_serpents',
    allowOrnateFlip: false,
    steelRepair: 0,
  },
  7: {
    id: 'forge_floor_7',
    floor: 7,
    vowAlignmentMin: 4,
    devourAlignmentMax: -4,
    vowGuardId: 'guard_chapel_cross',
    mixedGuardId: 'guard_nightbird_wings',
    devourGuardId: 'guard_coiled_serpents',
    allowOrnateFlip: true,
    steelRepair: 0,
  },
};

function clampIntAlignment(alignment: number): number {
  if (!Number.isFinite(alignment)) return 0;
  return Math.max(-10, Math.min(10, Math.trunc(alignment)));
}

/**
 * Reads guard parameters from live content entries, falling back to locked defaults.
 * Both `parry_steel_reduction` and `steel_relief` refer to the same single reduction (SLICE.md §9.2).
 */
export function getGuardConfig(
  guardId: GuardId,
  entriesById?: Readonly<Record<string, GuardContentEntryLike>>,
): GuardConfig {
  const validId = GuardIdSchema.parse(guardId);
  const base = DEFAULT_GUARDS[validId];
  const entry = entriesById?.[validId];
  if (!entry) return { ...base };

  const stats = entry.stats ?? {};
  const reductionRaw = stats['parry_steel_reduction'] ?? stats['steel_relief'];
  const heatRaw = stats['blade_heat_multiplier'];
  const candidatesRaw = stats['floor_mode_candidates'];

  return GuardConfigSchema.parse({
    id: validId,
    name: entry.name && entry.name.length > 0 ? entry.name : base.name,
    parrySteelReduction:
      typeof reductionRaw === 'number' && Number.isFinite(reductionRaw) && reductionRaw >= 0
        ? Math.trunc(reductionRaw)
        : base.parrySteelReduction,
    bladeHeatMultiplier:
      typeof heatRaw === 'number' && Number.isFinite(heatRaw) && heatRaw >= 1
        ? Math.min(2, Math.trunc(heatRaw))
        : base.bladeHeatMultiplier,
    floorModeCandidates:
      typeof candidatesRaw === 'number' && Number.isFinite(candidatesRaw) && candidatesRaw >= 1
        ? Math.trunc(candidatesRaw)
        : base.floorModeCandidates,
  });
}

/**
 * Returns the deterministic guard forge rule for a floor (floors 4 and 7),
 * or null if no forge occurs at the start of that floor.
 */
export function getGuardForgeRule(
  floor: number,
  entriesById?: Readonly<Record<string, GuardContentEntryLike>>,
): GuardForgeRule | null {
  const f = Math.trunc(floor);
  const base = DEFAULT_GUARD_FORGES[f];
  if (!base) return null;

  const entry = entriesById?.[base.id];
  if (!entry) return { ...base };

  const stats = entry.stats ?? {};
  const refs = entry.refs ?? [];
  const vowParsed = OrnateGuardIdSchema.safeParse(refs[0]);
  const mixedParsed = OrnateGuardIdSchema.safeParse(refs[1]);
  const devourParsed = OrnateGuardIdSchema.safeParse(refs[2]);

  return GuardForgeRuleSchema.parse({
    id: entry.id,
    floor: typeof stats['floor'] === 'number' ? Math.trunc(stats['floor']) : base.floor,
    vowAlignmentMin:
      typeof stats['vow_alignment_min'] === 'number'
        ? Math.trunc(stats['vow_alignment_min'])
        : base.vowAlignmentMin,
    devourAlignmentMax:
      typeof stats['devour_alignment_max'] === 'number'
        ? Math.trunc(stats['devour_alignment_max'])
        : base.devourAlignmentMax,
    vowGuardId: vowParsed.success ? vowParsed.data : base.vowGuardId,
    mixedGuardId: mixedParsed.success ? mixedParsed.data : base.mixedGuardId,
    devourGuardId: devourParsed.success ? devourParsed.data : base.devourGuardId,
    allowOrnateFlip:
      typeof stats['allow_ornate_flip'] === 'number'
        ? stats['allow_ornate_flip'] !== 0
        : base.allowOrnateFlip,
    steelRepair: 0,
  });
}

export interface GuardForgeResult {
  forged: boolean;
  floor: number;
  previousGuard: GuardId;
  nextGuard: GuardId;
  band: GuardAlignmentBand | null;
  steelRepair: 0;
}

/**
 * Resolves the deterministic guard forge event at the start of `floor` (SLICE.md §9.1 & §9.2):
 * - Floors 4 and 7 forge Pip's guard from alignment into one of the three ornate guards.
 * - Never chooses `guard_plain` and never repairs steel.
 * - Other floors leave `currentGuard` untouched (`forged: false`).
 */
export function resolveGuardForge(input: {
  floor: number;
  alignment: number;
  currentGuard: GuardId;
  entriesById?: Readonly<Record<string, GuardContentEntryLike>>;
}): GuardForgeResult {
  const previousGuard = GuardIdSchema.parse(input.currentGuard);
  const floor = Math.max(1, Math.trunc(input.floor));
  const rule = getGuardForgeRule(floor, input.entriesById);

  if (!rule) {
    return {
      forged: false,
      floor,
      previousGuard,
      nextGuard: previousGuard,
      band: null,
      steelRepair: 0,
    };
  }

  const alignment = clampIntAlignment(input.alignment);
  let band: GuardAlignmentBand;
  let nextGuard: OrnateGuardId;

  if (alignment >= rule.vowAlignmentMin) {
    band = 'vow';
    nextGuard = rule.vowGuardId;
  } else if (alignment <= rule.devourAlignmentMax) {
    band = 'devour';
    nextGuard = rule.devourGuardId;
  } else {
    band = 'mixed';
    nextGuard = rule.mixedGuardId;
  }

  return {
    forged: true,
    floor,
    previousGuard,
    nextGuard,
    band,
    steelRepair: 0,
  };
}
