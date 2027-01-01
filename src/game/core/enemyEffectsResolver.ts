/**
 * Pure, deterministic multi-body Enemy Move-Effect Fight Resolver (Tiers 1-4).
 *
 * Implements docs/ENEMY_EFFECTS.md §§1-11:
 * - Tier 1: damage (full/none/partial), multiHit, removeFace, armorFloor, stun, windup, onParried
 * - Tier 2: bleed, drain, heal, gainArmor, bindDie, curseFace, copyHighestDie, rerollCost,
 *           blockHostSwap, infection, petrifyDie, reflect, healOnParryParity
 * - Tier 3: multi-body (sharedHp, alternating, overkillCarries), summon, splitOnBigHit,
 *           absorbRolledFace, swallowDie, stealDie, cage, execute, eatDiceInZone,
 *           rustSocket, conditional & weighted intent patterns
 * - Tier 4: scaleWithDiceCount (BigNum log10 safe to 1e100+), scaleWithAlignment, rivalParry
 */
import type { SeededRng } from '../../engine/rng.ts';
import {
  MAX_TELEGRAPH_BADGES,
  buildIntentTelegraph,
  normalizeEnemyPattern,
  normalizeLegacyIntent,
  renderEnemyEffectText,
  type Amount,
  type DieSelector,
  type EnemyDraftEntry,
  type EnemyEffect,
  type EnemyEffectsConfig,
  type EnemyEncounterDraft,
  type EnemyMoveIntent,
  type EnemyTrigger,
  type EnemyTriggerCondition,
  type IntentCondition,
  type IntentTelegraphBadge,
  type ParryMode,
} from '../../content/enemyEffectsSchema.ts';
import {
  BIG_ONE,
  BIG_ZERO,
  addBigNum,
  clampBigNum,
  compareBigNum,
  divBigNum,
  floorBigNum,
  fromNumber,
  maxBigNum,
  minBigNum,
  mulBigNum,
  normalizeBigNum,
  subBigNum,
  toNumber,
  type BigNum,
} from './bigNum.ts';
import { rollUniform } from './diceRoll.ts';
import {
  DEFAULT_STARTING_DICE_COUNT,
  DEFAULT_STARTING_DIE_FACES,
  DEFAULT_STARTING_STEEL,
  type FightHostConfig,
  type GhostPassiveId,
} from './fightContentAdapter.ts';
import { getGuardConfig, type GuardId } from './guards.ts';

export const HARD_MAX_ENCOUNTER_BODIES = 6;

const BIG_TWO = fromNumber(2);
const BIG_THREE = fromNumber(3);
const BIG_HUNDRED = fromNumber(100);
const SAFE_INT_EXP10 = 14;
const SAFE_MUL_EXP10 = 7;

function amountToBigNum(amount: Amount | undefined, fallback: BigNum = BIG_ZERO): BigNum {
  if (amount === undefined) return fallback;
  if (typeof amount === 'number') {
    return Number.isFinite(amount) ? maxBigNum(BIG_ZERO, fromNumber(Math.trunc(amount))) : fallback;
  }
  return maxBigNum(BIG_ZERO, normalizeBigNum(amount.mantissa, amount.exp10));
}

function intAdd(a: BigNum, b: BigNum): BigNum {
  if (a.exp10 <= SAFE_INT_EXP10 && b.exp10 <= SAFE_INT_EXP10) {
    return fromNumber(Math.round(toNumber(a)) + Math.round(toNumber(b)));
  }
  return addBigNum(a, b);
}

function intSubNonNeg(a: BigNum, b: BigNum): BigNum {
  if (a.exp10 <= SAFE_INT_EXP10 && b.exp10 <= SAFE_INT_EXP10) {
    return fromNumber(Math.max(0, Math.round(toNumber(a)) - Math.round(toNumber(b))));
  }
  return maxBigNum(BIG_ZERO, subBigNum(a, b));
}

function applyBladeHeat(baseAttack: BigNum, heat: BigNum, rate = 0.1): BigNum {
  if (compareBigNum(baseAttack, BIG_ZERO) <= 0 || compareBigNum(heat, BIG_ZERO) <= 0) {
    return maxBigNum(BIG_ZERO, baseAttack);
  }
  if (rate === 0.1 && baseAttack.exp10 <= SAFE_MUL_EXP10 && heat.exp10 <= SAFE_MUL_EXP10) {
    const b = Math.max(0, Math.round(toNumber(baseAttack)));
    const h = Math.max(0, Math.round(toNumber(heat)));
    return fromNumber(Math.floor((b * (10 + h)) / 10));
  }
  const factor = addBigNum(BIG_ONE, mulBigNum(heat, fromNumber(rate)));
  return floorBigNum(mulBigNum(baseAttack, factor));
}

function intHalfFloor(a: BigNum): BigNum {
  if (a.exp10 <= SAFE_INT_EXP10) {
    return fromNumber(Math.floor(Math.max(0, Math.round(toNumber(a))) / 2));
  }
  return floorBigNum(divBigNum(a, BIG_TWO));
}

function mulRatioFloor(a: BigNum, ratio: number): BigNum {
  if (compareBigNum(a, BIG_ZERO) <= 0 || !Number.isFinite(ratio) || ratio <= 0) return BIG_ZERO;
  if (a.exp10 <= SAFE_MUL_EXP10) {
    return fromNumber(Math.floor(Math.round(toNumber(a)) * ratio));
  }
  return floorBigNum(mulBigNum(a, fromNumber(ratio)));
}

function percentFloor(a: BigNum, percent: number): BigNum {
  const pct = Math.max(0, Math.min(100, Math.trunc(percent)));
  if (pct === 0 || compareBigNum(a, BIG_ZERO) <= 0) return BIG_ZERO;
  if (pct === 100) return a;
  if (a.exp10 <= SAFE_MUL_EXP10) {
    return fromNumber(Math.floor((Math.round(toNumber(a)) * pct) / 100));
  }
  return floorBigNum(divBigNum(mulBigNum(a, fromNumber(pct)), BIG_HUNDRED));
}

function isStrictlyBelowPercent(current: BigNum, maxVal: BigNum, pct: number): boolean {
  if (compareBigNum(maxVal, BIG_ZERO) <= 0) return false;
  const lhs = mulBigNum(current, BIG_HUNDRED);
  const rhs = mulBigNum(maxVal, fromNumber(pct));
  return compareBigNum(lhs, rhs) < 0;
}

/**
 * Computes `scaleWithDiceCount` damage using exact BigNum log10 arithmetic,
 * remaining finite and strictly within `[baseAmount, baseAmount * maxMultiplier]`
 * up to and beyond `1e100` owned dice.
 */
export function computeScaleWithDiceCount(
  effect: Extract<EnemyEffect, { kind: 'scaleWithDiceCount' }>,
  ownedDiceCount: BigNum,
): BigNum {
  const base = amountToBigNum(effect.baseAmount);
  if (compareBigNum(base, BIG_ZERO) <= 0) return BIG_ZERO;
  const clampedOwned = maxBigNum(BIG_ONE, normalizeBigNum(ownedDiceCount.mantissa, ownedDiceCount.exp10));
  const log10Owned = Math.max(0, clampedOwned.exp10 + Math.log10(Math.max(1, clampedOwned.mantissa)));
  const rawMult = 1 + effect.k * log10Owned;
  const mult = Math.max(1, Math.min(effect.maxMultiplier, Number.isFinite(rawMult) ? rawMult : effect.maxMultiplier));
  const maxAllowed = floorBigNum(mulBigNum(base, fromNumber(effect.maxMultiplier)));
  const scaled = floorBigNum(mulBigNum(base, fromNumber(mult)));
  return clampBigNum(scaled, base, maxBigNum(base, maxAllowed));
}

/**
 * Computes `scaleWithAlignment` damage for alignment in `[-10, +10]`.
 */
export function computeScaleWithAlignment(
  effect: Extract<EnemyEffect, { kind: 'scaleWithAlignment' }>,
  alignment: number,
): BigNum {
  const base = amountToBigNum(effect.baseAmount);
  const perPoint = amountToBigNum(effect.perPoint);
  const clamped = Math.max(-10, Math.min(10, Math.trunc(alignment)));
  let factor = 0;
  if (effect.direction === 'good') factor = Math.max(0, clamped);
  else if (effect.direction === 'evil') factor = Math.max(0, -clamped);
  else factor = Math.abs(clamped);
  if (factor === 0) return base;
  return intAdd(base, mulBigNum(perPoint, fromNumber(factor)));
}

// ============================================================================
// State & Event Types
// ============================================================================

export type EncounterPhase = 'awaiting_turn_start' | 'player_turn' | 'finished';
export type EncounterOutcome = 'ongoing' | 'victory' | 'shattered' | 'host_fell';
export type EncounterDieTray = 'attack' | 'parry' | 'unassigned';

export interface EncounterDie {
  id: number;
  faces: BigNum;
  baseFaces: BigNum;
  rolledValue: BigNum | null;
  tray: EncounterDieTray;
  boundValue: BigNum | null;
  boundTurns: number;
  boundAppliedTurn: number;
  petrifiedValue: BigNum | null;
  petrifiedDuration: 'none' | 'fight' | 'turns';
  petrifiedTurns: number;
  petrifiedAppliedTurn: number;
  slimeMarked: boolean;
  absorbedForFight: boolean;
}

export interface SwallowedDieRecord {
  die: EncounterDie;
  heldByBodyId: string;
  bonusFacesOnReturn: number;
}

export interface StolenDieRecord {
  die: EncounterDie;
  stolenByBodyId: string;
  duration: 'fight' | 'turns';
  turnsRemaining: number;
  appliedTurn: number;
}

export interface BleedStack {
  amountPerTurn: BigNum;
  turnsRemaining: number;
  appliedTurn: number;
}

export interface InfectionState {
  stacks: number;
  damagePerStack: BigNum;
}

export interface RuneSocketState {
  slotIndex: number;
  runeId: string;
  rustedByBodyId: string | null;
}

export interface ActiveCage {
  threshold: BigNum;
  cageHp: BigNum;
  decayPerTurn: number;
  blocksEnemyDamage: true;
  appliedTurn: number;
}

export interface RevealedBodyIntent {
  name: string;
  stunned: boolean;
  effects: EnemyEffect[];
  telegraph: IntentTelegraphBadge[];
  rulesText: string[];
  resolvedCurseFace?: number;
  slimeDieIds: number[];
}

