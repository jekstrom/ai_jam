/**
 * DOM-free fight audio adapter for Oath's turn-based fights.
 *
 * The combat controller in src/ui/combat/ plays the combat event stream back
 * beat by beat and calls onEvent() on each beat. This module turns each
 * FightAudioEvent into calls on a small audio sink (the subset of
 * runtime.audio it needs), so it runs in tests with a fake sink and never
 * touches the DOM.
 */
import type { BigNumCount, DiceLayerMix } from './diceAudio.ts';
import { ALL_SFX_CUES, OATH_SFX_CATALOG, type SfxCueId } from './sfxCatalog.ts';

/** Same shape as BigNum ({ mantissa, exp10 }); kept local so callers can pass either. */
export type BigNumShape = BigNumCount;

export type FightTray = 'attack' | 'parry';

export type EnemyBeat = 'aggro' | 'telegraph' | 'attack' | 'hurt' | 'death';

export type FightAudioEvent =
  | { t: 'dice_roll'; count: number | BigNumShape; tray: FightTray }
  | { t: 'die_place'; tray: FightTray }
  | { t: 'reroll' }
  | { t: 'die_resolve'; index: number; tray: FightTray }
  | { t: 'hit'; amount: number | BigNumShape; chainIndex?: number; killed?: boolean }
  | { t: 'parry' }
  | { t: 'blade_heat'; level: number }
  | { t: 'steel_damage'; amount: number }
  | { t: 'die_added' }
  | { t: 'turn_start' }
  | { t: 'host_pick' }
  | { t: 'host_death' }
  | { t: `enemy_${EnemyBeat}`; enemy: string }
  | { t: 'win' }
  | { t: 'shatter' }
  | { t: 'hitstop'; seconds: number }
  | { t: 'ui_focus' }
  | { t: 'ui_confirm' };

export interface FightCueOverrides {
  volume?: number;
  pitchMin?: number;
  pitchMax?: number;
  duckMusic?: boolean;
}

/** The subset of runtime.audio (AudioMixer in src/ui/audioWeb.ts) that the adapter uses. */
export interface FightAudioSink {
  playCue(cue: SfxCueId, overrides?: FightCueOverrides): boolean;
  playDamageTick(chainIndex: number, options?: { volume?: number }): boolean;
  triggerHitstopSilence(durationSeconds?: number): void;
  updateDiceAudio(diceCount: number | BigNumShape, options?: { burst?: boolean; fadeSeconds?: number }): DiceLayerMix;
  stopDiceAudio(fadeSeconds?: number): void;
  stopLoop(id: string, fadeSeconds?: number): void;
}

export interface FightAudioTuning {
  /** Minimum gap between two die_place sounds, in milliseconds. */
  diePlaceThrottleMs: number;
  diePlaceVolume: number;
  rerollVolume: number;
  resolveTickVolume: number;
  hitVolume: number;
  hitKillVolume: number;
  parryVolume: number;
  bladeHeatBaseVolume: number;
  bladeHeatVolumePerLevel: number;
  bladeHeatMaxVolume: number;
  bladeHeatBasePitch: number;
  bladeHeatPitchPerLevel: number;
  bladeHeatMaxPitch: number;
  steelDamageVolume: number;
  dieAddedVolume: number;
  turnStartVolume: number;
  hostPickVolume: number;
  hostDeathClangVolume: number;
  hostDeathNotchVolume: number;
  enemyVolume: number;
  winVolume: number;
  shatterVolume: number;
  uiFocusVolume: number;
  uiConfirmVolume: number;
  /** Fade used when shatter stops the loops, in seconds. */
  shatterLoopFadeSeconds: number;
}

