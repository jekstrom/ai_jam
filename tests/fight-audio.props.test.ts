/**
 * Property tests for the fight audio adapter (src/systems/fightAudio.ts).
 * A fake sink records every call, so the tests need no DOM or WebAudio.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import {
  FIGHT_AUDIO_TUNING,
  FIGHT_BEAT_CUES,
  FIGHT_LOOP_IDS,
  createFightAudio,
  mapCombatResolveEvent,
  mapCombatResolveEvents,
  resolveEnemyCue,
  type FightAudioEvent,
  type FightAudioSink,
  type FightCueOverrides,
} from '../src/systems/fightAudio.ts';
import { ALL_SFX_CUES, type SfxCueId } from '../src/systems/sfxCatalog.ts';

type Call =
  | { fn: 'playCue'; cue: SfxCueId; overrides?: FightCueOverrides }
  | { fn: 'playDamageTick'; chainIndex: number; volume?: number }
  | { fn: 'triggerHitstopSilence'; seconds?: number }
  | { fn: 'updateDiceAudio'; count: unknown; burst?: boolean }
  | { fn: 'stopDiceAudio' }
  | { fn: 'stopLoop'; id: string };

function fakeSink(): { sink: FightAudioSink; calls: Call[] } {
  const calls: Call[] = [];
  const sink: FightAudioSink = {
    playCue(cue, overrides) {
      calls.push({ fn: 'playCue', cue, overrides });
      return true;
    },
    playDamageTick(chainIndex, options) {
      calls.push({ fn: 'playDamageTick', chainIndex, volume: options?.volume });
      return true;
    },
    triggerHitstopSilence(seconds) {
      calls.push({ fn: 'triggerHitstopSilence', seconds });
    },
    updateDiceAudio(count, options) {
      calls.push({ fn: 'updateDiceAudio', count, burst: options?.burst });
      return {} as ReturnType<FightAudioSink['updateDiceAudio']>;
    },
    stopDiceAudio() {
      calls.push({ fn: 'stopDiceAudio' });
    },
    stopLoop(id) {
      calls.push({ fn: 'stopLoop', id });
    },
  };
  return { sink, calls };
}

function cuesOf(calls: Call[]): SfxCueId[] {
  return calls.filter((c): c is Extract<Call, { fn: 'playCue' }> => c.fn === 'playCue').map((c) => c.cue);
}

const arbTray = fc.constantFrom<'attack' | 'parry'>('attack', 'parry');
const arbRig = fc.constantFrom('goblin', 'dark_knight', 'barrow_thrall', 'acid_slime', 'Dark Knight', '');

describe('fight audio adapter properties', () => {
  it('maps every fight event to its cue', async () => {
    await check(
      'fight audio event to cue mapping',
      fc.property(
        fc.oneof(
          fc.record({ t: fc.constant<'dice_roll'>('dice_roll'), count: fc.integer({ min: 1, max: 1e6 }), tray: arbTray }),
          fc.record({ t: fc.constant<'reroll'>('reroll') }),
          fc.record({ t: fc.constant<'die_resolve'>('die_resolve'), index: fc.integer({ min: 0, max: 500 }), tray: arbTray }),
          fc.record({ t: fc.constant<'hit'>('hit'), amount: fc.integer({ min: 0, max: 999 }), killed: fc.boolean() }),
          fc.record({ t: fc.constant<'parry'>('parry') }),
          fc.record({ t: fc.constant<'blade_heat'>('blade_heat'), level: fc.integer({ min: 0, max: 30 }) }),
          fc.record({ t: fc.constant<'steel_damage'>('steel_damage'), amount: fc.integer({ min: 1, max: 20 }) }),
          fc.record({ t: fc.constant<'die_added'>('die_added') }),
          fc.record({ t: fc.constant<'turn_start'>('turn_start') }),
          fc.record({ t: fc.constant<'host_pick'>('host_pick') }),
          fc.record({ t: fc.constant<'host_death'>('host_death') }),
          fc.record({ t: fc.constant<'win'>('win') }),
          fc.record({ t: fc.constant<'hitstop'>('hitstop'), seconds: fc.double({ min: 0, max: 2, noNaN: true }) }),
          fc.record({ t: fc.constant<'ui_focus'>('ui_focus') }),
          fc.record({ t: fc.constant<'ui_confirm'>('ui_confirm') }),
        ),
        (ev) => {
          const { sink, calls } = fakeSink();
          createFightAudio(sink, { now: () => 1000 }).onEvent(ev as FightAudioEvent);
          const cues = cuesOf(calls);
          switch (ev.t) {
            case 'dice_roll':
              expect(calls).toEqual([{ fn: 'updateDiceAudio', count: ev.count, burst: true }]);
              break;
            case 'reroll':
              expect(cues).toEqual(['dice_reroll']);
              break;
            case 'die_resolve':
              expect(calls).toEqual([{ fn: 'playDamageTick', chainIndex: ev.index, volume: FIGHT_AUDIO_TUNING.resolveTickVolume }]);
              break;
            case 'hit':
              expect(cues).toEqual([ev.killed ? FIGHT_BEAT_CUES.hitKill : FIGHT_BEAT_CUES.hit]);
              break;
            case 'parry':
              expect(cues).toEqual(['parry_clang']);
              break;
            case 'blade_heat': {
              expect(cues).toEqual(['blade_heat']);
              const o = (calls[0] as Extract<Call, { fn: 'playCue' }>).overrides!;
              expect(o.pitchMin).toBe(o.pitchMax);
              expect(o.volume!).toBeGreaterThanOrEqual(FIGHT_AUDIO_TUNING.bladeHeatBaseVolume);
              expect(o.volume!).toBeLessThanOrEqual(FIGHT_AUDIO_TUNING.bladeHeatMaxVolume);
              break;
            }
            case 'steel_damage':
              expect(cues).toEqual([FIGHT_BEAT_CUES.steelDamage]);
              break;
            case 'die_added':
              expect(cues).toEqual([FIGHT_BEAT_CUES.dieAdded]);
              break;
            case 'turn_start':
              expect(cues).toEqual([FIGHT_BEAT_CUES.turnStart]);
              break;
            case 'host_pick':
              expect(cues).toEqual(['ghost_trait_absorb']);
              break;
            case 'host_death':
              expect(cues).toEqual(['sword_floor_clang', 'death_notch_burn']);
              break;
            case 'win':
              expect(cues).toEqual([FIGHT_BEAT_CUES.win]);
              break;
            case 'hitstop':
              expect(calls).toEqual([{ fn: 'triggerHitstopSilence', seconds: ev.seconds }]);
              break;
            case 'ui_focus':
              expect(cues).toEqual(['ui_hover']);
              break;
            case 'ui_confirm':
              expect(cues).toEqual(['ui_confirm']);
              break;
          }
        },
      ),
    );
  });

  it('raises blade heat pitch and volume as the level grows', async () => {
    await check(
      'blade heat level scaling',
      fc.property(fc.integer({ min: 0, max: 40 }), fc.integer({ min: 1, max: 10 }), (level, step) => {
        const read = (l: number) => {
          const { sink, calls } = fakeSink();
          createFightAudio(sink).onEvent({ t: 'blade_heat', level: l });
          return (calls[0] as Extract<Call, { fn: 'playCue' }>).overrides!;
        };
        const a = read(level);
        const b = read(level + step);
        expect(b.pitchMin!).toBeGreaterThanOrEqual(a.pitchMin!);
        expect(b.volume!).toBeGreaterThanOrEqual(a.volume!);
      }),
    );
  });

  it('falls back to generic cues when an enemy has no cue of its own', async () => {
    await check(
      'enemy cue fallback',
      fc.property(
        arbRig,
        fc.constantFrom<'aggro' | 'telegraph' | 'attack' | 'hurt' | 'death'>('aggro', 'telegraph', 'attack', 'hurt', 'death'),
        (enemy, beat) => {
          const { sink, calls } = fakeSink();
          createFightAudio(sink).onEvent({ t: `enemy_${beat}`, enemy } as FightAudioEvent);
          const expected = resolveEnemyCue(enemy, beat);
          const rig = enemy.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
          const specific = `enemy_${rig}_${beat}`;
          if (rig && (ALL_SFX_CUES as readonly string[]).includes(specific)) {
            // An enemy with its own cue for this beat plays that cue instead of the fallback.
            expect(expected).toBe(specific);
          } else {
            if (beat === 'telegraph') expect(expected).toBe('orc_cleave_telegraph');
            if (beat === 'attack') expect(expected).toBe(FIGHT_BEAT_CUES.hit);
            if (beat === 'aggro' || beat === 'hurt' || beat === 'death') expect(expected).toBeNull();
          }
          expect(cuesOf(calls)).toEqual(expected ? [expected] : []);
        },
      ),
    );
  });

  it('throttles die_place to one sound per throttle window', async () => {
    await check(
      'die_place throttle',
      fc.property(
        fc.array(fc.integer({ min: 0, max: 120 }), { minLength: 1, maxLength: 40 }),
        arbTray,
        (gaps, tray) => {
          let clock = 0;
          const { sink, calls } = fakeSink();
          const audio = createFightAudio(sink, { now: () => clock });
          const times: number[] = [];
          for (const gap of gaps) {
            clock += gap;
            times.push(clock);
            audio.onEvent({ t: 'die_place', tray });
          }
          let expected = 0;
          let last = Number.NEGATIVE_INFINITY;
          for (const t of times) {
            if (t - last >= FIGHT_AUDIO_TUNING.diePlaceThrottleMs) {
              expected += 1;
              last = t;
            }
          }
          const played = calls.filter((c) => c.fn === 'playCue');
          expect(played.length).toBe(expected);
          for (const c of played) {
            expect((c as Extract<Call, { fn: 'playCue' }>).cue).toBe('dice_tray_drop');
            expect((c as Extract<Call, { fn: 'playCue' }>).overrides?.volume).toBe(FIGHT_AUDIO_TUNING.diePlaceVolume);
          }
          audio.reset();
          audio.onEvent({ t: 'die_place', tray });
          expect(calls.filter((c) => c.fn === 'playCue').length).toBe(expected + 1);
        },
      ),
    );
  });

  it('stops the dice beds and every fight loop on shatter', async () => {
    await check(
      'shatter stops loops',
      fc.property(fc.integer({ min: 0, max: 5 }), (rolls) => {
        const { sink, calls } = fakeSink();
        const audio = createFightAudio(sink);
        for (let i = 0; i < rolls; i++) audio.onEvent({ t: 'dice_roll', count: 50, tray: 'attack' });
        calls.length = 0;
        audio.onEvent({ t: 'shatter' });
        expect(calls.some((c) => c.fn === 'stopDiceAudio')).toBe(true);
        for (const id of FIGHT_LOOP_IDS) {
          expect(calls.some((c) => c.fn === 'stopLoop' && c.id === id)).toBe(true);
        }
        expect(cuesOf(calls)).toEqual([FIGHT_BEAT_CUES.shatter]);
        const stopIndex = calls.findIndex((c) => c.fn === 'stopDiceAudio');
        const cueIndex = calls.findIndex((c) => c.fn === 'playCue');
        expect(stopIndex).toBeLessThan(cueIndex);
      }),
    );
  });
});

describe('combat resolve event mapper properties', () => {
  const arbResolve = fc.oneof(
    fc.record({ kind: fc.constant('die_resolve'), index: fc.nat({ max: 100 }), tray: arbTray }),
    fc.record({ kind: fc.constant('blade_heat_apply'), heatSpent: fc.nat({ max: 10 }) }),
    fc.record({ kind: fc.constant('enemy_hit'), damage: fc.nat({ max: 100 }), enemyHpAfter: fc.nat({ max: 100 }), killed: fc.boolean() }),
    fc.record({ kind: fc.constant('enemy_telegraph') }),
    fc.record({ kind: fc.constant('parry_resolve'), fullParry: fc.boolean() }),
    fc.record({ kind: fc.constant('host_hurt'), damage: fc.nat({ max: 20 }), hostHpAfter: fc.nat({ max: 20 }) }),
    fc.record({ kind: fc.constant('sword_wear'), steelLost: fc.nat({ max: 5 }), shattered: fc.boolean() }),
    fc.record({ kind: fc.constant('die_added') }),
    fc.record({ kind: fc.constant('turn_start') }),
    fc.record({ kind: fc.constant('fight_clear') }),
    fc.record({ kind: fc.constant('sword_shatter') }),
    fc.record({ kind: fc.constant('unknown_event') }),
  );

  it('maps each combat resolve event to the matching fight audio event', async () => {
    await check(
      'combat resolve mapper',
      fc.property(arbResolve, arbRig, (ev, enemy) => {
        const out = mapCombatResolveEvent(ev, { enemy });
        const e = ev as Record<string, unknown>;
        switch (ev.kind) {
          case 'die_resolve':
            expect(out).toEqual([{ t: 'die_resolve', index: e.index, tray: e.tray }]);
            break;
          case 'blade_heat_apply':
            expect(out).toEqual([{ t: 'blade_heat', level: e.heatSpent }]);
            break;
          case 'enemy_hit':
            expect(out).toEqual([{ t: 'hit', amount: e.damage, killed: e.killed }]);
            break;
          case 'enemy_telegraph':
            expect(out).toEqual([{ t: 'enemy_telegraph', enemy }]);
            break;
          case 'parry_resolve':
            expect(out).toEqual([{ t: 'parry' }]);
            break;
          case 'host_hurt':
            if ((e.damage as number) <= 0) expect(out).toEqual([]);
            else if ((e.hostHpAfter as number) <= 0) expect(out.map((x) => x.t)).toEqual(['hit', 'host_death']);
            else expect(out.map((x) => x.t)).toEqual(['hit']);
            break;
          case 'sword_wear':
            expect(out.map((x) => x.t)).toEqual((e.steelLost as number) > 0 ? ['steel_damage'] : []);
            break;
          case 'die_added':
            expect(out).toEqual([{ t: 'die_added' }]);
            break;
          case 'turn_start':
            expect(out).toEqual([{ t: 'turn_start' }]);
            break;
          case 'fight_clear':
            expect(out).toEqual([{ t: 'win' }]);
            break;
          case 'sword_shatter':
            expect(out).toEqual([{ t: 'shatter' }]);
            break;
          default:
            expect(out).toEqual([]);
        }
        // The "t" field name maps the same way as "kind".
        const renamed = { ...e, t: ev.kind } as Record<string, unknown>;
        delete renamed.kind;
        expect(mapCombatResolveEvent(renamed, { enemy })).toEqual(out);
      }),
    );
  });

  it('keeps playback order when mapping a whole resolve stream', async () => {
    await check(
      'combat resolve stream order',
      fc.property(fc.array(arbResolve, { maxLength: 30 }), (events) => {
        const out = mapCombatResolveEvents(events);
        const manual = events.flatMap((ev) => mapCombatResolveEvent(ev));
        expect(out).toEqual(manual);
      }),
    );
  });
});
