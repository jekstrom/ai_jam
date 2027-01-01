/**
 * Pure-core Act 2/3 & Full-Run Systems for PIP — the Sword (docs/CONCEPT.md & docs/SLICE.md):
 *
 * 1. Four-Socket One-Way Rune Pipeline (Pommel -> Crossguard -> Edge -> Tip):
 *    - Pommel (`rune_pommel_median`): new dice enter with pool median face count.
 *    - Crossguard (`rune_crossguard_temper`): full parry adds +2 faces to each parried die.
 *    - Edge (`rune_warrior_whetstone`, `rune_thief_twin`, `rune_sorceress_echo`, `rune_edge_split`):
 *      grow/copy/echo/split at most once per step (never copying/splitting Monolith).
 *    - Tip (`rune_tip_crucible`, floor 4+): doubles faces on one target die once per fight.
 * 2. Jackpot Spill (floor 5+, at most once per floor):
 *    - 3 original dice whose starting rolls land in the same sixth of their faces spill
 *      12 extra dice per die in the pool (x13 total). Spilled dice never chain jackpots.
 * 3. Monolith Die (awarded end of floor 5, max 1 per run, usable once per fight):
 *    - Starts at pool max faces, resolves last in Attack tray, fixed x2 attack tray total.
 * 4. Host Level Perks (L4/8/12/16 slots, L5/10/15 perks I-III, L20 capstones & Legendary Ghost Traits)
 *    and Floor Mode scaled candidate level (`1 + floor(floor / 2)`).
 * 5. Campfire (full host heal, 0 steel), Rare Forge Steel Repair (Act 1: +2, Act 2/3: +3, 0 host heal),
 *    and Three Alignment Endings (+4 Vow / Mixed / -4 Devour) with Pip narration & ornate guard.
 */
import { z } from 'zod';
import {
  BIG_ONE,
  BIG_ZERO,
  BigNumSchema,
  addBigNum,
  compareBigNum,
  divBigNum,
  floorBigNum,
  fromNumber,
  maxBigNum,
  minBigNum,
  mulBigNum,
  subBigNum,
  toNumber,
  type BigNum,
} from './bigNum.ts';
import type { AllHostClassId } from './fightContentAdapter.ts';
import type { OrnateGuardId } from './guards.ts';
import {
  HOST_MAX_LEVEL,
  HOST_MIN_LEVEL,
  clampAlignment,
  ghostTraitTierForLevel,
  type GhostTraitTier,
} from './runProgression.ts';

const BIG_TWO = fromNumber(2);
const BIG_SIX = fromNumber(6);
const BIG_TWELVE = fromNumber(12);

export const MAX_SOCKET_TRIGGER_BUDGET = 64;
export const JACKPOT_MIN_FLOOR = 5;
export const JACKPOT_SPILL_MULTIPLIER = 12; // adds 12 dice per die in pool => x13 total
export const MONOLITH_AWARD_FLOOR = 5;
export const CRUCIBLE_MIN_FLOOR = 4;

// ============================================================================
// 1. Four-Socket One-Way Rune Pipeline (Pommel -> Crossguard -> Edge -> Tip)
// ============================================================================

export const SocketOrderSchema = z.enum(['pommel', 'crossguard', 'edge', 'tip']);
export type SocketSlot = z.infer<typeof SocketOrderSchema>;
export const SOCKET_EXECUTION_ORDER: readonly SocketSlot[] = ['pommel', 'crossguard', 'edge', 'tip'];

export interface PipelineDie {
  id: number;
  faces: BigNum;
  rolledValue: BigNum | null;
  tray: 'attack' | 'parry';
  isOriginal: boolean;
  isMonolith?: boolean;
  whetstoneGainsThisFight?: number;
}

export interface FourSocketLoadout {
  pommel: 'rune_pommel_median' | null;
  crossguard: 'rune_crossguard_temper' | null;
  edge: 'rune_warrior_whetstone' | 'rune_thief_twin' | 'rune_sorceress_echo' | 'rune_edge_split' | null;
  tip: 'rune_tip_crucible' | null;
}

