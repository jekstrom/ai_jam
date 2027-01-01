/**
 * Validation & QA fuzz invariant tests (docs/ENEMY_EFFECTS.md §§6, 10, 11 & docs/CONCEPT.md)
 * for the complete Act 1-3 Enemy & Multi-Body Encounter Catalog + 3 Multi-Phase Act Keeper Bosses.
 */
import { describe, expect, it } from 'vitest';
import { SeededRng } from '../src/engine/rng.ts';
import {
  MAX_TELEGRAPH_BADGES,
  buildIntentTelegraph,
  normalizeEnemyPattern,
  normalizeLegacyIntent,
  renderEnemyEffectText,
  type EnemyMoveIntent,
} from '../src/content/enemyEffectsSchema.ts';
import {
  ACT_ENCOUNTER_DRAFTS,
  ACT_ENEMY_DRAFTS,
  ACT_ENEMY_ROSTER_BY_ID,
  BOSS_ACT_1_BARROW_WARDEN,
  BOSS_ACT_2_RUST_KING,
  BOSS_ACT_3_SEALED_THRONE,
  ENCOUNTER_FLAYED_HOUNDS,
  ENCOUNTER_TWIN_HEADSMEN,
  FIXED_HOSTS,
  HARD_MAX_ENCOUNTER_BODIES,
  assignEncounterTrays,
  beginEncounterTurn,
  compareBigNum,
  createEncounterFightState,
  fromNumber,
  getActKeeperBoss,
  getActiveDice,
  getAliveBodies,
  normalizeBigNum,
  rerollEncounterDice,
  resolveEncounterTurn,
  selectActEnemiesForFloor,
  toNumber,
  validateActEnemyCatalog,
  type EncounterFightState,
} from '../src/game/core/index.ts';

function collectPatternIntents(enemy: (typeof ACT_ENEMY_DRAFTS)[number]): EnemyMoveIntent[] {
  const pat = normalizeEnemyPattern(enemy.enemy);
  if (pat.kind === 'cycle') return pat.intents;
  if (pat.kind === 'weighted') return pat.entries.map((e) => e.intent);
  if (pat.kind === 'conditional') return [...pat.rules.map((r) => r.intent), pat.fallback];
  return [pat.chargeIntent, pat.payoffIntent, ...(pat.afterIntent ? [pat.afterIntent] : [])];
}

function runSensibleBot(initial: EncounterFightState, seed: number, maxTurns: number): EncounterFightState {
  const rng = new SeededRng(seed);
  let state = initial;

  for (let turn = 0; turn < maxTurns; turn += 1) {
    if (state.outcome !== 'ongoing') break;
    state = beginEncounterTurn(state, rng);
    if (state.outcome !== 'ongoing') break;

    const alive = getAliveBodies(state);
    const hasReflect = alive.some((b) =>
      (b.revealedIntent?.effects ?? []).some((e) => e.kind === 'reflect' && e.condition === 'emptyParryTray'),
    );
    const hasRerollTax = alive.some((b) => b.config.auras.some((a) => a.kind === 'rerollCost'));

    // Reroll cursed/absorbed/low dice when safe.
    if (!hasRerollTax && state.rerollLimit > 0 && !state.rerollUsed) {
      const absorbFaces = new Set<number>();
      for (const b of alive) {
        for (const a of b.config.auras) {
          if (a.kind === 'absorbRolledFace') absorbFaces.add(a.faceValue);
        }
      }
      const rerollIds: number[] = [];
      for (const d of getActiveDice(state)) {
        if (d.boundTurns > 0 || d.petrifiedTurns !== 0) continue;
        const val = d.rolledValue ? toNumber(d.rolledValue) : 0;
        if (
          state.activeCurseFaces.includes(val) ||
          absorbFaces.has(val) ||
          val <= 2
        ) {
          rerollIds.push(d.id);
        }
      }
      if (rerollIds.length > 0) {
        state = rerollEncounterDice(state, rerollIds.slice(0, state.rerollLimit), rng);
        if (state.outcome !== 'ongoing') break;
      }
    }

    const active = getActiveDice(state);
    let parryIds: number[] = [];
    if (!hasReflect && active.length >= 2) {
      const sorted = active
        .map((d) => ({ id: d.id, val: d.rolledValue ? toNumber(d.rolledValue) : 0 }))
        .sort((a, b) => b.val - a.val);
      const hp = toNumber(state.hostHp);
      const steel = toNumber(state.steel);
      // Avoid healing Black Abbess on even parries if possible; otherwise parry with 1-2 dice when threatened.
      const evenHeal = alive.some((b) =>
        b.config.auras.some((a) => a.kind === 'healOnParryParity' && a.parity === 'even'),
      );
      const candidates = evenHeal ? sorted.filter((d) => d.val % 2 === 1) : sorted;
      if (hp <= 9 && steel > 10 && candidates.length > 0) {
        parryIds = candidates.slice(0, Math.min(2, active.length - 1)).map((d) => d.id);
      } else if (hp <= 14 && steel > 16 && candidates.length > 0) {
        parryIds = [candidates[0].id];
      }
    }

    state = assignEncounterTrays(state, parryIds);
    state = resolveEncounterTurn(state, rng);
  }

  return state;
}

