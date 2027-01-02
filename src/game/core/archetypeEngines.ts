/**
 * Pure-core Archetype Engines, Balatro-Style Scaling/Positional Runes, and Dice-Reactive Enemy Puzzles.
 *
 * Implements the 4 earned game-breaking engines:
 * 1. Strength — "The Planet-Cracker Die" (Permanent Tempering, Mannaz quadratic bonus pips, Berkano empty-slot x2, Break/Overkill)
 * 2. Chaos    — "The Exploding Hyper-Die" (Top-slice ! explosions doubling faces, Face-Floor sides/2, Side-Scaling sides/6, d20/d50/d100 thresholds)
 * 3. Clever   — "The Rigged Casino Retrigger Loop" (Face painting, Seals, Pair/Trips/Straight/Yahtzee retriggers, Cross-Tray matching)
 * 4. Agility  — "Earned Avalanche" (Hydra copies next die to right adding 0 pips itself; Uruz copies all dice to right; Armor/Thorns counterplay)
 */
import type { SeededRng } from '../../engine/rng.ts';
import {
  BIG_ONE,
  BIG_ZERO,
  addBigNum,
  compareBigNum,
  floorBigNum,
  fromNumber,
  maxBigNum,
  mulBigNum,
  subBigNum,
  toNumber,
  type BigNum,
} from './bigNum.ts';
import { rollUniform } from './diceRoll.ts';

// ============================================================================
// 1. STRENGTH — "The Planet-Cracker Die"
// ============================================================================

export interface TemperedDie {
  readonly id: number;
  readonly faces: number;
  readonly bonusPips: number;
}

export interface StrengthTrayResult {
  readonly totalPower: BigNum;
  readonly emptySlotMultiplier: number;
  readonly mannazApplied: boolean;
  readonly breakPressure: number;
  readonly overkillSpill: BigNum;
  readonly moltenTier: 0 | 1 | 2 | 3;
}

export function temperMonolithDie(die: TemperedDie, gainPips: number): TemperedDie {
  const delta = Math.max(0, Math.floor(gainPips));
  return { ...die, bonusPips: die.bonusPips + delta };
}

export function getMoltenVisualTier(bonusPips: number): 0 | 1 | 2 | 3 {
  if (bonusPips >= 50) return 3;
  if (bonusPips >= 20) return 2;
  if (bonusPips >= 8) return 1;
  return 0;
}

export function evaluateStrengthTray(options: {
  dice: readonly { rolledValue: number; bonusPips: number }[];
  maxTraySlots?: number;
  hasMannaz?: boolean;
  hasBerkano?: boolean;
  enemyRemainingHp?: BigNum;
}): StrengthTrayResult {
  const maxSlots = Math.max(1, options.maxTraySlots ?? 4);
  const count = options.dice.length;
  if (count === 0) {
    return {
      totalPower: BIG_ZERO,
      emptySlotMultiplier: 1,
      mannazApplied: false,
      breakPressure: 0,
      overkillSpill: BIG_ZERO,
      moltenTier: 0,
    };
  }

  let basePips = BIG_ZERO;
  let totalBonusPips = 0;
  let maxSingleBonus = 0;
  for (const d of options.dice) {
    const val = Math.max(1, Math.floor(d.rolledValue));
    const bonus = Math.max(0, Math.floor(d.bonusPips));
    basePips = addBigNum(basePips, fromNumber(val + bonus));
    totalBonusPips += bonus;
    if (bonus > maxSingleBonus) maxSingleBonus = bonus;
  }

  // Mannaz (Titan's Might): Pips x BonusPips when rolling <= 2 dice in tray
  const mannazApplied = Boolean(options.hasMannaz) && count <= 2 && totalBonusPips > 0;
  let power = mannazApplied ? mulBigNum(basePips, fromNumber(totalBonusPips)) : basePips;

  // Berkano (Solitude of Steel): x2 per empty tray slot (1 lone die in 4-slot tray = x8)
  const emptySlots = Math.max(0, maxSlots - count);
  const emptySlotMultiplier = options.hasBerkano ? Math.pow(2, emptySlots) : 1;
  if (emptySlotMultiplier > 1) {
    power = mulBigNum(power, fromNumber(emptySlotMultiplier));
  }

  const breakPressure = Math.floor(toNumber(power) / 10) + (maxSingleBonus >= 8 ? 1 : 0);
  const overkillSpill =
    options.enemyRemainingHp && compareBigNum(power, options.enemyRemainingHp) > 0
      ? subBigNum(power, options.enemyRemainingHp)
      : BIG_ZERO;

  return {
    totalPower: floorBigNum(power),
    emptySlotMultiplier,
    mannazApplied,
    breakPressure,
    overkillSpill: floorBigNum(overkillSpill),
    moltenTier: getMoltenVisualTier(maxSingleBonus),
  };
}

