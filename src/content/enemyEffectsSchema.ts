/**
 * Strict Zod schemas, deterministic rules-text templates, <= 3 badge telegraph
 * builder, legacy intent normalizer, and roster validator for the data-driven
 * Enemy Move-Effect System (docs/ENEMY_EFFECTS.md).
 */
import { z } from 'zod';
import { BigNumSchema, formatBigNum, type BigNum } from '../game/core/bigNum.ts';
import { ContentIdSchema, TagSchema } from './ids.ts';
import { EnemyTargetSchema } from './sliceSchemas.ts';

export const AmountSchema = z.union([z.int().nonnegative(), BigNumSchema]);
export type Amount = z.output<typeof AmountSchema>;

export const ParryModeSchema = z.enum(['full', 'none', 'partial']);
export type ParryMode = z.output<typeof ParryModeSchema>;

export const DieSelectorSchema = z.enum(['highest', 'lowest', 'leftmost', 'random']);
export type DieSelector = z.output<typeof DieSelectorSchema>;

export const DieScopeSchema = z.enum(['parryDice', 'attackDice', 'allDice', 'selectedDice']);
export type DieScope = z.output<typeof DieScopeSchema>;

const NonReflectEffectVariants = [
  z.strictObject({
    kind: z.literal('damage'),
    amount: AmountSchema,
    target: EnemyTargetSchema,
    parry: ParryModeSchema,
    parryPercent: z.int().min(1).max(99).optional(),
  }),
  z.strictObject({
    kind: z.literal('multiHit'),
    hits: z.int().min(1).max(20),
    amountPerHit: AmountSchema,
    target: EnemyTargetSchema,
  }),
  z.strictObject({
    kind: z.literal('bleed'),
    amountPerTurn: AmountSchema,
    turns: z.int().min(1).max(20),
  }),
  z.strictObject({
    kind: z.literal('drain'),
    amount: AmountSchema,
    parry: ParryModeSchema,
    parryPercent: z.int().min(1).max(99).optional(),
    healRatio: z.number().finite().min(0.1).max(5).default(1),
  }),
  z.strictObject({
    kind: z.literal('heal'),
    amount: AmountSchema,
    target: z.enum(['self', 'allies', 'lowestAlly']),
  }),
  z.strictObject({
    kind: z.literal('gainArmor'),
    source: z.enum(['flat', 'parriedDamage']),
    amount: AmountSchema.optional(),
    ratio: z.number().finite().min(0.1).max(5).optional(),
  }),
  z.strictObject({
    kind: z.literal('bindDie'),
    count: z.int().min(1).max(10),
    selector: DieSelectorSchema,
    turns: z.int().min(1).max(5),
  }),
  z.strictObject({
    kind: z.literal('swallowDie'),
    count: z.int().min(1).max(5),
    selector: DieSelectorSchema,
    bonusFacesOnReturn: z.int().min(0).max(20),
  }),
  z.strictObject({
    kind: z.literal('stealDie'),
    count: z.int().min(1).max(5),
    selector: DieSelectorSchema,
    duration: z.enum(['fight', 'turns']),
    turns: z.int().min(1).max(10).optional(),
  }),
  z.strictObject({
    kind: z.literal('curseFace'),
    mode: z.enum(['randomSeeded', 'fixed']),
    fixedFace: z.int().min(1).max(100).optional(),
  }),
  z.strictObject({
    kind: z.literal('petrifyDie'),
    count: z.int().min(1).max(10),
    selector: DieSelectorSchema,
    lockedValue: z.int().min(1).max(100).default(1),
    duration: z.enum(['fight', 'turns']),
    turns: z.int().min(1).max(10).optional(),
  }),
  z.strictObject({
    kind: z.literal('removeFace'),
    amount: z.int().min(1).max(20),
    scope: DieScopeSchema,
    duration: z.enum(['fight', 'permanent']),
    minFaces: z.int().min(2).max(100).default(2),
    selector: DieSelectorSchema.optional(),
    count: z.int().min(1).max(10).optional(),
  }),
  z.strictObject({
    kind: z.literal('armorFloor'),
    minDieValue: z.int().min(2).max(100),
  }),
  z.strictObject({
    kind: z.literal('cage'),
    threshold: AmountSchema,
    cageHp: AmountSchema,
    decayPerTurn: z.int().positive(),
    blocksEnemyDamage: z.literal(true),
  }),
  z.strictObject({
    kind: z.literal('summon'),
    enemyId: ContentIdSchema,
    count: z.int().min(1).max(4),
    maxBodies: z.int().min(1).max(6),
    placement: z.enum(['right', 'left']),
  }),
  z.strictObject({
    kind: z.literal('splitOnBigHit'),
    threshold: AmountSchema,
    intoCount: z.int().min(2).max(3),
    maxGenerations: z.int().min(1).max(3),
    maxBodies: z.int().min(2).max(6),
  }),
  z.strictObject({
    kind: z.literal('copyHighestDie'),
    multiplier: z.number().finite().min(0.5).max(5).default(1),
    target: EnemyTargetSchema,
    parry: ParryModeSchema,
    parryPercent: z.int().min(1).max(99).optional(),
    fallbackAmount: AmountSchema,
  }),
  z.strictObject({
    kind: z.literal('rustSocket'),
    count: z.int().min(1).max(4),
    selector: z.enum(['random', 'leftmost']),
    untilDeath: z.literal(true),
  }),
  z.strictObject({
    kind: z.literal('rerollCost'),
    amount: AmountSchema,
    target: EnemyTargetSchema,
  }),
  z.strictObject({
    kind: z.literal('blockHostSwap'),
    duration: z.enum(['whileAlive', 'turns']),
    turns: z.int().min(1).max(10).optional(),
  }),
  z.strictObject({
    kind: z.literal('infection'),
    stacks: z.int().min(1).max(10),
    damagePerStack: AmountSchema,
    carriesToNextHost: z.literal(true),
  }),
  z.strictObject({
    kind: z.literal('scaleWithDiceCount'),
    baseAmount: AmountSchema,
    k: z.number().finite().min(0.1).max(10),
    maxMultiplier: z.number().finite().min(1).max(1000),
    target: EnemyTargetSchema,
    parry: ParryModeSchema,
    parryPercent: z.int().min(1).max(99).optional(),
  }),
  z.strictObject({
    kind: z.literal('scaleWithAlignment'),
    baseAmount: AmountSchema,
    perPoint: AmountSchema,
    direction: z.enum(['good', 'evil', 'abs']),
    target: EnemyTargetSchema,
    parry: ParryModeSchema,
    parryPercent: z.int().min(1).max(99).optional(),
  }),
  z.strictObject({
    kind: z.literal('execute'),
    hpBelowPct: z.int().min(1).max(99),
    amount: AmountSchema,
    parryToSurvive: z.literal('full'),
    target: z.literal('host'),
  }),
  z.strictObject({
    kind: z.literal('stun'),
    target: z.enum(['self', 'host']),
    turns: z.int().min(1).max(3),
  }),
  z.strictObject({
    kind: z.literal('eatDiceInZone'),
    zoneCount: z.int().min(1).max(5),
    duration: z.literal('fight'),
  }),
  z.strictObject({
    kind: z.literal('absorbRolledFace'),
    faceValue: z.int().min(1).max(20),
    scope: z.enum(['attackDice', 'parryDice', 'allDice']),
    duration: z.literal('fight'),
  }),
  z.strictObject({
    kind: z.literal('healOnParryParity'),
    parity: z.enum(['even', 'odd']),
    healMode: z.enum(['dieValue', 'flat']),
    flatAmount: AmountSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('rivalParry'),
    parryDiceCount: z.int().min(1).max(6),
    parryDieFaces: z.int().min(4).max(20),
    bladeHeatRate: z.number().finite().min(0.01).max(1).default(0.1),
    lockSteelLoss: z.int().min(1).max(10),
  }),
] as const;

