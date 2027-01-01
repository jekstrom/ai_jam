/**
 * NEXT-02 & NEXT-04 property tests: full 5-room floor run engine covering
 * host pick, floor map whisper + Suspicion, Crossroads (Thrall vs Acid Ooze),
 * Room-1 edge rune pick, Room-2..4 Bind/Hone rewards, Floor Mode (Death Notch
 * + Ghost Trait + candidate pick), Shrine of Mercy, Guard Forge at Floors 4 & 7,
 * and SLICE.md §10 5-room floor balance sanity.
 */
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { ContentEntrySchema, WeightedTableSchema } from '../src/content/schemas.ts';
import {
  FloorRunStateSchema,
  advanceToNextFloor,
  chooseFloorShrine,
  confirmFloorFight,
  createFloorRun,
  enterFloorRoom,
  getFloorRunSummary,
  pickEdgeRune,
  pickFloorModeHost,
  pickOpeningHost,
  pickRoomReward,
  rerollFloorFight,
  rollFloorFight,
  setFloorFightTrays,
  toNumber,
  whisperOnFloorMap,
  type CrossroadsBranch,
  type EdgeRuneId,
  type FloorRunContent,
  type FloorRunState,
} from '../src/game/core/index.ts';
import { loadContentSources } from '../tools/core/contentStore.ts';
import { createDefaultToolContext } from '../tools/core/index.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const toolCtx = createDefaultToolContext({ repoRoot });

let liveContent: FloorRunContent;

beforeAll(async () => {
  const sources = await loadContentSources(toolCtx.contentDir);
  const tablesById: Record<string, FloorRunContent['tablesById'][string]> = {};
  const entriesById: Record<string, FloorRunContent['entriesById'][string]> = {};

  for (const raw of sources.tables) {
    const parsed = WeightedTableSchema.parse(raw.data);
    tablesById[parsed.id] = parsed;
  }
  for (const raw of sources.entries) {
    const parsed = ContentEntrySchema.parse(raw.data);
    entriesById[parsed.id] = parsed as unknown as FloorRunContent['entriesById'][string];
  }
  liveContent = { tablesById, entriesById };
});

function playCarefulFloor(
  seed: number,
  options: {
    crossroadsBranch?: CrossroadsBranch;
    runeChoice?: EdgeRuneId;
    shrineChoice?: 'mercy' | 'bleed' | 'skip';
    whisper?: boolean;
  } = {},
): FloorRunState {
  let state = createFloorRun({ seed, content: liveContent });
  // Prefer highest HP candidate (careful bot).
  let bestIdx = 0;
  for (let i = 1; i < state.candidates.length; i += 1) {
    if (state.candidates[i].maxHp > state.candidates[bestIdx].maxHp) bestIdx = i;
  }
  state = pickOpeningHost(state, bestIdx);

  let guard = 0;
  while (state.phase !== 'clear' && state.phase !== 'shatter' && guard < 120) {
    guard += 1;
    if (state.phase === 'floor_map') {
      if (options.whisper && !state.suspicion.whisperUsedThisFloor) {
        state = whisperOnFloorMap(state).state;
      }
      state = enterFloorRoom(state, liveContent, {
        branch: options.crossroadsBranch ?? 'host_threat',
      });
    } else if (state.phase === 'fight' && state.fight) {
      state = rollFloorFight(state);
      const f = state.fight!;
      // Reroll 1s and 2s up to rerollLimit.
      const lowIndices = f.dice
        .map((d, idx) => ({ idx, val: d.rolledValue ? toNumber(d.rolledValue) : 0 }))
        .filter((item) => item.val <= 2)
        .sort((a, b) => a.val - b.val)
        .slice(0, f.rerollLimit)
        .map((item) => item.idx);
      if (lowIndices.length > 0) {
        state = rerollFloorFight(state, lowIndices);
      }
      const afterReroll = state.fight!;
      const intentAmt = toNumber(afterReroll.intent.amount);
      const hostHp = toNumber(afterReroll.hostHp);
      const isAcid = afterReroll.enemy.target === 'steel';
      const parryIndices: number[] = [];

      if (!isAcid && hostHp <= intentAmt + 3 && toNumber(afterReroll.steel) > intentAmt + 4) {
        const sorted = afterReroll.dice
          .map((d, idx) => ({ idx, val: d.rolledValue ? toNumber(d.rolledValue) : 0 }))
          .sort((a, b) => b.val - a.val);
        let covered = 0;
        for (const item of sorted) {
          if (covered >= intentAmt) break;
          parryIndices.push(item.idx);
          covered += item.val;
        }
      }
      state = setFloorFightTrays(state, parryIndices);
      state = confirmFloorFight(state, liveContent).state;
    } else if (state.phase === 'rune_pick') {
      state = pickEdgeRune(state, options.runeChoice ?? 'rune_warrior_whetstone');
    } else if (state.phase === 'reward_pick') {
      const reward = state.steel < 32 ? 'reward_hone_steel' : 'reward_bind_wound';
      state = pickRoomReward(state, reward, liveContent);
    } else if (state.phase === 'floor_mode') {
      state = pickFloorModeHost(state, 0);
    } else if (state.phase === 'shrine') {
      const desired = options.shrineChoice ?? 'mercy';
      const choice = desired === 'mercy' && state.dice.length < 2 ? 'skip' : desired;
      state = chooseFloorShrine(state, choice, liveContent);
    }
  }
  return state;
}