export interface EncounterBody {
  instanceId: string;
  enemyId: string;
  name: string;
  slotLabel?: string;
  config: EnemyEffectsConfig;
  hp: BigNum;
  maxHp: BigNum;
  armor: BigNum;
  alive: boolean;
  generation: number;
  stunTurns: number;
  stunAppliedTurn: number;
  tempArmorFloor: number | null;
  cage: ActiveCage | null;
  rivalSteel: BigNum | null;
  rivalBladeHeat: BigNum;
  lastWeightedIndex: number | null;
  windupStep: number;
  triggeredHpBelowIds: string[];
  revealedIntent: RevealedBodyIntent | null;
}

export interface EncounterEvent {
  turn: number;
  kind: string;
  bodyId?: string;
  detail: string;
}

export interface EncounterFightState {
  schemaVersion: 1;
  turn: number;
  phase: EncounterPhase;
  outcome: EncounterOutcome;
  steel: BigNum;
  maxSteel: BigNum;
  bladeHeat: BigNum;
  steelLostThisTurn: BigNum;
  host: FightHostConfig;
  hostHp: BigNum;
  hostMaxHp: BigNum;
  alignment: number;
  hostStunTurns: number;
  hostStunAppliedTurn: number;
  bleedStacks: BleedStack[];
  infection: InfectionState;
  blockHostSwapTurns: number;
  blockHostSwapAppliedTurn: number;
  sockets: RuneSocketState[];
  guardId?: GuardId;
  ghostTraitPassives: GhostPassiveId[];
  whetstoneGainsUsed: number;
  whetstoneGainsLimit: number;
  dice: EncounterDie[];
  swallowedDice: SwallowedDieRecord[];
  stolenDice: StolenDieRecord[];
  ownedDiceCountOverride: BigNum | null;
  pendingNewDice: BigNum;
  nextDieId: number;
  rerollUsed: boolean;
  rerollLimit: number;
  activeCurseFaces: number[];
  bodies: EncounterBody[];
  sharedHp: BigNum | null;
  sharedMaxHp: BigNum | null;
  attackMode: 'all' | 'alternating';
  overkillCarries: boolean;
  nextBodySerial: number;
  roster: Readonly<Record<string, EnemyDraftEntry>>;
  events: EncounterEvent[];
}

export type EncounterDieRollOverride = (die: EncounterDie, rng: SeededRng) => BigNum;

export interface CreateEncounterFightOptions {
  host: FightHostConfig;
  roster: Readonly<Record<string, EnemyDraftEntry>>;
  bodies?: ReadonlyArray<{ enemyId: string; slotLabel?: string; hpOverride?: Amount }>;
  encounter?: EnemyEncounterDraft;
  enemy?: EnemyDraftEntry;
  sharedHp?: Amount;
  attackMode?: 'all' | 'alternating';
  overkillCarries?: boolean;
  startingDiceCount?: BigNum | number;
  startingDieFaces?: BigNum | number;
  existingDice?: ReadonlyArray<{ id: number; faces: BigNum | number }>;
  ownedDiceCountOverride?: BigNum | number;
  startingSteel?: BigNum | number;
  maxSteel?: BigNum | number;
  startingHeat?: BigNum | number;
  startingHostHp?: BigNum | number;
  hpAlreadyIncludesTraits?: boolean;
  alignment?: number;
  infection?: { stacks: number; damagePerStack: Amount };
  sockets?: readonly string[];
  guardId?: GuardId;
  ghostTraitPassives?: readonly GhostPassiveId[];
  whetstoneGainsLimit?: number;
}

// ============================================================================
// State Helpers & Selectors
// ============================================================================

export function getAliveBodies(state: EncounterFightState): EncounterBody[] {
  return state.bodies.filter((b) => b.alive);
}

export function getActiveDice(state: EncounterFightState): EncounterDie[] {
  return state.dice.filter((d) => !d.absorbedForFight);
}

export function isHostSwapBlocked(state: EncounterFightState): boolean {
  if (state.blockHostSwapTurns > 0) return true;
  for (const body of state.bodies) {
    if (!body.alive) continue;
    for (const aura of body.config.auras) {
      if (aura.kind === 'blockHostSwap') return true;
    }
  }
  return false;
}

export function getOwnedDiceCount(state: EncounterFightState): BigNum {
  if (state.ownedDiceCountOverride !== null) {
    return maxBigNum(BIG_ONE, state.ownedDiceCountOverride);
  }
  const total = state.dice.length + state.swallowedDice.length + state.stolenDice.length;
  return maxBigNum(BIG_ONE, addBigNum(fromNumber(total), state.pendingNewDice));
}

function getEffectiveBodyHp(state: EncounterFightState, body: EncounterBody): BigNum {
  return state.sharedHp !== null ? state.sharedHp : body.hp;
}

function getEffectiveBodyMaxHp(state: EncounterFightState, body: EncounterBody): BigNum {
  return state.sharedMaxHp !== null ? state.sharedMaxHp : body.maxHp;
}

function hasActiveSocket(state: EncounterFightState, runeId: string): boolean {
  return state.sockets.some((s) => s.runeId === runeId && s.rustedByBodyId === null);
}

function countGhost(state: EncounterFightState, id: GhostPassiveId): number {
  let n = 0;
  for (const p of state.ghostTraitPassives) {
    if (p === id) n += 1;
  }
  return n;
}

function cloneDie(d: EncounterDie): EncounterDie {
  return { ...d };
}

function cloneBody(b: EncounterBody): EncounterBody {
  return {
    ...b,
    cage: b.cage ? { ...b.cage } : null,
    triggeredHpBelowIds: b.triggeredHpBelowIds.slice(),
    revealedIntent: b.revealedIntent
      ? {
          ...b.revealedIntent,
          effects: b.revealedIntent.effects.slice(),
          telegraph: b.revealedIntent.telegraph.slice(),
          rulesText: b.revealedIntent.rulesText.slice(),
          slimeDieIds: b.revealedIntent.slimeDieIds.slice(),
        }
      : null,
  };
}

function cloneState(state: EncounterFightState): EncounterFightState {
  return {
    ...state,
    bleedStacks: state.bleedStacks.map((b) => ({ ...b })),
    infection: { ...state.infection },
    sockets: state.sockets.map((s) => ({ ...s })),
    ghostTraitPassives: state.ghostTraitPassives.slice(),
    dice: state.dice.map(cloneDie),
    swallowedDice: state.swallowedDice.map((r) => ({ ...r, die: cloneDie(r.die) })),
    stolenDice: state.stolenDice.map((r) => ({ ...r, die: cloneDie(r.die) })),
    activeCurseFaces: state.activeCurseFaces.slice(),
    bodies: state.bodies.map(cloneBody),
    events: state.events.slice(),
  };
}

function makeBodyFromEntry(
  instanceId: string,
  entry: EnemyDraftEntry,
  hpOverride?: Amount,
  slotLabel?: string,
  generation = 0,
): EncounterBody {
  const maxHp = maxBigNum(BIG_ONE, amountToBigNum(hpOverride ?? entry.enemy.hp, BIG_ONE));
  const hasRivalParry = entry.enemy.auras.some((a) => a.kind === 'rivalParry');
  return {
    instanceId,
    enemyId: entry.id,
    name: entry.name,
    ...(slotLabel ? { slotLabel } : {}),
    config: entry.enemy,
    hp: maxHp,
    maxHp,
    armor: BIG_ZERO,
    alive: true,
    generation,
    stunTurns: 0,
    stunAppliedTurn: 0,
    tempArmorFloor: null,
    cage: null,
    rivalSteel: hasRivalParry ? fromNumber(DEFAULT_STARTING_STEEL) : null,
    rivalBladeHeat: BIG_ZERO,
    lastWeightedIndex: null,
    windupStep: 0,
    triggeredHpBelowIds: [],
    revealedIntent: null,
  };
}

function makeFreshDie(id: number, faces: BigNum): EncounterDie {
  const safeFaces = maxBigNum(BIG_TWO, floorBigNum(faces));
  return {
    id,
    faces: safeFaces,
    baseFaces: safeFaces,
    rolledValue: null,
    tray: 'attack',
    boundValue: null,
    boundTurns: 0,
    boundAppliedTurn: 0,
    petrifiedValue: null,
    petrifiedDuration: 'none',
    petrifiedTurns: 0,
    petrifiedAppliedTurn: 0,
    slimeMarked: false,
    absorbedForFight: false,
  };
}

function selectDiceBySelector(
  candidates: readonly EncounterDie[],
  count: number,
  selector: DieSelector,
  rng: SeededRng,
): EncounterDie[] {
  const limit = Math.min(candidates.length, Math.max(0, Math.trunc(count)));
  if (limit === 0) return [];
  const pool = candidates.slice();
  if (selector === 'leftmost') {
    return pool.slice(0, limit);
  }
  if (selector === 'highest') {
    pool.sort((a, b) => {
      const va = a.rolledValue ?? BIG_ZERO;
      const vb = b.rolledValue ?? BIG_ZERO;
      return compareBigNum(vb, va) || a.id - b.id;
    });
    return pool.slice(0, limit);
  }
  if (selector === 'lowest') {
    pool.sort((a, b) => {
      const va = a.rolledValue ?? BIG_ZERO;
      const vb = b.rolledValue ?? BIG_ZERO;
      return compareBigNum(va, vb) || a.id - b.id;
    });
    return pool.slice(0, limit);
  }
  // random (deterministic Fisher-Yates prefix on fight RNG stream)
  const picked: EncounterDie[] = [];
  for (let i = 0; i < limit; i += 1) {
    const pickIdx = i + rng.intRange(0, pool.length - 1 - i);
    const tmp = pool[i];
    pool[i] = pool[pickIdx];
    pool[pickIdx] = tmp;
    picked.push(pool[i]);
  }
  return picked;
}

function evaluateTriggerCondition(
  cond: EnemyTriggerCondition | undefined,
  state: EncounterFightState,
  body: EncounterBody,
): boolean {
  if (!cond) return true;
  switch (cond.kind) {
    case 'hpBelowPct':
      return isStrictlyBelowPercent(getEffectiveBodyHp(state, body), getEffectiveBodyMaxHp(state, body), cond.pct);
    case 'bodiesLessThan':
      return getAliveBodies(state).length < cond.count;
    case 'alignmentAtLeast':
      return state.alignment >= cond.value;
    case 'alignmentAtMost':
      return state.alignment <= cond.value;
    case 'turnAtLeast':
      return state.turn >= cond.turn;
  }
}

function evaluateIntentCondition(
  cond: IntentCondition,
  state: EncounterFightState,
  body: EncounterBody,
): boolean {
  switch (cond.kind) {
    case 'hpBelowPct':
      return isStrictlyBelowPercent(getEffectiveBodyHp(state, body), getEffectiveBodyMaxHp(state, body), cond.pct);
    case 'bodiesLessThan':
      return getAliveBodies(state).length < cond.count;
    case 'alignmentAtLeast':
      return state.alignment >= cond.value;
    case 'alignmentAtMost':
      return state.alignment <= cond.value;
    case 'hostHpBelowPct':
      return isStrictlyBelowPercent(state.hostHp, state.hostMaxHp, cond.pct);
    case 'turnModEquals':
      return state.turn % cond.mod === cond.remainder;
  }
}

