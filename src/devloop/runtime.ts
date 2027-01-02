/**
 * Runtime: owns the frame loop, reusable game systems, input, HUD, screens,
 * and hot-swap slots, and exposes a typed control API used by keyboard/gamepad,
 * UI screens, URL jumps and the dev bridge.
 *
 * The runtime object itself lives in a hot slot. When main.ts is re-evaluated
 * (full reload), the previous runtime is disposed (listeners removed, loop
 * cancelled) and a new one attaches to the SAME game store, so the run continues.
 */
import { z } from 'zod';
import { CANVAS_H, CANVAS_W, FIXED_DT } from '../engine/config.ts';
import { SaveSlot } from '../engine/save.ts';
import { defaultSceneState, type SceneEvent, type SceneState } from '../engine/testScene.ts';
import { Hud } from '../ui/hud.ts';
import { ScreenManager } from '../ui/screens.ts';
import { SliceView } from '../ui/sliceView.ts';
import { startViewport, toggleFullscreen } from '../ui/viewport.ts';
import type { SceneSystem } from '../systems/sceneSystem.ts';
import type { SceneRenderer } from '../systems/sceneRenderer.ts';
import { AccessibilityStore } from '../systems/accessibility.ts';
import { applyAccessibilityToDocument, detectSystemReducedMotion } from '../ui/accessibilityDom.ts';
import { AudioMixer } from '../ui/audioWeb.ts';
import { attachFightAudioBridge } from '../systems/fightAudioBridge.ts';
import {
  SliceLoop,
  SliceSaveStateSchema,
  type SliceSaveState,
  type SliceSnapshot,
} from '../systems/sliceLoop.ts';
import { FloorRunLoop } from '../systems/floorRunLoop.ts';
import { getSliceContentEntries } from '../game/contentBundle.ts';
import { getFloorRunContent } from '../game/floorContentBundle.ts';
import type { RigPlayer } from '../anim/player.ts';
import type { AssetLoader } from '../assets/loader.ts';
import { BootAssetLoader } from '../assets/boot.ts';
import { Camera2D } from '../systems/camera.ts';
import { GameFeel } from '../systems/gameFeel.ts';
import { InputManager } from '../systems/input.ts';
import { attachBrowserInput, pollBrowserGamepads } from '../ui/inputDom.ts';
import { TimerManager, TweenManager } from '../systems/motion.ts';
import { ParticleSystem } from '../systems/particles.ts';
import { SaveSlotManager, type SaveSlotId, type SaveSlotMeta } from '../systems/saveSlots.ts';
import { SceneFlow, type FlowSceneId } from '../systems/sceneFlow.ts';
import { Telemetry } from '../systems/telemetry.ts';
import { PerfGuard } from '../dice/perfGuard.ts';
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

const SceneStateSchema: z.ZodType<SceneState> = z.strictObject({
  seed: z.number().int(),
  rngState: z.number().int(),
  tick: z.number().int().min(0),
  x: z.number().finite(),
  y: z.number().finite(),
  vx: z.number().finite(),
  vy: z.number().finite(),
  bounces: z.number().int().min(0),
  hue: z.number().finite(),
});

export interface RuntimeHooks {
  flash(text: string): void;
}

export class Runtime {
  readonly store: GameStore;
  readonly tunables: TunablesRegistry;
  readonly accessibility: AccessibilityStore;
  readonly flow: SceneFlow;
  readonly input: InputManager;
  readonly audio: AudioMixer;
  readonly assets: AssetLoader;
  readonly bootAssets: BootAssetLoader;
  readonly camera: Camera2D;
  readonly tweens: TweenManager;
  readonly timers: TimerManager;
  readonly particles: ParticleSystem;
  readonly feel: GameFeel;
  readonly saveSlots: SaveSlotManager<SceneState>;
  readonly sliceSaves: SaveSlotManager<SliceSaveState>;
  readonly telemetry: Telemetry;
  readonly perfGuard: PerfGuard;
  readonly slice: SliceLoop;
  readonly floorRun: FloorRunLoop;
  private captureCanvas: HTMLCanvasElement | null = null;

  system: HotSlot<SceneSystem>;
  renderer: HotSlot<SceneRenderer>;
  jumpError: ToolError | null = null;
  readonly storeRestored: boolean;

  private hud: Hud | null = null;
  private screens: ScreenManager | null = null;
  private sliceView: SliceView | null = null;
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