export const NonReflectEnemyEffectSchema = z.discriminatedUnion('kind', NonReflectEffectVariants);
export type NonReflectEnemyEffect = z.output<typeof NonReflectEnemyEffectSchema>;

export const ReflectEnemyEffectSchema = z.strictObject({
  kind: z.literal('reflect'),
  condition: z.literal('emptyParryTray'),
  onTriggerEffects: z.array(NonReflectEnemyEffectSchema).min(1).max(5),
});

export const EnemyEffectSchema = z.discriminatedUnion('kind', [
  ...NonReflectEffectVariants,
  ReflectEnemyEffectSchema,
]);
export type EnemyEffect = z.output<typeof EnemyEffectSchema>;

export const EnemyTriggerEventSchema = z.enum([
  'turnStart',
  'turnEnd',
  'onHit',
  'onHurtByAtLeast',
  'onParried',
  'onFullParried',
  'onDeath',
  'hpBelowPct',
  'everyNTurns',
  'onHostDeath',
]);
export type EnemyTriggerEvent = z.output<typeof EnemyTriggerEventSchema>;

export const EnemyTriggerConditionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('hpBelowPct'), pct: z.int().min(1).max(99) }),
  z.strictObject({ kind: z.literal('bodiesLessThan'), count: z.int().min(1).max(6) }),
  z.strictObject({ kind: z.literal('alignmentAtLeast'), value: z.int().min(-10).max(10) }),
  z.strictObject({ kind: z.literal('alignmentAtMost'), value: z.int().min(-10).max(10) }),
  z.strictObject({ kind: z.literal('turnAtLeast'), turn: z.int().min(1) }),
]);
export type EnemyTriggerCondition = z.output<typeof EnemyTriggerConditionSchema>;

