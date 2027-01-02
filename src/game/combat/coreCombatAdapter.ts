/**
 * Real CombatCoreAdapter implementation backed by the pure ENG-02 run streams,
 * ENG-04 fight resolver, and live ENG-01 content bundle (Grave Goblin + fixed hosts).
 *
 * Implements the exact CombatCoreAdapter contract from ./combatAdapter.ts so
 * the Frontend combat UI can drop in the real core with zero UI rewrites.
 */
import { SPHERE_FACE_BUCKET } from '../../dice/handoff.ts';
import { getSliceContentEntries } from '../contentBundle.ts';
import {
  BIG_ZERO,
  addBigNum,
  compareBigNum,
  confirmFightTurn,
  createFightState,
  createRunStreams,
  forkRunStream,
  fromNumber,
  getEnemyIntentForTurn,
  getGraveGoblinConfig,
  getStartingDieFaces,
  listFixedHosts,
  rerollFightDice,
  rollFightTurn,
  toNumber,
  type AllHostClassId,
  type BigNum,
  type ContentEntryLike,
  type EnemyIntent,
  type FightDie,
  type FightEnemyConfig,
  type FightHostConfig,
  type FightState,
  type HostTraitId,
  type ParryStyleId,
  type TrayBonusId,
} from '../core/index.ts';
import { computeWearStage, type CombatCoreAdapter } from './combatAdapter.ts';
import type {
  CombatAction,
  CombatDie,
  CombatResolveEvent,
  CombatState,
  CombatStepResult,
  EnemyState,
  HostCandidate,
  HostState,
  IntentKind,
  RigId,
  SliceStateId,
  SwordState,
} from './combatSchema.ts';

export interface CoreCombatAdapterOptions {
  entriesById?: Readonly<Record<string, ContentEntryLike>>;
}

interface HostDisplayMetadata {
  className: string;
  rigId: RigId;
  parryStyleName: string;
  trayBonusName: string;
  trayBonusSummary: string;
  passiveName: string;
  maxRerolls: number;
  attackBonusPerDie: number;
  parryBonusPerDie: number;
}

const HOST_DISPLAY_META: Readonly<Record<AllHostClassId, HostDisplayMetadata>> = {
  warrior: {
    className: 'Warrior',
    rigId: 'warrior',
    parryStyleName: 'Brace',
    trayBonusName: 'Heavy Swing',
    trayBonusSummary: '+1 damage per attack die',
    passiveName: 'Tempered',
    maxRerolls: 2,
    attackBonusPerDie: 1,
    parryBonusPerDie: 0,
  },
  thief: {
    className: 'Thief',
    rigId: 'thief',
    parryStyleName: 'Slip',
    trayBonusName: 'Quick Hands',
    trayBonusSummary: 'Reroll up to 3 dice per turn',
    passiveName: 'Opportunist',
    maxRerolls: 3,
    attackBonusPerDie: 0,
    parryBonusPerDie: 0,
  },
  ranger: {
    className: 'Ranger',
    rigId: 'ranger',
    parryStyleName: 'Deflect',
    trayBonusName: 'Steady Guard',
    trayBonusSummary: '+1 block per parry die',
    passiveName: 'Watchful',
    maxRerolls: 2,
    attackBonusPerDie: 0,
    parryBonusPerDie: 1,
  },
  sorceress: {
    className: 'Sorceress',
    rigId: 'sorceress',
    parryStyleName: 'Ward',
    trayBonusName: 'Spell Edge',
    trayBonusSummary: '+2 flat attack damage before Blade Heat',
    passiveName: 'Warding Memory',
    maxRerolls: 2,
    attackBonusPerDie: 0,
    parryBonusPerDie: 0,
  },
};

const TRAIT_ID_TO_LABEL: Readonly<Record<HostTraitId, string>> = {
  trait_hardy: 'Hardy (+3 HP)',
  trait_steady_hand: 'Steady Hand (+1 Parry)',
  trait_blooded: 'Blooded (+1 Atk)',
  trait_frail: 'Frail (-3 HP)',
  trait_reckless: 'Reckless (+1 Overflow)',
  trait_scarred_grip: 'Scarred Grip (+1 Steel Loss)',
};