/** Every cue volume the adapter applies, in one place for tuning. */
export const FIGHT_AUDIO_TUNING: FightAudioTuning = {
  diePlaceThrottleMs: 40,
  diePlaceVolume: 0.4,
  rerollVolume: 0.9,
  resolveTickVolume: 0.8,
  hitVolume: 0.95,
  hitKillVolume: 1.0,
  parryVolume: 0.95,
  bladeHeatBaseVolume: 0.7,
  bladeHeatVolumePerLevel: 0.08,
  bladeHeatMaxVolume: 1.1,
  bladeHeatBasePitch: 0.95,
  bladeHeatPitchPerLevel: 0.06,
  bladeHeatMaxPitch: 1.6,
  steelDamageVolume: 0.9,
  dieAddedVolume: 0.9,
  turnStartVolume: 0.45,
  hostPickVolume: 0.85,
  hostDeathClangVolume: 1.0,
  hostDeathNotchVolume: 0.85,
  enemyVolume: 0.95,
  winVolume: 1.0,
  shatterVolume: 1.0,
  uiFocusVolume: 0.55,
  uiConfirmVolume: 0.85,
  shatterLoopFadeSeconds: 0.25,
};

/**
 * Cues for the fight beats that have no dedicated sound yet. Until the new
 * sounds land, each beat borrows the closest existing cue. The second audio
 * commit points these at hit_flesh, hit_kill, steel_chip, die_added,
 * turn_start, stinger_win and stinger_shatter.
 */
export const FIGHT_BEAT_CUES = {
  hit: 'sword_plunge',
  hitKill: 'monolith_slam',
  steelDamage: 'sword_floor_clang',
  dieAdded: 'ui_rune_socket',
  turnStart: 'footstep_stone',
  win: 'jackpot_ding',
  shatter: 'monolith_detonation',
} as const satisfies Record<string, SfxCueId>;

/** Looping beds the adapter stops on shatter, besides the dice rattle and sand beds. */
export const FIGHT_LOOP_IDS: readonly string[] = ['sfx_sword_hum_loop'];

export interface FightAudio {
  onEvent(ev: FightAudioEvent): void;
  reset(): void;
  /** Fades out the dice rattle and sand beds without resetting the placement throttle. */
  stopDiceAudio?(): void;
}

export interface FightAudioOptions {
  tuning?: Partial<FightAudioTuning>;
  /** Clock in milliseconds for the die_place throttle. Defaults to performance.now or Date.now. */
  now?: () => number;
}

const KNOWN_CUES: ReadonlySet<string> = new Set<string>(ALL_SFX_CUES);

function isCue(id: string): id is SfxCueId {
  return KNOWN_CUES.has(id);
}

function defaultNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now();
  return Date.now();
}

function clampLevel(level: number): number {
  if (!Number.isFinite(level) || level <= 0) return 0;
  return level;
}

/**
 * Finds the cue for an enemy beat: enemy_<rig>_<beat> when the catalog has it,
 * otherwise the generic fallback (telegraph -> orc_cleave_telegraph, attack -> the
 * generic hit cue in FIGHT_BEAT_CUES), or null when the beat stays silent.
 */
export function resolveEnemyCue(enemy: string, beat: EnemyBeat): SfxCueId | null {
  const rig = typeof enemy === 'string' ? enemy.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_') : '';
  const specific = `enemy_${rig}_${beat}`;
  if (rig && isCue(specific)) return specific;
  if (beat === 'telegraph') return 'orc_cleave_telegraph';
  if (beat === 'attack') return FIGHT_BEAT_CUES.hit;
  return null;
}