function selectIntentForBody(
  state: EncounterFightState,
  body: EncounterBody,
  rng: SeededRng,
): EnemyMoveIntent {
  const pattern = normalizeEnemyPattern(body.config);
  switch (pattern.kind) {
    case 'cycle': {
      const idx = (state.turn - 1) % pattern.intents.length;
      return pattern.intents[idx];
    }
    case 'weighted': {
      const entries = pattern.entries;
      const eligible = entries
        .map((entry, idx) => ({ entry, idx }))
        .filter((item) => !(pattern.noRepeat && entries.length >= 2 && item.idx === body.lastWeightedIndex));
      let totalWeight = 0;
      for (const item of eligible) totalWeight += item.entry.weight;
      let roll = rng.nextFloat() * totalWeight;
      let chosen = eligible[eligible.length - 1];
      for (const item of eligible) {
        roll -= item.entry.weight;
        if (roll < 0) {
          chosen = item;
          break;
        }
      }
      body.lastWeightedIndex = chosen.idx;
      return chosen.entry.intent;
    }
    case 'conditional': {
      for (const rule of pattern.rules) {
        if (evaluateIntentCondition(rule.when, state, body)) {
          return rule.intent;
        }
      }
      return pattern.fallback;
    }
    case 'windup': {
      const hasAfter = pattern.afterIntent !== undefined;
      const cycleLen = pattern.chargeTurns + 1 + (hasAfter ? 1 : 0);
      const step = body.windupStep % cycleLen;
      body.windupStep += 1;
      if (step < pattern.chargeTurns) return pattern.chargeIntent;
      if (step === pattern.chargeTurns) return pattern.payoffIntent;
      return pattern.afterIntent!;
    }
  }
}

// ============================================================================
// Creation
// ============================================================================

export function createEncounterFightState(options: CreateEncounterFightOptions): EncounterFightState {
  const roster: Record<string, EnemyDraftEntry> = { ...options.roster };
  if (options.enemy && !roster[options.enemy.id]) {
    roster[options.enemy.id] = options.enemy;
  }

  let bodySlots: ReadonlyArray<{ enemyId: string; slotLabel?: string; hpOverride?: Amount }>;
  let sharedHpAmount = options.sharedHp;
  let attackMode: 'all' | 'alternating' = options.attackMode ?? 'all';
  let overkillCarries = options.overkillCarries ?? true;

  if (options.encounter) {
    bodySlots = options.encounter.bodies;
    sharedHpAmount = sharedHpAmount ?? options.encounter.sharedHp;
    attackMode = options.attackMode ?? options.encounter.attackMode;
    overkillCarries = options.overkillCarries ?? options.encounter.overkillCarries;
  } else if (options.bodies && options.bodies.length > 0) {
    bodySlots = options.bodies;
  } else if (options.enemy) {
    bodySlots = [{ enemyId: options.enemy.id }];
  } else {
    throw new Error('createEncounterFightState requires encounter, enemy, or bodies.');
  }

  if (bodySlots.length === 0 || bodySlots.length > HARD_MAX_ENCOUNTER_BODIES) {
    throw new Error(`Encounter body count must be between 1 and ${HARD_MAX_ENCOUNTER_BODIES}.`);
  }

  const bodies: EncounterBody[] = [];
  let nextBodySerial = 1;
  for (const slot of bodySlots) {
    const entry = roster[slot.enemyId];
    if (!entry) {
      throw new Error(`Unknown enemyId "${slot.enemyId}" in roster.`);
    }
    bodies.push(makeBodyFromEntry(`b${nextBodySerial}`, entry, slot.hpOverride, slot.slotLabel, 0));
    nextBodySerial += 1;
  }

  const sharedHp = sharedHpAmount !== undefined ? maxBigNum(BIG_ONE, amountToBigNum(sharedHpAmount, BIG_ONE)) : null;

  let hostMaxHp = maxBigNum(BIG_ONE, options.host.maxHp);
  if (!options.hpAlreadyIncludesTraits) {
    if (options.host.traits.includes('trait_hardy')) hostMaxHp = intAdd(hostMaxHp, BIG_THREE);
    if (options.host.traits.includes('trait_frail')) hostMaxHp = maxBigNum(BIG_ONE, intSubNonNeg(hostMaxHp, BIG_THREE));
  }
  const startingHostHp = options.startingHostHp !== undefined
    ? amountToBigNum(options.startingHostHp, hostMaxHp)
    : hostMaxHp;
  const hostHp = minBigNum(hostMaxHp, maxBigNum(BIG_ONE, startingHostHp));

  const maxSteel = options.maxSteel !== undefined
    ? amountToBigNum(options.maxSteel, fromNumber(DEFAULT_STARTING_STEEL))
    : fromNumber(DEFAULT_STARTING_STEEL);
  const startingSteel = options.startingSteel !== undefined
    ? amountToBigNum(options.startingSteel, maxSteel)
    : maxSteel;
  const steel = minBigNum(maxSteel, maxBigNum(BIG_ZERO, startingSteel));
  const bladeHeat = options.startingHeat !== undefined ? amountToBigNum(options.startingHeat, BIG_ZERO) : BIG_ZERO;

  const startingFaces = options.startingDieFaces !== undefined
    ? maxBigNum(BIG_TWO, floorBigNum(amountToBigNum(options.startingDieFaces, fromNumber(DEFAULT_STARTING_DIE_FACES))))
    : fromNumber(DEFAULT_STARTING_DIE_FACES);
  const startingCount = options.startingDiceCount !== undefined
    ? Math.max(1, Math.trunc(toNumber(amountToBigNum(options.startingDiceCount, fromNumber(DEFAULT_STARTING_DICE_COUNT)))))
    : DEFAULT_STARTING_DICE_COUNT;

  const dice: EncounterDie[] = [];
  let nextDieId = 1;
  if (options.existingDice && options.existingDice.length > 0) {
    for (const d of options.existingDice) {
      dice.push(makeFreshDie(d.id, amountToBigNum(d.faces, startingFaces)));
      nextDieId = Math.max(nextDieId, d.id + 1);
    }
  } else {
    for (let i = 0; i < startingCount; i += 1) {
      dice.push(makeFreshDie(nextDieId, startingFaces));
      nextDieId += 1;
    }
  }

  const sockets: RuneSocketState[] = (options.sockets ?? []).map((runeId, idx) => ({
    slotIndex: idx,
    runeId,
    rustedByBodyId: null,
  }));

  const rerollLimit = options.host.trayBonus === 'tray_thief_quick_hands' ? 3 : 2;
  const alignment = Math.max(-10, Math.min(10, Math.trunc(options.alignment ?? 0)));

  return {
    schemaVersion: 1,
    turn: 0,
    phase: 'awaiting_turn_start',
    outcome: 'ongoing',
    steel,
    maxSteel,
    bladeHeat,
    steelLostThisTurn: BIG_ZERO,
    host: options.host,
    hostHp,
    hostMaxHp,
    alignment,
    hostStunTurns: 0,
    hostStunAppliedTurn: 0,
    bleedStacks: [],
    infection: options.infection
      ? {
          stacks: Math.max(0, Math.trunc(options.infection.stacks)),
          damagePerStack: amountToBigNum(options.infection.damagePerStack, BIG_ONE),
        }
      : { stacks: 0, damagePerStack: BIG_ZERO },
    blockHostSwapTurns: 0,
    blockHostSwapAppliedTurn: 0,
    sockets,
    ...(options.guardId ? { guardId: options.guardId } : {}),
    ghostTraitPassives: options.ghostTraitPassives ? options.ghostTraitPassives.slice() : [],
    whetstoneGainsUsed: 0,
    whetstoneGainsLimit: Math.max(0, Math.trunc(options.whetstoneGainsLimit ?? 6)),
    dice,
    swallowedDice: [],
    stolenDice: [],
    ownedDiceCountOverride: options.ownedDiceCountOverride !== undefined
      ? maxBigNum(BIG_ONE, amountToBigNum(options.ownedDiceCountOverride, BIG_ONE))
      : null,
    pendingNewDice: BIG_ZERO,
    nextDieId,
    rerollUsed: false,
    rerollLimit,
    activeCurseFaces: [],
    bodies,
    sharedHp,
    sharedMaxHp: sharedHp,
    attackMode,
    overkillCarries,
    nextBodySerial,
    roster,
    events: [],
  };
}

// ============================================================================
// Internal Mutation Helpers (Operates on Cloned State)
// ============================================================================

function restoreTemporaryFightEffects(state: EncounterFightState): void {
  // Return any remaining swallowed dice (with bonusFacesOnReturn) and all stolen dice.
  for (const record of state.swallowedDice) {
    const bonus = fromNumber(record.bonusFacesOnReturn);
    const die = cloneDie(record.die);
    die.baseFaces = intAdd(die.baseFaces, bonus);
    die.faces = die.baseFaces;
    die.absorbedForFight = false;
    die.slimeMarked = false;
    die.boundTurns = 0;
    die.boundValue = null;
    die.petrifiedDuration = 'none';
    die.petrifiedValue = null;
    die.petrifiedTurns = 0;
    state.dice.push(die);
  }
  state.swallowedDice = [];

  for (const record of state.stolenDice) {
    const die = cloneDie(record.die);
    die.faces = die.baseFaces;
    die.absorbedForFight = false;
    die.slimeMarked = false;
    die.boundTurns = 0;
    die.boundValue = null;
    die.petrifiedDuration = 'none';
    die.petrifiedValue = null;
    die.petrifiedTurns = 0;
    state.dice.push(die);
  }
  state.stolenDice = [];

  for (const die of state.dice) {
    die.faces = maxBigNum(BIG_TWO, die.baseFaces);
    die.absorbedForFight = false;
    die.slimeMarked = false;
    die.boundTurns = 0;
    die.boundValue = null;
    die.petrifiedDuration = 'none';
    die.petrifiedValue = null;
    die.petrifiedTurns = 0;
  }

  for (const sock of state.sockets) {
    sock.rustedByBodyId = null;
  }

  state.dice.sort((a, b) => a.id - b.id);
}

