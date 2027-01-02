// Content adapter for fight hosts, enemies, and starting dice defaults.
// Isolates all content entry lookups (by id and stat name) in one place so
// future schema changes only require updating this module.

import { z } from 'zod';
import {
  BIG_ONE,
  BigNumSchema,
  compareBigNum,
  floorBigNum,
  fromNumber,
  isValidBigNum,
  type BigNum,
} from './bigNum.ts';

// --- Schemas & Types ---

export const ParryStyleIdSchema = z.enum([
  'parry_brace',
  'parry_slip',
  'parry_deflect',
  'parry_ward',
]);
export type ParryStyleId = z.infer<typeof ParryStyleIdSchema>;

export const TrayBonusIdSchema = z.enum([
  'tray_warrior_heavy_swing',
  'tray_thief_quick_hands',
  'tray_ranger_steady_guard',
  'tray_sorceress_spell_edge',
]);
export type TrayBonusId = z.infer<typeof TrayBonusIdSchema>;

export const HostTraitIdSchema = z.enum([
  'trait_hardy',
  'trait_steady_hand',
  'trait_blooded',
  'trait_frail',
  'trait_reckless',
  'trait_scarred_grip',
]);
export type HostTraitId = z.infer<typeof HostTraitIdSchema>;

export const GhostPassiveIdSchema = z.enum([
  'passive_warrior_tempered',
  'passive_thief_opportunist',
  'passive_ranger_watchful',
  'passive_sorceress_wards',
]);
export type GhostPassiveId = z.infer<typeof GhostPassiveIdSchema>;

export const HostClassIdSchema = z.enum(['warrior', 'thief', 'sorceress']);
export type HostClassId = z.infer<typeof HostClassIdSchema>;

export const AllHostClassIdSchema = z.enum(['warrior', 'thief', 'ranger', 'sorceress']);
export type AllHostClassId = z.infer<typeof AllHostClassIdSchema>;

export const EnemyMoveEffectSchema = z.strictObject({
  multiHit: z.number().int().min(2).optional(),
  acidSteel: z.number().int().min(1).optional(),
  bleed: z.number().int().min(1).optional(),
  siphonHeal: z.number().int().min(1).optional(),
  fortifyArmor: z.number().int().min(1).optional(),
  rustFace: z.number().int().min(1).optional(),
});
export type EnemyMoveEffect = z.infer<typeof EnemyMoveEffectSchema>;

export const EnemyPassiveEffectsSchema = z.strictObject({
  flatArmor: z.number().int().min(1).optional(),
  glassShield: z.number().int().min(1).optional(),
  thorns: z.number().int().min(1).optional(),
  regenPerTurn: z.number().int().min(1).optional(),
});
export type EnemyPassiveEffects = z.infer<typeof EnemyPassiveEffectsSchema>;

export const EnemyIntentSchema = z.strictObject({
  name: z.string().min(1),
  amount: BigNumSchema,
  telegraph: z.string().min(1),
  warning: z.string().nullable(),
  effect: EnemyMoveEffectSchema.optional(),
});
export type EnemyIntent = z.infer<typeof EnemyIntentSchema>;

export const FightHostConfigSchema = z.strictObject({
  id: z.string().min(1),
  classId: AllHostClassIdSchema,
  name: z.string().min(1),
  maxHp: BigNumSchema,
  ego: z.number().int().min(0),
  mapDrive: z.number().int().min(0),
  parryStyle: ParryStyleIdSchema,
  trayBonus: TrayBonusIdSchema,
  traits: z.array(HostTraitIdSchema),
});
export type FightHostConfig = z.infer<typeof FightHostConfigSchema>;

export const FightEnemyTargetSchema = z.enum(['host', 'steel']);
export type FightEnemyTarget = z.infer<typeof FightEnemyTargetSchema>;

export const FightEnemyConfigSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  maxHp: BigNumSchema,
  target: FightEnemyTargetSchema.optional(),
  effects: EnemyPassiveEffectsSchema.optional(),
  intentCycle: z.array(EnemyIntentSchema).min(1),
});
export type FightEnemyConfig = z.infer<typeof FightEnemyConfigSchema>;

export const WhetstoneConfigSchema = z.strictObject({
  runeId: z.literal('rune_warrior_whetstone'),
  facesPerHit: z.number().int().min(1),
  maxGainsPerFight: z.number().int().min(0),
});
export type WhetstoneConfig = z.infer<typeof WhetstoneConfigSchema>;