const TRAIT_LABEL_TO_ID: Readonly<Record<string, HostTraitId>> = {
  'Hardy (+3 HP)': 'trait_hardy',
  'Steady Hand (+1 Parry)': 'trait_steady_hand',
  'Blooded (+1 Atk)': 'trait_blooded',
  'Frail (-3 HP)': 'trait_frail',
  'Reckless (+1 Overflow)': 'trait_reckless',
  'Scarred Grip (+1 Steel Loss)': 'trait_scarred_grip',
  trait_hardy: 'trait_hardy',
  trait_steady_hand: 'trait_steady_hand',
  trait_blooded: 'trait_blooded',
  trait_frail: 'trait_frail',
  trait_reckless: 'trait_reckless',
  trait_scarred_grip: 'trait_scarred_grip',
};

function safeNonNegInt(value: BigNum): number {
  const n = toNumber(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.round(n));
}

function facesToBucket(faces: BigNum): number {
  const n = toNumber(faces);
  if (!Number.isFinite(n) || n > 100) return SPHERE_FACE_BUCKET;
  return Math.max(2, Math.trunc(n));
}

function splitHostName(fullName: string): { name: string; epithet: string } {
  const trimmed = fullName.trim();
  const idx = trimmed.indexOf(' ');
  if (idx <= 0) {
    return { name: trimmed || 'Wanderer', epithet: 'the Untested' };
  }
  return {
    name: trimmed.slice(0, idx),
    epithet: trimmed.slice(idx + 1).trim() || 'the Untested',
  };
}

function toHostCandidate(host: FightHostConfig): HostCandidate {
  const meta = HOST_DISPLAY_META[host.classId];
  const { name, epithet } = splitHostName(host.name);
  const hardyBonus = host.traits.includes('trait_hardy') ? 3 : 0;
  const maxHp = Math.max(1, safeNonNegInt(host.maxHp) + hardyBonus);
  const bloodedBonus = host.traits.includes('trait_blooded') ? 1 : 0;
  const steadyBonus = host.traits.includes('trait_steady_hand') ? 1 : 0;

  return {
    id: host.id,
    name,
    epithet,
    classId: `host_class_${host.classId}`,
    className: meta.className,
    rigId: meta.rigId,
    maxHp,
    ego: host.ego,
    mapDrive: host.mapDrive,
    parryStyleName: meta.parryStyleName,
    trayBonusName: meta.trayBonusName,
    trayBonusSummary: meta.trayBonusSummary,
    passiveName: meta.passiveName,
    traits: host.traits.map((t) => TRAIT_ID_TO_LABEL[t]),
    maxRerolls: meta.maxRerolls,
    attackBonusPerDie: meta.attackBonusPerDie + bloodedBonus,
    parryBonusPerDie: meta.parryBonusPerDie + steadyBonus,
  };
}

function hostStateFromCandidate(candidate: HostCandidate): HostState {
  return {
    id: candidate.id,
    name: candidate.name,
    epithet: candidate.epithet,
    classId: candidate.classId,
    className: candidate.className,
    rigId: candidate.rigId,
    hp: candidate.maxHp,
    maxHp: candidate.maxHp,
    level: 1,
    xp: 0,
    xpToNext: 10,
    ego: candidate.ego,
    parryStyleName: candidate.parryStyleName,
    trayBonusName: candidate.trayBonusName,
    passiveName: candidate.passiveName,
    traits: [...candidate.traits],
    woundStage: 0,
    attackBonusPerDie: candidate.attackBonusPerDie,
    parryBonusPerDie: candidate.parryBonusPerDie,
  };
}

function resolveHostClassId(host: HostState): AllHostClassId {
  if (host.classId.includes('thief') || host.rigId === 'thief') return 'thief';
  if (host.classId.includes('ranger') || host.rigId === 'ranger') return 'ranger';
  if (host.classId.includes('sorceress') || host.rigId === 'sorceress') return 'sorceress';
  return 'warrior';
}