// ============================================================================
// 2. CHAOS — "The Exploding Hyper-Die"
// ============================================================================

export type ChaosThresholdEffect = 'steal_shield' | 'stun_intent' | 'copy_random_rune' | 'mint_gold';

export interface ChaosDieRollResult {
  readonly startingFaces: number;
  readonly finalFaces: number;
  readonly explosions: number;
  readonly rolls: readonly number[];
  readonly totalPower: BigNum;
  readonly thresholdEffects: readonly ChaosThresholdEffect[];
  readonly isHyperSphere: boolean;
}

export function rollExplodingChaosDie(options: {
  faces: number;
  rng: SeededRng;
  hasFaceFloor?: boolean;
  hasSideScaling?: boolean;
  maxExplosions?: number;
}): ChaosDieRollResult {
  let currentFaces = Math.max(2, Math.floor(options.faces));
  const maxExp = Math.max(0, Math.min(12, options.maxExplosions ?? 8));
  const rolls: number[] = [];
  let explosions = 0;
  let sum = 0;

  while (true) {
    const raw = Math.round(toNumber(rollUniform(options.rng, fromNumber(currentFaces))));
    const floorVal = options.hasFaceFloor ? Math.ceil(currentFaces / 2) : 1;
    const clamped = Math.max(floorVal, Math.min(currentFaces, raw));
    rolls.push(clamped);
    sum += clamped;

    // Top slice (top 1/6th of faces or exact max face) triggers an explosion!
    const topSliceStart = Math.max(currentFaces, currentFaces - Math.floor(currentFaces / 6) + 1);
    const exploded = clamped >= topSliceStart && explosions < maxExp;
    if (!exploded) break;
    explosions += 1;
    currentFaces *= 2;
  }

  let power = fromNumber(sum);
  if (options.hasSideScaling && currentFaces > 6) {
    power = floorBigNum(mulBigNum(power, fromNumber(currentFaces / 6)));
  }

  const thresholdEffects: ChaosThresholdEffect[] = [];
  if (currentFaces >= 20) thresholdEffects.push('steal_shield');
  if (currentFaces >= 50) thresholdEffects.push('stun_intent');
  if (currentFaces >= 100) thresholdEffects.push('copy_random_rune', 'mint_gold');

  return {
    startingFaces: Math.max(2, Math.floor(options.faces)),
    finalFaces: currentFaces,
    explosions,
    rolls,
    totalPower: power,
    thresholdEffects,
    isHyperSphere: currentFaces >= 50,
  };
}

// ============================================================================
// 3. CLEVER — "The Rigged Casino Retrigger Loop"
// ============================================================================

export type DieFaceSeal = 'mult_1_5' | 'retrigger' | 'gold_3';

export interface RiggedDie {
  readonly id: number;
  readonly faces: readonly number[];
  readonly seals: Readonly<Record<number, DieFaceSeal>>;
}

export function paintRiggedDieFace(die: RiggedDie, faceIndex: number, newValue: number): RiggedDie {
  if (faceIndex < 0 || faceIndex >= die.faces.length) return die;
  const nextFaces = die.faces.slice();
  nextFaces[faceIndex] = Math.max(1, Math.floor(newValue));
  return { ...die, faces: nextFaces };
}

export function stampDieSeal(die: RiggedDie, faceIndex: number, seal: DieFaceSeal): RiggedDie {
  if (faceIndex < 0 || faceIndex >= die.faces.length) return die;
  return { ...die, seals: { ...die.seals, [faceIndex]: seal } };
}

export type PokerSetKind = 'none' | 'pair' | 'three_of_a_kind' | 'straight' | 'yahtzee';