export interface FourSocketRuneEntryLike {
  id: string;
  rune?: {
    socket: SocketSlot;
    effect: {
      kind: string;
      facesPerHit?: number;
      maxGainsPerFight?: number;
      minFace?: number;
      copies?: number;
      maxCopiesPerTurn?: number;
      echoes?: number;
      intoCount?: number;
      maxSplitsPerTurn?: number;
      facesOnFullParry?: number;
      multiplier?: number;
      minFloor?: number;
      maxUsesPerFight?: number;
    };
  };
}

export interface FourSocketStepInput {
  floor: number;
  dice: readonly PipelineDie[];
  nextDieId: number;
  loadout: FourSocketLoadout;
  fullParry: boolean;
  attackHit: boolean;
  enemyKilled: boolean;
  /** Number of new Memory Dice earned this turn (from kill/full parry/etc.). */
  newMemoryDiceEarned: number;
  /** Per-fight cap tracking for Whetstone and Crucible. */
  whetstoneTotalGainsUsed: number;
  whetstonePerDieLimit?: number;
  whetstonePerFightLimit?: number;
  crucibleUsedThisFight: boolean;
  /** Optional target die index for Crucible tip finisher (defaults to highest-face non-exhausted die). */
  crucibleTargetIndex?: number;
  /** Optional live content entries to override default rune numeric tuning from JSON. */
  entriesById?: Readonly<Record<string, FourSocketRuneEntryLike>>;
}

export interface FourSocketStepResult {
  dice: PipelineDie[];
  nextDieId: number;
  newDieEntryFaces: BigNum;
  echoBonusDamage: BigNum;
  diceAddedCount: number;
  whetstoneTotalGainsUsed: number;
  crucibleUsedThisFight: boolean;
  triggersFired: number;
  stagesExecuted: SocketSlot[];
}

/**
 * Computes the pool's exact median face count (lower median on even length).
 * Used by the Pommel rune so newly minted Memory Dice match the pool's median faces.
 */
export function computePoolMedianFaces(dice: readonly Pick<PipelineDie, 'faces'>[]): BigNum {
  if (dice.length === 0) return BIG_SIX;
  const sorted = dice.map((d) => maxBigNum(BIG_ONE, floorBigNum(d.faces))).sort(compareBigNum);
  const mid = Math.floor((sorted.length - 1) / 2);
  return sorted[mid];
}

/**
 * Executes Pip's 4 rune sockets strictly in one-way order:
 *   pommel -> crossguard -> edge -> tip
 * Enforces every CONCEPT.md guardrail: no retriggers, no infinite loops,
 * Monolith dice can never be copied or split, Crucible fires at most once per fight (floor 4+).
 */
