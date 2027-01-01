/**
 * NEXT-05: Headless, deterministic GameAdapter for PIP — the Sword.
 *
 * Plugs directly into the Phase A QA runner (`npm run tool -- qa.simulate`,
 * `qa.sweep`, `qa.playtime`) via adapter ref `"src/game/qaAdapter.ts"`.
 *
 * Zero DOM, zero state mutation, exact ENG-02 runStreams + ENG-04 fightResolver
 * + ENG-S1/S4/G1 rules driven directly from loaded content entries.
 */
import { z } from 'zod';
import type { ContentEntry } from '../content/schemas.ts';
import type { SeededRng } from '../engine/rng.ts';
import type {
  ContentUsage,
  GameAdapter,
  GameOutcome,
  SweepCombo,
  SweepComboDimension,
} from '../../tools/qa/adapter.ts';
import {
  DEFAULT_BARROW_THRALL_ROOM_1,
  GuardIdSchema,
  HostClassIdSchema,
  confirmFightTurn,
  createFightState,
  createRunStreams,
  fromNumber,
  getAcidOozeConfig,
  getFixedHostByClass,
  getGraveGoblinConfig,
  getStartingDieFaces,
  getTotalPoolCount,
  getWhetstoneConfig,
  rerollFightDice,
  restoreRunStreams,
  rollFightTurn,
  setFightTrays,
  snapshotRunStreams,
  toNumber,
  type ContentEntryLike,
  type FightDie,
  type FightEnemyConfig,
  type FightState,
  type HostClassId,
  type RunStreamsState,
} from './core/index.ts';

export const SliceQaConfigSchema = z.strictObject({
  enemyId: z
    .enum(['enemy_grave_goblin', 'enemy_acid_ooze', 'enemy_barrow_thrall'])
    .default('enemy_grave_goblin'),
  rooms: z.number().int().min(1).max(5).default(1),
  edgeRuneId: z
    .enum(['none', 'rune_warrior_whetstone', 'rune_thief_twin', 'rune_sorceress_echo'])
    .default('none'),
  guardId: GuardIdSchema.default('guard_plain'),
  floorMode: z.boolean().default(false),
  maxTurnsPerRoom: z.number().int().min(5).max(100).default(40),
});
export type SliceQaConfig = z.infer<typeof SliceQaConfigSchema>;

export const CommitStrategySchema = z.enum([
  'all_attack',
  'parry_one',
  'parry_cover',
  'all_parry',
]);
export type CommitStrategy = z.infer<typeof CommitStrategySchema>;

export const SliceQaActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('pick_host'),
    hostClass: HostClassIdSchema,
  }),
  z.strictObject({
    kind: z.literal('reroll_lowest'),
  }),
  z.strictObject({
    kind: z.literal('commit'),
    strategy: CommitStrategySchema,
  }),
]);
export type SliceQaAction = z.infer<typeof SliceQaActionSchema>;

export interface SliceQaState {
  seed: number;
  config: SliceQaConfig;
  phase: 'host_pick' | 'fight' | 'done';
  status: 'ongoing' | 'win' | 'shatter' | 'host_fell' | 'timeout';
  roomIndex: number;
  roomsCleared: number;
  totalTurns: number;
  roomTurns: number;
  actionsTaken: number;
  hostDeaths: number;
  deathNotches: number;
  totalDamageDealt: number;
  totalParryAbsorbed: number;
  fullParries: number;
  bladeHeatPeak: number;
  whetstoneGains: number;
  streamsState: RunStreamsState;
  fight: FightState | null;
  carryDice: FightDie[] | null;
  carrySteel: number;
  carryHeat: number;
  hostClass: HostClassId | null;
  offered: Record<string, number>;
  picked: Record<string, number>;
  used: Record<string, number>;
}

const HOST_CLASSES: readonly HostClassId[] = ['warrior', 'thief', 'sorceress'];
const HOST_ENTRY_BY_CLASS: Readonly<Record<HostClassId, string>> = {
  warrior: 'host_brannoc',
  thief: 'host_sella',
  sorceress: 'host_vesna',
};

function bump(map: Record<string, number>, key: string, by = 1): void {
  map[key] = (map[key] ?? 0) + by;
}

