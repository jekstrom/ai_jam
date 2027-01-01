/**
 * Pure core progression systems for PIP — the Sword:
 * - ENG-S5: Host Levels & XP (SLICE.md §5.6)
 * - ENG-S2: Floor Mode, Death Notches & Stackable Ghost Traits (SLICE.md §5.3)
 * - ENG-S3: Map Whisper & Suspicion (SLICE.md §5.5)
 * - ENG-S6: Shrine of Mercy & Alignment [-10, +10] with Blade Tint (SLICE.md §5.7)
 */
import { z } from 'zod';
import {
  BIG_ZERO,
  compareBigNum,
  fromNumber,
  mulBigNum,
  type BigNum,
} from './bigNum.ts';
import {
  FightDieSchema,
  type FightDie,
} from './fightResolver.ts';
import { getGuardConfig, type GuardId } from './guards.ts';
import {
  GeneratedHostClassIdSchema,
  GeneratedHostSchema,
  generateHostCandidates,
  type GeneratedHost,
  type HostGeneratorContent,
} from './hostGenerator.ts';
import type { RunSeed } from './runStreams.ts';

// ============================================================================
// ENG-S5: Host Levels & XP
// ============================================================================

export const HOST_MIN_LEVEL = 1;
export const HOST_MAX_LEVEL = 20;

export const GhostTraitTierSchema = z.enum([
  'faint',
  'tier_2',
  'tier_3',
  'tier_4',
  'legendary',
]);
export type GhostTraitTier = z.infer<typeof GhostTraitTierSchema>;

export const HostProgressionResultSchema = z.strictObject({
  level: z.number().int().min(HOST_MIN_LEVEL).max(HOST_MAX_LEVEL),
  xp: z.number().int().min(0),
  xpToNext: z.number().int().min(1),
  maxHp: z.number().int().min(1),
  hp: z.number().int().min(0),
  levelsGained: z.number().int().min(0),
  hpGained: z.number().int().min(0),
});
export type HostProgressionResult = z.infer<typeof HostProgressionResultSchema>;

/** XP required to advance from `level` to `level + 1`: `10 + 5 * (L - 1)`. */
export function xpToNextLevel(level: number): number {
  const clamped = Math.max(HOST_MIN_LEVEL, Math.min(HOST_MAX_LEVEL, Math.trunc(level)));
  return 10 + 5 * (clamped - 1);
}

/** XP awarded to the surviving host for winning a fight on `floor`: `8 + 4 * floor`. */
export function xpForWonFight(floor: number): number {
  const validFloor = Math.max(1, Math.trunc(floor));
  return 8 + 4 * validFloor;
}

/** Host max HP at `level` based on level-1 `baseMaxHp`: `floor(baseMaxHp * (1 + 0.08 * (L - 1)))`. */
export function maxHpForLevel(baseMaxHp: number, level: number): number {
  const base = Math.max(1, Math.trunc(baseMaxHp));
  const clampedLevel = Math.max(HOST_MIN_LEVEL, Math.min(HOST_MAX_LEVEL, Math.trunc(level)));
  return Math.max(1, Math.floor(base * (1 + 0.08 * (clampedLevel - 1))));
}

/** Maps a dead host's level to the inherited Ghost Trait tier (SLICE.md §5.6). */
export function ghostTraitTierForLevel(level: number): GhostTraitTier {
  const l = Math.max(HOST_MIN_LEVEL, Math.min(HOST_MAX_LEVEL, Math.trunc(level)));
  if (l >= 20) return 'legendary';
  if (l >= 15) return 'tier_4';
  if (l >= 10) return 'tier_3';
  if (l >= 5) return 'tier_2';
  return 'faint';
}

/**
 * Applies `xpGained` deterministically to a host, resolving multiple sequential
 * level-ups in order and discarding excess XP at level 20.
 */
