/**
 * Property tests for Act 2/3 & Full-Run Pure-Core Systems (docs/CONCEPT.md & SLICE.md):
 * - 4-socket one-way rune pipeline (Pommel -> Crossguard -> Edge -> Tip) & trigger budget
 * - Jackpot Spill (floor 5+, once per floor, original rolls only, BigNum sixths up to 1e100)
 * - Monolith Die (awarded floor 5, max 1/run, once/fight fixed x2 attack, never copied/split)
 * - Host level perks (L4-L20), capstones, floor-scaled candidate levels, Ghost Trait tier upgrades
 * - Campfire (0 steel repair), Rare Forge (0 host heal, 1/floor), and Three Alignment Endings (Pip copy)
 */
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { ContentEntrySchema, WeightedTableSchema, renderEntryRulesText, type ContentEntry, type WeightedTable } from '../src/content/index.ts';
import {
  CRUCIBLE_MIN_FLOOR,
  JACKPOT_MIN_FLOOR,
  MAX_SOCKET_TRIGGER_BUDGET,
  MONOLITH_AWARD_FLOOR,
  SOCKET_EXECUTION_ORDER,
  applyMonolithFinisher,
  awardMonolithDie,
  compareBigNum,
  computePoolMedianFaces,
  evaluateJackpotSpill,
  fromNumber,
  getFloorModeCandidateStartLevel,
  getHostLevelRewards,
  mulBigNum,
  normalizeBigNum,
  resolveCampfireRest,
  resolveGhostTraitTierUpgrade,
  resolveRareForgeRepair,
  resolveRunEnding,
  rollSixthBucket,
  runFourSocketPipeline,
  toNumber,
  type PipelineDie,
} from '../src/game/core/index.ts';
import { loadContentSources } from '../tools/core/contentStore.ts';
import { createDefaultToolContext } from '../tools/core/index.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const toolCtx = createDefaultToolContext({ repoRoot });
let liveEntriesById: Record<string, ContentEntry>;
let liveTablesById: Record<string, WeightedTable>;

beforeAll(async () => {
  const sources = await loadContentSources(toolCtx.contentDir);
  liveEntriesById = {};
  for (const raw of sources.entries) {
    const parsed = ContentEntrySchema.parse(raw.data);
    liveEntriesById[parsed.id] = parsed;
  }
  liveTablesById = {};
  for (const raw of sources.tables) {
    const parsed = WeightedTableSchema.parse(raw.data);
    liveTablesById[parsed.id] = parsed;
  }
});

