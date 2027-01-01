/**
 * Thin adapter between the combat UI and the pure combat core.
 *
 * TEMPORARY STUB CORE:
 * The Jam Engine Programmer owns the fight rules in src/game/core/.
 * Until that core reducer lands, StubCombatCoreAdapter implements the Jan 4
 * slice rules from docs/SLICE.md deterministically with SeededRng and BigNum
 * so the diegetic trays, resolve flow, host-pick, clear, and shatter screens
 * can be built, tested, and verified end to end.
 *
 * To swap in the real core, implement CombatCoreAdapter and pass it into
 * createCombatController(). No UI module implements fight math directly.
 */
import { SeededRng, hashSeed } from '../../engine/rng.ts';
import {
  BIG_ZERO,
  addBigNum,
  fromNumber,
  toNumber,
  type BigNum,
} from '../core/bigNum.ts';
import { rollUniform } from '../core/diceRoll.ts';
import { SPHERE_FACE_BUCKET } from '../../dice/handoff.ts';
import type {
  CombatAction,
  CombatDie,
  CombatResolveEvent,
  CombatState,
  CombatStepResult,
  EnemyState,
  HostCandidate,
  HostState,
  RigId,
  SliceStateId,
  SwordState,
  WearStage,
} from './combatSchema.ts';

export interface CombatCoreAdapter {
  readonly isStub: boolean;
  createInitialState(options?: { seed?: number; startIn?: SliceStateId }): CombatState;
  dispatch(state: CombatState, action: CombatAction): CombatStepResult;
}

function safeToNumber(a: BigNum): number | null {
  const n = toNumber(a);
  return Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER ? n : null;
}

export function computeWearStage(current: number, max: number): WearStage {
  if (max <= 0 || current <= 0) return 3;
  const ratio = current / max;
  if (ratio > 0.7) return 0;
  if (ratio > 0.4) return 1;
  if (ratio > 0.15) return 2;
  return 3;
}

function facesToBucket(faces: BigNum): number {
  const n = safeToNumber(faces);
  if (n === null || n > 100) return SPHERE_FACE_BUCKET;
  return Math.max(2, Math.trunc(n));
}

interface HostArchetype {
  classId: string;
  className: string;
  rigId: RigId;
  baseHp: number;
  ego: number;
  mapDrive: number;
  parryStyleName: string;
  trayBonusName: string;
  trayBonusSummary: string;
  passiveName: string;
  maxRerolls: number;
  attackBonusPerDie: number;
  parryBonusPerDie: number;
}

const HOST_ARCHETYPES: readonly HostArchetype[] = [
  {
    classId: 'host_class_warrior',
    className: 'Warrior',
    rigId: 'warrior',
    baseHp: 12,
    ego: 3,
    mapDrive: 2,
    parryStyleName: 'Brace',
    trayBonusName: 'Heavy Swing',
    trayBonusSummary: '+1 damage per attack die',
    passiveName: 'Tempered',
    maxRerolls: 2,
    attackBonusPerDie: 1,
    parryBonusPerDie: 0,
  },
  {
    classId: 'host_class_ranger',
    className: 'Ranger',
    rigId: 'ranger',
    baseHp: 10,
    ego: 4,
    mapDrive: 3,
    parryStyleName: 'Deflect',
    trayBonusName: 'Steady Guard',
    trayBonusSummary: '+1 block per parry die',
    passiveName: 'Watchful',
    maxRerolls: 2,
    attackBonusPerDie: 0,
    parryBonusPerDie: 1,
  },
  {
    classId: 'host_class_thief',
    className: 'Thief',
    rigId: 'thief',
    baseHp: 9,
    ego: 5,
    mapDrive: 4,
    parryStyleName: 'Slip',
    trayBonusName: 'Quick Hands',
    trayBonusSummary: '3 rerolls per turn',
    passiveName: 'Opportunist',
    maxRerolls: 3,
    attackBonusPerDie: 0,
    parryBonusPerDie: 0,
  },
  {
    classId: 'host_class_sorceress',
    className: 'Sorceress',
    rigId: 'sorceress',
    baseHp: 8,
    ego: 5,
    mapDrive: 3,
    parryStyleName: 'Ward',
    trayBonusName: 'Spell Edge',
    trayBonusSummary: '+1 damage per attack die',
    passiveName: 'Wards',
    maxRerolls: 2,
    attackBonusPerDie: 1,
    parryBonusPerDie: 0,
  },
];

