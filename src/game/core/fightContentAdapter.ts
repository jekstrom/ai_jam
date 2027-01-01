// Content adapter for fight hosts, enemies, and starting dice defaults.
// Isolates all content entry lookups (by id and stat name) in one place so
// future schema changes only require updating this module.

import { z } from 'zod';
import { BigNumSchema, fromNumber, type BigNum } from './bigNum.ts';

// --- Schemas & Types ---

export const ParryStyleIdSchema = z.enum(['parry_brace', 'parry_slip', 'parry_ward']);
export type ParryStyleId = z.infer<typeof ParryStyleIdSchema>;

export const TrayBonusIdSchema = z.enum([
  'tray_warrior_heavy_swing',
  'tray_thief_quick_hands',
  'tray_sorceress_spell_edge',
]);
export type TrayBonusId = z.infer<typeof TrayBonusIdSchema>;

export const HostTraitIdSchema = z.enum(['trait_hardy', 'trait_steady_hand', 'trait_blooded']);
export type HostTraitId = z.infer<typeof HostTraitIdSchema>;

export const HostClassIdSchema = z.enum(['warrior', 'thief', 'sorceress']);
export type HostClassId = z.infer<typeof HostClassIdSchema>;

export const EnemyIntentSchema = z.strictObject({
  name: z.string().min(1),
  amount: BigNumSchema,
  telegraph: z.string().min(1),
  warning: z.string().nullable(),
});
export type EnemyIntent = z.infer<typeof EnemyIntentSchema>;

export const FightHostConfigSchema = z.strictObject({
  id: z.string().min(1),
  classId: HostClassIdSchema,
  name: z.string().min(1),
  maxHp: BigNumSchema,
  ego: z.number().int().min(0),
  mapDrive: z.number().int().min(0),
  parryStyle: ParryStyleIdSchema,
  trayBonus: TrayBonusIdSchema,
  traits: z.array(HostTraitIdSchema),
});
export type FightHostConfig = z.infer<typeof FightHostConfigSchema>;

export const FightEnemyConfigSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  maxHp: BigNumSchema,
  intentCycle: z.array(EnemyIntentSchema).min(1),
});
export type FightEnemyConfig = z.infer<typeof FightEnemyConfigSchema>;

export interface ContentEntryLike {
  id: string;
  name?: string;
  stats?: Readonly<Record<string, number>>;
  tags?: readonly string[];
  refs?: readonly string[];
}

export const DEFAULT_STARTING_DICE_COUNT = 3;
export const DEFAULT_STARTING_DIE_FACES = 6;
export const DEFAULT_STARTING_STEEL = 40;

// --- Locked Default Constants ---

export const FIXED_HOSTS: readonly FightHostConfig[] = [
  {
    id: 'host_class_warrior',
    classId: 'warrior',
    name: 'Brannoc the Grim',
    maxHp: fromNumber(12),
    ego: 3,
    mapDrive: 2,
    parryStyle: 'parry_brace',
    trayBonus: 'tray_warrior_heavy_swing',
    traits: [],
  },
  {
    id: 'host_class_thief',
    classId: 'thief',
    name: 'Sella Ashfinger',
    maxHp: fromNumber(9),
    ego: 5,
    mapDrive: 4,
    parryStyle: 'parry_slip',
    trayBonus: 'tray_thief_quick_hands',
    traits: [],
  },
  {
    id: 'host_class_sorceress',
    classId: 'sorceress',
    name: 'Vesna Nightcant',
    maxHp: fromNumber(8),
    ego: 4,
    mapDrive: 3,
    parryStyle: 'parry_ward',
    trayBonus: 'tray_sorceress_spell_edge',
    traits: [],
  },
];

export const DEFAULT_GRAVE_GOBLIN: FightEnemyConfig = {
  id: 'enemy_grave_goblin',
  name: 'Grave Goblin',
  maxHp: fromNumber(45),
  intentCycle: [
    { name: 'Stab', amount: fromNumber(4), telegraph: 'twirl', warning: null },
    { name: 'Feint', amount: fromNumber(3), telegraph: 'crouch', warning: 'LUNGE NEXT' },
    { name: 'Lunge', amount: fromNumber(8), telegraph: 'leap', warning: null },
  ],
};