function resolveParryStyleId(host: HostState, classId: AllHostClassId): ParryStyleId {
  const lower = host.parryStyleName.toLowerCase();
  if (lower.includes('slip')) return 'parry_slip';
  if (lower.includes('deflect')) return 'parry_deflect';
  if (lower.includes('ward')) return 'parry_ward';
  if (lower.includes('brace')) return 'parry_brace';
  if (classId === 'thief') return 'parry_slip';
  if (classId === 'ranger') return 'parry_deflect';
  if (classId === 'sorceress') return 'parry_ward';
  return 'parry_brace';
}

function resolveTrayBonusId(host: HostState, classId: AllHostClassId): TrayBonusId {
  const lower = host.trayBonusName.toLowerCase();
  if (lower.includes('quick')) return 'tray_thief_quick_hands';
  if (lower.includes('steady')) return 'tray_ranger_steady_guard';
  if (lower.includes('spell')) return 'tray_sorceress_spell_edge';
  if (lower.includes('heavy')) return 'tray_warrior_heavy_swing';
  if (classId === 'thief') return 'tray_thief_quick_hands';
  if (classId === 'ranger') return 'tray_ranger_steady_guard';
  if (classId === 'sorceress') return 'tray_sorceress_spell_edge';
  return 'tray_warrior_heavy_swing';
}

function resolveHostTraits(labels: readonly string[]): HostTraitId[] {
  const out: HostTraitId[] = [];
  for (const label of labels) {
    const mapped = TRAIT_LABEL_TO_ID[label];
    if (mapped && !out.includes(mapped)) {
      out.push(mapped);
    }
  }
  return out;
}

function mapEnemyIntentKind(intent: EnemyIntent): IntentKind {
  const lower = intent.name.toLowerCase();
  if (lower.includes('acid')) return 'acid';
  if (lower.includes('whisper')) return 'whisper';
  if (lower.includes('lunge') || lower.includes('heavy')) return 'heavy_strike';
  return 'strike';
}

function formatIntentLabel(intent: EnemyIntent): string {
  return intent.warning ? `${intent.name} (${intent.warning})` : intent.name;
}

function enemyStateFromConfig(enemy: FightEnemyConfig, hp: number, turn: number, telegraphActive = true): EnemyState {
  const intent = getEnemyIntentForTurn(enemy, turn);
  return {
    id: enemy.id,
    name: enemy.name,
    rigId: 'goblin',
    hp: Math.max(0, Math.trunc(hp)),
    maxHp: Math.max(1, safeNonNegInt(enemy.maxHp)),
    intentKind: mapEnemyIntentKind(intent),
    intentLabel: formatIntentLabel(intent),
    intentDamage: intent.amount,
    intentTarget: mapEnemyIntentKind(intent) === 'acid' ? 'steel' : 'host_hp',
    telegraphActive,
  };
}

function combatDiceFromFight(
  dice: readonly FightDie[],
  previousById?: ReadonlyMap<number, CombatDie>,
): CombatDie[] {
  return dice.map((die, index) => {
    const prev = previousById?.get(die.id);
    return {
      id: die.id,
      defId: prev?.defId ?? 'die_memory_d6',
      faces: die.faces,
      faceBucket: facesToBucket(die.faces),
      rolledValue: die.rolledValue ?? fromNumber(1),
      tray: die.tray === 'parry' ? 'parry' : 'attack',
      order: index,
      rerolledThisTurn: prev?.rerolledThisTurn ?? false,
      selectedForReroll: prev?.selectedForReroll ?? false,
    };
  });
}

/**
 * Pure projection from CombatState into ENG-04 FightState so previews, rerolls,
 * and turn confirmation execute through the canonical fight resolver.
 */
