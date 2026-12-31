import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { z } from 'zod';
import { check } from './support/params.ts';
import {
  DEFAULT_FLOW_TRANSITIONS,
  FlowSceneIdSchema,
  SceneFlow,
  type FlowSceneId,
} from '../src/systems/sceneFlow.ts';
import {
  ALL_INPUT_ACTIONS,
  InputManager,
  type InputAction,
} from '../src/systems/input.ts';
import {
  ALL_AUDIO_BUSES,
  AudioMixerModel,
  type AudioBusName,
} from '../src/systems/audioMixer.ts';
import { Camera2D } from '../src/systems/camera.ts';
import {
  EASINGS,
  EasingNameSchema,
  SequenceRunner,
  TimerManager,
  TweenManager,
  type EasingName,
} from '../src/systems/motion.ts';
import { ParticleSystem } from '../src/systems/particles.ts';
import { GameFeel } from '../src/systems/gameFeel.ts';
import {
  AccessibilityStore,
  ColorblindModeSchema,
  getColorblindPalette,
  type ColorblindMode,
} from '../src/systems/accessibility.ts';
import {
  SaveSlotManager,
  createMemoryStore,
} from '../src/systems/saveSlots.ts';

const arbScene: fc.Arbitrary<FlowSceneId> = fc.constantFrom(...FlowSceneIdSchema.options);
const arbAction: fc.Arbitrary<InputAction> = fc.constantFrom(...ALL_INPUT_ACTIONS);
const arbBus: fc.Arbitrary<AudioBusName> = fc.constantFrom(...ALL_AUDIO_BUSES);
const arbEasing: fc.Arbitrary<EasingName> = fc.constantFrom(...EasingNameSchema.options);
const arbColorblind: fc.Arbitrary<ColorblindMode> = fc.constantFrom(...ColorblindModeSchema.options);
const arbFinite = fc.double({ min: -5000, max: 5000, noNaN: true, noDefaultInfinity: true });

describe('scene flow & state machine properties', () => {
  it('only allows declared transitions and leaves state unchanged on invalid ones', async () => {
    await check(
      'sceneFlow declared transitions',
      fc.property(fc.array(arbScene, { minLength: 1, maxLength: 30 }), (targets) => {
        const flow = new SceneFlow({ initial: 'boot', defaultFadeSeconds: 0 });
        for (const target of targets) {
          const before = flow.current;
          const allowed = DEFAULT_FLOW_TRANSITIONS[before].includes(target);
          const res = flow.transition(target, { instant: true });
          expect(res.ok).toBe(allowed);
          expect(flow.current).toBe(allowed ? target : before);
        }
      }),
    );
  });

  it('keeps fadeAlpha in [0, 1] and always finishes fade transitions', async () => {
    await check(
      'sceneFlow fade bounds & completion',
      fc.property(
        fc.double({ min: 0.05, max: 2, noNaN: true, noDefaultInfinity: true }),
        fc.array(fc.double({ min: 0.005, max: 0.25, noNaN: true, noDefaultInfinity: true }), { minLength: 5, maxLength: 60 }),
        (duration, dts) => {
          const flow = new SceneFlow({ initial: 'boot', defaultFadeSeconds: duration });
          const res = flow.transition('title', { durationSeconds: duration });
          expect(res.ok).toBe(true);
          let elapsed = 0;
          for (const dt of dts) {
            flow.update(dt);
            elapsed += dt;
            expect(flow.alpha).toBeGreaterThanOrEqual(0);
            expect(flow.alpha).toBeLessThanOrEqual(1);
          }
          // Advance enough to guarantee completion.
          flow.update(duration + 1);
          expect(flow.current).toBe('title');
          expect(flow.phase).toBe('idle');
          expect(flow.alpha).toBe(0);
          expect(elapsed).toBeGreaterThan(0);
        },
      ),
    );
  });

  it('collapses fades to instant when reducedMotion is enabled', async () => {
    await check(
      'sceneFlow reducedMotion instant',
      fc.property(fc.double({ min: 0.05, max: 3, noNaN: true, noDefaultInfinity: true }), (duration) => {
        const flow = new SceneFlow({ initial: 'title', defaultFadeSeconds: duration, getReducedMotion: () => true });
        const res = flow.transition('game', { durationSeconds: duration });
        expect(res.ok).toBe(true);
        expect(flow.current).toBe('game');
        expect(flow.phase).toBe('idle');
        expect(flow.alpha).toBe(0);
      }),
    );
  });
});

