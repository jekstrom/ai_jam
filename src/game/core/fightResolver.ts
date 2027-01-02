import { z } from 'zod';
import type { SeededRng } from '../../engine/rng.ts';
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
import { rollDicePool, rollUniform } from './diceRoll.ts';
import {
  DEFAULT_STARTING_DICE_COUNT,
  DEFAULT_STARTING_DIE_FACES,
  DEFAULT_STARTING_STEEL,
  EnemyIntentSchema,
  FightEnemyConfigSchema,
  FightHostConfigSchema,
  GhostPassiveIdSchema,
  getEnemyIntentForTurn,
  type EnemyIntent,
  type FightEnemyConfig,
  type FightHostConfig,
  type GhostPassiveId,
} from './fightContentAdapter.ts';
import { GuardIdSchema, getGuardConfig, type GuardId } from './guards.ts';

/**
 * Maximum number of dice tracked individually in `FightState.dice`.
 * Any dice beyond this count are stored in `bulkPool` and rolled in O(1).
 */
export const STATISTICAL_POOL_THRESHOLD = 256;

const STATISTICAL_POOL_THRESHOLD_BIG = fromNumber(STATISTICAL_POOL_THRESHOLD);
const BIG_TWO = fromNumber(2);
const BIG_THREE = fromNumber(3);
const BIG_TEN = fromNumber(10);

const SAFE_INT_EXP10 = 14;
const SAFE_MUL_EXP10 = 7;

function intAddBigNum(a: BigNum, b: BigNum): BigNum {
  if (a.exp10 <= SAFE_INT_EXP10 && b.exp10 <= SAFE_INT_EXP10) {
    return fromNumber(Math.round(toNumber(a)) + Math.round(toNumber(b)));
  }
  return addBigNum(a, b);
}

function intSubNonNegBigNum(a: BigNum, b: BigNum): BigNum {
  if (a.exp10 <= SAFE_INT_EXP10 && b.exp10 <= SAFE_INT_EXP10) {
    return fromNumber(Math.max(0, Math.round(toNumber(a)) - Math.round(toNumber(b))));
  }
  return maxBigNum(BIG_ZERO, subBigNum(a, b));
}

function applyBladeHeatDamage(baseAttack: BigNum, heat: BigNum): BigNum {
  if (baseAttack.exp10 <= SAFE_MUL_EXP10 && heat.exp10 <= SAFE_MUL_EXP10) {
    const b = Math.max(0, Math.round(toNumber(baseAttack)));
    const h = Math.max(0, Math.round(toNumber(heat)));
    return fromNumber(Math.floor((b * (10 + h)) / 10));
  }
  return floorBigNum(
    divBigNum(mulBigNum(baseAttack, addBigNum(BIG_TEN, heat)), BIG_TEN),
  );
}

function intHalfFloorBigNum(a: BigNum): BigNum {
  if (a.exp10 <= SAFE_INT_EXP10) {
    return fromNumber(Math.floor(Math.max(0, Math.round(toNumber(a))) / 2));
  }
  return floorBigNum(divBigNum(a, BIG_TWO));
}

export const DieTraySchema = z.enum(['bag', 'hand', 'attack', 'parry']);
export type DieTray = z.infer<typeof DieTraySchema>;
export const DEFAULT_HAND_SIZE = 5;

export const FightPhaseSchema = z.enum([
  'awaiting_roll',
  'player_turn',
  'finished',
]);
export type FightPhase = z.infer<typeof FightPhaseSchema>;

export const FightOutcomeSchema = z.enum([
  'ongoing',
  'victory',
  'shattered',
  'host_fell',
]);
export type FightOutcome = z.infer<typeof FightOutcomeSchema>;

export const DieKindSchema = z.enum(['standard', 'hydra']);
export type DieKind = z.infer<typeof DieKindSchema>;

export const FightDieSchema = z.strictObject({
  id: z.number().int().min(1),
  faces: BigNumSchema,
  rolledValue: BigNumSchema.nullable(),
  tray: DieTraySchema,
  kind: DieKindSchema.optional(),
  hydraCloneRolls: z.array(BigNumSchema).optional(),
});
export type FightDie = z.infer<typeof FightDieSchema>;

export const BulkDicePoolSchema = z.strictObject({
  count: BigNumSchema,
  faces: BigNumSchema,
  attackCount: BigNumSchema,
  parryCount: BigNumSchema,
  attackRolledTotal: BigNumSchema,
  parryRolledTotal: BigNumSchema,
});
export type BulkDicePool = z.infer<typeof BulkDicePoolSchema>;

export const FightStateSchema = z.strictObject({
  schemaVersion: z.literal(1),
  turn: z.number().int().min(1),
  phase: FightPhaseSchema,
  outcome: FightOutcomeSchema,
  steel: BigNumSchema,
  maxSteel: BigNumSchema,
  bladeHeat: BigNumSchema,
  host: FightHostConfigSchema,
  hostHp: BigNumSchema,
  hostMaxHp: BigNumSchema,
  enemy: FightEnemyConfigSchema,
  enemyHp: BigNumSchema,
  enemyShield: BigNumSchema.optional(),
  enemyGlassHits: z.number().int().min(0).optional(),
  hostBleed: z.number().int().min(0).optional(),
  intent: EnemyIntentSchema,
  dice: z.array(FightDieSchema),
  bulkPool: BulkDicePoolSchema.nullable(),
  pendingNewDice: BigNumSchema,
  nextDieId: z.number().int().min(1),
  rerollUsed: z.boolean(),
  rerollLimit: z.number().int().min(0),
  edgeRuneId: z.string().min(1).nullable().optional(),
  guardId: GuardIdSchema.optional(),
  ghostTraitPassives: z.array(GhostPassiveIdSchema).optional(),
  whetstoneFacesPerHit: z.number().int().min(1).optional(),
  whetstoneGainsUsed: z.number().int().min(0).optional(),
  whetstoneGainsLimit: z.number().int().min(0).optional(),
  twinCopyMinFace: z.number().int().min(1).optional(),
  twinMaxCopiesPerTurn: z.number().int().min(1).optional(),
  echoCount: z.number().int().min(1).optional(),
});
export type FightState = z.infer<typeof FightStateSchema>;

export const TurnResolutionSchema = z.strictObject({
  turn: z.number().int().min(1),
  intent: EnemyIntentSchema,
  baseAttack: BigNumSchema,
  heatUsed: BigNumSchema,
  attackDamage: BigNumSchema,
  enemyHpAfter: BigNumSchema,
  enemyDied: z.boolean(),
  parryTotal: BigNumSchema,
  absorbed: BigNumSchema,
  overflow: BigNumSchema,
  fullParry: z.boolean(),
  steelLost: BigNumSchema,
  steelAfter: BigNumSchema,
  hostHpAfter: BigNumSchema,
  bladeHeatAfter: BigNumSchema,
  diceAdded: BigNumSchema,
  outcome: FightOutcomeSchema,
  whetstoneFaceGains: z.number().int().min(0).optional(),
  twinCopiesAdded: BigNumSchema.optional(),
  echoBonusDamage: BigNumSchema.optional(),
  enemyShieldAbsorbed: BigNumSchema.optional(),
  glassHitsBroken: z.number().int().min(0).optional(),
  glassShattered: z.boolean().optional(),
  thornsDamage: BigNumSchema.optional(),
  bleedDamage: BigNumSchema.optional(),
  enemyHealed: BigNumSchema.optional(),
  rustedFaces: z.number().int().min(0).optional(),
});
export type TurnResolution = z.infer<typeof TurnResolutionSchema>;

