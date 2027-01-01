import { z } from 'zod';
import { ContentIdSchema } from './ids.ts';

const NonnegativeSafeIntSchema = z.int().nonnegative();
const PositiveSafeIntSchema = z.int().positive();
const NonzeroSafeIntSchema = z.int().refine((value) => value !== 0, 'Must not be zero');

export const EnemyTargetSchema = z.enum(['host', 'steel']);
export type EnemyTarget = z.output<typeof EnemyTargetSchema>;

export const EnemyIntentSchema = z.strictObject({
  name: z.string().min(1).max(80),
  amount: NonnegativeSafeIntSchema,
  telegraph: z.string().min(1).max(64).optional(),
  warning: z.string().min(1).max(80).optional(),
});
export type EnemyIntent = z.output<typeof EnemyIntentSchema>;

// The enemy repeats intents in order; turn 1 uses the first intent.
export const EnemyFightSchema = z.strictObject({
  hp: PositiveSafeIntSchema,
  intents: z.array(EnemyIntentSchema).min(1).max(20),
});
export type EnemyFight = z.output<typeof EnemyFightSchema>;

export const EnemyRoomVariantSchema = z.strictObject({
  ...EnemyFightSchema.shape,
  room: ContentIdSchema,
});
export type EnemyRoomVariant = z.output<typeof EnemyRoomVariantSchema>;

// target 'host' hits the host and can be parried; 'steel' damages the sword and cannot be parried.
export const EnemySchema = z
  .strictObject({
    ...EnemyFightSchema.shape,
    target: EnemyTargetSchema,
    roomVariants: z.array(EnemyRoomVariantSchema).min(1).max(100).optional(),
  })
  .superRefine((enemy, ctx) => {
    const seen = new Set<string>();
    for (const [index, variant] of (enemy.roomVariants ?? []).entries()) {
      if (seen.has(variant.room)) {
        ctx.addIssue({
          code: 'custom',
          path: ['roomVariants', index, 'room'],
          message: 'Duplicate room variant id: ' + variant.room,
        });
      }
      seen.add(variant.room);
    }
  });
export type Enemy = z.output<typeof EnemySchema>;

export function getEnemyFight(enemy: Enemy, roomId?: string): EnemyFight {
  if (roomId !== undefined && enemy.roomVariants !== undefined) {
    const variant = enemy.roomVariants.find((entry) => entry.room === roomId);
    if (variant !== undefined) {
      return {
        hp: variant.hp,
        intents: variant.intents,
      };
    }
  }
  return {
    hp: enemy.hp,
    intents: enemy.intents,
  };
}

export const HostClassIdSchema = z.enum(['warrior', 'thief', 'ranger', 'sorceress']);
export type HostClassId = z.output<typeof HostClassIdSchema>;

export const HostClassSchema = z.strictObject({
  class: HostClassIdSchema,
  hp: PositiveSafeIntSchema,
  ego: NonnegativeSafeIntSchema,
  mapDrive: NonnegativeSafeIntSchema,
  shrineDriveWeight: PositiveSafeIntSchema.optional(),
  startLevel: z.int().min(1).max(20).default(1),
  startXp: NonnegativeSafeIntSchema.default(0),
  parryStyle: ContentIdSchema,
  trayBonus: ContentIdSchema,
  passive: ContentIdSchema,
});
export type HostClass = z.output<typeof HostClassSchema>;

export function getHostShrineDriveWeight(hostClass: Pick<HostClass, 'class' | 'shrineDriveWeight'>): number {
  if (hostClass.shrineDriveWeight !== undefined) return hostClass.shrineDriveWeight;
  return hostClass.class === 'sorceress' ? 3 : 1;
}

