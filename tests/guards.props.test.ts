/**
 * ENG-G1 & QA-G1 property tests: Sword guards, alignment-band forge events at
 * floors 4 & 7, and guard effect hooks (Chapel Cross, Coiled Serpents, Night-bird Wings).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { ContentEntrySchema, WeightedTableSchema } from '../src/content/schemas.ts';
import {
  DEFAULT_ACID_OOZE,
  DEFAULT_GRAVE_GOBLIN,
  confirmFightTurn,
  createFightState,
  createRunStreams,
  enterFloorMode,
  fromNumber,
  generateHost,
  getFixedHostByClass,
  getGuardConfig,
  getGuardForgeRule,
  resolveGuardForge,
  rollFightTurn,
  setFightTrays,
  toNumber,
  type GuardContentEntryLike,
  type GuardId,
  type HostEntryLike,
  type HostGeneratorContent,
  type HostTableLike,
} from '../src/game/core/index.ts';
import { loadContentSources } from '../tools/core/contentStore.ts';
import { createDefaultToolContext } from '../tools/core/index.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const toolCtx = createDefaultToolContext({ repoRoot });

let guardEntries: Record<string, GuardContentEntryLike>;
let hostContent: HostGeneratorContent;

beforeAll(async () => {
  const entriesDir = resolve(repoRoot, 'content', 'entries');
  const loadGuard = (id: string) =>
    JSON.parse(readFileSync(resolve(entriesDir, `${id}.json`), 'utf8')) as GuardContentEntryLike;

  guardEntries = {
    guard_plain: loadGuard('guard_plain'),
    guard_chapel_cross: loadGuard('guard_chapel_cross'),
    guard_coiled_serpents: loadGuard('guard_coiled_serpents'),
    guard_nightbird_wings: loadGuard('guard_nightbird_wings'),
    forge_floor_4: loadGuard('forge_floor_4'),
    forge_floor_7: loadGuard('forge_floor_7'),
  };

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
  hostContent = { tablesById, entriesById };
});

describe('ENG-G1 & QA-G1 Sword Guards & Forge Events', () => {
  it('reads guard parameters and floor 4/7 forge thresholds from live content entries', () => {
    expect(getGuardConfig('guard_plain', guardEntries)).toMatchObject({
      parrySteelReduction: 0,
      bladeHeatMultiplier: 1,
      floorModeCandidates: 3,
    });
    expect(getGuardConfig('guard_chapel_cross', guardEntries)).toMatchObject({
      parrySteelReduction: 1,
      bladeHeatMultiplier: 1,
      floorModeCandidates: 3,
    });
    expect(getGuardConfig('guard_coiled_serpents', guardEntries)).toMatchObject({
      parrySteelReduction: 0,
      bladeHeatMultiplier: 2,
      floorModeCandidates: 3,
    });
    expect(getGuardConfig('guard_nightbird_wings', guardEntries)).toMatchObject({
      parrySteelReduction: 0,
      bladeHeatMultiplier: 1,
      floorModeCandidates: 4,
    });

    const f4 = getGuardForgeRule(4, guardEntries)!;
    expect(f4.vowAlignmentMin).toBe(3);
    expect(f4.devourAlignmentMax).toBe(-3);
    expect(f4.steelRepair).toBe(0);

    const f7 = getGuardForgeRule(7, guardEntries)!;
    expect(f7.vowAlignmentMin).toBe(4);
    expect(f7.devourAlignmentMax).toBe(-4);
    expect(f7.allowOrnateFlip).toBe(true);
    expect(f7.steelRepair).toBe(0);
    expect(getGuardForgeRule(1, guardEntries)).toBeNull();
  });

  it('QA-G1: 100% of runs reaching floor 4 change off guard_plain and every forge matches alignment bands deterministically', async () => {
    await check(
      'guards.forgeAlignmentBands',
      fc.property(
        fc.integer({ min: -10, max: 10 }),
        fc.integer({ min: -10, max: 10 }),
        (alignFloor4, alignFloor7) => {
          // Floors 1..3 never forge.
          for (const floor of [1, 2, 3]) {
            const unchanged = resolveGuardForge({
              floor,
              alignment: alignFloor4,
              currentGuard: 'guard_plain',
              entriesById: guardEntries,
            });
            expect(unchanged.forged).toBe(false);
            expect(unchanged.nextGuard).toBe('guard_plain');
          }

          // Floor 4: 100% of runs leave guard_plain and match alignment band.
          const r4A = resolveGuardForge({
            floor: 4,
            alignment: alignFloor4,
            currentGuard: 'guard_plain',
            entriesById: guardEntries,
          });
          const r4B = resolveGuardForge({
            floor: 4,
            alignment: alignFloor4,
            currentGuard: 'guard_plain',
            entriesById: guardEntries,
          });
          expect(r4A).toEqual(r4B);
          expect(r4A.forged).toBe(true);
          expect(r4A.steelRepair).toBe(0);
          expect(r4A.nextGuard).not.toBe('guard_plain');

          if (alignFloor4 >= 3) {
            expect(r4A.nextGuard).toBe('guard_chapel_cross');
            expect(r4A.band).toBe('vow');
          } else if (alignFloor4 <= -3) {
            expect(r4A.nextGuard).toBe('guard_coiled_serpents');
            expect(r4A.band).toBe('devour');
          } else {
            expect(r4A.nextGuard).toBe('guard_nightbird_wings');
            expect(r4A.band).toBe('mixed');
          }

          // Floor 7: deterministic re-forge at ±4 thresholds, never returns to plain.
          const r7 = resolveGuardForge({
            floor: 7,
            alignment: alignFloor7,
            currentGuard: r4A.nextGuard,
            entriesById: guardEntries,
          });
          expect(r7.forged).toBe(true);
          expect(r7.steelRepair).toBe(0);
          expect(r7.nextGuard).not.toBe('guard_plain');
          if (alignFloor7 >= 4) {
            expect(r7.nextGuard).toBe('guard_chapel_cross');
          } else if (alignFloor7 <= -4) {
            expect(r7.nextGuard).toBe('guard_coiled_serpents');
          } else {
            expect(r7.nextGuard).toBe('guard_nightbird_wings');
          }
        },
      ),
    );
  });

  it('QA-G1: enforces Chapel Cross relief, Coiled Serpents 2x Blade Heat bound, and Night-bird Wings 4 Floor Mode candidates', async () => {
    await check(
      'guards.combatAndFloorModeEffects',
      fc.property(
        fc.integer({ min: 1, max: 20_000 }),
        fc.constantFrom<GuardId>(
          'guard_plain',
          'guard_chapel_cross',
          'guard_coiled_serpents',
          'guard_nightbird_wings',
        ),
        fc.integer({ min: 0, max: 7 }),
        (seed, guardId, parryMask) => {
          const streams = createRunStreams(seed);
          let state = createFightState({
            host: getFixedHostByClass('warrior'),
            enemy: DEFAULT_GRAVE_GOBLIN,
            guardId,
          });
          state = rollFightTurn(state, streams.dice);
          const parryIndices: number[] = [];
          for (let i = 0; i < state.dice.length; i += 1) {
            if ((parryMask & (1 << i)) !== 0) parryIndices.push(i);
          }
          state = setFightTrays(state, parryIndices);
          const { resolution } = confirmFightTurn(state);

          if (!resolution.enemyDied) {
            const absorbed = toNumber(resolution.absorbed);
            const steelLost = toNumber(resolution.steelLost);
            const heatAfter = toNumber(resolution.bladeHeatAfter);

            // Chapel Cross reduces parry steel loss by 1 (min 0).
            if (guardId === 'guard_chapel_cross') {
              expect(steelLost).toBe(Math.max(0, absorbed - 1));
            } else {
              expect(steelLost).toBe(absorbed);
            }

            // SLICE.md §10 guard invariant: Blade Heat never exceeds 2x steelLost,
            // and ONLY guard_coiled_serpents allows 2x.
            expect(heatAfter).toBeLessThanOrEqual(steelLost * 2);
            if (guardId === 'guard_coiled_serpents') {
              expect(heatAfter).toBe(steelLost * 2);
            } else {
              expect(heatAfter).toBe(steelLost);
            }
          }
        },
      ),
    );

    // Chapel Cross must NOT reduce unblockable Acid steel damage.
    const acidStreams = createRunStreams(9);
    let acidState = createFightState({
      host: getFixedHostByClass('warrior'),
      enemy: DEFAULT_ACID_OOZE,
      guardId: 'guard_chapel_cross',
    });
    acidState = rollFightTurn(acidState, acidStreams.dice);
    acidState = setFightTrays(acidState, [0, 1, 2]);
    const acidRes = confirmFightTurn(acidState).resolution;
    expect(toNumber(acidRes.steelLost)).toBe(3);

    // Night-bird Wings offers 4 distinct Floor Mode candidates.
    const deadHost = generateHost(19, 0, hostContent);
    const fm = enterFloorMode({
      seed: 19,
      deadHost,
      steel: fromNumber(25),
      dice: [{ id: 1, faces: fromNumber(6), rolledValue: null, tray: 'attack' }],
      edgeRuneId: null,
      deathNotches: 0,
      ghostTraits: [],
      nextCandidateIndex: 3,
      guardId: 'guard_nightbird_wings',
      content: hostContent,
    });
    expect(fm.floorMode.candidates.length).toBe(4);
    expect(new Set(fm.floorMode.candidates.map((c) => c.name)).size).toBe(4);
  });
});
