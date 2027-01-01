/**
 * Property tests for ENG-S2 (Floor Mode, Death Notches, Ghost Traits),
 * ENG-S3 (Map Whisper & Suspicion), ENG-S5 (Host Levels & XP),
 * and ENG-S6 (Shrine of Mercy schema & alignment).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import {
  ContentEntrySchema,
  WeightedTableSchema,
  renderEntryRulesText,
  type ContentEntry,
} from '../src/content/index.ts';
import {
  ALIGNMENT_MAX,
  ALIGNMENT_MIN,
  HOST_MAX_LEVEL,
  HOST_MIN_LEVEL,
  MAX_SUSPICION,
  advanceFloorSuspicion,
  applyMapWhisper,
  awardHostXp,
  bladeTintForAlignment,
  canChooseShrineOption,
  clampAlignment,
  createSuspicionState,
  enterFloorMode,
  fromNumber,
  generateHost,
  ghostTraitTierForLevel,
  maxHpForLevel,
  pickFloorModeCandidate,
  resolveShrineChoice,
  toNumber,
  xpForWonFight,
  xpToNextLevel,
  type FightDie,
  type HostEntryLike,
  type HostGeneratorContent,
  type HostTableLike,
} from '../src/game/core/index.ts';
import { loadContentSources } from '../tools/core/contentStore.ts';
import { createDefaultToolContext } from '../tools/core/index.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const toolCtx = createDefaultToolContext({ repoRoot });

let liveHostContent: HostGeneratorContent;
let liveShrineMercy: ContentEntry;

beforeAll(async () => {
  const sources = await loadContentSources(toolCtx.contentDir);
  const tablesById: Record<string, HostTableLike> = {};
  const entriesById: Record<string, HostEntryLike> = {};

  for (const raw of sources.tables) {
    const parsed = WeightedTableSchema.parse(raw.data);
    tablesById[parsed.id] = parsed;
  }
  for (const raw of sources.entries) {
    const parsed = ContentEntrySchema.parse(raw.data);
    entriesById[parsed.id] = parsed;
  }
  liveHostContent = { tablesById, entriesById };
  liveShrineMercy = ContentEntrySchema.parse(
    JSON.parse(readFileSync(resolve(repoRoot, 'content/entries/shrine_mercy.json'), 'utf8')),
  );
});

describe('ENG-S5 Host Levels & XP invariants', () => {
  it('matches SLICE.md §5.6 formulas and satisfies §10 invariants across multi-level XP gains', async () => {
    // Concrete worked values from SLICE.md §5.6:
    expect(xpToNextLevel(1)).toBe(10);
    expect(xpToNextLevel(2)).toBe(15);
    expect(xpToNextLevel(3)).toBe(20);
    expect(xpForWonFight(1)).toBe(12);
    expect(xpForWonFight(2)).toBe(16);

    // One floor-1 win (12 XP) takes a level-1 host to level 2 with 2 XP left over.
    const floor1Win = awardHostXp({
      baseMaxHp: 12,
      currentHp: 6,
      level: 1,
      xp: 0,
      xpGained: xpForWonFight(1),
    });
    expect(floor1Win.level).toBe(2);
    expect(floor1Win.xp).toBe(2);
    expect(floor1Win.xpToNext).toBe(15);
    expect(floor1Win.levelsGained).toBe(1);
    expect(floor1Win.maxHp).toBe(Math.floor(12 * 1.08)); // 12 -> floor(12.96) = 12

    // Ghost trait tiers match §5.6 bands.
    expect(ghostTraitTierForLevel(1)).toBe('faint');
    expect(ghostTraitTierForLevel(4)).toBe('faint');
    expect(ghostTraitTierForLevel(5)).toBe('tier_2');
    expect(ghostTraitTierForLevel(10)).toBe('tier_3');
    expect(ghostTraitTierForLevel(15)).toBe('tier_4');
    expect(ghostTraitTierForLevel(20)).toBe('legendary');

    await check(
      'progression.hostLevelsInvariants',
      fc.property(
        fc.integer({ min: 1, max: 40 }),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 0, max: 500 }),
        fc.array(fc.integer({ min: 0, max: 250 }), { minLength: 1, maxLength: 12 }),
        (baseMaxHp, startLevel, startXp, gains) => {
          const initialMax = maxHpForLevel(baseMaxHp, startLevel);
          let level = startLevel;
          let xp = startLevel >= HOST_MAX_LEVEL ? 0 : startXp % xpToNextLevel(startLevel);
          let hp = Math.max(1, Math.floor(initialMax / 2));

          for (const g of gains) {
            const resA = awardHostXp({ baseMaxHp, currentHp: hp, level, xp, xpGained: g });
            const resB = awardHostXp({ baseMaxHp, currentHp: hp, level, xp, xpGained: g });
            expect(resA).toEqual(resB); // deterministic

            expect(resA.level).toBeGreaterThanOrEqual(HOST_MIN_LEVEL);
            expect(resA.level).toBeLessThanOrEqual(HOST_MAX_LEVEL);
            expect(resA.level).toBeGreaterThanOrEqual(level);
            expect(resA.xp).toBeGreaterThanOrEqual(0);
            if (resA.level < HOST_MAX_LEVEL) {
              expect(resA.xp).toBeLessThan(xpToNextLevel(resA.level));
            } else {
              expect(resA.xp).toBe(0);
            }
            expect(resA.maxHp).toBe(maxHpForLevel(baseMaxHp, resA.level));
            expect(resA.hp).toBeLessThanOrEqual(resA.maxHp);
            expect(resA.hp).toBeGreaterThanOrEqual(hp);

            level = resA.level;
            xp = resA.xp;
            hp = resA.hp;
          }
        },
      ),
    );
  });
});

describe('ENG-S2 Floor Mode, Death Notches & Stackable Ghost Traits', () => {
  it('preserves dice (including face counts), runes, and steel, stacks Ghost Traits, and yields 3 distinct candidates', async () => {
    await check(
      'progression.floorModeStacking',
      fc.property(
        fc.integer({ min: 1, max: 50_000 }),
        fc.integer({ min: 1, max: 40 }),
        fc.array(fc.integer({ min: 6, max: 20 }), { minLength: 1, maxLength: 8 }),
        fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 1, maxLength: 4 }),
        (seed, steelVal, diceFaces, pickOrder) => {
          const dice: FightDie[] = diceFaces.map((f, i) => ({
            id: i + 1,
            faces: fromNumber(f),
            rolledValue: fromNumber(1),
            tray: 'parry',
          }));
          let currentHost = generateHost(seed, 0, liveHostContent);
          let deathNotches = 0;
          let ghostTraits: ReturnType<typeof enterFloorMode>['floorMode']['ghostTraits'] = [];
          let nextCandidateIndex = 3;
          let activeDice = dice;
          const steel = fromNumber(steelVal);

          for (const choice of pickOrder) {
            const entered = enterFloorMode({
              seed,
              deadHost: currentHost,
              steel,
              dice: activeDice,
              edgeRuneId: 'rune_warrior_whetstone',
              deathNotches,
              ghostTraits,
              nextCandidateIndex,
              content: liveHostContent,
            });

            expect(entered.floorMode.deathNotches).toBe(deathNotches + 1);
            expect(entered.floorMode.ghostTraits.length).toBe(ghostTraits.length + 1);
            expect(entered.inheritedTrait.passiveId).toBe(currentHost.classPassive);
            expect(entered.steel).toEqual(steel);
            expect(entered.edgeRuneId).toBe('rune_warrior_whetstone');
            expect(entered.dice.map((d) => toNumber(d.faces))).toEqual(diceFaces);
            expect(entered.floorMode.candidates.length).toBe(3);
            expect(new Set(entered.floorMode.candidates.map((c) => c.name)).size).toBe(3);

            const picked = pickFloorModeCandidate(entered.floorMode, choice % entered.floorMode.candidates.length);
            expect(picked.host.hp).toBe(picked.host.maxHp);
            currentHost = picked.host;
            deathNotches = picked.deathNotches;
            ghostTraits = picked.ghostTraits;
            nextCandidateIndex = picked.nextCandidateIndex;
            activeDice = entered.dice;
          }

          expect(deathNotches).toBe(pickOrder.length);
          expect(ghostTraits.length).toBe(pickOrder.length);
        },
      ),
    );

    // Steel 0 (shatter) takes precedence and cannot enter Floor Mode.
    const host = generateHost(7, 0, liveHostContent);
    expect(() =>
      enterFloorMode({
        seed: 7,
        deadHost: host,
        steel: fromNumber(0),
        dice: [{ id: 1, faces: fromNumber(6), rolledValue: null, tray: 'attack' }],
        edgeRuneId: null,
        deathNotches: 0,
        ghostTraits: [],
        nextCandidateIndex: 3,
        content: liveHostContent,
      }),
    ).toThrow();
  });
});

describe('ENG-S3 Map Whisper & Suspicion', () => {
  it('raises suspicion at most once per floor and caps at 3', () => {
    let state = createSuspicionState();
    expect(state).toEqual({ suspicion: 0, whisperUsedThisFloor: false });

    for (let floor = 1; floor <= 5; floor += 1) {
      const first = applyMapWhisper(state);
      expect(first.applied).toBe(true);
      expect(first.state.suspicion).toBe(Math.min(MAX_SUSPICION, floor));
      const second = applyMapWhisper(first.state);
      expect(second.applied).toBe(false);
      expect(second.state).toEqual(first.state);
      state = advanceFloorSuspicion(second.state);
      expect(state.whisperUsedThisFloor).toBe(false);
    }
    expect(state.suspicion).toBe(MAX_SUSPICION);
  });
});

describe('ENG-S6 Shrine of Mercy schema, live content & alignment invariants', () => {
  it('validates migrated shrine_mercy content entry and renders rules text', () => {
    expect(liveShrineMercy.id).toBe('shrine_mercy');
    expect(liveShrineMercy.shrine).toBeDefined();
    expect(liveShrineMercy.shrine!.options.length).toBe(2);
    const mercy = liveShrineMercy.shrine!.options.find((o) => o.alignment === 'good')!;
    const bleed = liveShrineMercy.shrine!.options.find((o) => o.alignment === 'evil')!;
    expect(mercy.alignmentDelta).toBe(1);
    expect(bleed.alignmentDelta).toBe(-1);
    expect(renderEntryRulesText(liveShrineMercy).length).toBeGreaterThanOrEqual(2);
  });

  it('enforces §10 invariants: Mercy never empties pool, Bleed never raises host HP, alignment stays in [-10, +10]', async () => {
    const mercy = liveShrineMercy.shrine!.options.find((o) => o.alignment === 'good')!;
    const bleed = liveShrineMercy.shrine!.options.find((o) => o.alignment === 'evil')!;

    // With only 1 die, Mercy is unavailable.
    const oneDie: FightDie[] = [{ id: 1, faces: fromNumber(6), rolledValue: null, tray: 'attack' }];
    expect(canChooseShrineOption(mercy, { dice: oneDie, hostHp: 4, steel: 40 })).toBe(false);
    expect(() =>
      resolveShrineChoice(
        { dice: oneDie, nextDieId: 2, hostHp: 4, hostMaxHp: 12, steel: 40, alignment: 0 },
        mercy,
      ),
    ).toThrow();

    await check(
      'progression.shrineMercyInvariants',
      fc.property(
        fc.integer({ min: 1, max: 32 }),
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: -15, max: 15 }),
        (poolSize, rawHp, rawMaxHp, rawAlignment) => {
          const hostMaxHp = Math.max(rawHp, rawMaxHp);
          const hostHp = Math.min(rawHp, hostMaxHp);
          const alignment = clampAlignment(rawAlignment);
          const dice: FightDie[] = Array.from({ length: poolSize }, (_, i) => ({
            id: i + 1,
            faces: fromNumber(6 + (i % 5)),
            rolledValue: null,
            tray: 'attack',
          }));

          // Mercy check
          if (poolSize >= 2) {
            expect(canChooseShrineOption(mercy, { dice, hostHp, steel: 40 })).toBe(true);
            const res = resolveShrineChoice(
              { dice, nextDieId: poolSize + 1, hostHp, hostMaxHp, steel: 40, alignment },
              mercy,
            );
            expect(res.dice.length).toBeGreaterThanOrEqual(1);
            expect(res.diceRemoved).toBeGreaterThanOrEqual(1);
            expect(res.dice.length + res.diceRemoved).toBe(poolSize);
            // Removed newest (rightmost) dice first: remaining IDs are exact prefix 1..len
            expect(res.dice.map((d) => d.id)).toEqual(dice.slice(0, res.dice.length).map((d) => d.id));
            expect(res.hostHp).toBe(hostMaxHp);
            expect(res.alignment).toBeGreaterThanOrEqual(ALIGNMENT_MIN);
            expect(res.alignment).toBeLessThanOrEqual(ALIGNMENT_MAX);
            expect(res.bladeTint).toBe(bladeTintForAlignment(res.alignment));
          } else {
            expect(canChooseShrineOption(mercy, { dice, hostHp, steel: 40 })).toBe(false);
          }

          // Bleed check
          expect(canChooseShrineOption(bleed, { dice, hostHp, steel: 40 })).toBe(true);
          const resBleed = resolveShrineChoice(
            { dice, nextDieId: poolSize + 1, hostHp, hostMaxHp, steel: 40, alignment },
            bleed,
          );
          expect(resBleed.hostHp).toBeGreaterThanOrEqual(1);
          expect(resBleed.hostHp).toBeLessThanOrEqual(hostHp); // Bleed NEVER raises host HP
          expect(resBleed.dice.length).toBe(Math.floor((poolSize * 150) / 100));
          // Newly added dice have 6 faces.
          for (const added of resBleed.dice.slice(poolSize)) {
            expect(toNumber(added.faces)).toBe(6);
          }
          expect(resBleed.alignment).toBeGreaterThanOrEqual(ALIGNMENT_MIN);
          expect(resBleed.alignment).toBeLessThanOrEqual(ALIGNMENT_MAX);
          expect(resBleed.bladeTint).toBe(bladeTintForAlignment(resBleed.alignment));
        },
      ),
    );
  });
});