export const EnemyTriggerSchema = z.strictObject({
  id: z.string().min(1).max(64),
  on: EnemyTriggerEventSchema,
  threshold: AmountSchema.optional(),
  everyN: z.int().min(1).max(10).optional(),
  condition: EnemyTriggerConditionSchema.optional(),
  effects: z.array(EnemyEffectSchema).min(1).max(8),
});
export type EnemyTrigger = z.output<typeof EnemyTriggerSchema>;

export const EnemyMoveIntentSchema = z.strictObject({
  name: z.string().min(1).max(80),
  amount: AmountSchema.optional(),
  telegraph: z.string().min(1).max(64).optional(),
  warning: z.string().min(1).max(80).optional(),
  effects: z.array(EnemyEffectSchema).min(1).max(10).optional(),
});
export type EnemyMoveIntent = z.output<typeof EnemyMoveIntentSchema>;

export const IntentConditionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('hpBelowPct'), pct: z.int().min(1).max(99) }),
  z.strictObject({ kind: z.literal('bodiesLessThan'), count: z.int().min(1).max(6) }),
  z.strictObject({ kind: z.literal('alignmentAtLeast'), value: z.int().min(-10).max(10) }),
  z.strictObject({ kind: z.literal('alignmentAtMost'), value: z.int().min(-10).max(10) }),
  z.strictObject({ kind: z.literal('hostHpBelowPct'), pct: z.int().min(1).max(99) }),
  z.strictObject({ kind: z.literal('turnModEquals'), mod: z.int().min(1).max(20), remainder: z.int().min(0).max(19) }),
]);
export type IntentCondition = z.output<typeof IntentConditionSchema>;

export const IntentPatternSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('cycle'),
    intents: z.array(EnemyMoveIntentSchema).min(1).max(20),
  }),
  z.strictObject({
    kind: z.literal('weighted'),
    noRepeat: z.boolean().default(false),
    entries: z
      .array(
        z.strictObject({
          intent: EnemyMoveIntentSchema,
          weight: z.number().positive().finite(),
        }),
      )
      .min(1)
      .max(20),
  }),
  z.strictObject({
    kind: z.literal('conditional'),
    rules: z
      .array(
        z.strictObject({
          when: IntentConditionSchema,
          intent: EnemyMoveIntentSchema,
        }),
      )
      .min(1)
      .max(20),
    fallback: EnemyMoveIntentSchema,
  }),
  z.strictObject({
    kind: z.literal('windup'),
    chargeTurns: z.int().min(1).max(4),
    chargeIntent: EnemyMoveIntentSchema,
    payoffIntent: EnemyMoveIntentSchema,
    afterIntent: EnemyMoveIntentSchema.optional(),
  }),
]);
export type IntentPattern = z.output<typeof IntentPatternSchema>;

export const EnemyEffectsConfigSchema = z
  .strictObject({
    hp: AmountSchema,
    target: EnemyTargetSchema.default('host'),
    intents: z.array(EnemyMoveIntentSchema).min(1).max(20).optional(),
    pattern: IntentPatternSchema.optional(),
    auras: z.array(EnemyEffectSchema).max(8).default([]),
    triggers: z.array(EnemyTriggerSchema).max(12).default([]),
  })
  .superRefine((cfg, ctx) => {
    if (!cfg.pattern && (!cfg.intents || cfg.intents.length === 0)) {
      ctx.addIssue({
        code: 'custom',
        path: ['pattern'],
        message: 'Enemy config must declare either pattern or intents.',
      });
    }
  });
export type EnemyEffectsConfig = z.output<typeof EnemyEffectsConfigSchema>;