const FIRST_NAMES = ['Brannoc', 'Corvin', 'Maera', 'Osric', 'Tamsin', 'Ysolde'] as const;
const EPITHETS = ['Ashwalker', 'Graveborn', 'of the Fens', 'One-Eye', 'the Red', 'the Starved'] as const;
const BOONS = ['Hardy (+2 HP)', 'Steady Hand (+1 Atk)', 'Blooded (+1 Parry)'] as const;
const FLAWS = ['Frail (-1 HP)', 'Reckless', 'Scarred Grip'] as const;

function generateHostCandidates(seed: number): HostCandidate[] {
  const rng = new SeededRng(hashSeed(`${seed}:${'hosts'}`));
  const usedNames = new Set<string>();
  const out: HostCandidate[] = [];

  for (let i = 0; i < 3; i++) {
    const arch = HOST_ARCHETYPES[rng.intRange(0, HOST_ARCHETYPES.length - 1)];
    let first = FIRST_NAMES[rng.intRange(0, FIRST_NAMES.length - 1)];
    let epithet = EPITHETS[rng.intRange(0, EPITHETS.length - 1)];
    let guard = 0;
    while (usedNames.has(`${first} ${epithet}`) && guard < 12) {
      first = FIRST_NAMES[rng.intRange(0, FIRST_NAMES.length - 1)];
      epithet = EPITHETS[rng.intRange(0, EPITHETS.length - 1)];
      guard++;
    }
    usedNames.add(`${first} ${epithet}`);

    const boon = BOONS[rng.intRange(0, BOONS.length - 1)];
    const flaw = FLAWS[rng.intRange(0, FLAWS.length - 1)];
    let maxHp = arch.baseHp;
    let atkBonus = arch.attackBonusPerDie;
    let parryBonus = arch.parryBonusPerDie;
    if (boon.startsWith('Hardy')) maxHp += 2;
    if (boon.startsWith('Steady Hand')) atkBonus += 1;
    if (boon.startsWith('Blooded')) parryBonus += 1;
    if (flaw.startsWith('Frail')) maxHp = Math.max(1, maxHp - 1);

    out.push({
      id: `host_${seed}_${i}`,
      name: first,
      epithet,
      classId: arch.classId,
      className: arch.className,
      rigId: arch.rigId,
      maxHp,
      ego: arch.ego,
      mapDrive: arch.mapDrive,
      parryStyleName: arch.parryStyleName,
      trayBonusName: arch.trayBonusName,
      trayBonusSummary: arch.trayBonusSummary,
      passiveName: arch.passiveName,
      traits: [boon, flaw],
      maxRerolls: arch.maxRerolls,
      attackBonusPerDie: atkBonus,
      parryBonusPerDie: parryBonus,
    });
  }
  return out;
}

function hostFromCandidate(c: HostCandidate): HostState {
  return {
    id: c.id,
    name: c.name,
    epithet: c.epithet,
    classId: c.classId,
    className: c.className,
    rigId: c.rigId,
    hp: c.maxHp,
    maxHp: c.maxHp,
    level: 1,
    xp: 0,
    xpToNext: 10,
    ego: c.ego,
    parryStyleName: c.parryStyleName,
    trayBonusName: c.trayBonusName,
    passiveName: c.passiveName,
    traits: [...c.traits],
    woundStage: 0,
    attackBonusPerDie: c.attackBonusPerDie,
    parryBonusPerDie: c.parryBonusPerDie,
  };
}