export type DieRollOverride = (die: FightDie, rng: SeededRng) => BigNum;

/**
 * Converts an optional number or BigNum input into a finite BigNum.
 */
function resolveBigNumOption(
  value: BigNum | number | undefined,
  fallback: BigNum,
): BigNum {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return fallback;
    }
    return fromNumber(value);
  }
  return value;
}

/**
 * Rolls one exact die and clamps the floored integer result to [1, die.faces].
 */
function rollSingleDie(
  die: FightDie,
  diceRng: SeededRng,
  rollDie?: DieRollOverride,
): BigNum {
  const maxFace = maxBigNum(BIG_ONE, floorBigNum(die.faces));
  const raw = rollDie ? rollDie(die, diceRng) : rollUniform(diceRng, maxFace);
  return minBigNum(maxFace, maxBigNum(BIG_ONE, floorBigNum(raw)));
}

/**
 * Adds newly earned Memory Dice to the pool.
 * Appends exact FightDie entries while the pool stays within STATISTICAL_POOL_THRESHOLD,
 * otherwise folds the entire count into `bulkPool` in O(1).
 */
function addDiceToPool(
  dice: readonly FightDie[],
  bulkPool: BulkDicePool | null,
  nextDieId: number,
  countToAdd: BigNum,
  faces: BigNum,
): {
  dice: FightDie[];
  bulkPool: BulkDicePool | null;
  nextDieId: number;
} {
  const normalizedCount = maxBigNum(BIG_ZERO, floorBigNum(countToAdd));
  if (compareBigNum(normalizedCount, BIG_ZERO) <= 0) {
    return {
      dice: dice.slice(),
      bulkPool: bulkPool ? { ...bulkPool } : null,
      nextDieId,
    };
  }

  const normalizedFaces = maxBigNum(BIG_ONE, floorBigNum(faces));
  const projectedExactCount = addBigNum(fromNumber(dice.length), normalizedCount);

  if (
    bulkPool === null &&
    compareBigNum(projectedExactCount, STATISTICAL_POOL_THRESHOLD_BIG) <= 0
  ) {
    // Safe small integer <= STATISTICAL_POOL_THRESHOLD (256).
    const smallAddCount = Math.floor(toNumber(normalizedCount));
    const nextDice = dice.slice();
    let currentNextId = nextDieId;

    for (let i = 0; i < smallAddCount; i += 1) {
      nextDice.push({
        id: currentNextId,
        faces: normalizedFaces,
        rolledValue: null,
        tray: 'attack',
      });
      currentNextId += 1;
    }

    return {
      dice: nextDice,
      bulkPool: null,
      nextDieId: currentNextId,
    };
  }

  if (bulkPool === null) {
    return {
      dice: dice.slice(),
      bulkPool: {
        count: normalizedCount,
        faces: normalizedFaces,
        attackCount: normalizedCount,
        parryCount: BIG_ZERO,
        attackRolledTotal: BIG_ZERO,
        parryRolledTotal: BIG_ZERO,
      },
      nextDieId,
    };
  }

  return {
    dice: dice.slice(),
    bulkPool: {
      ...bulkPool,
      count: addBigNum(bulkPool.count, normalizedCount),
      attackCount: addBigNum(bulkPool.attackCount, normalizedCount),
    },
    nextDieId,
  };
}

/**
 * Returns the total number of active dice across both exact dice and bulk pool.
 */
export function getTotalPoolCount(state: FightState): BigNum {
  return addBigNum(
    fromNumber(state.dice.length),
    state.bulkPool ? state.bulkPool.count : BIG_ZERO,
  );
}

/**
 * Creates a fresh fight state ready for the opening roll on turn 1.
 */