describe('input manager & deterministic replay properties', () => {
  it('replays recorded action sequences with identical per-tick state', async () => {
    await check(
      'input deterministic replay',
      fc.property(
        fc.array(
          fc.record({
            action: arbAction,
            pressed: fc.boolean(),
          }),
          { minLength: 1, maxLength: 40 },
        ),
        (steps) => {
          const recorder = new InputManager({ storage: createMemoryStore() });
          recorder.startRecording();
          const recordedTrace: Record<InputAction, { pressed: boolean; justPressed: boolean; justReleased: boolean }>[] = [];

          for (const step of steps) {
            recorder.injectAction(step.action, step.pressed);
            recorder.update();
            const snap = recorder.snapshot();
            const compact = {} as Record<InputAction, { pressed: boolean; justPressed: boolean; justReleased: boolean }>;
            for (const a of ALL_INPUT_ACTIONS) {
              compact[a] = { pressed: snap[a].pressed, justPressed: snap[a].justPressed, justReleased: snap[a].justReleased };
            }
            recordedTrace.push(compact);
          }

          const recording = recorder.stopRecording(42);
          const replayer = new InputManager({ storage: createMemoryStore() });
          replayer.startReplay(recording);

          for (let i = 0; i < steps.length; i++) {
            replayer.update();
            const snap = replayer.snapshot();
            for (const a of ALL_INPUT_ACTIONS) {
              expect(snap[a].pressed).toBe(recordedTrace[i][a].pressed);
              expect(snap[a].justPressed).toBe(recordedTrace[i][a].justPressed);
              expect(snap[a].justReleased).toBe(recordedTrace[i][a].justReleased);
            }
          }
        },
      ),
    );
  });

  it('persists rebindings across instances and normalizes move vector magnitude <= 1', async () => {
    await check(
      'input rebind persistence & move vector',
      fc.property(
        arbAction,
        fc.stringMatching(/^Key[A-Z]$/),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (action, code, up, down, left, right) => {
          const store = createMemoryStore();
          const a = new InputManager({ storage: store });
          a.setPrimaryKeyboardBinding(action, code);

          const b = new InputManager({ storage: store });
          const primary = b.getBindings()[action].find((bind) => bind.device === 'keyboard');
          expect(primary).toEqual({ device: 'keyboard', code });

          b.injectAction('moveUp', up);
          b.injectAction('moveDown', down);
          b.injectAction('moveLeft', left);
          b.injectAction('moveRight', right);
          b.update();
          const v = b.getMoveVector();
          expect(Math.hypot(v.x, v.y)).toBeLessThanOrEqual(1 + 1e-9);
        },
      ),
    );
  });
});

