/**
 * NEXT-02 & NEXT-04: Pure-core 5-room floor run engine for PIP — the Sword.
 *
 * Orchestrates the complete storyboard path deterministically with zero DOM or I/O:
 *   host_pick -> floor_map (with whisper/Suspicion + Crossroads choice)
 *             -> fight (ENG-04 + edge runes + guards + Ghost Traits)
 *             -> rune_pick (after room 1) | reward_pick (rooms 2..4) | shrine (after room 5)
 *             -> floor_mode (on host death: Death Notch + Ghost Trait + 3/4 new candidates)
 *             -> clear | shatter
 */
import { z } from 'zod';
import {
  BIG_ZERO,
  fromNumber,
  toNumber,
} from './bigNum.ts';
import {
  DEFAULT_BARROW_THRALL_ROOM_1,
  GhostPassiveIdSchema,
  getAcidOozeConfig,
  getEchoRuneConfig,
  getStartingDieFaces,
  getTwinMemoryConfig,
  getWhetstoneConfig,
  toFightHostConfig,
  type ContentEntryLike,
  type FightEnemyConfig,
  type GhostPassiveId,
} from './fightContentAdapter.ts';
import {
  FightDieSchema,
  FightStateSchema,
  confirmFightTurn,
  createFightState,
  rerollFightDice,
  rollFightTurn,
  setFightTrays,
  type FightDie,
  type TurnResolution,
} from './fightResolver.ts';
import {
  GuardIdSchema,
  resolveGuardForge,
  type GuardContentEntryLike,
  type GuardForgeResult,
  type GuardId,
} from './guards.ts';
import {
  GeneratedHostSchema,
  generateHostCandidates,
  type GeneratedHost,
  type HostGeneratorContent,
} from './hostGenerator.ts';
import {
  ALIGNMENT_MAX,
  ALIGNMENT_MIN,
  BladeTintSchema,
  FloorModeStateSchema,
  GhostTraitSchema,
  SuspicionStateSchema,
  advanceFloorSuspicion,
  applyMapWhisper,
  awardHostXp,
  bladeTintForAlignment,
  canChooseShrineOption,
  createSuspicionState,
  enterFloorMode,
  pickFloorModeCandidate,
  resolveShrineChoice,
  xpForWonFight,
  type BladeTint,
  type GhostTrait,
  type ShrineOptionLike,
} from './runProgression.ts';
import {
  RunSeedSchema,
  RunStreamsStateSchema,
  createRunStreams,
  restoreRunStreams,
  snapshotRunStreams,
  type RunSeed,
} from './runStreams.ts';

export const FloorRunPhaseSchema = z.enum([
  'host_pick',
  'floor_map',
  'fight',
  'rune_pick',
  'reward_pick',
  'shrine',
  'floor_mode',
  'clear',
  'shatter',
]);
export type FloorRunPhase = z.infer<typeof FloorRunPhaseSchema>;

export const EdgeRuneIdSchema = z.enum([
  'rune_warrior_whetstone',
  'rune_thief_twin',
  'rune_sorceress_echo',
]);
export type EdgeRuneId = z.infer<typeof EdgeRuneIdSchema>;

export const RoomRewardIdSchema = z.enum([
  'reward_bind_wound',
  'reward_hone_steel',
]);
export type RoomRewardId = z.infer<typeof RoomRewardIdSchema>;

export const CrossroadsBranchSchema = z.enum([
  'host_threat',
  'steel_threat',
]);
export type CrossroadsBranch = z.infer<typeof CrossroadsBranchSchema>;

export const FloorRoomNodeSchema = z.strictObject({
  roomIndex: z.number().int().min(1),
  kind: z.enum(['fight', 'crossroads']),
  cleared: z.boolean(),
  hostDiedHere: z.boolean(),
  chosenBranch: CrossroadsBranchSchema.nullable(),
  enemyId: z.string().min(1).nullable(),
});
export type FloorRoomNode = z.infer<typeof FloorRoomNodeSchema>;