export const TwinMemoryConfigSchema = z.strictObject({
  runeId: z.literal('rune_thief_twin'),
  minFace: z.number().int().min(1),
  copies: z.number().int().min(1),
  maxCopiesPerTurn: z.number().int().min(1),
});
export type TwinMemoryConfig = z.infer<typeof TwinMemoryConfigSchema>;

export const EchoRuneConfigSchema = z.strictObject({
  runeId: z.literal('rune_sorceress_echo'),
  echoes: z.number().int().min(1),
});
export type EchoRuneConfig = z.infer<typeof EchoRuneConfigSchema>;

export interface ContentEntryLike {
  id: string;
  name?: string;
  faces?: BigNum | number;
  enemy?: {
    hp: number;
    target?: 'host' | 'steel';
    intents: ReadonlyArray<{
      name: string;
      amount: number;
      telegraph?: string;
      warning?: string;
    }>;
  };
  hostClass?: {
    class: string;
    hp: number;
    ego: number;
    mapDrive: number;
    startLevel?: number;
    startXp?: number;
    parryStyle: string;
    trayBonus: string;
    passive?: string;
  };
  rune?: {
    socket: string;
    effect: {
      kind: string;
      facesPerHit?: number;
      maxGainsPerFight?: number;
      minFace?: number;
      copies?: number;
      maxCopiesPerTurn?: number;
      echoes?: number;
    };
  };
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
  target: 'host',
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
  target: 'host',
  intentCycle: [
    { name: 'Strike', amount: fromNumber(4), telegraph: 'strike', warning: null },
    { name: 'Heavy Strike', amount: fromNumber(6), telegraph: 'heavy', warning: null },
  ],
};

export const DEFAULT_ACID_OOZE: FightEnemyConfig = {
  id: 'enemy_acid_ooze',
  name: 'Acid Ooze',
  maxHp: fromNumber(30),
  target: 'steel',
  intentCycle: [
    { name: 'Acid', amount: fromNumber(3), telegraph: 'hiss', warning: 'HITS STEEL' },
  ],
};

export const DEFAULT_WHETSTONE_CONFIG: WhetstoneConfig = {
  runeId: 'rune_warrior_whetstone',
  facesPerHit: 1,
  maxGainsPerFight: 6,
};

export const DEFAULT_TWIN_MEMORY_CONFIG: TwinMemoryConfig = {
  runeId: 'rune_thief_twin',
  minFace: 5,
  copies: 1,
  maxCopiesPerTurn: 1,
};

export const DEFAULT_ECHO_RUNE_CONFIG: EchoRuneConfig = {
  runeId: 'rune_sorceress_echo',
  echoes: 1,
};

// --- Internal Helpers ---

const FIXED_HOST_CLASS_ORDER: readonly HostClassId[] = ['warrior', 'thief', 'sorceress'];
const FIXED_HOST_ENTRY_IDS: Readonly<Record<HostClassId, string>> = {
  warrior: 'host_brannoc',
  thief: 'host_sella',
  sorceress: 'host_vesna',
};
const GRAVE_GOBLIN_INTENT_STAT_KEYS = ['stab', 'feint', 'lunge'] as const;

function isFinitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

// --- Adapter Functions ---

// Returns a validated host config for the given class, preferring structured
// `hostClass` fields (from `host_<name>` or `host_class_<class>`) and falling
// back to legacy numeric `stats` and locked defaults.
export function getFixedHostByClass(
  classId: HostClassId,
  entriesById?: Readonly<Record<string, ContentEntryLike>>,
): FightHostConfig {
  const base = FIXED_HOSTS.find((host) => host.classId === classId);
  if (!base) {
    throw new Error(`Unknown fixed host class: ${classId}`);
  }

  const fixedEntry = entriesById?.[FIXED_HOST_ENTRY_IDS[classId]];
  const classEntry = entriesById?.[`host_class_${classId}`];
  const hostClass = fixedEntry?.hostClass ?? classEntry?.hostClass;
  const stats = fixedEntry?.stats ?? classEntry?.stats;

  const hpVal = hostClass?.hp ?? stats?.['body_hp'];
  const egoVal = hostClass?.ego ?? stats?.['ego'];
  const mapDriveVal = hostClass?.mapDrive ?? stats?.['map_drive'];
  const parryParsed = hostClass ? ParryStyleIdSchema.safeParse(hostClass.parryStyle) : null;
  const trayParsed = hostClass ? TrayBonusIdSchema.safeParse(hostClass.trayBonus) : null;

  return FightHostConfigSchema.parse({
    id: fixedEntry?.id ?? base.id,
    classId: base.classId,
    name: fixedEntry?.name && fixedEntry.name.length > 0 ? fixedEntry.name : base.name,
    maxHp: isFinitePositive(hpVal) ? fromNumber(hpVal) : base.maxHp,
    ego: isFiniteNonNegative(egoVal) ? Math.trunc(egoVal) : base.ego,
    mapDrive: isFiniteNonNegative(mapDriveVal) ? Math.trunc(mapDriveVal) : base.mapDrive,
    parryStyle: parryParsed?.success ? parryParsed.data : base.parryStyle,
    trayBonus: trayParsed?.success ? trayParsed.data : base.trayBonus,
    traits: [...base.traits],
  });
}