export const DEFAULT_BARROW_THRALL_ROOM_1: FightEnemyConfig = {
  id: 'enemy_barrow_thrall',
  name: 'Barrow Thrall',
  maxHp: fromNumber(36),
  intentCycle: [
    { name: 'Strike', amount: fromNumber(4), telegraph: 'strike', warning: null },
    { name: 'Heavy Strike', amount: fromNumber(6), telegraph: 'heavy', warning: null },
  ],
};

// --- Internal Helpers ---

const FIXED_HOST_CLASS_ORDER: readonly HostClassId[] = ['warrior', 'thief', 'sorceress'];
const GRAVE_GOBLIN_INTENT_STAT_KEYS = ['stab', 'feint', 'lunge'] as const;

function isFinitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

// --- Adapter Functions ---

// Returns a validated host config for the given class, applying numeric stat
// overrides from matching slice content entries when present.
export function getFixedHostByClass(
  classId: HostClassId,
  entriesById?: Readonly<Record<string, ContentEntryLike>>,
): FightHostConfig {
  const base = FIXED_HOSTS.find((host) => host.classId === classId);
  if (!base) {
    throw new Error(`Unknown fixed host class: ${classId}`);
  }

  const entry = entriesById?.[`host_class_${classId}`];
  const stats = entry?.stats;

  const bodyHp = stats?.['body_hp'];
  const ego = stats?.['ego'];
  const mapDrive = stats?.['map_drive'];

  return FightHostConfigSchema.parse({
    id: base.id,
    classId: base.classId,
    name: base.name,
    maxHp: isFinitePositive(bodyHp) ? fromNumber(bodyHp) : base.maxHp,
    ego: isFiniteNonNegative(ego) ? Math.trunc(ego) : base.ego,
    mapDrive: isFiniteNonNegative(mapDrive) ? Math.trunc(mapDrive) : base.mapDrive,
    parryStyle: base.parryStyle,
    trayBonus: base.trayBonus,
    traits: [...base.traits],
  });
}

// Returns all 3 fixed hosts in canonical display order with any content overrides applied.
export function listFixedHosts(
  entriesById?: Readonly<Record<string, ContentEntryLike>>,
): FightHostConfig[] {
  return FIXED_HOST_CLASS_ORDER.map((classId) => getFixedHostByClass(classId, entriesById));
}

// Returns a validated Grave Goblin config, applying HP and intent damage overrides
// from the 'enemy_grave_goblin' content entry when present.
export function getGraveGoblinConfig(
  entriesById?: Readonly<Record<string, ContentEntryLike>>,
): FightEnemyConfig {
  const stats = entriesById?.['enemy_grave_goblin']?.stats;
  const hpStat = stats?.['hp'];

  const intentCycle = DEFAULT_GRAVE_GOBLIN.intentCycle.map((intent, index) => {
    const statKey = GRAVE_GOBLIN_INTENT_STAT_KEYS[index];
    const overrideAmount = statKey !== undefined ? stats?.[statKey] : undefined;
    return {
      name: intent.name,
      amount: isFiniteNonNegative(overrideAmount) ? fromNumber(overrideAmount) : intent.amount,
      telegraph: intent.telegraph,
      warning: intent.warning,
    };
  });

  return FightEnemyConfigSchema.parse({
    id: DEFAULT_GRAVE_GOBLIN.id,
    name: DEFAULT_GRAVE_GOBLIN.name,
    maxHp: isFinitePositive(hpStat) ? fromNumber(hpStat) : DEFAULT_GRAVE_GOBLIN.maxHp,
    intentCycle,
  });
}

// Returns the starting die face count from the 'die_memory_d6' content entry
// when valid, falling back to DEFAULT_STARTING_DIE_FACES.
export function getStartingDieFaces(
  entriesById?: Readonly<Record<string, ContentEntryLike>>,
): BigNum {
  const faces = entriesById?.['die_memory_d6']?.stats?.['faces'];
  if (typeof faces === 'number' && Number.isFinite(faces) && faces >= 1) {
    return fromNumber(Math.trunc(faces));
  }
  return fromNumber(DEFAULT_STARTING_DIE_FACES);
}

// Pure lookup returning the enemy's intent for a 1-based turn number.
export function getEnemyIntentForTurn(enemy: FightEnemyConfig, turn: number): EnemyIntent {
  const clampedTurn = Number.isFinite(turn) ? Math.max(1, Math.trunc(turn)) : 1;
  const index = (clampedTurn - 1) % enemy.intentCycle.length;
  const intent = enemy.intentCycle[index];
  if (!intent) {
    throw new Error(`Enemy "${enemy.id}" has an empty intentCycle`);
  }
  return intent;
}
