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
  getHostShrineDriveWeight,
  renderEntryRulesText,
  type ContentEntry,
  type WeightedTable,
} from '../src/content/index.ts';
import { FloorSpecSchema, type RoomChunk } from '../src/level/schemas.ts';
import { generateFloor, reachableInstances } from '../src/level/generator.ts';
import { populateFloor } from '../src/level/placement.ts';
import { validateLevels } from '../src/level/validate.ts';
import { loadLevelSources, parseRooms, parseSpecs } from '../tools/level/store.ts';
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
  resolveAltarExtraShrineFloor,
  resolveShrineChoice,
  selectActShrineTable,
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
let liveEntriesById: Record<string, ContentEntry>;
let liveTablesById: Record<string, WeightedTable>;
let liveRooms: RoomChunk[];
let liveBaseFloorSpec: ReturnType<typeof parseSpecs>[number];

beforeAll(async () => {
  const sources = await loadContentSources(toolCtx.contentDir);
  const tablesById: Record<string, HostTableLike> = {};
  const entriesById: Record<string, HostEntryLike> = {};
  liveEntriesById = {};
  liveTablesById = {};

  for (const raw of sources.tables) {
    const parsed = WeightedTableSchema.parse(raw.data);
    tablesById[parsed.id] = parsed;
    liveTablesById[parsed.id] = parsed;
  }
  for (const raw of sources.entries) {
    const parsed = ContentEntrySchema.parse(raw.data);
    entriesById[parsed.id] = parsed;
    liveEntriesById[parsed.id] = parsed;
  }
  liveHostContent = { tablesById, entriesById };
  liveShrineMercy = ContentEntrySchema.parse(
    JSON.parse(readFileSync(resolve(repoRoot, 'content/entries/shrine_mercy.json'), 'utf8')),
  );
  const levelSrc = loadLevelSources(toolCtx.contentDir);
  liveRooms = parseRooms(levelSrc.rooms);
  liveBaseFloorSpec = parseSpecs(levelSrc.specs).find((s) => s.id === 'test_floor')!;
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

describe('ENG-C1 & ENG-C3 full 5 shrines, narrative fields, host shrine drive weight, and guaranteed reachable shrine placement', () => {
  it('validates all 5 migrated shrines and 10 option narrativeText entries and resolves every shrine option cleanly', () => {
    const shrineIds = [
      'shrine_mercy',
      'shrine_release',
      'shrine_altar',
      'shrine_forge_saint',
      'shrine_whisper_well',
    ] as const;

    for (const id of shrineIds) {
      const entry = liveEntriesById[id];
      expect(entry.shrine, id).toBeDefined();
      expect(entry.shrine!.options.length).toBe(2);
      expect(renderEntryRulesText(entry).length).toBeGreaterThanOrEqual(2);
      for (const opt of entry.shrine!.options) {
        expect(opt.narrative && opt.narrative.length > 5).toBe(true);
        expect(opt.optionEntryId).toBeDefined();
        const optEntry = liveEntriesById[opt.optionEntryId!];
        expect(optEntry.narrativeText).toBe(opt.narrative);
      }
    }

    const baseDice: FightDie[] = [
      { id: 1, faces: fromNumber(6), rolledValue: null, tray: 'attack' },
      { id: 2, faces: fromNumber(6), rolledValue: null, tray: 'attack' },
      { id: 3, faces: fromNumber(6), rolledValue: null, tray: 'attack' },
      { id: 4, faces: fromNumber(6), rolledValue: null, tray: 'attack' },
    ];

    // Altar of the Old King: good option requires steel >= 2 (leaves >= 1 steel) and adds extra shrine on floor 9 to current floor.
    const altarGood = liveEntriesById.shrine_altar.shrine!.options[0];
    const altarEvil = liveEntriesById.shrine_altar.shrine!.options[1];
    expect(canChooseShrineOption(altarGood, { dice: baseDice, hostHp: 10, steel: 1 })).toBe(false);
    expect(canChooseShrineOption(altarGood, { dice: baseDice, hostHp: 10, steel: 2 })).toBe(true);
    const altarFloor5 = resolveShrineChoice(
      { dice: baseDice, nextDieId: 5, hostHp: 10, hostMaxHp: 12, steel: 20, alignment: 0, floor: 5 },
      altarGood,
    );
    expect(altarFloor5.steel).toBe(19);
    expect(altarFloor5.extraShrinesAdded).toBe(1);
    expect(altarFloor5.extraShrinesTargetFloor).toBe(6);
    expect(altarFloor5.alignment).toBe(2);

    const altarFloor9 = resolveShrineChoice(
      { dice: baseDice, nextDieId: 5, hostHp: 10, hostMaxHp: 12, steel: 20, alignment: 0, floor: 9 },
      altarGood,
    );
    expect(altarFloor9.extraShrinesTargetFloor).toBe(9);
    expect(resolveAltarExtraShrineFloor(9)).toBe(9);
    expect(resolveAltarExtraShrineFloor(3)).toBe(4);

    const altarSacrifice = resolveShrineChoice(
      { dice: baseDice, nextDieId: 5, hostHp: 10, hostMaxHp: 12, steel: 20, alignment: 0 },
      altarEvil,
    );
    expect(altarSacrifice.enterFloorMode).toBe(true);
    expect(altarSacrifice.deathNotchesAdded).toBe(1);
    expect(altarSacrifice.dice.length).toBe(6); // +50% of 4 = 6
    expect(altarSacrifice.alignment).toBe(-3);

    // Shrine of Release: good grants blessed release (0 Death Notches, +1 Ghost Trait tier), evil locks drive.
    const releaseGood = liveEntriesById.shrine_release.shrine!.options[0];
    const releaseEvil = liveEntriesById.shrine_release.shrine!.options[1];
    const released = resolveShrineChoice(
      { dice: baseDice, nextDieId: 5, hostHp: 10, hostMaxHp: 12, steel: 20, alignment: 0 },
      releaseGood,
    );
    expect(released.enterFloorMode).toBe(true);
    expect(released.deathNotchesAdded).toBe(0);
    expect(released.ghostTraitTierBonus).toBe(1);
    expect(released.alignment).toBe(3);

    const bound = resolveShrineChoice(
      { dice: baseDice, nextDieId: 5, hostHp: 10, hostMaxHp: 12, steel: 20, alignment: 0 },
      releaseEvil,
    );
    expect(bound.hostDriveLocked).toBe(true);
    expect(bound.alignment).toBe(-2);

    // Shrine of the Forge-Saint: good repairs steel for 25% dice, evil melts 1 rune to x2 target die faces.
    const forgeGood = liveEntriesById.shrine_forge_saint.shrine!.options[0];
    const forgeEvil = liveEntriesById.shrine_forge_saint.shrine!.options[1];
    const tempered = resolveShrineChoice(
      { dice: baseDice, nextDieId: 5, hostHp: 10, hostMaxHp: 12, steel: 30, maxSteel: 40, alignment: 0 },
      forgeGood,
    );
    expect(tempered.diceRemoved).toBe(1);
    expect(tempered.steel).toBe(31);
    expect(canChooseShrineOption(forgeEvil, { dice: baseDice, hostHp: 10, steel: 30, runeCount: 0 })).toBe(false);
    const melted = resolveShrineChoice(
      { dice: baseDice, nextDieId: 5, hostHp: 10, hostMaxHp: 12, steel: 30, alignment: 0, runeCount: 1, targetDieIndex: 0 },
      forgeEvil,
    );
    expect(melted.runesConsumed).toBe(1);
    expect(toNumber(melted.dice[0].faces)).toBe(12);
    expect(melted.alignment).toBe(-2);

    // Whisper Well: good spends 1 willpower to clear suspicion, evil drains 1 ego for +2 willpower.
    const wellGood = liveEntriesById.shrine_whisper_well.shrine!.options[0];
    const wellEvil = liveEntriesById.shrine_whisper_well.shrine!.options[1];
    expect(canChooseShrineOption(wellGood, { dice: baseDice, hostHp: 10, steel: 30, willpower: 0 })).toBe(false);
    const cleared = resolveShrineChoice(
      { dice: baseDice, nextDieId: 5, hostHp: 10, hostMaxHp: 12, steel: 30, alignment: 0, willpower: 2, suspicion: 3 },
      wellGood,
    );
    expect(cleared.willpowerAfter).toBe(1);
    expect(cleared.suspicionAfter).toBe(0);
    const drank = resolveShrineChoice(
      { dice: baseDice, nextDieId: 5, hostHp: 10, hostMaxHp: 12, steel: 30, alignment: 0, willpower: 1, hostEgo: 3 },
      wellEvil,
    );
    expect(drank.hostEgoAfter).toBe(2);
    expect(drank.willpowerAfter).toBe(3);

    // ENG-C3 host shrineDriveWeight: Sorceress = 3, others = 1.
    expect(getHostShrineDriveWeight(liveEntriesById.host_class_sorceress.hostClass!)).toBe(3);
    expect(getHostShrineDriveWeight(liveEntriesById.host_class_warrior.hostClass!)).toBe(1);
    expect(getHostShrineDriveWeight(liveEntriesById.host_class_thief.hostClass!)).toBe(1);
    expect(getHostShrineDriveWeight(liveEntriesById.host_class_ranger.hostClass!)).toBe(1);
    expect(getHostShrineDriveWeight(liveEntriesById.host_vesna.hostClass!)).toBe(3);

    // Act shrine table selection matches floors 1-9.
    expect(selectActShrineTable(1)).toBe('shrine_act_1');
    expect(selectActShrineTable(3)).toBe('shrine_act_1');
    expect(selectActShrineTable(4)).toBe('shrine_act_2');
    expect(selectActShrineTable(6)).toBe('shrine_act_2');
    expect(selectActShrineTable(7)).toBe('shrine_act_3');
    expect(selectActShrineTable(9)).toBe('shrine_act_3');
  });

  it('guarantees >= 1 reachable shrine from the act table on generated floors and validates table refs', async () => {
    const allTables = Object.values(liveTablesById);

    await check(
      'levels.guaranteedReachableShrines',
      fc.property(
        fc.integer({ min: 1, max: 50_000 }),
        fc.integer({ min: 1, max: 9 }),
        fc.integer({ min: 0, max: 1 }),
        (seed, floorNum, extraShrines) => {
          const actTableId = selectActShrineTable(floorNum);
          const shrineSpec = FloorSpecSchema.parse({
            ...liveBaseFloorSpec,
            shrinePlacement: {
              minPerFloor: 1,
              tableId: actTableId,
              reachableFromStart: true,
              extraShrines,
            },
          });
          const floor = generateFloor(shrineSpec, liveRooms, { seed });
          const popA = populateFloor({
            floor,
            rooms: liveRooms,
            tables: allTables,
            placement: shrineSpec.placement,
            shrinePlacement: shrineSpec.shrinePlacement,
            seed,
          });
          const popB = populateFloor({
            floor,
            rooms: liveRooms,
            tables: allTables,
            placement: shrineSpec.placement,
            shrinePlacement: shrineSpec.shrinePlacement,
            seed,
          });
          expect(popA).toEqual(popB); // deterministic
          const reachable = reachableInstances(floor);
          const placed = popA.shrinePlacements ?? [];
          expect(placed.length).toBeGreaterThanOrEqual(1);
          expect(placed.length).toBe(Math.min(floor.rooms.length, 1 + extraShrines));
          const allowedShrines = new Set(liveTablesById[actTableId].entries.map((e) => e.refId));
          for (const sp of placed) {
            expect(reachable.has(sp.instanceId)).toBe(true);
            expect(allowedShrines.has(sp.shrineId)).toBe(true);
            expect(sp.tableId).toBe(actTableId);
          }
          // Act 1 never places shrine_forge_saint.
          if (floorNum <= 3) {
            expect(placed.every((sp) => sp.shrineId !== 'shrine_forge_saint')).toBe(true);
          }
        },
      ),
      { numRuns: 30 },
    );

    // Missing shrine table is caught cleanly by validateLevels.
    const badSpec = {
      ...liveBaseFloorSpec,
      shrinePlacement: { minPerFloor: 1, tableId: 'nonexistent_shrine_table', reachableFromStart: true, extraShrines: 0 },
    };
    const report = validateLevels({
      rooms: liveRooms.map((r) => ({ source: r.id, data: r })),
      specs: [{ source: 'bad_spec', data: badSpec }],
      tableIds: new Set(Object.keys(liveTablesById)),
    });
    expect(report.issues.some((i) => i.code === 'MISSING_TABLE_REF' && i.path === 'shrinePlacement.tableId')).toBe(true);
  });
});