export function awardHostXp(input: {
  baseMaxHp: number;
  currentHp: number;
  level: number;
  xp: number;
  xpGained: number;
}): HostProgressionResult {
  const baseMaxHp = Math.max(1, Math.trunc(input.baseMaxHp));
  let level = Math.max(HOST_MIN_LEVEL, Math.min(HOST_MAX_LEVEL, Math.trunc(input.level)));
  let maxHp = maxHpForLevel(baseMaxHp, level);
  let hp = Math.max(0, Math.min(maxHp, Math.trunc(input.currentHp)));
  let xp = level >= HOST_MAX_LEVEL ? 0 : Math.max(0, Math.trunc(input.xp));
  const gain = Math.max(0, Math.trunc(input.xpGained));

  if (level < HOST_MAX_LEVEL) {
    xp += gain;
  }

  let levelsGained = 0;
  let hpGained = 0;

  while (level < HOST_MAX_LEVEL) {
    const cost = xpToNextLevel(level);
    if (xp < cost) break;
    xp -= cost;
    level += 1;
    levelsGained += 1;
    const nextMaxHp = maxHpForLevel(baseMaxHp, level);
    const deltaHp = Math.max(0, nextMaxHp - maxHp);
    maxHp = nextMaxHp;
    hp = Math.min(maxHp, hp + deltaHp);
    hpGained += deltaHp;
  }

  if (level >= HOST_MAX_LEVEL) {
    xp = 0;
  }

  return HostProgressionResultSchema.parse({
    level,
    xp,
    xpToNext: xpToNextLevel(level),
    maxHp,
    hp,
    levelsGained,
    hpGained,
  });
}

// ============================================================================
// ENG-S2: Floor Mode, Death Notches & Stackable Ghost Traits
// ============================================================================

export const GhostTraitSchema = z.strictObject({
  passiveId: z.string().min(1),
  sourceHostName: z.string().min(1),
  sourceClassId: GeneratedHostClassIdSchema,
  sourceLevel: z.number().int().min(HOST_MIN_LEVEL).max(HOST_MAX_LEVEL),
  tier: GhostTraitTierSchema,
});
export type GhostTrait = z.infer<typeof GhostTraitSchema>;

export const FloorModeStateSchema = z.strictObject({
  deathNotches: z.number().int().min(0),
  ghostTraits: z.array(GhostTraitSchema),
  candidates: z.array(GeneratedHostSchema).min(1),
  nextCandidateIndex: z.number().int().min(0),
});
export type FloorModeState = z.infer<typeof FloorModeStateSchema>;

export interface FloorModeEntryResult {
  floorMode: FloorModeState;
  inheritedTrait: GhostTrait;
  steel: BigNum;
  dice: FightDie[];
  edgeRuneId: string | null;
}

/**
 * Transitions Pip into Floor Mode after a host falls while steel > 0 (SLICE.md §5.3):
 * - No steel penalty, no gift die, dice pool (with face counts) and runes stay intact.
 * - Increments Death Notches by 1 and appends dead host's class passive to Ghost Traits.
 * - Generates `candidateCount` (default 3; 4 with Night-Bird Wings guard) new host candidates.
 */
export function enterFloorMode(input: {
  seed: RunSeed;
  deadHost: Pick<GeneratedHost, 'name' | 'classId' | 'classPassive' | 'level'>;
  steel: BigNum;
  dice: readonly FightDie[];
  edgeRuneId: string | null;
  deathNotches: number;
  ghostTraits: readonly GhostTrait[];
  nextCandidateIndex: number;
  guardId?: GuardId;
  candidateCount?: number;
  content: HostGeneratorContent;
}): FloorModeEntryResult {
  if (compareBigNum(input.steel, BIG_ZERO) <= 0) {
    throw new Error('Cannot enter Floor Mode when Pip steel is 0 (shatter takes precedence).');
  }

  const defaultCandidates = input.guardId ? getGuardConfig(input.guardId).floorModeCandidates : 3;
  const candidateCount = Math.max(1, Math.trunc(input.candidateCount ?? defaultCandidates));
  const inheritedTrait: GhostTrait = GhostTraitSchema.parse({
    passiveId: input.deadHost.classPassive,
    sourceHostName: input.deadHost.name,
    sourceClassId: input.deadHost.classId,
    sourceLevel: Math.max(HOST_MIN_LEVEL, Math.min(HOST_MAX_LEVEL, Math.trunc(input.deadHost.level))),
    tier: ghostTraitTierForLevel(input.deadHost.level),
  });

  const candidates = generateHostCandidates(input.seed, candidateCount, input.content, {
    startIndex: input.nextCandidateIndex,
  });

  const floorMode: FloorModeState = FloorModeStateSchema.parse({
    deathNotches: Math.max(0, Math.trunc(input.deathNotches)) + 1,
    ghostTraits: [...input.ghostTraits, inheritedTrait],
    candidates,
    nextCandidateIndex: Math.max(0, Math.trunc(input.nextCandidateIndex)) + candidates.length,
  });

  const preservedDice: FightDie[] = input.dice.map((d) =>
    FightDieSchema.parse({
      id: d.id,
      faces: d.faces,
      rolledValue: null,
      tray: 'attack',
    }),
  );

  return {
    floorMode,
    inheritedTrait,
    steel: input.steel,
    dice: preservedDice,
    edgeRuneId: input.edgeRuneId,
  };
}

