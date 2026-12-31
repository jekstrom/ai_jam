/**
 * Runtime: owns the frame loop, input, HUD and the hot-swap slots, and exposes a
 * typed control API used by the keyboard, the HUD, URL jumps and the dev bridge.
 *
 * The runtime object itself lives in a hot slot. When main.ts is re-evaluated
 * (full reload), the previous runtime is disposed (listeners removed, loop
 * cancelled) and a new one attaches to the SAME game store, so the run continues.
 */
import { FIXED_DT } from '../engine/config.ts';
import { SaveSlot } from '../engine/save.ts';
import { defaultSceneState, type SceneState } from '../engine/testScene.ts';
import { Hud } from '../ui/hud.ts';
import { startViewport, toggleFullscreen } from '../ui/viewport.ts';
import type { SceneSystem } from '../systems/sceneSystem.ts';
import type { SceneRenderer } from '../systems/sceneRenderer.ts';
import { getTunables } from '../tuning/index.ts';
import type { TunablesRegistry, TunableValue } from '../tuning/registry.ts';
import { getOrCreateHotSlot } from './hotState.ts';
import { HotSlot } from './hotSwap.ts';
import { getGameStore, replaceScene, type GameStore, type JumpInfo } from './store.ts';
import { parseJumpRequest, parseJumpSearch, type JumpParseResult } from './jumps.ts';
import { stateForJump } from './jumpState.ts';
import { showJumpError } from './errorOverlay.ts';
import { DevloopError, toToolError, type ToolError } from './errors.ts';

const SAVE_KEY = 'starter_save';
const SAVE_VERSION = 1;

export interface RuntimeHooks {
  flash(text: string): void;
}

export class Runtime {
  readonly store: GameStore;
  readonly tunables: TunablesRegistry;
  system: HotSlot<SceneSystem>;
  renderer: HotSlot<SceneRenderer>;
  jumpError: ToolError | null = null;
  readonly storeRestored: boolean;

  private hud: Hud | null = null;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private saves: SaveSlot<SceneState>;
  private cleanups: (() => void)[] = [];
  private raf = 0;
  private disposed = false;
  private message = '';
  private messageUntil = 0;
  recordingLabel: () => string | null = () => null;
  devHelp: string[] = [];
  private viewport: { beginFrame(): void } | null = null;
  private overlay: HTMLElement;

  constructor(storeRestored: boolean, initialSystem: SceneSystem, initialRenderer: SceneRenderer) {
    this.storeRestored = storeRestored;
    this.store = getGameStore();
    this.tunables = getTunables().registry;
    this.system = new HotSlot<SceneSystem>('scene', initialSystem);
    this.renderer = new HotSlot<SceneRenderer>('scene-renderer', initialRenderer);
    this.canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d') as CanvasRenderingContext2D;
    this.overlay = document.getElementById('ui-overlay') as HTMLElement;
    this.saves = new SaveSlot<SceneState>({ key: SAVE_KEY, version: SAVE_VERSION, defaults: () => defaultSceneState() });
    this.bindSystem();
  }

  private bindSystem(): void {
    const ref = this.store.advanceRef;
    ref.fn = (state) => this.system.current.step(state, FIXED_DT, this.sceneTuning());
  }

  sceneTuning() {
    const t = this.tunables;
    return {
      speed: t.getNumber('scene.speed'),
      squareSize: t.getNumber('scene.squareSize'),
      hueStepMin: t.getNumber('scene.hueStepMin'),
      hueStepMax: t.getNumber('scene.hueStepMax'),
    };
  }

  flash(text: string): void {
    this.message = text;
    this.messageUntil = performance.now() + 2500;
  }

  // ---------- lifecycle ----------

