/**
 * DOM-free Zod schemas for Oath's combat state, player actions, and resolve events.
 *
 * The frontend consumes only these schemas through CombatCoreAdapter so the
 * Engine Programmer can drop in the pure core reducer without UI rewrites.
 */
import { z } from 'zod';
import { BigNumSchema } from '../core/bigNum.ts';

export const SliceStateIdSchema = z.enum(['fall', 'host_pick', 'fight', 'clear', 'shatter']);
export type SliceStateId = z.infer<typeof SliceStateIdSchema>;

export const CombatPhaseSchema = z.enum(['planning', 'resolving', 'cleared', 'shattered']);
export type CombatPhase = z.infer<typeof CombatPhaseSchema>;

export const TrayIdSchema = z.enum(['attack', 'parry']);
export type TrayId = z.infer<typeof TrayIdSchema>;

export const IntentTargetSchema = z.enum(['host_hp', 'steel', 'suspicion']);
export type IntentTarget = z.infer<typeof IntentTargetSchema>;

export const IntentKindSchema = z.enum(['strike', 'heavy_strike', 'acid', 'whisper']);
export type IntentKind = z.infer<typeof IntentKindSchema>;

export const RigIdSchema = z.enum(['warrior', 'dark_knight', 'goblin', 'ranger', 'thief', 'sorceress']);
export type RigId = z.infer<typeof RigIdSchema>;

export const WearStageSchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
export type WearStage = z.infer<typeof WearStageSchema>;

export const CombatDieSchema = z.strictObject({
  id: z.number().int().min(1),
  defId: z.string().min(1),
  faces: BigNumSchema,
  faceBucket: z.number().int().min(2),
  rolledValue: BigNumSchema,
  tray: TrayIdSchema,
  order: z.number().int().min(0),
  rerolledThisTurn: z.boolean(),
  selectedForReroll: z.boolean(),
});
export type CombatDie = z.infer<typeof CombatDieSchema>;

export const HostCandidateSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  epithet: z.string().min(1),
  classId: z.string().min(1),
  className: z.string().min(1),
  rigId: RigIdSchema,
  maxHp: z.number().int().min(1),
  ego: z.number().int().min(0),
  mapDrive: z.number().int().min(0),
  parryStyleName: z.string().min(1),
  trayBonusName: z.string().min(1),
  trayBonusSummary: z.string().min(1),
  passiveName: z.string().min(1),
  traits: z.array(z.string().min(1)),
  maxRerolls: z.number().int().min(1).default(2),
  attackBonusPerDie: z.number().int().default(0),
  parryBonusPerDie: z.number().int().default(0),
});
export type HostCandidate = z.infer<typeof HostCandidateSchema>;

export const HostStateSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  epithet: z.string().min(1),
  classId: z.string().min(1),
  className: z.string().min(1),
  rigId: RigIdSchema,
  hp: z.number().int().min(0),
  maxHp: z.number().int().min(1),
  level: z.number().int().min(1).max(20),
  xp: z.number().int().min(0),
  xpToNext: z.number().int().min(1),
  ego: z.number().int().min(0),
  parryStyleName: z.string().min(1),
  trayBonusName: z.string().min(1),
  passiveName: z.string().min(1),
  traits: z.array(z.string().min(1)),
  woundStage: WearStageSchema,
  attackBonusPerDie: z.number().int().default(0),
  parryBonusPerDie: z.number().int().default(0),
});
export type HostState = z.infer<typeof HostStateSchema>;

export const SwordStateSchema = z.strictObject({
  steel: z.number().int().min(0),
  maxSteel: z.number().int().min(1),
  bladeHeat: z.number().int().min(0),
  wearStage: WearStageSchema,
  guardVariant: z.string().min(1),
  edgeRuneId: z.string().min(1).nullable(),
  runeGlow: z.number().min(0).max(1),
  deathNotches: z.number().int().min(0),
  alignment: z.number().int().min(-10).max(10),
});
export type SwordState = z.infer<typeof SwordStateSchema>;

export const EnemyStateSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  rigId: RigIdSchema,
  hp: z.number().int().min(0),
  maxHp: z.number().int().min(1),
  intentKind: IntentKindSchema,
  intentLabel: z.string().min(1),
  intentDamage: BigNumSchema,
  intentTarget: IntentTargetSchema,
  telegraphActive: z.boolean(),
});
export type EnemyState = z.infer<typeof EnemyStateSchema>;