/** Picks a replacement host from Floor Mode candidates at full HP. */
export function pickFloorModeCandidate(
  floorMode: FloorModeState,
  candidateIndex: number,
): {
  host: GeneratedHost;
  deathNotches: number;
  ghostTraits: GhostTrait[];
  nextCandidateIndex: number;
} {
  if (!Number.isInteger(candidateIndex) || candidateIndex < 0 || candidateIndex >= floorMode.candidates.length) {
    throw new RangeError(`Floor Mode candidate index ${String(candidateIndex)} is out of bounds.`);
  }
  const chosen = floorMode.candidates[candidateIndex];
  return {
    host: {
      ...chosen,
      hp: chosen.maxHp,
    },
    deathNotches: floorMode.deathNotches,
    ghostTraits: floorMode.ghostTraits.slice(),
    nextCandidateIndex: floorMode.nextCandidateIndex,
  };
}

// ============================================================================
// ENG-S3: Map Whisper & Suspicion
// ============================================================================

export const MAX_SUSPICION = 3;

export const SuspicionStateSchema = z.strictObject({
  suspicion: z.number().int().min(0).max(MAX_SUSPICION),
  whisperUsedThisFloor: z.boolean(),
});
export type SuspicionState = z.infer<typeof SuspicionStateSchema>;

export function createSuspicionState(): SuspicionState {
  return { suspicion: 0, whisperUsedThisFloor: false };
}

/** Whispers once per floor, raising Suspicion by 1 up to MAX_SUSPICION (3). */
export function applyMapWhisper(state: SuspicionState): { state: SuspicionState; applied: boolean } {
  const parsed = SuspicionStateSchema.parse(state);
  if (parsed.whisperUsedThisFloor) {
    return { state: parsed, applied: false };
  }
  return {
    state: {
      suspicion: Math.min(MAX_SUSPICION, parsed.suspicion + 1),
      whisperUsedThisFloor: true,
    },
    applied: true,
  };
}

/** Resets per-floor whisper availability when entering the next floor. */
export function advanceFloorSuspicion(state: SuspicionState): SuspicionState {
  const parsed = SuspicionStateSchema.parse(state);
  return {
    suspicion: parsed.suspicion,
    whisperUsedThisFloor: false,
  };
}

// ============================================================================
// ENG-S6: Shrine of Mercy & Alignment
// ============================================================================

export const ALIGNMENT_MIN = -10;
export const ALIGNMENT_MAX = 10;

export const BladeTintSchema = z.enum(['vow', 'neutral', 'devour']);
export type BladeTint = z.infer<typeof BladeTintSchema>;

export type ShrineCostLike =
  | { kind: 'none' }
  | { kind: 'dice_percent'; percent: number; minDice?: number; keepMinDice?: number }
  | { kind: 'host_hp_percent'; percent: number; minHp?: number }
  | { kind: 'steel_flat'; amount: number; minSteelLeft?: number }
  | { kind: 'lose_host'; mode: 'release' | 'sacrifice'; deathNotches?: number; ghostTraitTierBonus?: number; ghostTraitMaxTier?: number; enterFloorMode?: true }
  | { kind: 'rune_count'; count?: number }
  | { kind: 'willpower_flat'; amount?: number }
  | { kind: 'ego_flat'; amount?: number };

export type ShrineEffectLike =
  | { kind: 'heal_host_full' }
  | { kind: 'multiply_dice_pool'; percent: number; newDieFaces?: number }
  | { kind: 'blessed_release'; ghostTraitTierBonus?: number; ghostTraitMaxTier?: number }
  | { kind: 'bind_host_drive'; overrideWillpowerCost?: number; overrideSuspicion?: number }
  | { kind: 'add_extra_shrines'; count?: number; finalFloorAddsToCurrent?: boolean }
  | { kind: 'repair_steel'; amount?: number; repairEntryId?: string }
  | { kind: 'multiply_die_faces'; targetDice?: number; multiplier?: number }
  | { kind: 'clear_suspicion'; setTo?: number }
  | { kind: 'gain_willpower'; amount?: number };