export function createFightState(options: {
  host: FightHostConfig;
  enemy: FightEnemyConfig;
  startingDiceCount?: BigNum | number;
  startingDieFaces?: BigNum | number;
  existingDice?: readonly FightDie[];
  startingSteel?: BigNum | number;
  maxSteel?: BigNum | number;
  startingHeat?: BigNum | number;
  startingHostHp?: BigNum | number;
  hpAlreadyIncludesTraits?: boolean;
  edgeRuneId?: string | null;
  guardId?: GuardId;
  ghostTraitPassives?: readonly GhostPassiveId[];
  whetstoneFacesPerHit?: number;
  whetstoneGainsLimit?: number;
  twinCopyMinFace?: number;
  twinMaxCopiesPerTurn?: number;
  echoCount?: number;
}): FightState {
  const { host, enemy } = options;

  let hostMaxHp = maxBigNum(BIG_ONE, host.maxHp);
  if (!options.hpAlreadyIncludesTraits) {
    if (host.traits.includes('trait_hardy')) {
      hostMaxHp = addBigNum(hostMaxHp, BIG_THREE);
    }
    if (host.traits.includes('trait_frail')) {
      hostMaxHp = maxBigNum(BIG_ONE, intSubNonNegBigNum(hostMaxHp, BIG_THREE));
    }
  }
  const hostHp = minBigNum(
    hostMaxHp,
    maxBigNum(BIG_ONE, resolveBigNumOption(options.startingHostHp, hostMaxHp)),
  );

  const maxSteel = maxBigNum(
    BIG_ZERO,
    resolveBigNumOption(options.maxSteel, fromNumber(DEFAULT_STARTING_STEEL)),
  );
  const steel = minBigNum(
    maxSteel,
    maxBigNum(BIG_ZERO, resolveBigNumOption(options.startingSteel, maxSteel)),
  );
  const bladeHeat = maxBigNum(
    BIG_ZERO,
    resolveBigNumOption(options.startingHeat, BIG_ZERO),
  );

  const startingDieFaces = maxBigNum(
    BIG_ONE,
    floorBigNum(
      resolveBigNumOption(
        options.startingDieFaces,
        fromNumber(DEFAULT_STARTING_DIE_FACES),
      ),
    ),
  );
  const startingDiceCount = maxBigNum(
    BIG_ONE,
    floorBigNum(
      resolveBigNumOption(
        options.startingDiceCount,
        fromNumber(DEFAULT_STARTING_DICE_COUNT),
      ),
    ),
  );

  let dice: FightDie[] = [];
  let bulkPool: BulkDicePool | null = null;
  let nextDieId = 1;

  if (options.existingDice && options.existingDice.length > 0) {
    dice = options.existingDice.map((die) => ({
      id: die.id,
      faces: maxBigNum(BIG_ONE, floorBigNum(die.faces)),
      rolledValue: null,
      tray: die.tray ?? 'attack',
      ...(die.kind ? { kind: die.kind } : {}),
    }));
    nextDieId = dice.reduce((max, d) => Math.max(max, d.id), 0) + 1;
  } else if (compareBigNum(startingDiceCount, STATISTICAL_POOL_THRESHOLD_BIG) <= 0) {
    const exactCount = Math.floor(toNumber(startingDiceCount));
    dice = [];
    for (let i = 0; i < exactCount; i += 1) {
      dice.push({
        id: i + 1,
        faces: startingDieFaces,
        rolledValue: null,
        tray: 'attack',
      });
    }
    nextDieId = exactCount + 1;
  } else {
    bulkPool = {
      count: startingDiceCount,
      faces: startingDieFaces,
      attackCount: startingDiceCount,
      parryCount: BIG_ZERO,
      attackRolledTotal: BIG_ZERO,
      parryRolledTotal: BIG_ZERO,
    };
  }

  const rerollLimit = host.trayBonus === 'tray_thief_quick_hands' ? 3 : 2;
  const intent: EnemyIntent = getEnemyIntentForTurn(enemy, 1);

  const baseState: FightState = {
    schemaVersion: 1,
    turn: 1,
    phase: 'awaiting_roll',
    outcome: 'ongoing',
    steel,
    maxSteel,
    bladeHeat,
    host,
    hostHp,
    hostMaxHp,
    enemy,
    enemyHp: maxBigNum(BIG_ONE, enemy.maxHp),
    enemyShield: BIG_ZERO,
    enemyGlassHits: enemy.effects?.glassShield ?? 0,
    hostBleed: 0,
    intent,
    dice,
    bulkPool,
    pendingNewDice: BIG_ZERO,
    nextDieId,
    rerollUsed: false,
    rerollLimit,
  };

  if (options.guardId) {
    baseState.guardId = GuardIdSchema.parse(options.guardId);
  }

  if (options.ghostTraitPassives && options.ghostTraitPassives.length > 0) {
    baseState.ghostTraitPassives = options.ghostTraitPassives.map((p) => GhostPassiveIdSchema.parse(p));
  }

  if (options.edgeRuneId) {
    baseState.edgeRuneId = options.edgeRuneId;
    if (options.edgeRuneId === 'rune_warrior_whetstone') {
      baseState.whetstoneFacesPerHit = Math.max(1, Math.trunc(options.whetstoneFacesPerHit ?? 1));
      baseState.whetstoneGainsUsed = 0;
      baseState.whetstoneGainsLimit = Math.max(0, Math.trunc(options.whetstoneGainsLimit ?? 6));
    } else if (options.edgeRuneId === 'rune_thief_twin') {
      baseState.twinCopyMinFace = Math.max(1, Math.trunc(options.twinCopyMinFace ?? 5));
      baseState.twinMaxCopiesPerTurn = Math.max(1, Math.trunc(options.twinMaxCopiesPerTurn ?? 1));
    } else if (options.edgeRuneId === 'rune_sorceress_echo') {
      baseState.echoCount = Math.max(1, Math.trunc(options.echoCount ?? 1));
    }
  }

  return baseState;
}

/**
 * Materializes any pending Memory Dice, rolls the entire pool for the current turn,
 * and transitions the fight into the player tray-assignment phase.
 */
export function rollFightTurn(
  state: FightState,
  diceRng: SeededRng,
  options?: { rollDie?: DieRollOverride },
): FightState {
  if (state.phase !== 'awaiting_roll' || state.outcome !== 'ongoing') {
    throw new Error(
      `Cannot roll turn while phase is "${state.phase}" and outcome is "${state.outcome}".`,
    );
  }

  const materialized = addDiceToPool(
    state.dice,
    state.bulkPool,
    state.nextDieId,
    state.pendingNewDice,
    fromNumber(DEFAULT_STARTING_DIE_FACES),
  );

  const baseRolledDice: FightDie[] = materialized.dice.map((die) => {
    const isPlaced = die.tray === 'attack' || die.tray === 'parry';
    return {
      id: die.id,
      faces: die.faces,
      rolledValue: isPlaced ? rollSingleDie(die, diceRng, options?.rollDie) : null,
      tray: die.tray,
      ...(die.kind ? { kind: die.kind } : {}),
    };
  });

  // Resolve Hydra dice: each Hydra clones `n` copies of the next die to its right in the SAME tray,
  // and each clone is rolled subsequently using the deterministic diceRng.
  const rolledDice: FightDie[] = baseRolledDice.map((die, idx) => {
    if (die.kind !== 'hydra' || die.rolledValue === null) return die;
    let nextInTray: FightDie | null = null;
    for (let j = idx + 1; j < baseRolledDice.length; j += 1) {
      if (baseRolledDice[j].tray === die.tray) {
        nextInTray = baseRolledDice[j];
        break;
      }
    }
    const cloneRolls: BigNum[] = [];
    if (nextInTray) {
      const n = Math.min(64, Math.max(1, Math.round(toNumber(die.rolledValue))));
      for (let c = 0; c < n; c += 1) {
        cloneRolls.push(rollSingleDie(nextInTray, diceRng, options?.rollDie));
      }
    }
    return {
      ...die,
      hydraCloneRolls: cloneRolls,
    };
  });

  let rolledBulkPool: BulkDicePool | null = null;
  if (materialized.bulkPool !== null) {
    if (compareBigNum(materialized.bulkPool.count, BIG_ZERO) > 0) {
      const bulkRoll = rollDicePool(
        materialized.bulkPool.faces,
        materialized.bulkPool.count,
        diceRng,
        { exactThreshold: 0 },
      );
      rolledBulkPool = {
        count: materialized.bulkPool.count,
        faces: materialized.bulkPool.faces,
        attackCount: materialized.bulkPool.count,
        parryCount: BIG_ZERO,
        attackRolledTotal: bulkRoll.total,
        parryRolledTotal: BIG_ZERO,
      };
    } else {
      rolledBulkPool = {
        ...materialized.bulkPool,
        attackCount: BIG_ZERO,
        parryCount: BIG_ZERO,
        attackRolledTotal: BIG_ZERO,
        parryRolledTotal: BIG_ZERO,
      };
    }
  }

  const intent: EnemyIntent = getEnemyIntentForTurn(state.enemy, state.turn);

  return {
    ...state,
    phase: 'player_turn',
    intent,
    dice: rolledDice,
    bulkPool: rolledBulkPool,
    pendingNewDice: BIG_ZERO,
    nextDieId: materialized.nextDieId,
    rerollUsed: false,
  };
}

/**
 * Rerolls a selected subset of exact dice once per turn during the player phase.
 */