describe('Four-socket one-way rune pipeline (Pommel -> Crossguard -> Edge -> Tip)', () => {
  it('executes strictly in pommel->crossguard->edge->tip order, respects per-fight caps, and never copies Monolith', async () => {
    await check(
      'endgame.fourSocketPipelineGuardrails',
      fc.property(
        fc.integer({ min: 1, max: 9 }),
        fc.array(fc.integer({ min: 6, max: 40 }), { minLength: 2, maxLength: 10 }),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (floor, facesList, fullParry, attackHit, enemyKilled) => {
          const dice: PipelineDie[] = facesList.map((f, i) => ({
            id: i + 1,
            faces: fromNumber(f),
            rolledValue: fromNumber(Math.min(f, 6)),
            tray: i % 2 === 0 ? 'attack' : 'parry',
            isOriginal: true,
          }));
          const expectedMedian = computePoolMedianFaces(dice);

          const resA = runFourSocketPipeline({
            floor,
            dice,
            nextDieId: dice.length + 1,
            loadout: {
              pommel: 'rune_pommel_median',
              crossguard: 'rune_crossguard_temper',
              edge: 'rune_warrior_whetstone',
              tip: 'rune_tip_crucible',
            },
            fullParry,
            attackHit,
            enemyKilled,
            newMemoryDiceEarned: enemyKilled ? 1 : 0,
            whetstoneTotalGainsUsed: 0,
            crucibleUsedThisFight: false,
          });
          const resB = runFourSocketPipeline({
            floor,
            dice,
            nextDieId: dice.length + 1,
            loadout: {
              pommel: 'rune_pommel_median',
              crossguard: 'rune_crossguard_temper',
              edge: 'rune_warrior_whetstone',
              tip: 'rune_tip_crucible',
            },
            fullParry,
            attackHit,
            enemyKilled,
            newMemoryDiceEarned: enemyKilled ? 1 : 0,
            whetstoneTotalGainsUsed: 0,
            crucibleUsedThisFight: false,
          });

          expect(resA).toEqual(resB);
          expect(resA.stagesExecuted).toEqual(SOCKET_EXECUTION_ORDER);
          expect(resA.triggersFired).toBeLessThanOrEqual(MAX_SOCKET_TRIGGER_BUDGET);
          expect(resA.newDieEntryFaces).toEqual(expectedMedian);
          expect(resA.whetstoneTotalGainsUsed).toBeLessThanOrEqual(6);
          if (floor < CRUCIBLE_MIN_FLOOR) {
            expect(resA.crucibleUsedThisFight).toBe(false);
          } else if (enemyKilled) {
            expect(resA.crucibleUsedThisFight).toBe(true);
            // Newly added Memory Die entered with Pommel's median face count.
            expect(resA.dice[resA.dice.length - 1].faces).toEqual(expectedMedian);
          }
        },
      ),
    );

    // Monolith die alone in Attack tray cannot be copied by Twin or split by Split!
    const monolithOnly: PipelineDie[] = [
      { id: 1, faces: fromNumber(20), rolledValue: fromNumber(18), tray: 'attack', isOriginal: true, isMonolith: true },
    ];
    for (const edge of ['rune_thief_twin', 'rune_edge_split'] as const) {
      const res = runFourSocketPipeline({
        floor: 6,
        dice: monolithOnly,
        nextDieId: 2,
        loadout: { pommel: null, crossguard: null, edge, tip: null },
        fullParry: false,
        attackHit: true,
        enemyKilled: false,
        newMemoryDiceEarned: 0,
        whetstoneTotalGainsUsed: 0,
        crucibleUsedThisFight: false,
      });
      expect(res.diceAddedCount).toBe(0);
      expect(res.dice.length).toBe(1);
    }
  });
});

describe('Jackpot Spill & Monolith Die guardrails', () => {
  it('enforces floor >= 5, once per floor, original-rolls-only (no chaining), and exact BigNum sixths up to 1e100', async () => {
    await check(
      'endgame.jackpotGuardrails',
      fc.property(
        fc.integer({ min: 1, max: 9 }),
        fc.integer({ min: 3, max: 500 }),
        fc.boolean(),
        (floor, poolSize, alreadyUsed) => {
          const allSixes = [
            { faces: fromNumber(6), rolledValue: fromNumber(6), isOriginal: true },
            { faces: fromNumber(6), rolledValue: fromNumber(6), isOriginal: true },
            { faces: fromNumber(6), rolledValue: fromNumber(6), isOriginal: true },
          ];
          const res = evaluateJackpotSpill({
            floor,
            jackpotUsedThisFloor: alreadyUsed,
            rolledDice: allSixes,
            currentPoolCount: fromNumber(poolSize),
          });
          if (floor < JACKPOT_MIN_FLOOR || alreadyUsed) {
            expect(res.triggered).toBe(false);
            expect(toNumber(res.spilledDiceCount)).toBe(0);
          } else {
            expect(res.triggered).toBe(true);
            expect(res.matchingSixth).toBe(5);
            expect(toNumber(res.spilledDiceCount)).toBe(poolSize * 12);
            expect(toNumber(res.projectedPoolCount)).toBe(poolSize * 13);
            expect(res.jackpotUsedThisFloor).toBe(true);
          }

          // Spilled/copied dice (isOriginal = false) can NEVER trigger a jackpot!
          const spilledOnly = allSixes.map((d) => ({ ...d, isOriginal: false }));
          const chained = evaluateJackpotSpill({
            floor: 6,
            jackpotUsedThisFloor: false,
            rolledDice: spilledOnly,
            currentPoolCount: fromNumber(poolSize),
          });
          expect(chained.triggered).toBe(false);
        },
      ),
    );

    // Works cleanly at 1e100 faces!
    const hugeFaces = normalizeBigNum(1, 100);
    expect(rollSixthBucket(fromNumber(1), hugeFaces)).toBe(0);
    expect(rollSixthBucket(hugeFaces, hugeFaces)).toBe(5);
  });

  it('awards at most one Monolith Die at floor 5 with max pool faces and doubles attack once per fight', () => {
    const pool = [{ faces: fromNumber(6) }, { faces: fromNumber(24) }, { faces: fromNumber(12) }];
    expect(awardMonolithDie({ floorCleared: 4, existingMonolith: null, poolDice: pool, nextDieId: 10 }).awarded).toBe(false);

    const awarded = awardMonolithDie({ floorCleared: MONOLITH_AWARD_FLOOR, existingMonolith: null, poolDice: pool, nextDieId: 10 });
    expect(awarded.awarded).toBe(true);
    expect(toNumber(awarded.monolith!.faces)).toBe(24);
    expect(awarded.monolith!.isMonolith).toBe(true);

    // Second award attempt rejected.
    expect(awardMonolithDie({ floorCleared: 6, existingMonolith: awarded.monolith, poolDice: pool, nextDieId: 11 }).awarded).toBe(false);

    // Fixed x2 attack once per fight.
    const attack = normalizeBigNum(5, 20);
    const first = applyMonolithFinisher({ monolith: awarded.monolith!, attackTrayTotal: attack, placedInAttackTray: true });
    expect(first.triggered).toBe(true);
    expect(compareBigNum(first.finalAttackTotal, mulBigNum(attack, fromNumber(2)))).toBe(0);
    expect(first.monolith.usedThisFight).toBe(true);

    const second = applyMonolithFinisher({ monolith: first.monolith, attackTrayTotal: attack, placedInAttackTray: true });
    expect(second.triggered).toBe(false);
    expect(compareBigNum(second.finalAttackTotal, attack)).toBe(0);
  });
});