export interface ShrineOptionLike {
  id: string;
  label: string;
  alignment: 'good' | 'evil';
  alignmentDelta: number;
  narrative?: string;
  cost: ShrineCostLike;
  effect: ShrineEffectLike;
}

export interface ShrineResolutionInput {
  dice: readonly FightDie[];
  nextDieId: number;
  hostHp: number;
  hostMaxHp: number;
  steel: number;
  maxSteel?: number;
  alignment: number;
  /** Optional extended resources for Act 1-3 full shrines (ENG-C1/C3). */
  runeCount?: number;
  willpower?: number;
  hostEgo?: number;
  suspicion?: number;
  floor?: number;
  finalFloor?: number;
  targetDieIndex?: number;
}

export interface ShrineResolutionResult {
  dice: FightDie[];
  nextDieId: number;
  hostHp: number;
  hostMaxHp: number;
  steel: number;
  alignment: number;
  bladeTint: BladeTint;
  diceRemoved: number;
  diceAdded: number;
  enterFloorMode?: boolean;
  deathNotchesAdded?: number;
  ghostTraitTierBonus?: number;
  hostDriveLocked?: boolean;
  extraShrinesAdded?: number;
  extraShrinesTargetFloor?: number;
  runesConsumed?: number;
  willpowerAfter?: number;
  hostEgoAfter?: number;
  suspicionAfter?: number;
}

/** Selects the act's shrine table ID for floors 1-9 (SLICE.md §9.2). */
export function selectActShrineTable(floor: number): 'shrine_act_1' | 'shrine_act_2' | 'shrine_act_3' {
  const f = Math.max(1, Math.trunc(floor));
  if (f <= 3) return 'shrine_act_1';
  if (f <= 6) return 'shrine_act_2';
  return 'shrine_act_3';
}

/** Resolves which floor receives the Altar of the Old King's extra shrine (floor 9 -> current floor). */
export function resolveAltarExtraShrineFloor(currentFloor: number, finalFloor = 9): number {
  const f = Math.max(1, Math.trunc(currentFloor));
  const last = Math.max(1, Math.trunc(finalFloor));
  return f >= last ? f : f + 1;
}

export function clampAlignment(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(ALIGNMENT_MIN, Math.min(ALIGNMENT_MAX, Math.trunc(value)));
}

export function bladeTintForAlignment(alignment: number): BladeTint {
  const clamped = clampAlignment(alignment);
  if (clamped > 0) return 'vow';
  if (clamped < 0) return 'devour';
  return 'neutral';
}

export function computeShrineDiceCost(
  poolSize: number,
  cost: { percent: number; minDice?: number; keepMinDice?: number },
): number {
  const count = Math.max(0, Math.trunc(poolSize));
  const minDice = Math.max(1, Math.trunc(cost.minDice ?? 1));
  const keepMinDice = Math.max(1, Math.trunc(cost.keepMinDice ?? 1));
  const raw = Math.max(minDice, Math.floor((count * cost.percent) / 100));
  const maxRemovable = Math.max(0, count - keepMinDice);
  return Math.min(raw, maxRemovable);
}

/**
 * Checks whether the player can pay a shrine option's cost (SLICE.md §5.7, §9.2).
 * Mercy requires leaving at least 1 die after spending >= 1 die (unavailable with 1 die).
 */