export interface CleverTrayResult {
  readonly setKind: PokerSetKind;
  readonly retriggerCount: number;
  readonly crossTrayMatches: number;
  readonly totalPower: BigNum;
  readonly goldEarned: number;
}

export function evaluateCleverTray(options: {
  trayRolls: readonly { value: number; seal?: DieFaceSeal }[];
  otherTrayValues?: readonly number[];
}): CleverTrayResult {
  const vals = options.trayRolls.map((r) => Math.max(1, Math.floor(r.value)));
  const counts = new Map<number, number>();
  for (const v of vals) counts.set(v, (counts.get(v) ?? 0) + 1);
  const maxCount = Math.max(0, ...counts.values());

  const uniqueSorted = Array.from(new Set(vals)).sort((a, b) => a - b);
  let longestRun = 1;
  let run = 1;
  for (let i = 1; i < uniqueSorted.length; i += 1) {
    if (uniqueSorted[i] === uniqueSorted[i - 1] + 1) {
      run += 1;
      if (run > longestRun) longestRun = run;
    } else {
      run = 1;
    }
  }

  let setKind: PokerSetKind = 'none';
  let retriggerCount = 0;
  if (maxCount >= 5) {
    setKind = 'yahtzee';
    retriggerCount = 3;
  } else if (longestRun >= 4) {
    setKind = 'straight';
    retriggerCount = 2;
  } else if (maxCount >= 3) {
    setKind = 'three_of_a_kind';
    retriggerCount = 2;
  } else if (maxCount >= 2) {
    setKind = 'pair';
    retriggerCount = 1;
  }

  const otherSet = new Set((options.otherTrayValues ?? []).map((v) => Math.floor(v)));
  let crossTrayMatches = 0;
  let sum = 0;
  let mult = 1;
  let goldEarned = 0;

  for (const roll of options.trayRolls) {
    const val = Math.max(1, Math.floor(roll.value));
    const isCrossMatch = otherSet.has(val);
    if (isCrossMatch) crossTrayMatches += 1;
    const triggers = 1 + retriggerCount + (roll.seal === 'retrigger' ? 1 : 0) + (isCrossMatch ? 1 : 0);
    sum += val * triggers;
    if (roll.seal === 'mult_1_5') mult *= 1.5;
    if (roll.seal === 'gold_3') goldEarned += 3 * triggers;
  }

  return {
    setKind,
    retriggerCount,
    crossTrayMatches,
    totalPower: floorBigNum(fromNumber(sum * mult)),
    goldEarned,
  };
}

// ============================================================================
// 4. AGILITY — "Earned Avalanche" (Hydra + Uruz + Armor/Thorns Counterplay)
// ============================================================================

export interface HydraDieEntry {
  readonly kind: 'standard' | 'hydra';
  readonly rolledValue: number;
  readonly faces: number;
}

export interface HydraAvalancheResult {
  readonly totalHits: number;
  readonly rawDamage: BigNum;
  readonly damageAfterArmor: BigNum;
  readonly thornsDamageTaken: number;
}

export function evaluateHydraAvalanche(options: {
  orderedDice: readonly HydraDieEntry[];
  hasUruz?: boolean;
  enemyFlatArmorPerHit?: number;
  enemyThornsPerHit?: number;
}): HydraAvalancheResult {
  const flatArmor = Math.max(0, Math.floor(options.enemyFlatArmorPerHit ?? 0));
  const thorns = Math.max(0, Math.floor(options.enemyThornsPerHit ?? 0));
  const dice = options.orderedDice;

  // Track how many times each die index fires (default 1 for standard, 0 pips for hydra itself)
  const copies: number[] = dice.map((d) => (d.kind === 'hydra' ? 0 : 1));
  const MAX_SAFE_COPIES = 100_000;

  for (let i = 0; i < dice.length; i += 1) {
    const d = dice[i];
    if (d.kind !== 'hydra') continue;
    const spawnCount = Math.max(1, Math.floor(d.rolledValue));
    if (options.hasUruz) {
      for (let j = i + 1; j < dice.length; j += 1) {
        if (dice[j].kind === 'standard') {
          copies[j] = Math.min(MAX_SAFE_COPIES, copies[j] + spawnCount);
        }
      }
    } else if (i + 1 < dice.length && dice[i + 1].kind === 'standard') {
      copies[i + 1] = Math.min(MAX_SAFE_COPIES, copies[i + 1] + spawnCount);
    }
  }

  let totalHits = 0;
  let raw = 0;
  let afterArmor = 0;
  for (let i = 0; i < dice.length; i += 1) {
    const hitCount = copies[i];
    if (hitCount <= 0) continue;
    const perHit = Math.max(1, Math.floor(dice[i].rolledValue));
    totalHits += hitCount;
    raw += perHit * hitCount;
    afterArmor += Math.max(0, perHit - flatArmor) * hitCount;
  }

  return {
    totalHits,
    rawDamage: fromNumber(raw),
    damageAfterArmor: fromNumber(afterArmor),
    thornsDamageTaken: totalHits * thorns,
  };
}

