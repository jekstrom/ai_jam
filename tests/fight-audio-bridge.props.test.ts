/**
 * Property tests for the subscriber that connects SliceLoop to fight audio.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import {
  MAX_RESOLVE_TICKS,
  RESOLVE_TICK_INTERVAL_MS,
  attachFightAudioBridge,
  fightEnemyRig,
  getFightAudio,
  sliceAudioTransition,
} from '../src/systems/fightAudioBridge.ts';
import type { FightAudio, FightAudioEvent } from '../src/systems/fightAudio.ts';
import { SliceLoop } from '../src/systems/sliceLoop.ts';
import { getSliceContentEntries } from '../src/game/contentBundle.ts';
import { AudioMixer } from '../src/ui/audioWeb.ts';

function recorder(): { audio: FightAudio; events: FightAudioEvent[]; resets: () => number } {
  const events: FightAudioEvent[] = [];
  let resets = 0;
  return {
    events,
    resets: () => resets,
    audio: {
      onEvent(ev) { events.push(ev); },
      reset() { resets += 1; },
      stopDiceAudio() {},
    },
  };
}

function manualScheduler() {
  const tasks: Array<{ cb: () => void; delay: number; done: boolean }> = [];
  return {
    tasks,
    schedule(cb: () => void, delay: number) {
      const task = { cb, delay, done: false };
      tasks.push(task);
      return () => { task.done = true; };
    },
    runAll() {
      const ordered = [...tasks].sort((a, b) => a.delay - b.delay);
      for (const task of ordered) {
        if (!task.done) {
          task.done = true;
          task.cb();
        }
      }
    },
  };
}

const arbHost = fc.constantFrom<'warrior' | 'thief' | 'sorceress'>('warrior', 'thief', 'sorceress');

describe('fight audio bridge properties', () => {
  it('plays each fight beat once across full fights and resets on retry', async () => {
    await check(
      'fight audio bridge full fights',
      fc.property(fc.integer({ min: 1, max: 10000 }), arbHost, fc.boolean(), fc.boolean(), (seed, host, parry, reroll) => {
        const rec = recorder();
        const legacy = recorder();
        const clock = manualScheduler();
        const loop = new SliceLoop({ seed, entriesById: getSliceContentEntries(), audio: legacy.audio });
        const bridge = attachFightAudioBridge(loop, { audio: rec.audio, scheduler: clock.schedule, shared: false });
        try {
          loop.pickHost(host);
          expect(rec.events.map((e) => e.t)).toEqual(['host_pick', 'enemy_aggro', 'turn_start']);

          let turns = 0;
          while (loop.state === 'fight' && turns < 30) {
            turns += 1;
            rec.events.length = 0;
            const rolled = loop.roll().state;
            expect(rec.events.map((e) => e.t)).toEqual(['dice_roll', 'enemy_telegraph']);
            expect(rec.events[1]).toEqual({ t: 'enemy_telegraph', enemy: 'goblin' });

            if (reroll && rolled.dice.length > 0) {
              loop.reroll([0]);
              expect(rec.events.at(-1)).toEqual({ t: 'reroll' });
            }
            const beforePlace = rec.events.length;
            if (parry && rolled.dice.length > 0) {
              loop.setTray(rolled.dice.map((_, i) => i), 'parry');
            }
            expect(rec.events.length).toBe(beforePlace);

            clock.runAll();
            rec.events.length = 0;
            const before = loop.snapshot();
            const { resolution } = loop.confirm();
            clock.runAll();
            const types = rec.events.map((e) => e.t);
            const expected = sliceAudioTransition(before, loop.snapshot());
            expect(rec.events).toEqual([...expected.ticks, ...expected.events]);

            const ticks = rec.events.filter((e) => e.t === 'die_resolve');
            expect(ticks.length).toBeLessThanOrEqual(MAX_RESOLVE_TICKS);
            expect(ticks.length).toBeGreaterThan(0);
            for (const e of rec.events) {
              if ('enemy' in e) expect(e.enemy).toBe('goblin');
              expect(['die_place', 'ui_focus', 'ui_confirm']).not.toContain(e.t);
            }
            expect(types.filter((x) => x === 'enemy_death').length).toBe(resolution.enemyDied ? 1 : 0);
            expect(types.filter((x) => x === 'enemy_attack').length).toBe(resolution.enemyDied ? 0 : 1);
            expect(types.filter((x) => x === 'win').length).toBe(resolution.outcome === 'victory' ? 1 : 0);
            expect(types.filter((x) => x === 'shatter').length).toBe(resolution.outcome === 'shattered' ? 1 : 0);
            expect(types.filter((x) => x === 'host_death').length).toBe(
              !resolution.enemyDied && resolution.outcome === 'host_fell' ? 1 : 0,
            );
            expect(types.filter((x) => x === 'turn_start').length).toBe(resolution.outcome === 'ongoing' ? 1 : 0);
          }

          expect(legacy.events).toEqual([]);
          const beforeReset = rec.resets();
          loop.restart();
          expect(rec.resets()).toBe(beforeReset + 1);
        } finally {
          bridge.detach();
        }
      }),
    );
  });

  it('restores saves without replaying sounds and cancels pending beats on retry', async () => {
    await check(
      'fight audio bridge save and cancel',
      fc.property(fc.integer({ min: 1, max: 10000 }), arbHost, (seed, host) => {
        const rec = recorder();
        const clock = manualScheduler();
        const loop = new SliceLoop({ seed, entriesById: getSliceContentEntries() });
        const bridge = attachFightAudioBridge(loop, { audio: rec.audio, scheduler: clock.schedule, shared: false });
        try {
          loop.pickHost(host);
          loop.roll();
          const saved = loop.exportSave();
          rec.events.length = 0;
          loop.confirm();
          expect(rec.events).toEqual([{ t: 'die_resolve', index: 0, tray: 'attack' }]);
          expect(clock.tasks.some((task) => task.delay === RESOLVE_TICK_INTERVAL_MS)).toBe(true);

          loop.importSave(saved);
          clock.runAll();
          expect(rec.events).toEqual([{ t: 'die_resolve', index: 0, tray: 'attack' }]);
          expect(rec.resets()).toBe(1);

          rec.events.length = 0;
          loop.confirm();
          loop.restart();
          clock.runAll();
          expect(rec.events.map((e) => e.t)).toEqual(['die_resolve']);
          expect(rec.resets()).toBe(2);
        } finally {
          bridge.detach();
        }
      }),
    );
  });

  it('shares one adapter and hands die placement to the UI', async () => {
    await check(
      'fight audio bridge shared instance',
      fc.property(fc.constantFrom<'attack' | 'parry'>('attack', 'parry'), (tray) => {
        const rec = recorder();
        const clock = manualScheduler();
        const loop = new SliceLoop({ seed: 7, entriesById: getSliceContentEntries() });
        const bridge = attachFightAudioBridge(loop, { audio: rec.audio, scheduler: clock.schedule });
        try {
          expect(getFightAudio()).toBe(bridge.audio);
          expect(attachFightAudioBridge(loop, { audio: rec.audio })).toBe(bridge);
          loop.pickHost('warrior');
          loop.roll();
          rec.events.length = 0;

          loop.setTray([0], tray);
          expect(rec.events).toEqual([]);
          clock.runAll();
          expect(rec.events).toEqual([{ t: 'die_place', tray }]);

          rec.events.length = 0;
          loop.setTray([0], tray);
          getFightAudio()?.onEvent({ t: 'die_place', tray });
          getFightAudio()?.onEvent({ t: 'ui_focus' });
          clock.runAll();
          expect(rec.events).toEqual([{ t: 'die_place', tray }, { t: 'ui_focus' }]);

          rec.events.length = 0;
          loop.setTray([0], tray);
          clock.runAll();
          expect(rec.events).toEqual([]);

          bridge.detach();
          expect(getFightAudio()).toBeNull();
          loop.restart();
          loop.pickHost('warrior');
          clock.runAll();
          expect(rec.events).toEqual([]);
        } finally {
          bridge.detach();
        }
      }),
    );
  });

  it('maps enemy content ids to rig ids', async () => {
    await check(
      'fight audio bridge enemy rig ids',
      fc.property(fc.constantFrom('goblin', 'dark_knight', 'barrow_thrall', 'acid_slime'), (rig) => {
        expect(fightEnemyRig('enemy_grave_goblin')).toBe('goblin');
        expect(fightEnemyRig(`enemy_${rig}`)).toBe(rig);
        expect(fightEnemyRig(rig)).toBe(rig);
      }),
    );
  });

  it('works end-to-end with a real AudioMixer sink (playDamageTick volume option does not throw)', () => {
    const clock = manualScheduler();
    const loop = new SliceLoop({ seed: 7, entriesById: getSliceContentEntries() });
    const mixer = new AudioMixer();
    const bridge = attachFightAudioBridge(loop, { sink: mixer, scheduler: clock.schedule });
    try {
      loop.pickHost('warrior');
      loop.roll();
      expect(() => loop.confirm()).not.toThrow();
      expect(() => clock.runAll()).not.toThrow();
      expect(() => mixer.playDamageTick(0, { volume: 0.8 })).not.toThrow();
    } finally {
      bridge.detach();
    }
  });
});