function enemyIntentForTurn(turn: number): Pick<EnemyState, 'intentKind' | 'intentLabel' | 'intentDamage' | 'intentTarget' | 'telegraphActive'> {
  const isHeavy = turn % 2 === 0;
  return {
    intentKind: isHeavy ? 'heavy_strike' : 'strike',
    intentLabel: isHeavy ? 'Heavy Strike' : 'Strike',
    intentDamage: fromNumber(isHeavy ? 6 : 4),
    intentTarget: 'host_hp',
    telegraphActive: true,
  };
}

function computePreviews(
  dice: readonly CombatDie[],
  host: HostState,
  sword: SwordState,
): { attackPreviewTotal: BigNum; parryPreviewTotal: BigNum } {
  let atkBase = BIG_ZERO;
  let parryTotal = BIG_ZERO;
  for (const die of dice) {
    if (die.tray === 'attack') {
      const contrib = addBigNum(die.rolledValue, fromNumber(host.attackBonusPerDie));
      atkBase = addBigNum(atkBase, contrib);
    } else {
      const contrib = addBigNum(die.rolledValue, fromNumber(host.parryBonusPerDie));
      parryTotal = addBigNum(parryTotal, contrib);
    }
  }
  const atkSafe = safeToNumber(atkBase);
  const attackPreviewTotal = atkSafe !== null
    ? fromNumber(Math.floor(atkSafe * (1 + 0.1 * sword.bladeHeat)))
    : atkBase;
  return { attackPreviewTotal, parryPreviewTotal: parryTotal };
}

function rollDicePool(dice: readonly CombatDie[], seed: number, turn: number, rollNonce: number): CombatDie[] {
  const rng = new SeededRng(hashSeed(`${seed}:${`dice_${turn}_${rollNonce}`}`));
  return dice.map((d) => ({
    ...d,
    rolledValue: rollUniform(rng, d.faces),
    tray: 'attack',
    rerolledThisTurn: false,
    selectedForReroll: false,
  }));
}

/**
 * TEMPORARY STUB CORE implementing docs/SLICE.md rules until the Engine
 * Programmer's pure core combat module lands in src/game/core/.
 */
export class StubCombatCoreAdapter implements CombatCoreAdapter {
  readonly isStub = true;

  createInitialState(options?: { seed?: number; startIn?: SliceStateId }): CombatState {
    const seed = Math.max(0, Math.trunc(options?.seed ?? 7));
    const startIn: SliceStateId = options?.startIn ?? 'fight';
    const candidates = generateHostCandidates(seed);
    const chosen = candidates[0];
    const host = hostFromCandidate(chosen);
    const sword: SwordState = {
      steel: 40,
      maxSteel: 40,
      bladeHeat: 0,
      wearStage: 0,
      guardVariant: 'oath_guard_iron',
      edgeRuneId: null,
      runeGlow: 0.35,
      deathNotches: 0,
      alignment: 0,
    };
    const enemy: EnemyState = {
      id: 'enemy_barrow_thrall',
      name: 'Barrow Thrall',
      rigId: 'goblin',
      hp: 36,
      maxHp: 36,
      ...enemyIntentForTurn(1),
    };
    const baseDice: CombatDie[] = [0, 1, 2].map((idx) => ({
      id: idx + 1,
      defId: 'die_memory_d6',
      faces: fromNumber(6),
      faceBucket: 6,
      rolledValue: fromNumber(1),
      tray: 'attack',
      order: idx,
      rerolledThisTurn: false,
      selectedForReroll: false,
    }));
    const rolled = rollDicePool(baseDice, seed, 1, 0);
    const previews = computePreviews(rolled, host, sword);

    return {
      schemaVersion: 1,
      seed,
      sliceState: startIn,
      turn: 1,
      phase: startIn === 'clear' ? 'cleared' : startIn === 'shatter' ? 'shattered' : 'planning',
      dice: rolled,
      diceCount: fromNumber(rolled.length),
      ...previews,
      lastDamageDealt: BIG_ZERO,
      rerollsRemaining: chosen.maxRerolls,
      maxRerollsPerTurn: chosen.maxRerolls,
      host,
      sword,
      enemy,
      hostCandidates: candidates,
      lastResolveEvents: [],
      usingStubCore: true,
    };
  }