export const HostModifierSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('none'),
  }),
  z.strictObject({
    kind: z.literal('host_hp'),
    amount: NonzeroSafeIntSchema,
  }),
  z.strictObject({
    kind: z.literal('attack_die_bonus'),
    amount: PositiveSafeIntSchema,
  }),
  z.strictObject({
    kind: z.literal('parry_die_bonus'),
    amount: PositiveSafeIntSchema,
  }),
  z.strictObject({
    kind: z.literal('attack_total_bonus'),
    amount: PositiveSafeIntSchema,
  }),
  z.strictObject({
    kind: z.literal('reroll_dice'),
    amount: PositiveSafeIntSchema,
  }),
  z.strictObject({
    kind: z.literal('parry_bonus_if_any'),
    amount: PositiveSafeIntSchema,
  }),
  z.strictObject({
    kind: z.literal('steel_relief'),
    amount: PositiveSafeIntSchema,
  }),
  z.strictObject({
    kind: z.literal('overflow_bonus'),
    amount: PositiveSafeIntSchema,
  }),
  z.strictObject({
    kind: z.literal('absorbed_bonus'),
    amount: PositiveSafeIntSchema,
  }),
  z.strictObject({
    kind: z.literal('steel_repair_after_win'),
    amount: PositiveSafeIntSchema,
  }),
  z.strictObject({
    kind: z.literal('kill_bonus_dice'),
    amount: PositiveSafeIntSchema,
  }),
  z.strictObject({
    kind: z.literal('full_parry_bonus_dice'),
    amount: PositiveSafeIntSchema,
  }),
  z.strictObject({
    kind: z.literal('full_parry_steel_percent'),
    percent: z.int().min(0).max(100),
  }),
]);
export type HostModifier = z.output<typeof HostModifierSchema>;

export const HostPartSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('trait'),
    trait: z.enum(['boon', 'flaw']),
    modifier: HostModifierSchema,
  }),
  z.strictObject({
    kind: z.literal('parry'),
    style: z.enum(['brace', 'slip', 'deflect', 'ward']),
    modifier: HostModifierSchema,
  }),
  z.strictObject({
    kind: z.literal('tray_bonus'),
    modifier: HostModifierSchema,
  }),
  z.strictObject({
    kind: z.literal('class_passive'),
    modifier: HostModifierSchema,
  }),
]);
export type HostPart = z.output<typeof HostPartSchema>;

export const ShrineCostSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('none'),
  }),
  z.strictObject({
    kind: z.literal('dice_percent'),
    percent: z.int().min(1).max(99),
    minDice: z.int().min(1).default(1),
    keepMinDice: z.int().min(1).default(1),
  }),
  z.strictObject({
    kind: z.literal('host_hp_percent'),
    percent: z.int().min(1).max(99),
    minHp: z.int().min(1).default(1),
  }),
  z.strictObject({
    kind: z.literal('steel_flat'),
    amount: PositiveSafeIntSchema,
    minSteelLeft: z.int().min(1).default(1),
  }),
  z.strictObject({
    kind: z.literal('lose_host'),
    mode: z.enum(['release', 'sacrifice']),
    deathNotches: NonnegativeSafeIntSchema.default(0),
    ghostTraitTierBonus: NonnegativeSafeIntSchema.default(1),
    ghostTraitMaxTier: z.int().min(1).max(5).default(5),
    enterFloorMode: z.literal(true).default(true),
  }),
  z.strictObject({
    kind: z.literal('rune_count'),
    count: PositiveSafeIntSchema.default(1),
  }),
  z.strictObject({
    kind: z.literal('willpower_flat'),
    amount: PositiveSafeIntSchema.default(1),
  }),
  z.strictObject({
    kind: z.literal('ego_flat'),
    amount: PositiveSafeIntSchema.default(1),
  }),
]);
export type ShrineCost = z.output<typeof ShrineCostSchema>;