export const EnemyTierSchema = z.enum(['regular', 'elite', 'summon', 'boss']);
export type EnemyTier = z.output<typeof EnemyTierSchema>;

export const EnemyActSchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);
export type EnemyAct = z.output<typeof EnemyActSchema>;

export const FloorRangeSchema = z
  .strictObject({
    min: z.int().min(1).max(9),
    max: z.int().min(1).max(9),
  })
  .refine((r) => r.max >= r.min, { message: 'floors.max must be >= floors.min', path: ['max'] });

export const EnemyDraftEntrySchema = z.strictObject({
  schemaVersion: z.literal(1),
  id: ContentIdSchema,
  kind: z.literal('entity'),
  name: z.string().min(1).max(80),
  description: z.string().min(1).max(140),
  tags: z.array(TagSchema).default([]),
  tier: EnemyTierSchema,
  acts: z.array(EnemyActSchema).min(1).max(3),
  floors: FloorRangeSchema,
  optional: z.boolean().optional(),
  enemy: EnemyEffectsConfigSchema,
});
export type EnemyDraftEntry = z.output<typeof EnemyDraftEntrySchema>;

export const EncounterBodySlotSchema = z.strictObject({
  enemyId: ContentIdSchema,
  slotLabel: z.string().min(1).max(40).optional(),
  hpOverride: AmountSchema.optional(),
});
export type EncounterBodySlot = z.output<typeof EncounterBodySlotSchema>;

export const EnemyEncounterDraftSchema = z.strictObject({
  schemaVersion: z.literal(1),
  id: ContentIdSchema,
  kind: z.literal('encounter'),
  name: z.string().min(1).max(80),
  description: z.string().min(1).max(140),
  tags: z.array(TagSchema).default([]),
  tier: EnemyTierSchema,
  acts: z.array(EnemyActSchema).min(1).max(3),
  floors: FloorRangeSchema,
  optional: z.boolean().optional(),
  bodies: z.array(EncounterBodySlotSchema).min(1).max(6),
  sharedHp: AmountSchema.optional(),
  attackMode: z.enum(['all', 'alternating']),
  overkillCarries: z.boolean().default(true),
});
export type EnemyEncounterDraft = z.output<typeof EnemyEncounterDraftSchema>;

// ============================================================================
// Backward-Compatibility Normalization
// ============================================================================

export function normalizeLegacyIntent(
  intent: EnemyMoveIntent,
  defaultTarget: 'host' | 'steel' = 'host',
): EnemyEffect[] {
  if (intent.effects && intent.effects.length > 0) {
    return intent.effects.slice();
  }
  const amount = intent.amount ?? 0;
  return [
    {
      kind: 'damage',
      amount,
      target: defaultTarget,
      parry: defaultTarget === 'steel' ? 'none' : 'full',
    },
  ];
}

export function normalizeEnemyPattern(config: EnemyEffectsConfig): IntentPattern {
  if (config.pattern) return config.pattern;
  return {
    kind: 'cycle',
    intents: config.intents ?? [],
  };
}

// ============================================================================
// Deterministic Plain-English Rules Text Templates (ENEMY_EFFECTS.md §2)
// ============================================================================

export function formatAmount(amount: Amount): string {
  if (typeof amount === 'number') return String(Math.trunc(amount));
  return formatBigNum(amount as BigNum, 0);
}

function parryLabel(parry: ParryMode, parryPercent?: number): string {
  if (parry === 'full') return 'parryable';
  if (parry === 'none') return 'unparryable';
  return `${parryPercent ?? 50}% parryable`;
}