export function rerollFightDice(
  state: FightState,
  dieIndices: readonly number[],
  diceRng: SeededRng,
  options?: { rollDie?: DieRollOverride },
): FightState {
  if (state.phase !== 'player_turn') {
    throw new Error(`Cannot reroll dice while phase is "${state.phase}".`);
  }
  if (state.rerollUsed) {
    throw new Error('Reroll has already been used this turn.');
  }

  const uniqueIndices: number[] = [];
  const seen = new Set<number>();

  for (const index of dieIndices) {
    if (!Number.isInteger(index) || index < 0 || index >= state.dice.length) {
      throw new Error(`Die index ${String(index)} is out of bounds.`);
    }
    if (!seen.has(index)) {
      seen.add(index);
      uniqueIndices.push(index);
    }
  }

  if (uniqueIndices.length > state.rerollLimit) {
    throw new Error(
      `Cannot reroll ${String(uniqueIndices.length)} dice; limit is ${String(state.rerollLimit)}.`,
    );
  }

  const nextDice = state.dice.slice();
  for (const index of uniqueIndices) {
    const die = nextDice[index];
    if (die === undefined) {
      throw new Error(`Die index ${String(index)} is out of bounds.`);
    }
    nextDice[index] = {
      ...die,
      rolledValue: rollSingleDie(die, diceRng, options?.rollDie),
    };
  }

  return {
    ...state,
    dice: nextDice,
    rerollUsed: true,
  };
}

/**
 * Moves a single exact die into either the attack or parry tray.
 * Allowed both during pre-cast planning (`awaiting_roll`) and `player_turn`.
 */
export function setDieTray(
  state: FightState,
  dieIndex: number,
  tray: DieTray,
): FightState {
  if (state.phase !== 'awaiting_roll' && state.phase !== 'player_turn') {
    throw new Error(`Cannot change die tray while phase is "${state.phase}".`);
  }
  if (!Number.isInteger(dieIndex) || dieIndex < 0 || dieIndex >= state.dice.length) {
    throw new Error(`Die index ${String(dieIndex)} is out of bounds.`);
  }

  const nextDice = state.dice.map((die, index) =>
    index === dieIndex ? { ...die, tray } : die,
  );

  return {
    ...state,
    dice: nextDice,
  };
}

/**
 * Moves a die to a target tray and places it at a specific left-to-right position
 * (before `insertBeforeIndex`, or at the right end of that tray if omitted).
 */
export function reorderDieInTray(
  state: FightState,
  dieIndex: number,
  tray: DieTray,
  insertBeforeIndex?: number,
): FightState {
  if (state.phase !== 'awaiting_roll' && state.phase !== 'player_turn') {
    throw new Error(`Cannot reorder die while phase is "${state.phase}".`);
  }
  if (!Number.isInteger(dieIndex) || dieIndex < 0 || dieIndex >= state.dice.length) {
    throw new Error(`Die index ${String(dieIndex)} is out of bounds.`);
  }

  const moved: FightDie = { ...state.dice[dieIndex], tray };
  const remaining = state.dice.filter((_, i) => i !== dieIndex);

  if (
    insertBeforeIndex !== undefined &&
    Number.isInteger(insertBeforeIndex) &&
    insertBeforeIndex >= 0 &&
    insertBeforeIndex < state.dice.length &&
    insertBeforeIndex !== dieIndex
  ) {
    const targetId = state.dice[insertBeforeIndex].id;
    const targetPos = remaining.findIndex((d) => d.id === targetId);
    if (targetPos >= 0) {
      remaining.splice(targetPos, 0, moved);
      return { ...state, dice: remaining };
    }
  }

  remaining.push(moved);
  return { ...state, dice: remaining };
}

export interface CastDieTrigger {
  readonly dieId: number;
  readonly dieIndex: number;
  readonly tray: DieTray;
  readonly kind: DieKind;
  readonly isClone: boolean;
  readonly faces: number;
  readonly rolledValue: number;
  readonly bonus: number;
  readonly totalContribution: number;
  readonly runningAttackTotal: number;
  readonly runningParryTotal: number;
  readonly label: string;
}

/**
 * Builds the ordered left-to-right per-die trigger sequence for a rolled turn
 * (Attack tray L->R, then Parry tray L->R), expanding any Hydra die into its
 * `n` subsequent clone rolls right after the Hydra triggers.
 */
export function buildCastTriggerSequence(
  rolledState: FightState,
  resolution: TurnResolution,
): CastDieTrigger[] {
  const triggers: CastDieTrigger[] = [];
  let runningAttack = 0;
  let runningParry = 0;

  const heavySwingBonus =
    (rolledState.host.trayBonus === 'tray_warrior_heavy_swing' ? 1 : 0) +
    (rolledState.host.traits.includes('trait_blooded') ? 1 : 0);
  const steadyGuardBonus = rolledState.host.trayBonus === 'tray_ranger_steady_guard' ? 1 : 0;

  const expandTray = (tray: DieTray): void => {
    const indices: number[] = [];
    rolledState.dice.forEach((die, idx) => {
      if (die.tray === tray) indices.push(idx);
    });
    const perDieBonus = tray === 'attack' ? heavySwingBonus : steadyGuardBonus;
    const prefix = tray === 'parry' ? 'BLK ' : '';
    let lastContribTriggerIdx = -1;

    for (const idx of indices) {
      const die = rolledState.dice[idx];
      const rolled = die.rolledValue ? Math.round(toNumber(die.rolledValue)) : 1;
      const faces = Math.max(1, Math.round(toNumber(die.faces)));

      if (die.kind === 'hydra') {
        const clones = die.hydraCloneRolls ?? [];
        // 1. Hydra die triggers first (adds 0 pips itself, announces clone burst!)
        triggers.push({
          dieId: die.id,
          dieIndex: idx,
          tray,
          kind: 'hydra',
          isClone: false,
          faces,
          rolledValue: rolled,
          bonus: 0,
          totalContribution: 0,
          runningAttackTotal: runningAttack,
          runningParryTotal: runningParry,
          label: clones.length > 0 ? `HYDRA ×${clones.length}` : 'HYDRA ×0',
        });
        // 2. Each clone is rolled & triggered subsequently
        for (let c = 0; c < clones.length; c += 1) {
          const cloneVal = Math.round(toNumber(clones[c]));
          const contrib = cloneVal + perDieBonus;
          if (tray === 'attack') runningAttack += contrib;
          else runningParry += contrib;
          lastContribTriggerIdx = triggers.length;
          triggers.push({
            dieId: die.id * 1000 + c + 1,
            dieIndex: idx,
            tray,
            kind: 'standard',
            isClone: true,
            faces,
            rolledValue: cloneVal,
            bonus: perDieBonus,
            totalContribution: contrib,
            runningAttackTotal: runningAttack,
            runningParryTotal: runningParry,
            label: perDieBonus > 0 ? `${prefix}+${cloneVal}+${perDieBonus}` : `${prefix}+${cloneVal}`,
          });
        }
        continue;
      }

      const contrib = rolled + perDieBonus;
      if (tray === 'attack') runningAttack += contrib;
      else runningParry += contrib;
      lastContribTriggerIdx = triggers.length;
      triggers.push({
        dieId: die.id,
        dieIndex: idx,
        tray,
        kind: 'standard',
        isClone: false,
        faces,
        rolledValue: rolled,
        bonus: perDieBonus,
        totalContribution: contrib,
        runningAttackTotal: runningAttack,
        runningParryTotal: runningParry,
        label: perDieBonus > 0 ? `${prefix}+${rolled}+${perDieBonus}` : `${prefix}+${rolled}`,
      });
    }

    // Reconcile any flat/heat/echo/deflect multipliers onto the last contributing trigger of this tray
    if (lastContribTriggerIdx >= 0) {
      const target =
        tray === 'attack'
          ? Math.round(toNumber(resolution.attackDamage))
          : Math.round(toNumber(resolution.parryTotal));
      const current = tray === 'attack' ? runningAttack : runningParry;
      if (target > current) {
        const extra = target - current;
        const prev = triggers[lastContribTriggerIdx];
        if (tray === 'attack') runningAttack = target;
        else runningParry = target;
        const heat = Math.round(toNumber(resolution.heatUsed));
        const extraTag = tray === 'attack' && heat > 0 ? `HEAT +${extra}` : `+${extra}`;
        triggers[lastContribTriggerIdx] = {
          ...prev,
          bonus: prev.bonus + extra,
          totalContribution: prev.totalContribution + extra,
          runningAttackTotal: runningAttack,
          runningParryTotal: runningParry,
          label: `${prev.label} (${extraTag})`,
        };
      }
    }
  };

  expandTray('attack');
  expandTray('parry');
  return triggers;
}

