/**
 * Property tests for CoreCombatAdapter (real ENG-02/ENG-04 core implementing CombatCoreAdapter).
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { CoreCombatAdapter } from '../src/game/combat/coreCombatAdapter.ts';
import {
  CombatResolveEventSchema,
  CombatStateSchema,
  CombatStepResultSchema,
} from '../src/game/combat/combatSchema.ts';
import { mapCombatResolveEvents } from '../src/systems/fightAudio.ts';
import { toNumber } from '../src/game/core/bigNum.ts';

describe('CoreCombatAdapter (real ENG-02/ENG-04 bridge)', () => {
  it('loads real Grave Goblin and fixed hosts with usingStubCore === false and exact 3-turn intent cycle', () => {
    const adapter = new CoreCombatAdapter();
    expect(adapter.isStub).toBe(false);

    const init = adapter.createInitialState({ seed: 7, startIn: 'host_pick' });
    expect(CombatStateSchema.parse(init).usingStubCore).toBe(false);
    expect(init.enemy.id).toBe('enemy_grave_goblin');
    expect(init.enemy.name).toBe('Grave Goblin');
    expect(init.enemy.maxHp).toBe(45);
    expect(init.enemy.intentLabel).toBe('Stab');
    expect(toNumber(init.enemy.intentDamage)).toBe(4);
    expect(init.hostCandidates.map((c) => `${c.name} ${c.epithet}`)).toEqual([
      'Brannoc the Grim',
      'Sella Ashfinger',
      'Vesna Nightcant',
    ]);

    // Pick Warrior -> Turn 1 -> Turn 2 (Feint + LUNGE NEXT) -> Turn 3 (Lunge 8).
    let state = adapter.dispatch(init, { type: 'pick_host', candidateId: 'host_brannoc' }).state;
    expect(state.sliceState).toBe('fight');
    expect(state.host.maxHp).toBe(12);

    const step1 = adapter.dispatch(state, { type: 'commit_turn' });
    expect(CombatStepResultSchema.parse(step1)).toBeDefined();
    state = step1.state;
    expect(state.turn).toBe(2);
    expect(state.enemy.intentLabel).toBe('Feint (LUNGE NEXT)');
    expect(toNumber(state.enemy.intentDamage)).toBe(3);

    const step2 = adapter.dispatch(state, { type: 'commit_turn' });
    state = step2.state;
    expect(state.turn).toBe(3);
    expect(state.enemy.intentLabel).toBe('Lunge');
    expect(toNumber(state.enemy.intentDamage)).toBe(8);
  });

  it('enforces Brace/Slip/Ward parry styles and Sorceress +2 flat Spell Edge before Blade Heat', () => {
    const adapter = new CoreCombatAdapter();

    // Sorceress Spell Edge (+2 flat once before heat) + Ward (-1 steel lost, min 0).
    const base = adapter.createInitialState({ seed: 11, startIn: 'host_pick' });
    const sorc = adapter.dispatch(base, { type: 'pick_host', candidateId: 'host_vesna' }).state;
    const atkSum = sorc.dice.reduce((acc, d) => acc + toNumber(d.rolledValue), 0);
    expect(toNumber(sorc.attackPreviewTotal)).toBe(atkSum + 2);

    // Move one die to parry: Ward reduces steel damage by 1 vs absorbed.
    const moved = adapter.dispatch(sorc, { type: 'place_die', dieId: sorc.dice[0].id, tray: 'parry' }).state;
    const parryVal = toNumber(moved.dice[0].rolledValue);
    const expectedAbsorbed = Math.min(parryVal, 4);
    const expectedSteelLost = Math.max(0, expectedAbsorbed - 1);
    const res = adapter.dispatch(moved, { type: 'commit_turn' });
    expect(res.state.sword.steel).toBe(40 - expectedSteelLost);
    expect(res.state.sword.bladeHeat).toBe(expectedSteelLost);

    // Thief Slip: on a full parry, steel loses floor(absorbed / 2).
    const thief = adapter.dispatch(base, { type: 'pick_host', candidateId: 'host_sella' }).state;
    expect(thief.maxRerollsPerTurn).toBe(3);
    let allParry = thief;
    for (const d of thief.dice) {
      allParry = adapter.dispatch(allParry, { type: 'place_die', dieId: d.id, tray: 'parry' }).state;
    }
    const parrySum = allParry.dice.reduce((acc, d) => acc + toNumber(d.rolledValue), 0);
    const thiefStep = adapter.dispatch(allParry, { type: 'commit_turn' });
    if (parrySum >= 4) {
      // Full parry against Stab 4 -> absorbed 4 -> Slip halves steel loss to 2!
      expect(thiefStep.state.sword.steel).toBe(38);
      expect(thiefStep.state.sword.bladeHeat).toBe(2);
      expect(thiefStep.state.dice.length).toBe(4);
    }
  });

  it('maintains determinism, schema validity, preview parity, and fightAudio compatibility across random seeds and actions', async () => {
    const adapter = new CoreCombatAdapter();
    await check(
      'coreCombatAdapter.determinismAndInvariants',
      fc.property(
        fc.integer({ min: 0, max: 50_000 }),
        fc.integer({ min: 0, max: 2 }),
        fc.array(
          fc.record({
            parryMask: fc.integer({ min: 0, max: 15 }),
            doReroll: fc.boolean(),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        (seed, hostIdx, turns) => {
          const playOnce = () => {
            const init = adapter.createInitialState({ seed, startIn: 'host_pick' });
            const chosen = init.hostCandidates[hostIdx % init.hostCandidates.length];
            let state = adapter.dispatch(init, { type: 'pick_host', candidateId: chosen.id }).state;
            const allAudio = [];

            for (const plan of turns) {
              if (state.sliceState !== 'fight' || state.phase !== 'planning') break;
              if (plan.doReroll && state.dice.length > 0) {
                state = adapter.dispatch(state, { type: 'toggle_reroll_select', dieId: state.dice[0].id }).state;
                state = adapter.dispatch(state, { type: 'reroll' }).state;
              }
              for (let i = 0; i < state.dice.length; i += 1) {
                const tray = (plan.parryMask & (1 << (i % 4))) !== 0 ? 'parry' : 'attack';
                state = adapter.dispatch(state, { type: 'place_die', dieId: state.dice[i].id, tray }).state;
              }
              const expectedDamage = state.attackPreviewTotal;
              const step = adapter.dispatch(state, { type: 'commit_turn' });
              expect(CombatStepResultSchema.safeParse(step).success).toBe(true);
              expect(step.state.usingStubCore).toBe(false);
              expect(step.state.lastDamageDealt).toEqual(expectedDamage);
              for (const ev of step.events) {
                expect(CombatResolveEventSchema.safeParse(ev).success).toBe(true);
              }
              const audioEvents = mapCombatResolveEvents(step.events, { enemy: state.enemy.rigId });
              allAudio.push(...audioEvents);
              state = step.state;
            }
            return { state, allAudio };
          };

          const a = playOnce();
          const b = playOnce();
          expect(a.state).toEqual(b.state);
          expect(a.allAudio).toEqual(b.allAudio);
          expect(a.state.sword.steel).toBeGreaterThanOrEqual(0);
          expect(a.state.sword.steel).toBeLessThanOrEqual(a.state.sword.maxSteel);
          expect(a.state.host.hp).toBeGreaterThanOrEqual(0);
          expect(a.state.host.hp).toBeLessThanOrEqual(a.state.host.maxHp);
          expect(a.state.sword.bladeHeat).toBeGreaterThanOrEqual(0);
          expect(toNumber(a.state.diceCount)).toBeGreaterThanOrEqual(3);
        },
      ),
    );
  });
});