function handleBodyDeath(
  state: EncounterFightState,
  body: EncounterBody,
  rng: SeededRng,
): void {
  if (!body.alive) return;
  body.alive = false;
  body.hp = BIG_ZERO;
  body.cage = null;

  state.events.push({
    turn: state.turn,
    kind: 'body_died',
    bodyId: body.instanceId,
    detail: `${body.name} died.`,
  });

  // Release all swallowed dice held by this body with +bonusFacesOnReturn.
  const remainingSwallowed: SwallowedDieRecord[] = [];
  for (const rec of state.swallowedDice) {
    if (rec.heldByBodyId === body.instanceId) {
      const bonus = fromNumber(rec.bonusFacesOnReturn);
      const returned = cloneDie(rec.die);
      returned.baseFaces = intAdd(returned.baseFaces, bonus);
      returned.faces = intAdd(returned.faces, bonus);
      returned.absorbedForFight = false;
      returned.slimeMarked = false;
      state.dice.push(returned);
      state.events.push({
        turn: state.turn,
        kind: 'swallow_return',
        bodyId: body.instanceId,
        detail: `Die #${returned.id} returned with +${rec.bonusFacesOnReturn} faces.`,
      });
    } else {
      remainingSwallowed.push(rec);
    }
  }
  state.swallowedDice = remainingSwallowed;
  state.dice.sort((a, b) => a.id - b.id);

  // Un-rust sockets rusted by this body.
  for (const sock of state.sockets) {
    if (sock.rustedByBodyId === body.instanceId) {
      sock.rustedByBodyId = null;
      state.events.push({
        turn: state.turn,
        kind: 'socket_unrusted',
        bodyId: body.instanceId,
        detail: `Rune socket ${sock.runeId} un-rusted.`,
      });
    }
  }

  // Fire onDeath triggers (auras are already off because body.alive === false).
  fireTriggers(state, body, 'onDeath', rng);
}

function handleHostDeath(state: EncounterFightState, rng: SeededRng): void {
  state.hostHp = BIG_ZERO;
  state.bleedStacks = [];
  state.outcome = 'host_fell';
  state.phase = 'finished';
  state.events.push({
    turn: state.turn,
    kind: 'host_fell',
    detail: 'The host fell; Pip remains.',
  });
  for (const body of state.bodies.slice()) {
    if (body.alive) {
      fireTriggers(state, body, 'onHostDeath', rng);
    }
  }
  // Return temporary stolen/absorbed dice; keep infection stacks intact to carry to next host.
  for (const rec of state.stolenDice) {
    state.dice.push(cloneDie(rec.die));
  }
  state.stolenDice = [];
  state.dice.sort((a, b) => a.id - b.id);
}

function checkDefeatNow(state: EncounterFightState, rng: SeededRng): boolean {
  if (compareBigNum(state.steel, BIG_ZERO) <= 0) {
    state.steel = BIG_ZERO;
    state.outcome = 'shattered';
    state.phase = 'finished';
    state.events.push({
      turn: state.turn,
      kind: 'shattered',
      detail: 'Pip shattered.',
    });
    return true;
  }
  if (compareBigNum(state.hostHp, BIG_ZERO) <= 0) {
    handleHostDeath(state, rng);
    return true;
  }
  return false;
}

function applyHealToBody(state: EncounterFightState, body: EncounterBody, amount: BigNum): void {
  if (!body.alive || compareBigNum(amount, BIG_ZERO) <= 0) return;
  if (state.sharedHp !== null && state.sharedMaxHp !== null) {
    state.sharedHp = minBigNum(state.sharedMaxHp, intAdd(state.sharedHp, amount));
    for (const b of state.bodies) {
      if (b.alive) b.hp = state.sharedHp;
    }
    return;
  }
  body.hp = minBigNum(body.maxHp, intAdd(body.hp, amount));
}

function executeSummon(
  state: EncounterFightState,
  effect: Extract<EnemyEffect, { kind: 'summon' }>,
): void {
  const template = state.roster[effect.enemyId];
  if (!template) return;
  const maxBodies = Math.min(HARD_MAX_ENCOUNTER_BODIES, effect.maxBodies);
  const aliveCount = getAliveBodies(state).length;
  const slotsAvailable = Math.max(0, maxBodies - aliveCount);
  const toSpawn = Math.min(effect.count, slotsAvailable);
  for (let i = 0; i < toSpawn; i += 1) {
    const newBody = makeBodyFromEntry(`b${state.nextBodySerial}`, template, undefined, undefined, 0);
    if (state.sharedHp !== null) {
      newBody.hp = state.sharedHp;
      newBody.maxHp = state.sharedMaxHp ?? newBody.maxHp;
    }
    state.nextBodySerial += 1;
    if (effect.placement === 'left') {
      state.bodies.unshift(newBody);
    } else {
      state.bodies.push(newBody);
    }
    state.events.push({
      turn: state.turn,
      kind: 'summon',
      bodyId: newBody.instanceId,
      detail: `Summoned ${newBody.name}.`,
    });
  }
}

function executeSplit(
  state: EncounterFightState,
  body: EncounterBody,
  effect: Extract<EnemyEffect, { kind: 'splitOnBigHit' }>,
  hitDamage: BigNum,
): boolean {
  if (!body.alive) return false;
  if (state.sharedHp !== null) return false;
  const threshold = amountToBigNum(effect.threshold);
  if (compareBigNum(hitDamage, threshold) < 0) return false;
  if (body.generation >= effect.maxGenerations) return false;
  const maxBodies = Math.min(HARD_MAX_ENCOUNTER_BODIES, effect.maxBodies);
  const aliveCount = getAliveBodies(state).length;
  if (aliveCount >= maxBodies) return false;

  const actualCount = Math.min(effect.intoCount, maxBodies - (aliveCount - 1));
  if (actualCount < 2) return false;
  if (compareBigNum(body.hp, fromNumber(actualCount)) < 0) return false;

  const template = state.roster[body.enemyId];
  const baseShare = floorBigNum(divBigNum(body.hp, fromNumber(actualCount)));
  if (compareBigNum(baseShare, BIG_ONE) < 0) return false;
  const remainder = intSubNonNeg(body.hp, mulBigNum(baseShare, fromNumber(actualCount)));

  const nextGen = body.generation + 1;
  body.hp = intAdd(baseShare, remainder);
  body.maxHp = maxBigNum(body.hp, baseShare);
  body.generation = nextGen;

  const bodyIndex = state.bodies.indexOf(body);
  const spawned: EncounterBody[] = [];
  for (let i = 1; i < actualCount; i += 1) {
    const clone: EncounterBody = template
      ? makeBodyFromEntry(`b${state.nextBodySerial}`, template, baseShare, undefined, nextGen)
      : {
          ...cloneBody(body),
          instanceId: `b${state.nextBodySerial}`,
          hp: baseShare,
          maxHp: baseShare,
          armor: BIG_ZERO,
          cage: null,
          generation: nextGen,
          revealedIntent: null,
        };
    clone.hp = baseShare;
    clone.maxHp = baseShare;
    clone.generation = nextGen;
    state.nextBodySerial += 1;
    spawned.push(clone);
  }
  state.bodies.splice(bodyIndex + 1, 0, ...spawned);
  state.events.push({
    turn: state.turn,
    kind: 'split',
    bodyId: body.instanceId,
    detail: `${body.name} split into ${actualCount} bodies (gen ${nextGen}).`,
  });
  return true;
}

interface StrikeContext {
  remainingParryTotal: BigNum;
  remainingParryDice: EncounterDie[];
  allParryDice: EncounterDie[];
  highestAttackDie: BigNum;
  bodyWasParried: boolean;
  bodyFullParried: boolean;
  bodyParriedDamage: BigNum;
  achievedAnyFullParry: boolean;
}

function applySingleHitStrike(
  state: EncounterFightState,
  body: EncounterBody,
  rawDmg: BigNum,
  target: 'host' | 'steel',
  parryMode: ParryMode,
  parryPercent: number | undefined,
  ctx: StrikeContext,
  extra?: { drainHealRatio?: number; executeBelowPct?: number },
): { overflow: BigNum; absorbed: BigNum; fullParried: boolean } {
  // Apply rival blade heat bonus if this body has rivalParry aura.
  let dmg = rawDmg;
  const rivalAura = body.config.auras.find((a) => a.kind === 'rivalParry');
  if (rivalAura && rivalAura.kind === 'rivalParry' && compareBigNum(body.rivalBladeHeat, BIG_ZERO) > 0) {
    dmg = applyBladeHeat(dmg, body.rivalBladeHeat, rivalAura.bladeHeatRate);
    body.rivalBladeHeat = BIG_ZERO;
  }

  if (target === 'steel') {
    const steelAfter = intSubNonNeg(state.steel, dmg);
    const lost = intSubNonNeg(state.steel, steelAfter);
    state.steel = steelAfter;
    state.steelLostThisTurn = intAdd(state.steelLostThisTurn, lost);
    return { overflow: BIG_ZERO, absorbed: BIG_ZERO, fullParried: false };
  }

  let parryCap = BIG_ZERO;
  if (parryMode === 'full') {
    parryCap = ctx.remainingParryTotal;
  } else if (parryMode === 'partial') {
    parryCap = minBigNum(ctx.remainingParryTotal, percentFloor(dmg, parryPercent ?? 50));
  }

  const absorbed = minBigNum(parryCap, dmg);
  ctx.remainingParryTotal = intSubNonNeg(ctx.remainingParryTotal, absorbed);

  const fullParried = compareBigNum(dmg, BIG_ZERO) > 0 && compareBigNum(absorbed, dmg) >= 0;
  if (compareBigNum(absorbed, BIG_ZERO) > 0) {
    ctx.bodyWasParried = true;
    ctx.bodyParriedDamage = intAdd(ctx.bodyParriedDamage, absorbed);
  }
  if (fullParried) {
    ctx.bodyFullParried = true;
    ctx.achievedAnyFullParry = true;
  }

  let steelDamage = absorbed;
  if (state.host.parryStyle === 'parry_slip' && fullParried) {
    steelDamage = intHalfFloor(absorbed);
  } else if (state.host.parryStyle === 'parry_ward') {
    steelDamage = intSubNonNeg(absorbed, BIG_ONE);
  }
  if (state.host.traits.includes('trait_scarred_grip') && compareBigNum(absorbed, BIG_ZERO) > 0) {
    steelDamage = intAdd(steelDamage, BIG_ONE);
  }
  const wardsStacks = countGhost(state, 'passive_sorceress_wards');
  if (wardsStacks > 0) {
    steelDamage = intSubNonNeg(steelDamage, fromNumber(wardsStacks));
  }
  if (state.guardId) {
    const guardReduction = getGuardConfig(state.guardId).parrySteelReduction;
    if (guardReduction > 0) {
      steelDamage = intSubNonNeg(steelDamage, fromNumber(guardReduction));
    }
  }

  let overflow = intSubNonNeg(dmg, absorbed);
  if (state.host.traits.includes('trait_reckless') && compareBigNum(overflow, BIG_ZERO) > 0) {
    overflow = intAdd(overflow, BIG_ONE);
  }

  const steelAfter = intSubNonNeg(state.steel, steelDamage);
  const steelLost = intSubNonNeg(state.steel, steelAfter);
  state.steel = steelAfter;
  state.steelLostThisTurn = intAdd(state.steelLostThisTurn, steelLost);

  const preHostHp = state.hostHp;
  state.hostHp = intSubNonNeg(state.hostHp, overflow);
  const actualHpLost = intSubNonNeg(preHostHp, state.hostHp);

  if (extra?.drainHealRatio !== undefined && compareBigNum(actualHpLost, BIG_ZERO) > 0) {
    const healAmt = mulRatioFloor(actualHpLost, extra.drainHealRatio);
    applyHealToBody(state, body, healAmt);
  }

  if (
    extra?.executeBelowPct !== undefined &&
    !fullParried &&
    compareBigNum(state.hostHp, BIG_ZERO) > 0 &&
    isStrictlyBelowPercent(preHostHp, state.hostMaxHp, extra.executeBelowPct)
  ) {
    state.hostHp = BIG_ZERO;
    state.events.push({
      turn: state.turn,
      kind: 'execute',
      bodyId: body.instanceId,
      detail: `${body.name} executed the host below ${extra.executeBelowPct}% HP.`,
    });
  }

  return { overflow, absorbed, fullParried };
}