export function runFourSocketPipeline(input: FourSocketStepInput): FourSocketStepResult {
  const dice: PipelineDie[] = input.dice.map((d) => ({ ...d }));
  let nextDieId = Math.max(
    Math.trunc(input.nextDieId),
    dice.reduce((m, d) => Math.max(m, d.id), 0) + 1,
  );
  let triggersFired = 0;
  const stagesExecuted: SocketSlot[] = [];

  // Stage 1: POMMEL (passive) — sets incoming face count for new dice.
  stagesExecuted.push('pommel');
  const newDieEntryFaces = input.loadout.pommel === 'rune_pommel_median'
    ? computePoolMedianFaces(dice)
    : BIG_SIX;
  if (input.loadout.pommel === 'rune_pommel_median') {
    triggersFired += 1;
  }

  // Stage 2: CROSSGUARD (on parry) — Temper adds facesOnFullParry (default +2) to each die that parried on a full parry.
  stagesExecuted.push('crossguard');
  if (input.loadout.crossguard === 'rune_crossguard_temper' && input.fullParry) {
    const temperEntry = input.entriesById?.['rune_crossguard_temper']?.rune?.effect;
    const temperGain = fromNumber(Math.max(1, Math.trunc(temperEntry?.facesOnFullParry ?? 2)));
    for (let i = 0; i < dice.length && triggersFired < MAX_SOCKET_TRIGGER_BUDGET; i += 1) {
      if (dice[i].tray === 'parry') {
        dice[i] = { ...dice[i], faces: addBigNum(dice[i].faces, temperGain) };
        triggersFired += 1;
      }
    }
  }

  // Stage 3: EDGE (on attack) — strictly single-pass, no retrigger chains, never copies/splits Monolith.
  stagesExecuted.push('edge');
  let echoBonusDamage = BIG_ZERO;
  let extraDiceFromEdge = 0;
  let whetstoneTotalGainsUsed = Math.max(0, Math.trunc(input.whetstoneTotalGainsUsed));
  const whetstonePerDieLimit = Math.max(1, Math.trunc(input.whetstonePerDieLimit ?? 3));
  const whetstonePerFightLimit = Math.max(0, Math.trunc(input.whetstonePerFightLimit ?? 6));

  const leftmostNonMonolithAttack = dice.find((d) => d.tray === 'attack' && !d.isMonolith && d.rolledValue !== null);
  const leftmostAttack = dice.find((d) => d.tray === 'attack' && d.rolledValue !== null);

  if (input.loadout.edge === 'rune_warrior_whetstone' && input.attackHit) {
    for (let i = 0; i < dice.length && triggersFired < MAX_SOCKET_TRIGGER_BUDGET; i += 1) {
      if (whetstoneTotalGainsUsed >= whetstonePerFightLimit) break;
      const d = dice[i];
      if (d.tray !== 'attack') continue;
      const usedForDie = d.whetstoneGainsThisFight ?? 0;
      if (usedForDie >= whetstonePerDieLimit) continue;
      dice[i] = {
        ...d,
        faces: addBigNum(d.faces, BIG_ONE),
        whetstoneGainsThisFight: usedForDie + 1,
      };
      whetstoneTotalGainsUsed += 1;
      triggersFired += 1;
    }
  } else if (input.loadout.edge === 'rune_thief_twin' && leftmostNonMonolithAttack?.rolledValue) {
    if (compareBigNum(leftmostNonMonolithAttack.rolledValue, fromNumber(5)) >= 0 && triggersFired < MAX_SOCKET_TRIGGER_BUDGET) {
      extraDiceFromEdge = 1;
      triggersFired += 1;
    }
  } else if (input.loadout.edge === 'rune_sorceress_echo' && leftmostAttack?.rolledValue) {
    if (triggersFired < MAX_SOCKET_TRIGGER_BUDGET) {
      echoBonusDamage = leftmostAttack.rolledValue;
      triggersFired += 1;
    }
  } else if (input.loadout.edge === 'rune_edge_split' && leftmostNonMonolithAttack?.rolledValue) {
    // Splits 1 non-monolith die into intoCount (default 2) dice (adds intoCount-1 dice; never cascades).
    const splitEntry = input.entriesById?.['rune_edge_split']?.rune?.effect;
    const minFace = Math.max(1, Math.trunc(splitEntry?.minFace ?? 4));
    const intoCount = Math.max(2, Math.min(4, Math.trunc(splitEntry?.intoCount ?? 2)));
    if (compareBigNum(leftmostNonMonolithAttack.rolledValue, fromNumber(minFace)) >= 0 && triggersFired < MAX_SOCKET_TRIGGER_BUDGET) {
      extraDiceFromEdge = intoCount - 1;
      triggersFired += 1;
    }
  }

  // Stage 4: TIP (finisher) — Crucible (floor 4+, once per fight) multiplies faces on one die on kill/finisher.
  stagesExecuted.push('tip');
  let crucibleUsedThisFight = input.crucibleUsedThisFight;
  const crucibleEntry = input.entriesById?.['rune_tip_crucible']?.rune?.effect;
  const crucibleMinFloor = Math.max(1, Math.trunc(crucibleEntry?.minFloor ?? CRUCIBLE_MIN_FLOOR));
  const crucibleMult = fromNumber(Math.max(2, Math.min(4, Math.trunc(crucibleEntry?.multiplier ?? 2))));
  if (
    input.loadout.tip === 'rune_tip_crucible' &&
    input.floor >= crucibleMinFloor &&
    !crucibleUsedThisFight &&
    input.enemyKilled &&
    dice.length > 0 &&
    triggersFired < MAX_SOCKET_TRIGGER_BUDGET
  ) {
    let targetIdx = input.crucibleTargetIndex ?? -1;
    if (targetIdx < 0 || targetIdx >= dice.length) {
      targetIdx = 0;
      for (let i = 1; i < dice.length; i += 1) {
        if (compareBigNum(dice[i].faces, dice[targetIdx].faces) > 0) targetIdx = i;
      }
    }
    dice[targetIdx] = {
      ...dice[targetIdx],
      faces: mulBigNum(dice[targetIdx].faces, crucibleMult),
    };
    crucibleUsedThisFight = true;
    triggersFired += 1;
  }

  // Materialize newly earned dice using Pommel's entry face count.
  const totalNewDice = Math.max(0, Math.trunc(input.newMemoryDiceEarned)) + extraDiceFromEdge;
  for (let i = 0; i < totalNewDice; i += 1) {
    dice.push({
      id: nextDieId,
      faces: newDieEntryFaces,
      rolledValue: null,
      tray: 'attack',
      isOriginal: false,
    });
    nextDieId += 1;
  }

  return {
    dice,
    nextDieId,
    newDieEntryFaces,
    echoBonusDamage,
    diceAddedCount: totalNewDice,
    whetstoneTotalGainsUsed,
    crucibleUsedThisFight,
    triggersFired,
    stagesExecuted,
  };
}