function getBarrowThrallForRoom(
  roomIndex: number,
  entriesById: Readonly<Record<string, ContentEntryLike>>,
): FightEnemyConfig {
  const entry = entriesById['enemy_barrow_thrall'] as
    | (ContentEntryLike & {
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
      })
    | undefined;
  if (entry?.enemy) {
    const roomId = `slice_room_${roomIndex}`;
    const variant = entry.enemy.roomVariants?.find((v) => v.room === roomId);
    const source = variant ?? entry.enemy;
    return {
      id: entry.id,
      name: entry.name ?? DEFAULT_BARROW_THRALL_ROOM_1.name,
      maxHp: fromNumber(source.hp),
      target: entry.enemy.target ?? 'host',
      intentCycle: source.intents.map((i) => ({
        name: i.name,
        amount: fromNumber(i.amount),
        telegraph: i.telegraph ?? i.name.toLowerCase(),
        warning: i.warning ?? null,
      })),
    };
  }
  return DEFAULT_BARROW_THRALL_ROOM_1;
}

function resolveEnemyForRoom(
  enemyId: SliceQaConfig['enemyId'],
  roomIndex: number,
  entriesById: Readonly<Record<string, ContentEntryLike>>,
): FightEnemyConfig {
  if (enemyId === 'enemy_acid_ooze') return getAcidOozeConfig(entriesById);
  if (enemyId === 'enemy_barrow_thrall') return getBarrowThrallForRoom(roomIndex, entriesById);
  return getGraveGoblinConfig(entriesById);
}

function chooseParryIndices(fight: FightState, strategy: CommitStrategy): number[] {
  if (strategy === 'all_attack' || fight.dice.length === 0) return [];
  if (strategy === 'all_parry') return fight.dice.map((_, idx) => idx);

  const sorted = fight.dice
    .map((d, idx) => ({ idx, val: d.rolledValue ? toNumber(d.rolledValue) : 0 }))
    .sort((a, b) => b.val - a.val);

  if (strategy === 'parry_one') {
    return sorted.length > 0 ? [sorted[0].idx] : [];
  }

  // parry_cover: pick minimum highest dice needed to cover the enemy's intent amount.
  const intentAmt = toNumber(fight.intent.amount);
  const steadyBonus = fight.host.traits.includes('trait_steady_hand') ? 1 : 0;
  const chosen: number[] = [];
  let sum = 0;
  for (const item of sorted) {
    if (sum >= intentAmt) break;
    chosen.push(item.idx);
    sum += item.val + steadyBonus;
  }
  return chosen;
}

function startRoomFight(
  hostClass: HostClassId,
  roomIndex: number,
  steel: number,
  heat: number,
  carryDice: FightDie[] | null,
  config: SliceQaConfig,
  streamsState: RunStreamsState,
  entriesById: Readonly<Record<string, ContentEntryLike>>,
): { fight: FightState; nextStreamsState: RunStreamsState } {
  const host = getFixedHostByClass(hostClass, entriesById);
  const enemy = resolveEnemyForRoom(config.enemyId, roomIndex, entriesById);
  const startingDieFaces = getStartingDieFaces(entriesById);
  const whetstone = getWhetstoneConfig(entriesById);

  const created = createFightState({
    host,
    enemy,
    startingDieFaces,
    existingDice: carryDice ?? undefined,
    startingSteel: steel,
    maxSteel: 40,
    startingHeat: heat,
    guardId: config.guardId,
    edgeRuneId: config.edgeRuneId === 'none' ? null : config.edgeRuneId,
    whetstoneFacesPerHit: whetstone.facesPerHit,
    whetstoneGainsLimit: whetstone.maxGainsPerFight,
  });

  const streams = restoreRunStreams(streamsState);
  const rolled = rollFightTurn(created, streams.dice);
  return {
    fight: rolled,
    nextStreamsState: snapshotRunStreams(streams),
  };
}