export const FloorRunStateSchema = z.strictObject({
  schemaVersion: z.literal(1),
  seed: RunSeedSchema,
  floor: z.number().int().min(1),
  totalRooms: z.number().int().min(1).max(10),
  crossroadsRoomIndex: z.number().int().min(1).max(10),
  currentRoomIndex: z.number().int().min(1),
  phase: FloorRunPhaseSchema,
  streams: RunStreamsStateSchema,
  steel: z.number().int().min(0),
  maxSteel: z.number().int().min(1),
  bladeHeat: z.number().int().min(0),
  alignment: z.number().int().min(ALIGNMENT_MIN).max(ALIGNMENT_MAX),
  bladeTint: BladeTintSchema,
  guardId: GuardIdSchema,
  edgeRuneId: EdgeRuneIdSchema.nullable(),
  dice: z.array(FightDieSchema),
  nextDieId: z.number().int().min(1),
  host: GeneratedHostSchema.nullable(),
  hostBaseMaxHp: z.number().int().min(1),
  candidates: z.array(GeneratedHostSchema),
  nextCandidateIndex: z.number().int().min(0),
  deathNotches: z.number().int().min(0),
  ghostTraits: z.array(GhostTraitSchema),
  floorMode: FloorModeStateSchema.nullable(),
  suspicion: SuspicionStateSchema,
  rooms: z.array(FloorRoomNodeSchema).min(1),
  offeredRunes: z.array(EdgeRuneIdSchema),
  offeredRewards: z.array(RoomRewardIdSchema),
  fight: FightStateSchema.nullable(),
});
export type FloorRunState = z.infer<typeof FloorRunStateSchema>;

export interface FloorRunContent extends HostGeneratorContent {
  entriesById: Readonly<Record<string, HostGeneratorContent['entriesById'][string] & ContentEntryLike & GuardContentEntryLike & {
    enemy?: {
      hp: number;
      target?: 'host' | 'steel';
      intents: ReadonlyArray<{ name: string; amount: number; telegraph?: string; warning?: string }>;
      roomVariants?: ReadonlyArray<{
        room: string;
        hp: number;
        intents: ReadonlyArray<{ name: string; amount: number; telegraph?: string; warning?: string }>;
      }>;
    };
    shrine?: {
      choicesPerVisit?: number;
      options: readonly ShrineOptionLike[];
    };
  }>>;
}

const DEFAULT_EDGE_RUNE_OFFERS: readonly EdgeRuneId[] = [
  'rune_warrior_whetstone',
  'rune_thief_twin',
  'rune_sorceress_echo',
];

const DEFAULT_ROOM_REWARDS: readonly RoomRewardId[] = [
  'reward_bind_wound',
  'reward_hone_steel',
];

const DEFAULT_SHRINE_MERCY_OPTIONS: readonly ShrineOptionLike[] = [
  {
    id: 'mercy',
    label: 'Mercy',
    alignment: 'good',
    alignmentDelta: 1,
    cost: { kind: 'dice_percent', percent: 25, minDice: 1, keepMinDice: 1 },
    effect: { kind: 'heal_host_full' },
  },
  {
    id: 'bleed',
    label: 'Bleed',
    alignment: 'evil',
    alignmentDelta: -1,
    cost: { kind: 'host_hp_percent', percent: 50, minHp: 1 },
    effect: { kind: 'multiply_dice_pool', percent: 150, newDieFaces: 6 },
  },
];

function buildRoomNodes(totalRooms: number, crossroadsRoomIndex: number): FloorRoomNode[] {
  const rooms: FloorRoomNode[] = [];
  for (let i = 1; i <= totalRooms; i += 1) {
    rooms.push({
      roomIndex: i,
      kind: i === crossroadsRoomIndex ? 'crossroads' : 'fight',
      cleared: false,
      hostDiedHere: false,
      chosenBranch: null,
      enemyId: null,
    });
  }
  return rooms;
}