    this.accessibility = new AccessibilityStore({ preferReducedMotion: detectSystemReducedMotion() });
    const isReduced = () => this.accessibility.get().reducedMotion;

    this.flow = new SceneFlow({ initial: 'boot', defaultFadeSeconds: 0.22, getReducedMotion: isReduced });
    this.input = new InputManager();
    this.audio = new AudioMixer();
    this.slice = new SliceLoop({
      seed: this.store.scene.seed,
      entriesById: getSliceContentEntries(),
    });
    this.floorRun = new FloorRunLoop({
      seed: this.store.scene.seed,
      content: getFloorRunContent(),
    });
    this.cleanups.push(attachFightAudioBridge(this.slice, { sink: this.audio }).detach);
    this.bootAssets = new BootAssetLoader({
      audio: this.audio,
      config: { baseUrl: import.meta.env.BASE_URL || './' },
    });
    this.assets = this.bootAssets.loader;
    this.cleanups.push(() => this.bootAssets.dispose());
    this.camera = new Camera2D(
      {
        viewportWidth: CANVAS_W,
        viewportHeight: CANVAS_H,
        x: CANVAS_W * 0.5,
        y: CANVAS_H * 0.5,
        deadzoneWidth: 160,
        deadzoneHeight: 100,
        bounds: { x: 0, y: 0, width: CANVAS_W, height: CANVAS_H },
        followLerp: 0.14,
      },
      { getReducedMotion: isReduced },
    );
    this.tweens = new TweenManager();
    this.timers = new TimerManager();
    this.particles = new ParticleSystem({ maxParticles: 300, seed: 4242, getReducedMotion: isReduced });
    this.feel = new GameFeel({ getReducedMotion: isReduced });
    this.saveSlots = new SaveSlotManager<SceneState>({
      namespace: 'starter_slots',
      currentVersion: 1,
      schema: SceneStateSchema,
    });
    this.sliceSaves = new SaveSlotManager<SliceSaveState>({
      namespace: 'pip_slice_slots',
      currentVersion: 1,
      schema: SliceSaveStateSchema,
    });

    applyAccessibilityToDocument(this.accessibility.get());
    const unsubAcc = this.accessibility.subscribe((s) => applyAccessibilityToDocument(s));
    this.cleanups.push(unsubAcc);

    this.telemetry = new Telemetry({ isDev: import.meta.env.DEV });
    this.perfGuard = new PerfGuard({
      onCapChange: (ev) => {
        this.telemetry.track('perf_guard_cap_changed', {
          fromCap: ev.fromCap,
          toCap: ev.toCap,
          avgFrameMs: Math.round(ev.avgFrameMs * 10) / 10,
          direction: ev.direction,
          renderCapLimit: ev.renderCapLimit,
          effectiveCap: ev.effectiveCap,
          engineAutoTuneCap: ev.engineAutoTuneCap,
          heroDieCap: ev.heroDieCap,
          workerMeanStepMs: ev.workerMeanStepMs,
          workerP95StepMs: ev.workerP95StepMs,
          ticksPerSec: ev.ticksPerSec,
          droppedSeconds: ev.droppedSeconds,
          eventRingOverflows: ev.eventRingOverflows,
        });
      },
    });
    this.telemetry.start(storeRestored ? 'reload' : 'load');
    // Scene flow drives scene_enter and scene_exit automatically.
    let lastScene: FlowSceneId = this.flow.current;
    const unsubFlowTelemetry = this.flow.subscribe((snap) => {
      if (snap.current !== lastScene) {
        this.telemetry.sceneChanged(snap.current, lastScene);
        lastScene = snap.current;
      }
    });
    this.cleanups.push(unsubFlowTelemetry);
    let lastAcc = this.accessibility.get();
    const unsubAccDetail = this.accessibility.subscribe((s) => {
      if (s.reducedMotion !== lastAcc.reducedMotion) this.telemetry.settingChanged('reducedMotion', s.reducedMotion);
      if (s.colorblindMode !== lastAcc.colorblindMode) this.telemetry.settingChanged('colorblindMode', s.colorblindMode);
      if (s.textScale !== lastAcc.textScale) this.telemetry.settingChanged('textScale', s.textScale);
      if (s.highContrastFocus !== lastAcc.highContrastFocus) this.telemetry.settingChanged('highContrastFocus', s.highContrastFocus);
      lastAcc = s;
    });
    this.cleanups.push(unsubAccDetail);
    let lastAudio = this.audio.model.getSettings();
    const unsubAudio = this.audio.model.subscribe((s) => {
      for (const bus of ['master', 'music', 'sfx', 'ui'] as const) {
        if (s[bus] !== lastAudio[bus]) this.telemetry.settingChanged('volume_' + bus, s[bus]);
      }
      if (s.muted !== lastAudio.muted) this.telemetry.settingChanged('muted', s.muted);
      lastAudio = s;
    });
    this.cleanups.push(unsubAudio);