// Returns all 3 fixed hosts in canonical display order with any content overrides applied.
export function listFixedHosts(
  entriesById?: Readonly<Record<string, ContentEntryLike>>,
): FightHostConfig[] {
  return FIXED_HOST_CLASS_ORDER.map((classId) => getFixedHostByClass(classId, entriesById));
}

// Returns a validated Grave Goblin config, preferring the structured `enemy`
// field from `enemy_grave_goblin` and falling back to legacy `stats` and locked defaults.
export function getGraveGoblinConfig(
  entriesById?: Readonly<Record<string, ContentEntryLike>>,
): FightEnemyConfig {
  const entry = entriesById?.['enemy_grave_goblin'];
  if (entry?.enemy && entry.enemy.intents.length > 0) {
    const intentCycle = entry.enemy.intents.map((intent, index) => {
      const fallback = DEFAULT_GRAVE_GOBLIN.intentCycle[index];
      const telegraph = intent.telegraph && intent.telegraph.length > 0
        ? intent.telegraph
        : (fallback?.telegraph ?? intent.name.toLowerCase());
      return {
        name: intent.name,
        amount: fromNumber(Math.max(0, Math.trunc(intent.amount))),
        telegraph,
        warning: intent.warning ?? null,
      };
    });
    return FightEnemyConfigSchema.parse({
      id: entry.id,
      name: entry.name && entry.name.length > 0 ? entry.name : DEFAULT_GRAVE_GOBLIN.name,
      maxHp: isFinitePositive(entry.enemy.hp) ? fromNumber(entry.enemy.hp) : DEFAULT_GRAVE_GOBLIN.maxHp,
      target: entry.enemy.target ?? 'host',
      intentCycle,
    });
  }

  const stats = entry?.stats;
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
    target: 'host',
    intentCycle,
  });
}

// Returns a validated Acid Ooze config (ENG-S1), reading structured `enemy` from `enemy_acid_ooze`.
export function getAcidOozeConfig(
  entriesById?: Readonly<Record<string, ContentEntryLike>>,
): FightEnemyConfig {
  const entry = entriesById?.['enemy_acid_ooze'];
  if (entry?.enemy && entry.enemy.intents.length > 0) {
    const intentCycle = entry.enemy.intents.map((intent, index) => {
      const fallback = DEFAULT_ACID_OOZE.intentCycle[index];
      const telegraph = intent.telegraph && intent.telegraph.length > 0
        ? intent.telegraph
        : (fallback?.telegraph ?? intent.name.toLowerCase());
      return {
        name: intent.name,
        amount: fromNumber(Math.max(0, Math.trunc(intent.amount))),
        telegraph,
        warning: intent.warning ?? fallback?.warning ?? null,
      };
    });
    return FightEnemyConfigSchema.parse({
      id: entry.id,
      name: entry.name && entry.name.length > 0 ? entry.name : DEFAULT_ACID_OOZE.name,
      maxHp: isFinitePositive(entry.enemy.hp) ? fromNumber(entry.enemy.hp) : DEFAULT_ACID_OOZE.maxHp,
      target: entry.enemy.target ?? 'steel',
      intentCycle,
    });
  }
  return FightEnemyConfigSchema.parse(DEFAULT_ACID_OOZE);
}

// Returns the Whetstone edge-socket rune parameters from `rune_warrior_whetstone` (ENG-S4).
export function getWhetstoneConfig(
  entriesById?: Readonly<Record<string, ContentEntryLike>>,
): WhetstoneConfig {
  const entry = entriesById?.['rune_warrior_whetstone'];
  const eff = entry?.rune?.effect.kind === 'grow_die' ? entry.rune.effect : undefined;
  const facesPerHit = eff?.facesPerHit ?? entry?.stats?.['faces_per_hit'];
  const maxGainsPerFight = eff?.maxGainsPerFight ?? entry?.stats?.['face_gains_per_fight'];
  return WhetstoneConfigSchema.parse({
    runeId: 'rune_warrior_whetstone',
    facesPerHit: isFinitePositive(facesPerHit) ? Math.trunc(facesPerHit) : DEFAULT_WHETSTONE_CONFIG.facesPerHit,
    maxGainsPerFight: isFiniteNonNegative(maxGainsPerFight)
      ? Math.trunc(maxGainsPerFight)
      : DEFAULT_WHETSTONE_CONFIG.maxGainsPerFight,
  });
}