function executeEnemyEffect(
  state: EncounterFightState,
  body: EncounterBody,
  effect: EnemyEffect,
  rng: SeededRng,
  ctx?: StrikeContext,
  hitDamage?: BigNum,
): void {
  const strikeCtx: StrikeContext = ctx ?? {
    remainingParryTotal: BIG_ZERO,
    remainingParryDice: [],
    allParryDice: [],
    highestAttackDie: BIG_ZERO,
    bodyWasParried: false,
    bodyFullParried: false,
    bodyParriedDamage: BIG_ZERO,
    achievedAnyFullParry: false,
  };

  switch (effect.kind) {
    case 'damage':
      applySingleHitStrike(state, body, amountToBigNum(effect.amount), effect.target, effect.parry, effect.parryPercent, strikeCtx);
      return;

    case 'multiHit': {
      const perHit = amountToBigNum(effect.amountPerHit);
      const blocked = Math.min(effect.hits, strikeCtx.remainingParryDice.length);
      if (blocked > 0) {
        strikeCtx.remainingParryDice.splice(0, blocked);
        strikeCtx.bodyWasParried = true;
        if (blocked >= effect.hits) {
          strikeCtx.bodyFullParried = true;
          strikeCtx.achievedAnyFullParry = true;
        }
      }
      const unblocked = Math.max(0, effect.hits - blocked);
      if (unblocked > 0) {
        const totalUnblocked = mulBigNum(perHit, fromNumber(unblocked));
        if (effect.target === 'steel') {
          const steelAfter = intSubNonNeg(state.steel, totalUnblocked);
          const lost = intSubNonNeg(state.steel, steelAfter);
          state.steel = steelAfter;
          state.steelLostThisTurn = intAdd(state.steelLostThisTurn, lost);
        } else {
          state.hostHp = intSubNonNeg(state.hostHp, totalUnblocked);
        }
      }
      return;
    }

    case 'bleed':
      state.bleedStacks.push({
        amountPerTurn: amountToBigNum(effect.amountPerTurn),
        turnsRemaining: effect.turns,
        appliedTurn: state.turn,
      });
      return;

    case 'drain':
      applySingleHitStrike(state, body, amountToBigNum(effect.amount), 'host', effect.parry, effect.parryPercent, strikeCtx, {
        drainHealRatio: effect.healRatio,
      });
      return;

    case 'heal': {
      const amt = amountToBigNum(effect.amount);
      if (effect.target === 'self') {
        applyHealToBody(state, body, amt);
      } else if (effect.target === 'allies') {
        for (const ally of getAliveBodies(state)) {
          applyHealToBody(state, ally, amt);
        }
      } else {
        const alive = getAliveBodies(state);
        if (alive.length > 0) {
          let lowest = alive[0];
          for (let i = 1; i < alive.length; i += 1) {
            if (compareBigNum(getEffectiveBodyHp(state, alive[i]), getEffectiveBodyHp(state, lowest)) < 0) {
              lowest = alive[i];
            }
          }
          applyHealToBody(state, lowest, amt);
        }
      }
      return;
    }

    case 'gainArmor': {
      if (effect.source === 'parriedDamage') {
        const gained = mulRatioFloor(strikeCtx.bodyParriedDamage, effect.ratio ?? 1);
        body.armor = intAdd(body.armor, gained);
      } else {
        body.armor = intAdd(body.armor, amountToBigNum(effect.amount));
      }
      return;
    }

    case 'bindDie': {
      const active = getActiveDice(state);
      const picked = selectDiceBySelector(active, effect.count, effect.selector, rng);
      for (const die of picked) {
        die.boundValue = die.rolledValue ?? BIG_ONE;
        die.boundTurns = effect.turns;
        die.boundAppliedTurn = state.turn;
      }
      return;
    }

    case 'swallowDie': {
      const active = getActiveDice(state);
      const maxSwallow = Math.max(0, active.length - 1);
      const count = Math.min(effect.count, maxSwallow);
      const picked = selectDiceBySelector(active, count, effect.selector, rng);
      const pickedIds = new Set(picked.map((d) => d.id));
      for (const die of picked) {
        state.swallowedDice.push({
          die: cloneDie(die),
          heldByBodyId: body.instanceId,
          bonusFacesOnReturn: effect.bonusFacesOnReturn,
        });
      }
      state.dice = state.dice.filter((d) => !pickedIds.has(d.id));
      return;
    }

    case 'stealDie': {
      const active = getActiveDice(state);
      const maxSteal = Math.max(0, active.length - 1);
      const count = Math.min(effect.count, maxSteal);
      const picked = selectDiceBySelector(active, count, effect.selector, rng);
      const pickedIds = new Set(picked.map((d) => d.id));
      for (const die of picked) {
        state.stolenDice.push({
          die: cloneDie(die),
          stolenByBodyId: body.instanceId,
          duration: effect.duration,
          turnsRemaining: effect.duration === 'turns' ? (effect.turns ?? 1) : 0,
          appliedTurn: state.turn,
        });
      }
      state.dice = state.dice.filter((d) => !pickedIds.has(d.id));
      return;
    }

    case 'curseFace': {
      const maxFace = Math.min(
        6,
        Math.max(2, ...getActiveDice(state).map((d) => Math.trunc(toNumber(d.faces)))),
      );
      const face = effect.mode === 'fixed' ? (effect.fixedFace ?? 1) : rng.intRange(1, maxFace);
      if (!state.activeCurseFaces.includes(face)) {
        state.activeCurseFaces.push(face);
      }
      return;
    }

    case 'petrifyDie': {
      const active = getActiveDice(state);
      const picked = selectDiceBySelector(active, effect.count, effect.selector, rng);
      for (const die of picked) {
        die.petrifiedValue = fromNumber(effect.lockedValue);
        die.petrifiedDuration = effect.duration;
        die.petrifiedTurns = effect.duration === 'turns' ? (effect.turns ?? 1) : 0;
        die.petrifiedAppliedTurn = state.turn;
      }
      return;
    }

    case 'removeFace': {
      const minFaces = fromNumber(Math.max(2, effect.minFaces));
      const reduction = fromNumber(effect.amount);
      const active = getActiveDice(state);
      let targets: EncounterDie[];
      if (effect.scope === 'parryDice') {
        targets = active.filter((d) => d.tray === 'parry');
      } else if (effect.scope === 'attackDice') {
        targets = active.filter((d) => d.tray === 'attack');
      } else if (effect.scope === 'selectedDice') {
        targets = selectDiceBySelector(active, effect.count ?? 1, effect.selector ?? 'highest', rng);
      } else {
        targets = active;
      }
      for (const die of targets) {
        die.faces = maxBigNum(minFaces, intSubNonNeg(die.faces, reduction));
        if (effect.duration === 'permanent') {
          die.baseFaces = maxBigNum(minFaces, intSubNonNeg(die.baseFaces, reduction));
        }
      }
      return;
    }

    case 'armorFloor':
      body.tempArmorFloor = effect.minDieValue;
      return;

    case 'cage':
      body.cage = {
        threshold: maxBigNum(BIG_ONE, amountToBigNum(effect.threshold, BIG_ONE)),
        cageHp: maxBigNum(BIG_ONE, amountToBigNum(effect.cageHp, BIG_ONE)),
        decayPerTurn: Math.max(1, effect.decayPerTurn),
        blocksEnemyDamage: true,
        appliedTurn: state.turn,
      };
      return;

    case 'summon':
      executeSummon(state, effect);
      return;

    case 'splitOnBigHit':
      executeSplit(state, body, effect, hitDamage ?? BIG_ZERO);
      return;

    case 'copyHighestDie': {
      const copied = compareBigNum(strikeCtx.highestAttackDie, BIG_ZERO) > 0
        ? mulRatioFloor(strikeCtx.highestAttackDie, effect.multiplier)
        : amountToBigNum(effect.fallbackAmount);
      applySingleHitStrike(state, body, copied, effect.target, effect.parry, effect.parryPercent, strikeCtx);
      return;
    }

    case 'rustSocket': {
      const unrusted = state.sockets.filter((s) => s.rustedByBodyId === null);
      const limit = Math.min(effect.count, unrusted.length);
      if (limit <= 0) return;
      const pool = unrusted.slice();
      if (effect.selector === 'random') {
        for (let i = 0; i < limit; i += 1) {
          const pick = i + rng.intRange(0, pool.length - 1 - i);
          const tmp = pool[i];
          pool[i] = pool[pick];
          pool[pick] = tmp;
        }
      }
      for (let i = 0; i < limit; i += 1) {
        pool[i].rustedByBodyId = body.instanceId;
      }
      return;
    }

    case 'rerollCost':
      // Handled passively as an aura in rerollEncounterDice.
      return;

    case 'blockHostSwap':
      if (effect.duration === 'turns') {
        state.blockHostSwapTurns = Math.max(state.blockHostSwapTurns, effect.turns ?? 1);
        state.blockHostSwapAppliedTurn = state.turn;
      }
      return;

    case 'infection':
      state.infection.stacks += effect.stacks;
      state.infection.damagePerStack = maxBigNum(state.infection.damagePerStack, amountToBigNum(effect.damagePerStack, BIG_ONE));
      return;

    case 'scaleWithDiceCount': {
      const dmg = computeScaleWithDiceCount(effect, getOwnedDiceCount(state));
      applySingleHitStrike(state, body, dmg, effect.target, effect.parry, effect.parryPercent, strikeCtx);
      return;
    }

    case 'scaleWithAlignment': {
      const dmg = computeScaleWithAlignment(effect, state.alignment);
      applySingleHitStrike(state, body, dmg, effect.target, effect.parry, effect.parryPercent, strikeCtx);
      return;
    }

    case 'execute':
      applySingleHitStrike(state, body, amountToBigNum(effect.amount), 'host', 'full', undefined, strikeCtx, {
        executeBelowPct: effect.hpBelowPct,
      });
      return;

    case 'stun':
      if (effect.target === 'self') {
        body.stunTurns += effect.turns;
        body.stunAppliedTurn = state.turn;
      } else {
        state.hostStunTurns += effect.turns;
        state.hostStunAppliedTurn = state.turn;
      }
      return;

    case 'reflect':
      // Reflect is intercepted before executing intent effects in Step 7.
      return;

    case 'eatDiceInZone': {
      // Marked at reveal time; if executed via trigger, mark unmarked active dice now.
      const unmarked = getActiveDice(state).filter((d) => !d.slimeMarked);
      const picked = selectDiceBySelector(unmarked, effect.zoneCount, 'random', rng);
      for (const die of picked) die.slimeMarked = true;
      return;
    }

    case 'absorbRolledFace':
    case 'healOnParryParity':
    case 'rivalParry':
      // Handled as passive auras during attack and strike phases.
      return;
  }
}