export const ShrineEffectSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('heal_host_full'),
  }),
  z.strictObject({
    kind: z.literal('multiply_dice_pool'),
    percent: z.int().min(101).max(1000),
    newDieFaces: PositiveSafeIntSchema.default(6),
  }),
  z.strictObject({
    kind: z.literal('blessed_release'),
    ghostTraitTierBonus: PositiveSafeIntSchema.default(1),
    ghostTraitMaxTier: z.int().min(1).max(5).default(5),
  }),
  z.strictObject({
    kind: z.literal('bind_host_drive'),
    overrideWillpowerCost: NonnegativeSafeIntSchema.default(0),
    overrideSuspicion: NonnegativeSafeIntSchema.default(2),
  }),
  z.strictObject({
    kind: z.literal('add_extra_shrines'),
    count: PositiveSafeIntSchema.default(1),
    finalFloorAddsToCurrent: z.boolean().default(true),
  }),
  z.strictObject({
    kind: z.literal('repair_steel'),
    amount: PositiveSafeIntSchema.default(1),
    repairEntryId: ContentIdSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('multiply_die_faces'),
    targetDice: PositiveSafeIntSchema.default(1),
    multiplier: z.int().min(2).max(10).default(2),
  }),
  z.strictObject({
    kind: z.literal('clear_suspicion'),
    setTo: NonnegativeSafeIntSchema.default(0),
  }),
  z.strictObject({
    kind: z.literal('gain_willpower'),
    amount: PositiveSafeIntSchema.default(2),
  }),
]);
export type ShrineEffect = z.output<typeof ShrineEffectSchema>;

export const ShrineOptionSchema = z.strictObject({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(80),
  alignment: z.enum(['good', 'evil']),
  alignmentDelta: z.int().min(-10).max(10),
  optionEntryId: ContentIdSchema.optional(),
  narrative: z.string().min(1).max(200).optional(),
  cost: ShrineCostSchema,
  effect: ShrineEffectSchema,
});
export type ShrineOption = z.output<typeof ShrineOptionSchema>;

export const ShrineSchema = z
  .strictObject({
    choicesPerVisit: PositiveSafeIntSchema.default(1),
    options: z.array(ShrineOptionSchema).min(2).max(4),
  })
  .superRefine((shrine, ctx) => {
    const seen = new Set<string>();
    for (const [index, option] of shrine.options.entries()) {
      if (seen.has(option.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['options', index, 'id'],
          message: 'Duplicate shrine option id: ' + option.id,
        });
      }
      seen.add(option.id);
    }
  });
export type Shrine = z.output<typeof ShrineSchema>;

export const RuneSocketSchema = z.enum(['edge', 'pommel', 'crossguard', 'tip']);
export type RuneSocket = z.output<typeof RuneSocketSchema>;

export const RuneEffectSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('grow_die'),
    facesPerHit: PositiveSafeIntSchema.default(1),
    maxGainsPerFight: NonnegativeSafeIntSchema.default(6),
  }),
  z.strictObject({
    kind: z.literal('copy_die'),
    minFace: PositiveSafeIntSchema.default(5),
    copies: PositiveSafeIntSchema.default(1),
    maxCopiesPerTurn: PositiveSafeIntSchema.default(1),
  }),
  z.strictObject({
    kind: z.literal('echo_die'),
    echoes: PositiveSafeIntSchema.default(1),
  }),
  z.strictObject({
    kind: z.literal('split_die'),
    minFace: PositiveSafeIntSchema.default(4),
    intoCount: z.int().min(2).max(4).default(2),
    maxSplitsPerTurn: PositiveSafeIntSchema.default(1),
  }),
  z.strictObject({
    kind: z.literal('pommel_median'),
  }),
  z.strictObject({
    kind: z.literal('crossguard_temper'),
    facesOnFullParry: PositiveSafeIntSchema.default(2),
  }),
  z.strictObject({
    kind: z.literal('tip_crucible'),
    multiplier: z.int().min(2).max(4).default(2),
    minFloor: z.int().min(1).max(9).default(4),
    maxUsesPerFight: PositiveSafeIntSchema.default(1),
  }),
]);
export type RuneEffect = z.output<typeof RuneEffectSchema>;

export const RuneSchema = z.strictObject({
  socket: RuneSocketSchema,
  effect: RuneEffectSchema,
});
export type Rune = z.output<typeof RuneSchema>;