describe('NEXT-02 & NEXT-04 5-room floor run engine', () => {
  it('replays the complete storyboard path deterministically including Whisper, Crossroads Acid Ooze, Rune Pick, Rewards, Shrine, and Floor 4 Guard Forge', () => {
    const runA = playCarefulFloor(17, {
      crossroadsBranch: 'steel_threat',
      runeChoice: 'rune_warrior_whetstone',
      shrineChoice: 'mercy',
      whisper: true,
    });
    const runB = playCarefulFloor(17, {
      crossroadsBranch: 'steel_threat',
      runeChoice: 'rune_warrior_whetstone',
      shrineChoice: 'mercy',
      whisper: true,
    });

    expect(FloorRunStateSchema.parse(runA)).toEqual(runB);
    expect(runA.phase).toBe('clear');
    expect(runA.suspicion.suspicion).toBe(1);
    expect(runA.rooms[2].kind).toBe('crossroads');
    expect(runA.rooms[2].chosenBranch).toBe('steel_threat');
    expect(runA.rooms[2].enemyId).toBe('enemy_acid_ooze');
    expect(runA.edgeRuneId).toBe('rune_warrior_whetstone');
    expect(runA.alignment).toBe(1);
    expect(runA.bladeTint).toBe('vow');

    // Advance floors 1 -> 2 -> 3 -> 4 to verify Floor 4 Guard Forge fires deterministically.
    let multi = { ...runA, alignment: 3 };
    for (const expectedFloor of [2, 3, 4]) {
      const adv = advanceToNextFloor(multi, liveContent);
      expect(adv.state.floor).toBe(expectedFloor);
      if (expectedFloor < 4) {
        expect(adv.guardForge.forged).toBe(false);
        expect(adv.state.guardId).toBe('guard_plain');
      } else {
        expect(adv.guardForge.forged).toBe(true);
        expect(adv.state.guardId).toBe('guard_chapel_cross');
      }
      multi = { ...adv.state, phase: 'clear' };
    }
  });

  it('meets SLICE.md §10 5-room floor clear rate (>= 90%), face-band ceiling (<= 36), and handles Floor Mode continuation cleanly', async () => {
    // Run careful bot across 60 seeds to validate floor clear rate and Whetstone face ceiling.
    let clears = 0;
    const diceCounts: number[] = [];
    for (let seed = 1; seed <= 60; seed += 1) {
      const end = playCarefulFloor(seed, {
        crossroadsBranch: seed % 2 === 0 ? 'steel_threat' : 'host_threat',
        runeChoice: 'rune_warrior_whetstone',
        shrineChoice: 'skip',
      });
      const summary = getFloorRunSummary(end);
      expect(summary.maxDieFaces).toBeLessThanOrEqual(36); // 6 + 6 * 5
      expect(summary.steel).toBeGreaterThanOrEqual(0);
      expect(summary.steel).toBeLessThanOrEqual(40);
      if (summary.phase === 'clear') {
        clears += 1;
        diceCounts.push(summary.diceCount);
      }
    }
    expect(clears / 60).toBeGreaterThanOrEqual(0.9);
    diceCounts.sort((a, b) => a - b);
    const medianDice = diceCounts[Math.floor(diceCounts.length / 2)];
    expect(medianDice).toBeGreaterThanOrEqual(7);
    expect(medianDice).toBeLessThanOrEqual(24);

    // Property test: reckless never-parry bot still never ends the run on host death (Floor Mode continues!).
    await check(
      'floorRun.floorModeContinuation',
      fc.property(fc.integer({ min: 1, max: 5000 }), (seed) => {
        let state = createFloorRun({ seed, content: liveContent });
        state = pickOpeningHost(state, 0);
        let steps = 0;
        while (state.phase !== 'clear' && state.phase !== 'shatter' && steps < 100) {
          steps += 1;
          if (state.phase === 'floor_map') {
            state = enterFloorRoom(state, liveContent, { branch: 'host_threat' });
          } else if (state.phase === 'fight') {
            state = rollFloorFight(state);
            state = confirmFloorFight(state, liveContent).state;
          } else if (state.phase === 'rune_pick') {
            state = pickEdgeRune(state, 'rune_thief_twin');
          } else if (state.phase === 'reward_pick') {
            state = pickRoomReward(state, 'reward_bind_wound', liveContent);
          } else if (state.phase === 'floor_mode') {
            expect(state.deathNotches).toBeGreaterThanOrEqual(1);
            expect(state.ghostTraits.length).toBe(state.deathNotches);
            state = pickFloorModeHost(state, 0);
          } else if (state.phase === 'shrine') {
            state = chooseFloorShrine(state, 'bleed', liveContent);
          }
        }
        expect(['clear', 'shatter']).toContain(state.phase);
        if (state.phase === 'clear') {
          expect(state.steel).toBeGreaterThan(0);
        }
      }),
      { numRuns: 30 },
    );
  });
});