function projectFightState(state: CombatState, enemyConfig: FightEnemyConfig): FightState {
  const classId = resolveHostClassId(state.host);
  const hostConfig: FightHostConfig = {
    id: state.host.id,
    classId,
    name: `${state.host.name} ${state.host.epithet}`,
    maxHp: fromNumber(state.host.maxHp),
    ego: state.host.ego,
    mapDrive: state.hostCandidates.find((c) => c.id === state.host.id)?.mapDrive ?? 2,
    parryStyle: resolveParryStyleId(state.host, classId),
    trayBonus: resolveTrayBonusId(state.host, classId),
    traits: resolveHostTraits(state.host.traits),
  };

  const ordered = [...state.dice].sort((a, b) => a.order - b.order);
  const fightDice: FightDie[] = ordered.map((d) => ({
    id: d.id,
    faces: d.faces,
    rolledValue: d.rolledValue,
    tray: d.tray,
  }));
  const maxDieId = fightDice.reduce((max, d) => Math.max(max, d.id), 0);

  return {
    schemaVersion: 1,
    turn: state.turn,
    phase: 'player_turn',
    outcome: 'ongoing',
    steel: fromNumber(state.sword.steel),
    maxSteel: fromNumber(state.sword.maxSteel),
    bladeHeat: fromNumber(state.sword.bladeHeat),
    host: hostConfig,
    hostHp: fromNumber(state.host.hp),
    hostMaxHp: fromNumber(state.host.maxHp),
    enemy: enemyConfig,
    enemyHp: fromNumber(state.enemy.hp),
    intent: getEnemyIntentForTurn(enemyConfig, state.turn),
    dice: fightDice,
    bulkPool: null,
    pendingNewDice: BIG_ZERO,
    nextDieId: maxDieId + 1,
    rerollUsed: false,
    rerollLimit: Math.max(0, state.rerollsRemaining),
  };
}

function computeCorePreviews(
  state: CombatState,
  enemyConfig: FightEnemyConfig,
): { attackPreviewTotal: BigNum; parryPreviewTotal: BigNum } {
  if (state.enemy.hp <= 0 || state.sword.steel <= 0 || state.dice.length === 0) {
    return { attackPreviewTotal: BIG_ZERO, parryPreviewTotal: BIG_ZERO };
  }
  const fightState = projectFightState(state, enemyConfig);
  const { resolution } = confirmFightTurn(fightState);
  // Compute parry preview even when attack kills the enemy, so players always see their parry tray sum.
  let parryTotal = resolution.parryTotal;
  if (resolution.enemyDied) {
    let sum = BIG_ZERO;
    const steadyBonus = fightState.host.traits.includes('trait_steady_hand') ? 1 : 0;
    for (const die of fightState.dice) {
      if (die.tray === 'parry' && die.rolledValue !== null) {
        sum = addBigNum(sum, addBigNum(die.rolledValue, fromNumber(steadyBonus)));
      }
    }
    parryTotal = sum;
  }
  return {
    attackPreviewTotal: resolution.attackDamage,
    parryPreviewTotal: parryTotal,
  };
}

/**
 * Production CombatCoreAdapter backed by ENG-02 runStreams and ENG-04 fightResolver.
 */
export class CoreCombatAdapter implements CombatCoreAdapter {
  readonly isStub = false;
  private readonly entriesById: Readonly<Record<string, ContentEntryLike>>;

  constructor(options: CoreCombatAdapterOptions = {}) {
    this.entriesById = options.entriesById ?? getSliceContentEntries();
  }

  private getEnemyConfig(): FightEnemyConfig {
    return getGraveGoblinConfig(this.entriesById);
  }

  private getFixedCandidates(): { hosts: FightHostConfig[]; candidates: HostCandidate[] } {
    const hosts = listFixedHosts(this.entriesById);
    return { hosts, candidates: hosts.map(toHostCandidate) };
  }

  private buildInitialTurnDice(seed: number, host: FightHostConfig, enemy: FightEnemyConfig): CombatDie[] {
    const startingDieFaces = getStartingDieFaces(this.entriesById);
    const initialFight = createFightState({
      host,
      enemy,
      startingDieFaces,
    });
    const turnRng = forkRunStream(createRunStreams(seed), 'dice', 'turn:1');
    const rolled = rollFightTurn(initialFight, turnRng);
    return combatDiceFromFight(rolled.dice);
  }

