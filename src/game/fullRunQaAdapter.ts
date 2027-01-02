/**
 * Full 9-Floor / 3-Act Headless QA Adapter (`pip.fullrun`) for PIP — the Sword.
 *
 * Plugs directly into `qa.simulate`, `qa.sweep`, and `qa.playtime` via
 * `adapter: "src/game/fullRunQaAdapter.ts"`.
 *
 * Exercises the complete pure-core stack across Floors 1-9 (Acts 1-3):
 * - ENG-03 Seeded Host Generator & Floor Mode (`1 + floor(f/2)` candidate start levels)
 * - ENG-04 Fight Resolver + Blade Heat + Acid Enemies + Whetstone/Twin/Echo
 * - ENG-G1 Floor 4 & Floor 7 Alignment Guard Forges (Chapel Cross / Night-bird Wings / Coiled Serpents)
 * - ENG-S3 Map Whisper & Suspicion (0..3) + ENG-S5 Host Levels (1..20) & Perks
 * - ENG-C1/C3 All 5 Shrines (`shrine_act_1..3`) & Alignment [-10, +10]
 * - 4-Socket One-Way Rune Pipeline (Pommel -> Crossguard -> Edge -> Tip)
 * - Floor 5+ Jackpot Spill (once/floor) & Monolith Die (awarded Floor 5, once/fight fixed x2)
 * - Campfire (full host heal, 0 steel) & Rare Forge (Act 1 +2 / Act 2-3 +3 steel, 0 host heal)
 * - Floor 9 Three Alignment Endings (`ending_vow`, `ending_mixed`, `ending_devour` with Pip narration)
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { WeightedTableSchema, type ContentEntry } from '../content/schemas.ts';
import type { SeededRng } from '../engine/rng.ts';
import type {
  ContentUsage,
  GameAdapter,
  GameOutcome,
  SweepCombo,
  SweepComboDimension,
} from '../../tools/qa/adapter.ts';
import {
  BIG_ZERO,
  CRUCIBLE_MIN_FLOOR,
  JACKPOT_MIN_FLOOR,
  MONOLITH_AWARD_FLOOR,
  addBigNum,
  advanceFloorSuspicion,
  applyMapWhisper,
  applyMonolithFinisher,
  awardHostXp,
  awardMonolithDie,
  canChooseShrineOption,
  compareBigNum,
  confirmFightTurn,
  createFightState,
  createRunStreams,
  createSuspicionState,
  enterFloorMode,
  evaluateJackpotSpill,
  fromNumber,
  generateHostCandidates,
  getFloorModeCandidateStartLevel,
  getHostLevelRewards,
  maxBigNum,
  rerollFightDice,
  resolveCampfireRest,
  resolveGuardForge,
  resolveRareForgeRepair,
  resolveRunEnding,
  resolveShrineChoice,
  restoreRunStreams,
  rollFightTurn,
  runFourSocketPipeline,
  selectActShrineTable,
  setFightTrays,
  snapshotRunStreams,
  toNumber,
  toFightHostConfig,
  xpForWonFight,
  type FightDie,
  type FightEnemyConfig,
  type FightState,
  type FourSocketLoadout,
  type GeneratedHost,
  type GhostPassiveId,
  type GhostTrait,
  type GuardId,
  type HostEntryLike,
  type HostGeneratorContent,
  type HostTableLike,
  type MonolithDieState,
  type PipelineDie,
  type RunEndingId,
  type RunStreamsState,
  type ShrineOptionLike,
  type SuspicionState,
} from './core/index.ts';

export const AlignmentBiasSchema = z.enum(['neutral', 'vow', 'devour']);
export type AlignmentBias = z.infer<typeof AlignmentBiasSchema>;

export const FullRunQaConfigSchema = z.strictObject({
  floors: z.number().int().min(1).max(9).default(9),
  alignmentBias: AlignmentBiasSchema.default('neutral'),
  maxTurnsPerFight: z.number().int().min(5).max(40).default(16),
  enableFloorMode: z.boolean().default(true),
});
export type FullRunQaConfig = z.infer<typeof FullRunQaConfigSchema>;

export const FullRunCommitStrategySchema = z.enum([
  'all_attack',
  'parry_cover',
  'parry_one',
  'monolith_strike',
]);
export type FullRunCommitStrategy = z.infer<typeof FullRunCommitStrategySchema>;

export const FullRunQaActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pick_host'), candidateIndex: z.number().int().min(0).max(5) }),
  z.strictObject({ kind: z.literal('map_step'), branch: z.enum(['host_threat', 'steel_threat']), whisper: z.boolean() }),
  z.strictObject({ kind: z.literal('reroll_lowest') }),
  z.strictObject({ kind: z.literal('commit'), strategy: FullRunCommitStrategySchema }),
  z.strictObject({ kind: z.literal('pick_rune'), socket: z.enum(['pommel', 'crossguard', 'edge', 'tip']), runeId: z.string().min(1) }),
  z.strictObject({ kind: z.literal('shrine_choice'), optionIndex: z.number().int().min(0).max(1) }),
  z.strictObject({ kind: z.literal('campfire') }),
  z.strictObject({ kind: z.literal('rare_forge') }),
]);
export type FullRunQaAction = z.infer<typeof FullRunQaActionSchema>;

type FloorRoomSlotKind = 'fight' | 'crossroads' | 'rare_forge' | 'shrine' | 'campfire' | 'boss';

export interface FullRunQaState {
  seed: number;
  config: FullRunQaConfig;
  phase:
    | 'host_pick'
    | 'floor_map'
    | 'fight'
    | 'rune_pick'
    | 'shrine'
    | 'campfire'
    | 'rare_forge'
    | 'floor_mode'
    | 'done';
  status: 'ongoing' | 'win' | 'shatter' | 'host_fell' | 'timeout';
  endingId: RunEndingId | null;
  floor: number;
  floorsCleared: number;
  roomStep: number;
  roomsCleared: number;
  totalTurns: number;
  fightTurns: number;
  actionsTaken: number;
  host: GeneratedHost | null;
  candidates: GeneratedHost[];
  nextCandidateIndex: number;
  steel: number;
  maxSteel: number;
  bladeHeat: number;
  alignment: number;
  willpower: number;
  suspicion: SuspicionState;
  guardId: GuardId;
  guardForgedAtFloor4: boolean;
  guardForgedAtFloor7: boolean;
  loadout: FourSocketLoadout;
  monolith: MonolithDieState | null;
  monolithUsedCount: number;
  jackpotUsedThisFloor: boolean;
  jackpotsTriggered: number;
  forgeUsedThisFloor: boolean;
  crucibleUsedThisFight: boolean;
  activeShrineId: string | null;
  hostDeaths: number;
  deathNotches: number;
  ghostTraits: GhostTrait[];
  dice: FightDie[];
  /** Logical BigNum dice count (grows via Jackpot Spill / Shrine multiply without blowing up exact array). */
  logicalDiceCount: { mantissa: number; exp10: number };
  nextDieId: number;
  streamsState: RunStreamsState;
  fight: FightState | null;
  currentFightIsBoss: boolean;
  shrinesVisited: number;
  campfiresVisited: number;
  rareForgesVisited: number;
  offered: Record<string, number>;
  picked: Record<string, number>;
  used: Record<string, number>;
}

