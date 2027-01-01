import type { SpriteAtlas } from '../assets/schemas.ts';
import { CanvasRigRenderer, type RigBounds } from '../anim/canvasRigRenderer.ts';
import type { RigPlayer } from '../anim/player.ts';
import { createCharacterPlayer, EquipmentRigPlayer, type EquipmentMode } from '../anim/equipment.ts';
import { measureCharacterBounds } from '../anim/framing.ts';
import type { CompiledClip, CompiledRig } from '../anim/solver.ts';

export interface CutoutCharacter {
  rig: CompiledRig;
  clips: readonly CompiledClip[];
  atlas: SpriteAtlas;
  image: HTMLImageElement;
}

export interface CutoutStageOptions {
  label: string;
  load: () => Promise<CutoutCharacter>;
  reducedMotion?: boolean;
  equipment?: EquipmentMode;
}

/** Owns one persistent stage across DOM rerenders; gameplay remains independent of art loading. */
export class CutoutStage {
  readonly element = document.createElement('div');
  private readonly canvas = document.createElement('canvas');
  private readonly message = document.createElement('span');
  private readonly context: CanvasRenderingContext2D | null;
  private readonly resizeObserver: ResizeObserver;
  private readonly motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  private player: RigPlayer | null = null;
  private renderer: CanvasRigRenderer | null = null;
  private bounds: RigBounds = { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  private equipment: EquipmentMode;
  private paused = false;
  private queue: string[] = [];
  private requested = ['idle'];
  private active = false;
  private reducedMotion: boolean;
  private disposed = false;
  private raf = 0;
  private lastTime = 0;
  private frames = 0;

  constructor(options: CutoutStageOptions) {
    this.reducedMotion = options.reducedMotion ?? false;
    this.equipment = options.equipment ?? 'one-hand';
    this.element.className = 'cutout-stage';
    this.element.dataset.state = 'loading';
    this.element.setAttribute('role', 'img');
    this.element.setAttribute('aria-label', options.label);
    this.canvas.setAttribute('aria-hidden', 'true');
    this.message.className = 'cutout-stage-message';
    this.message.textContent = 'Loading character…';
    this.element.append(this.canvas, this.message);
    this.context = this.canvas.getContext('2d');
    this.resizeObserver = new ResizeObserver(() => {
      this.draw();
      this.syncPlayback();
    });
    this.resizeObserver.observe(this.element);
    document.addEventListener('visibilitychange', this.syncPlayback);
    window.addEventListener('resize', this.onResize);
    this.motionQuery.addEventListener('change', this.onMotionChange);
    void this.load(options.load);
  }

  private async load(load: CutoutStageOptions['load']): Promise<void> {
    try {
      const character = await load();
      if (this.disposed) return;
      if (!this.context) throw new Error('Canvas2D is unavailable');
      this.player = createCharacterPlayer(character.rig, character.clips);
      this.renderer = new CanvasRigRenderer(character.rig, character.atlas, character.image);
      this.bounds = measureCharacterBounds(this.player, character.clips, this.renderer);
      if (this.player instanceof EquipmentRigPlayer) this.player.setEquipment(this.equipment);
      this.element.dataset.state = 'ready';
      this.element.dataset.character = character.rig.id;
      this.message.hidden = true;
      this.playSequence(this.requested);
    } catch (error) {
      if (this.disposed) return;
      this.element.dataset.state = 'error';
      this.message.textContent = 'Character art unavailable';
      console.warn('[cutout] Could not load character art', error);
    }
  }

  setActive(active: boolean): void {
    this.active = active;
    this.draw();
    this.syncPlayback();
  }

  setEquipment(mode: EquipmentMode): void {
    this.equipment = mode;
    if (this.player instanceof EquipmentRigPlayer) this.player.setEquipment(mode);
    this.draw();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.syncPlayback();
  }

  setReducedMotion(reduced: boolean): void {
    if (this.reducedMotion === reduced) return;
    this.reducedMotion = reduced;
    this.onMotionChange();
  }

  private get motionReduced(): boolean {
    return this.reducedMotion || this.motionQuery.matches;
  }

  /** New gameplay beats replace unfinished beats; death holds its final pose until restart. */
  playSequence(clips: readonly string[]): void {
    this.requested = [...clips];
    if (!this.player) return;
    const available = clips.filter((id) => this.player?.getClip(id));
    const dead = available.includes('die');
    this.queue = available;
    if (!dead && this.queue.at(-1) !== 'idle') this.queue.push('idle');
    if (this.motionReduced) {
      this.queue = [];
      // Resolve gameplay events even when motion is reduced to static poses.
      for (const id of available) {
        this.play(id, 0);
        this.player.seek(this.player.getClip(id)?.duration ?? 0);
      }
      if (!dead) this.play('idle', 0);
    } else {
      this.play(this.queue.shift() ?? 'idle', 0.06);
    }
    this.draw();
    this.syncPlayback();
  }

  private play(id: string, fade: number): void {
    if (!this.player?.play(id, fade)) return;
    this.element.dataset.clip = id;
    this.updateEquipmentState();
  }

  private readonly onMotionChange = (): void => {
    this.playSequence(this.requested);
  };

  private readonly onResize = (): void => {
    this.draw();
    this.syncPlayback();
  };

  private readonly syncPlayback = (): void => {
    if (this.disposed) return;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.lastTime = 0;
    const visible = this.active && !this.paused && !document.hidden && this.element.isConnected && this.element.getClientRects().length > 0;
    const clip = this.player?.getClip(this.player.currentClipId ?? '');
    const finished = clip && !clip.loop && this.player!.time >= clip.duration && this.queue.length === 0;
    this.element.dataset.motion = this.motionReduced ? 'reduced' : visible && !finished ? 'playing' : 'paused';
    if (!visible || !this.player || this.motionReduced || finished) return;
    this.raf = requestAnimationFrame(this.tick);
  };

  private readonly tick = (now: number): void => {
    if (this.disposed || !this.player) return;
    const dt = this.lastTime ? Math.min(0.05, Math.max(0, (now - this.lastTime) / 1000)) : 0;
    this.lastTime = now;
    this.player.update(dt);
    const clip = this.player.getClip(this.player.currentClipId ?? '');
    if (clip && !clip.loop && this.player.time >= clip.duration) {
      const next = this.queue.shift();
      if (next) {
        this.play(next, 0.12);
        if (next === 'idle') this.requested = ['idle'];
      } else {
        this.requested = [clip.id];
        this.draw();
        this.syncPlayback();
        return;
      }
    }
    this.draw();
    this.raf = requestAnimationFrame(this.tick);
  };

  private updateEquipmentState(): void {
    if (this.player instanceof EquipmentRigPlayer) {
      this.element.dataset.equipment = this.player.equipment;
      this.element.dataset.gripReached = String(this.player.offhandGripReached);
    }
    this.element.dataset.time = String(this.player?.time ?? 0);
  }

  private draw(): void {
    this.updateEquipmentState();
    if (this.disposed || !this.active || !this.renderer || !this.player || !this.context || !this.element.isConnected) return;
    const rect = this.element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    this.context.clearRect(0, 0, width, height);
    this.renderer.draw(this.context, this.player.pose, this.bounds, width, height);
    this.element.dataset.frame = String(++this.frames);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    document.removeEventListener('visibilitychange', this.syncPlayback);
    window.removeEventListener('resize', this.onResize);
    this.motionQuery.removeEventListener('change', this.onMotionChange);
    this.player = null;
    this.renderer = null;
    this.canvas.width = this.canvas.height = 1;
    this.element.remove();
  }
}