// ============================================================================
// 2. Jackpot Spill (Floor 5+, At Most Once Per Floor)
// ============================================================================

export interface JackpotSpillResult {
  triggered: boolean;
  matchingSixth: number | null;
  spilledDiceCount: BigNum;
  projectedPoolCount: BigNum;
  jackpotUsedThisFloor: boolean;
}

/**
 * Computes which sixth [0..5] a die's roll falls in using exact BigNum arithmetic
 * (works for both d6 and 1e100-face dice).
 */
export function rollSixthBucket(rolledValue: BigNum, faces: BigNum): number {
  const safeFaces = maxBigNum(BIG_ONE, floorBigNum(faces));
  const clampedRoll = minBigNum(safeFaces, maxBigNum(BIG_ONE, floorBigNum(rolledValue)));
  const zeroBased = maxBigNum(BIG_ZERO, subBigNum(clampedRoll, BIG_ONE));
  const scaled = floorBigNum(divBigNum(mulBigNum(zeroBased, BIG_SIX), safeFaces));
  const idx = Math.trunc(toNumber(scaled));
  return Math.max(0, Math.min(5, idx));
}

/**
 * Evaluates Jackpot Spill (CONCEPT.md):
 * - Only active on floor >= 5 and at most once per floor.
 * - Counts ONLY original starting rolls (`isOriginal === true`), so spilled or copied dice never chain.
 * - Triggers when >= 3 original dice fall in the same sixth [0..5], spilling 12x current pool count (x13 total).
 */
export function evaluateJackpotSpill(input: {
  floor: number;
  jackpotUsedThisFloor: boolean;
  rolledDice: readonly Pick<PipelineDie, 'faces' | 'rolledValue' | 'isOriginal'>[];
  currentPoolCount: BigNum;
}): JackpotSpillResult {
  const pool = maxBigNum(BIG_ZERO, floorBigNum(input.currentPoolCount));
  if (input.floor < JACKPOT_MIN_FLOOR || input.jackpotUsedThisFloor) {
    return {
      triggered: false,
      matchingSixth: null,
      spilledDiceCount: BIG_ZERO,
      projectedPoolCount: pool,
      jackpotUsedThisFloor: input.jackpotUsedThisFloor,
    };
  }

  const buckets = [0, 0, 0, 0, 0, 0];
  let winningSixth: number | null = null;
  for (const die of input.rolledDice) {
    if (!die.isOriginal || die.rolledValue === null) continue;
    const sixth = rollSixthBucket(die.rolledValue, die.faces);
    buckets[sixth] += 1;
    if (buckets[sixth] >= 3 && winningSixth === null) {
      winningSixth = sixth;
    }
  }

  if (winningSixth === null) {
    return {
      triggered: false,
      matchingSixth: null,
      spilledDiceCount: BIG_ZERO,
      projectedPoolCount: pool,
      jackpotUsedThisFloor: false,
    };
  }

  const spilledDiceCount = mulBigNum(pool, BIG_TWELVE);
  const projectedPoolCount = addBigNum(pool, spilledDiceCount);
  return {
    triggered: true,
    matchingSixth: winningSixth,
    spilledDiceCount,
    projectedPoolCount,
    jackpotUsedThisFloor: true,
  };
}