export function createAdapter(ctx?: {
  repoRoot?: string;
  contentDir?: string;
  entries?: ReadonlyArray<ContentEntry>;
}): GameAdapter<SliceQaState, SliceQaAction, SliceQaConfig> {
  const entriesById: Record<string, ContentEntryLike> = {};
  for (const entry of ctx?.entries ?? []) {
    entriesById[entry.id] = entry as unknown as ContentEntryLike;
  }

  return {
    id: 'pip.slice',
    description:
      'PIP — the Sword deterministic combat slice adapter (host pick, dice roll/reroll, Attack/Parry trays, Blade Heat, Acid/Whetstone/Guard/Floor Mode).',
    configSchema: SliceQaConfigSchema,
    actionSchema: SliceQaActionSchema,

    init(seed, config): SliceQaState {
      const streams = createRunStreams(seed);
      const offered: Record<string, number> = {};
      for (const cls of HOST_CLASSES) {
        bump(offered, HOST_ENTRY_BY_CLASS[cls]);
      }
      bump(offered, config.enemyId);
      bump(offered, 'die_memory_d6', 3);
      bump(offered, config.guardId);
      if (config.edgeRuneId !== 'none') bump(offered, config.edgeRuneId);

      return {
        seed,
        config,
        phase: 'host_pick',
        status: 'ongoing',
        roomIndex: 1,
        roomsCleared: 0,
        totalTurns: 0,
        roomTurns: 0,
        actionsTaken: 0,
        hostDeaths: 0,
        deathNotches: 0,
        totalDamageDealt: 0,
        totalParryAbsorbed: 0,
        fullParries: 0,
        bladeHeatPeak: 0,
        whetstoneGains: 0,
        streamsState: snapshotRunStreams(streams),
        fight: null,
        carryDice: null,
        carrySteel: 40,
        carryHeat: 0,
        hostClass: null,
        offered,
        picked: {},
        used: {},
      };
    },

    legalActions(state): readonly SliceQaAction[] {
      if (state.status !== 'ongoing') return [];
      if (state.phase === 'host_pick') {
        return HOST_CLASSES.map((hostClass) => ({ kind: 'pick_host' as const, hostClass }));
      }
      if (!state.fight || state.fight.phase !== 'player_turn') return [];
      const actions: SliceQaAction[] = [];
      if (!state.fight.rerollUsed && state.fight.dice.length > 0 && state.fight.rerollLimit > 0) {
        actions.push({ kind: 'reroll_lowest' });
      }
      actions.push(
        { kind: 'commit', strategy: 'all_attack' },
        { kind: 'commit', strategy: 'parry_one' },
        { kind: 'commit', strategy: 'parry_cover' },
        { kind: 'commit', strategy: 'all_parry' },
      );
      return actions;
    },

    applyAction(state, action, _rng: SeededRng): SliceQaState {
      void _rng;
      if (state.status !== 'ongoing') return state;

      const offered = { ...state.offered };
      const picked = { ...state.picked };
      const used = { ...state.used };

      if (action.kind === 'pick_host') {
        if (state.phase !== 'host_pick') {
          throw new Error(`pip.slice: cannot pick_host in phase "${state.phase}"`);
        }
        bump(picked, HOST_ENTRY_BY_CLASS[action.hostClass]);
        bump(used, HOST_ENTRY_BY_CLASS[action.hostClass]);
        bump(used, 'die_memory_d6', state.carryDice ? state.carryDice.length : 3);
        bump(used, state.config.guardId);
        if (state.config.edgeRuneId !== 'none') bump(used, state.config.edgeRuneId);

        const started = startRoomFight(
          action.hostClass,
          state.roomIndex,
          state.carrySteel,
          state.carryHeat,
          state.carryDice,
          state.config,
          state.streamsState,
          entriesById,
        );

        return {
          ...state,
          phase: 'fight',
          hostClass: action.hostClass,
          fight: started.fight,
          streamsState: started.nextStreamsState,
          roomTurns: 0,
          actionsTaken: state.actionsTaken + 1,
          offered,
          picked,
          used,
        };
      }

      if (state.phase !== 'fight' || !state.fight) {
        throw new Error(`pip.slice: cannot apply "${action.kind}" without an active fight`);
      }

      if (action.kind === 'reroll_lowest') {
        const sortedLowest = state.fight.dice
          .map((d, idx) => ({ idx, val: d.rolledValue ? toNumber(d.rolledValue) : 0 }))
          .sort((a, b) => a.val - b.val)
          .slice(0, state.fight.rerollLimit)
          .map((item) => item.idx);

        const streams = restoreRunStreams(state.streamsState);
        const rerolled = rerollFightDice(state.fight, sortedLowest, streams.dice);
        return {
          ...state,
          fight: rerolled,
          streamsState: snapshotRunStreams(streams),
          actionsTaken: state.actionsTaken + 1,
          offered,
          picked,
          used,
        };
      }

      // action.kind === 'commit'
      const parryIndices = chooseParryIndices(state.fight, action.strategy);
      const assigned = setFightTrays(state.fight, parryIndices);
      const { state: resolvedFight, resolution } = confirmFightTurn(assigned);

      bump(used, state.config.enemyId);
      const totalTurns = state.totalTurns + 1;
      const roomTurns = state.roomTurns + 1;
      const totalDamageDealt = state.totalDamageDealt + toNumber(resolution.attackDamage);
      const totalParryAbsorbed = state.totalParryAbsorbed + toNumber(resolution.absorbed);
      const fullParries = state.fullParries + (resolution.fullParry ? 1 : 0);
      const bladeHeatPeak = Math.max(state.bladeHeatPeak, toNumber(resolution.bladeHeatAfter));
      const whetstoneGains = state.whetstoneGains + (resolution.whetstoneFaceGains ?? 0);
      const steelAfter = toNumber(resolution.steelAfter);
      const heatAfter = toNumber(resolution.bladeHeatAfter);

      if (resolution.outcome === 'shattered') {
        return {
          ...state,
          phase: 'done',
          status: 'shatter',
          totalTurns,
          roomTurns,
          actionsTaken: state.actionsTaken + 1,
          totalDamageDealt,
          totalParryAbsorbed,
          fullParries,
          bladeHeatPeak,
          whetstoneGains,
          fight: resolvedFight,
          carryDice: resolvedFight.dice.slice(),
          carrySteel: 0,
          carryHeat: heatAfter,
          offered,
          picked,
          used,
        };
      }

      if (resolution.outcome === 'host_fell') {
        const hostDeaths = state.hostDeaths + 1;
        if (state.config.floorMode && steelAfter > 0) {
          const deathNotches = state.deathNotches + 1;
          const nextRoom = state.roomIndex + 1;
          if (nextRoom > state.config.rooms) {
            return {
              ...state,
              phase: 'done',
              status: 'win',
              roomsCleared: state.roomsCleared,
              totalTurns,
              roomTurns,
              actionsTaken: state.actionsTaken + 1,
              hostDeaths,
              deathNotches,
              totalDamageDealt,
              totalParryAbsorbed,
              fullParries,
              bladeHeatPeak,
              whetstoneGains,
              fight: resolvedFight,
              carryDice: resolvedFight.dice.slice(),
              carrySteel: steelAfter,
              carryHeat: heatAfter,
              offered,
              picked,
              used,
            };
          }
          for (const cls of HOST_CLASSES) bump(offered, HOST_ENTRY_BY_CLASS[cls]);
          return {
            ...state,
            phase: 'host_pick',
            status: 'ongoing',
            roomIndex: nextRoom,
            totalTurns,
            roomTurns: 0,
            actionsTaken: state.actionsTaken + 1,
            hostDeaths,
            deathNotches,
            totalDamageDealt,
            totalParryAbsorbed,
            fullParries,
            bladeHeatPeak,
            whetstoneGains,
            fight: null,
            carryDice: resolvedFight.dice.slice(),
            carrySteel: steelAfter,
            carryHeat: heatAfter,
            hostClass: null,
            offered,
            picked,
            used,
          };
        }

        return {
          ...state,
          phase: 'done',
          status: 'host_fell',
          totalTurns,
          roomTurns,
          actionsTaken: state.actionsTaken + 1,
          hostDeaths,
          totalDamageDealt,
          totalParryAbsorbed,
          fullParries,
          bladeHeatPeak,
          whetstoneGains,
          fight: resolvedFight,
          carryDice: resolvedFight.dice.slice(),
          carrySteel: steelAfter,
          carryHeat: heatAfter,
          offered,
          picked,
          used,
        };
      }

      if (resolution.outcome === 'victory') {
        const roomsCleared = state.roomsCleared + 1;
        if (roomsCleared >= state.config.rooms) {
          return {
            ...state,
            phase: 'done',
            status: 'win',
            roomsCleared,
            totalTurns,
            roomTurns,
            actionsTaken: state.actionsTaken + 1,
            totalDamageDealt,
            totalParryAbsorbed,
            fullParries,
            bladeHeatPeak,
            whetstoneGains,
            fight: resolvedFight,
            carryDice: resolvedFight.dice.slice(),
            carrySteel: steelAfter,
            carryHeat: heatAfter,
            offered,
            picked,
            used,
          };
        }

        // Advance to next room keeping host HP, steel, dice pool (with face counts), and Blade Heat.
        const nextRoom = state.roomIndex + 1;
        const started = startRoomFight(
          state.hostClass ?? 'warrior',
          nextRoom,
          steelAfter,
          heatAfter,
          resolvedFight.dice,
          state.config,
          state.streamsState,
          entriesById,
        );
        // Carry over surviving host HP into the next room.
        const carriedFight: FightState = {
          ...started.fight,
          hostHp: resolvedFight.hostHp,
        };
        return {
          ...state,
          phase: 'fight',
          roomIndex: nextRoom,
          roomsCleared,
          totalTurns,
          roomTurns: 0,
          actionsTaken: state.actionsTaken + 1,
          totalDamageDealt,
          totalParryAbsorbed,
          fullParries,
          bladeHeatPeak,
          whetstoneGains,
          fight: carriedFight,
          streamsState: started.nextStreamsState,
          carryDice: carriedFight.dice.slice(),
          carrySteel: steelAfter,
          carryHeat: heatAfter,
          offered,
          picked,
          used,
        };
      }

      // Ongoing fight: guard against infinite turtle loops via maxTurnsPerRoom.
      if (roomTurns >= state.config.maxTurnsPerRoom) {
        return {
          ...state,
          phase: 'done',
          status: 'timeout',
          totalTurns,
          roomTurns,
          actionsTaken: state.actionsTaken + 1,
          totalDamageDealt,
          totalParryAbsorbed,
          fullParries,
          bladeHeatPeak,
          whetstoneGains,
          fight: resolvedFight,
          carryDice: resolvedFight.dice.slice(),
          carrySteel: steelAfter,
          carryHeat: heatAfter,
          offered,
          picked,
          used,
        };
      }

      const streams = restoreRunStreams(state.streamsState);
      const rolledNext = rollFightTurn(resolvedFight, streams.dice);
      return {
        ...state,
        totalTurns,
        roomTurns,
        actionsTaken: state.actionsTaken + 1,
        totalDamageDealt,
        totalParryAbsorbed,
        fullParries,
        bladeHeatPeak,
        whetstoneGains,
        fight: rolledNext,
        streamsState: snapshotRunStreams(streams),
        carryDice: rolledNext.dice.slice(),
        carrySteel: steelAfter,
        carryHeat: heatAfter,
        offered,
        picked,
        used,
      };
    },

    isTerminal(state): boolean {
      return state.status !== 'ongoing';
    },

    outcome(state): GameOutcome {
      if (state.status === 'win') {
        return { status: 'win', reachedEnding: true, reason: 'cleared all rooms' };
      }
      if (state.status === 'shatter') {
        return { status: 'loss', reachedEnding: true, reason: 'Pip shattered' };
      }
      if (state.status === 'host_fell') {
        return { status: 'loss', reachedEnding: true, reason: 'the host fell, Pip remains' };
      }
      return { status: 'incomplete', reachedEnding: false, reason: 'stopped before ending' };
    },

    metrics(state): Record<string, number> {
      const dice = state.fight ? state.fight.dice : (state.carryDice ?? []);
      const diceCount = state.fight ? toNumber(getTotalPoolCount(state.fight)) : dice.length;
      const maxDieFaces = dice.reduce((m, d) => Math.max(m, toNumber(d.faces)), 0);
      return {
        turns: state.totalTurns,
        roomsCleared: state.roomsCleared,
        diceCount,
        maxDieFaces,
        steelLeft: state.fight ? toNumber(state.fight.steel) : state.carrySteel,
        hostHpLeft: state.fight ? toNumber(state.fight.hostHp) : 0,
        hostDeaths: state.hostDeaths,
        deathNotches: state.deathNotches,
        totalDamageDealt: state.totalDamageDealt,
        totalParryAbsorbed: state.totalParryAbsorbed,
        fullParries: state.fullParries,
        bladeHeatPeak: state.bladeHeatPeak,
        whetstoneGains: state.whetstoneGains,
      };
    },

    elapsedGameTimeSeconds(state): number {
      return state.actionsTaken * 8;
    },

    actionKind(action): string {
      if (action.kind === 'pick_host') return `pick_host:${action.hostClass}`;
      if (action.kind === 'commit') return `commit:${action.strategy}`;
      return action.kind;
    },

    contentUsage(state): Record<string, ContentUsage> {
      const out: Record<string, ContentUsage> = {};
      const ids = new Set([
        ...Object.keys(state.offered),
        ...Object.keys(state.picked),
        ...Object.keys(state.used),
      ]);
      for (const id of [...ids].sort()) {
        out[id] = {
          offered: state.offered[id] ?? 0,
          picked: state.picked[id] ?? 0,
          used: state.used[id] ?? 0,
        };
      }
      return out;
    },

    scoreAction(state, action): number {
      if (action.kind === 'pick_host') {
        return action.hostClass === 'warrior' ? 3 : action.hostClass === 'thief' ? 2 : 1;
      }
      if (!state.fight) return 0;
      if (action.kind === 'reroll_lowest') {
        const minVal = state.fight.dice.reduce(
          (m, d) => Math.min(m, d.rolledValue ? toNumber(d.rolledValue) : 6),
          6,
        );
        return minVal <= 2 ? 12 : -1;
      }
      const parryIndices = chooseParryIndices(state.fight, action.strategy);
      const preview = confirmFightTurn(setFightTrays(state.fight, parryIndices)).resolution;
      if (preview.enemyDied) return 1000 + toNumber(preview.attackDamage);
      if (preview.outcome === 'shattered') return -1000;
      if (preview.outcome === 'host_fell') return -500;
      const dmg = toNumber(preview.attackDamage);
      const hostHpLeft = toNumber(preview.hostHpAfter);
      const bonusDie = preview.fullParry ? 6 : 0;
      return dmg * 2 + hostHpLeft * 3 + bonusDie;
    },

    isBeginning(state): boolean {
      return state.actionsTaken === 0 && state.phase === 'host_pick';
    },

    comboDimensions(): readonly SweepComboDimension[] {
      return [
        { name: 'enemyId', options: ['enemy_grave_goblin', 'enemy_acid_ooze', 'enemy_barrow_thrall'] },
        {
          name: 'edgeRuneId',
          options: ['none', 'rune_warrior_whetstone', 'rune_thief_twin', 'rune_sorceress_echo'],
        },
        {
          name: 'guardId',
          options: [
            'guard_plain',
            'guard_chapel_cross',
            'guard_coiled_serpents',
            'guard_nightbird_wings',
          ],
        },
      ];
    },

    applyCombo(config: SliceQaConfig, combo: SweepCombo): SliceQaConfig {
      const next: SliceQaConfig = { ...config };
      if (
        combo.enemyId === 'enemy_grave_goblin' ||
        combo.enemyId === 'enemy_acid_ooze' ||
        combo.enemyId === 'enemy_barrow_thrall'
      ) {
        next.enemyId = combo.enemyId;
      }
      if (
        combo.edgeRuneId === 'none' ||
        combo.edgeRuneId === 'rune_warrior_whetstone' ||
        combo.edgeRuneId === 'rune_thief_twin' ||
        combo.edgeRuneId === 'rune_sorceress_echo'
      ) {
        next.edgeRuneId = combo.edgeRuneId;
      }
      const guardParsed = GuardIdSchema.safeParse(combo.guardId);
      if (guardParsed.success) {
        next.guardId = guardParsed.data;
      }
      return next;
    },

    location(state): string {
      return state.phase === 'host_pick' ? 'host_pick' : `room-${state.roomIndex}`;
    },
  };
}

export default createAdapter;
