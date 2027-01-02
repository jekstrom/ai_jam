/**
 * DOM-free subscriber that turns SliceLoop state changes into fight audio.
 *
 * The runtime attaches one bridge at boot. While it is attached, the loop
 * leaves its direct audio calls off, so each beat plays once. The UI owns
 * die_place, ui_focus and ui_confirm; it can send them through getFightAudio().
 */
import { BIG_ZERO, compareBigNum, toNumber } from '../game/core/bigNum.ts';
import { getTotalPoolCount, type FightState, type TurnResolution } from '../game/core/fightResolver.ts';
import {
  createFightAudio,
  type FightAudio,
  type FightAudioEvent,
  type FightAudioSink,
  type FightTray,
} from './fightAudio.ts';
import type { SliceLoop, SliceSnapshot } from './sliceLoop.ts';

/** Maximum number of die resolve ticks played in one turn. */
export const MAX_RESOLVE_TICKS = 6;
export const RESOLVE_TICK_INTERVAL_MS = 55;

export type FightAudioScheduler = (callback: () => void, delayMs: number) => () => void;

export interface FightAudioBridgeOptions {
  /** The mixer to create the shared adapter from. Give either sink or audio. */
  sink?: FightAudioSink;
  audio?: FightAudio;
  scheduler?: FightAudioScheduler;
  /** Register this adapter as the shared instance returned by getFightAudio(). Default true. */
  shared?: boolean;
}

export interface FightAudioBridge {
  readonly audio: FightAudio;
  detach(): void;
}

let sharedFightAudio: FightAudio | null = null;
const attached = new WeakMap<SliceLoop, FightAudioBridge>();

/** The shared fight audio adapter, or null before boot and after the runtime is disposed. */
export function getFightAudio(): FightAudio | null {
  return sharedFightAudio;
}

const ENEMY_RIGS: Readonly<Record<string, string>> = {
  enemy_grave_goblin: 'goblin',
  grave_goblin: 'goblin',
  enemy_barrow_thrall: 'barrow_thrall',
};

/** Converts an enemy content id into the rig id used by enemy_<rig>_<beat> cues. */
export function fightEnemyRig(enemyId: string): string {
  const id = enemyId.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(ENEMY_RIGS, id)) return ENEMY_RIGS[id]!;
  return id.replace(/^enemy_/, '');
}

function positive(v: TurnResolution['attackDamage']): boolean {
  return compareBigNum(v, BIG_ZERO) > 0;
}

export interface SliceAudioTransition {
  reset: boolean;
  ticks: FightAudioEvent[];
  events: FightAudioEvent[];
}

/** Maps two consecutive loop snapshots to the audio beats between them. */
export function sliceAudioTransition(prev: SliceSnapshot, next: SliceSnapshot): SliceAudioTransition {
  const ticks: FightAudioEvent[] = [];
  const events: FightAudioEvent[] = [];

  if (next.sliceState === 'host_pick') {
    return { reset: true, ticks, events };
  }
  if (next.fight === null) return { reset: false, ticks, events };

  const fight = next.fight;
  const enemy = fightEnemyRig(fight.enemy.id);

  if (prev.sliceState === 'host_pick' || prev.fight === null) {
    if (next.sliceState === 'fight') {
      events.push({ t: 'host_pick' }, { t: 'enemy_aggro', enemy }, { t: 'turn_start' });
    }
    return { reset: false, ticks, events };
  }

  const before: FightState = prev.fight;
  if (before.phase !== 'player_turn' && before.phase !== 'awaiting_roll') {
    return { reset: false, ticks, events };
  }

  if (before.phase === 'awaiting_roll' && fight.phase === 'player_turn') {
    events.push(
      { t: 'dice_roll', count: getTotalPoolCount(fight), tray: 'attack' },
      { t: 'enemy_telegraph', enemy },
    );
    return { reset: false, ticks, events };
  }

  if (before.phase !== 'player_turn') return { reset: false, ticks, events };

  const resolved = fight.turn !== before.turn || fight.phase === 'finished';
  if (!resolved) {
    if (!before.rerollUsed && fight.rerollUsed) events.push({ t: 'reroll' });
    // Tray changes are intentionally silent here; the UI sends die_place.
    return { reset: false, ticks, events };
  }

  const resolution = next.lastResolution;
  if (!resolution) return { reset: false, ticks, events };

  // Attack dice resolve first, then parry dice. Bulk dice never get one tick per die.
  const ordered = [
    ...before.dice.filter((d) => d.tray === 'attack'),
    ...(resolution.enemyDied ? [] : before.dice.filter((d) => d.tray === 'parry')),
  ];
  const count = Math.min(MAX_RESOLVE_TICKS, ordered.length);
  for (let i = 0; i < count; i++) {
    ticks.push({ t: 'die_resolve', index: i, tray: ordered[i]!.tray === 'parry' ? 'parry' : 'attack' });
  }

  if (positive(resolution.heatUsed)) {
    events.push({ t: 'blade_heat', level: Math.max(1, Math.round(toNumber(resolution.heatUsed))) });
  }
  if (positive(resolution.attackDamage)) {
    events.push({ t: 'hit', amount: resolution.attackDamage, killed: resolution.enemyDied });
    if (!resolution.enemyDied) events.push({ t: 'enemy_hurt', enemy });
  }
  if (resolution.enemyDied) {
    events.push({ t: 'enemy_death', enemy });
  } else {
    events.push({ t: 'enemy_attack', enemy });
    if (positive(resolution.absorbed) || resolution.fullParry) events.push({ t: 'parry' });
    if (positive(resolution.steelLost)) {
      events.push({ t: 'steel_damage', amount: Math.max(1, Math.round(toNumber(resolution.steelLost))) });
    }
    if (compareBigNum(resolution.hostHpAfter, BIG_ZERO) <= 0 || resolution.outcome === 'host_fell') {
      events.push({ t: 'host_death' });
    }
  }
  if (positive(resolution.diceAdded)) events.push({ t: 'die_added' });
  if (resolution.outcome === 'victory') {
    events.push({ t: 'win' });
  } else if (resolution.outcome === 'shattered') {
    events.push({ t: 'shatter' });
  } else if (resolution.outcome === 'ongoing') {
    events.push({ t: 'turn_start' });
  }
  return { reset: false, ticks, events };
}

