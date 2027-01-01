/**
 * NEXT-03 property tests: edge-socket runes (`rune_thief_twin` Copy, `rune_sorceress_echo` Echo,
 * `rune_warrior_whetstone` Grow), Ranger (`parry_deflect`, `tray_ranger_steady_guard`),
 * host flaw traits (`trait_frail`, `trait_reckless`, `trait_scarred_grip`),
 * and stackable Ghost Trait passives (`passive_warrior_tempered`, `passive_thief_opportunist`,
 * `passive_ranger_watchful`, `passive_sorceress_wards`).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { ContentEntrySchema, renderEntryRulesText } from '../src/content/index.ts';
import {
  DEFAULT_GRAVE_GOBLIN,
  confirmFightTurn,
  createFightState,
  createRunStreams,
  fromNumber,
  getEchoRuneConfig,
  getFixedHostByClass,
  getTwinMemoryConfig,
  getWhetstoneConfig,
  rollFightTurn,
  setFightTrays,
  toNumber,
  type ContentEntryLike,
  type FightHostConfig,
  type GhostPassiveId,
} from '../src/game/core/index.ts';

const entriesDir = resolve(import.meta.dirname, '..', 'content', 'entries');
const loadEntry = (id: string) =>
  ContentEntrySchema.parse(JSON.parse(readFileSync(resolve(entriesDir, `${id}.json`), 'utf8')));

describe('NEXT-03 edge-socket runes, Ranger, flaws, and stackable Ghost Traits', () => {
  it('migrated edge runes validate with structured rune field, render rules text, and have no player-facing Oath name', () => {
    const whetstone = loadEntry('rune_warrior_whetstone');
    const twin = loadEntry('rune_thief_twin');
    const echo = loadEntry('rune_sorceress_echo');

    expect(whetstone.rune).toEqual({
      socket: 'edge',
      effect: { kind: 'grow_die', facesPerHit: 1, maxGainsPerFight: 6 },
    });
    expect(twin.rune).toEqual({
      socket: 'edge',
      effect: { kind: 'copy_die', minFace: 5, copies: 1, maxCopiesPerTurn: 1 },
    });
    expect(echo.rune).toEqual({
      socket: 'edge',
      effect: { kind: 'echo_die', echoes: 1 },
    });
    expect(echo.name).not.toMatch(/\bOath\b/i);

    expect(renderEntryRulesText(whetstone).length).toBeGreaterThanOrEqual(1);
    expect(renderEntryRulesText(twin).length).toBeGreaterThanOrEqual(1);
    expect(renderEntryRulesText(echo).length).toBeGreaterThanOrEqual(1);

    const byId: Record<string, ContentEntryLike> = {
      rune_warrior_whetstone: whetstone as unknown as ContentEntryLike,
      rune_thief_twin: twin as unknown as ContentEntryLike,
      rune_sorceress_echo: echo as unknown as ContentEntryLike,
    };
    expect(getWhetstoneConfig(byId)).toEqual({ runeId: 'rune_warrior_whetstone', facesPerHit: 1, maxGainsPerFight: 6 });
    expect(getTwinMemoryConfig(byId)).toEqual({ runeId: 'rune_thief_twin', minFace: 5, copies: 1, maxCopiesPerTurn: 1 });
    expect(getEchoRuneConfig(byId)).toEqual({ runeId: 'rune_sorceress_echo', echoes: 1 });
  });

  it('Twin Memory copies at most 1 Memory Die when leftmost attack die >= 5, never cascades, and Echo doubles leftmost attack die before Blade Heat', async () => {
    await check(
      'runes.twinAndEchoBehavior',
      fc.property(
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 0, max: 10 }),
        (r0, r1, r2, heat) => {
          const rolls = [r0, r1, r2];
          let rollIdx = 0;
          const fixedRoll = () => fromNumber(rolls[rollIdx++ % rolls.length]);

          // Twin Memory check
          let twinState = createFightState({
            host: getFixedHostByClass('thief'),
            enemy: DEFAULT_GRAVE_GOBLIN,
            startingHeat: heat,
            edgeRuneId: 'rune_thief_twin',
            twinCopyMinFace: 5,
            twinMaxCopiesPerTurn: 1,
          });
          twinState = rollFightTurn(twinState, createRunStreams(1).dice, { rollDie: fixedRoll });
          twinState = setFightTrays(twinState, [2]); // dice 0 and 1 in attack, die 2 in parry
          const twinRes = confirmFightTurn(twinState);
          const expectedCopy = r0 >= 5 ? 1 : 0;
          expect(toNumber(twinRes.resolution.twinCopiesAdded!)).toBe(expectedCopy);
          expect(toNumber(twinRes.resolution.twinCopiesAdded!)).toBeLessThanOrEqual(1);

          // Echoing Pip check
          rollIdx = 0;
          let echoState = createFightState({
            host: getFixedHostByClass('thief'),
            enemy: DEFAULT_GRAVE_GOBLIN,
            startingHeat: heat,
            edgeRuneId: 'rune_sorceress_echo',
            echoCount: 1,
          });
          echoState = rollFightTurn(echoState, createRunStreams(1).dice, { rollDie: fixedRoll });
          echoState = setFightTrays(echoState, [2]);
          const echoRes = confirmFightTurn(echoState);
          expect(toNumber(echoRes.resolution.echoBonusDamage!)).toBe(r0);
          expect(toNumber(echoRes.resolution.baseAttack)).toBe(r0 + r1 + r0);
          expect(toNumber(echoRes.resolution.attackDamage)).toBe(
            Math.floor(((r0 + r1 + r0) * (10 + heat)) / 10),
          );
        },
      ),
    );
  });

  it('applies Ranger Deflect/Steady Guard, host flaw traits (Frail, Reckless, Scarred Grip), and stackable Ghost Traits', () => {
    // Ranger with Deflect (+2 parry total if >= 1 parry die) and Steady Guard (+1 per parry die).
    const rangerHost: FightHostConfig = {
      id: 'host_class_ranger',
      classId: 'ranger',
      name: 'Tamsin of the Fens',
      maxHp: fromNumber(10),
      ego: 2,
      mapDrive: 5,
      parryStyle: 'parry_deflect',
      trayBonus: 'tray_ranger_steady_guard',
      traits: [],
    };
    let s = createFightState({ host: rangerHost, enemy: DEFAULT_GRAVE_GOBLIN });
    s = rollFightTurn(s, createRunStreams(1).dice, { rollDie: () => fromNumber(1) });
    // Single 1 in parry tray -> 1 + 1 (Steady Guard) + 2 (Deflect) = 4 -> exact full parry against Stab 4!
    s = setFightTrays(s, [0]);
    const rangerRes = confirmFightTurn(s).resolution;
    expect(toNumber(rangerRes.parryTotal)).toBe(4);
    expect(rangerRes.fullParry).toBe(true);
    expect(toNumber(rangerRes.diceAdded)).toBe(1);

    // Flaw traits: Frail (-3 HP), Reckless (+1 overflow), Scarred Grip (+1 steel damage when absorbed > 0).
    const flawedHost: FightHostConfig = {
      ...getFixedHostByClass('warrior'),
      traits: ['trait_frail', 'trait_reckless', 'trait_scarred_grip'],
    };
    let f = createFightState({ host: flawedHost, enemy: DEFAULT_GRAVE_GOBLIN });
    expect(toNumber(f.hostMaxHp)).toBe(9); // 12 - 3
    f = rollFightTurn(f, createRunStreams(1).dice, { rollDie: () => fromNumber(2) });
    f = setFightTrays(f, [0]); // parry 2 vs Stab 4 -> absorbed 2, overflow 2
    const flawRes = confirmFightTurn(f).resolution;
    expect(toNumber(flawRes.steelLost)).toBe(3); // 2 + 1 Scarred Grip
    expect(toNumber(flawRes.overflow)).toBe(3); // 2 + 1 Reckless
    expect(toNumber(flawRes.hostHpAfter)).toBe(6); // 9 - 3

    // Stacked Ghost Traits: 2x Tempered (+4 steel on win), 2x Opportunist (+2 kill dice),
    // 2x Watchful (+2 full parry dice), 2x Warding Memory (-2 steel damage, min 0).
    const stackedGhosts: GhostPassiveId[] = [
      'passive_warrior_tempered',
      'passive_warrior_tempered',
      'passive_thief_opportunist',
      'passive_thief_opportunist',
      'passive_ranger_watchful',
      'passive_ranger_watchful',
      'passive_sorceress_wards',
      'passive_sorceress_wards',
    ];
    let g = createFightState({
      host: getFixedHostByClass('warrior'),
      enemy: DEFAULT_GRAVE_GOBLIN,
      startingSteel: 30,
      ghostTraitPassives: stackedGhosts,
    });
    g = rollFightTurn(g, createRunStreams(1).dice, { rollDie: () => fromNumber(4) });
    g = setFightTrays(g, [0]); // Full parry 4 vs Stab 4
    const gParry = confirmFightTurn(g);
    expect(gParry.resolution.fullParry).toBe(true);
    expect(toNumber(gParry.resolution.steelLost)).toBe(2); // 4 absorbed - 2 Warding Memory stacks
    expect(toNumber(gParry.resolution.diceAdded)).toBe(3); // 1 base + 2 Watchful stacks

    // Kill with 2x Tempered + 2x Opportunist:
    let gKill = createFightState({
      host: getFixedHostByClass('warrior'),
      enemy: { ...DEFAULT_GRAVE_GOBLIN, maxHp: fromNumber(5) },
      startingSteel: 30,
      ghostTraitPassives: stackedGhosts,
    });
    gKill = rollFightTurn(gKill, createRunStreams(1).dice, { rollDie: () => fromNumber(4) });
    const gWin = confirmFightTurn(gKill);
    expect(gWin.resolution.enemyDied).toBe(true);
    expect(toNumber(gWin.resolution.steelAfter)).toBe(34); // 30 + 4 from 2x Tempered
    expect(toNumber(gWin.resolution.diceAdded)).toBe(3); // 1 base + 2 Opportunist stacks
  });
});
