/**
 * Property tests for ENG-05 SliceLoop state machine, live content bundle,
 * preview parity, determinism, and fightAudio beat wiring.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { SliceLoop, SliceSaveStateSchema, SliceSnapshotSchema } from '../src/systems/sliceLoop.ts';
import { SaveSlotManager, createMemoryStore } from '../src/systems/saveSlots.ts';
import { createFightAudio, type FightAudioSink } from '../src/systems/fightAudio.ts';
import { getSliceContentEntries } from '../src/game/contentBundle.ts';
import { toNumber, type HostClassId } from '../src/game/core/index.ts';

function makeFakeSink() {
  const cues: string[] = [];
  let diceUpdates = 0;
  let diceStops = 0;
  const sink: FightAudioSink = {
    playCue(cue) {
      cues.push(cue);
      return true;
    },
    playDamageTick() {
      cues.push('damage_tick');
      return true;
    },
    triggerHitstopSilence() {},
    updateDiceAudio() {
      diceUpdates += 1;
      return {
        clackGain: 1,
        rattleGain: 0,
        sandGain: 0,
        clackBurstCount: 1,
        activeContinuousLayers: 0,
        totalVoices: 1,
        tier: 'clacks',
      };
    },
    stopDiceAudio() {
      diceStops += 1;
    },
    stopLoop() {},
  };
  return { sink, cues, getDiceUpdates: () => diceUpdates, getDiceStops: () => diceStops };
}

const arbHostClass: fc.Arbitrary<HostClassId> = fc.constantFrom('warrior', 'thief', 'sorceress');

describe('ENG-05 SliceLoop properties', () => {
  it('loads Grave Goblin and the 3 fixed hosts from the live content bundle', () => {
    const loop = new SliceLoop({ seed: 7, entriesById: getSliceContentEntries() });
    const snap = loop.snapshot();
    expect(SliceSnapshotSchema.safeParse(snap).success).toBe(true);
    expect(snap.sliceState).toBe('host_pick');
    expect(snap.fight).toBeNull();
    expect(snap.hosts.map((h) => [h.id, h.name, toNumber(h.maxHp)])).toEqual([
      ['host_brannoc', 'Brannoc the Grim', 12],
      ['host_sella', 'Sella Ashfinger', 9],
      ['host_vesna', 'Vesna Nightcant', 8],
    ]);

    const picked = loop.pickHost('warrior');
    expect(picked.sliceState).toBe('fight');
    expect(picked.state.enemy.id).toBe('enemy_grave_goblin');
    expect(toNumber(picked.state.enemyHp)).toBe(45);
    expect(toNumber(picked.state.steel)).toBe(40);
    expect(picked.state.dice.length).toBe(11);
    expect(picked.state.dice[0]?.kind).toBe('hydra');
    expect(picked.state.intent.name).toBe('Stab');
    expect(toNumber(picked.state.intent.amount)).toBe(4);
  });

  it('is deterministic per seed, matches previewResolution() exactly, and restarts with seed+1 or explicit seed', async () => {
    await check(
      'sliceLoop.determinismAndPreviewParity',
      fc.property(
        fc.integer({ min: 1, max: 50_000 }),
        arbHostClass,
        fc.array(
          fc.record({
            rerollFirst: fc.boolean(),
            parryMask: fc.integer({ min: 0, max: 15 }),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        (seed, hostClass, turns) => {
          const runOnce = () => {
            const audio = makeFakeSink();
            const loop = new SliceLoop({
              seed,
              entriesById: getSliceContentEntries(),
              audio: createFightAudio(audio.sink, { now: () => 1000 }),
            });
            loop.pickHost(hostClass);
            for (const plan of turns) {
              if (loop.state !== 'fight') break;
              loop.stepTick();
              const rolled = loop.roll();
              if (plan.rerollFirst && rolled.state.dice.length > 0) {
                loop.reroll([0]);
              }
              const parryIndices: number[] = [];
              for (let i = 0; i < rolled.state.dice.length; i += 1) {
                if ((plan.parryMask & (1 << (i % 4))) !== 0) parryIndices.push(i);
              }
              if (parryIndices.length > 0) {
                loop.setTray(parryIndices, 'parry');
              }
              const preview = loop.previewResolution();
              expect(preview).not.toBeNull();
              const confirmed = loop.confirm();
              expect(confirmed.resolution).toEqual(preview);
            }
            const snap = loop.snapshot();
            expect(SliceSnapshotSchema.safeParse(snap).success).toBe(true);
            return { snap, cues: audio.cues, diceUpdates: audio.getDiceUpdates() };
          };

          const a = runOnce();
          const b = runOnce();
          expect(a.snap).toEqual(b.snap);
          expect(a.cues).toEqual(b.cues);
          expect(a.diceUpdates).toBeGreaterThan(0);

          const loop = new SliceLoop({ seed, entriesById: getSliceContentEntries() });
          loop.pickHost(hostClass);
          const nextAuto = loop.restart();
          expect(nextAuto.sliceState).toBe('host_pick');
          expect(nextAuto.seed).toBe(seed + 1);
          const explicit = loop.restart(seed + 42);
          expect(explicit.seed).toBe(seed + 42);
        },
      ),
    );
  });

  it('rejects out-of-phase actions and transitions cleanly to win and host_fell', () => {
    const entries = getSliceContentEntries();
    const loop = new SliceLoop({ seed: 7, entriesById: entries });
    expect(() => loop.roll()).toThrow();
    expect(() => loop.confirm()).toThrow();

    // Play Warrior with sensible parry to victory.
    loop.pickHost('warrior');
    expect(() => loop.pickHost('thief')).toThrow();
    let safety = 0;
    while (loop.state === 'fight' && safety < 25) {
      safety += 1;
      const rolled = loop.roll();
      const intent = toNumber(rolled.state.intent.amount);
      const hp = toNumber(rolled.state.hostHp);
      if (hp <= intent + 2) {
        const sorted = rolled.state.dice
          .map((d, idx) => ({ idx, v: toNumber(d.rolledValue!) }))
          .sort((a, b) => b.v - a.v);
        const parry: number[] = [];
        let sum = 0;
        for (const item of sorted) {
          if (sum >= intent) break;
          parry.push(item.idx);
          sum += item.v;
        }
        if (parry.length > 0) loop.setTray(parry, 'parry');
      }
      loop.confirm();
    }
    expect(loop.state).toBe('win');

    // Verify Sorceress never parrying with a lean 3-die pool reaches host_fell cleanly.
    let reachedHostFell = false;
    for (let s = 1; s <= 40 && !reachedHostFell; s += 1) {
      const leanLoop = new SliceLoop({ seed: s, startingStandardDice: 3, includeHydraDie: false });
      leanLoop.pickHost('sorceress');
      let turns = 0;
      while (leanLoop.state === 'fight' && turns < 20) {
        turns += 1;
        leanLoop.roll();
        leanLoop.confirm();
      }
      if (leanLoop.state === 'host_fell') reachedHostFell = true;
    }
    expect(reachedHostFell).toBe(true);
  });

  it('ENG-06: saving and loading mid-run via SaveSlotManager resumes with exact deterministic equality', async () => {
    await check(
      'sliceLoop.saveLoadDeterministicResume',
      fc.property(
        fc.integer({ min: 1, max: 50_000 }),
        arbHostClass,
        fc.integer({ min: 0, max: 3 }),
        fc.array(
          fc.record({
            rerollFirst: fc.boolean(),
            parryMask: fc.integer({ min: 0, max: 15 }),
            saveAfterRoll: fc.boolean(),
          }),
          { minLength: 2, maxLength: 8 },
        ),
        (seed, hostClass, saveAtTurnIdx, turns) => {
          const entries = getSliceContentEntries();
          const splitIndex = Math.min(saveAtTurnIdx, turns.length - 1);

          // Reference continuous run (never saves or loads)
          const baseline = new SliceLoop({ seed, entriesById: entries });
          baseline.pickHost(hostClass);

          // Save/load run
          const store = createMemoryStore();
          const manager = new SaveSlotManager({
            namespace: 'test_pip_slice',
            currentVersion: 1,
            schema: SliceSaveStateSchema,
            storage: store,
            now: () => new Date('2027-01-01T00:00:00.000Z'),
          });

          let active = new SliceLoop({ seed, entriesById: entries });
          active.pickHost(hostClass);

          const applyTurnPlan = (
            loop: SliceLoop,
            plan: { rerollFirst: boolean; parryMask: number; saveAfterRoll: boolean },
            onSavePoint?: () => SliceLoop,
          ): SliceLoop => {
            if (loop.state !== 'fight') return loop;
            loop.stepTick();
            let current = loop;
            const rolled = current.roll();
            if (plan.saveAfterRoll && onSavePoint) {
              current = onSavePoint();
            }
            if (plan.rerollFirst && rolled.state.dice.length > 0) {
              current.reroll([0]);
            }
            const parryIndices: number[] = [];
            for (let i = 0; i < rolled.state.dice.length; i += 1) {
              if ((plan.parryMask & (1 << (i % 4))) !== 0) parryIndices.push(i);
            }
            if (parryIndices.length > 0) {
              current.setTray(parryIndices, 'parry');
            }
            current.confirm();
            if (!plan.saveAfterRoll && onSavePoint) {
              current = onSavePoint();
            }
            return current;
          };

          for (let i = 0; i < turns.length; i += 1) {
            const plan = turns[i];
            applyTurnPlan(baseline, plan);
            const saveHook = i === splitIndex
              ? () => {
                  const written = manager.writeSlot('slot-1', active.exportSave(), { label: `Turn ${i}` });
                  expect(written.ok).toBe(true);
                  const exportedJson = manager.exportSlot('slot-1');
                  expect(exportedJson).not.toBeNull();

                  const reloadedManager = new SaveSlotManager({
                    namespace: 'test_pip_slice_reloaded',
                    currentVersion: 1,
                    schema: SliceSaveStateSchema,
                    storage: createMemoryStore(),
                    now: () => new Date('2027-01-01T00:00:01.000Z'),
                  });
                  const imported = reloadedManager.importSlot('slot-2', exportedJson!);
                  expect(imported.ok).toBe(true);
                  const readBack = reloadedManager.readSlot('slot-2');
                  expect(readBack).not.toBeNull();

                  const freshLoop = new SliceLoop({ seed: seed + 9999, entriesById: entries });
                  freshLoop.importSave(readBack!.data);
                  return freshLoop;
                }
              : undefined;
            active = applyTurnPlan(active, plan, saveHook);
          }

          expect(active.snapshot()).toEqual(baseline.snapshot());
          expect(active.exportSave()).toEqual(baseline.exportSave());
        },
      ),
    );
  });
});