function fireTriggers(
  state: EncounterFightState,
  body: EncounterBody,
  event: EnemyTrigger['on'],
  rng: SeededRng,
  options?: { hitDamage?: BigNum; strikeCtx?: StrikeContext },
): void {
  for (const trigger of body.config.triggers) {
    if (trigger.on !== event) continue;
    if (event === 'everyNTurns') {
      const n = trigger.everyN ?? 1;
      if (state.turn % n !== 0) continue;
    }
    if (event === 'onHurtByAtLeast') {
      const thresh = amountToBigNum(trigger.threshold);
      if (compareBigNum(options?.hitDamage ?? BIG_ZERO, thresh) < 0) continue;
    }
    if (event === 'hpBelowPct') {
      if (body.triggeredHpBelowIds.includes(trigger.id)) continue;
      const pct = Math.trunc(toNumber(amountToBigNum(trigger.threshold, fromNumber(50))));
      if (!isStrictlyBelowPercent(getEffectiveBodyHp(state, body), getEffectiveBodyMaxHp(state, body), pct)) {
        continue;
      }
      body.triggeredHpBelowIds.push(trigger.id);
    }
    if (!evaluateTriggerCondition(trigger.condition, state, body)) continue;

    for (const eff of trigger.effects) {
      executeEnemyEffect(state, body, eff, rng, options?.strikeCtx, options?.hitDamage);
    }
  }
}

// ============================================================================
// Public Turn Pipeline (ENEMY_EFFECTS.md §8)
// ============================================================================

/**
 * Steps 1-3: Turn Start & Status Ticks -> Intent Reveal -> Roll & Dice-State Application.
 */
export function beginEncounterTurn(
  inputState: EncounterFightState,
  rng: SeededRng,
  options?: { rollDie?: EncounterDieRollOverride },
): EncounterFightState {
  if (inputState.phase !== 'awaiting_turn_start' || inputState.outcome !== 'ongoing') {
    throw new Error(`Cannot begin turn while phase is "${inputState.phase}" and outcome is "${inputState.outcome}".`);
  }

  const state = cloneState(inputState);
  state.turn += 1;
  state.steelLostThisTurn = BIG_ZERO;
  state.activeCurseFaces = [];

  // Materialize pending Memory Dice earned last turn.
  const pendingCount = Math.trunc(toNumber(floorBigNum(state.pendingNewDice)));
  if (pendingCount > 0) {
    for (let i = 0; i < pendingCount; i += 1) {
      state.dice.push(makeFreshDie(state.nextDieId, fromNumber(DEFAULT_STARTING_DIE_FACES)));
      state.nextDieId += 1;
    }
    state.pendingNewDice = BIG_ZERO;
  }

  // Step 1: Turn-start triggers (left to right across alive bodies).
  for (const body of state.bodies.slice()) {
    if (!body.alive) continue;
    fireTriggers(state, body, 'turnStart', rng);
    fireTriggers(state, body, 'everyNTurns', rng);
  }

  // Step 1: Tick host bleed and infection stacks before rolling, ignoring parry.
  let bleedDamage = BIG_ZERO;
  for (const stack of state.bleedStacks) {
    if (stack.turnsRemaining > 0) {
      bleedDamage = intAdd(bleedDamage, stack.amountPerTurn);
    }
  }
  const infectionDamage = state.infection.stacks > 0
    ? mulBigNum(state.infection.damagePerStack, fromNumber(state.infection.stacks))
    : BIG_ZERO;
  const totalTickDamage = intAdd(bleedDamage, infectionDamage);
  if (compareBigNum(totalTickDamage, BIG_ZERO) > 0) {
    state.hostHp = intSubNonNeg(state.hostHp, totalTickDamage);
    state.events.push({
      turn: state.turn,
      kind: 'status_tick',
      detail: `Host took ${toNumber(totalTickDamage)} status tick damage.`,
    });
    if (compareBigNum(state.hostHp, BIG_ZERO) <= 0) {
      handleHostDeath(state, rng);
      return state;
    }
  }

  // Step 2: Intent reveal for each alive body.
  const ownedDiceCount = getOwnedDiceCount(state);
  const maxDieFace = Math.min(
    6,
    Math.max(2, ...getActiveDice(state).map((d) => Math.trunc(toNumber(d.faces)))),
  );

  for (const body of state.bodies) {
    if (!body.alive) {
      body.revealedIntent = null;
      continue;
    }
    if (body.stunTurns > 0) {
      const stunEffect: EnemyEffect = { kind: 'stun', target: 'self', turns: Math.min(3, body.stunTurns) };
      body.revealedIntent = {
        name: 'Stunned',
        stunned: true,
        effects: [stunEffect],
        telegraph: buildIntentTelegraph([stunEffect]),
        rulesText: ['Stunned and skips this turn.'],
        slimeDieIds: [],
      };
      continue;
    }

    const intent = selectIntentForBody(state, body, rng);
    const effects = normalizeLegacyIntent(intent, body.config.target);

    let resolvedCurseFace: number | undefined;
    let resolvedDiceScaleAmount: Amount | undefined;
    let resolvedAlignmentAmount: Amount | undefined;

    for (const eff of effects) {
      if (eff.kind === 'curseFace') {
        resolvedCurseFace = eff.mode === 'fixed' ? (eff.fixedFace ?? 1) : rng.intRange(1, maxDieFace);
        if (!state.activeCurseFaces.includes(resolvedCurseFace)) {
          state.activeCurseFaces.push(resolvedCurseFace);
        }
      } else if (eff.kind === 'scaleWithDiceCount') {
        resolvedDiceScaleAmount = computeScaleWithDiceCount(eff, ownedDiceCount);
      } else if (eff.kind === 'scaleWithAlignment') {
        resolvedAlignmentAmount = computeScaleWithAlignment(eff, state.alignment);
      }
    }

    const telegraph = buildIntentTelegraph(effects, {
      resolvedCurseFace,
      resolvedDiceScaleAmount,
      resolvedAlignmentAmount,
    }).slice(0, MAX_TELEGRAPH_BADGES);

    body.revealedIntent = {
      name: intent.name,
      stunned: false,
      effects,
      telegraph,
      rulesText: effects.map((e) => renderEnemyEffectText(e)),
      ...(resolvedCurseFace !== undefined ? { resolvedCurseFace } : {}),
      slimeDieIds: [],
    };
  }

  // Step 3: Roll all active dice and apply bindDie / petrifyDie overrides.
  const activeDice = getActiveDice(state);
  for (const die of activeDice) {
    die.slimeMarked = false;
    die.tray = 'attack';
    const maxFace = maxBigNum(BIG_TWO, floorBigNum(die.faces));
    const rolled = options?.rollDie
      ? minBigNum(maxFace, maxBigNum(BIG_ONE, floorBigNum(options.rollDie(die, rng))))
      : rollUniform(rng, maxFace);

    if (die.boundTurns > 0 && die.boundValue !== null) {
      die.rolledValue = die.boundValue;
    } else if (die.petrifiedDuration !== 'none' && die.petrifiedValue !== null) {
      die.rolledValue = die.petrifiedValue;
    } else {
      die.rolledValue = rolled;
    }
  }

  // Resolve reveal-time eatDiceInZone slots on the seeded fight stream.
  for (const body of state.bodies) {
    if (!body.alive || !body.revealedIntent || body.revealedIntent.stunned) continue;
    for (const eff of body.revealedIntent.effects) {
      if (eff.kind === 'eatDiceInZone') {
        const unmarked = getActiveDice(state).filter((d) => !d.slimeMarked);
        const maxEat = Math.min(eff.zoneCount, Math.max(0, unmarked.length - 1));
        const picked = selectDiceBySelector(unmarked, maxEat, 'random', rng);
        for (const die of picked) {
          die.slimeMarked = true;
          body.revealedIntent.slimeDieIds.push(die.id);
        }
      }
    }
  }

  state.phase = 'player_turn';
  state.rerollUsed = false;
  return state;
}

/**
 * Step 4: Reroll up to `rerollLimit` non-bound active dice, paying any alive `rerollCost` auras immediately.
 */