  dispatch(state: CombatState, action: CombatAction): CombatStepResult {
    switch (action.type) {
      case 'skip_fall': {
        if (state.sliceState !== 'fall') return { state, events: [] };
        return { state: { ...state, sliceState: 'host_pick' }, events: [] };
      }

      case 'pick_host': {
        const candidate = state.hostCandidates.find((c) => c.id === action.candidateId) ?? state.hostCandidates[0];
        if (!candidate) return { state, events: [] };
        const host = hostFromCandidate(candidate);
        const previews = computePreviews(state.dice, host, state.sword);
        const next: CombatState = {
          ...state,
          sliceState: 'fight',
          phase: 'planning',
          host,
          rerollsRemaining: candidate.maxRerolls,
          maxRerollsPerTurn: candidate.maxRerolls,
          ...previews,
        };
        return { state: next, events: [{ kind: 'turn_start', turn: next.turn }] };
      }

      case 'place_die': {
        if (state.sliceState !== 'fight' || state.phase !== 'planning') return { state, events: [] };
        const dice = state.dice.map((d) => (d.id === action.dieId ? { ...d, tray: action.tray } : d));
        const previews = computePreviews(dice, state.host, state.sword);
        return { state: { ...state, dice, ...previews }, events: [] };
      }

      case 'toggle_reroll_select': {
        if (state.sliceState !== 'fight' || state.phase !== 'planning') return { state, events: [] };
        const dice = state.dice.map((d) =>
          d.id === action.dieId ? { ...d, selectedForReroll: !d.selectedForReroll } : d,
        );
        return { state: { ...state, dice }, events: [] };
      }

      case 'reroll': {
        if (state.sliceState !== 'fight' || state.phase !== 'planning' || state.rerollsRemaining <= 0) {
          return { state, events: [] };
        }
        const explicit = action.dieIds && action.dieIds.length > 0 ? new Set(action.dieIds) : null;
        let targets = state.dice.filter((d) => (explicit ? explicit.has(d.id) : d.selectedForReroll));
        if (targets.length === 0) {
          // If none explicitly selected, reroll the lowest-rolled dice up to rerollsRemaining.
          targets = [...state.dice]
            .sort((a, b) => (safeToNumber(a.rolledValue) ?? 0) - (safeToNumber(b.rolledValue) ?? 0))
            .slice(0, state.rerollsRemaining);
        } else {
          targets = targets.slice(0, state.rerollsRemaining);
        }
        const targetIds = new Set(targets.map((t) => t.id));
        const rng = new SeededRng(hashSeed(`${state.seed}:${`reroll_${state.turn}_${state.rerollsRemaining}`}`));
        const dice = state.dice.map((d) => {
          if (!targetIds.has(d.id)) return { ...d, selectedForReroll: false };
          return {
            ...d,
            rolledValue: rollUniform(rng, d.faces),
            rerolledThisTurn: true,
            selectedForReroll: false,
          };
        });
        const previews = computePreviews(dice, state.host, state.sword);
        return {
          state: {
            ...state,
            dice,
            rerollsRemaining: Math.max(0, state.rerollsRemaining - targetIds.size),
            ...previews,
          },
          events: [],
        };
      }

      case 'commit_turn': {
        if (state.sliceState !== 'fight' || state.phase !== 'planning') return { state, events: [] };
        return this.resolveTurn(state);
      }

      case 'retry': {
        const nextSeed = action.seed ?? state.seed + 1;
        return {
          state: this.createInitialState({ seed: nextSeed, startIn: action.startIn ?? 'host_pick' }),
          events: [],
        };
      }

      case 'set_guard_variant': {
        return {
          state: { ...state, sword: { ...state.sword, guardVariant: action.variant } },
          events: [],
        };
      }

      case 'set_edge_rune': {
        return {
          state: {
            ...state,
            sword: {
              ...state.sword,
              edgeRuneId: action.runeId,
              runeGlow: action.runeId ? 1 : 0.25,
            },
          },
          events: [],
        };
      }
    }
  }