  mount(options: { applyUrlJump: boolean }): void {
    this.overlay.replaceChildren();
    if (options.applyUrlJump) this.applyUrlJump(location.search);
    else if (this.jumpError) showJumpError(this.jumpError);

    this.hud = new Hud(this.overlay, {
      togglePause: () => this.store.stepper.togglePause(),
      step: () => this.store.stepper.step(),
      save: () => this.flash(this.saves.save(this.store.scene) ? 'saved' : 'save failed'),
      load: () => this.loadSave(),
      reset: () => this.resetScene(),
      toggleFullscreen: () => void toggleFullscreen(),
      toggleClean: () => document.body.classList.toggle('clean-shot'),
    });
    for (const h of this.devHelp) this.hud.setDevHelp(h);

    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
      const stepper = this.store.stepper;
      switch (e.key) {
        case 'p': case 'P': stepper.togglePause(); break;
        case '.': stepper.step(); break;
        case 's': case 'S': this.flash(this.saves.save(this.store.scene) ? 'saved' : 'save failed'); break;
        case 'l': case 'L': this.loadSave(); break;
        case 'r': case 'R': this.resetScene(); break;
        case 'f': case 'F': void toggleFullscreen(); break;
        case 'h': case 'H': document.body.classList.toggle('clean-shot'); break;
      }
    };
    window.addEventListener('keydown', onKey);
    this.cleanups.push(() => window.removeEventListener('keydown', onKey));

    this.viewport = startViewport(this.canvas, this.ctx);
    let last = performance.now();
    let fps = 60;
    let hudTimer = 0;
    const frame = (now: number) => {
      if (this.disposed) return;
      const elapsed = (now - last) / 1000;
      last = now;
      if (elapsed > 0) fps = fps * 0.9 + (1 / elapsed) * 0.1;
      const stepper = this.store.stepper;
      const clock = this.store.clock;
      const due = clock.add(elapsed);
      if (stepper.isPaused) clock.clear();
      else stepper.run(due);

      this.viewport!.beginFrame();
      const s = this.store.scene;
      const t = this.tunables;
      this.renderer.current.draw(this.ctx, s, {
        squareSize: t.getNumber('scene.squareSize'),
        showBorder: t.getBoolean('render.showBorder'),
        saturation: t.getNumber('render.saturation'),
        lightness: t.getNumber('render.lightness'),
        background: String(t.get('render.background')),
      });

      hudTimer += elapsed;
      if (hudTimer > 0.1 || stepper.isPaused) {
        hudTimer = 0;
        if (now > this.messageUntil) this.message = '';
        this.hud?.update(stepper, {
          fps,
          tick: s.tick,
          bounces: s.bounces,
          seed: s.seed,
          message: this.message,
          recording: this.recordingLabel(),
        });
      }
      this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    for (const c of this.cleanups) c();
    this.cleanups = [];
  }