export function renderEnemyEffectText(effect: EnemyEffect): string {
  switch (effect.kind) {
    case 'damage':
      return `Deal ${formatAmount(effect.amount)} damage to ${effect.target} (${parryLabel(effect.parry, effect.parryPercent)}).`;
    case 'multiHit':
      return `Strike ${effect.hits} times for ${formatAmount(effect.amountPerHit)} to ${effect.target}; each parry die blocks 1 hit.`;
    case 'bleed':
      return `Apply ${formatAmount(effect.amountPerTurn)} bleed for ${effect.turns} turns.`;
    case 'drain':
      return `Drain ${formatAmount(effect.amount)} host HP (${parryLabel(effect.parry, effect.parryPercent)}) and heal ${Math.round(effect.healRatio * 100)}% of HP lost.`;
    case 'heal':
      return `Heal ${effect.target} for ${formatAmount(effect.amount)} HP.`;
    case 'gainArmor':
      if (effect.source === 'parriedDamage') {
        return `Gain armor equal to ${Math.round((effect.ratio ?? 1) * 100)}% of parried damage.`;
      }
      return `Gain ${formatAmount(effect.amount ?? 0)} armor.`;
    case 'bindDie':
      return `Bind ${effect.count} ${effect.selector} die for ${effect.turns} turn(s).`;
    case 'swallowDie':
      return `Swallow ${effect.count} ${effect.selector} die; return on death with +${effect.bonusFacesOnReturn} faces.`;
    case 'stealDie': {
      const dur = effect.duration === 'turns' ? `${effect.turns ?? 1} turn(s)` : 'the fight';
      return `Steal ${effect.count} ${effect.selector} die for ${dur}.`;
    }
    case 'curseFace': {
      const face = effect.mode === 'fixed' ? String(effect.fixedFace ?? 1) : 'a random face';
      return `Curse face ${face}; dice rolling it hit the host for their value.`;
    }
    case 'petrifyDie': {
      const dur = effect.duration === 'turns' ? `${effect.turns ?? 1} turn(s)` : 'the fight';
      return `Petrify ${effect.count} ${effect.selector} die to ${effect.lockedValue} for ${dur}.`;
    }
    case 'removeFace':
      return `Remove ${effect.amount} face(s) from ${effect.scope} for ${effect.duration} (min ${effect.minFaces}).`;
    case 'armorFloor':
      return `Ignore attack dice below ${effect.minDieValue}.`;
    case 'cage':
      return `Cage host (threshold ${formatAmount(effect.threshold)}, HP ${formatAmount(effect.cageHp)}, decays ${effect.decayPerTurn}/turn).`;
    case 'summon':
      return `Summon ${effect.count} ${effect.enemyId} (max ${effect.maxBodies} bodies).`;
    case 'splitOnBigHit':
      return `On hit >= ${formatAmount(effect.threshold)}, split into ${effect.intoCount} bodies (max gen ${effect.maxGenerations}).`;
    case 'copyHighestDie':
      return `Next attack deals ${effect.multiplier}x your highest attack die (min ${formatAmount(effect.fallbackAmount)}).`;
    case 'rustSocket':
      return `Rust ${effect.count} rune socket(s) shut until death.`;
    case 'rerollCost':
      return `Rerolls cost ${formatAmount(effect.amount)} ${effect.target} while alive.`;
    case 'blockHostSwap': {
      const dur = effect.duration === 'turns' ? `${effect.turns ?? 1} turn(s)` : 'while alive';
      return `Block host swaps (${dur}).`;
    }
    case 'infection':
      return `Apply ${effect.stacks} infection (${formatAmount(effect.damagePerStack)}/stack; carries to next host).`;
    case 'scaleWithDiceCount':
      return `Deal ${formatAmount(effect.baseAmount)} x (1 + ${effect.k} * log10(dice), max ${effect.maxMultiplier}x) to ${effect.target}.`;
    case 'scaleWithAlignment':
      return `Deal ${formatAmount(effect.baseAmount)} + ${formatAmount(effect.perPoint)} per ${effect.direction} alignment to ${effect.target}.`;
    case 'execute':
      return `Deal ${formatAmount(effect.amount)}; kills host below ${effect.hpBelowPct}% HP unless fully parried.`;
    case 'stun':
      return `Stun ${effect.target} for ${effect.turns} turn(s).`;
    case 'reflect':
      return 'If parry tray is empty, reflect and trigger counter-effect.';
    case 'eatDiceInZone':
      return `Slime eats ${effect.zoneCount} seeded dice for the fight.`;
    case 'absorbRolledFace':
      return `${effect.scope} rolling ${effect.faceValue} are absorbed for the fight.`;
    case 'healOnParryParity':
      return `Parry dice rolling ${effect.parity} heal this enemy.`;
    case 'rivalParry':
      return `Rival sword parries with ${effect.parryDiceCount}d${effect.parryDieFaces}; blade lock costs both swords ${effect.lockSteelLoss} steel.`;
  }
}

// ============================================================================
// Stream-Readable Telegraph Builder (Hard Cap <= 3 Badges, ENEMY_EFFECTS.md §6)
// ============================================================================

export const MAX_TELEGRAPH_BADGES = 3;

export const IntentTelegraphBadgeSchema = z.strictObject({
  kind: z.string().min(1),
  iconKey: z.string().min(1),
  badge: z.string().min(1),
  warning: z.string().min(1),
  priority: z.number().int().min(1).max(6),
});
export type IntentTelegraphBadge = z.infer<typeof IntentTelegraphBadgeSchema>;