describe('audio mixer model properties', () => {
  it('clamps all bus volumes and effective gains to [0, 1] and zeroes them when muted', async () => {
    await check(
      'audio mixer gain clamping',
      fc.property(
        fc.array(fc.tuple(arbBus, fc.double({ min: -10, max: 10, noNaN: false })), { minLength: 1, maxLength: 20 }),
        fc.boolean(),
        (ops, muted) => {
          const mixer = new AudioMixerModel({ storage: createMemoryStore() });
          for (const [bus, vol] of ops) {
            mixer.setVolume(bus, vol);
          }
          mixer.setMuted(muted);
          const s = mixer.getSettings();
          for (const bus of ALL_AUDIO_BUSES) {
            expect(s[bus]).toBeGreaterThanOrEqual(0);
            expect(s[bus]).toBeLessThanOrEqual(1);
            const eff = mixer.effectiveGain(bus);
            expect(eff).toBeGreaterThanOrEqual(0);
            expect(eff).toBeLessThanOrEqual(1);
            if (muted) expect(eff).toBe(0);
          }
        },
      ),
    );
  });

  it('ducks music and monotonically recovers back to 1', async () => {
    await check(
      'audio mixer ducking recovery',
      fc.property(
        fc.double({ min: 0.05, max: 0.9, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.05, max: 1.0, noNaN: true, noDefaultInfinity: true }),
        (duckGain, hold) => {
          const mixer = new AudioMixerModel({ storage: createMemoryStore() });
          mixer.triggerDuck(duckGain, hold);
          expect(mixer.duckFactor).toBeLessThanOrEqual(duckGain + 1e-9);
          let prev = mixer.duckFactor;
          for (let i = 0; i < 40; i++) {
            const next = mixer.updateDuck(0.1);
            expect(next).toBeGreaterThanOrEqual(prev - 1e-9);
            expect(next).toBeLessThanOrEqual(1);
            prev = next;
          }
          expect(mixer.duckFactor).toBe(1);
        },
      ),
    );
  });
});

describe('camera 2D properties', () => {
  it('stays within world bounds after following arbitrary targets', async () => {
    await check(
      'camera bounds clamping',
      fc.property(
        fc.double({ min: 400, max: 2000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 300, max: 1500, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.5, max: 3, noNaN: true, noDefaultInfinity: true }),
        fc.array(fc.record({ x: arbFinite, y: arbFinite }), { minLength: 1, maxLength: 15 }),
        (worldW, worldH, zoom, targets) => {
          const viewW = 400;
          const viewH = 300;
          const bounds = { x: 0, y: 0, width: worldW, height: worldH };
          const cam = new Camera2D({ viewportWidth: viewW, viewportHeight: viewH, bounds, zoom, minZoom: 0.25, maxZoom: 4 });
          for (const t of targets) {
            cam.follow(t, 1 / 60);
            const vis = cam.visibleWorldRect();
            if (vis.width <= worldW + 1e-6) {
              expect(vis.x).toBeGreaterThanOrEqual(bounds.x - 1e-6);
              expect(vis.x + vis.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1e-6);
            } else {
              expect(cam.x).toBeCloseTo(bounds.x + bounds.width * 0.5, 4);
            }
            if (vis.height <= worldH + 1e-6) {
              expect(vis.y).toBeGreaterThanOrEqual(bounds.y - 1e-6);
              expect(vis.y + vis.height).toBeLessThanOrEqual(bounds.y + bounds.height + 1e-6);
            } else {
              expect(cam.y).toBeCloseTo(bounds.y + bounds.height * 0.5, 4);
            }
          }
        },
      ),
    );
  });

  it('screenToWorld and worldToScreen are exact inverses, and reducedMotion zeroes shake', async () => {
    await check(
      'camera transform inverse & reducedMotion shake',
      fc.property(
        arbFinite,
        arbFinite,
        arbFinite,
        arbFinite,
        fc.double({ min: 0.25, max: 4, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.1, max: 2, noNaN: true, noDefaultInfinity: true }),
        (cx, cy, sx, sy, zoom, trauma) => {
          const cam = new Camera2D({ x: cx, y: cy, zoom }, { getReducedMotion: () => true });
          const world = cam.screenToWorld(sx, sy);
          const back = cam.worldToScreen(world.x, world.y);
          expect(back.x).toBeCloseTo(sx, 5);
          expect(back.y).toBeCloseTo(sy, 5);

          cam.addTrauma(trauma);
          expect(cam.currentTrauma).toBeLessThanOrEqual(1);
          cam.updateShake(1 / 60);
          expect(cam.shakeOffset).toEqual({ x: 0, y: 0, angle: 0 });
        },
      ),
    );
  });
});

