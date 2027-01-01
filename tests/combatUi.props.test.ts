import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { UiPartsSchema, buttonStateFrameName } from '../src/ui/uiPartsSchema.ts';
import { CombatStateSchema } from '../src/game/combat/combatSchema.ts';
import { StubCombatCoreAdapter, computeWearStage } from '../src/game/combat/combatAdapter.ts';
import { toNumber } from '../src/game/core/bigNum.ts';

describe('UI parts schema and combat state invariants', () => {
  it('validates UiPartsSchema frames and button state suffixes', () => {
    void fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 64 }),
        fc.integer({ min: 0, max: 64 }),
        fc.integer({ min: 0, max: 64 }),
        fc.integer({ min: 0, max: 64 }),
        fc.constantFrom<'stretch' | 'tile'>('stretch', 'tile'),
        fc.constantFrom<'x' | 'y'>('x', 'y'),
        (left, top, right, bottom, fill, axis) => {
          const doc = {
            schemaVersion: 1 as const,
            atlas: 'public/assets/ui/ui_atlas.json',
            scale: 2,
            frames: {
              bar_test: {
                slice: { left, top, right, bottom },
                fill,
                axis,
                fillInset: { l: 2, t: 2, r: 2, b: 2 },
                capFrame: 'bar_test_cap',
                ghostFrame: 'bar_test_ghost',
              },
            },
          };
          const parsed = UiPartsSchema.parse(doc);
          expect(parsed.frames.bar_test.fill).toBe(fill);
          expect(buttonStateFrameName('btn_reroll', 'focus')).toBe('btn_reroll_focus');
          expect(buttonStateFrameName('btn_reroll', 'disabled')).toBe('btn_reroll_disabled');
        },
      ),
      { numRuns: 50 },
    );
  });

  it('produces deterministic, schema-valid combat states and bounded wear stages', () => {
    const adapter = new StubCombatCoreAdapter();
    void fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100000 }),
        fc.integer({ min: 0, max: 2 }),
        (seed, parryIndex) => {
          const s1 = adapter.createInitialState({ seed, startIn: 'fight' });
          const s2 = adapter.createInitialState({ seed, startIn: 'fight' });
          expect(CombatStateSchema.parse(s1)).toEqual(s2);
          expect(s1.hostCandidates.length).toBe(3);

          const dieToMove = s1.dice[parryIndex % s1.dice.length];
          const moved = adapter.dispatch(s1, { type: 'place_die', dieId: dieToMove.id, tray: 'parry' }).state;
          expect(moved.dice.find((d) => d.id === dieToMove.id)?.tray).toBe('parry');

          const resolved = adapter.dispatch(moved, { type: 'commit_turn' });
          expect(CombatStateSchema.parse(resolved.state)).toBeDefined();
          expect(resolved.events.length).toBeGreaterThan(0);
          expect(resolved.state.sword.steel).toBeGreaterThanOrEqual(0);
          expect(resolved.state.sword.steel).toBeLessThanOrEqual(resolved.state.sword.maxSteel);
          expect(resolved.state.host.hp).toBeGreaterThanOrEqual(0);
          expect(resolved.state.sword.bladeHeat).toBeGreaterThanOrEqual(0);
          expect(toNumber(resolved.state.diceCount)).toBeGreaterThanOrEqual(3);
          expect(computeWearStage(resolved.state.sword.steel, resolved.state.sword.maxSteel)).toBe(
            resolved.state.sword.wearStage,
          );
        },
      ),
      { numRuns: 50 },
    );
  });
});