export interface TelegraphPreviewContext {
  resolvedCurseFace?: number;
  resolvedDiceScaleAmount?: Amount;
  resolvedAlignmentAmount?: Amount;
}

function effectPriority(kind: EnemyEffect['kind']): number {
  switch (kind) {
    case 'execute':
      return 1;
    case 'damage':
    case 'multiHit':
    case 'scaleWithDiceCount':
    case 'scaleWithAlignment':
    case 'drain':
    case 'copyHighestDie':
      return 2;
    case 'cage':
    case 'swallowDie':
    case 'petrifyDie':
    case 'curseFace':
    case 'rustSocket':
      return 3;
    case 'bleed':
    case 'infection':
    case 'removeFace':
    case 'bindDie':
    case 'eatDiceInZone':
    case 'stealDie':
    case 'rerollCost':
    case 'blockHostSwap':
    case 'absorbRolledFace':
    case 'armorFloor':
    case 'splitOnBigHit':
    case 'healOnParryParity':
    case 'rivalParry':
      return 4;
    default:
      return 5;
  }
}

function badgeForEffect(effect: EnemyEffect, ctx?: TelegraphPreviewContext): IntentTelegraphBadge {
  const priority = effectPriority(effect.kind);
  switch (effect.kind) {
    case 'damage':
      if (effect.target === 'steel') {
        return { kind: effect.kind, iconKey: 'corrode_steel', badge: formatAmount(effect.amount), warning: 'STEEL', priority };
      }
      return { kind: effect.kind, iconKey: 'sword_host', badge: formatAmount(effect.amount), warning: 'STRIKE', priority };
    case 'multiHit':
      return { kind: effect.kind, iconKey: 'multi_slash', badge: `${effect.hits}x${formatAmount(effect.amountPerHit)}`, warning: 'SWARM', priority };
    case 'bleed':
      return { kind: effect.kind, iconKey: 'blood_drop', badge: `${formatAmount(effect.amountPerTurn)}/t`, warning: 'BLEED', priority };
    case 'drain':
      return { kind: effect.kind, iconKey: 'fang_drain', badge: formatAmount(effect.amount), warning: 'DRAIN', priority };
    case 'heal':
      return { kind: effect.kind, iconKey: 'heart_mend', badge: `+${formatAmount(effect.amount)}`, warning: 'HEAL', priority };
    case 'gainArmor':
      return {
        kind: effect.kind,
        iconKey: 'shield_iron',
        badge: effect.source === 'parriedDamage' ? 'PARRY%' : `+${formatAmount(effect.amount ?? 0)}`,
        warning: 'ARMOR',
        priority,
      };
    case 'bindDie':
      return { kind: effect.kind, iconKey: 'chain_lock', badge: `${effect.count}d`, warning: 'BIND', priority };
    case 'swallowDie':
      return { kind: effect.kind, iconKey: 'maw_swallow', badge: `-${effect.count}d`, warning: 'SWALLOW', priority };
    case 'stealDie':
      return { kind: effect.kind, iconKey: 'hand_steal', badge: `-${effect.count}d`, warning: 'STEAL', priority };
    case 'curseFace': {
      const face = ctx?.resolvedCurseFace ?? (effect.mode === 'fixed' ? effect.fixedFace : undefined);
      const label = face !== undefined ? `#${face}` : '#?';
      return { kind: effect.kind, iconKey: 'skull_face', badge: label, warning: face !== undefined ? `CURSE ${face}` : 'CURSE', priority };
    }
    case 'petrifyDie':
      return { kind: effect.kind, iconKey: 'stone_die', badge: `${effect.count}d->${effect.lockedValue}`, warning: 'PETRIFY', priority };
    case 'removeFace':
      return { kind: effect.kind, iconKey: 'rust_chip', badge: `-${effect.amount}f`, warning: 'RUST', priority };
    case 'armorFloor':
      return { kind: effect.kind, iconKey: 'plate_floor', badge: `<${effect.minDieValue}=0`, warning: 'PLATED', priority };
    case 'cage':
      return { kind: effect.kind, iconKey: 'iron_cage', badge: `>=${formatAmount(effect.threshold)}`, warning: 'CAGE', priority };
    case 'summon':
      return { kind: effect.kind, iconKey: 'skull_summon', badge: `+${effect.count}`, warning: 'SUMMON', priority };
    case 'splitOnBigHit':
      return { kind: effect.kind, iconKey: 'ooze_split', badge: `>=${formatAmount(effect.threshold)}`, warning: 'SPLIT', priority };
    case 'copyHighestDie':
      return { kind: effect.kind, iconKey: 'mirror_copy', badge: `x${effect.multiplier}`, warning: 'COPY', priority };
    case 'rustSocket':
      return { kind: effect.kind, iconKey: 'socket_rust', badge: `-${effect.count}R`, warning: 'RUST RUNE', priority };
    case 'rerollCost':
      return { kind: effect.kind, iconKey: 'cup_blood', badge: `-${formatAmount(effect.amount)}`, warning: 'TAX', priority };
    case 'blockHostSwap':
      return { kind: effect.kind, iconKey: 'anchor_lock', badge: 'LOCK', warning: 'NO SWAP', priority };
    case 'infection':
      return { kind: effect.kind, iconKey: 'plague_cloud', badge: `+${effect.stacks}`, warning: 'PLAGUE', priority };
    case 'scaleWithDiceCount':
      return {
        kind: effect.kind,
        iconKey: 'dragon_hoard',
        badge: formatAmount(ctx?.resolvedDiceScaleAmount ?? effect.baseAmount),
        warning: 'HOARD',
        priority,
      };
    case 'scaleWithAlignment':
      return {
        kind: effect.kind,
        iconKey: 'halo_scourge',
        badge: formatAmount(ctx?.resolvedAlignmentAmount ?? effect.baseAmount),
        warning: 'ZEAL',
        priority,
      };
    case 'execute':
      return { kind: effect.kind, iconKey: 'guillotine', badge: `<${effect.hpBelowPct}%`, warning: 'EXECUTE', priority };
    case 'stun':
      return { kind: effect.kind, iconKey: 'stars_stun', badge: `${effect.turns}t`, warning: 'STUNNED', priority };
    case 'reflect':
      return { kind: effect.kind, iconKey: 'mirror_gaze', badge: '0 PARRY', warning: 'REFLECT', priority };
    case 'eatDiceInZone':
      return { kind: effect.kind, iconKey: 'slime_zone', badge: `${effect.zoneCount}d`, warning: 'SLIME', priority };
    case 'absorbRolledFace':
      return { kind: effect.kind, iconKey: 'ooze_eat', badge: `#${effect.faceValue}`, warning: `EAT ${effect.faceValue}`, priority };
    case 'healOnParryParity':
      return { kind: effect.kind, iconKey: 'chalice_even', badge: effect.parity.toUpperCase(), warning: 'SOUL SIP', priority };
    case 'rivalParry':
      return { kind: effect.kind, iconKey: 'crossed_blades', badge: `${effect.parryDiceCount}d`, warning: 'DUEL', priority };
  }
}