// ============================================================================
// 3. Monolith Die (Awarded End of Floor 5, Max 1/Run, Usable Once/Fight)
// ============================================================================

export const MonolithDieStateSchema = z.strictObject({
  id: z.number().int().min(1),
  faces: BigNumSchema,
  usedThisFight: z.boolean(),
  isMonolith: z.literal(true),
});
export type MonolithDieState = z.infer<typeof MonolithDieStateSchema>;

/**
 * Awards Pip's single Monolith Die at the end of floor 5 (starting with the highest
 * face count currently in the pool). Rejects awarding before floor 5 or awarding a second monolith.
 */
export function awardMonolithDie(input: {
  floorCleared: number;
  existingMonolith: MonolithDieState | null;
  poolDice: readonly Pick<PipelineDie, 'faces'>[];
  nextDieId: number;
}): { monolith: MonolithDieState | null; awarded: boolean; nextDieId: number } {
  if (input.existingMonolith !== null || input.floorCleared < MONOLITH_AWARD_FLOOR) {
    return { monolith: input.existingMonolith, awarded: false, nextDieId: input.nextDieId };
  }
  let maxFaces = BIG_SIX;
  for (const d of input.poolDice) {
    const f = maxBigNum(BIG_ONE, floorBigNum(d.faces));
    if (compareBigNum(f, maxFaces) > 0) maxFaces = f;
  }
  const monolith: MonolithDieState = {
    id: input.nextDieId,
    faces: maxFaces,
    usedThisFight: false,
    isMonolith: true,
  };
  return { monolith, awarded: true, nextDieId: input.nextDieId + 1 };
}

/**
 * Applies the Monolith Die finisher when placed in the Attack tray:
 * resolves LAST and deals fixed x2 of that Attack tray's total to one target,
 * usable at most once per fight. Pip keeps its entire dice pool.
 */
export function applyMonolithFinisher(input: {
  monolith: MonolithDieState;
  attackTrayTotal: BigNum;
  placedInAttackTray: boolean;
}): {
  monolith: MonolithDieState;
  triggered: boolean;
  finalAttackTotal: BigNum;
} {
  const safeTotal = maxBigNum(BIG_ZERO, input.attackTrayTotal);
  if (!input.placedInAttackTray || input.monolith.usedThisFight) {
    return {
      monolith: input.monolith,
      triggered: false,
      finalAttackTotal: safeTotal,
    };
  }
  return {
    monolith: { ...input.monolith, usedThisFight: true },
    triggered: true,
    finalAttackTotal: mulBigNum(safeTotal, BIG_TWO),
  };
}

// ============================================================================
// 4. Host Level Perks (L4-L20), Capstones, & Floor-Scaled Candidates
// ============================================================================

export type HostCapstoneId =
  | 'capstone_warrior_undying'
  | 'capstone_thief_mirror_strike'
  | 'capstone_ranger_free_path'
  | 'capstone_sorceress_double_cast';

export interface HostLevelRewards {
  level: number;
  classId: AllHostClassId;
  handSizeBonus: number;
  traySlotBonus: number;
  perkTier: 0 | 1 | 2 | 3;
  /** Warrior: parry die bonus percentage (0, 10, 20, 30). */
  parryPercentBonus: number;
  /** Thief: wins needed per +10% dice grant (null if tier 0; else 4, 3, 2). */
  thiefBonusEveryNWins: number | null;
  /** Ranger: post-win heal percentage of max HP (0, 10, 20, 30). */
  postWinHealPercent: number;
  /** Sorceress: Blade Heat damage rate per steel point (0.10 base; 0.12, 0.14, 0.16). */
  bladeHeatRate: number;
  capstone: HostCapstoneId | null;
}