export function canChooseShrineOption(
  option: ShrineOptionLike,
  state: Pick<ShrineResolutionInput, 'dice' | 'hostHp' | 'steel' | 'runeCount' | 'willpower' | 'hostEgo'>,
): boolean {
  switch (option.cost.kind) {
    case 'none':
      return true;
    case 'dice_percent': {
      const minDice = Math.max(1, Math.trunc(option.cost.minDice ?? 1));
      const keepMinDice = Math.max(1, Math.trunc(option.cost.keepMinDice ?? 1));
      return state.dice.length >= minDice + keepMinDice;
    }
    case 'host_hp_percent': {
      const minHp = Math.max(1, Math.trunc(option.cost.minHp ?? 1));
      return state.hostHp >= minHp;
    }
    case 'steel_flat': {
      const minSteelLeft = Math.max(1, Math.trunc(option.cost.minSteelLeft ?? 1));
      return state.steel - option.cost.amount >= minSteelLeft;
    }
    case 'lose_host':
      return state.hostHp > 0;
    case 'rune_count': {
      const needed = Math.max(1, Math.trunc(option.cost.count ?? 1));
      return (state.runeCount ?? 0) >= needed;
    }
    case 'willpower_flat': {
      const needed = Math.max(1, Math.trunc(option.cost.amount ?? 1));
      return (state.willpower ?? 0) >= needed;
    }
    case 'ego_flat': {
      const needed = Math.max(1, Math.trunc(option.cost.amount ?? 1));
      return (state.hostEgo ?? 0) >= needed;
    }
  }
}

/**
 * Applies any Shrine choice deterministically across all 5 full-run shrines (SLICE.md §5.7, §9.2).
 */