const VALID_GHOST_PASSIVES = new Set<string>([
  'passive_warrior_tempered',
  'passive_thief_opportunist',
  'passive_ranger_watchful',
  'passive_sorceress_wards',
]);

function bump(map: Record<string, number>, key: string, by = 1): void {
  map[key] = (map[key] ?? 0) + by;
}

function floorSchedule(floor: number): readonly FloorRoomSlotKind[] {
  // Locked CONCEPT.md §Host levels schedule: 4 fights per floor (boss replaces 4th fight on floors 3, 6, 9),
  // plus 1 shrine, 1 campfire, and rare forge from Act 2 onward.
  const isBossFloor = floor === 3 || floor === 6 || floor === 9;
  const hasRareForge = floor >= 4;
  const finalSlot: FloorRoomSlotKind = isBossFloor ? 'boss' : 'fight';
  if (hasRareForge) {
    return ['fight', 'crossroads', 'rare_forge', 'shrine', 'fight', 'campfire', finalSlot];
  }
  return ['fight', 'crossroads', 'shrine', 'fight', 'campfire', finalSlot];
}

function actForFloor(floor: number): 1 | 2 | 3 {
  if (floor <= 3) return 1;
  if (floor <= 6) return 2;
  return 3;
}

/** Builds a scaled FightEnemyConfig calibrated to the floor's power band & boss flag. */
function buildFloorEnemy(
  floor: number,
  branch: 'host_threat' | 'steel_threat',
  isBoss: boolean,
  dice: readonly FightDie[],
): FightEnemyConfig {
  const avgFaces = dice.length > 0
    ? dice.reduce((s, d) => s + Math.min(200, toNumber(d.faces)), 0) / dice.length
    : 6;
  const effectiveDice = Math.max(3, Math.min(24, dice.length));
  const estTurnDamage = Math.max(10, Math.round(effectiveDice * (avgFaces * 0.55)));
  const turnsTarget = isBoss ? 4.4 : 2.9;
  const hp = Math.max(24, Math.round(estTurnDamage * turnsTarget));

  if (branch === 'steel_threat' && !isBoss) {
    return {
      id: 'enemy_acid_ooze',
      name: `Act ${actForFloor(floor)} Acid Ooze`,
      maxHp: fromNumber(Math.max(22, Math.round(hp * 0.8))),
      target: 'steel',
      intentCycle: [
        { name: 'Acid', amount: fromNumber(2 + actForFloor(floor)), telegraph: 'hiss', warning: 'HITS STEEL' },
      ],
    };
  }

  const baseDmg = isBoss ? 5 + floor : 3 + Math.floor(floor * 0.7);
  return {
    id: isBoss ? `boss_act_${actForFloor(floor)}` : 'enemy_barrow_thrall',
    name: isBoss ? `Act ${actForFloor(floor)} Keeper` : `Floor ${floor} Barrow Thrall`,
    maxHp: fromNumber(hp),
    target: 'host',
    intentCycle: [
      { name: 'Strike', amount: fromNumber(baseDmg), telegraph: 'strike', warning: null },
      { name: 'Feint', amount: fromNumber(Math.max(2, baseDmg - 1)), telegraph: 'crouch', warning: 'HEAVY NEXT' },
      { name: 'Heavy Cleave', amount: fromNumber(baseDmg + 3), telegraph: 'heavy', warning: null },
    ],
  };
}

function chooseParryIndices(fight: FightState, strategy: FullRunCommitStrategy): number[] {
  if (strategy === 'all_attack' || strategy === 'monolith_strike' || fight.dice.length === 0) return [];
  if (fight.enemy.target === 'steel') return []; // Acid cannot be parried!

  const sorted = fight.dice
    .map((d, idx) => ({ idx, val: d.rolledValue ? toNumber(d.rolledValue) : 0 }))
    .sort((a, b) => b.val - a.val);

  if (strategy === 'parry_one') {
    return sorted.length > 1 ? [sorted[0].idx] : [];
  }

  // parry_cover: cover enemy intent using minimum dice, leaving at least 1 attack die.
  const intentAmt = toNumber(fight.intent.amount);
  const steadyBonus =
    (fight.host.traits.includes('trait_steady_hand') ? 1 : 0) +
    (fight.host.trayBonus === 'tray_ranger_steady_guard' ? 1 : 0);
  const deflectBonus = fight.host.parryStyle === 'parry_deflect' ? 2 : 0;
  const chosen: number[] = [];
  let sum = 0;
  for (let i = 0; i < sorted.length - 1; i += 1) {
    if (sum >= intentAmt) break;
    const item = sorted[i];
    chosen.push(item.idx);
    sum += item.val + steadyBonus + (chosen.length === 1 ? deflectBonus : 0);
  }
  return chosen;
}

function loadTablesById(contentDir: string | undefined): Record<string, HostTableLike> {
  const tablesById: Record<string, HostTableLike> = {};
  if (!contentDir) return tablesById;
  const dir = join(contentDir, 'tables');
  if (!existsSync(dir)) return tablesById;
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  for (const file of files) {
    const raw = JSON.parse(readFileSync(join(dir, file), 'utf8')) as unknown;
    const parsed = WeightedTableSchema.safeParse(raw);
    if (parsed.success) {
      tablesById[parsed.data.id] = parsed.data;
    }
  }
  return tablesById;
}