  createInitialState(options?: { seed?: number; startIn?: SliceStateId }): CombatState {
    const seed = Math.max(0, Math.trunc(options?.seed ?? 7));
    const startIn: SliceStateId = options?.startIn ?? 'fight';
    const enemyConfig = this.getEnemyConfig();
    const { hosts, candidates } = this.getFixedCandidates();
    const chosenHostConfig = hosts[0];
    const chosenCandidate = candidates[0];
    const host = hostStateFromCandidate(chosenCandidate);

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

    const enemy = enemyStateFromConfig(
      enemyConfig,
      safeNonNegInt(enemyConfig.maxHp),
      1,
      startIn !== 'clear' && startIn !== 'shatter',
    );
    const dice = this.buildInitialTurnDice(seed, chosenHostConfig, enemyConfig);

    const draft: CombatState = {
      schemaVersion: 1,
      seed,
      sliceState: startIn,
      turn: 1,
      phase: startIn === 'clear' ? 'cleared' : startIn === 'shatter' ? 'shattered' : 'planning',
      dice,
      diceCount: fromNumber(dice.length),
      attackPreviewTotal: BIG_ZERO,
      parryPreviewTotal: BIG_ZERO,
      lastDamageDealt: BIG_ZERO,
      rerollsRemaining: chosenCandidate.maxRerolls,
      maxRerollsPerTurn: chosenCandidate.maxRerolls,
      host,
      sword,
      enemy,
      hostCandidates: candidates,
      lastResolveEvents: [],
      usingStubCore: false,
    };
    const previews = computeCorePreviews(draft, enemyConfig);
    return { ...draft, ...previews };
  }