// Returns the Twin Memory edge-socket copy rune parameters from `rune_thief_twin` (NEXT-03).
export function getTwinMemoryConfig(
  entriesById?: Readonly<Record<string, ContentEntryLike>>,
): TwinMemoryConfig {
  const entry = entriesById?.['rune_thief_twin'];
  const eff = entry?.rune?.effect.kind === 'copy_die' ? entry.rune.effect : undefined;
  const minFace = eff?.minFace ?? entry?.stats?.['copy_min_face'];
  const copies = eff?.copies ?? entry?.stats?.['copies'];
  const maxCopiesPerTurn = eff?.maxCopiesPerTurn ?? entry?.stats?.['copies_per_turn'];
  return TwinMemoryConfigSchema.parse({
    runeId: 'rune_thief_twin',
    minFace: isFinitePositive(minFace) ? Math.trunc(minFace) : DEFAULT_TWIN_MEMORY_CONFIG.minFace,
    copies: isFinitePositive(copies) ? Math.trunc(copies) : DEFAULT_TWIN_MEMORY_CONFIG.copies,
    maxCopiesPerTurn: isFinitePositive(maxCopiesPerTurn)
      ? Math.trunc(maxCopiesPerTurn)
      : DEFAULT_TWIN_MEMORY_CONFIG.maxCopiesPerTurn,
  });
}

// Returns the Echo edge-socket rune parameters from `rune_sorceress_echo` (NEXT-03).
export function getEchoRuneConfig(
  entriesById?: Readonly<Record<string, ContentEntryLike>>,
): EchoRuneConfig {
  const entry = entriesById?.['rune_sorceress_echo'];
  const eff = entry?.rune?.effect.kind === 'echo_die' ? entry.rune.effect : undefined;
  const echoes = eff?.echoes ?? entry?.stats?.['echoes'];
  return EchoRuneConfigSchema.parse({
    runeId: 'rune_sorceress_echo',
    echoes: isFinitePositive(echoes) ? Math.trunc(echoes) : DEFAULT_ECHO_RUNE_CONFIG.echoes,
  });
}

/** Converts an ENG-03 GeneratedHost-shaped object into a validated FightHostConfig. */
export function toFightHostConfig(generated: {
  classEntryId: string;
  classId: AllHostClassId;
  name: string;
  maxHp: number;
  ego: number;
  mapDrive: number;
  parryStyle: string;
  trayBonus: string;
  traits: ReadonlyArray<{ id: string }>;
}): FightHostConfig {
  const traits: HostTraitId[] = [];
  for (const t of generated.traits) {
    const parsed = HostTraitIdSchema.safeParse(t.id);
    if (parsed.success) traits.push(parsed.data);
  }
  return FightHostConfigSchema.parse({
    id: generated.classEntryId,
    classId: generated.classId,
    name: generated.name,
    maxHp: fromNumber(Math.max(1, Math.trunc(generated.maxHp))),
    ego: Math.max(0, Math.trunc(generated.ego)),
    mapDrive: Math.max(0, Math.trunc(generated.mapDrive)),
    parryStyle: ParryStyleIdSchema.parse(generated.parryStyle),
    trayBonus: TrayBonusIdSchema.parse(generated.trayBonus),
    traits,
  });
}

// Returns the starting die face count from the structured `faces` field (or
// legacy `stats.faces`) on `die_memory_d6`, falling back to DEFAULT_STARTING_DIE_FACES.
export function getStartingDieFaces(
  entriesById?: Readonly<Record<string, ContentEntryLike>>,
): BigNum {
  const entry = entriesById?.['die_memory_d6'];
  const rawFaces = entry?.faces;
  if (rawFaces !== undefined) {
    if (typeof rawFaces === 'number' && Number.isFinite(rawFaces) && rawFaces >= 1) {
      return fromNumber(Math.trunc(rawFaces));
    }
    if (typeof rawFaces === 'object' && rawFaces !== null && isValidBigNum(rawFaces)) {
      const floored = floorBigNum(rawFaces);
      if (compareBigNum(floored, BIG_ONE) >= 0) {
        return floored;
      }
    }
  }
  const legacyFaces = entry?.stats?.['faces'];
  if (typeof legacyFaces === 'number' && Number.isFinite(legacyFaces) && legacyFaces >= 1) {
    return fromNumber(Math.trunc(legacyFaces));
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