  addCleanup(fn: () => void): void {
    this.cleanups.push(fn);
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  // ---------- game actions ----------

  loadSave(): void {
    const loaded = this.saves.load();
    if (!loaded) return this.flash('no save');
    replaceScene(this.store, this.store.sceneId, loaded);
    this.flash('loaded');
  }

  resetScene(): void {
    replaceScene(this.store, this.store.sceneId, defaultSceneState(this.store.scene.seed));
    this.flash('reset');
  }

  /** Loads the save on a fresh start, as the starter did, unless a URL jump overrides it. */
  loadInitialSave(): void {
    const loaded = this.saves.load();
    if (loaded) {
      this.store.scene = loaded;
      this.flash('loaded save');
    }
  }

  // ---------- jumps ----------

  applyUrlJump(search: string): JumpParseResult {
    const result = parseJumpSearch(search);
    if (!result.ok) {
      this.jumpError = result.error;
      showJumpError(result.error);
      console.error(`[jump] ${result.error.code}: ${result.error.message}`);
      this.loadInitialSave();
      return result;
    }
    this.jumpError = null;
    showJumpError(null);
    if (result.present) this.applyResolvedJump(result.jump, 'url');
    else this.loadInitialSave();
    return result;
  }

  private applyResolvedJump(jump: { scene: string; seed: number | null; preset: string | null }, source: JumpInfo['source']): void {
    const state = stateForJump({ scene: jump.scene as 'test', seed: jump.seed, preset: jump.preset as never }, this.store.scene.seed);
    replaceScene(this.store, jump.scene, state);
    this.store.lastJump = { scene: jump.scene, seed: jump.seed, preset: jump.preset, source };
  }

  /** Typed jump API (same schema as URL params). Throws DevloopError on invalid input. */
  jump(request: unknown, source: JumpInfo['source'] = 'api'): { jump: JumpInfo; scene: SceneState } {
    const result = parseJumpRequest(request);
    if (!result.ok) {
      const req = (request ?? {}) as Record<string, unknown>;
      let err = result.error;
      if (typeof req.scene === 'string' && req.scene !== 'test') err = { code: 'UNKNOWN_SCENE', message: `Unknown scene "${req.scene}". Known scenes: test`, details: err.details };
      else if (typeof req.preset === 'string' && !['default', 'center', 'topLeft', 'bottomRight'].includes(req.preset)) err = { code: 'UNKNOWN_PRESET', message: `Unknown preset "${req.preset}". Known presets: default, center, topLeft, bottomRight`, details: err.details };
      throw new DevloopError(err.code, err.message, err.details);
    }
    this.jumpError = null;
    showJumpError(null);
    this.applyResolvedJump(result.jump, source);
    return { jump: this.store.lastJump!, scene: structuredClone(this.store.scene) };
  }

  // ---------- simulation control ----------

  simStatus() {
    const st = this.store.stepper;
    return { mode: st.currentMode, eventsApplied: st.eventsApplied, last: st.last };
  }

  pause() { this.store.stepper.pause(); return this.simStatus(); }
  resume() { this.store.stepper.resume(); return this.simStatus(); }

  step(count = 1) {
    const stepped = [];
    for (let i = 0; i < count; i++) stepped.push(this.store.stepper.step());
    return { ...this.simStatus(), stepped };
  }

  /** Runs N events immediately regardless of pause, then restores the previous mode. */
  runTicks(ticks: number) {
    const st = this.store.stepper;
    const wasPaused = st.isPaused;
    const start = performance.now();
    const before = this.store.scene.bounces;
    st.resume();
    let ran = 0;
    try {
      ran = st.run(ticks);
    } finally {
      if (wasPaused) st.pause();
      this.store.clock.clear();
    }
    return { ...this.simStatus(), ran, elapsedMs: performance.now() - start, bounces: this.store.scene.bounces - before };
  }

  // ---------- snapshots ----------

  snapshot() {
    const s = this.store;
    return {
      sceneId: s.sceneId,
      scene: structuredClone(s.scene),
      sim: this.simStatus(),
      tunables: this.tunables.all() as Record<string, TunableValue>,
      lastJump: s.lastJump,
      jumpError: this.jumpError,
      hot: {
        reloads: s.reloads,
        systemSwaps: this.system.swapCount,
        rendererSwaps: this.renderer.swapCount,
        storeRestored: this.storeRestored,
      },
      page: { url: location.href, dev: import.meta.env.DEV, uptimeMs: Date.now() - s.startedAt },
    };
  }
}

interface RuntimeSlot {
  runtime: Runtime | null;
}

/** Creates the runtime for this evaluation, disposing the previous one. */
export function bootRuntime(initialSystem: SceneSystem, initialRenderer: SceneRenderer): { runtime: Runtime; restored: boolean } {
  const storeSlot = getOrCreateHotSlot<GameStore | null>('__probe', () => null);
  void storeSlot;
  const restored = getGameStore !== undefined && isStoreRestored();
  const slot = getOrCreateHotSlot<RuntimeSlot>('runtime', () => ({ runtime: null }));
  const previous = slot.get().runtime;
  if (previous) {
    try { previous.dispose(); } catch (err) { console.error('[runtime] dispose failed', err); }
  }
  const runtime = new Runtime(restored, initialSystem, initialRenderer);
  if (previous) {
    runtime.jumpError = previous.jumpError;
    getGameStore().reloads += 1;
  }
  slot.get().runtime = runtime;
  return { runtime, restored };
}

let storeWasRestored = false;
export function markStoreRestored(v: boolean): void {
  storeWasRestored = v;
}
function isStoreRestored(): boolean {
  return storeWasRestored;
}

export { toToolError };