export function createFightAudio(sink: FightAudioSink, options: FightAudioOptions = {}): FightAudio {
  const tuning: FightAudioTuning = { ...FIGHT_AUDIO_TUNING, ...options.tuning };
  const now = options.now ?? defaultNow;
  let lastDiePlaceAt = Number.NEGATIVE_INFINITY;

  const play = (cue: SfxCueId, overrides?: FightCueOverrides): void => {
    sink.playCue(cue, overrides);
  };

  const onEvent = (ev: FightAudioEvent): void => {
    switch (ev.t) {
      case 'dice_roll':
        sink.updateDiceAudio(ev.count, { burst: true });
        return;
      case 'die_place': {
        const t = now();
        if (t - lastDiePlaceAt < tuning.diePlaceThrottleMs) return;
        lastDiePlaceAt = t;
        play('dice_tray_drop', { volume: tuning.diePlaceVolume });
        return;
      }
      case 'reroll':
        play('dice_reroll', { volume: tuning.rerollVolume });
        return;
      case 'die_resolve':
        sink.playDamageTick(Number.isFinite(ev.index) ? Math.max(0, ev.index) : 0, {
          volume: tuning.resolveTickVolume,
        });
        return;
      case 'hit':
        if (ev.killed) play(FIGHT_BEAT_CUES.hitKill, { volume: tuning.hitKillVolume });
        else play(FIGHT_BEAT_CUES.hit, { volume: tuning.hitVolume });
        return;
      case 'parry':
        play('parry_clang', { volume: tuning.parryVolume });
        return;
      case 'blade_heat': {
        const level = clampLevel(ev.level);
        const volume = Math.min(tuning.bladeHeatMaxVolume, tuning.bladeHeatBaseVolume + level * tuning.bladeHeatVolumePerLevel);
        const pitch = Math.min(tuning.bladeHeatMaxPitch, tuning.bladeHeatBasePitch + level * tuning.bladeHeatPitchPerLevel);
        play('blade_heat', { volume, pitchMin: pitch, pitchMax: pitch });
        return;
      }
      case 'steel_damage':
        if (Number.isFinite(ev.amount) && ev.amount <= 0) return;
        play(FIGHT_BEAT_CUES.steelDamage, { volume: tuning.steelDamageVolume });
        return;
      case 'die_added':
        play(FIGHT_BEAT_CUES.dieAdded, { volume: tuning.dieAddedVolume });
        return;
      case 'turn_start':
        play(FIGHT_BEAT_CUES.turnStart, { volume: tuning.turnStartVolume });
        return;
      case 'host_pick':
        play('ghost_trait_absorb', { volume: tuning.hostPickVolume });
        return;
      case 'host_death':
        play('sword_floor_clang', { volume: tuning.hostDeathClangVolume });
        play('death_notch_burn', { volume: tuning.hostDeathNotchVolume });
        return;
      case 'enemy_aggro':
      case 'enemy_telegraph':
      case 'enemy_attack':
      case 'enemy_hurt':
      case 'enemy_death': {
        const beat = ev.t.slice('enemy_'.length) as EnemyBeat;
        const cue = resolveEnemyCue(ev.enemy, beat);
        if (cue) play(cue, { volume: tuning.enemyVolume });
        return;
      }
      case 'win':
        sink.stopDiceAudio(tuning.shatterLoopFadeSeconds);
        play(FIGHT_BEAT_CUES.win, { volume: tuning.winVolume, duckMusic: true });
        return;
      case 'shatter':
        sink.stopDiceAudio(tuning.shatterLoopFadeSeconds);
        for (const id of FIGHT_LOOP_IDS) sink.stopLoop(id, tuning.shatterLoopFadeSeconds);
        play(FIGHT_BEAT_CUES.shatter, { volume: tuning.shatterVolume, duckMusic: true });
        return;
      case 'hitstop':
        sink.triggerHitstopSilence(Number.isFinite(ev.seconds) ? Math.max(0, ev.seconds) : 0.12);
        return;
      case 'ui_focus':
        play('ui_hover', { volume: tuning.uiFocusVolume });
        return;
      case 'ui_confirm':
        play('ui_confirm', { volume: tuning.uiConfirmVolume });
        return;
      default:
        return;
    }
  };

  return {
    onEvent,
    stopDiceAudio(): void {
      sink.stopDiceAudio(tuning.shatterLoopFadeSeconds);
    },
    reset(): void {
      lastDiePlaceAt = Number.NEGATIVE_INFINITY;
      sink.stopDiceAudio(tuning.shatterLoopFadeSeconds);
    },
  };
}

/**
 * Structural view of CombatResolveEvent from src/game/combat/combatSchema.ts.
 * That file is not on master yet, so the mapper uses this local type.
 * TODO: import CombatResolveEvent from '../game/combat/combatSchema.ts' once it lands on master.
 * The uncommitted schema uses the "kind" field; "t" and "type" are accepted too.
 */