export function rerollEncounterDice(
  inputState: EncounterFightState,
  dieIds: readonly number[],
  rng: SeededRng,
  options?: { rollDie?: EncounterDieRollOverride },
): EncounterFightState {
  if (inputState.phase !== 'player_turn' || inputState.outcome !== 'ongoing') {
    throw new Error(`Cannot reroll while phase is "${inputState.phase}".`);
  }
  if (inputState.rerollUsed) {
    throw new Error('Reroll already used this turn.');
  }

  const uniqueIds: number[] = [];
  const seen = new Set<number>();
  for (const id of dieIds) {
    if (!seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }
  if (uniqueIds.length > inputState.rerollLimit) {
    throw new Error(`Cannot reroll ${uniqueIds.length} dice; limit is ${inputState.rerollLimit}.`);
  }

  const state = cloneState(inputState);
  for (const id of uniqueIds) {
    const die = state.dice.find((d) => d.id === id && !d.absorbedForFight);
    if (!die) throw new Error(`Active die #${id} not found.`);
    if (die.boundTurns > 0) {
      throw new Error(`Die #${id} is bound and cannot be rerolled.`);
    }
    const maxFace = maxBigNum(BIG_TWO, floorBigNum(die.faces));
    const rolled = options?.rollDie
      ? minBigNum(maxFace, maxBigNum(BIG_ONE, floorBigNum(options.rollDie(die, rng))))
      : rollUniform(rng, maxFace);
    die.rolledValue = die.petrifiedDuration !== 'none' && die.petrifiedValue !== null ? die.petrifiedValue : rolled;
  }

  state.rerollUsed = true;

  // Pay any alive enemy's rerollCost aura immediately (unparryable).
  if (uniqueIds.length > 0) {
    for (const body of state.bodies) {
      if (!body.alive) continue;
      for (const aura of body.config.auras) {
        if (aura.kind !== 'rerollCost') continue;
        const cost = amountToBigNum(aura.amount);
        if (aura.target === 'steel') {
          const steelAfter = intSubNonNeg(state.steel, cost);
          const lost = intSubNonNeg(state.steel, steelAfter);
          state.steel = steelAfter;
          state.steelLostThisTurn = intAdd(state.steelLostThisTurn, lost);
        } else {
          state.hostHp = intSubNonNeg(state.hostHp, cost);
        }
        if (checkDefeatNow(state, rng)) return state;
      }
    }
  }

  return state;
}

/**
 * Assigns active dice to Attack, Parry, or Unassigned trays.
 */
export function assignEncounterTrays(
  inputState: EncounterFightState,
  parryDieIds: readonly number[],
  unassignedDieIds: readonly number[] = [],
): EncounterFightState {
  if (inputState.phase !== 'player_turn' || inputState.outcome !== 'ongoing') {
    throw new Error(`Cannot assign trays while phase is "${inputState.phase}".`);
  }
  const state = cloneState(inputState);
  const parrySet = new Set(parryDieIds);
  const unassignedSet = new Set(unassignedDieIds);
  for (const die of state.dice) {
    if (die.absorbedForFight) continue;
    if (unassignedSet.has(die.id)) die.tray = 'unassigned';
    else if (parrySet.has(die.id)) die.tray = 'parry';
    else die.tray = 'attack';
  }
  return state;
}

/**
 * Steps 5-8: Split & Curse Check -> Player Attack L->R -> Enemy Strikes L->R -> End of Turn.
 */
export function resolveEncounterTurn(
  inputState: EncounterFightState,
  rng: SeededRng,
): EncounterFightState {
  if (inputState.phase !== 'player_turn' || inputState.outcome !== 'ongoing') {
    throw new Error(`Cannot resolve turn while phase is "${inputState.phase}" and outcome is "${inputState.outcome}".`);
  }

  const state = cloneState(inputState);

  // Step 5: Remove unassigned slime-marked dice immediately & resolve curseFace hits.
  for (const die of getActiveDice(state)) {
    if (die.slimeMarked && die.tray === 'unassigned') {
      die.absorbedForFight = true;
      die.slimeMarked = false;
    }
  }

  if (state.activeCurseFaces.length > 0) {
    for (const die of getActiveDice(state)) {
      if (die.tray === 'unassigned' || die.rolledValue === null) continue;
      const valNum = Math.trunc(toNumber(die.rolledValue));
      if (state.activeCurseFaces.includes(valNum)) {
        state.hostHp = intSubNonNeg(state.hostHp, die.rolledValue);
        state.events.push({
          turn: state.turn,
          kind: 'curse_hit',
          detail: `Cursed face ${valNum} dealt ${valNum} damage to host.`,
        });
        if (compareBigNum(state.hostHp, BIG_ZERO) <= 0) {
          handleHostDeath(state, rng);
          return state;
        }
      }
    }
  }

  // Step 6: Player Attack Resolution (Left to Right).
  const activeAttackDice = getActiveDice(state).filter((d) => d.tray === 'attack');
  const activeParryDice = getActiveDice(state).filter((d) => d.tray === 'parry');

  let highestAttackDie = BIG_ZERO;
  for (const die of activeAttackDice) {
    if (die.rolledValue && compareBigNum(die.rolledValue, highestAttackDie) > 0) {
      highestAttackDie = die.rolledValue;
    }
  }

  const absorbAttackFaces = new Set<number>();
  const absorbParryFaces = new Set<number>();
  for (const body of getAliveBodies(state)) {
    for (const aura of body.config.auras) {
      if (aura.kind === 'absorbRolledFace') {
        if (aura.scope === 'attackDice' || aura.scope === 'allDice') absorbAttackFaces.add(aura.faceValue);
        if (aura.scope === 'parryDice' || aura.scope === 'allDice') absorbParryFaces.add(aura.faceValue);
      }
    }
  }

  const firstAlive = getAliveBodies(state)[0];
  let armorFloorValue = 0;
  if (firstAlive) {
    if (firstAlive.tempArmorFloor !== null) {
      armorFloorValue = Math.max(armorFloorValue, firstAlive.tempArmorFloor);
    }
    for (const aura of firstAlive.config.auras) {
      if (aura.kind === 'armorFloor') {
        armorFloorValue = Math.max(armorFloorValue, aura.minDieValue);
      }
    }
  }

  let rawAttack = BIG_ZERO;
  let contributingAttackDice = 0;
  let leftmostAttackDie: EncounterDie | null = null;
  for (const die of activeAttackDice) {
    const val = die.rolledValue ?? BIG_ZERO;
    const valInt = Math.trunc(toNumber(val));
    if (absorbAttackFaces.has(valInt)) {
      die.absorbedForFight = true;
      continue;
    }
    if (armorFloorValue > 0 && valInt < armorFloorValue) {
      continue;
    }
    if (leftmostAttackDie === null) leftmostAttackDie = die;
    rawAttack = intAdd(rawAttack, val);
    contributingAttackDice += 1;
  }

  const hasEchoRune = hasActiveSocket(state, 'rune_sorceress_echo');
  const hasTwinRune = hasActiveSocket(state, 'rune_thief_twin');
  const hasWhetstone = hasActiveSocket(state, 'rune_warrior_whetstone');

  let twinCopiesAdded = BIG_ZERO;
  if (state.hostStunTurns <= 0 && contributingAttackDice > 0) {
    if (hasEchoRune && leftmostAttackDie?.rolledValue) {
      rawAttack = intAdd(rawAttack, leftmostAttackDie.rolledValue);
    }
    if (hasTwinRune && leftmostAttackDie?.rolledValue && compareBigNum(leftmostAttackDie.rolledValue, fromNumber(5)) >= 0) {
      twinCopiesAdded = BIG_ONE;
    }
    const perAttackDieBonus =
      (state.host.trayBonus === 'tray_warrior_heavy_swing' ? 1 : 0) +
      (state.host.traits.includes('trait_blooded') ? 1 : 0);
    if (perAttackDieBonus > 0) {
      rawAttack = intAdd(rawAttack, fromNumber(contributingAttackDice * perAttackDieBonus));
    }
    if (state.host.trayBonus === 'tray_sorceress_spell_edge') {
      rawAttack = intAdd(rawAttack, BIG_TWO);
    }
  } else {
    rawAttack = BIG_ZERO;
  }

  const heatUsed = maxBigNum(BIG_ZERO, state.bladeHeat);
  const attackDamage = applyBladeHeat(rawAttack, heatUsed);
  state.bladeHeat = BIG_ZERO;

  // Whetstone face growth (only if socket is active and unrusted).
  if (hasWhetstone && compareBigNum(attackDamage, BIG_ZERO) > 0) {
    let remainingGains = Math.max(0, state.whetstoneGainsLimit - state.whetstoneGainsUsed);
    for (const die of activeAttackDice) {
      if (die.absorbedForFight || remainingGains <= 0) continue;
      die.faces = intAdd(die.faces, BIG_ONE);
      die.baseFaces = intAdd(die.baseFaces, BIG_ONE);
      remainingGains -= 1;
      state.whetstoneGainsUsed += 1;
    }
  }

  // Apply attackDamage left to right across alive bodies.
  let remainingDamage = attackDamage;
  let bodyCursor = 0;
  while (compareBigNum(remainingDamage, BIG_ZERO) > 0 && bodyCursor < state.bodies.length) {
    const body = state.bodies[bodyCursor];
    bodyCursor += 1;
    if (!body.alive) continue;

    // 1. Cage check.
    if (body.cage !== null) {
      if (compareBigNum(remainingDamage, body.cage.threshold) < 0) {
        remainingDamage = BIG_ZERO;
        break;
      }
      if (compareBigNum(remainingDamage, body.cage.cageHp) >= 0) {
        remainingDamage = intSubNonNeg(remainingDamage, body.cage.cageHp);
        body.cage = null;
        state.events.push({
          turn: state.turn,
          kind: 'cage_broken',
          bodyId: body.instanceId,
          detail: `Cage on ${body.name} shattered.`,
        });
      } else {
        body.cage.cageHp = intSubNonNeg(body.cage.cageHp, remainingDamage);
        remainingDamage = BIG_ZERO;
        break;
      }
    }

    if (compareBigNum(remainingDamage, BIG_ZERO) <= 0) break;

    // 2. Rival parry check.
    const rivalAura = body.config.auras.find((a) => a.kind === 'rivalParry');
    if (rivalAura && rivalAura.kind === 'rivalParry') {
      let rivalParryTotal = BIG_ZERO;
      for (let d = 0; d < rivalAura.parryDiceCount; d += 1) {
        rivalParryTotal = intAdd(rivalParryTotal, rollUniform(rng, fromNumber(rivalAura.parryDieFaces)));
      }
      const rivalAbsorbed = minBigNum(rivalParryTotal, remainingDamage);
      remainingDamage = intSubNonNeg(remainingDamage, rivalAbsorbed);
      if (body.rivalSteel !== null) {
        body.rivalSteel = intSubNonNeg(body.rivalSteel, rivalAbsorbed);
      }
      body.rivalBladeHeat = intAdd(body.rivalBladeHeat, rivalAbsorbed);

      // Blade lock when both sides parry on the same turn.
      if (activeParryDice.length > 0 && compareBigNum(rivalParryTotal, BIG_ZERO) > 0) {
        const lockLoss = fromNumber(rivalAura.lockSteelLoss);
        const steelAfter = intSubNonNeg(state.steel, lockLoss);
        const lost = intSubNonNeg(state.steel, steelAfter);
        state.steel = steelAfter;
        state.steelLostThisTurn = intAdd(state.steelLostThisTurn, lost);
        if (body.rivalSteel !== null) {
          body.rivalSteel = intSubNonNeg(body.rivalSteel, lockLoss);
        }
        state.events.push({
          turn: state.turn,
          kind: 'blade_lock',
          bodyId: body.instanceId,
          detail: `Blades locked: both swords lost ${rivalAura.lockSteelLoss} steel.`,
        });
        if (checkDefeatNow(state, rng)) return state;
      }
    }

    if (compareBigNum(remainingDamage, BIG_ZERO) <= 0) break;

    // 3. Enemy armor absorbs before HP.
    const armorAbsorbed = minBigNum(body.armor, remainingDamage);
    body.armor = intSubNonNeg(body.armor, armorAbsorbed);
    const damageToHp = intSubNonNeg(remainingDamage, armorAbsorbed);

    const preHp = getEffectiveBodyHp(state, body);
    const hpLost = minBigNum(preHp, damageToHp);
    const excessAfterKill = intSubNonNeg(damageToHp, preHp);

    if (state.sharedHp !== null) {
      state.sharedHp = intSubNonNeg(state.sharedHp, hpLost);
      for (const b of state.bodies) {
        if (b.alive) b.hp = state.sharedHp;
      }
    } else {
      body.hp = intSubNonNeg(body.hp, hpLost);
    }

    const bodyDied = compareBigNum(getEffectiveBodyHp(state, body), BIG_ZERO) <= 0;
    const totalDealt = intAdd(armorAbsorbed, hpLost);

    if (compareBigNum(totalDealt, BIG_ZERO) > 0 && !bodyDied) {
      fireTriggers(state, body, 'onHit', rng, { hitDamage: totalDealt });
      fireTriggers(state, body, 'onHurtByAtLeast', rng, { hitDamage: totalDealt });
      fireTriggers(state, body, 'hpBelowPct', rng, { hitDamage: totalDealt });

      // Also support splitOnBigHit placed directly in auras.
      for (const aura of body.config.auras) {
        if (aura.kind === 'splitOnBigHit') {
          executeSplit(state, body, aura, totalDealt);
        }
      }
    }

    if (bodyDied) {
      if (state.sharedHp !== null) {
        for (const b of state.bodies.slice()) {
          if (b.alive) handleBodyDeath(state, b, rng);
        }
        remainingDamage = BIG_ZERO;
      } else {
        handleBodyDeath(state, body, rng);
        remainingDamage = state.overkillCarries ? excessAfterKill : BIG_ZERO;
      }
    } else {
      remainingDamage = BIG_ZERO;
    }
  }

  // Victory check: if all bodies are dead, player wins immediately (skip enemy strikes).
  if (getAliveBodies(state).length === 0) {
    restoreTemporaryFightEffects(state);
    const opportunistBonus = countGhost(state, 'passive_thief_opportunist');
    const rewardDice = 1 + opportunistBonus + Math.trunc(toNumber(twinCopiesAdded));
    for (let i = 0; i < rewardDice; i += 1) {
      state.dice.push(makeFreshDie(state.nextDieId, fromNumber(DEFAULT_STARTING_DIE_FACES)));
      state.nextDieId += 1;
    }
    const temperedRepair = countGhost(state, 'passive_warrior_tempered') * 2;
    if (temperedRepair > 0) {
      state.steel = minBigNum(state.maxSteel, intAdd(state.steel, fromNumber(temperedRepair)));
    }
    state.bladeHeat = BIG_ZERO;
    state.outcome = 'victory';
    state.phase = 'finished';
    state.events.push({
      turn: state.turn,
      kind: 'victory',
      detail: 'All enemies defeated.',
    });
    return state;
  }

  // Step 7: Enemy Strikes (Left to Right, Effects in List Order).
  let rawParry = BIG_ZERO;
  for (const die of activeParryDice) {
    rawParry = intAdd(rawParry, die.rolledValue ?? BIG_ZERO);
  }
  const perParryDieBonus =
    (state.host.trayBonus === 'tray_ranger_steady_guard' ? 1 : 0) +
    (state.host.traits.includes('trait_steady_hand') ? 1 : 0);
  if (perParryDieBonus > 0 && activeParryDice.length > 0) {
    rawParry = intAdd(rawParry, fromNumber(activeParryDice.length * perParryDieBonus));
  }
  if (state.host.parryStyle === 'parry_deflect' && activeParryDice.length > 0) {
    rawParry = intAdd(rawParry, BIG_TWO);
  }

  const strikeCtx: StrikeContext = {
    remainingParryTotal: rawParry,
    remainingParryDice: activeParryDice.slice(),
    allParryDice: activeParryDice,
    highestAttackDie,
    bodyWasParried: false,
    bodyFullParried: false,
    bodyParriedDamage: BIG_ZERO,
    achievedAnyFullParry: false,
  };

  const aliveSnapshot = getAliveBodies(state);
  const actingBodies = state.attackMode === 'alternating' && aliveSnapshot.length > 0
    ? [aliveSnapshot[(state.turn - 1) % aliveSnapshot.length]]
    : aliveSnapshot;

  for (const body of actingBodies) {
    if (!body.alive || !body.revealedIntent || body.revealedIntent.stunned) continue;

    // Heal-on-parry-parity aura check.
    for (const aura of body.config.auras) {
      if (aura.kind !== 'healOnParryParity') continue;
      for (const pDie of activeParryDice) {
        const v = Math.trunc(toNumber(pDie.rolledValue ?? BIG_ZERO));
        const matches = aura.parity === 'even' ? v % 2 === 0 : v % 2 === 1;
        if (matches) {
          const healAmt = aura.healMode === 'flat' ? amountToBigNum(aura.flatAmount, BIG_ONE) : (pDie.rolledValue ?? BIG_ZERO);
          applyHealToBody(state, body, healAmt);
        }
      }
    }

    strikeCtx.bodyWasParried = false;
    strikeCtx.bodyFullParried = false;
    strikeCtx.bodyParriedDamage = BIG_ZERO;

    const intentEffects = body.revealedIntent.effects;
    const reflectEffect = intentEffects.find((e): e is Extract<EnemyEffect, { kind: 'reflect' }> => e.kind === 'reflect');
    let effectsToRun: readonly EnemyEffect[] = intentEffects;

    if (reflectEffect && reflectEffect.condition === 'emptyParryTray' && activeParryDice.length === 0) {
      effectsToRun = reflectEffect.onTriggerEffects;
      state.events.push({
        turn: state.turn,
        kind: 'reflect',
        bodyId: body.instanceId,
        detail: `${body.name}'s gaze reflected off an empty parry tray.`,
      });
    }

    for (const eff of effectsToRun) {
      executeEnemyEffect(state, body, eff, rng, strikeCtx);
    }

    // Fire onParried / onFullParried triggers on this body.
    if (strikeCtx.bodyWasParried || activeParryDice.length > 0) {
      if (strikeCtx.bodyWasParried) {
        fireTriggers(state, body, 'onParried', rng, { strikeCtx });
      }
    }
    if (strikeCtx.bodyFullParried) {
      fireTriggers(state, body, 'onFullParried', rng, { strikeCtx });
    }

    if (checkDefeatNow(state, rng)) return state;
  }

  // Step 8: End of Turn.
  // Remove parry dice matched by absorbRolledFace & any slimeMarked dice.
  for (const die of activeParryDice) {
    const valInt = Math.trunc(toNumber(die.rolledValue ?? BIG_ZERO));
    if (absorbParryFaces.has(valInt)) {
      die.absorbedForFight = true;
    }
  }
  for (const die of getActiveDice(state)) {
    if (die.slimeMarked) {
      die.absorbedForFight = true;
      die.slimeMarked = false;
    }
  }

  // Blade Heat from steel lost this turn.
  const heatMultiplier = state.guardId ? getGuardConfig(state.guardId).bladeHeatMultiplier : 1;
  state.bladeHeat = heatMultiplier === 2
    ? intAdd(state.steelLostThisTurn, state.steelLostThisTurn)
    : state.steelLostThisTurn;

  // Full parry Memory Die (+ Watchful Ghost Trait + Twin Memory copy).
  const watchfulBonus = strikeCtx.achievedAnyFullParry ? fromNumber(countGhost(state, 'passive_ranger_watchful')) : BIG_ZERO;
  const fullParryDice = strikeCtx.achievedAnyFullParry ? intAdd(BIG_ONE, watchfulBonus) : BIG_ZERO;
  state.pendingNewDice = intAdd(state.pendingNewDice, intAdd(fullParryDice, twinCopiesAdded));

  // Decrement turn-based durations (only those active prior to this turn's enemy strikes, or bleed that ticked).
  state.bleedStacks = state.bleedStacks
    .map((s) => (s.appliedTurn < state.turn ? { ...s, turnsRemaining: s.turnsRemaining - 1 } : s))
    .filter((s) => s.turnsRemaining > 0);

  if (state.hostStunTurns > 0 && state.hostStunAppliedTurn < state.turn) {
    state.hostStunTurns -= 1;
  }
  if (state.blockHostSwapTurns > 0 && state.blockHostSwapAppliedTurn < state.turn) {
    state.blockHostSwapTurns -= 1;
  }

  for (const die of state.dice) {
    if (die.boundTurns > 0 && die.boundAppliedTurn < state.turn) {
      die.boundTurns -= 1;
      if (die.boundTurns === 0) die.boundValue = null;
    }
    if (die.petrifiedDuration === 'turns' && die.petrifiedTurns > 0 && die.petrifiedAppliedTurn < state.turn) {
      die.petrifiedTurns -= 1;
      if (die.petrifiedTurns === 0) {
        die.petrifiedDuration = 'none';
        die.petrifiedValue = null;
      }
    }
  }

  const stillStolen: StolenDieRecord[] = [];
  for (const rec of state.stolenDice) {
    if (rec.duration === 'turns' && rec.appliedTurn < state.turn) {
      const nextTurns = rec.turnsRemaining - 1;
      if (nextTurns <= 0) {
        state.dice.push(cloneDie(rec.die));
      } else {
        stillStolen.push({ ...rec, turnsRemaining: nextTurns });
      }
    } else {
      stillStolen.push(rec);
    }
  }
  state.stolenDice = stillStolen;
  state.dice.sort((a, b) => a.id - b.id);

  // Decrement stun, clear tempArmorFloor, decay cages by decayPerTurn (floor 1), run turnEnd triggers.
  for (const body of state.bodies.slice()) {
    if (!body.alive) continue;
    body.tempArmorFloor = null;
    if (body.revealedIntent?.stunned && body.stunTurns > 0) {
      body.stunTurns = Math.max(0, body.stunTurns - 1);
    }
    if (body.cage !== null && body.cage.appliedTurn < state.turn) {
      const decay = fromNumber(body.cage.decayPerTurn);
      body.cage.threshold = maxBigNum(BIG_ONE, intSubNonNeg(body.cage.threshold, decay));
      body.cage.cageHp = maxBigNum(BIG_ONE, intSubNonNeg(body.cage.cageHp, decay));
    }
    fireTriggers(state, body, 'turnEnd', rng);
    body.revealedIntent = null;
  }

  state.activeCurseFaces = [];
  state.phase = 'awaiting_turn_start';
  return state;
}