describe('Complete Act 1-3 Enemy Roster, Multi-Body Encounters & 3 Multi-Phase Act Keeper Bosses', () => {
  it('validates the entire catalog with 0 errors, <= 3 telegraph badges per intent, and deterministic rules text', () => {
    const report = validateActEnemyCatalog();
    expect(report.valid).toBe(true);
    expect(report.issues).toEqual([]);
    expect(ACT_ENEMY_DRAFTS.length).toBeGreaterThanOrEqual(25);
    expect(ACT_ENCOUNTER_DRAFTS.length).toBeGreaterThanOrEqual(2);

    for (const enemy of ACT_ENEMY_DRAFTS) {
      const intents = collectPatternIntents(enemy);
      expect(intents.length).toBeGreaterThanOrEqual(1);
      for (const intent of intents) {
        const effects = normalizeLegacyIntent(intent, enemy.enemy.target);
        const badges = buildIntentTelegraph(effects);
        expect(badges.length).toBeGreaterThanOrEqual(1);
        expect(badges.length).toBeLessThanOrEqual(MAX_TELEGRAPH_BADGES);
        for (const eff of effects) {
          expect(renderEnemyEffectText(eff).length).toBeGreaterThan(5);
        }
      }
      for (const aura of enemy.enemy.auras) {
        expect(renderEnemyEffectText(aura).length).toBeGreaterThan(5);
      }
      for (const trig of enemy.enemy.triggers) {
        for (const eff of trig.effects) {
          expect(renderEnemyEffectText(eff).length).toBeGreaterThan(5);
        }
      }
    }

    // Floor queries return eligible non-summon enemies for each act, and keepers map to Floors 3/6/9.
    expect(selectActEnemiesForFloor(1, 2).length).toBeGreaterThanOrEqual(3);
    expect(selectActEnemiesForFloor(2, 5).length).toBeGreaterThanOrEqual(4);
    expect(selectActEnemiesForFloor(3, 8, { includeOptional: true }).length).toBeGreaterThanOrEqual(4);
    expect(getActKeeperBoss(1).id).toBe(BOSS_ACT_1_BARROW_WARDEN.id);
    expect(getActKeeperBoss(2).id).toBe(BOSS_ACT_2_RUST_KING.id);
    expect(getActKeeperBoss(3).id).toBe(BOSS_ACT_3_SEALED_THRONE.id);
  });

  it('satisfies QA invariants 1-6 & 8 across every non-summon enemy and multi-body encounter in Acts 1-3', () => {
    const warrior = { ...FIXED_HOSTS[0], maxHp: fromNumber(18) };

    for (const enemy of ACT_ENEMY_DRAFTS) {
      if (enemy.tier === 'summon' || enemy.tier === 'boss') continue;
      const act = enemy.acts[0];
      const expectedDice = act === 1 ? 4 : act === 2 ? 6 : 8;
      const expectedFaces = act === 1 ? 6 : act === 2 ? 8 : 10;
      const turnCap = enemy.tier === 'regular' ? 10 : 14;
      let wins = 0;

      for (let seed = 1; seed <= 6; seed += 1) {
        const init = createEncounterFightState({
          host: warrior,
          roster: ACT_ENEMY_ROSTER_BY_ID,
          enemy,
          startingDiceCount: expectedDice,
          startingDieFaces: expectedFaces,
          startingSteel: 60,
          maxSteel: 60,
          ownedDiceCountOverride: act === 3 ? normalizeBigNum(1, 100) : fromNumber(expectedDice),
          alignment: act === 3 ? -6 : 0,
          sockets: ['rune_warrior_whetstone', 'rune_pommel_median'],
        });
        const endA = runSensibleBot(init, seed * 31, turnCap);
        const endB = runSensibleBot(init, seed * 31, turnCap);

        // Invariant 5: Strict determinism
        expect(endA.outcome).toBe(endB.outcome);
        expect(endA.turn).toBe(endB.turn);
        expect(endA.steel).toEqual(endB.steel);
        expect(endA.hostHp).toEqual(endB.hostHp);

        // Invariant 1: No negative resources & min faces >= 2
        expect(compareBigNum(endA.steel, fromNumber(0))).toBeGreaterThanOrEqual(0);
        expect(compareBigNum(endA.hostHp, fromNumber(0))).toBeGreaterThanOrEqual(0);
        for (const d of endA.dice) {
          expect(toNumber(d.faces)).toBeGreaterThanOrEqual(2);
        }
        // Invariant 3: Body cap holds
        expect(endA.bodies.length).toBeLessThanOrEqual(HARD_MAX_ENCOUNTER_BODIES);
        for (const b of endA.bodies) {
          expect(compareBigNum(b.hp, fromNumber(0))).toBeGreaterThanOrEqual(0);
          expect(compareBigNum(b.armor, fromNumber(0))).toBeGreaterThanOrEqual(0);
        }

        if (endA.outcome === 'victory') {
          wins += 1;
          // Invariant 2: All swallowed dice returned on victory
          expect(endA.swallowedDice.length).toBe(0);
          // All rusted sockets restored on victory
          expect(endA.sockets.filter((s) => s.rustedByBodyId !== null).length).toBe(0);
        }
      }

      expect(wins, `Expected ${enemy.id} (${enemy.tier}, Act ${act}) to be winnable`).toBeGreaterThanOrEqual(4);
    }

    // Multi-body encounters: Flayed Hounds & Twin Headsmen
    for (const encounter of [ENCOUNTER_FLAYED_HOUNDS, ENCOUNTER_TWIN_HEADSMEN]) {
      const act = encounter.acts[0];
      const init = createEncounterFightState({
        host: warrior,
        roster: ACT_ENEMY_ROSTER_BY_ID,
        encounter,
        startingDiceCount: act === 1 ? 5 : 7,
        startingDieFaces: act === 1 ? 6 : 10,
        startingSteel: 60,
        maxSteel: 60,
      });
      const end = runSensibleBot(init, 777, 14);
      expect(end.outcome).toBe('victory');
      expect(end.bodies.length).toBeLessThanOrEqual(HARD_MAX_ENCOUNTER_BODIES);
    }
  });

  it('runs all 3 multi-phase Act Keeper Bosses including Act 3 Vow/Mixed/Devour alignment forms and 1e100 dice pools', () => {
    const hero = { ...FIXED_HOSTS[0], maxHp: fromNumber(26) };

    // Act 1 Boss (Floor 3): The Barrow Warden -> triggers Phase 2 cage below 50% HP and is winnable
    const wardenInit = createEncounterFightState({
      host: hero,
      roster: ACT_ENEMY_ROSTER_BY_ID,
      enemy: BOSS_ACT_1_BARROW_WARDEN,
      startingDiceCount: 6,
      startingDieFaces: 8,
      startingSteel: 55,
      maxSteel: 55,
    });
    const wardenEnd = runSensibleBot(wardenInit, 101, 14);
    expect(wardenEnd.outcome).toBe('victory');

    // Act 2 Boss (Floor 6): The Rust King -> triggers Phase 2 swallowDie & returns swallowed die with +4 faces on death!
    const rustInit = createEncounterFightState({
      host: hero,
      roster: ACT_ENEMY_ROSTER_BY_ID,
      enemy: BOSS_ACT_2_RUST_KING,
      startingDiceCount: 8,
      startingDieFaces: 12,
      startingSteel: 65,
      maxSteel: 65,
      ownedDiceCountOverride: fromNumber(48000),
      sockets: ['rune_warrior_whetstone', 'rune_pommel_median'],
    });
    const rustEnd = runSensibleBot(rustInit, 202, 16);
    expect(rustEnd.outcome).toBe('victory');
    expect(rustEnd.swallowedDice.length).toBe(0);
    expect(rustEnd.sockets.filter((s) => s.rustedByBodyId !== null).length).toBe(0);

    // Act 3 Final Boss (Floor 9): The Oath-Breaker -> shifts intent across Vow (+6), Mixed (0), and Devour (-6) alignments!
    const alignmentExpectations: Array<{ alignment: number; expectedIntent: string }> = [
      { alignment: 6, expectedIntent: 'Vow Trial' },
      { alignment: 0, expectedIntent: 'Shattered Memory' },
      { alignment: -6, expectedIntent: 'Devour Reckoning' },
    ];
    for (const { alignment, expectedIntent } of alignmentExpectations) {
      const throneInit = createEncounterFightState({
        host: { ...hero, maxHp: fromNumber(32) },
        roster: ACT_ENEMY_ROSTER_BY_ID,
        enemy: BOSS_ACT_3_SEALED_THRONE,
        startingDiceCount: 9,
        startingDieFaces: 14,
        startingSteel: 75,
        maxSteel: 75,
        ownedDiceCountOverride: normalizeBigNum(1, 100),
        alignment,
      });
      const turn1 = beginEncounterTurn(throneInit, new SeededRng(303));
      expect(turn1.bodies[0].revealedIntent?.name).toBe(expectedIntent);

      const throneEnd = runSensibleBot(throneInit, 303, 18);
      expect(throneEnd.outcome).toBe('victory');
      expect(throneEnd.bodies.length).toBeLessThanOrEqual(HARD_MAX_ENCOUNTER_BODIES);
    }
  });
});
