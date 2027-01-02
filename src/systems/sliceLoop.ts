/**
 * DOM-free slice loop state machine (ENG-05) for PIP — the Sword.
 *
 * Drives the first playable fight loop inside SceneFlow's `game` scene:
 *   host_pick -> fight -> win | shatter | host_fell -> restart (host_pick)
 *
 * Uses the pure ENG-02 run streams, ENG-04 fight resolver, and live content
 * adapter, and optionally emits FightAudioEvent beats to the audio adapter.
 */
import { z } from 'zod';
import { StateMachine } from './sceneFlow.ts';
import type { FightAudio } from './fightAudio.ts';
import {
  BIG_ZERO,
  addBigNum,
  compareBigNum,
  fromNumber,
  maxBigNum,
  minBigNum,
  toNumber,
} from '../game/core/bigNum.ts';
import {
  RunStreamsStateSchema,
  createRunStreams,
  restoreRunStreams,
  snapshotRunStreams,
  type RunStreams,
} from '../game/core/runStreams.ts';
import {
  FightHostConfigSchema,
  HostClassIdSchema,
  getFixedHostByClass,
  getGraveGoblinConfig,
  getStartingDieFaces,
  listFixedHosts,
  type ContentEntryLike,
  type FightEnemyConfig,
  type FightHostConfig,
  type GhostPassiveId,
  type HostClassId,
} from '../game/core/fightContentAdapter.ts';
import type { GuardId } from '../game/core/guards.ts';
import {
  DEFAULT_HAND_SIZE,
  DieTraySchema,
  FightStateSchema,
  TurnResolutionSchema,
  buildCastTriggerSequence,
  confirmFightTurn,
  createFightState,
  drawHandFromBag,
  getTotalPoolCount,
  reorderDieInTray,
  rerollFightDice,
  rollFightTurn,
  setDieTray,
  type CastDieTrigger,
  type DieTray,
  type FightDie,
  type FightState,
  type TurnResolution,
} from '../game/core/fightResolver.ts';

export const SliceLoopStateIdSchema = z.enum([
  'host_pick',
  'fight',
  'win',
  'shatter',
  'host_fell',
]);
export type SliceLoopStateId = z.infer<typeof SliceLoopStateIdSchema>;

export const SLICE_LOOP_TRANSITIONS: Readonly<Record<SliceLoopStateId, readonly SliceLoopStateId[]>> = {
  host_pick: ['fight', 'host_pick'],
  fight: ['win', 'shatter', 'host_fell', 'host_pick'],
  win: ['host_pick', 'fight'],
  shatter: ['host_pick'],
  host_fell: ['host_pick', 'win', 'fight'],
};

export const SliceSnapshotSchema = z.strictObject({
  sliceState: SliceLoopStateIdSchema,
  seed: z.number().int(),
  tick: z.number().int().min(0),
  hosts: z.array(FightHostConfigSchema),
  fight: FightStateSchema.nullable(),
  lastResolution: TurnResolutionSchema.nullable(),
});
export type SliceSnapshot = z.infer<typeof SliceSnapshotSchema>;

export const SliceSaveStateSchema = z.strictObject({
  schemaVersion: z.literal(1),
  seed: z.number().int(),
  sliceState: SliceLoopStateIdSchema,
  tick: z.number().int().min(0),
  streams: RunStreamsStateSchema,
  hosts: z.array(FightHostConfigSchema),
  fight: FightStateSchema.nullable(),
  lastResolution: TurnResolutionSchema.nullable(),
});
export type SliceSaveState = z.infer<typeof SliceSaveStateSchema>;

export interface SliceLoopOptions {
  seed?: number;
  entriesById?: Readonly<Record<string, ContentEntryLike>>;
  audio?: FightAudio;
  /** Override starting standard d6 count (defaults to 10 normal d6 + 1 Hydra d6). */
  startingStandardDice?: number;
  /** Include the starting Hydra d6 die (defaults to true). */
  includeHydraDie?: boolean;
}