    this.bindSystem();
  }

  private bindSystem(): void {
    const ref = this.store.advanceRef;
    ref.fn = (state) => {
      const event = this.system.current.step(state, FIXED_DT, this.sceneTuning());
      this.slice.stepTick();
      this.onSimulationEvent(state, event);
      return event;
    };
  }

  private onSimulationEvent(state: SceneState, event: SceneEvent): void {
    if (this.flow.current !== 'game') return;
    if (event.walls.length > 0) {
      const size = this.tunables.getNumber('scene.squareSize');
      const cx = state.x + size * 0.5;
      const cy = state.y + size * 0.5;
      const color = `hsl(${state.hue} 70% 60%)`;
      this.camera.addTrauma(0.26);
      this.particles.emitBurst(cx, cy, {
        burstCount: 10,
        color,
        shape: 'square',
        speed: [50, 170],
        lifetime: [0.2, 0.45],
        size: [3, 6],
        gravityY: 140,
      });
      this.feel.triggerHitPause(0.025);
      this.feel.triggerSquash('square', { scaleX: 1.28, scaleY: 0.76, duration: 0.16 });
      this.feel.triggerFlash({ color: '#ffffff', alpha: 0.1, duration: 0.1 });
      this.feel.spawnPopup({ x: cx, y: cy - 10, text: `#${state.bounces}`, color: '#ffffff', duration: 0.65, rise: 32 });
      this.audio.playTone({ bus: 'sfx', frequency: 240 + (state.bounces % 8) * 45, duration: 0.07, volume: 0.15 });
    }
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
    let jumpedViaUrl = false;
    if (options.applyUrlJump) {
      const res = this.applyUrlJump(location.search);
      jumpedViaUrl = res.ok && res.present;
    } else if (this.jumpError) {
      showJumpError(this.jumpError);
    }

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

    this.sliceView = new SliceView({
      root: this.overlay,
      flow: this.flow,
      slice: this.slice,
      accessibility: this.accessibility,
      isSettingsOpen: () => this.screens?.isSettingsOpen ?? false,
      onOpenSettings: () => {
        this.screens?.openSettings();
      },
      onPause: () => {
        this.flow.transition('pause', { instant: true });
      },
      onReturnTitle: () => {
        this.flow.transition('title');
      },
    });

    this.screens = new ScreenManager({
      root: this.overlay,
      flow: this.flow,
      input: this.input,
      audio: this.audio,
      accessibility: this.accessibility,
      hasContinueSave: () =>
        this.sliceSaves.getLatestSlot() !== null
        || this.saveSlots.getLatestSlot() !== null
        || this.saves.load() !== null,
      telemetry: this.telemetry,
      bootAssets: this.bootAssets,
      onSettingsChange: () => {
        this.sliceView?.syncVisibility();
      },
      onStartNew: (hostClass) => {
        this.telemetry.runStart('new');
        this.resetScene();
        this.slice.restart(this.store.scene.seed);
        if (hostClass) {
          this.slice.pickHost(hostClass);
        }
        this.particles.clear();
        this.feel.clear();
        this.flow.transition('game');
      },
      getPlayableHosts: () => this.slice.snapshot().hosts,
      onContinue: () => {
        this.telemetry.runStart('continue');
        const latest = this.saveSlots.getLatestSlot();
        const loaded = latest ? this.saveSlots.readSlot(latest.slotId)?.data ?? null : this.saves.load();
        if (loaded) replaceScene(this.store, this.store.sceneId, loaded);
        const latestSlice = this.sliceSaves.getLatestSlot();
        const loadedSlice = latestSlice ? this.sliceSaves.readSlot(latestSlice.slotId) : null;
        if (loadedSlice) {
          this.slice.importSave(loadedSlice.data);
        }
        this.flow.transition('game');
      },
      onSaveSlot: () => {
        const snap = this.slice.snapshot();
        this.saveSlots.writeSlot('slot-1', this.store.scene, {
          label: `Seed ${snap.seed}`,
          playtimeSeconds: this.store.scene.tick * FIXED_DT,
        });
        this.sliceSaves.writeSlot('slot-1', this.slice.exportSave(), {
          label: `Seed ${snap.seed} (${snap.sliceState})`,
          playtimeSeconds: snap.tick * FIXED_DT,
        });
        this.saves.save(this.store.scene);
      },
      onToggleFullscreen: () => { void toggleFullscreen(); },
      getRunStats: () => ({
        tick: this.store.scene.tick,
        bounces: this.store.scene.bounces,
        seed: this.store.scene.seed,
      }),
    });

    // Boot -> Title by default after assets load, or Boot -> Game for a URL debug jump.
    const bootTarget: FlowSceneId = jumpedViaUrl ? 'game' : 'title';
    void this.bootAssets.start().then(() => {
      if (this.disposed) return;
      if (import.meta.env.DEV) this.assets.enableDevHotReload();
      const flow = this.flow.snapshot();
      // The dev bridge may already have moved out of boot while assets were loading.
      if (flow.current === 'boot' && flow.pending === null) {
        this.flow.transition(bootTarget, { instant: true });
      }
    });

    const detachInput = attachBrowserInput(this.input);
    this.cleanups.push(detachInput);

    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === 'f' || e.key === 'F') { void toggleFullscreen(); return; }
      if (this.flow.current !== 'game' || this.screens?.isSettingsOpen) return;
      if (e.code === 'Space') {
        if (e.target instanceof HTMLButtonElement) return;
        e.preventDefault();
        this.store.stepper.togglePause();
      }
      else if (e.key === '.') this.store.stepper.step();
      else if (e.key === 's' || e.key === 'S') this.flash(this.saves.save(this.store.scene) ? 'saved' : 'save failed');
      else if (e.key === 'l' || e.key === 'L') this.loadSave();
      else if (e.key === 'r' || e.key === 'R') this.resetScene();
      else if (e.key === 'h' || e.key === 'H') document.body.classList.toggle('clean-shot');
    };
    window.addEventListener('keydown', onKey);
    this.cleanups.push(() => window.removeEventListener('keydown', onKey));

    this.viewport = startViewport(this.canvas, this.ctx);

    let last = performance.now();
    let fps = 60;
    let hudTimer = 0;

    const frame = (now: number) => {
      if (this.disposed) return;
      const elapsed = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (elapsed > 0) fps = fps * 0.9 + (1 / elapsed) * 0.1;

      this.input.update(pollBrowserGamepads());
      this.flow.update(elapsed);
      this.screens?.updateFade();
      this.screens?.pollGamepadNav();
      this.audio.update(elapsed);
      this.tweens.update(elapsed, { reducedMotion: this.accessibility.get().reducedMotion });
      this.timers.update(elapsed);

      if (this.flow.current === 'game' && !this.screens?.isSettingsOpen) {
        if (this.input.justPressed('pause')) {
          this.flow.transition('pause', { instant: true });
        } else {
          const move = this.input.getMoveVector();
          if (move.x !== 0 || move.y !== 0) {
            const speed = this.tunables.getNumber('scene.speed');
            this.store.scene.vx = move.x !== 0 ? Math.sign(move.x) * speed : this.store.scene.vx;
            this.store.scene.vy = move.y !== 0 ? Math.sign(move.y) * speed : this.store.scene.vy;
          }
          if (this.input.justPressed('primary')) {
            const size = this.tunables.getNumber('scene.squareSize');
            const cx = this.store.scene.x + size * 0.5;
            const cy = this.store.scene.y + size * 0.5;
            this.particles.emitBurst(cx, cy, { burstCount: 14, color: this.accessibility.palette().accent, shape: 'ring' });
            this.feel.triggerSquash('square', { scaleX: 1.35, scaleY: 0.72, duration: 0.18 });
            this.feel.spawnPopup({ x: cx, y: cy - 16, text: '+1', color: this.accessibility.palette().accent });
            this.audio.playTone({ bus: 'sfx', frequency: 660, duration: 0.08, volume: 0.2 });
          }
        }
      }

      const { stepper, clock } = this.store;
      const shouldStepSim = this.flow.current !== 'pause' && this.flow.current !== 'boot';
      const simDt = shouldStepSim ? this.feel.consumeSimulationDt(elapsed) : 0;
      if (shouldStepSim && !stepper.isPaused) {
        const steps = clock.add(simDt);
        if (steps > 0) stepper.run(steps);
      } else if (!shouldStepSim) {
        clock.clear();
      }

      const s = this.store.scene;
      const t = this.tunables;
      const sqSize = t.getNumber('scene.squareSize');
      this.camera.follow({ x: s.x + sqSize * 0.5, y: s.y + sqSize * 0.5 }, elapsed);
      this.particles.update(elapsed);
      this.feel.update(elapsed);

      this.viewport?.beginFrame();
      this.ctx.save();
      this.camera.applyToContext(this.ctx);
      const squash = this.feel.getSquash('square');
      this.renderer.current.draw(this.ctx, s, {
        squareSize: sqSize,
        showBorder: t.getBoolean('render.showBorder'),
        saturation: t.getNumber('render.saturation'),
        lightness: t.getNumber('render.lightness'),
        background: String(t.get('render.background')),
        scaleX: squash.scaleX,
        scaleY: squash.scaleY,
      });
      this.particles.draw(this.ctx);
      this.feel.drawPopups(this.ctx);
      this.ctx.restore();
      this.feel.drawFlash(this.ctx, CANVAS_W, CANVAS_H);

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
    this.sliceView?.dispose();
    this.sliceView = null;
    this.screens?.dispose();
    this.telemetry.dispose();
    this.screens = null;
    this.audio.dispose();
    for (const c of this.cleanups) c();
    this.cleanups = [];
  }

  /** Load the sound catalog, then connect a skeletal animation player to this runtime's audio. */
  async connectRigAudio(player: RigPlayer, isActive: () => boolean = () => true): Promise<boolean> {
    await this.bootAssets.start();
    if (this.disposed || !isActive()) return false;
    try {
      await this.audio.preloadSfxCatalog();
      if (this.disposed || !isActive()) return false;
      player.setAudioSink(this.audio);
      return true;
    } catch (err) {
      if (!this.disposed && isActive()) {
        console.warn('[anim] Could not load animation sounds', err);
      }
      return false;
    }
  }

  addCleanup(fn: () => void): void {
    this.cleanups.push(fn);
  }

  setCaptureCanvas(canvas: HTMLCanvasElement | null): void {
    this.captureCanvas = canvas;
  }

  getCanvas(): HTMLCanvasElement {
    return this.captureCanvas ?? this.canvas;
  }

  /** Saves the current ENG-05/ENG-06 slice run (including PRNG streams) to a named slot. */
  saveSliceRun(
    slotId: SaveSlotId = 'slot-1',
    label?: string,
  ): { slotId: SaveSlotId; meta: SaveSlotMeta; snapshot: SliceSnapshot } {
    const payload = this.slice.exportSave();
    const res = this.sliceSaves.writeSlot(slotId, payload, {
      label: label ?? `Seed ${payload.seed} (${payload.sliceState})`,
      playtimeSeconds: payload.tick * FIXED_DT,
    });
    if (!res.ok) {
      throw new DevloopError('WRITE_FAILED', `Failed to save slice run to slot "${slotId}": ${res.reason}`);
    }
    return {
      slotId: res.meta.slotId,
      meta: res.meta,
      snapshot: this.slice.snapshot(),
    };
  }

  /** Loads a saved slice run from a named slot and restores exact PRNG stream continuity. */
  loadSliceRun(
    slotId: SaveSlotId = 'slot-1',
  ): { slotId: SaveSlotId; meta: SaveSlotMeta; snapshot: SliceSnapshot } {
    const loaded = this.sliceSaves.readSlot(slotId);
    if (!loaded) {
      throw new DevloopError('INVALID_INPUT', `No valid slice save found in slot "${slotId}".`);
    }
    const snapshot = this.slice.importSave(loaded.data);
    return {
      slotId: loaded.meta.slotId,
      meta: loaded.meta,
      snapshot,
    };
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

  // ---------- flow control ----------

  transitionFlow(to: FlowSceneId, instant = false) {
    const res = this.flow.transition(to, { instant });
    if (!res.ok) throw new DevloopError('INVALID_INPUT', res.reason);
    return res.snapshot;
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