/** Floor Mode candidates on floor `f` start at level `1 + floor(f / 2)`, clamped to [1, 20]. */
export function getFloorModeCandidateStartLevel(floor: number): number {
  const f = Math.max(1, Math.trunc(floor));
  return Math.max(HOST_MIN_LEVEL, Math.min(HOST_MAX_LEVEL, 1 + Math.floor(f / 2)));
}

/** Computes all active host level rewards, perk tiers (L5/10/15), and L20 capstone (CONCEPT.md). */
export function getHostLevelRewards(classId: AllHostClassId, level: number): HostLevelRewards {
  const l = Math.max(HOST_MIN_LEVEL, Math.min(HOST_MAX_LEVEL, Math.trunc(level)));
  const handSizeBonus = (l >= 4 ? 1 : 0) + (l >= 12 ? 1 : 0);
  const traySlotBonus = (l >= 8 ? 1 : 0) + (l >= 16 ? 1 : 0);
  const perkTier: 0 | 1 | 2 | 3 = l >= 15 ? 3 : l >= 10 ? 2 : l >= 5 ? 1 : 0;

  let parryPercentBonus = 0;
  let thiefBonusEveryNWins: number | null = null;
  let postWinHealPercent = 0;
  let bladeHeatRate = 0.1;
  let capstone: HostCapstoneId | null = null;

  if (classId === 'warrior') {
    parryPercentBonus = perkTier * 10;
    if (l >= HOST_MAX_LEVEL) capstone = 'capstone_warrior_undying';
  } else if (classId === 'thief') {
    thiefBonusEveryNWins = perkTier === 0 ? null : 5 - perkTier; // 4, 3, 2
    if (l >= HOST_MAX_LEVEL) capstone = 'capstone_thief_mirror_strike';
  } else if (classId === 'ranger') {
    postWinHealPercent = perkTier * 10;
    if (l >= HOST_MAX_LEVEL) capstone = 'capstone_ranger_free_path';
  } else {
    bladeHeatRate = Number((0.1 + perkTier * 0.02).toFixed(2));
    if (l >= HOST_MAX_LEVEL) capstone = 'capstone_sorceress_double_cast';
  }

  return {
    level: l,
    classId,
    handSizeBonus,
    traySlotBonus,
    perkTier,
    parryPercentBonus,
    thiefBonusEveryNWins,
    postWinHealPercent,
    bladeHeatRate,
    capstone,
  };
}

const GHOST_TIERS_ORDERED: readonly GhostTraitTier[] = ['faint', 'tier_2', 'tier_3', 'tier_4', 'legendary'];

/**
 * Raises a departing host's Ghost Trait tier by `tierBonus` (e.g. +1 from Release or Sacrifice shrine),
 * capped at `legendary` (tier 5). Inheriting a Legendary trait also inherits the host's L20 capstone.
 */
export function resolveGhostTraitTierUpgrade(
  hostLevel: number,
  classId: AllHostClassId,
  tierBonus = 0,
): { tier: GhostTraitTier; tierNumber: number; inheritedCapstone: HostCapstoneId | null } {
  const baseTier = ghostTraitTierForLevel(hostLevel);
  const baseIdx = GHOST_TIERS_ORDERED.indexOf(baseTier);
  const nextIdx = Math.max(0, Math.min(GHOST_TIERS_ORDERED.length - 1, baseIdx + Math.max(0, Math.trunc(tierBonus))));
  const tier = GHOST_TIERS_ORDERED[nextIdx];
  const inheritedCapstone = tier === 'legendary' ? getHostLevelRewards(classId, HOST_MAX_LEVEL).capstone : null;
  return {
    tier,
    tierNumber: nextIdx + 1,
    inheritedCapstone,
  };
}

// ============================================================================
// 5. Campfire, Rare Forge Steel Repairs, & Three Alignment Endings
// ============================================================================