/**
 * Assigns exact dice to the parry or attack tray and optionally splits bulk dice
 * between parry and attack in O(1) while preserving the rolled total.
 */
export function setFightTrays(
  state: FightState,
  parryIndices: readonly number[],
  bulkParryFraction?: number,
): FightState {
  if (state.phase !== 'awaiting_roll' && state.phase !== 'player_turn') {
    throw new Error(`Cannot assign trays while phase is "${state.phase}".`);
  }

  const parrySet = new Set<number>();
  for (const index of parryIndices) {
    if (!Number.isInteger(index) || index < 0 || index >= state.dice.length) {
      throw new Error(`Die index ${String(index)} is out of bounds.`);
    }
    parrySet.add(index);
  }

  const nextDice: FightDie[] = state.dice.map((die, index) => ({
    ...die,
    tray: parrySet.has(index) ? 'parry' : 'attack',
  }));

  let nextBulkPool: BulkDicePool | null = state.bulkPool
    ? { ...state.bulkPool }
    : null;

  if (nextBulkPool !== null && bulkParryFraction !== undefined) {
    let clampedFraction = 0;
    if (Number.isFinite(bulkParryFraction)) {
      clampedFraction = Math.min(1, Math.max(0, bulkParryFraction));
    } else if (bulkParryFraction === Number.POSITIVE_INFINITY) {
      clampedFraction = 1;
    }

    const totalRoll = addBigNum(
      nextBulkPool.attackRolledTotal,
      nextBulkPool.parryRolledTotal,
    );

    if (
      compareBigNum(nextBulkPool.count, BIG_ZERO) <= 0 ||
      clampedFraction === 0
    ) {
      nextBulkPool = {
        ...nextBulkPool,
        attackCount: nextBulkPool.count,
        parryCount: BIG_ZERO,
        attackRolledTotal: totalRoll,
        parryRolledTotal: BIG_ZERO,
      };
    } else if (clampedFraction === 1) {
      nextBulkPool = {
        ...nextBulkPool,
        attackCount: BIG_ZERO,
        parryCount: nextBulkPool.count,
        attackRolledTotal: BIG_ZERO,
        parryRolledTotal: totalRoll,
      };
    } else {
      const parryCount = minBigNum(
        nextBulkPool.count,
        maxBigNum(
          BIG_ZERO,
          floorBigNum(mulBigNum(nextBulkPool.count, fromNumber(clampedFraction))),
        ),
      );
      const attackCount = subBigNum(nextBulkPool.count, parryCount);
      const parryRolledTotal = minBigNum(
        totalRoll,
        maxBigNum(
          BIG_ZERO,
          floorBigNum(
            divBigNum(mulBigNum(totalRoll, parryCount), nextBulkPool.count),
          ),
        ),
      );
      const attackRolledTotal = subBigNum(totalRoll, parryRolledTotal);

      nextBulkPool = {
        ...nextBulkPool,
        attackCount,
        parryCount,
        attackRolledTotal,
        parryRolledTotal,
      };
    }
  }

  return {
    ...state,
    dice: nextDice,
    bulkPool: nextBulkPool,
  };
}

/**
 * Resolves the player's attack, Blade Heat consumption, enemy strike, parry absorption,
 * steel wear, Memory Die awards, and end-of-turn outcome deterministically with no RNG.
 */