  private resolveTurn(state: CombatState): CombatStepResult {
    const events: CombatResolveEvent[] = [];
    const ordered = [...state.dice].sort((a, b) => a.order - b.order);
    const attackDice = ordered.filter((d) => d.tray === 'attack');
    const parryDice = ordered.filter((d) => d.tray === 'parry');

    let atkRunning = BIG_ZERO;
    attackDice.forEach((die, idx) => {
      const contrib = addBigNum(die.rolledValue, fromNumber(state.host.attackBonusPerDie));
      atkRunning = addBigNum(atkRunning, contrib);
      events.push({
        kind: 'die_resolve',
        dieId: die.id,
        tray: 'attack',
        index: idx,
        contribution: contrib,
        runningTotal: atkRunning,
      });
    });

    const heatSpent = state.sword.bladeHeat;
    const heatMult = 1 + 0.1 * heatSpent;
    const atkNum = safeToNumber(atkRunning) ?? 0;
    const finalDamageNum = Math.floor(atkNum * heatMult);
    const finalDamage = fromNumber(finalDamageNum);

    if (heatSpent > 0 && finalDamageNum > 0) {
      events.push({
        kind: 'blade_heat_apply',
        heatSpent,
        multiplier: heatMult,
        finalDamage,
      });
    }

    const enemyHpAfter = Math.max(0, state.enemy.hp - finalDamageNum);
    const killed = enemyHpAfter <= 0;
    events.push({
      kind: 'enemy_hit',
      damage: finalDamage,
      enemyHpAfter,
      killed,
    });

    let nextDice = [...state.dice];
    let nextId = nextDice.reduce((m, d) => Math.max(m, d.id), 0) + 1;

    if (killed) {
      const killDie: CombatDie = {
        id: nextId++,
        defId: 'die_memory_d6',
        faces: fromNumber(6),
        faceBucket: facesToBucket(fromNumber(6)),
        rolledValue: fromNumber(6),
        tray: 'attack',
        order: nextDice.length,
        rerolledThisTurn: false,
        selectedForReroll: false,
      };
      nextDice.push(killDie);
      events.push({ kind: 'die_added', dieId: killDie.id, reason: 'kill' });

      const xpGained = 12;
      let level = state.host.level;
      let xp = state.host.xp + xpGained;
      let xpToNext = state.host.xpToNext;
      let maxHp = state.host.maxHp;
      let hp = state.host.hp;
      let leveledUp = false;
      while (level < 20 && xp >= xpToNext) {
        xp -= xpToNext;
        level += 1;
        leveledUp = true;
        xpToNext = 10 + 5 * (level - 1);
        const newMax = Math.max(maxHp + 1, Math.floor(state.host.maxHp * (1 + 0.08 * (level - 1))));
        const gain = newMax - maxHp;
        maxHp = newMax;
        hp += gain;
      }

      const clearedHost: HostState = {
        ...state.host,
        hp,
        maxHp,
        level,
        xp,
        xpToNext,
        woundStage: computeWearStage(hp, maxHp),
      };
      const clearedSword: SwordState = {
        ...state.sword,
        bladeHeat: 0,
      };
      events.push({
        kind: 'fight_clear',
        diceCount: fromNumber(nextDice.length),
        steelLeft: clearedSword.steel,
        hostHpLeft: clearedHost.hp,
        xpGained,
        leveledUp,
      });

      const nextState: CombatState = {
        ...state,
        sliceState: 'clear',
        phase: 'cleared',
        dice: nextDice,
        diceCount: fromNumber(nextDice.length),
        lastDamageDealt: finalDamage,
        host: clearedHost,
        sword: clearedSword,
        enemy: { ...state.enemy, hp: 0, telegraphActive: false },
        lastResolveEvents: events,
      };
      return { state: nextState, events };
    }

    // Enemy survives and strikes!
    const intentNum = safeToNumber(state.enemy.intentDamage) ?? 4;
    events.push({
      kind: 'enemy_telegraph',
      intentLabel: state.enemy.intentLabel,
      damage: state.enemy.intentDamage,
      target: state.enemy.intentTarget,
    });

    let parryRunning = BIG_ZERO;
    parryDice.forEach((die, idx) => {
      const contrib = addBigNum(die.rolledValue, fromNumber(state.host.parryBonusPerDie));
      parryRunning = addBigNum(parryRunning, contrib);
      events.push({
        kind: 'die_resolve',
        dieId: die.id,
        tray: 'parry',
        index: idx,
        contribution: contrib,
        runningTotal: parryRunning,
      });
    });

    const parryNum = safeToNumber(parryRunning) ?? 0;
    const absorbed = Math.min(parryNum, intentNum);
    const overflow = Math.max(0, intentNum - absorbed);
    const fullParry = intentNum > 0 && parryNum >= intentNum;

    const steelAfter = Math.max(0, state.sword.steel - absorbed);
    const steelLost = state.sword.steel - steelAfter;
    const hostHpAfter = Math.max(0, state.host.hp - overflow);
    const newHeat = steelLost;
    const wearStage = computeWearStage(steelAfter, state.sword.maxSteel);
    const woundStage = computeWearStage(hostHpAfter, state.host.maxHp);

    events.push({
      kind: 'parry_resolve',
      parryTotal: parryRunning,
      absorbed,
      overflow,
      fullParry,
      steelAfter,
      hostHpAfter,
      newHeat,
    });

    if (overflow > 0) {
      events.push({
        kind: 'host_hurt',
        damage: overflow,
        hostHpAfter,
        woundStage,
      });
    }

    if (steelLost > 0) {
      events.push({
        kind: 'sword_wear',
        steelLost,
        steelAfter,
        wearStage,
        shattered: steelAfter <= 0,
      });
    }

    if (fullParry) {
      const bonusDie: CombatDie = {
        id: nextId++,
        defId: 'die_memory_d6',
        faces: fromNumber(6),
        faceBucket: 6,
        rolledValue: fromNumber(6),
        tray: 'attack',
        order: nextDice.length,
        rerolledThisTurn: false,
        selectedForReroll: false,
      };
      nextDice.push(bonusDie);
      events.push({ kind: 'die_added', dieId: bonusDie.id, reason: 'full_parry' });
    }

    const updatedHost: HostState = { ...state.host, hp: hostHpAfter, woundStage };
    const updatedSword: SwordState = {
      ...state.sword,
      steel: steelAfter,
      bladeHeat: newHeat,
      wearStage,
    };

    if (steelAfter <= 0) {
      events.push({ kind: 'sword_shatter', turn: state.turn });
      return {
        state: {
          ...state,
          sliceState: 'shatter',
          phase: 'shattered',
          dice: nextDice,
          diceCount: fromNumber(nextDice.length),
          lastDamageDealt: finalDamage,
          host: updatedHost,
          sword: updatedSword,
          enemy: { ...state.enemy, hp: enemyHpAfter, telegraphActive: false },
          lastResolveEvents: events,
        },
        events,
      };
    }

    const nextTurn = state.turn + 1;
    nextDice = rollDicePool(nextDice, state.seed, nextTurn, 0);
    const nextEnemy: EnemyState = {
      ...state.enemy,
      hp: enemyHpAfter,
      ...enemyIntentForTurn(nextTurn),
    };
    const previews = computePreviews(nextDice, updatedHost, updatedSword);
    events.push({ kind: 'turn_start', turn: nextTurn });

    return {
      state: {
        ...state,
        turn: nextTurn,
        phase: 'planning',
        dice: nextDice,
        diceCount: fromNumber(nextDice.length),
        ...previews,
        lastDamageDealt: finalDamage,
        rerollsRemaining: state.maxRerollsPerTurn,
        host: updatedHost,
        sword: updatedSword,
        enemy: nextEnemy,
        lastResolveEvents: events,
      },
      events,
    };
  }
}