/**
 * Builds stream-readable telegraph badges from an intent's effects list.
 * Hard-capped at MAX_TELEGRAPH_BADGES (3), sorted stably by severity priority.
 */
export function buildIntentTelegraph(
  effects: readonly EnemyEffect[],
  ctx?: TelegraphPreviewContext,
): IntentTelegraphBadge[] {
  return effects
    .map((effect, index) => ({ badge: badgeForEffect(effect, ctx), index }))
    .sort((a, b) => a.badge.priority - b.badge.priority || a.index - b.index)
    .slice(0, MAX_TELEGRAPH_BADGES)
    .map((item) => item.badge);
}

// ============================================================================
// Roster Cross-Reference Validator (ENEMY_EFFECTS.md §7)
// ============================================================================

export interface EnemyDraftValidationIssue {
  code: 'SCHEMA_ERROR' | 'DUPLICATE_ID' | 'DANGLING_ENEMY_REF' | 'INVALID_TELEGRAPH' | 'EMPTY_RULES_TEXT';
  id: string;
  path: string;
  message: string;
}

function collectPatternIntents(pattern: IntentPattern): EnemyMoveIntent[] {
  switch (pattern.kind) {
    case 'cycle':
      return pattern.intents.slice();
    case 'weighted':
      return pattern.entries.map((e) => e.intent);
    case 'conditional':
      return [...pattern.rules.map((r) => r.intent), pattern.fallback];
    case 'windup':
      return [pattern.chargeIntent, pattern.payoffIntent, ...(pattern.afterIntent ? [pattern.afterIntent] : [])];
  }
}