export function confirmFightTurn(state: FightState): {
  state: FightState;
  resolution: TurnResolution;
} {
  if (state.phase !== 'player_turn' || state.outcome !== 'ongoing') {
    throw new Error(
      `Cannot confirm turn while phase is "${state.phase}" and outcome is "${state.outcome}".`,
    );
  }

  // Sum exact dice left-to-right in join order.
  let exactAttackSum = BIG_ZERO;
  let exactAttackCount = 0;
  let exactParrySum = BIG_ZERO;
  let exactParryCount = 0;
  let leftmostAttackDie: FightDie | null = null;

  for (const die of state.dice) {
    if (die.tray !== 'attack' && die.tray !== 'parry') continue;
    if (die.rolledValue === null) {
      throw new Error(`Die #${String(die.id)} has no rolled value.`);
    }
    if (die.kind === 'hydra') {
      // Hydra adds 0 pips itself; each of its `n` subsequently rolled clones contributes to its tray.
      const clones = die.hydraCloneRolls ?? [];
      for (const cloneRoll of clones) {
        if (die.tray === 'attack') {
          exactAttackSum = intAddBigNum(exactAttackSum, cloneRoll);
          exactAttackCount += 1;
        } else {
          exactParrySum = intAddBigNum(exactParrySum, cloneRoll);
          exactParryCount += 1;
        }
      }
      continue;
    }
    if (die.tray === 'attack') {
      if (leftmostAttackDie === null) leftmostAttackDie = die;
      exactAttackSum = intAddBigNum(exactAttackSum, die.rolledValue);
      exactAttackCount += 1;
    } else {
      exactParrySum = intAddBigNum(exactParrySum, die.rolledValue);
      exactParryCount += 1;
    }
  }

  const bulkAttackSum = state.bulkPool
    ? state.bulkPool.attackRolledTotal
    : BIG_ZERO;
  const bulkAttackCount = state.bulkPool ? state.bulkPool.attackCount : BIG_ZERO;

  const attackDieCount = addBigNum(fromNumber(exactAttackCount), bulkAttackCount);
  let rawAttack = addBigNum(exactAttackSum, bulkAttackSum);

  // NEXT-03 edge runes: Echoing Pip (`rune_sorceress_echo`) & Twin Memory (`rune_thief_twin`).
  const hasEchoRune = state.edgeRuneId === 'rune_sorceress_echo';
  let echoBonusDamage = BIG_ZERO;
  if (hasEchoRune && leftmostAttackDie && leftmostAttackDie.rolledValue !== null) {
    const echoes = Math.max(1, Math.trunc(state.echoCount ?? 1));
    echoBonusDamage = mulBigNum(leftmostAttackDie.rolledValue, fromNumber(echoes));
    rawAttack = intAddBigNum(rawAttack, echoBonusDamage);
  }

  const hasTwinRune = state.edgeRuneId === 'rune_thief_twin';
  let twinCopiesAdded = BIG_ZERO;
  if (hasTwinRune && leftmostAttackDie && leftmostAttackDie.rolledValue !== null) {
    const minFace = fromNumber(Math.max(1, Math.trunc(state.twinCopyMinFace ?? 5)));
    if (compareBigNum(leftmostAttackDie.rolledValue, minFace) >= 0) {
      const cap = Math.max(1, Math.trunc(state.twinMaxCopiesPerTurn ?? 1));
      twinCopiesAdded = fromNumber(Math.min(1, cap));
    }
  }

  const perAttackDieBonus =
    (state.host.trayBonus === 'tray_warrior_heavy_swing' ? 1 : 0) +
    (state.host.traits.includes('trait_blooded') ? 1 : 0);
  if (perAttackDieBonus > 0 && compareBigNum(attackDieCount, BIG_ZERO) > 0) {
    rawAttack = addBigNum(
      rawAttack,
      mulBigNum(attackDieCount, fromNumber(perAttackDieBonus)),
    );
  }

  if (
    state.host.trayBonus === 'tray_sorceress_spell_edge' &&
    compareBigNum(attackDieCount, BIG_ZERO) > 0
  ) {
    rawAttack = intAddBigNum(rawAttack, BIG_TWO);
  }

  // Enemy passive: Flat Armor subtracts per individual Attack die (rewards heavy Strength dice!)
  const flatArmor = state.enemy.effects?.flatArmor ?? 0;
  if (flatArmor > 0 && compareBigNum(attackDieCount, BIG_ZERO) > 0) {
    const armorReduction = mulBigNum(attackDieCount, fromNumber(flatArmor));
    rawAttack = intSubNonNegBigNum(rawAttack, armorReduction);
  }

  const baseAttack = maxBigNum(BIG_ZERO, rawAttack);
  const heatUsed = maxBigNum(BIG_ZERO, state.bladeHeat);
  let attackDamage = applyBladeHeatDamage(baseAttack, heatUsed);

  // Enemy passive: Glass Barrier absorbs hits until broken (rewards multi-die / Hydra swarms!)
  let enemyGlassHitsAfter = state.enemyGlassHits ?? 0;
  let glassHitsBroken = 0;
  let glassShattered = false;
  if (enemyGlassHitsAfter > 0 && compareBigNum(attackDieCount, BIG_ZERO) > 0) {
    const hits = Math.max(0, Math.min(999, Math.floor(toNumber(attackDieCount))));
    glassHitsBroken = Math.min(enemyGlassHitsAfter, hits);
    enemyGlassHitsAfter = Math.max(0, enemyGlassHitsAfter - glassHitsBroken);
    if (enemyGlassHitsAfter > 0) {
      attackDamage = BIG_ZERO;
    } else {
      glassShattered = true;
    }
  }

  // Enemy Shield absorbs incoming Attack damage before enemy HP
  let enemyShieldAfter = state.enemyShield ?? BIG_ZERO;
  let enemyShieldAbsorbed = BIG_ZERO;
  let hpDamage = attackDamage;
  if (compareBigNum(enemyShieldAfter, BIG_ZERO) > 0 && compareBigNum(hpDamage, BIG_ZERO) > 0) {
    enemyShieldAbsorbed = minBigNum(enemyShieldAfter, hpDamage);
    enemyShieldAfter = intSubNonNegBigNum(enemyShieldAfter, enemyShieldAbsorbed);
    hpDamage = intSubNonNegBigNum(hpDamage, enemyShieldAbsorbed);
  }

  let enemyHpAfter = intSubNonNegBigNum(state.enemyHp, hpDamage);
  const enemyDied = compareBigNum(enemyHpAfter, BIG_ZERO) <= 0;

  const ghostPassives = state.ghostTraitPassives ?? [];
  const countGhost = (id: GhostPassiveId): number => {
    let n = 0;
    for (const p of ghostPassives) {
      if (p === id) n += 1;
    }
    return n;
  };

  // ENG-S4 Whetstone: after the attack resolves with damage > 0, each attack die
  // left-to-right gains +facesPerHit faces up to the per-fight cap (default 6).
  const hasWhetstone = state.edgeRuneId === 'rune_warrior_whetstone';
  let diceAfterWhetstone: FightDie[] = state.dice;
  let bulkAfterWhetstone: BulkDicePool | null = state.bulkPool;
  let whetstoneGainsThisTurn = 0;
  let whetstoneGainsUsedAfter = state.whetstoneGainsUsed ?? 0;

  if (hasWhetstone && compareBigNum(attackDamage, BIG_ZERO) > 0) {
    const facesPerHit = fromNumber(Math.max(1, Math.trunc(state.whetstoneFacesPerHit ?? 1)));
    const gainsLimit = Math.max(0, Math.trunc(state.whetstoneGainsLimit ?? 6));
    let remaining = Math.max(0, gainsLimit - whetstoneGainsUsedAfter);
    if (remaining > 0) {
      diceAfterWhetstone = state.dice.map((die) => {
        if (die.tray === 'attack' && remaining > 0) {
          remaining -= 1;
          whetstoneGainsThisTurn += 1;
          return {
            ...die,
            faces: intAddBigNum(die.faces, facesPerHit),
          };
        }
        return die;
      });
      if (
        bulkAfterWhetstone !== null &&
        remaining > 0 &&
        compareBigNum(bulkAfterWhetstone.attackCount, BIG_ZERO) > 0 &&
        compareBigNum(bulkAfterWhetstone.attackCount, fromNumber(remaining)) <= 0
      ) {
        const bulkGains = Math.floor(toNumber(bulkAfterWhetstone.attackCount));
        remaining -= bulkGains;
        whetstoneGainsThisTurn += bulkGains;
        bulkAfterWhetstone = {
          ...bulkAfterWhetstone,
          faces: intAddBigNum(bulkAfterWhetstone.faces, facesPerHit),
        };
      }
      whetstoneGainsUsedAfter += whetstoneGainsThisTurn;
    }
  }

  if (enemyDied) {
    const opportunistBonus = fromNumber(countGhost('passive_thief_opportunist'));
    const diceAdded = intAddBigNum(intAddBigNum(BIG_ONE, opportunistBonus), twinCopiesAdded);
    const updatedPool = addDiceToPool(
      diceAfterWhetstone,
      bulkAfterWhetstone,
      state.nextDieId,
      diceAdded,
      fromNumber(DEFAULT_STARTING_DIE_FACES),
    );

    const temperedRepair = countGhost('passive_warrior_tempered') * 2;
    const steelAfterWin = temperedRepair > 0
      ? minBigNum(state.maxSteel, intAddBigNum(state.steel, fromNumber(temperedRepair)))
      : state.steel;

    const resolution: TurnResolution = {
      turn: state.turn,
      intent: state.intent,
      baseAttack,
      heatUsed,
      attackDamage,
      enemyHpAfter,
      enemyDied: true,
      parryTotal: BIG_ZERO,
      absorbed: BIG_ZERO,
      overflow: BIG_ZERO,
      fullParry: false,
      steelLost: BIG_ZERO,
      steelAfter: steelAfterWin,
      hostHpAfter: state.hostHp,
      bladeHeatAfter: BIG_ZERO,
      diceAdded,
      outcome: 'victory',
      ...(hasWhetstone ? { whetstoneFaceGains: whetstoneGainsThisTurn } : {}),
      ...(hasTwinRune ? { twinCopiesAdded } : {}),
      ...(hasEchoRune ? { echoBonusDamage } : {}),
      ...(compareBigNum(enemyShieldAbsorbed, BIG_ZERO) > 0 ? { enemyShieldAbsorbed } : {}),
      ...(glassHitsBroken > 0 ? { glassHitsBroken } : {}),
      ...(glassShattered ? { glassShattered } : {}),
    };

    const nextState: FightState = {
      ...state,
      phase: 'finished',
      outcome: 'victory',
      steel: steelAfterWin,
      bladeHeat: BIG_ZERO,
      enemyHp: enemyHpAfter,
      enemyShield: enemyShieldAfter,
      enemyGlassHits: enemyGlassHitsAfter,
      hostBleed: 0,
      dice: updatedPool.dice,
      bulkPool: updatedPool.bulkPool,
      pendingNewDice: BIG_ZERO,
      nextDieId: updatedPool.nextDieId,
      ...(hasWhetstone ? { whetstoneGainsUsed: whetstoneGainsUsedAfter } : {}),
    };

    return { state: nextState, resolution };
  }

  // Enemy survived: resolve incoming strike + enemy move effects & passives.
  const enemyTarget = state.enemy.target ?? 'host';
  const moveEff = state.intent.effect;
  const hitMult = moveEff?.multiHit && moveEff.multiHit > 1 ? moveEff.multiHit : 1;
  const intentAmount = mulBigNum(maxBigNum(BIG_ZERO, state.intent.amount), fromNumber(hitMult));

  let parryTotal = BIG_ZERO;
  let absorbed = BIG_ZERO;
  let overflow = BIG_ZERO;
  let fullParry = false;
  let steelDamage = BIG_ZERO;

  if (enemyTarget === 'steel') {
    // ENG-S1: Acid targets Pip's steel directly, ignores the parry tray, and still adds Blade Heat.
    steelDamage = intentAmount;
  } else {
    const bulkParrySum = bulkAfterWhetstone
      ? bulkAfterWhetstone.parryRolledTotal
      : BIG_ZERO;
    const bulkParryCount = bulkAfterWhetstone ? bulkAfterWhetstone.parryCount : BIG_ZERO;

    const parryDieCount = addBigNum(fromNumber(exactParryCount), bulkParryCount);
    let rawParry = addBigNum(exactParrySum, bulkParrySum);

    const perParryDieBonus =
      (state.host.trayBonus === 'tray_ranger_steady_guard' ? 1 : 0) +
      (state.host.traits.includes('trait_steady_hand') ? 1 : 0);
    if (perParryDieBonus > 0 && compareBigNum(parryDieCount, BIG_ZERO) > 0) {
      rawParry = addBigNum(rawParry, mulBigNum(parryDieCount, fromNumber(perParryDieBonus)));
    }
    if (state.host.parryStyle === 'parry_deflect' && compareBigNum(parryDieCount, BIG_ZERO) > 0) {
      rawParry = intAddBigNum(rawParry, BIG_TWO);
    }

    parryTotal = maxBigNum(BIG_ZERO, rawParry);
    absorbed = minBigNum(parryTotal, intentAmount);
    fullParry =
      compareBigNum(intentAmount, BIG_ZERO) > 0 &&
      compareBigNum(parryTotal, intentAmount) >= 0;

    steelDamage = absorbed;
    if (state.host.parryStyle === 'parry_slip' && fullParry) {
      steelDamage = intHalfFloorBigNum(absorbed);
    } else if (state.host.parryStyle === 'parry_ward') {
      steelDamage = intSubNonNegBigNum(absorbed, BIG_ONE);
    }
    if (state.host.traits.includes('trait_scarred_grip') && compareBigNum(absorbed, BIG_ZERO) > 0) {
      steelDamage = intAddBigNum(steelDamage, BIG_ONE);
    }
    const wardsStacks = countGhost('passive_sorceress_wards');
    if (wardsStacks > 0) {
      steelDamage = intSubNonNegBigNum(steelDamage, fromNumber(wardsStacks));
    }
    if (state.guardId) {
      const guardReduction = getGuardConfig(state.guardId).parrySteelReduction;
      if (guardReduction > 0) {
        steelDamage = intSubNonNegBigNum(steelDamage, fromNumber(guardReduction));
      }
    }
    overflow = intSubNonNegBigNum(intentAmount, absorbed);
    if (state.host.traits.includes('trait_reckless') && compareBigNum(overflow, BIG_ZERO) > 0) {
      overflow = intAddBigNum(overflow, BIG_ONE);
    }
  }

  // Extra unblockable Acid Steel corrosion from move effect
  if (moveEff?.acidSteel && moveEff.acidSteel > 0) {
    steelDamage = intAddBigNum(steelDamage, fromNumber(moveEff.acidSteel));
  }

  // Thorns passive: pricks the Host when attacking a thorny enemy
  const thornsAmt = state.enemy.effects?.thorns ?? 0;
  const thornsDamage =
    thornsAmt > 0 && compareBigNum(attackDieCount, BIG_ZERO) > 0
      ? fromNumber(thornsAmt)
      : BIG_ZERO;

  // Bleed: enemy move inflicts Bleed; active Bleed ticks onto Host and decays by 1
  let hostBleedAfter = (state.hostBleed ?? 0) + (moveEff?.bleed ?? 0);
  const bleedDamage = hostBleedAfter > 0 ? fromNumber(hostBleedAfter) : BIG_ZERO;
  if (hostBleedAfter > 0) {
    hostBleedAfter = Math.max(0, hostBleedAfter - 1);
  }

  // Enemy Fortify Shield + Siphon/Regen healing
  if (moveEff?.fortifyArmor && moveEff.fortifyArmor > 0) {
    enemyShieldAfter = intAddBigNum(enemyShieldAfter, fromNumber(moveEff.fortifyArmor));
  }
  const healAmt = (moveEff?.siphonHeal ?? 0) + (state.enemy.effects?.regenPerTurn ?? 0);
  let enemyHealed = BIG_ZERO;
  if (healAmt > 0) {
    const healedHp = minBigNum(state.enemy.maxHp, intAddBigNum(enemyHpAfter, fromNumber(healAmt)));
    enemyHealed = intSubNonNegBigNum(healedHp, enemyHpAfter);
    enemyHpAfter = healedHp;
  }

  // Rust Face: corrodes highest-face placed die by -rustFace (down to d4)
  let rustedFaces = 0;
  if (moveEff?.rustFace && moveEff.rustFace > 0) {
    let bestIdx = -1;
    let bestFaces = 4;
    for (let i = 0; i < diceAfterWhetstone.length; i += 1) {
      const d = diceAfterWhetstone[i];
      if (d.tray !== 'attack' && d.tray !== 'parry') continue;
      const f = Math.round(toNumber(d.faces));
      if (f > bestFaces) {
        bestFaces = f;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      const targetF = Math.max(4, bestFaces - moveEff.rustFace);
      rustedFaces = bestFaces - targetF;
      if (rustedFaces > 0) {
        diceAfterWhetstone = diceAfterWhetstone.map((d, i) =>
          i === bestIdx ? { ...d, faces: fromNumber(targetF) } : d,
        );
      }
    }
  }

  const totalHostDamage = intAddBigNum(intAddBigNum(overflow, thornsDamage), bleedDamage);
  const steelAfter = intSubNonNegBigNum(state.steel, steelDamage);
  const steelLost = intSubNonNegBigNum(state.steel, steelAfter);
  const hostHpAfter = intSubNonNegBigNum(state.hostHp, totalHostDamage);
  const watchfulBonus = fullParry ? fromNumber(countGhost('passive_ranger_watchful')) : BIG_ZERO;
  const fullParryDice = fullParry ? intAddBigNum(BIG_ONE, watchfulBonus) : BIG_ZERO;
  const diceAdded = intAddBigNum(fullParryDice, twinCopiesAdded);
  const heatMultiplier = state.guardId ? getGuardConfig(state.guardId).bladeHeatMultiplier : 1;
  const bladeHeatAfter = heatMultiplier === 2 ? intAddBigNum(steelLost, steelLost) : steelLost;

  let outcome: FightOutcome = 'ongoing';
  let phase: FightPhase = 'awaiting_roll';
  let nextTurn = state.turn;
  let nextPendingNewDice = state.pendingNewDice;
  let nextIntent: EnemyIntent = state.intent;

  if (compareBigNum(steelAfter, BIG_ZERO) <= 0) {
    outcome = 'shattered';
    phase = 'finished';
  } else if (compareBigNum(hostHpAfter, BIG_ZERO) <= 0) {
    outcome = 'host_fell';
    phase = 'finished';
  } else {
    nextTurn = state.turn + 1;
    nextPendingNewDice = addBigNum(state.pendingNewDice, diceAdded);
    nextIntent = getEnemyIntentForTurn(state.enemy, nextTurn);
  }

  const resolution: TurnResolution = {
    turn: state.turn,
    intent: state.intent,
    baseAttack,
    heatUsed,
    attackDamage,
    enemyHpAfter,
    enemyDied: false,
    parryTotal,
    absorbed,
    overflow,
    fullParry,
    steelLost,
    steelAfter,
    hostHpAfter,
    bladeHeatAfter,
    diceAdded,
    outcome,
    ...(hasWhetstone ? { whetstoneFaceGains: whetstoneGainsThisTurn } : {}),
    ...(hasTwinRune ? { twinCopiesAdded } : {}),
    ...(hasEchoRune ? { echoBonusDamage } : {}),
    ...(compareBigNum(enemyShieldAbsorbed, BIG_ZERO) > 0 ? { enemyShieldAbsorbed } : {}),
    ...(glassHitsBroken > 0 ? { glassHitsBroken } : {}),
    ...(glassShattered ? { glassShattered } : {}),
    ...(compareBigNum(thornsDamage, BIG_ZERO) > 0 ? { thornsDamage } : {}),
    ...(compareBigNum(bleedDamage, BIG_ZERO) > 0 ? { bleedDamage } : {}),
    ...(compareBigNum(enemyHealed, BIG_ZERO) > 0 ? { enemyHealed } : {}),
    ...(rustedFaces > 0 ? { rustedFaces } : {}),
  };

  const nextDiceClean: FightDie[] =
    phase === 'awaiting_roll'
      ? diceAfterWhetstone.map((d) => ({
          id: d.id,
          faces: d.faces,
          rolledValue: null,
          tray: d.tray === 'bag' ? 'bag' : 'bag',
          ...(d.kind ? { kind: d.kind } : {}),
        }))
      : diceAfterWhetstone;

  const nextState: FightState = {
    ...state,
    turn: nextTurn,
    phase,
    outcome,
    steel: steelAfter,
    bladeHeat: bladeHeatAfter,
    hostHp: hostHpAfter,
    enemyHp: enemyHpAfter,
    enemyShield: enemyShieldAfter,
    enemyGlassHits: enemyGlassHitsAfter,
    hostBleed: hostBleedAfter,
    intent: nextIntent,
    dice: nextDiceClean,
    bulkPool: bulkAfterWhetstone,
    pendingNewDice: nextPendingNewDice,
    ...(hasWhetstone ? { whetstoneGainsUsed: whetstoneGainsUsedAfter } : {}),
  };

  return { state: nextState, resolution };
}

/**
 * Draws a random selection of dice from the Bag into the player's Hand for the turn.
 * Materializes any pending newly-earned dice directly into the bag first.
 */
export function drawHandFromBag(
  state: FightState,
  diceRng: SeededRng,
  handSize = DEFAULT_HAND_SIZE,
): FightState {
  const materialized = addDiceToPool(
    state.dice,
    state.bulkPool,
    state.nextDieId,
    state.pendingNewDice,
    fromNumber(DEFAULT_STARTING_DIE_FACES),
  );

  // All newly materialized dice go directly into the bag
  const dice: FightDie[] = materialized.dice.map((d, idx) => ({
    ...d,
    rolledValue: null,
    tray:
      idx >= state.dice.length
        ? 'bag'
        : d.tray === 'hand' || d.tray === 'attack' || d.tray === 'parry'
          ? d.tray
          : 'bag',
  }));

  let bagIndices: number[] = [];
  for (let i = 0; i < dice.length; i += 1) {
    if (dice[i].tray === 'bag') bagIndices.push(i);
  }

  // If fewer than handSize dice remain in the bag, cycle all dice back into the bag first
  const targetCount = Math.max(1, Math.min(handSize, dice.length));
  if (bagIndices.length < targetCount) {
    for (let i = 0; i < dice.length; i += 1) {
      dice[i] = { ...dice[i], tray: 'bag', rolledValue: null };
    }
    bagIndices = dice.map((_, idx) => idx);
  }

  // Deterministic Fisher-Yates partial shuffle to pick `targetCount` random dice from bag -> hand
  const pool = bagIndices.slice();
  const chosen = new Set<number>();
  for (let k = 0; k < targetCount && pool.length > 0; k += 1) {
    const pickPos = Math.min(
      pool.length - 1,
      Math.max(0, Math.round(toNumber(rollUniform(diceRng, fromNumber(pool.length)))) - 1),
    );
    chosen.add(pool[pickPos]);
    pool[pickPos] = pool[pool.length - 1];
    pool.pop();
  }

  const nextDice = dice.map((d, idx) =>
    chosen.has(idx) ? { ...d, tray: 'hand' as const, rolledValue: null } : d,
  );

  return {
    ...state,
    dice: nextDice,
    bulkPool: materialized.bulkPool,
    pendingNewDice: BIG_ZERO,
    nextDieId: materialized.nextDieId,
  };
}