const defaultScheduler: FightAudioScheduler = (callback, delayMs) => {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
};

export function attachFightAudioBridge(loop: SliceLoop, options: FightAudioBridgeOptions): FightAudioBridge {
  const existing = attached.get(loop);
  if (existing) return existing;

  const base = options.audio ?? (options.sink ? createFightAudio(options.sink) : null);
  if (!base) throw new Error('attachFightAudioBridge needs a sink or an audio adapter.');

  const scheduler = options.scheduler ?? defaultScheduler;
  let pending: Array<{ events: FightAudioEvent[]; cancel: () => void }> = [];
  let placementCancel: (() => void) | null = null;
  let uiOwnsPlacement = false;

  const cancelPending = (): void => {
    for (const item of pending) item.cancel();
    pending = [];
    placementCancel?.();
    placementCancel = null;
  };

  const flushPending = (): void => {
    const rest = pending;
    pending = [];
    for (const item of rest) {
      item.cancel();
      for (const ev of item.events) base.onEvent(ev);
    }
  };

  const audio: FightAudio = {
    onEvent(ev) {
      if (ev.t === 'die_place') {
        // The UI has taken over placement sounds; stop the compatibility fallback.
        uiOwnsPlacement = true;
        placementCancel?.();
        placementCancel = null;
      }
      base.onEvent(ev);
    },
    reset() {
      cancelPending();
      base.reset();
    },
  };

  let previous = loop.snapshot();
  let previousEpoch = loop.audioEpoch;

  const release = loop.claimAudioForBridge((rawTray) => {
    const tray: FightTray = rawTray === 'parry' ? 'parry' : 'attack';
    // Keep placement audible for the current slice view until its UI calls the shared adapter.
    if (uiOwnsPlacement) return;
    placementCancel?.();
    placementCancel = scheduler(() => {
      placementCancel = null;
      if (!uiOwnsPlacement) base.onEvent({ t: 'die_place', tray });
    }, 0);
  });

  const unsubscribe = loop.subscribe((next) => {
    const prev = previous;
    previous = next;
    if (loop.audioEpoch !== previousEpoch) {
      previousEpoch = loop.audioEpoch;
      cancelPending();
      base.reset();
      return;
    }
    const transition = sliceAudioTransition(prev, next);
    if (transition.reset) {
      cancelPending();
      base.reset();
      return;
    }
    if (transition.ticks.length === 0 && transition.events.length === 0) return;

    flushPending();

    const resolved = prev.fight?.phase === 'player_turn'
      && next.fight !== null
      && (next.fight.turn !== prev.fight.turn || next.fight.phase === 'finished');
    if (resolved) base.stopDiceAudio?.();

    const schedule = (events: FightAudioEvent[], delay: number): void => {
      if (events.length === 0) return;
      if (delay === 0) {
        for (const ev of events) base.onEvent(ev);
        return;
      }
      const timer: { events: FightAudioEvent[]; cancel: () => void } = {
        events,
        cancel: () => undefined,
      };
      timer.cancel = scheduler(() => {
        const index = pending.indexOf(timer);
        if (index >= 0) pending.splice(index, 1);
        for (const ev of events) base.onEvent(ev);
      }, delay);
      pending.push(timer);
    };
    // Spread the resolve ticks out, then play the rest of the turn after the last tick.
    transition.ticks.forEach((ev, i) => schedule([ev], i * RESOLVE_TICK_INTERVAL_MS));
    schedule(transition.events, transition.ticks.length * RESOLVE_TICK_INTERVAL_MS);
  });

  const isShared = options.shared !== false;
  if (isShared) sharedFightAudio = audio;

  let detached = false;
  const bridge: FightAudioBridge = {
    audio,
    detach() {
      if (detached) return;
      detached = true;
      cancelPending();
      unsubscribe();
      release();
      attached.delete(loop);
      if (sharedFightAudio === audio) sharedFightAudio = null;
    },
  };
  attached.set(loop, bridge);
  return bridge;
}