export function resolveShrineChoice(
  state: ShrineResolutionInput,
  option: ShrineOptionLike,
): ShrineResolutionResult {
  if (!canChooseShrineOption(option, state)) {
    throw new Error(`Shrine option "${option.id}" is unavailable: player cannot pay its cost.`);
  }

  let dice = state.dice.map((d) => ({ ...d }));
  let nextDieId = Math.max(
    Math.trunc(state.nextDieId),
    dice.reduce((m, d) => Math.max(m, d.id), 0) + 1,
  );
  const hostMaxHp = Math.max(1, Math.trunc(state.hostMaxHp));
  let hostHp = Math.max(0, Math.min(hostMaxHp, Math.trunc(state.hostHp)));
  let steel = Math.max(0, Math.trunc(state.steel));
  const maxSteel = state.maxSteel !== undefined ? Math.max(steel, Math.trunc(state.maxSteel)) : undefined;
  let diceRemoved = 0;
  let diceAdded = 0;

  let enterFloorMode: boolean | undefined;
  let deathNotchesAdded: number | undefined;
  let ghostTraitTierBonus: number | undefined;
  let hostDriveLocked: boolean | undefined;
  let extraShrinesAdded: number | undefined;
  let extraShrinesTargetFloor: number | undefined;
  let runesConsumed: number | undefined;
  let willpowerAfter: number | undefined = state.willpower;
  let hostEgoAfter: number | undefined = state.hostEgo;
  let suspicionAfter: number | undefined = state.suspicion;

  // 1. Apply cost
  switch (option.cost.kind) {
    case 'none':
      break;
    case 'dice_percent': {
      const removeCount = computeShrineDiceCost(dice.length, option.cost);
      if (removeCount < Math.max(1, Math.trunc(option.cost.minDice ?? 1))) {
        throw new Error(`Shrine option "${option.id}" cannot remove required dice while keeping minimum pool.`);
      }
      // Remove most recently added dice first (from the right end of join-order pool).
      dice = dice.slice(0, dice.length - removeCount);
      diceRemoved = removeCount;
      break;
    }
    case 'host_hp_percent': {
      const minHp = Math.max(1, Math.trunc(option.cost.minHp ?? 1));
      const reduced = Math.max(minHp, Math.floor((hostHp * option.cost.percent) / 100));
      hostHp = Math.min(hostHp, reduced);
      break;
    }
    case 'steel_flat': {
      const minSteelLeft = Math.max(1, Math.trunc(option.cost.minSteelLeft ?? 1));
      steel = Math.max(minSteelLeft, steel - Math.trunc(option.cost.amount));
      break;
    }
    case 'lose_host': {
      hostHp = 0;
      enterFloorMode = true;
      deathNotchesAdded = Math.max(0, Math.trunc(option.cost.deathNotches ?? 0));
      ghostTraitTierBonus = Math.max(0, Math.trunc(option.cost.ghostTraitTierBonus ?? 1));
      break;
    }
    case 'rune_count': {
      runesConsumed = Math.max(1, Math.trunc(option.cost.count ?? 1));
      break;
    }
    case 'willpower_flat': {
      const amt = Math.max(1, Math.trunc(option.cost.amount ?? 1));
      willpowerAfter = Math.max(0, Math.trunc(state.willpower ?? 0) - amt);
      break;
    }
    case 'ego_flat': {
      const amt = Math.max(1, Math.trunc(option.cost.amount ?? 1));
      hostEgoAfter = Math.max(0, Math.trunc(state.hostEgo ?? 0) - amt);
      break;
    }
  }

  // 2. Apply effect
  switch (option.effect.kind) {
    case 'heal_host_full': {
      hostHp = hostMaxHp;
      break;
    }
    case 'multiply_dice_pool': {
      const targetSize = Math.max(dice.length, Math.floor((dice.length * option.effect.percent) / 100));
      const toAdd = Math.max(0, targetSize - dice.length);
      const faces = fromNumber(Math.max(1, Math.trunc(option.effect.newDieFaces ?? 6)));
      for (let i = 0; i < toAdd; i += 1) {
        dice.push({
          id: nextDieId,
          faces,
          rolledValue: null,
          tray: 'attack',
        });
        nextDieId += 1;
      }
      diceAdded = toAdd;
      break;
    }
    case 'blessed_release': {
      enterFloorMode = true;
      deathNotchesAdded = 0;
      ghostTraitTierBonus = Math.max(1, Math.trunc(option.effect.ghostTraitTierBonus ?? 1));
      break;
    }
    case 'bind_host_drive': {
      hostDriveLocked = true;
      break;
    }
    case 'add_extra_shrines': {
      extraShrinesAdded = Math.max(1, Math.trunc(option.effect.count ?? 1));
      const floor = Math.max(1, Math.trunc(state.floor ?? 1));
      const finalFloor = Math.max(1, Math.trunc(state.finalFloor ?? 9));
      extraShrinesTargetFloor = option.effect.finalFloorAddsToCurrent === false
        ? floor + 1
        : resolveAltarExtraShrineFloor(floor, finalFloor);
      break;
    }
    case 'repair_steel': {
      const repair = Math.max(1, Math.trunc(option.effect.amount ?? 1));
      steel = maxSteel !== undefined ? Math.min(maxSteel, steel + repair) : steel + repair;
      break;
    }
    case 'multiply_die_faces': {
      const count = Math.max(1, Math.trunc(option.effect.targetDice ?? 1));
      const mult = fromNumber(Math.max(2, Math.trunc(option.effect.multiplier ?? 2)));
      const startIdx = Math.max(0, Math.min(dice.length - 1, Math.trunc(state.targetDieIndex ?? 0)));
      for (let i = 0; i < count && startIdx + i < dice.length; i += 1) {
        const idx = startIdx + i;
        dice[idx] = {
          ...dice[idx],
          faces: mulBigNum(dice[idx].faces, mult),
        };
      }
      break;
    }
    case 'clear_suspicion': {
      suspicionAfter = Math.max(0, Math.trunc(option.effect.setTo ?? 0));
      break;
    }
    case 'gain_willpower': {
      const gain = Math.max(1, Math.trunc(option.effect.amount ?? 2));
      willpowerAfter = Math.max(0, Math.trunc(willpowerAfter ?? 0) + gain);
      break;
    }
  }

  // 3. Apply alignment delta (clamped [-10, +10])
  const alignment = clampAlignment(state.alignment + option.alignmentDelta);

  return {
    dice,
    nextDieId,
    hostHp,
    hostMaxHp,
    steel,
    alignment,
    bladeTint: bladeTintForAlignment(alignment),
    diceRemoved,
    diceAdded,
    ...(enterFloorMode !== undefined ? { enterFloorMode } : {}),
    ...(deathNotchesAdded !== undefined ? { deathNotchesAdded } : {}),
    ...(ghostTraitTierBonus !== undefined ? { ghostTraitTierBonus } : {}),
    ...(hostDriveLocked !== undefined ? { hostDriveLocked } : {}),
    ...(extraShrinesAdded !== undefined ? { extraShrinesAdded } : {}),
    ...(extraShrinesTargetFloor !== undefined ? { extraShrinesTargetFloor } : {}),
    ...(runesConsumed !== undefined ? { runesConsumed } : {}),
    ...(willpowerAfter !== undefined ? { willpowerAfter } : {}),
    ...(hostEgoAfter !== undefined ? { hostEgoAfter } : {}),
    ...(suspicionAfter !== undefined ? { suspicionAfter } : {}),
  };
}