  dispatch(state: CombatState, action: CombatAction): CombatStepResult {
    const enemyConfig = this.getEnemyConfig();

    switch (action.type) {
      case 'skip_fall': {
        if (state.sliceState !== 'fall') return { state, events: [] };
        return { state: { ...state, sliceState: 'host_pick' }, events: [] };
      }

      case 'pick_host': {
        const candidate = state.hostCandidates.find((c) => c.id === action.candidateId) ?? state.hostCandidates[0];
        if (!candidate) return { state, events: [] };
        const host = hostStateFromCandidate(candidate);
        const draft: CombatState = {
          ...state,
          sliceState: 'fight',
          phase: 'planning',
          host,
          rerollsRemaining: candidate.maxRerolls,
          maxRerollsPerTurn: candidate.maxRerolls,
        };
        const previews = computeCorePreviews(draft, enemyConfig);
        const next: CombatState = { ...draft, ...previews };
        return { state: next, events: [{ kind: 'turn_start', turn: next.turn }] };
      }

      case 'place_die': {
        if (state.sliceState !== 'fight' || state.phase !== 'planning') return { state, events: [] };
        const dice = state.dice.map((d) => (d.id === action.dieId ? { ...d, tray: action.tray } : d));
        const draft: CombatState = { ...state, dice };
        const previews = computeCorePreviews(draft, enemyConfig);
        return { state: { ...draft, ...previews }, events: [] };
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
        const ordered = [...state.dice].sort((a, b) => a.order - b.order);
        const explicit = action.dieIds && action.dieIds.length > 0 ? new Set(action.dieIds) : null;
        let targets = ordered.filter((d) => (explicit ? explicit.has(d.id) : d.selectedForReroll));
        if (targets.length === 0) {
          targets = [...ordered]
            .sort((a, b) => compareBigNum(a.rolledValue, b.rolledValue))
            .slice(0, state.rerollsRemaining);
        } else {
          targets = targets.slice(0, state.rerollsRemaining);
        }
        if (targets.length === 0) return { state, events: [] };

        const targetIds = new Set(targets.map((t) => t.id));
        const targetIndices: number[] = [];
        ordered.forEach((die, idx) => {
          if (targetIds.has(die.id)) targetIndices.push(idx);
        });

        const fightState = projectFightState(state, enemyConfig);
        const rerollRng = forkRunStream(
          createRunStreams(state.seed),
          'dice',
          `reroll:${state.turn}:${state.rerollsRemaining}`,
        );
        const rerolledFight = rerollFightDice(fightState, targetIndices, rerollRng);

        const prevById = new Map<number, CombatDie>(
          ordered.map((d) => [
            d.id,
            {
              ...d,
              rerolledThisTurn: targetIds.has(d.id) ? true : d.rerolledThisTurn,
              selectedForReroll: false,
            },
          ]),
        );
        const nextDice = combatDiceFromFight(rerolledFight.dice, prevById);
        const draft: CombatState = {
          ...state,
          dice: nextDice,
          rerollsRemaining: Math.max(0, state.rerollsRemaining - targetIndices.length),
        };
        const previews = computeCorePreviews(draft, enemyConfig);
        return { state: { ...draft, ...previews }, events: [] };
      }

      case 'commit_turn': {
        if (state.sliceState !== 'fight' || state.phase !== 'planning') return { state, events: [] };
        return this.resolveTurn(state, enemyConfig);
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

  private resolveTurn(state: CombatState, enemyConfig: FightEnemyConfig): CombatStepResult {
    const events: CombatResolveEvent[] = [];
    const fightState = projectFightState(state, enemyConfig);
    const { state: resolvedFight, resolution } = confirmFightTurn(fightState);

    const ordered = [...state.dice].sort((a, b) => a.order - b.order);
    const attackDice = ordered.filter((d) => d.tray === 'attack');
    const parryDice = ordered.filter((d) => d.tray === 'parry');

    const perAttackDieBonus =
      (fightState.host.trayBonus === 'tray_warrior_heavy_swing' ? 1 : 0) +
      (fightState.host.traits.includes('trait_blooded') ? 1 : 0);
    const flatSpellEdgeBonus =
      fightState.host.trayBonus === 'tray_sorceress_spell_edge' && attackDice.length > 0 ? 2 : 0;

    let atkRunning = BIG_ZERO;
    attackDice.forEach((die, idx) => {
      const flatShare = idx === 0 ? flatSpellEdgeBonus : 0;
      const contrib = addBigNum(die.rolledValue, fromNumber(perAttackDieBonus + flatShare));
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

    const heatSpent = safeNonNegInt(resolution.heatUsed);
    if (heatSpent > 0 && compareBigNum(resolution.attackDamage, BIG_ZERO) > 0) {
      events.push({
        kind: 'blade_heat_apply',
        heatSpent,
        multiplier: 1 + 0.1 * heatSpent,
        finalDamage: resolution.attackDamage,
      });
    }

    const enemyHpAfter = safeNonNegInt(resolution.enemyHpAfter);
    events.push({
      kind: 'enemy_hit',
      damage: resolution.attackDamage,
      enemyHpAfter,
      killed: resolution.enemyDied,
    });

    if (resolution.enemyDied) {
      const nextDice = combatDiceFromFight(resolvedFight.dice);
      const addedDie = nextDice[nextDice.length - 1];
      if (addedDie && compareBigNum(resolution.diceAdded, BIG_ZERO) > 0) {
        events.push({ kind: 'die_added', dieId: addedDie.id, reason: 'kill' });
      }

      const xpGained = 12;
      let level = state.host.level;
      let xp = state.host.xp + xpGained;
      let xpToNext = state.host.xpToNext;
      let maxHp = state.host.maxHp;
      let hp = state.host.hp;
      let leveledUp = false;
      const baseCandidateHp = state.hostCandidates.find((c) => c.id === state.host.id)?.maxHp ?? state.host.maxHp;
      while (level < 20 && xp >= xpToNext) {
        xp -= xpToNext;
        level += 1;
        leveledUp = true;
        xpToNext = 10 + 5 * (level - 1);
        const newMax = Math.max(maxHp, Math.floor(baseCandidateHp * (1 + 0.08 * (level - 1))));
        const gain = newMax - maxHp;
        maxHp = newMax;
        hp += gain;
      }
      if (level >= 20) {
        xp = 0;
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
        attackPreviewTotal: BIG_ZERO,
        parryPreviewTotal: BIG_ZERO,
        lastDamageDealt: resolution.attackDamage,
        host: clearedHost,
        sword: clearedSword,
        enemy: { ...state.enemy, hp: 0, telegraphActive: false },
        lastResolveEvents: events,
      };
      return { state: nextState, events };
    }

    // Enemy survived and strikes.
    events.push({
      kind: 'enemy_telegraph',
      intentLabel: state.enemy.intentLabel,
      damage: resolution.intent.amount,
      target: state.enemy.intentTarget,
    });

    const perParryDieBonus = fightState.host.traits.includes('trait_steady_hand') ? 1 : 0;
    let parryRunning = BIG_ZERO;
    parryDice.forEach((die, idx) => {
      const contrib = addBigNum(die.rolledValue, fromNumber(perParryDieBonus));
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

    const absorbed = safeNonNegInt(resolution.absorbed);
    const overflow = safeNonNegInt(resolution.overflow);
    const steelLost = safeNonNegInt(resolution.steelLost);
    const steelAfter = safeNonNegInt(resolution.steelAfter);
    const hostHpAfter = safeNonNegInt(resolution.hostHpAfter);
    const newHeat = safeNonNegInt(resolution.bladeHeatAfter);
    const wearStage = computeWearStage(steelAfter, state.sword.maxSteel);
    const woundStage = computeWearStage(hostHpAfter, state.host.maxHp);

    events.push({
      kind: 'parry_resolve',
      parryTotal: resolution.parryTotal,
      absorbed,
      overflow,
      fullParry: resolution.fullParry,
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

    const updatedHost: HostState = {
      ...state.host,
      hp: hostHpAfter,
      woundStage,
    };
    const updatedSword: SwordState = {
      ...state.sword,
      steel: steelAfter,
      bladeHeat: newHeat,
      wearStage,
    };

    if (resolution.outcome === 'shattered') {
      events.push({ kind: 'sword_shatter', turn: state.turn });
      const finalDice = combatDiceFromFight(resolvedFight.dice);
      return {
        state: {
          ...state,
          sliceState: 'shatter',
          phase: 'shattered',
          dice: finalDice,
          diceCount: fromNumber(finalDice.length),
          attackPreviewTotal: BIG_ZERO,
          parryPreviewTotal: BIG_ZERO,
          lastDamageDealt: resolution.attackDamage,
          host: updatedHost,
          sword: updatedSword,
          enemy: { ...state.enemy, hp: enemyHpAfter, telegraphActive: false },
          lastResolveEvents: events,
        },
        events,
      };
    }

    if (resolution.outcome === 'host_fell') {
      const finalDice = combatDiceFromFight(resolvedFight.dice);
      events.push({
        kind: 'fight_clear',
        diceCount: fromNumber(finalDice.length),
        steelLeft: updatedSword.steel,
        hostHpLeft: 0,
        xpGained: 0,
        leveledUp: false,
      });
      return {
        state: {
          ...state,
          sliceState: 'clear',
          phase: 'cleared',
          dice: finalDice,
          diceCount: fromNumber(finalDice.length),
          attackPreviewTotal: BIG_ZERO,
          parryPreviewTotal: BIG_ZERO,
          lastDamageDealt: resolution.attackDamage,
          host: updatedHost,
          sword: updatedSword,
          enemy: { ...state.enemy, hp: enemyHpAfter, telegraphActive: false },
          lastResolveEvents: events,
        },
        events,
      };
    }

    // Ongoing fight: materialize any full-parry die and roll the next turn via ENG-04 + ENG-02.
    const nextTurnRng = forkRunStream(
      createRunStreams(state.seed),
      'dice',
      `turn:${resolvedFight.turn}`,
    );
    const rolledNextFight = rollFightTurn(resolvedFight, nextTurnRng);
    const nextDice = combatDiceFromFight(rolledNextFight.dice);

    if (resolution.fullParry) {
      const newDie = nextDice[nextDice.length - 1];
      if (newDie) {
        events.push({ kind: 'die_added', dieId: newDie.id, reason: 'full_parry' });
      }
    }

    const nextEnemy = enemyStateFromConfig(enemyConfig, enemyHpAfter, rolledNextFight.turn, true);
    events.push({ kind: 'turn_start', turn: rolledNextFight.turn });

    const draft: CombatState = {
      ...state,
      turn: rolledNextFight.turn,
      phase: 'planning',
      dice: nextDice,
      diceCount: fromNumber(nextDice.length),
      attackPreviewTotal: BIG_ZERO,
      parryPreviewTotal: BIG_ZERO,
      lastDamageDealt: resolution.attackDamage,
      rerollsRemaining: state.maxRerollsPerTurn,
      host: updatedHost,
      sword: updatedSword,
      enemy: nextEnemy,
      lastResolveEvents: events,
    };
    const previews = computeCorePreviews(draft, enemyConfig);
    return { state: { ...draft, ...previews }, events };
  }
}