describe('tweens, timers, sequences & particles properties', () => {
  it('easings satisfy f(0)=0 and f(1)=1, and tweens always hit exact end value', async () => {
    await check(
      'tween exact end value',
      fc.property(
        arbEasing,
        arbFinite,
        arbFinite,
        fc.double({ min: 0, max: 2, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
        (easing, from, to, duration, delay) => {
          expect(EASINGS[easing](0)).toBe(0);
          expect(EASINGS[easing](1)).toBe(1);

          const mgr = new TweenManager();
          let last = from;
          let completedWith: number | null = null;
          const handle = mgr.add(
            { from, to, duration, delay, easing },
            {
              onUpdate: (v) => { last = v; },
              onComplete: (v) => { completedWith = v; },
            },
          );
          const steps = 25;
          const stepDt = (delay + duration + 0.1) / steps;
          for (let i = 0; i < steps; i++) mgr.update(stepDt);
          expect(handle.done).toBe(true);
          expect(handle.value).toBe(to);
          expect(last).toBe(to);
          expect(completedWith).toBe(to);
          expect(mgr.activeCount).toBe(0);
        },
      ),
    );
  });

  it('timers fire reliably and sequences execute in declared order', async () => {
    await check(
      'timers & sequences ordering',
      fc.property(
        fc.array(fc.double({ min: 0.01, max: 0.3, noNaN: true, noDefaultInfinity: true }), { minLength: 1, maxLength: 8 }),
        (waits) => {
          const log: number[] = [];
          const steps = waits.flatMap((w, idx) => [
            { kind: 'wait' as const, duration: w },
            { kind: 'call' as const, fn: () => log.push(idx) },
          ]);
          const seq = new SequenceRunner(steps);
          const total = waits.reduce((a, b) => a + b, 0);
          const timers = new TimerManager();
          let fired = false;
          timers.after(total, () => { fired = true; });

          for (let i = 0; i < 60; i++) {
            const dt = (total + 0.2) / 60;
            seq.update(dt);
            timers.update(dt);
          }
          expect(seq.done).toBe(true);
          expect(log).toEqual(waits.map((_, i) => i));
          expect(fired).toBe(true);
        },
      ),
    );
  });

  it('particles obey maxParticles cap, determinism, lifetime expiry, and reducedMotion', async () => {
    await check(
      'particle invariants',
      fc.property(
        fc.integer({ min: 1, max: 50 }),
        fc.integer({ min: 1, max: 100 }),
        fc.integer({ min: 1, max: 999999 }),
        (cap, burst, seed) => {
          const a = new ParticleSystem({ maxParticles: cap, seed });
          const b = new ParticleSystem({ maxParticles: cap, seed });
          const cfg = { maxParticles: cap, burstCount: burst, lifetime: [0.1, 0.3] as [number, number] };
          a.emitBurst(100, 100, cfg);
          b.emitBurst(100, 100, cfg);
          expect(a.count).toBeLessThanOrEqual(cap);
          expect(a.count).toBe(b.count);
          a.update(0.05);
          b.update(0.05);
          expect(a.active.map((p) => [p.x, p.y])).toEqual(b.active.map((p) => [p.x, p.y]));
          a.update(1.0);
          expect(a.count).toBe(0);

          const reduced = new ParticleSystem({ maxParticles: cap, seed, getReducedMotion: () => true });
          expect(reduced.emitBurst(100, 100, cfg)).toBe(0);
          expect(reduced.count).toBe(0);
        },
      ),
    );
  });
});

describe('game feel, accessibility & save slots properties', () => {
  it('gameFeel conserves time across hit-pause and respects reducedMotion', async () => {
    await check(
      'gameFeel hit-pause & reducedMotion',
      fc.property(
        fc.double({ min: 0.02, max: 0.5, noNaN: true, noDefaultInfinity: true }),
        fc.array(fc.double({ min: 0.005, max: 0.05, noNaN: true, noDefaultInfinity: true }), { minLength: 10, maxLength: 40 }),
        (pauseDur, dts) => {
          const feel = new GameFeel({ getReducedMotion: () => false });
          feel.triggerHitPause(pauseDur);
          let totalDt = 0;
          let simDt = 0;
          for (const dt of dts) {
            totalDt += dt;
            simDt += feel.consumeSimulationDt(dt);
          }
          expect(simDt).toBeCloseTo(Math.max(0, totalDt - pauseDur), 5);

          const reduced = new GameFeel({ getReducedMotion: () => true });
          reduced.triggerHitPause(pauseDur);
          reduced.triggerFlash({ color: '#fff', alpha: 0.9, duration: 0.5 });
          reduced.triggerSquash('hero', { scaleX: 1.5, scaleY: 0.6, duration: 0.5 });
          expect(reduced.consumeSimulationDt(0.016)).toBeCloseTo(0.016, 6);
          expect(reduced.flashAlpha).toBe(0);
          expect(reduced.getSquash('hero')).toEqual({ scaleX: 1, scaleY: 1 });
        },
      ),
    );
  });

  it('accessibility clamps textScale, persists settings, and provides valid palettes', async () => {
    await check(
      'accessibility persistence & palettes',
      fc.property(
        fc.boolean(),
        arbColorblind,
        fc.double({ min: 0.75, max: 1.75, noNaN: true, noDefaultInfinity: true }),
        fc.boolean(),
        (reducedMotion, colorblindMode, textScale, highContrastFocus) => {
          const store = createMemoryStore();
          const a = new AccessibilityStore({ storage: store, preferReducedMotion: false });
          const updated = a.update({ reducedMotion, colorblindMode, textScale, highContrastFocus });
          expect(updated.textScale).toBeGreaterThanOrEqual(0.75);
          expect(updated.textScale).toBeLessThanOrEqual(1.75);

          const b = new AccessibilityStore({ storage: store, preferReducedMotion: false });
          expect(b.get()).toEqual(updated);

          const pal = getColorblindPalette(colorblindMode);
          for (const hex of Object.values(pal)) {
            expect(hex).toMatch(/^#[0-9a-fA-F]{6}$/);
          }
        },
      ),
    );
  });

  it('saveSlots round-trips, migrates versioned payloads, and exports/imports cleanly', async () => {
    const V3Schema = z.strictObject({
      score: z.number().int().min(0),
      level: z.number().int().min(1),
      tag: z.string().min(1),
    });

    await check(
      'saveSlots round-trip & migrations',
      fc.property(
        fc.integer({ min: 0, max: 100000 }),
        fc.integer({ min: 1, max: 99 }),
        fc.stringMatching(/^[a-z]{3,10}$/),
        (score, level, tag) => {
          const store = createMemoryStore();
          const migrations = {
            1: (d: unknown) => ({ ...(d as { score: number }), level: 1 }),
            2: (d: unknown) => ({ ...(d as { score: number; level: number }), tag: 'migrated' }),
          };
          const mgr = new SaveSlotManager({
            namespace: 'test_ns',
            currentVersion: 3,
            schema: V3Schema,
            migrations,
            storage: store,
          });

          const writeRes = mgr.writeSlot('slot-1', { score, level, tag }, { label: 'Main', playtimeSeconds: 12.5 });
          expect(writeRes.ok).toBe(true);
          const loaded = mgr.readSlot('slot-1');
          expect(loaded?.data).toEqual({ score, level, tag });
          expect(loaded?.migratedFrom).toBeNull();

          const exported = mgr.exportSlot('slot-1');
          expect(exported).not.toBeNull();
          const imp = mgr.importSlot('slot-2', exported!);
          expect(imp.ok).toBe(true);
          expect(mgr.readSlot('slot-2')?.data).toEqual({ score, level, tag });

          // Seed a raw v1 save directly to verify sequential migration v1 -> v2 -> v3.
          store.setItem('test_ns:slot:legacy', JSON.stringify({
            meta: { slotId: 'legacy', version: 1, savedAt: new Date().toISOString(), label: 'Old', playtimeSeconds: 1 },
            data: { score },
          }));
          const migrated = mgr.readSlot('legacy');
          expect(migrated?.data).toEqual({ score, level: 1, tag: 'migrated' });
          expect(migrated?.migratedFrom).toBe(1);

          expect(mgr.deleteSlot('slot-2')).toBe(true);
          expect(mgr.readSlot('slot-2')).toBeNull();
        },
      ),
    );
  });
});