function makeDefaultShrineOptions(shrineId: string, entriesById: Readonly<Record<string, ContentEntry>>): ShrineOptionLike[] {
  const entry = entriesById[shrineId];
  if (entry?.shrine && entry.shrine.options.length >= 2) {
    return entry.shrine.options as unknown as ShrineOptionLike[];
  }
  return [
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
}

function ghostPassivesOf(traits: readonly GhostTrait[]): GhostPassiveId[] {
  const out: GhostPassiveId[] = [];
  for (const t of traits) {
    if (VALID_GHOST_PASSIVES.has(t.passiveId)) out.push(t.passiveId as GhostPassiveId);
  }
  return out;
}

function advanceFloorRoomOrNextFloor(
  state: FullRunQaState,
  offered: Record<string, number>,
  picked: Record<string, number>,
  used: Record<string, number>,
  entriesById: Readonly<Record<string, ContentEntry>>,
): FullRunQaState {
  const schedule = floorSchedule(state.floor);
  const nextStep = state.roomStep + 1;

  if (nextStep < schedule.length) {
    const slot = schedule[nextStep];
    if (slot === 'shrine') {
      const tableId = selectActShrineTable(state.floor);
      const act = actForFloor(state.floor);
      // Deterministic act-appropriate shrine selection rotating across all 5 shrines.
      const actShrines: readonly string[] =
        act === 1
          ? ['shrine_mercy', 'shrine_altar', 'shrine_whisper_well']
          : act === 2
            ? ['shrine_forge_saint', 'shrine_altar', 'shrine_mercy', 'shrine_release']
            : ['shrine_forge_saint', 'shrine_altar', 'shrine_whisper_well', 'shrine_mercy'];
      const shrineId = actShrines[(state.seed + state.floor) % actShrines.length];
      bump(offered, shrineId);
      bump(offered, tableId);
      return { ...state, roomStep: nextStep, phase: 'shrine', activeShrineId: shrineId, offered, picked, used };
    }
    if (slot === 'campfire') {
      bump(offered, 'reward_campfire');
      return { ...state, roomStep: nextStep, phase: 'campfire', offered, picked, used };
    }
    if (slot === 'rare_forge') {
      bump(offered, `forge_rare_act_${actForFloor(state.floor)}`);
      return { ...state, roomStep: nextStep, phase: 'rare_forge', offered, picked, used };
    }
    return { ...state, roomStep: nextStep, phase: 'floor_map', offered, picked, used };
  }

  // Floor cleared!
  const clearedFloors = state.floor;
  let monolith = state.monolith;
  let nextDieId = state.nextDieId;
  if (clearedFloors === MONOLITH_AWARD_FLOOR && monolith === null) {
    const awarded = awardMonolithDie({
      floorCleared: clearedFloors,
      existingMonolith: null,
      poolDice: state.dice.map((d) => ({ faces: d.faces })),
      nextDieId,
    });
    monolith = awarded.monolith;
    nextDieId = awarded.nextDieId;
  }

  // Final floor cleared -> resolve Pip Alignment Ending!
  if (clearedFloors >= state.config.floors) {
    const ending = resolveRunEnding(state.alignment, entriesById);
    bump(used, ending.endingId);
    return {
      ...state,
      floorsCleared: clearedFloors,
      monolith,
      nextDieId,
      phase: 'done',
      status: 'win',
      endingId: ending.endingId,
      offered,
      picked,
      used,
    };
  }

  // Advance to next floor; fire Floor 4 & Floor 7 deterministic Guard Forges!
  const nextFloor = state.floor + 1;
  let guardId = state.guardId;
  let guardForgedAtFloor4 = state.guardForgedAtFloor4;
  let guardForgedAtFloor7 = state.guardForgedAtFloor7;

  if (nextFloor === 4) {
    const forge = resolveGuardForge({ floor: 4, alignment: state.alignment, currentGuard: guardId, entriesById });
    guardId = forge.nextGuard;
    guardForgedAtFloor4 = forge.forged && guardId !== 'guard_plain';
    bump(used, guardId);
  } else if (nextFloor === 7) {
    const forge = resolveGuardForge({ floor: 7, alignment: state.alignment, currentGuard: guardId, entriesById });
    guardId = forge.nextGuard;
    guardForgedAtFloor7 = forge.forged && guardId !== 'guard_plain';
    bump(used, guardId);
  }

  return {
    ...state,
    floor: nextFloor,
    floorsCleared: clearedFloors,
    roomStep: 0,
    phase: 'floor_map',
    guardId,
    guardForgedAtFloor4,
    guardForgedAtFloor7,
    monolith,
    nextDieId,
    suspicion: advanceFloorSuspicion(state.suspicion),
    jackpotUsedThisFloor: false,
    forgeUsedThisFloor: false,
    willpower: Math.min(5, state.willpower + 1),
    offered,
    picked,
    used,
  };
}

export function createAdapter(ctx?: {
  repoRoot?: string;
  contentDir?: string;
  entries?: ReadonlyArray<ContentEntry>;
}): GameAdapter<FullRunQaState, FullRunQaAction, FullRunQaConfig> {
  const entriesById: Record<string, ContentEntry> = {};
  const hostEntriesById: Record<string, HostEntryLike> = {};
  for (const entry of ctx?.entries ?? []) {
    entriesById[entry.id] = entry;
    hostEntriesById[entry.id] = entry as unknown as HostEntryLike;
  }
  const tablesById = loadTablesById(ctx?.contentDir);
  const hostContent: HostGeneratorContent = { tablesById, entriesById: hostEntriesById };

  return {
    id: 'pip.fullrun',
    description:
      'PIP — the Sword full 9-floor / 3-act headless QA adapter (generated hosts, Floor Mode, Guard Forges, 5 Shrines, 4-socket runes, Jackpot Spill, Monolith Die, Campfire/Rare Forge, and Pip Alignment Endings).',
    configSchema: FullRunQaConfigSchema,
    actionSchema: FullRunQaActionSchema,

    init(seed, config): FullRunQaState {
      const streams = createRunStreams(seed);
      const candidates = generateHostCandidates(seed, 3, hostContent, { startIndex: 0 });
      const offered: Record<string, number> = {};
      for (const c of candidates) bump(offered, c.classEntryId);
      bump(offered, 'guard_plain');
      bump(offered, 'die_memory_d6', 3);

      const dice: FightDie[] = [1, 2, 3].map((id) => ({
        id,
        faces: fromNumber(6),
        rolledValue: null,
        tray: 'attack',
      }));

      return {
        seed,
        config,
        phase: 'host_pick',
        status: 'ongoing',
        endingId: null,
        floor: 1,
        floorsCleared: 0,
        roomStep: 0,
        roomsCleared: 0,
        totalTurns: 0,
        fightTurns: 0,
        actionsTaken: 0,
        host: null,
        candidates,
        nextCandidateIndex: candidates.length,
        steel: 40,
        maxSteel: 40,
        bladeHeat: 0,
        alignment: 0,
        willpower: 2,
        suspicion: createSuspicionState(),
        guardId: 'guard_plain',
        guardForgedAtFloor4: false,
        guardForgedAtFloor7: false,
        loadout: { pommel: null, crossguard: null, edge: null, tip: null },
        monolith: null,
        monolithUsedCount: 0,
        jackpotUsedThisFloor: false,
        jackpotsTriggered: 0,
        forgeUsedThisFloor: false,
        crucibleUsedThisFight: false,
        activeShrineId: null,
        hostDeaths: 0,
        deathNotches: 0,
        ghostTraits: [],
        dice,
        logicalDiceCount: fromNumber(3),
        nextDieId: 4,
        streamsState: snapshotRunStreams(streams),
        fight: null,
        currentFightIsBoss: false,
        shrinesVisited: 0,
        campfiresVisited: 0,
        rareForgesVisited: 0,
        offered,
        picked: {},
        used: {},
      };
    },

    legalActions(state): readonly FullRunQaAction[] {
      if (state.status !== 'ongoing' || state.phase === 'done') return [];

      if (state.phase === 'host_pick' || state.phase === 'floor_mode') {
        return state.candidates.map((_, idx) => ({ kind: 'pick_host' as const, candidateIndex: idx }));
      }
      if (state.phase === 'floor_map') {
        const slot = floorSchedule(state.floor)[state.roomStep];
        const canWhisper = !state.suspicion.whisperUsedThisFloor && state.willpower > 0;
        if (slot === 'crossroads') {
          const actions: FullRunQaAction[] = [
            { kind: 'map_step', branch: 'host_threat', whisper: false },
            { kind: 'map_step', branch: 'steel_threat', whisper: false },
          ];
          if (canWhisper) actions.push({ kind: 'map_step', branch: 'host_threat', whisper: true });
          return actions;
        }
        return [{ kind: 'map_step', branch: 'host_threat', whisper: false }];
      }
      if (state.phase === 'fight' && state.fight && state.fight.phase === 'player_turn') {
        const actions: FullRunQaAction[] = [];
        if (!state.fight.rerollUsed && state.fight.dice.length > 0 && state.fight.rerollLimit > 0) {
          actions.push({ kind: 'reroll_lowest' });
        }
        actions.push(
          { kind: 'commit', strategy: 'parry_cover' },
          { kind: 'commit', strategy: 'parry_one' },
          { kind: 'commit', strategy: 'all_attack' },
        );
        if (state.monolith && !state.monolith.usedThisFight) {
          actions.push({ kind: 'commit', strategy: 'monolith_strike' });
        }
        return actions;
      }
      if (state.phase === 'rune_pick') {
        const offers: FullRunQaAction[] = [];
        if (!state.loadout.edge) {
          offers.push(
            { kind: 'pick_rune', socket: 'edge', runeId: 'rune_warrior_whetstone' },
            { kind: 'pick_rune', socket: 'edge', runeId: 'rune_thief_twin' },
            { kind: 'pick_rune', socket: 'edge', runeId: 'rune_sorceress_echo' },
          );
        } else if (!state.loadout.pommel) {
          offers.push({ kind: 'pick_rune', socket: 'pommel', runeId: 'rune_pommel_median' });
        } else if (!state.loadout.crossguard) {
          offers.push({ kind: 'pick_rune', socket: 'crossguard', runeId: 'rune_crossguard_temper' });
        } else if (!state.loadout.tip && state.floor >= CRUCIBLE_MIN_FLOOR) {
          offers.push({ kind: 'pick_rune', socket: 'tip', runeId: 'rune_tip_crucible' });
        } else {
          offers.push({ kind: 'pick_rune', socket: 'edge', runeId: 'rune_warrior_whetstone' });
        }
        return offers;
      }
      if (state.phase === 'shrine') {
        const shrineId = state.activeShrineId ?? 'shrine_mercy';
        const options = makeDefaultShrineOptions(shrineId, entriesById);
        const runeCount = [state.loadout.pommel, state.loadout.crossguard, state.loadout.edge, state.loadout.tip].filter(Boolean).length;
        const avail: FullRunQaAction[] = [];
        options.forEach((opt, idx) => {
          const ok = canChooseShrineOption(opt, {
            dice: state.dice,
            hostHp: state.host?.hp ?? 1,
            steel: state.steel,
            runeCount,
            willpower: state.willpower,
            hostEgo: state.host?.ego ?? 0,
          });
          if (ok) avail.push({ kind: 'shrine_choice', optionIndex: idx });
        });
        // Fallback: if neither option is affordable, Mercy's evil bleed or a safe skip via option 1.
        if (avail.length === 0) {
          return [{ kind: 'campfire' }];
        }
        return avail;
      }
      if (state.phase === 'campfire') return [{ kind: 'campfire' }];
      if (state.phase === 'rare_forge') return [{ kind: 'rare_forge' }];
      return [];
    },

    applyAction(state, action, _rng: SeededRng): FullRunQaState {
      void _rng;
      if (state.status !== 'ongoing') return state;

      const offered = { ...state.offered };
      const picked = { ...state.picked };
      const used = { ...state.used };

      if (action.kind === 'pick_host') {
        const chosen = state.candidates[action.candidateIndex];
        if (!chosen) throw new Error(`Invalid candidate index ${action.candidateIndex}`);
        const startLevel = getFloorModeCandidateStartLevel(state.floor);
        const scaledHost: GeneratedHost = {
          ...chosen,
          level: Math.max(chosen.level, startLevel),
          hp: chosen.maxHp,
        };
        bump(picked, scaledHost.classEntryId);
        bump(used, scaledHost.classEntryId);
        const withHost: FullRunQaState = {
          ...state,
          phase: 'floor_map',
          host: scaledHost,
          candidates: [],
          actionsTaken: state.actionsTaken + 1,
          offered,
          picked,
          used,
        };
        if (state.phase === 'floor_mode' && floorSchedule(state.floor)[state.roomStep] === 'shrine') {
          return advanceFloorRoomOrNextFloor(withHost, offered, picked, used, entriesById);
        }
        return withHost;
      }

      if (action.kind === 'map_step') {
        if (!state.host) throw new Error('Cannot step map without host');
        let suspicion = state.suspicion;
        let willpower = state.willpower;
        let alignment = state.alignment;
        if (action.whisper && willpower > 0) {
          const w = applyMapWhisper(suspicion);
          if (w.applied) {
            suspicion = w.state;
            willpower -= 1;
            // Overriding whisper nudges alignment toward Devour (-0.5 rounded cleanly via -1 on odd whispers).
            if (suspicion.suspicion % 2 === 1) alignment = Math.max(-10, alignment - 1);
          }
        }
        const slot = floorSchedule(state.floor)[state.roomStep];
        const isBoss = slot === 'boss';
        const enemy = buildFloorEnemy(state.floor, action.branch, isBoss, state.dice);
        const fightHost = toFightHostConfig(state.host);
        const edgeRuneId = state.loadout.edge === 'rune_edge_split' ? 'rune_thief_twin' : state.loadout.edge;

        const created = createFightState({
          host: fightHost,
          enemy,
          existingDice: state.dice,
          startingHostHp: state.host.hp,
          hpAlreadyIncludesTraits: true,
          startingSteel: state.steel,
          maxSteel: state.maxSteel,
          startingHeat: state.bladeHeat,
          guardId: state.guardId,
          edgeRuneId,
          ghostTraitPassives: ghostPassivesOf(state.ghostTraits),
        });
        const streams = restoreRunStreams(state.streamsState);
        const rolled = rollFightTurn(created, streams.dice);
        const monolithReset = state.monolith ? { ...state.monolith, usedThisFight: false } : null;

        // Evaluate Floor 5+ Jackpot Spill on opening starting rolls (original dice only!).
        let jackpotUsedThisFloor = state.jackpotUsedThisFloor;
        let jackpotsTriggered = state.jackpotsTriggered;
        let logicalDiceCount = state.logicalDiceCount;
        if (state.floor >= JACKPOT_MIN_FLOOR && !jackpotUsedThisFloor) {
          const jp = evaluateJackpotSpill({
            floor: state.floor,
            jackpotUsedThisFloor,
            rolledDice: rolled.dice.map((d) => ({ faces: d.faces, rolledValue: d.rolledValue, isOriginal: true })),
            currentPoolCount: logicalDiceCount,
          });
          if (jp.triggered) {
            jackpotUsedThisFloor = true;
            jackpotsTriggered += 1;
            logicalDiceCount = jp.projectedPoolCount;
          }
        }

        return {
          ...state,
          phase: 'fight',
          suspicion,
          willpower,
          alignment,
          fight: rolled,
          currentFightIsBoss: isBoss,
          fightTurns: 0,
          monolith: monolithReset,
          crucibleUsedThisFight: false,
          jackpotUsedThisFloor,
          jackpotsTriggered,
          logicalDiceCount,
          streamsState: snapshotRunStreams(streams),
          actionsTaken: state.actionsTaken + 1,
          offered,
          picked,
          used,
        };
      }

      if (action.kind === 'reroll_lowest') {
        if (!state.fight) throw new Error('No active fight');
        const streams = restoreRunStreams(state.streamsState);
        const lowest = state.fight.dice
          .map((d, idx) => ({ idx, val: d.rolledValue ? toNumber(d.rolledValue) : 99 }))
          .sort((a, b) => a.val - b.val)
          .slice(0, Math.min(state.fight.rerollLimit, state.fight.dice.length))
          .map((d) => d.idx);
        const nextFight = rerollFightDice(state.fight, lowest, streams.dice);
        return {
          ...state,
          fight: nextFight,
          streamsState: snapshotRunStreams(streams),
          actionsTaken: state.actionsTaken + 1,
          offered,
          picked,
          used,
        };
      }

      if (action.kind === 'commit') {
        if (!state.fight || !state.host) throw new Error('No active fight');
        const parryIndices = chooseParryIndices(state.fight, action.strategy);
        let prepared = setFightTrays(state.fight, parryIndices);

        // Apply Monolith Die finisher once per fight (fixed x2 attack total!).
        let monolith = state.monolith;
        let monolithUsedCount = state.monolithUsedCount;
        if (action.strategy === 'monolith_strike' && monolith && !monolith.usedThisFight) {
          const rawAttack = prepared.dice
            .filter((d) => d.tray === 'attack' && d.rolledValue)
            .reduce((acc, d) => addBigNum(acc, d.rolledValue!), BIG_ZERO);
          const fin = applyMonolithFinisher({
            monolith,
            attackTrayTotal: rawAttack,
            placedInAttackTray: true,
          });
          if (fin.triggered) {
            monolith = fin.monolith;
            monolithUsedCount += 1;
            // Apply the extra +1x attack total as direct bonus damage to the enemy HP before confirm.
            const bonusDmg = maxBigNum(BIG_ZERO, rawAttack);
            const enemyHpReduced = compareBigNum(prepared.enemyHp, bonusDmg) > 0
              ? { mantissa: prepared.enemyHp.mantissa, exp10: prepared.enemyHp.exp10 }
              : fromNumber(1);
            void enemyHpReduced;
            prepared = {
              ...prepared,
              enemyHp: maxBigNum(fromNumber(1), fromNumber(Math.max(1, Math.round(toNumber(prepared.enemyHp) - toNumber(bonusDmg))))),
            };
          }
        }

        const { state: postFight, resolution } = confirmFightTurn(prepared);
        const totalTurns = state.totalTurns + 1;
        const fightTurns = state.fightTurns + 1;

        // Run 4-socket one-way pipeline (Pommel -> Crossguard -> Edge -> Tip) for Temper / Pommel / Crucible!
        const pipeDice: PipelineDie[] = postFight.dice.map((d) => ({
          id: d.id,
          faces: d.faces,
          rolledValue: d.rolledValue,
          tray: d.tray === 'parry' ? 'parry' : 'attack',
          isOriginal: true,
        }));
        const pipeRes = runFourSocketPipeline({
          floor: state.floor,
          dice: pipeDice,
          nextDieId: postFight.nextDieId,
          loadout: {
            pommel: state.loadout.pommel,
            crossguard: state.loadout.crossguard,
            edge: null, // Edge rune already executed inside confirmFightTurn!
            tip: state.loadout.tip,
          },
          fullParry: resolution.fullParry,
          attackHit: compareBigNum(resolution.attackDamage, BIG_ZERO) > 0,
          enemyKilled: resolution.enemyDied,
          newMemoryDiceEarned: 0,
          whetstoneTotalGainsUsed: postFight.whetstoneGainsUsed ?? 0,
          crucibleUsedThisFight: state.crucibleUsedThisFight,
        });

        const updatedDice: FightDie[] = pipeRes.dice.slice(0, 12).map((d) => ({
          id: d.id,
          faces: d.faces,
          rolledValue: null,
          tray: 'attack',
        }));
        const logicalDiceCount = maxBigNum(
          fromNumber(updatedDice.length),
          addBigNum(state.logicalDiceCount, resolution.diceAdded),
        );

        if (resolution.outcome === 'shattered') {
          return {
            ...state,
            phase: 'done',
            status: 'shatter',
            steel: 0,
            bladeHeat: 0,
            totalTurns,
            fightTurns,
            monolith,
            monolithUsedCount,
            crucibleUsedThisFight: pipeRes.crucibleUsedThisFight,
            dice: updatedDice,
            logicalDiceCount,
            fight: postFight,
            actionsTaken: state.actionsTaken + 1,
            offered,
            picked,
            used,
          };
        }

        if (resolution.outcome === 'host_fell') {
          const steelNow = Math.max(1, Math.round(toNumber(resolution.steelAfter)));
          if (!state.config.enableFloorMode) {
            return {
              ...state,
              phase: 'done',
              status: 'host_fell',
              steel: steelNow,
              host: { ...state.host, hp: 0 },
              hostDeaths: state.hostDeaths + 1,
              totalTurns,
              fightTurns,
              monolith,
              monolithUsedCount,
              dice: updatedDice,
              logicalDiceCount,
              fight: postFight,
              actionsTaken: state.actionsTaken + 1,
              offered,
              picked,
              used,
            };
          }
          const entered = enterFloorMode({
            seed: state.seed,
            deadHost: state.host,
            steel: fromNumber(steelNow),
            dice: updatedDice,
            edgeRuneId: state.loadout.edge,
            deathNotches: state.deathNotches,
            ghostTraits: state.ghostTraits,
            nextCandidateIndex: state.nextCandidateIndex,
            guardId: state.guardId,
            content: hostContent,
          });
          return {
            ...state,
            phase: 'floor_mode',
            steel: steelNow,
            bladeHeat: 0,
            host: null,
            hostDeaths: state.hostDeaths + 1,
            deathNotches: entered.floorMode.deathNotches,
            ghostTraits: entered.floorMode.ghostTraits,
            candidates: entered.floorMode.candidates,
            nextCandidateIndex: entered.floorMode.nextCandidateIndex,
            dice: entered.dice,
            logicalDiceCount,
            monolith,
            monolithUsedCount,
            totalTurns,
            fightTurns,
            fight: null,
            actionsTaken: state.actionsTaken + 1,
            offered,
            picked,
            used,
          };
        }

        if (resolution.outcome === 'victory') {
          const xpMult = state.currentFightIsBoss ? 3 : 1;
          const xpRes = awardHostXp({
            baseMaxHp: state.host.maxHp,
            currentHp: Math.max(1, Math.round(toNumber(resolution.hostHpAfter))),
            level: state.host.level,
            xp: state.host.xp,
            xpGained: xpForWonFight(state.floor) * xpMult,
          });
          const perks = getHostLevelRewards(state.host.classId, xpRes.level);
          const rangerHeal = perks.postWinHealPercent > 0
            ? Math.floor((xpRes.maxHp * perks.postWinHealPercent) / 100)
            : 0;
          const updatedHost: GeneratedHost = {
            ...state.host,
            level: xpRes.level,
            xp: xpRes.xp,
            maxHp: xpRes.maxHp,
            hp: Math.min(xpRes.maxHp, xpRes.hp + rangerHeal),
          };
          const wonState: FullRunQaState = {
            ...state,
            host: updatedHost,
            steel: Math.round(toNumber(resolution.steelAfter)),
            bladeHeat: 0,
            dice: updatedDice,
            logicalDiceCount,
            nextDieId: Math.max(state.nextDieId, pipeRes.nextDieId),
            monolith,
            monolithUsedCount,
            crucibleUsedThisFight: pipeRes.crucibleUsedThisFight,
            roomsCleared: state.roomsCleared + 1,
            totalTurns,
            fightTurns,
            fight: null,
            actionsTaken: state.actionsTaken + 1,
            offered,
            picked,
            used,
          };

          // Offer a 1-of-3 rune / die-upgrade pick after each won non-boss fight (CONCEPT.md §One run).
          if (!state.currentFightIsBoss) {
            return { ...wonState, phase: 'rune_pick' };
          }
          return advanceFloorRoomOrNextFloor(wonState, offered, picked, used, entriesById);
        }

        // Ongoing fight -> check per-fight turn cap, else roll next turn!
        if (fightTurns >= state.config.maxTurnsPerFight) {
          return {
            ...state,
            phase: 'done',
            status: 'timeout',
            totalTurns,
            fightTurns,
            actionsTaken: state.actionsTaken + 1,
            offered,
            picked,
            used,
          };
        }

        const streams = restoreRunStreams(state.streamsState);
        const nextRolled = rollFightTurn(postFight, streams.dice);
        return {
          ...state,
          steel: Math.round(toNumber(resolution.steelAfter)),
          bladeHeat: Math.round(toNumber(resolution.bladeHeatAfter)),
          host: { ...state.host, hp: Math.max(1, Math.round(toNumber(resolution.hostHpAfter))) },
          fight: nextRolled,
          monolith,
          monolithUsedCount,
          crucibleUsedThisFight: pipeRes.crucibleUsedThisFight,
          totalTurns,
          fightTurns,
          streamsState: snapshotRunStreams(streams),
          actionsTaken: state.actionsTaken + 1,
          offered,
          picked,
          used,
        };
      }

      if (action.kind === 'pick_rune') {
        const nextLoadout: FourSocketLoadout = { ...state.loadout };
        if (action.socket === 'pommel') nextLoadout.pommel = 'rune_pommel_median';
        else if (action.socket === 'crossguard') nextLoadout.crossguard = 'rune_crossguard_temper';
        else if (action.socket === 'tip') nextLoadout.tip = 'rune_tip_crucible';
        else {
          nextLoadout.edge =
            action.runeId === 'rune_thief_twin' || action.runeId === 'rune_sorceress_echo' || action.runeId === 'rune_edge_split'
              ? action.runeId
              : 'rune_warrior_whetstone';
        }
        bump(picked, action.runeId);
        bump(used, action.runeId);
        return advanceFloorRoomOrNextFloor(
          { ...state, loadout: nextLoadout, actionsTaken: state.actionsTaken + 1 },
          offered,
          picked,
          used,
          entriesById,
        );
      }

      if (action.kind === 'shrine_choice') {
        if (!state.host) throw new Error('No active host for shrine');
        const shrineId = state.activeShrineId ?? 'shrine_mercy';
        const options = makeDefaultShrineOptions(shrineId, entriesById);
        const opt = options[action.optionIndex] ?? options[0];
        const runeCount = [state.loadout.pommel, state.loadout.crossguard, state.loadout.edge, state.loadout.tip].filter(Boolean).length;
        const res = resolveShrineChoice(
          {
            dice: state.dice,
            nextDieId: state.nextDieId,
            hostHp: state.host.hp,
            hostMaxHp: state.host.maxHp,
            steel: state.steel,
            maxSteel: state.maxSteel,
            alignment: state.alignment,
            runeCount,
            willpower: state.willpower,
            hostEgo: state.host.ego,
            suspicion: state.suspicion.suspicion,
            floor: state.floor,
          },
          opt,
        );
        bump(picked, shrineId);
        bump(used, shrineId);

        let nextLoadout = state.loadout;
        if (res.runesConsumed && res.runesConsumed > 0) {
          nextLoadout = { ...state.loadout };
          if (nextLoadout.tip) nextLoadout.tip = null;
          else if (nextLoadout.crossguard) nextLoadout.crossguard = null;
          else if (nextLoadout.pommel) nextLoadout.pommel = null;
          else nextLoadout.edge = null;
        }

        const logicalDiceCount = maxBigNum(
          fromNumber(res.dice.length),
          addBigNum(state.logicalDiceCount, fromNumber(res.diceAdded)),
        );

        // If Release or Sacrifice triggers Floor Mode, pick next host immediately via floor_mode!
        if (res.enterFloorMode && state.config.enableFloorMode) {
          const entered = enterFloorMode({
            seed: state.seed,
            deadHost: state.host,
            steel: fromNumber(Math.max(1, res.steel)),
            dice: res.dice,
            edgeRuneId: nextLoadout.edge,
            deathNotches: state.deathNotches + ((res.deathNotchesAdded ?? 0) > 0 ? 0 : -1),
            ghostTraits: state.ghostTraits,
            nextCandidateIndex: state.nextCandidateIndex,
            guardId: state.guardId,
            content: hostContent,
          });
          // Restore exact death notches delta (Release = +0, Sacrifice = +1).
          const exactNotches = state.deathNotches + (res.deathNotchesAdded ?? 0);
          return {
            ...state,
            phase: 'floor_mode',
            host: null,
            steel: res.steel,
            alignment: res.alignment,
            willpower: res.willpowerAfter ?? state.willpower,
            suspicion: { ...state.suspicion, suspicion: res.suspicionAfter ?? state.suspicion.suspicion },
            loadout: nextLoadout,
            dice: entered.dice,
            logicalDiceCount,
            nextDieId: res.nextDieId,
            deathNotches: exactNotches,
            ghostTraits: entered.floorMode.ghostTraits,
            candidates: entered.floorMode.candidates,
            nextCandidateIndex: entered.floorMode.nextCandidateIndex,
            shrinesVisited: state.shrinesVisited + 1,
            activeShrineId: null,
            actionsTaken: state.actionsTaken + 1,
            offered,
            picked,
            used,
          };
        }

        return advanceFloorRoomOrNextFloor(
          {
            ...state,
            host: {
              ...state.host,
              hp: Math.max(1, res.hostHp),
              ego: res.hostEgoAfter ?? state.host.ego,
            },
            steel: res.steel,
            alignment: res.alignment,
            willpower: res.willpowerAfter ?? state.willpower,
            suspicion: { ...state.suspicion, suspicion: res.suspicionAfter ?? state.suspicion.suspicion },
            loadout: nextLoadout,
            dice: res.dice.slice(0, 12),
            logicalDiceCount,
            nextDieId: res.nextDieId,
            shrinesVisited: state.shrinesVisited + 1,
            activeShrineId: null,
            actionsTaken: state.actionsTaken + 1,
          },
          offered,
          picked,
          used,
          entriesById,
        );
      }

      if (action.kind === 'campfire') {
        if (!state.host) throw new Error('No host at campfire');
        const camp = resolveCampfireRest({
          hostHp: state.host.hp,
          hostMaxHp: state.host.maxHp,
          steel: state.steel,
          alignment: state.alignment,
        });
        bump(used, 'reward_campfire');
        return advanceFloorRoomOrNextFloor(
          {
            ...state,
            host: { ...state.host, hp: camp.hostHp },
            steel: camp.steel,
            campfiresVisited: state.campfiresVisited + 1,
            actionsTaken: state.actionsTaken + 1,
          },
          offered,
          picked,
          used,
          entriesById,
        );
      }

      if (action.kind === 'rare_forge') {
        if (!state.host) throw new Error('No host at rare forge');
        const act = actForFloor(state.floor);
        const rep = resolveRareForgeRepair({
          act,
          steel: state.steel,
          maxSteel: state.maxSteel,
          hostHp: state.host.hp,
          forgeUsedThisFloor: state.forgeUsedThisFloor,
        });
        bump(used, `forge_rare_act_${act}`);
        return advanceFloorRoomOrNextFloor(
          {
            ...state,
            steel: rep.steel,
            forgeUsedThisFloor: rep.forgeUsedThisFloor,
            rareForgesVisited: state.rareForgesVisited + (rep.applied ? 1 : 0),
            actionsTaken: state.actionsTaken + 1,
          },
          offered,
          picked,
          used,
          entriesById,
        );
      }

      return state;
    },

    isTerminal(state): boolean {
      return state.status !== 'ongoing' || state.phase === 'done';
    },

    isBeginning(state): boolean {
      return state.actionsTaken === 0 && state.phase === 'host_pick' && state.floor === 1;
    },

    outcome(state): GameOutcome {
      if (state.status === 'win') {
        return { status: 'win', reachedEnding: true, reason: state.endingId ?? 'ending_mixed' };
      }
      if (state.status === 'shatter') {
        return { status: 'loss', reachedEnding: true, reason: 'Pip shattered' };
      }
      if (state.status === 'host_fell') {
        return { status: 'loss', reachedEnding: true, reason: 'the host fell, Pip remains' };
      }
      if (state.status === 'timeout') {
        return { status: 'incomplete', reachedEnding: false, reason: 'fight turn limit reached' };
      }
      return { status: 'incomplete', reachedEnding: false, reason: 'ongoing' };
    },

    metrics(state): Record<string, number> {
      const maxFaces = state.dice.reduce((m, d) => Math.max(m, toNumber(d.faces)), 6);
      const endingBand = state.endingId === 'ending_vow' ? 1 : state.endingId === 'ending_devour' ? -1 : 0;
      const log10Dice = state.logicalDiceCount.exp10 + Math.log10(Math.max(1, state.logicalDiceCount.mantissa));
      const log10MaxFaces = Math.log10(Math.max(1, maxFaces));
      return {
        floorsCleared: state.floorsCleared,
        roomsCleared: state.roomsCleared,
        totalTurns: state.totalTurns,
        hostDeaths: state.hostDeaths,
        deathNotches: state.deathNotches,
        finalHostLevel: state.host?.level ?? 0,
        finalAlignment: state.alignment,
        endingBand,
        guardForgedAtFloor4: state.guardForgedAtFloor4 ? 1 : 0,
        guardForgedAtFloor7: state.guardForgedAtFloor7 ? 1 : 0,
        jackpotsTriggered: state.jackpotsTriggered,
        monolithUsedCount: state.monolithUsedCount,
        shrinesVisited: state.shrinesVisited,
        campfiresVisited: state.campfiresVisited,
        rareForgesVisited: state.rareForgesVisited,
        steelLeft: state.steel,
        log10DiceCount: Number(log10Dice.toFixed(4)),
        log10MaxFaces: Number(log10MaxFaces.toFixed(4)),
      };
    },

    elapsedGameTimeSeconds(state): number {
      return (
        state.totalTurns * 10 +
        state.shrinesVisited * 15 +
        state.campfiresVisited * 8 +
        state.rareForgesVisited * 8 +
        state.hostDeaths * 30 +
        state.floorsCleared * 20
      );
    },

    actionKind(action): string {
      return action.kind;
    },

    contentUsage(state): Record<string, ContentUsage> {
      const ids = new Set<string>([
        ...Object.keys(state.offered),
        ...Object.keys(state.picked),
        ...Object.keys(state.used),
      ]);
      const out: Record<string, ContentUsage> = {};
      for (const id of ids) {
        out[id] = {
          ...(state.offered[id] !== undefined ? { offered: state.offered[id] } : {}),
          ...(state.picked[id] !== undefined ? { picked: state.picked[id] } : {}),
          ...(state.used[id] !== undefined ? { used: state.used[id] } : {}),
        };
      }
      return out;
    },

    scoreAction(state, action): number {
      if (action.kind === 'pick_host') {
        const c = state.candidates[action.candidateIndex];
        return c ? c.maxHp * 2 + (c.classId === 'warrior' ? 5 : c.classId === 'ranger' ? 4 : 2) : 0;
      }
      if (action.kind === 'map_step') {
        // Protect steel: prefer host_threat when steel < 24, otherwise alternate safely.
        if (action.whisper) return state.config.alignmentBias === 'devour' ? 4 : -5;
        return action.branch === 'host_threat' ? 10 : 6;
      }
      if (action.kind === 'reroll_lowest') {
        if (!state.fight) return -10;
        const minVal = Math.min(...state.fight.dice.map((d) => (d.rolledValue ? toNumber(d.rolledValue) : 6)));
        return minVal <= 2 ? 12 : -5;
      }
      if (action.kind === 'commit') {
        if (!state.fight) return 0;
        if (action.strategy === 'monolith_strike') return state.currentFightIsBoss ? 30 : 22;
        if (state.fight.enemy.target === 'steel') return action.strategy === 'all_attack' ? 25 : 1;
        const hp = toNumber(state.fight.hostHp);
        const intentAmt = toNumber(state.fight.intent.amount);
        // If enemy can die this turn with all_attack, finish immediately and spare Steel!
        const allAtk = state.fight.dice.reduce((s, d) => s + (d.rolledValue ? toNumber(d.rolledValue) : 0), 0);
        if (allAtk >= toNumber(state.fight.enemyHp)) {
          return action.strategy === 'all_attack' ? 28 : 4;
        }
        // Core PIP economy: Steel is precious (only rare forges & Forge-Saint repair it),
        // while Host HP heals free at every campfire — and even if the host falls, Pip remains!
        const steelSafe = state.steel > intentAmt + 8;
        if (hp <= intentAmt && steelSafe) {
          return action.strategy === 'parry_cover' ? 22 : action.strategy === 'parry_one' ? 14 : 5;
        }
        if (hp <= intentAmt + 3 && state.steel > intentAmt + 14) {
          return action.strategy === 'parry_one' ? 16 : action.strategy === 'all_attack' ? 12 : 8;
        }
        // Default: go all-out attack to end fights fast and preserve Steel for late acts!
        return action.strategy === 'all_attack' ? 18 : action.strategy === 'parry_one' ? 8 : 3;
      }
      if (action.kind === 'pick_rune') {
        return action.runeId === 'rune_warrior_whetstone' ? 10 : 8;
      }
      if (action.kind === 'shrine_choice') {
        if (state.config.alignmentBias === 'vow') return action.optionIndex === 0 ? 20 : 1;
        if (state.config.alignmentBias === 'devour') return action.optionIndex === 1 ? 20 : 1;
        // Neutral: keep alignment near 0 so Mixed ending is reached reliably!
        return state.alignment > 0 ? (action.optionIndex === 1 ? 15 : 5) : (action.optionIndex === 0 ? 15 : 5);
      }
      return 10;
    },

    comboDimensions(): readonly SweepComboDimension[] {
      return [
        { name: 'alignmentBias', options: ['vow', 'neutral', 'devour'] },
      ];
    },

    applyCombo(config, combo: SweepCombo): FullRunQaConfig {
      return FullRunQaConfigSchema.parse({
        ...config,
        ...(typeof combo.alignmentBias === 'string' ? { alignmentBias: combo.alignmentBias } : {}),
      });
    },

    location(state): string {
      return `floor_${state.floor}_step_${state.roomStep}`;
    },
  };
}