export type SliceLoopListener = (snapshot: SliceSnapshot) => void;

export const DEFAULT_SLICE_SEED = 7;

export class SliceLoop {
  private machine: StateMachine<SliceLoopStateId>;
  private readonly entriesById?: Readonly<Record<string, ContentEntryLike>>;
  private readonly directAudio?: FightAudio;
  private readonly startingStandardDice: number;
  private readonly includeHydraDie: boolean;
  private audioBridge: { onDiePlace: (tray: DieTray) => void } | null = null;
  private currentAudioEpoch = 0;

  /** Direct audio is off while a fight audio bridge subscribes to this loop. */
  private get audio(): FightAudio | undefined {
    return this.audioBridge ? undefined : this.directAudio;
  }

  /** Changes on restart and when a save is restored, so subscribers can reset silently. */
  get audioEpoch(): number {
    return this.currentAudioEpoch;
  }

  /** Hands fight audio to a subscriber. Returns a function that restores direct audio. */
  claimAudioForBridge(onDiePlace: (tray: DieTray) => void): () => void {
    const claim = { onDiePlace };
    this.audioBridge = claim;
    return () => {
      if (this.audioBridge === claim) this.audioBridge = null;
    };
  }
  private readonly listeners = new Set<SliceLoopListener>();

  private currentSeed: number;
  private streams: RunStreams;
  private currentHosts: FightHostConfig[];
  private currentFight: FightState | null = null;
  private currentLastResolution: TurnResolution | null = null;
  private currentTick = 0;
  private currentHandSize = DEFAULT_HAND_SIZE;
  private currentGhostPassives: GhostPassiveId[] = [];
  private currentGuardId: GuardId = 'guard_plain';

  constructor(options: SliceLoopOptions = {}) {
    this.machine = new StateMachine<SliceLoopStateId>('host_pick', SLICE_LOOP_TRANSITIONS);
    this.entriesById = options.entriesById;
    this.directAudio = options.audio;
    this.startingStandardDice = Math.max(1, Math.trunc(options.startingStandardDice ?? 10));
    this.includeHydraDie = options.includeHydraDie ?? true;
    this.currentSeed = Math.trunc(options.seed ?? DEFAULT_SLICE_SEED);
    this.streams = createRunStreams(this.currentSeed);
    this.currentHosts = listFixedHosts(this.entriesById);
  }

  get state(): SliceLoopStateId {
    return this.machine.state;
  }

  get seed(): number {
    return this.currentSeed;
  }

  get tick(): number {
    return this.currentTick;
  }

  get fight(): FightState | null {
    return this.currentFight;
  }

  get lastResolution(): TurnResolution | null {
    return this.currentLastResolution;
  }

  /** Driven by the runtime's fixed-timestep stepper. */
  stepTick(): void {
    this.currentTick += 1;
  }

  snapshot(): SliceSnapshot {
    return {
      sliceState: this.machine.state,
      seed: this.currentSeed,
      tick: this.currentTick,
      hosts: structuredClone(this.currentHosts),
      fight: this.currentFight ? structuredClone(this.currentFight) : null,
      lastResolution: this.currentLastResolution ? structuredClone(this.currentLastResolution) : null,
    };
  }

  /** Serializes full run state, including exact PRNG stream states, for ENG-06 SaveSlotManager persistence. */
  exportSave(): SliceSaveState {
    const payload: SliceSaveState = {
      schemaVersion: 1,
      seed: this.currentSeed,
      sliceState: this.machine.state,
      tick: this.currentTick,
      streams: snapshotRunStreams(this.streams),
      hosts: structuredClone(this.currentHosts),
      fight: this.currentFight ? structuredClone(this.currentFight) : null,
      lastResolution: this.currentLastResolution ? structuredClone(this.currentLastResolution) : null,
    };
    return SliceSaveStateSchema.parse(payload);
  }