function collectSummonRefs(effects: readonly EnemyEffect[]): string[] {
  const refs: string[] = [];
  for (const eff of effects) {
    if (eff.kind === 'summon') refs.push(eff.enemyId);
    if (eff.kind === 'reflect') {
      for (const inner of eff.onTriggerEffects) {
        if (inner.kind === 'summon') refs.push(inner.enemyId);
      }
    }
  }
  return refs;
}

export function validateEnemyDraftSet(
  enemies: readonly unknown[],
  encounters: readonly unknown[],
): { valid: boolean; issues: EnemyDraftValidationIssue[] } {
  const issues: EnemyDraftValidationIssue[] = [];
  const parsedEnemies: EnemyDraftEntry[] = [];
  const parsedEncounters: EnemyEncounterDraft[] = [];
  const enemyIds = new Set<string>();
  const allIds = new Set<string>();

  for (let i = 0; i < enemies.length; i += 1) {
    const res = EnemyDraftEntrySchema.safeParse(enemies[i]);
    if (!res.success) {
      for (const issue of res.error.issues) {
        issues.push({
          code: 'SCHEMA_ERROR',
          id: `enemies[${i}]`,
          path: issue.path.join('.') || '$',
          message: issue.message,
        });
      }
      continue;
    }
    const entry = res.data;
    if (allIds.has(entry.id)) {
      issues.push({ code: 'DUPLICATE_ID', id: entry.id, path: 'id', message: `Duplicate id "${entry.id}"` });
    } else {
      allIds.add(entry.id);
      enemyIds.add(entry.id);
      parsedEnemies.push(entry);
    }
  }

  for (let i = 0; i < encounters.length; i += 1) {
    const res = EnemyEncounterDraftSchema.safeParse(encounters[i]);
    if (!res.success) {
      for (const issue of res.error.issues) {
        issues.push({
          code: 'SCHEMA_ERROR',
          id: `encounters[${i}]`,
          path: issue.path.join('.') || '$',
          message: issue.message,
        });
      }
      continue;
    }
    const enc = res.data;
    if (allIds.has(enc.id)) {
      issues.push({ code: 'DUPLICATE_ID', id: enc.id, path: 'id', message: `Duplicate id "${enc.id}"` });
    } else {
      allIds.add(enc.id);
      parsedEncounters.push(enc);
    }
  }

  for (const enemy of parsedEnemies) {
    const pattern = normalizeEnemyPattern(enemy.enemy);
    const intents = collectPatternIntents(pattern);
    const allEffects: EnemyEffect[] = [...enemy.enemy.auras];
    for (const trig of enemy.enemy.triggers) allEffects.push(...trig.effects);

    for (let idx = 0; idx < intents.length; idx += 1) {
      const normalized = normalizeLegacyIntent(intents[idx], enemy.enemy.target);
      allEffects.push(...normalized);
      const badges = buildIntentTelegraph(normalized);
      if (badges.length === 0 || badges.length > MAX_TELEGRAPH_BADGES) {
        issues.push({
          code: 'INVALID_TELEGRAPH',
          id: enemy.id,
          path: `enemy.intents[${idx}]`,
          message: `Intent "${intents[idx].name}" produced ${badges.length} telegraph badges (must be 1..3).`,
        });
      }
      for (const eff of normalized) {
        if (renderEnemyEffectText(eff).trim().length === 0) {
          issues.push({
            code: 'EMPTY_RULES_TEXT',
            id: enemy.id,
            path: `enemy.intents[${idx}]`,
            message: `Effect "${eff.kind}" rendered empty rules text.`,
          });
        }
      }
    }

    for (const refId of collectSummonRefs(allEffects)) {
      if (!enemyIds.has(refId)) {
        issues.push({
          code: 'DANGLING_ENEMY_REF',
          id: enemy.id,
          path: 'enemy.summon.enemyId',
          message: `Enemy "${enemy.id}" summons missing enemy "${refId}".`,
        });
      }
    }
  }

  for (const enc of parsedEncounters) {
    for (let idx = 0; idx < enc.bodies.length; idx += 1) {
      const refId = enc.bodies[idx].enemyId;
      if (!enemyIds.has(refId)) {
        issues.push({
          code: 'DANGLING_ENEMY_REF',
          id: enc.id,
          path: `bodies[${idx}].enemyId`,
          message: `Encounter "${enc.id}" references missing enemy "${refId}".`,
        });
      }
    }
  }

  return { valid: issues.length === 0, issues };
}