function getBarrowThrallConfigForRoom(roomIndex: number, content: FloorRunContent): FightEnemyConfig {
  const entry = content.entriesById['enemy_barrow_thrall'];
  if (entry?.enemy) {
    const roomId = `slice_room_${roomIndex}`;
    const variant = entry.enemy.roomVariants?.find((v) => v.room === roomId);
    const source = variant ?? entry.enemy;
    return {
      id: entry.id,
      name: entry.name || DEFAULT_BARROW_THRALL_ROOM_1.name,
      maxHp: fromNumber(source.hp),
      target: entry.enemy.target ?? 'host',
      intentCycle: source.intents.map((intent) => ({
        name: intent.name,
        amount: fromNumber(intent.amount),
        telegraph: intent.telegraph ?? intent.name.toLowerCase(),
        warning: intent.warning ?? null,
      })),
    };
  }
  return DEFAULT_BARROW_THRALL_ROOM_1;
}

function activeGhostPassives(ghostTraits: readonly GhostTrait[]): GhostPassiveId[] {
  const out: GhostPassiveId[] = [];
  for (const trait of ghostTraits) {
    const parsed = GhostPassiveIdSchema.safeParse(trait.passiveId);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

function getShrineOptions(content: FloorRunContent): readonly ShrineOptionLike[] {
  const entry = content.entriesById['shrine_mercy'];
  if (entry?.shrine?.options && entry.shrine.options.length > 0) {
    return entry.shrine.options;
  }
  return DEFAULT_SHRINE_MERCY_OPTIONS;
}

/**
 * Starts a fresh 5-room floor run at `host_pick` with 3 generated candidates.
 */
export function createFloorRun(options: {
  seed: RunSeed;
  content: FloorRunContent;
  totalRooms?: number;
  crossroadsRoomIndex?: number;
  floor?: number;
}): FloorRunState {
  const seed = RunSeedSchema.parse(options.seed);
  const floor = Math.max(1, Math.trunc(options.floor ?? 1));
  const totalRooms = Math.max(1, Math.min(10, Math.trunc(options.totalRooms ?? 5)));
  const crossroadsRoomIndex = Math.max(1, Math.min(totalRooms, Math.trunc(options.crossroadsRoomIndex ?? Math.min(3, totalRooms))));
  const streams = createRunStreams(seed);
  const candidates = generateHostCandidates(seed, 3, options.content, { startIndex: 0 });
  const startingFaces = getStartingDieFaces(options.content.entriesById);
  const dice: FightDie[] = [1, 2, 3].map((id) => ({
    id,
    faces: startingFaces,
    rolledValue: null,
    tray: 'attack',
  }));

  return FloorRunStateSchema.parse({
    schemaVersion: 1,
    seed,
    floor,
    totalRooms,
    crossroadsRoomIndex,
    currentRoomIndex: 1,
    phase: 'host_pick',
    streams: snapshotRunStreams(streams),
    steel: 40,
    maxSteel: 40,
    bladeHeat: 0,
    alignment: 0,
    bladeTint: bladeTintForAlignment(0),
    guardId: 'guard_plain',
    edgeRuneId: null,
    dice,
    nextDieId: 4,
    host: null,
    hostBaseMaxHp: 1,
    candidates,
    nextCandidateIndex: candidates.length,
    deathNotches: 0,
    ghostTraits: [],
    floorMode: null,
    suspicion: createSuspicionState(),
    rooms: buildRoomNodes(totalRooms, crossroadsRoomIndex),
    offeredRunes: [],
    offeredRewards: [],
    fight: null,
  });
}

/** Picks one of the opening generated candidates and moves to `floor_map`. */
export function pickOpeningHost(state: FloorRunState, candidateIndex: number): FloorRunState {
  if (state.phase !== 'host_pick') {
    throw new Error(`Cannot pick opening host while in phase "${state.phase}".`);
  }
  const chosen = state.candidates[candidateIndex];
  if (!chosen) {
    throw new RangeError(`Candidate index ${String(candidateIndex)} is out of bounds.`);
  }
  return {
    ...state,
    phase: 'floor_map',
    host: { ...chosen, hp: chosen.maxHp },
    hostBaseMaxHp: chosen.maxHp,
    candidates: [],
  };
}

/** ENG-S3: Whispers to the host on the floor map (once per floor, Suspicion +1 capped at 3). */
export function whisperOnFloorMap(state: FloorRunState): { state: FloorRunState; applied: boolean } {
  if (state.phase !== 'floor_map') {
    throw new Error(`Cannot whisper while in phase "${state.phase}".`);
  }
  const res = applyMapWhisper(state.suspicion);
  return {
    state: {
      ...state,
      suspicion: res.state,
    },
    applied: res.applied,
  };
}

/**
 * Enters the next room from `floor_map`. At the Crossroads room, `branch` picks
 * `'host_threat'` (Barrow Thrall) or `'steel_threat'` (Acid Ooze).
 */
export function enterFloorRoom(
  state: FloorRunState,
  content: FloorRunContent,
  options?: { branch?: CrossroadsBranch },
): FloorRunState {
  if (state.phase !== 'floor_map' || !state.host) {
    throw new Error(`Cannot enter room while in phase "${state.phase}".`);
  }
  const roomIdx = state.currentRoomIndex;
  const room = state.rooms[roomIdx - 1];
  if (!room) {
    throw new Error(`Room ${String(roomIdx)} does not exist on floor ${String(state.floor)}.`);
  }

  let chosenBranch: CrossroadsBranch | null = null;
  let enemy: FightEnemyConfig;
  if (room.kind === 'crossroads') {
    chosenBranch = options?.branch ?? 'host_threat';
    enemy = chosenBranch === 'steel_threat'
      ? getAcidOozeConfig(content.entriesById)
      : getBarrowThrallConfigForRoom(roomIdx, content);
  } else {
    enemy = getBarrowThrallConfigForRoom(roomIdx, content);
  }

  const whetstone = getWhetstoneConfig(content.entriesById);
  const twin = getTwinMemoryConfig(content.entriesById);
  const echo = getEchoRuneConfig(content.entriesById);

  const fight = createFightState({
    host: toFightHostConfig(state.host),
    enemy,
    existingDice: state.dice,
    startingSteel: state.steel,
    maxSteel: state.maxSteel,
    startingHeat: state.bladeHeat,
    startingHostHp: state.host.hp,
    hpAlreadyIncludesTraits: true,
    edgeRuneId: state.edgeRuneId,
    guardId: state.guardId,
    ghostTraitPassives: activeGhostPassives(state.ghostTraits),
    whetstoneFacesPerHit: whetstone.facesPerHit,
    whetstoneGainsLimit: whetstone.maxGainsPerFight,
    twinCopyMinFace: twin.minFace,
    twinMaxCopiesPerTurn: twin.maxCopiesPerTurn,
    echoCount: echo.echoes,
  });

  const nextRooms = state.rooms.map((r) =>
    r.roomIndex === roomIdx
      ? { ...r, chosenBranch, enemyId: enemy.id }
      : r,
  );

  return {
    ...state,
    phase: 'fight',
    rooms: nextRooms,
    fight,
  };
}

export function rollFloorFight(state: FloorRunState): FloorRunState {
  if (state.phase !== 'fight' || !state.fight) {
    throw new Error(`Cannot roll dice while in phase "${state.phase}".`);
  }
  const streams = restoreRunStreams(state.streams);
  const nextFight = rollFightTurn(state.fight, streams.dice);
  return {
    ...state,
    streams: snapshotRunStreams(streams),
    fight: nextFight,
  };
}

export function rerollFloorFight(state: FloorRunState, dieIndices: readonly number[]): FloorRunState {
  if (state.phase !== 'fight' || !state.fight) {
    throw new Error(`Cannot reroll dice while in phase "${state.phase}".`);
  }
  const streams = restoreRunStreams(state.streams);
  const nextFight = rerollFightDice(state.fight, dieIndices, streams.dice);
  return {
    ...state,
    streams: snapshotRunStreams(streams),
    fight: nextFight,
  };
}

export function setFloorFightTrays(state: FloorRunState, parryIndices: readonly number[]): FloorRunState {
  if (state.phase !== 'fight' || !state.fight) {
    throw new Error(`Cannot set trays while in phase "${state.phase}".`);
  }
  return {
    ...state,
    fight: setFightTrays(state.fight, parryIndices),
  };
}

/**
 * Commits the active fight turn and advances the floor state machine on win,
 * shatter, or host death (Floor Mode).
 */
export function confirmFloorFight(
  state: FloorRunState,
  content: FloorRunContent,
): { state: FloorRunState; resolution: TurnResolution } {
  if (state.phase !== 'fight' || !state.fight || !state.host) {
    throw new Error(`Cannot confirm turn while in phase "${state.phase}".`);
  }

  const { state: resolvedFight, resolution } = confirmFightTurn(state.fight);
  const steelAfter = Math.max(0, Math.round(toNumber(resolution.steelAfter)));
  const heatAfter = Math.max(0, Math.round(toNumber(resolution.bladeHeatAfter)));
  const hostHpAfter = Math.max(0, Math.round(toNumber(resolution.hostHpAfter)));
  const preservedDice: FightDie[] = resolvedFight.dice.map((d) => ({
    id: d.id,
    faces: d.faces,
    rolledValue: null,
    tray: 'attack',
  }));
  const nextDieId = Math.max(state.nextDieId, resolvedFight.nextDieId);

  if (resolution.outcome === 'ongoing') {
    return {
      state: {
        ...state,
        steel: steelAfter,
        bladeHeat: heatAfter,
        host: { ...state.host, hp: hostHpAfter },
        dice: preservedDice,
        nextDieId,
        fight: resolvedFight,
      },
      resolution,
    };
  }

  if (resolution.outcome === 'shattered') {
    return {
      state: {
        ...state,
        phase: 'shatter',
        steel: 0,
        bladeHeat: heatAfter,
        host: { ...state.host, hp: hostHpAfter },
        dice: preservedDice,
        nextDieId,
        fight: resolvedFight,
      },
      resolution,
    };
  }

  if (resolution.outcome === 'host_fell') {
    // ENG-S2 Floor Mode: room loot & XP lost, Death Notch +1, Ghost Trait inherited, candidates generated.
    const entered = enterFloorMode({
      seed: state.seed,
      deadHost: state.host,
      steel: fromNumber(steelAfter),
      dice: preservedDice,
      edgeRuneId: state.edgeRuneId,
      deathNotches: state.deathNotches,
      ghostTraits: state.ghostTraits,
      nextCandidateIndex: state.nextCandidateIndex,
      guardId: state.guardId,
      content,
    });

    const nextRooms = state.rooms.map((r) =>
      r.roomIndex === state.currentRoomIndex ? { ...r, hostDiedHere: true } : r,
    );

    return {
      state: {
        ...state,
        phase: 'floor_mode',
        steel: steelAfter,
        bladeHeat: heatAfter,
        host: null,
        dice: entered.dice,
        nextDieId,
        deathNotches: entered.floorMode.deathNotches,
        ghostTraits: entered.floorMode.ghostTraits,
        floorMode: entered.floorMode,
        nextCandidateIndex: entered.floorMode.nextCandidateIndex,
        rooms: nextRooms,
        fight: null,
      },
      resolution,
    };
  }

  // Victory! Award host XP (ENG-S5) and route to rune pick, reward pick, or shrine.
  const prog = awardHostXp({
    baseMaxHp: state.hostBaseMaxHp,
    currentHp: hostHpAfter,
    level: state.host.level,
    xp: state.host.xp,
    xpGained: xpForWonFight(state.floor),
  });
  const leveledHost: GeneratedHost = {
    ...state.host,
    level: prog.level,
    xp: prog.xp,
    maxHp: prog.maxHp,
    hp: prog.hp,
  };
  const nextRooms = state.rooms.map((r) =>
    r.roomIndex === state.currentRoomIndex ? { ...r, cleared: true } : r,
  );

  if (state.currentRoomIndex === 1 && state.edgeRuneId === null) {
    return {
      state: {
        ...state,
        phase: 'rune_pick',
        steel: steelAfter,
        bladeHeat: heatAfter,
        host: leveledHost,
        dice: preservedDice,
        nextDieId,
        rooms: nextRooms,
        offeredRunes: [...DEFAULT_EDGE_RUNE_OFFERS],
        fight: null,
      },
      resolution,
    };
  }

  if (state.currentRoomIndex < state.totalRooms) {
    return {
      state: {
        ...state,
        phase: 'reward_pick',
        steel: steelAfter,
        bladeHeat: heatAfter,
        host: leveledHost,
        dice: preservedDice,
        nextDieId,
        rooms: nextRooms,
        offeredRewards: [...DEFAULT_ROOM_REWARDS],
        fight: null,
      },
      resolution,
    };
  }

  // Final room cleared with surviving host -> Shrine of Mercy!
  return {
    state: {
      ...state,
      phase: 'shrine',
      steel: steelAfter,
      bladeHeat: heatAfter,
      host: leveledHost,
      dice: preservedDice,
      nextDieId,
      rooms: nextRooms,
      fight: null,
    },
    resolution,
  };
}

/** Picks 1 of 3 edge-socket runes after Room 1 and advances to Room 2 on `floor_map`. */
export function pickEdgeRune(state: FloorRunState, runeId: EdgeRuneId): FloorRunState {
  if (state.phase !== 'rune_pick') {
    throw new Error(`Cannot pick edge rune while in phase "${state.phase}".`);
  }
  const valid = EdgeRuneIdSchema.parse(runeId);
  if (!state.offeredRunes.includes(valid)) {
    throw new Error(`Rune "${valid}" is not currently offered.`);
  }
  const nextRoom = state.currentRoomIndex + 1;
  return {
    ...state,
    phase: nextRoom > state.totalRooms ? 'shrine' : 'floor_map',
    currentRoomIndex: Math.min(state.totalRooms, nextRoom),
    edgeRuneId: valid,
    offeredRunes: [],
  };
}

/** Picks Bind the Wound (host HP +4) or Hone the Steel (steel +3) after rooms 2..4. */
export function pickRoomReward(
  state: FloorRunState,
  rewardId: RoomRewardId,
  content?: FloorRunContent,
): FloorRunState {
  if (state.phase !== 'reward_pick' || !state.host) {
    throw new Error(`Cannot pick reward while in phase "${state.phase}".`);
  }
  const valid = RoomRewardIdSchema.parse(rewardId);
  let nextHost = state.host;
  let nextSteel = state.steel;

  if (valid === 'reward_bind_wound') {
    const heal = Math.max(1, Math.trunc(content?.entriesById['reward_bind_wound']?.stats?.['host_heal'] ?? 4));
    nextHost = { ...state.host, hp: Math.min(state.host.maxHp, state.host.hp + heal) };
  } else {
    const repair = Math.max(1, Math.trunc(content?.entriesById['reward_hone_steel']?.stats?.['steel_repair'] ?? 3));
    nextSteel = Math.min(state.maxSteel, state.steel + repair);
  }

  const nextRoom = state.currentRoomIndex + 1;
  return {
    ...state,
    phase: nextRoom > state.totalRooms ? 'shrine' : 'floor_map',
    currentRoomIndex: Math.min(state.totalRooms, nextRoom),
    host: nextHost,
    steel: nextSteel,
    offeredRewards: [],
  };
}

/** Picks a replacement host during Floor Mode and continues in the next room (or clears if last room). */
export function pickFloorModeHost(state: FloorRunState, candidateIndex: number): FloorRunState {
  if (state.phase !== 'floor_mode' || !state.floorMode) {
    throw new Error(`Cannot pick Floor Mode host while in phase "${state.phase}".`);
  }
  const picked = pickFloorModeCandidate(state.floorMode, candidateIndex);
  const nextRoom = state.currentRoomIndex + 1;
  const floorFinished = nextRoom > state.totalRooms;

  return {
    ...state,
    phase: floorFinished ? 'clear' : 'floor_map',
    currentRoomIndex: floorFinished ? state.totalRooms : nextRoom,
    host: picked.host,
    hostBaseMaxHp: picked.host.maxHp,
    deathNotches: picked.deathNotches,
    ghostTraits: picked.ghostTraits,
    nextCandidateIndex: picked.nextCandidateIndex,
    floorMode: null,
  };
}

/** Resolves the Shrine of Mercy choice (or `'skip'`) after the final room and transitions to `'clear'`. */
export function chooseFloorShrine(
  state: FloorRunState,
  choice: 'mercy' | 'bleed' | 'skip',
  content: FloorRunContent,
): FloorRunState {
  if (state.phase !== 'shrine' || !state.host) {
    throw new Error(`Cannot resolve shrine while in phase "${state.phase}".`);
  }
  if (choice === 'skip') {
    return { ...state, phase: 'clear' };
  }

  const options = getShrineOptions(content);
  const option = options.find((o) => o.id === choice);
  if (!option) {
    throw new Error(`Shrine choice "${choice}" not found.`);
  }
  if (!canChooseShrineOption(option, { dice: state.dice, hostHp: state.host.hp, steel: state.steel })) {
    throw new Error(`Shrine choice "${choice}" is unavailable with current resources.`);
  }

  const res = resolveShrineChoice(
    {
      dice: state.dice,
      nextDieId: state.nextDieId,
      hostHp: state.host.hp,
      hostMaxHp: state.host.maxHp,
      steel: state.steel,
      alignment: state.alignment,
    },
    option,
  );

  return {
    ...state,
    phase: 'clear',
    dice: res.dice,
    nextDieId: res.nextDieId,
    host: { ...state.host, hp: res.hostHp, maxHp: res.hostMaxHp },
    steel: res.steel,
    alignment: res.alignment,
    bladeTint: res.bladeTint,
  };
}

/**
 * Advances a cleared floor into `floor + 1`, resetting per-floor whisper availability
 * and triggering deterministic Guard Forge events at Floors 4 & 7 (ENG-G1).
 */
export function advanceToNextFloor(
  state: FloorRunState,
  content: FloorRunContent,
): { state: FloorRunState; guardForge: GuardForgeResult } {
  if (state.phase !== 'clear' || !state.host) {
    throw new Error(`Cannot advance floor while in phase "${state.phase}".`);
  }
  const nextFloor = state.floor + 1;
  const guardForge = resolveGuardForge({
    floor: nextFloor,
    alignment: state.alignment,
    currentGuard: state.guardId,
    entriesById: content.entriesById,
  });

  const nextState: FloorRunState = {
    ...state,
    floor: nextFloor,
    currentRoomIndex: 1,
    phase: 'floor_map',
    guardId: guardForge.nextGuard,
    suspicion: advanceFloorSuspicion(state.suspicion),
    rooms: buildRoomNodes(state.totalRooms, state.crossroadsRoomIndex),
    offeredRunes: [],
    offeredRewards: [],
    fight: null,
  };
  return { state: nextState, guardForge };
}

export function getFloorRunSummary(state: FloorRunState): {
  phase: FloorRunPhase;
  floor: number;
  roomsCleared: number;
  diceCount: number;
  maxDieFaces: number;
  steel: number;
  hostHp: number;
  hostLevel: number;
  deathNotches: number;
  ghostTraitCount: number;
  suspicion: number;
  alignment: number;
  bladeTint: BladeTint;
  guardId: GuardId;
  edgeRuneId: EdgeRuneId | null;
} {
  const maxDieFaces = state.dice.reduce((m, d) => Math.max(m, Math.round(toNumber(d.faces))), 0);
  return {
    phase: state.phase,
    floor: state.floor,
    roomsCleared: state.rooms.filter((r) => r.cleared).length,
    diceCount: state.dice.length,
    maxDieFaces,
    steel: state.steel,
    hostHp: state.host ? state.host.hp : 0,
    hostLevel: state.host ? state.host.level : 0,
    deathNotches: state.deathNotches,
    ghostTraitCount: state.ghostTraits.length,
    suspicion: state.suspicion.suspicion,
    alignment: state.alignment,
    bladeTint: state.bladeTint,
    guardId: state.guardId,
    edgeRuneId: state.edgeRuneId,
  };
}

// Keep BIG_ZERO referenced cleanly if needed by callers
export { BIG_ZERO };