// ============================================================================
// 5. BALATRO-STYLE SCALING, POSITIONAL BLUEPRINT & ENEMY PUZZLES
// ============================================================================

export type ScalingRuneKind = 'parry_mult' | 'roll_one_pips' | 'purge_mult' | 'soul_drinker';

export interface ScalingRuneState {
  readonly kind: ScalingRuneKind;
  readonly stacks: number;
}

export function stepScalingRune(rune: ScalingRuneState, events = 1): ScalingRuneState {
  return { ...rune, stacks: rune.stacks + Math.max(0, Math.floor(events)) };
}

export function getScalingRuneValue(rune: ScalingRuneState): { mult: number; bonusPips: number } {
  switch (rune.kind) {
    case 'parry_mult':
      return { mult: 1 + rune.stacks * 0.2, bonusPips: 0 };
    case 'roll_one_pips':
      return { mult: 1, bonusPips: rune.stacks * 2 };
    case 'purge_mult':
      return { mult: 1 + rune.stacks * 0.25, bonusPips: 0 };
    case 'soul_drinker':
      return { mult: 1 + rune.stacks * 0.5, bonusPips: 0 };
  }
}

/**
 * Resolves positional Blueprint runes: any `'blueprint'` socket copies the
 * effective rune immediately to its right (chaining safely without cycles).
 */
export function resolveBlueprintSockets(socketedRunes: readonly (string | null)[]): (string | null)[] {
  const resolved = socketedRunes.slice();
  for (let i = resolved.length - 1; i >= 0; i -= 1) {
    if (resolved[i] === 'blueprint') {
      resolved[i] = i + 1 < resolved.length ? resolved[i + 1] : null;
    }
  }
  return resolved;
}

export function resolveEnemyDieMatch(options: {
  enemyDieFace: number;
  parryDieFaces: readonly number[];
  enemyAttackAmount: number;
}): { matched: boolean; reflectedDamage: number; stunnedEnemy: boolean } {
  const matched = options.parryDieFaces.some((f) => Math.floor(f) === Math.floor(options.enemyDieFace));
  if (!matched) {
    return { matched: false, reflectedDamage: 0, stunnedEnemy: false };
  }
  return {
    matched: true,
    reflectedDamage: Math.max(0, Math.floor(options.enemyAttackAmount * 2)),
    stunnedEnemy: true,
  };
}

export function checkVaultBounty(
  rolledTotal: number,
  minTarget: number,
  maxTarget: number,
  goldReward = 50,
): { cracked: boolean; goldAwarded: number } {
  const val = Math.floor(rolledTotal);
  const cracked = val >= minTarget && val <= maxTarget;
  return { cracked, goldAwarded: cracked ? goldReward : 0 };
}

export function applyHitCountShield(
  shieldHitsRemaining: number,
  incomingHits: number,
): { shieldRemaining: number; shattered: boolean } {
  const rem = Math.max(0, Math.floor(shieldHitsRemaining) - Math.max(0, Math.floor(incomingHits)));
  return { shieldRemaining: rem, shattered: rem === 0 };
}

export function computeVeteranMultiplier(roomsSurvived: number): number {
  return 1 + Math.max(0, Math.floor(roomsSurvived)) * 0.15;
}

export function computeBigNumScaled(base: BigNum, mult: number): BigNum {
  return maxBigNum(BIG_ONE, floorBigNum(mulBigNum(base, fromNumber(Math.max(0, mult)))));
}