export const CombatResolveEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('die_resolve'),
    dieId: z.number().int().min(1),
    tray: TrayIdSchema,
    index: z.number().int().min(0),
    contribution: BigNumSchema,
    runningTotal: BigNumSchema,
  }),
  z.strictObject({
    kind: z.literal('blade_heat_apply'),
    heatSpent: z.number().int().min(0),
    multiplier: z.number().positive(),
    finalDamage: BigNumSchema,
  }),
  z.strictObject({
    kind: z.literal('enemy_hit'),
    damage: BigNumSchema,
    enemyHpAfter: z.number().int().min(0),
    killed: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('enemy_telegraph'),
    intentLabel: z.string().min(1),
    damage: BigNumSchema,
    target: IntentTargetSchema,
  }),
  z.strictObject({
    kind: z.literal('parry_resolve'),
    parryTotal: BigNumSchema,
    absorbed: z.number().int().min(0),
    overflow: z.number().int().min(0),
    fullParry: z.boolean(),
    steelAfter: z.number().int().min(0),
    hostHpAfter: z.number().int().min(0),
    newHeat: z.number().int().min(0),
  }),
  z.strictObject({
    kind: z.literal('host_hurt'),
    damage: z.number().int().min(0),
    hostHpAfter: z.number().int().min(0),
    woundStage: WearStageSchema,
  }),
  z.strictObject({
    kind: z.literal('sword_wear'),
    steelLost: z.number().int().min(0),
    steelAfter: z.number().int().min(0),
    wearStage: WearStageSchema,
    shattered: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('die_added'),
    dieId: z.number().int().min(1),
    reason: z.enum(['kill', 'full_parry']),
  }),
  z.strictObject({
    kind: z.literal('turn_start'),
    turn: z.number().int().min(1),
  }),
  z.strictObject({
    kind: z.literal('fight_clear'),
    diceCount: BigNumSchema,
    steelLeft: z.number().int().min(0),
    hostHpLeft: z.number().int().min(0),
    xpGained: z.number().int().min(0),
    leveledUp: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('sword_shatter'),
    turn: z.number().int().min(1),
  }),
]);
export type CombatResolveEvent = z.infer<typeof CombatResolveEventSchema>;

export const CombatStateSchema = z.strictObject({
  schemaVersion: z.literal(1),
  seed: z.number().int().min(0),
  sliceState: SliceStateIdSchema,
  turn: z.number().int().min(1),
  phase: CombatPhaseSchema,
  dice: z.array(CombatDieSchema),
  diceCount: BigNumSchema,
  attackPreviewTotal: BigNumSchema,
  parryPreviewTotal: BigNumSchema,
  lastDamageDealt: BigNumSchema,
  rerollsRemaining: z.number().int().min(0),
  maxRerollsPerTurn: z.number().int().min(1),
  host: HostStateSchema,
  sword: SwordStateSchema,
  enemy: EnemyStateSchema,
  hostCandidates: z.array(HostCandidateSchema),
  lastResolveEvents: z.array(CombatResolveEventSchema),
  usingStubCore: z.boolean(),
});
export type CombatState = z.infer<typeof CombatStateSchema>;

export const CombatActionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('skip_fall') }),
  z.strictObject({ type: z.literal('pick_host'), candidateId: z.string().min(1) }),
  z.strictObject({ type: z.literal('place_die'), dieId: z.number().int().min(1), tray: TrayIdSchema }),
  z.strictObject({ type: z.literal('toggle_reroll_select'), dieId: z.number().int().min(1) }),
  z.strictObject({ type: z.literal('reroll'), dieIds: z.array(z.number().int().min(1)).optional() }),
  z.strictObject({ type: z.literal('commit_turn') }),
  z.strictObject({ type: z.literal('retry'), seed: z.number().int().min(0).optional(), startIn: SliceStateIdSchema.optional() }),
  z.strictObject({ type: z.literal('set_guard_variant'), variant: z.string().min(1) }),
  z.strictObject({ type: z.literal('set_edge_rune'), runeId: z.string().min(1).nullable() }),
]);
export type CombatAction = z.infer<typeof CombatActionSchema>;

export const CombatStepResultSchema = z.strictObject({
  state: CombatStateSchema,
  events: z.array(CombatResolveEventSchema),
});
export type CombatStepResult = z.infer<typeof CombatStepResultSchema>;