export type CombatResolveEventLike =
  | { kind: 'die_resolve'; index: number; tray: FightTray; [k: string]: unknown }
  | { kind: 'blade_heat_apply'; heatSpent?: number; [k: string]: unknown }
  | { kind: 'enemy_hit'; damage?: number | BigNumShape; killed?: boolean; [k: string]: unknown }
  | { kind: 'enemy_telegraph'; [k: string]: unknown }
  | { kind: 'parry_resolve'; fullParry?: boolean; [k: string]: unknown }
  | { kind: 'host_hurt'; damage?: number; hostHpAfter?: number; [k: string]: unknown }
  | { kind: 'sword_wear'; steelLost?: number; shattered?: boolean; [k: string]: unknown }
  | { kind: 'die_added'; [k: string]: unknown }
  | { kind: 'turn_start'; [k: string]: unknown }
  | { kind: 'fight_clear'; [k: string]: unknown }
  | { kind: 'sword_shatter'; [k: string]: unknown };

export interface CombatResolveContext {
  /** Rig id of the enemy in the fight, used for enemy_telegraph. Defaults to ''. */
  enemy?: string;
  /** Blade heat level to use when blade_heat_apply has no heatSpent. */
  bladeHeatLevel?: number;
}

function eventKind(ev: Record<string, unknown>): string {
  const k = ev.kind ?? ev.t ?? ev.type;
  return typeof k === 'string' ? k : '';
}

/**
 * Maps one combat resolve event to the fight audio events it should play, in order.
 * Returns an empty array for events that make no sound.
 */
export function mapCombatResolveEvent(
  ev: CombatResolveEventLike | Record<string, unknown>,
  ctx: CombatResolveContext = {},
): FightAudioEvent[] {
  const e = ev as Record<string, unknown>;
  switch (eventKind(e)) {
    case 'die_resolve':
      return [{
        t: 'die_resolve',
        index: typeof e.index === 'number' ? e.index : 0,
        tray: e.tray === 'parry' ? 'parry' : 'attack',
      }];
    case 'blade_heat_apply': {
      const level = typeof e.heatSpent === 'number' ? e.heatSpent : (ctx.bladeHeatLevel ?? 1);
      return [{ t: 'blade_heat', level }];
    }
    case 'enemy_hit':
      return [{
        t: 'hit',
        amount: (e.damage as number | BigNumShape | undefined) ?? 0,
        killed: e.killed === true,
      }];
    case 'enemy_telegraph':
      return [{ t: 'enemy_telegraph', enemy: ctx.enemy ?? '' }];
    case 'parry_resolve':
      return [{ t: 'parry' }];
    case 'host_hurt': {
      const damage = typeof e.damage === 'number' ? e.damage : 0;
      if (damage <= 0) return [];
      const died = typeof e.hostHpAfter === 'number' && e.hostHpAfter <= 0;
      return died ? [{ t: 'hit', amount: damage }, { t: 'host_death' }] : [{ t: 'hit', amount: damage }];
    }
    case 'sword_wear': {
      const lost = typeof e.steelLost === 'number' ? e.steelLost : 1;
      return lost > 0 ? [{ t: 'steel_damage', amount: lost }] : [];
    }
    case 'die_added':
      return [{ t: 'die_added' }];
    case 'turn_start':
      return [{ t: 'turn_start' }];
    case 'fight_clear':
      return [{ t: 'win' }];
    case 'sword_shatter':
      return [{ t: 'shatter' }];
    default:
      return [];
  }
}

/** Maps a whole resolve stream (state.lastResolveEvents) to fight audio events, in playback order. */
export function mapCombatResolveEvents(
  events: readonly (CombatResolveEventLike | Record<string, unknown>)[],
  ctx: CombatResolveContext = {},
): FightAudioEvent[] {
  return events.flatMap((ev) => mapCombatResolveEvent(ev, ctx));
}

/** Catalog lookup kept for callers that want to know whether a cue exists. */
export function hasFightCue(id: string): boolean {
  return isCue(id) && id in OATH_SFX_CATALOG;
}