export function resolveCampfireRest(input: {
  hostHp: number;
  hostMaxHp: number;
  steel: number;
  alignment: number;
}): { hostHp: number; steel: number; alignment: number; healedAmount: number } {
  const maxHp = Math.max(1, Math.trunc(input.hostMaxHp));
  const before = Math.max(0, Math.min(maxHp, Math.trunc(input.hostHp)));
  return {
    hostHp: maxHp,
    steel: Math.max(0, Math.trunc(input.steel)), // Campfires NEVER repair steel.
    alignment: clampAlignment(input.alignment),
    healedAmount: maxHp - before,
  };
}

export function resolveRareForgeRepair(input: {
  act: 1 | 2 | 3;
  steel: number;
  maxSteel: number;
  hostHp: number;
  forgeUsedThisFloor: boolean;
  repairAmountOverride?: number;
}): { steel: number; hostHp: number; repairedAmount: number; applied: boolean; forgeUsedThisFloor: boolean } {
  const maxSteel = Math.max(0, Math.trunc(input.maxSteel));
  const before = Math.max(0, Math.min(maxSteel, Math.trunc(input.steel)));
  const hostHp = Math.max(0, Math.trunc(input.hostHp));
  if (input.forgeUsedThisFloor) {
    return { steel: before, hostHp, repairedAmount: 0, applied: false, forgeUsedThisFloor: true };
  }
  const defaultRepair = input.act === 1 ? 2 : 3;
  const repairAmt = Math.max(0, Math.trunc(input.repairAmountOverride ?? defaultRepair));
  const after = Math.min(maxSteel, before + repairAmt);
  return {
    steel: after,
    hostHp, // Rare forges never heal the host.
    repairedAmount: after - before,
    applied: true,
    forgeUsedThisFloor: true,
  };
}

export type RunEndingId = 'ending_vow' | 'ending_mixed' | 'ending_devour';

export interface RunEndingResult {
  endingId: RunEndingId;
  band: 'vow' | 'mixed' | 'devour';
  title: string;
  guardId: OrnateGuardId;
  narration: string;
  alignment: number;
}

export interface EndingContentEntryLike {
  id: string;
  name?: string;
  narrativeText?: string;
  refs?: readonly string[];
}

const DEFAULT_ENDINGS: Readonly<Record<RunEndingId, Omit<RunEndingResult, 'alignment'>>> = {
  ending_vow: {
    endingId: 'ending_vow',
    band: 'vow',
    title: 'The Kept Vow',
    guardId: 'guard_chapel_cross',
    narration: 'Pip sealed the throne, and its last bearer walked out unarmed.',
  },
  ending_mixed: {
    endingId: 'ending_mixed',
    band: 'mixed',
    title: 'The Waiting Cycle',
    guardId: 'guard_nightbird_wings',
    narration: 'The tomb closed on Pip and the king, and the cycle waited in silence.',
  },
  ending_devour: {
    endingId: 'ending_devour',
    band: 'devour',
    title: 'The Devouring Throne',
    guardId: 'guard_coiled_serpents',
    narration: 'Pip took the throne through its host, and the dice drowned the realm.',
  },
};

/**
 * Resolves the run ending at the sealed throne (floor 9) from final alignment in [-10, +10]:
 * - >= +4: Vow (good) with Chapel Cross guard
 * - <= -4: Devour (evil) with Coiled Serpents guard
 * - -3..+3: Mixed with Night-bird Wings guard
 */
export function resolveRunEnding(
  alignment: number,
  entriesById?: Readonly<Record<string, EndingContentEntryLike>>,
): RunEndingResult {
  const clamped = clampAlignment(alignment);
  const endingId: RunEndingId = clamped >= 4 ? 'ending_vow' : clamped <= -4 ? 'ending_devour' : 'ending_mixed';
  const fallback = DEFAULT_ENDINGS[endingId];
  const entry = entriesById?.[endingId];
  const narrationRefId = entry?.refs?.[0];
  const narrationEntry = narrationRefId ? entriesById?.[narrationRefId] : undefined;
  const rawNarration = narrationEntry?.narrativeText ?? narrationEntry?.name ?? fallback.narration;

  return {
    ...fallback,
    title: entry?.name && entry.name.length > 0 ? entry.name : fallback.title,
    narration: rawNarration.replace(/\bOath\b/g, 'Pip'),
    alignment: clamped,
  };
}