describe('Host level perks/capstones, Campfire/Rare Forge, and Three Alignment Endings', () => {
  it('computes L4-L20 slots, perks, capstones, floor candidate levels, and Ghost Trait tier upgrades', () => {
    expect(getFloorModeCandidateStartLevel(1)).toBe(1);
    expect(getFloorModeCandidateStartLevel(4)).toBe(3);
    expect(getFloorModeCandidateStartLevel(7)).toBe(4);
    expect(getFloorModeCandidateStartLevel(9)).toBe(5);

    const w20 = getHostLevelRewards('warrior', 20);
    expect(w20.handSizeBonus).toBe(2);
    expect(w20.traySlotBonus).toBe(2);
    expect(w20.perkTier).toBe(3);
    expect(w20.parryPercentBonus).toBe(30);
    expect(w20.capstone).toBe('capstone_warrior_undying');

    expect(getHostLevelRewards('thief', 10).thiefBonusEveryNWins).toBe(3);
    expect(getHostLevelRewards('ranger', 15).postWinHealPercent).toBe(30);
    expect(getHostLevelRewards('sorceress', 15).bladeHeatRate).toBe(0.16);

    // Release/Sacrifice +1 tier bonus caps at legendary (tier 5) and inherits capstone at legendary.
    expect(resolveGhostTraitTierUpgrade(1, 'warrior', 1)).toEqual({ tier: 'tier_2', tierNumber: 2, inheritedCapstone: null });
    expect(resolveGhostTraitTierUpgrade(16, 'sorceress', 1)).toEqual({
      tier: 'legendary',
      tierNumber: 5,
      inheritedCapstone: 'capstone_sorceress_double_cast',
    });
    expect(resolveGhostTraitTierUpgrade(20, 'ranger', 2).tierNumber).toBe(5);
  });

  it('loads all 7 live 4-socket rune entries and Act 2/3 rune offer tables and drives runFourSocketPipeline from content', () => {
    const runeIds = [
      'rune_pommel_median',
      'rune_crossguard_temper',
      'rune_edge_split',
      'rune_tip_crucible',
      'rune_warrior_whetstone',
      'rune_thief_twin',
      'rune_sorceress_echo',
    ] as const;

    for (const id of runeIds) {
      const entry = liveEntriesById[id];
      expect(entry, `Missing live content entry ${id}`).toBeDefined();
      expect(entry.rune).toBeDefined();
      const rules = renderEntryRulesText(entry);
      expect(rules.length).toBeGreaterThanOrEqual(1);
      expect(rules[0]).toContain('socket rune:');
    }

    for (const tableId of ['rune_offers_act_2', 'rune_offers_act_3'] as const) {
      const table = liveTablesById[tableId];
      expect(table, `Missing live table ${tableId}`).toBeDefined();
      expect(table.entries.length).toBe(7);
      for (const item of table.entries) {
        expect(liveEntriesById[item.refId]).toBeDefined();
      }
    }

    // Live-content override executes cleanly in runFourSocketPipeline
    const out = runFourSocketPipeline({
      floor: 4,
      dice: [
        { id: 1, faces: fromNumber(6), rolledValue: fromNumber(5), tray: 'attack', isOriginal: true },
        { id: 2, faces: fromNumber(10), rolledValue: fromNumber(4), tray: 'parry', isOriginal: true },
      ],
      nextDieId: 3,
      loadout: {
        pommel: 'rune_pommel_median',
        crossguard: 'rune_crossguard_temper',
        edge: 'rune_edge_split',
        tip: 'rune_tip_crucible',
      },
      fullParry: true,
      attackHit: true,
      enemyKilled: true,
      newMemoryDiceEarned: 1,
      whetstoneTotalGainsUsed: 0,
      crucibleUsedThisFight: false,
      entriesById: liveEntriesById,
    });
    // Crossguard Temper (+2 -> 12), Tip Crucible (x2 highest -> 24), Edge Split (+1) + Kill (+1) = +2 new dice at median 6 faces!
    expect(out.dice.length).toBe(4);
    expect(toNumber(out.dice[1].faces)).toBe(24);
    expect(toNumber(out.dice[2].faces)).toBe(6);
    expect(toNumber(out.dice[3].faces)).toBe(6);
    expect(out.crucibleUsedThisFight).toBe(true);
  });

  it('keeps Campfires at 0 steel repair, Rare Forges at 0 host heal & 1/floor, and resolves all 3 Pip endings from live content', async () => {
    const camp = resolveCampfireRest({ hostHp: 3, hostMaxHp: 12, steel: 18, alignment: 2 });
    expect(camp.hostHp).toBe(12);
    expect(camp.steel).toBe(18); // Campfires never repair steel!
    expect(camp.alignment).toBe(2);

    const f1 = resolveRareForgeRepair({ act: 1, steel: 20, maxSteel: 40, hostHp: 5, forgeUsedThisFloor: false });
    expect(f1.steel).toBe(22);
    expect(f1.hostHp).toBe(5);
    expect(f1.applied).toBe(true);
    const f1Repeat = resolveRareForgeRepair({ act: 1, steel: f1.steel, maxSteel: 40, hostHp: 5, forgeUsedThisFloor: true });
    expect(f1Repeat.applied).toBe(false);
    expect(f1Repeat.steel).toBe(22);

    // Live ending narration entries migrated cleanly to narrativeText with Pip (no "Oath"!).
    for (const id of ['ending_vow_narration', 'ending_mixed_narration', 'ending_devour_narration'] as const) {
      const entry = liveEntriesById[id];
      expect(entry.narrativeText).toBeDefined();
      expect(entry.narrativeText).toContain('Pip');
      expect(entry.narrativeText).not.toMatch(/\bOath\b/);
    }

    await check(
      'endgame.threeAlignmentEndings',
      fc.property(fc.integer({ min: -15, max: 15 }), (rawAlignment) => {
        const ending = resolveRunEnding(rawAlignment, liveEntriesById);
        expect(ending.narration).toContain('Pip');
        expect(ending.narration).not.toMatch(/\bOath\b/);
        if (ending.alignment >= 4) {
          expect(ending.endingId).toBe('ending_vow');
          expect(ending.guardId).toBe('guard_chapel_cross');
        } else if (ending.alignment <= -4) {
          expect(ending.endingId).toBe('ending_devour');
          expect(ending.guardId).toBe('guard_coiled_serpents');
        } else {
          expect(ending.endingId).toBe('ending_mixed');
          expect(ending.guardId).toBe('guard_nightbird_wings');
        }
      }),
    );
  });
});