  /** Restores a previously saved run state with exact stream continuity. */
  importSave(raw: unknown): SliceSnapshot {
    const parsed = SliceSaveStateSchema.parse(raw);
    if (parsed.sliceState !== 'host_pick' && parsed.fight === null) {
      throw new Error(`Invalid slice save: state "${parsed.sliceState}" requires a fight payload.`);
    }
    this.currentSeed = parsed.seed;
    this.streams = restoreRunStreams(parsed.streams);
    this.currentHosts = structuredClone(parsed.hosts);
    this.currentFight = parsed.fight ? structuredClone(parsed.fight) : null;
    this.currentLastResolution = parsed.lastResolution ? structuredClone(parsed.lastResolution) : null;
    this.currentTick = parsed.tick;
    this.machine = new StateMachine<SliceLoopStateId>(parsed.sliceState, SLICE_LOOP_TRANSITIONS);
    this.currentAudioEpoch += 1;
    this.audio?.reset();
    this.emit();
    return this.snapshot();
  }

  subscribe(listener: SliceLoopListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.snapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  pickHost(hostClass: HostClassId): { sliceState: SliceLoopStateId; seed: number; state: FightState } {
    const validClass = HostClassIdSchema.parse(hostClass);
    if (this.machine.state !== 'host_pick') {
      throw new Error(`Cannot pick a host while in slice state "${this.machine.state}". Restart first.`);
    }

    const host = getFixedHostByClass(validClass, this.entriesById);
    const enemy = getGraveGoblinConfig(this.entriesById);
    const startingDieFaces = getStartingDieFaces(this.entriesById);
    // Start player with 1 Hydra d6 + 10 normal d6 dice stored in the Bag, then draw a random Hand!
    const existingDice: FightDie[] = [];
    let nextId = 1;
    if (this.includeHydraDie) {
      existingDice.push({ id: nextId++, faces: startingDieFaces, rolledValue: null, tray: 'bag', kind: 'hydra' });
    }
    for (let idx = 0; idx < this.startingStandardDice; idx += 1) {
      existingDice.push({
        id: nextId++,
        faces: startingDieFaces,
        rolledValue: null,
        tray: 'bag',
        kind: 'standard',
      });
    }

    const createdFight = createFightState({
      host,
      enemy,
      startingDieFaces,
      existingDice,
    });
    this.currentFight = drawHandFromBag(createdFight, this.streams.dice, DEFAULT_HAND_SIZE);
    this.currentLastResolution = null;

    const trans = this.machine.transition('fight');
    if (!trans.ok) {
      throw new Error(trans.reason);
    }

    this.audio?.onEvent({ t: 'host_pick' });
    this.audio?.onEvent({ t: 'turn_start' });
    this.emit();

    return {
      sliceState: this.machine.state,
      seed: this.currentSeed,
      state: structuredClone(this.currentFight),
    };
  }

  roll(): { sliceState: SliceLoopStateId; state: FightState } {
    if (this.machine.state !== 'fight' || this.currentFight === null) {
      throw new Error(`Cannot roll dice while in slice state "${this.machine.state}".`);
    }

    this.currentFight = rollFightTurn(this.currentFight, this.streams.dice);

    this.audio?.onEvent({
      t: 'dice_roll',
      count: getTotalPoolCount(this.currentFight),
      tray: 'attack',
    });
    this.audio?.onEvent({ t: 'enemy_telegraph', enemy: 'goblin' });
    this.emit();

    return {
      sliceState: this.machine.state,
      state: structuredClone(this.currentFight),
    };
  }

  reroll(dieIndices: readonly number[]): { sliceState: SliceLoopStateId; state: FightState } {
    if (this.machine.state !== 'fight' || this.currentFight === null) {
      throw new Error(`Cannot reroll dice while in slice state "${this.machine.state}".`);
    }

    this.currentFight = rerollFightDice(this.currentFight, dieIndices, this.streams.dice);
    this.audio?.onEvent({ t: 'reroll' });
    this.emit();

    return {
      sliceState: this.machine.state,
      state: structuredClone(this.currentFight),
    };
  }

  setTray(dieIndices: readonly number[], tray: DieTray): { sliceState: SliceLoopStateId; state: FightState } {
    const validTray = DieTraySchema.parse(tray);
    if (this.machine.state !== 'fight' || this.currentFight === null) {
      throw new Error(`Cannot set die tray while in slice state "${this.machine.state}".`);
    }
    if (this.currentFight.phase !== 'awaiting_roll' && this.currentFight.phase !== 'player_turn') {
      throw new Error(`Cannot set die tray while fight phase is "${this.currentFight.phase}".`);
    }

    let next = this.currentFight;
    const seen = new Set<number>();
    for (const index of dieIndices) {
      if (!Number.isInteger(index) || index < 0 || index >= next.dice.length) {
        throw new Error(`Die index ${String(index)} is out of bounds.`);
      }
      if (!seen.has(index)) {
        seen.add(index);
        next = setDieTray(next, index, validTray);
      }
    }

    this.currentFight = next;
    if (seen.size > 0) {
      const audioTray = validTray === 'parry' ? 'parry' : 'attack';
      this.audio?.onEvent({ t: 'die_place', tray: audioTray });
      this.audioBridge?.onDiePlace(audioTray);
    }
    this.emit();

    return {
      sliceState: this.machine.state,
      state: structuredClone(this.currentFight),
    };
  }

  /**
   * Moves a die to a target tray and reorders its left-to-right placement slot.
   */
  reorderDie(
    dieIndex: number,
    tray: DieTray,
    insertBeforeIndex?: number,
  ): { sliceState: SliceLoopStateId; state: FightState } {
    const validTray = DieTraySchema.parse(tray);
    if (this.machine.state !== 'fight' || this.currentFight === null) {
      throw new Error(`Cannot reorder die while in slice state "${this.machine.state}".`);
    }
    this.currentFight = reorderDieInTray(this.currentFight, dieIndex, validTray, insertBeforeIndex);
    const audioTray = validTray === 'parry' ? 'parry' : 'attack';
    this.audio?.onEvent({ t: 'die_place', tray: audioTray });
    this.audioBridge?.onDiePlace(audioTray);
    this.emit();
    return {
      sliceState: this.machine.state,
      state: structuredClone(this.currentFight),
    };
  }

  /**
   * Casts all placed Attack & Parry dice at once, triggering them left-to-right
   * and resolving the turn (Player acts first, then Monster).
   * When `options.monolithDouble` is true, deals an extra 100% of attackDamage (×2 total Monolith strike!).
   */
  cast(options?: { monolithDouble?: boolean }): {
    sliceState: SliceLoopStateId;
    state: FightState;
    resolution: TurnResolution;
    triggers: CastDieTrigger[];
  } {
    if (this.machine.state !== 'fight' || this.currentFight === null) {
      throw new Error(`Cannot cast dice while in slice state "${this.machine.state}".`);
    }
    const rolledState =
      this.currentFight.phase === 'awaiting_roll'
        ? rollFightTurn(this.currentFight, this.streams.dice)
        : this.currentFight;

    this.audio?.onEvent({
      t: 'dice_roll',
      count: getTotalPoolCount(rolledState),
      tray: 'attack',
    });

    const confirmed = confirmFightTurn(rolledState);
    let nextState = confirmed.state;
    let resolution = confirmed.resolution;

    // Monolith Die (Floor 5+): doubles the Attack tray's total damage once per fight!
    if (options?.monolithDouble && compareBigNum(resolution.attackDamage, BIG_ZERO) > 0) {
      const doubledDamage = addBigNum(resolution.attackDamage, resolution.attackDamage);
      const bonusHit = resolution.attackDamage;
      const newEnemyHp = maxBigNum(
        BIG_ZERO,
        fromNumber(Math.max(0, Math.round(toNumber(nextState.enemyHp)) - Math.round(toNumber(bonusHit)))),
      );
      const enemyDied = compareBigNum(newEnemyHp, BIG_ZERO) <= 0;
      resolution = {
        ...resolution,
        attackDamage: doubledDamage,
        enemyHpAfter: newEnemyHp,
        enemyDied,
        outcome: enemyDied ? 'victory' : resolution.outcome,
      };
      nextState = {
        ...nextState,
        enemyHp: newEnemyHp,
        outcome: enemyDied ? 'victory' : nextState.outcome,
        phase: enemyDied ? 'finished' : nextState.phase,
      };
    }

    const triggers = buildCastTriggerSequence(rolledState, resolution);

    this.currentFight =
      resolution.outcome === 'ongoing'
        ? drawHandFromBag(nextState, this.streams.dice, this.currentHandSize)
        : nextState;
    this.currentLastResolution = resolution;

    if (resolution.outcome === 'victory') {
      this.machine.transition('win');
    } else if (resolution.outcome === 'shattered') {
      this.machine.transition('shatter');
    } else if (resolution.outcome === 'host_fell') {
      this.machine.transition('host_fell');
    }

    this.emitTurnAudio(resolution);
    this.emit();

    return {
      sliceState: this.machine.state,
      state: structuredClone(this.currentFight),
      resolution: structuredClone(resolution),
      triggers,
    };
  }

  confirm(): { sliceState: SliceLoopStateId; state: FightState; resolution: TurnResolution } {
    if (this.machine.state !== 'fight' || this.currentFight === null) {
      throw new Error(`Cannot confirm turn while in slice state "${this.machine.state}".`);
    }

    const { state: nextState, resolution } = confirmFightTurn(this.currentFight);
    this.currentFight = nextState;
    this.currentLastResolution = resolution;

    if (resolution.outcome === 'victory') {
      this.machine.transition('win');
    } else if (resolution.outcome === 'shattered') {
      this.machine.transition('shatter');
    } else if (resolution.outcome === 'host_fell') {
      this.machine.transition('host_fell');
    }

    this.emitTurnAudio(resolution);
    this.emit();

    return {
      sliceState: this.machine.state,
      state: structuredClone(nextState),
      resolution: structuredClone(resolution),
    };
  }

  /** Applies Rune / Campfire / Shrine effects directly onto the active run's bag, steel & host HP. */
  applyRunBonuses(bonuses: {
    addHydraDice?: number;
    addStandardDice?: number;
    addCustomDice?: ReadonlyArray<{ faces: number; kind?: 'standard' | 'hydra' }>;
    doubleTopDiceCount?: number;
    steelRepair?: number;
    spendSteel?: number;
    addMaxSteel?: number;
    addFacesAllDice?: number;
    healHost?: number;
    addHostMaxHp?: number;
    healHostFull?: boolean;
    bleedHostHalf?: boolean;
    spendDiceFraction?: number;
    multiplyDiceFraction?: number;
    addBladeHeat?: number;
    edgeRuneId?: string | null;
  }): void {
    if (!this.currentFight) return;
    let dice = this.currentFight.dice.map((d) => ({ ...d }));
    let nextDieId = this.currentFight.nextDieId;

    if (bonuses.addFacesAllDice && bonuses.addFacesAllDice > 0) {
      const addF = fromNumber(bonuses.addFacesAllDice);
      dice = dice.map((d) => ({ ...d, faces: addBigNum(d.faces, addF) }));
    }

    if (bonuses.doubleTopDiceCount && bonuses.doubleTopDiceCount > 0 && dice.length > 0) {
      // Double the face count of the highest-face dice in the Bag (d6 -> d12 -> d24)
      const indices = dice
        .map((d, idx) => ({ idx, f: toNumber(d.faces) }))
        .sort((a, b) => b.f - a.f)
        .slice(0, bonuses.doubleTopDiceCount);
      for (const { idx } of indices) {
        const cur = dice[idx];
        dice[idx] = { ...cur, faces: addBigNum(cur.faces, cur.faces) };
      }
    }

    if (bonuses.spendDiceFraction && bonuses.spendDiceFraction > 0 && dice.length > 3) {
      const drop = Math.max(1, Math.floor(dice.length * bonuses.spendDiceFraction));
      dice = dice.slice(0, Math.max(3, dice.length - drop));
    }

    if (bonuses.multiplyDiceFraction && bonuses.multiplyDiceFraction > 0) {
      const addCount = Math.max(1, Math.round(dice.length * bonuses.multiplyDiceFraction));
      const baseFaces = dice[0]?.faces ?? fromNumber(6);
      for (let i = 0; i < addCount; i += 1) {
        dice.push({ id: nextDieId++, faces: baseFaces, rolledValue: null, tray: 'bag', kind: 'standard' });
      }
    }

    if (bonuses.addHydraDice && bonuses.addHydraDice > 0) {
      for (let i = 0; i < bonuses.addHydraDice; i += 1) {
        dice.push({ id: nextDieId++, faces: fromNumber(6), rolledValue: null, tray: 'bag', kind: 'hydra' });
      }
    }

    if (bonuses.addStandardDice && bonuses.addStandardDice > 0) {
      for (let i = 0; i < bonuses.addStandardDice; i += 1) {
        dice.push({ id: nextDieId++, faces: fromNumber(6), rolledValue: null, tray: 'bag', kind: 'standard' });
      }
    }

    if (bonuses.addCustomDice && bonuses.addCustomDice.length > 0) {
      for (const spec of bonuses.addCustomDice) {
        dice.push({
          id: nextDieId++,
          faces: fromNumber(Math.max(4, Math.round(spec.faces))),
          rolledValue: null,
          tray: 'bag',
          kind: spec.kind ?? 'standard',
        });
      }
    }

    let maxSteel = this.currentFight.maxSteel;
    let steel = this.currentFight.steel;
    if (bonuses.addMaxSteel && bonuses.addMaxSteel > 0) {
      const gain = fromNumber(bonuses.addMaxSteel);
      maxSteel = addBigNum(maxSteel, gain);
      steel = addBigNum(steel, gain);
    }
    if (bonuses.steelRepair && bonuses.steelRepair > 0) {
      steel = minBigNum(maxSteel, addBigNum(steel, fromNumber(bonuses.steelRepair)));
    }
    if (bonuses.spendSteel && bonuses.spendSteel > 0) {
      steel = fromNumber(Math.max(1, Math.round(toNumber(steel)) - bonuses.spendSteel));
    }

    let hostMaxHp = this.currentFight.hostMaxHp;
    let hostHp = this.currentFight.hostHp;
    if (bonuses.addHostMaxHp && bonuses.addHostMaxHp > 0) {
      const gain = fromNumber(bonuses.addHostMaxHp);
      hostMaxHp = addBigNum(hostMaxHp, gain);
      hostHp = addBigNum(hostHp, gain);
    }
    if (bonuses.healHostFull) {
      hostHp = hostMaxHp;
    } else if (bonuses.healHost && bonuses.healHost > 0) {
      hostHp = minBigNum(hostMaxHp, addBigNum(hostHp, fromNumber(bonuses.healHost)));
    }
    if (bonuses.bleedHostHalf) {
      const half = Math.max(1, Math.floor(toNumber(hostHp) * 0.5));
      hostHp = maxBigNum(fromNumber(1), fromNumber(half));
    }

    let bladeHeat = this.currentFight.bladeHeat;
    if (bonuses.addBladeHeat && bonuses.addBladeHeat > 0) {
      bladeHeat = addBigNum(bladeHeat, fromNumber(bonuses.addBladeHeat));
    }

    this.currentFight = {
      ...this.currentFight,
      dice,
      nextDieId,
      steel,
      maxSteel,
      hostHp,
      hostMaxHp,
      bladeHeat,
      ...(bonuses.edgeRuneId !== undefined ? { edgeRuneId: bonuses.edgeRuneId } : {}),
    };
    this.emit();
  }

  /** Syncs Host Level-Up HP gain, dynamic Hand Size & accumulated Ghost Traits into the run. */
  setHostProgress(options: {
    handSize?: number;
    ghostTraitPassives?: readonly GhostPassiveId[];
    hpGained?: number;
  }): void {
    if (options.handSize !== undefined) {
      this.currentHandSize = Math.max(1, Math.min(9, Math.trunc(options.handSize)));
    }
    if (options.ghostTraitPassives !== undefined) {
      this.currentGhostPassives = [...options.ghostTraitPassives];
    }
    if (this.currentFight && options.hpGained && options.hpGained > 0) {
      const gain = fromNumber(options.hpGained);
      this.currentFight = {
        ...this.currentFight,
        hostMaxHp: addBigNum(this.currentFight.hostMaxHp, gain),
        hostHp: addBigNum(this.currentFight.hostHp, gain),
      };
    }
    if (this.currentFight) {
      this.currentFight = {
        ...this.currentFight,
        ...(this.currentGhostPassives.length > 0 ? { ghostTraitPassives: [...this.currentGhostPassives] } : {}),
      };
    }
    this.emit();
  }

  /**
   * Floor Mode resolution: claims a newly generated Host candidate while keeping
   * 100% of Pip's Dice Bag, Steel HP, Blade Heat, Socketed Runes & Ghost Traits!
   */
  claimNewHost(
    candidate: { classId: HostClassId; name: string; maxHp: number },
    options: { handSize: number; ghostTraitPassives: readonly GhostPassiveId[] },
  ): void {
    if (!this.currentFight) return;
    const baseHost = getFixedHostByClass(candidate.classId, this.entriesById);
    const maxHpBig = fromNumber(Math.max(1, Math.trunc(candidate.maxHp)));
    const nextHost: FightHostConfig = {
      ...baseHost,
      name: candidate.name,
      maxHp: maxHpBig,
    };

    this.currentHandSize = Math.max(1, Math.min(9, Math.trunc(options.handSize)));
    this.currentGhostPassives = [...options.ghostTraitPassives];

    this.currentFight = {
      ...this.currentFight,
      host: nextHost,
      hostHp: maxHpBig,
      hostMaxHp: maxHpBig,
      ...(this.currentGhostPassives.length > 0 ? { ghostTraitPassives: [...this.currentGhostPassives] } : {}),
    };

    if (this.machine.state !== 'win') {
      const trans = this.machine.transition('win');
      if (!trans.ok) throw new Error(trans.reason);
    }
    this.audio?.onEvent({ t: 'host_pick' });
    this.emit();
  }

  /** Sets Pip's forged guard (Chapel Cross / Coiled Serpents / Night-Bird Wings) for the remainder of the run. */
  setGuardId(guardId: GuardId): void {
    this.currentGuardId = guardId;
    if (this.currentFight) {
      this.currentFight = {
        ...this.currentFight,
        guardId,
      };
    }
    this.emit();
  }

  /** Starts the next room fight on the current floor, carrying over Pip's Bag, Steel, Host HP, Ghost Traits, Guard & Edge Rune! */
  startNextRoomFight(enemy: FightEnemyConfig, options?: { edgeRuneId?: string | null }): {
    sliceState: SliceLoopStateId;
    state: FightState;
  } {
    if (!this.currentFight) {
      throw new Error('Cannot start next room fight without an active run.');
    }
    const prev = this.currentFight;
    const bagDice: FightDie[] = prev.dice.map((d) => ({
      id: d.id,
      faces: d.faces,
      rolledValue: null,
      tray: 'bag',
      ...(d.kind ? { kind: d.kind } : {}),
    }));

    const nextFight = createFightState({
      host: prev.host,
      enemy,
      startingSteel: prev.steel,
      maxSteel: prev.maxSteel,
      startingHostHp: prev.hostHp,
      startingHeat: prev.bladeHeat,
      existingDice: bagDice,
      edgeRuneId: options?.edgeRuneId !== undefined ? options.edgeRuneId : prev.edgeRuneId,
      guardId: this.currentGuardId,
      ...(this.currentGhostPassives.length > 0 ? { ghostTraitPassives: [...this.currentGhostPassives] } : {}),
    });

    this.currentFight = drawHandFromBag(nextFight, this.streams.dice, this.currentHandSize);
    this.currentLastResolution = null;

    if (this.machine.state !== 'fight') {
      const trans = this.machine.transition('fight');
      if (!trans.ok) throw new Error(trans.reason);
    }

    this.audio?.onEvent({ t: 'turn_start' });
    this.emit();
    return {
      sliceState: this.machine.state,
      state: structuredClone(this.currentFight),
    };
  }

  restart(explicitSeed?: number): { sliceState: SliceLoopStateId; seed: number; hosts: FightHostConfig[] } {
    const nextSeed = explicitSeed !== undefined ? Math.trunc(explicitSeed) : this.currentSeed + 1;
    if (!Number.isSafeInteger(nextSeed)) {
      throw new Error('Restart seed must be a finite integer.');
    }

    this.currentSeed = nextSeed;
    this.streams = createRunStreams(nextSeed);
    this.currentHosts = listFixedHosts(this.entriesById);
    this.currentFight = null;
    this.currentLastResolution = null;
    this.currentTick = 0;
    this.currentHandSize = DEFAULT_HAND_SIZE;
    this.currentGhostPassives = [];
    this.currentGuardId = 'guard_plain';

    const trans = this.machine.transition('host_pick');
    if (!trans.ok) {
      throw new Error(trans.reason);
    }

    this.currentAudioEpoch += 1;
    this.audio?.reset();
    this.emit();

    return {
      sliceState: this.machine.state,
      seed: this.currentSeed,
      hosts: structuredClone(this.currentHosts),
    };
  }

  /** Computes the exact resolution preview for the current player_turn without mutating state. */
  previewResolution(): TurnResolution | null {
    if (this.machine.state !== 'fight' || !this.currentFight || this.currentFight.phase !== 'player_turn') {
      return null;
    }
    return confirmFightTurn(this.currentFight).resolution;
  }

  private emitTurnAudio(resolution: TurnResolution): void {
    if (!this.audio) return;
    if (compareBigNum(resolution.heatUsed, BIG_ZERO) > 0) {
      this.audio.onEvent({ t: 'blade_heat', level: Math.max(1, Math.round(toNumber(resolution.heatUsed))) });
    }
    if (compareBigNum(resolution.attackDamage, BIG_ZERO) > 0) {
      this.audio.onEvent({
        t: 'hit',
        amount: resolution.attackDamage,
        killed: resolution.enemyDied,
      });
      if (resolution.enemyDied) {
        this.audio.onEvent({ t: 'enemy_death', enemy: 'goblin' });
      } else {
        this.audio.onEvent({ t: 'enemy_hurt', enemy: 'goblin' });
      }
    }
    if (!resolution.enemyDied) {
      this.audio.onEvent({ t: 'enemy_attack', enemy: 'goblin' });
      if (compareBigNum(resolution.absorbed, BIG_ZERO) > 0) {
        this.audio.onEvent({ t: 'parry' });
      }
      if (compareBigNum(resolution.steelLost, BIG_ZERO) > 0) {
        this.audio.onEvent({ t: 'steel_damage', amount: Math.round(toNumber(resolution.steelLost)) });
      }
      if (compareBigNum(resolution.hostHpAfter, BIG_ZERO) <= 0) {
        this.audio.onEvent({ t: 'host_death' });
      }
    }
    if (compareBigNum(resolution.diceAdded, BIG_ZERO) > 0) {
      this.audio.onEvent({ t: 'die_added' });
    }
    if (resolution.outcome === 'victory') {
      this.audio.onEvent({ t: 'win' });
    } else if (resolution.outcome === 'shattered') {
      this.audio.onEvent({ t: 'shatter' });
    } else if (resolution.outcome === 'ongoing') {
      this.audio.onEvent({ t: 'turn_start' });
    }
  }
}
