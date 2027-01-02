/**
 * Animated Title Screen Backdrop for PIP — the Sword (960×540).
 *
 * Depicts:
 *  - Nocturnal storm sky with rolling clouds illuminated by distant white,
 *    purple, and eldritch green forked lightning bolts.
 *  - A distant menacing gothic castle perched on a jagged crag.
 *  - Dense dark woods framing both sides and midground ridges with drifting mist.
 *  - A craggy stony foreground clearing.
 *  - Pip the Sword plummeting from the sky, slamming into the stony ground,
 *    cracking the rock radially, and sinking a few inches deep into the fissure.
 */

export interface TitleSceneAudioHooks {
  onSlam?: () => void;
  onCrack?: () => void;
  onThunder?: (hue: LightningColor) => void;
}

export type LightningColor = 'white' | 'purple' | 'green';

interface LightningSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
}

interface LightningBolt {
  color: LightningColor;
  segments: LightningSegment[];
  originX: number;
  originY: number;
  age: number;
  duration: number;
  peakIntensity: number;
  flickerPhase: number;
}

interface StoneCrack {
  points: { x: number; y: number }[];
  branches: { x: number; y: number }[][];
  width: number;
  revealDelay: number;
}

interface RockDebris {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vrot: number;
  size: number;
  shade: string;
  life: number;
  maxLife: number;
}

interface DustPuff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  maxRadius: number;
  alpha: number;
  life: number;
  maxLife: number;
  tint: string;
}

interface ArcaneEmber {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  life: number;
  maxLife: number;
  color: string;
}

interface RainDrop {
  x: number;
  y: number;
  len: number;
  speed: number;
  alpha: number;
}

interface TreeSilhouette {
  x: number;
  baseY: number;
  height: number;
  width: number;
  layer: 0 | 1 | 2;
  kind: 'pine' | 'gnarled';
  seed: number;
}

interface MistBand {
  x: number;
  y: number;
  w: number;
  h: number;
  speed: number;
  alpha: number;
}

const W = 960;
const H = 540;

// Where Pip slams into the painted wet-slate flagstone clearing (left-of-center)
const SWORD_X = 345;
const GROUND_Y = 456;
const SINK_EXTRA_PX = 38; // Sinks a few inches deeper into the cracked stone after initial bite

// Painted Pip broadsword draw dimensions (pip_title_sword.png is 170x520)
const SWORD_DRAW_H = 292;
const SWORD_DRAW_W = Math.round(SWORD_DRAW_H * (170 / 520));

const LIGHTNING_PALETTE: Record<
  LightningColor,
  { core: string; glow: string; skyTint: string; rim: string }
> = {
  white: {
    core: '#ffffff',
    glow: 'rgba(210, 232, 255, 0.92)',
    skyTint: 'rgba(205, 224, 255, 1)',
    rim: 'rgba(235, 245, 255, 0.95)',
  },
  purple: {
    core: '#f5ddff',
    glow: 'rgba(186, 76, 255, 0.95)',
    skyTint: 'rgba(164, 64, 255, 1)',
    rim: 'rgba(212, 132, 255, 0.95)',
  },
  green: {
    core: '#e2ffef',
    glow: 'rgba(54, 255, 146, 0.95)',
    skyTint: 'rgba(42, 220, 128, 1)',
    rim: 'rgba(116, 255, 178, 0.95)',
  },
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function loadImage(src: string): HTMLImageElement {
  const img = new Image();
  img.decoding = 'async';
  img.src = src;
  return img;
}

export class TitleSceneCanvas {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly audioHooks: TitleSceneAudioHooks;
  private readonly reducedMotion: boolean;

  private rafId: number | null = null;
  private lastTime = 0;
  private elapsed = 0;
  private disposed = false;

  // Painted Frazetta × Heavy Metal oil-and-gouache assets
  private readonly imgBackdrop: HTMLImageElement;
  private readonly imgPipSword: HTMLImageElement;

  // Sword fall -> slam -> sink -> embedded state machine
  private phase: 'delay' | 'falling' | 'hitstop' | 'sinking' | 'embedded' = 'delay';
  private phaseTime = 0;
  private swordTipY = -120;
  private swordVelY = 0;
  private swordAngle = -0.04;
  private swordWobbleAmp = 0;
  private swordWobbleFreq = 26;
  private crackReveal = 0;
  private impactGlow = 0;
  private shockwaveRadius = 0;
  private shockwaveAlpha = 0;

  // Camera shake
  private shakeMag = 0;
  private shakeX = 0;
  private shakeY = 0;

  // Weather & atmosphere
  private bolts: LightningBolt[] = [];
  private nextBoltTimer = 0.28;
  private colorCycleIdx = 0;
  private readonly colorCycle: LightningColor[] = ['purple', 'white', 'green', 'white', 'purple', 'green'];
  private flashIntensity = 0;
  private flashColor: LightningColor = 'purple';

  private cracks: StoneCrack[] = [];
  private debris: RockDebris[] = [];
  private dust: DustPuff[] = [];
  private embers: ArcaneEmber[] = [];
  private rain: RainDrop[] = [];
  private trees: TreeSilhouette[] = [];
  private mist: MistBand[] = [];
  private skyfallStreaks: { x: number; y: number; len: number; alpha: number }[] = [];

  constructor(options: { reducedMotion?: boolean; audioHooks?: TitleSceneAudioHooks } = {}) {
    this.reducedMotion = options.reducedMotion ?? false;
    this.audioHooks = options.audioHooks ?? {};

    this.canvas = document.createElement('canvas');
    this.canvas.width = W;
    this.canvas.height = H;
    this.canvas.className = 'title-scene-canvas';
    const ctx = this.canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize 2D context for TitleSceneCanvas.');
    }
    this.ctx = ctx;

    this.imgBackdrop = loadImage('./assets/ui/title_bg_painted.jpg');
    this.imgPipSword = loadImage('./assets/ui/pip_title_sword.png');

    this.buildStaticScenery();
    this.buildCracks();

    if (this.reducedMotion) {
      this.jumpToEmbeddedState();
    } else {
      this.resetDropAnimation();
    }

    this.canvas.addEventListener('click', this.handleCanvasClick);
    this.start();
  }

  private handleCanvasClick = (ev: MouseEvent): void => {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = ((ev.clientX - rect.left) / rect.width) * W;
    const y = ((ev.clientY - rect.top) / rect.height) * H;
    // Clicking near Pip replays the skyfall slam animation
    if (Math.abs(x - SWORD_X) < 90 && y > 130 && y < 480) {
      this.replayDrop();
    }
  };

  replayDrop(): void {
    this.resetDropAnimation();
  }

  private jumpToEmbeddedState(): void {
    this.phase = 'embedded';
    this.phaseTime = 0;
    this.swordTipY = GROUND_Y + SINK_EXTRA_PX;
    this.swordVelY = 0;
    this.swordAngle = 0.045;
    this.swordWobbleAmp = 0;
    this.crackReveal = 1;
    this.impactGlow = 0;
    this.shockwaveAlpha = 0;
  }

  private resetDropAnimation(): void {
    this.phase = 'delay';
    this.phaseTime = 0;
    this.swordTipY = -90;
    this.swordVelY = 260;
    this.swordAngle = -0.025;
    this.swordWobbleAmp = 0;
    this.crackReveal = 0;
    this.impactGlow = 0;
    this.shockwaveRadius = 0;
    this.shockwaveAlpha = 0;
    this.shakeMag = 0;
    this.debris = [];
    this.dust = [];
    this.skyfallStreaks = [];
    this.buildCracks();
    // Kick off a dramatic opening lightning flash right before the drop
    this.spawnLightning('purple', 340);
  }

  private buildStaticScenery(): void {
    const rng = mulberry32(90421);

    // Three depth layers of dark woods surrounding the valley & foreground flanks
    // Layer 0: far ridge pines across the horizon
    for (let i = 0; i < 64; i++) {
      const x = (i / 63) * (W + 40) - 20 + (rng() - 0.5) * 14;
      // Leave a slight valley dip around the castle (x ~ 510..670)
      const distCastle = Math.abs(x - 590);
      const valleyLift = distCastle < 110 ? 14 * (1 - distCastle / 110) : 0;
      this.trees.push({
        x,
        baseY: 320 + valleyLift + (rng() - 0.5) * 12,
        height: 44 + rng() * 48,
        width: 18 + rng() * 18,
        layer: 0,
        kind: rng() > 0.2 ? 'pine' : 'gnarled',
        seed: rng() * 1000,
      });
    }

    // Layer 1: midground dense dark woods flanking left & right
    for (let i = 0; i < 42; i++) {
      const side = i < 22 ? 'left' : 'right';
      const x =
        side === 'left'
          ? -30 + rng() * 290
          : 590 + rng() * 410;
      this.trees.push({
        x,
        baseY: 368 + rng() * 26,
        height: 95 + rng() * 92,
        width: 34 + rng() * 34,
        layer: 1,
        kind: rng() > 0.35 ? 'pine' : 'gnarled',
        seed: rng() * 1000,
      });
    }

    // Layer 2: foreground towering gnarled dark-woods silhouettes framing the edges
    const fgPositions = [-18, 26, 78, 128, 840, 895, 948, 982];
    for (const x of fgPositions) {
      this.trees.push({
        x: x + (rng() - 0.5) * 18,
        baseY: 458 + rng() * 30,
        height: 220 + rng() * 130,
        width: 68 + rng() * 44,
        layer: 2,
        kind: rng() > 0.4 ? 'gnarled' : 'pine',
        seed: rng() * 1000,
      });
    }

    // Rolling mist bands
    for (let i = 0; i < 9; i++) {
      this.mist.push({
        x: rng() * W,
        y: 315 + i * 16 + (rng() - 0.5) * 12,
        w: 240 + rng() * 260,
        h: 26 + rng() * 26,
        speed: 7 + rng() * 13,
        alpha: 0.055 + rng() * 0.065,
      });
    }

    // Slanted light storm rain
    for (let i = 0; i < 75; i++) {
      this.rain.push({
        x: rng() * (W + 120) - 60,
        y: rng() * H,
        len: 10 + rng() * 16,
        speed: 360 + rng() * 260,
        alpha: 0.08 + rng() * 0.14,
      });
    }
  }

  private buildCracks(): void {
    const rng = mulberry32(Math.floor(performance.now() * 10) ^ 0x51a7);
    this.cracks = [];

    // 9 radial jagged stone fissures radiating from Pip's entry point on the perspective ground plane
    const angles = [
      -0.12, 0.15, 0.42, 0.78, 1.32, 2.25, 2.74, 3.02, 3.28,
    ];
    for (let i = 0; i < angles.length; i++) {
      const baseAngle = angles[i] + (rng() - 0.5) * 0.14;
      const len = 62 + rng() * 115;
      const steps = 6 + Math.floor(rng() * 4);
      const pts: { x: number; y: number }[] = [{ x: SWORD_X, y: GROUND_Y + 4 }];
      let cx = SWORD_X;
      let cy = GROUND_Y + 4;
      const branches: { x: number; y: number }[][] = [];

      for (let s = 1; s <= steps; s++) {
        const segLen = (len / steps) * (0.75 + rng() * 0.5);
        const jitter = (rng() - 0.5) * 0.42;
        const a = baseAngle + jitter;
        // Foreshorten Y to match stony ground perspective
        cx += Math.cos(a) * segLen;
        cy += Math.sin(a) * segLen * 0.32;
        // Keep cracks below the horizon edge of the stony plateau
        cy = Math.max(GROUND_Y - 14, Math.min(H - 6, cy));
        pts.push({ x: cx, y: cy });

        // Occasional fork branch
        if (s >= 2 && s <= steps - 1 && rng() > 0.48) {
          const bPts: { x: number; y: number }[] = [{ x: cx, y: cy }];
          let bx = cx;
          let by = cy;
          const bAngle = a + (rng() > 0.5 ? 0.55 : -0.55);
          for (let bs = 0; bs < 3; bs++) {
            const bLen = 14 + rng() * 18;
            bx += Math.cos(bAngle + (rng() - 0.5) * 0.35) * bLen;
            by += Math.sin(bAngle + (rng() - 0.5) * 0.35) * bLen * 0.32;
            by = Math.max(GROUND_Y - 10, Math.min(H - 6, by));
            bPts.push({ x: bx, y: by });
          }
          branches.push(bPts);
        }
      }

      this.cracks.push({
        points: pts,
        branches,
        width: 2.0 + rng() * 1.8,
        revealDelay: (i % 3) * 0.04,
      });
    }
  }

  private spawnLightning(forcedColor?: LightningColor, forcedX?: number): void {
    const color = forcedColor ?? this.colorCycle[this.colorCycleIdx++ % this.colorCycle.length];
    // Strike predominantly in the distant sky behind & flanking the menacing castle
    const originX = forcedX ?? (150 + Math.random() * 680);
    const originY = 12 + Math.random() * 44;
    const targetY = 235 + Math.random() * 90;

    const segments: LightningSegment[] = [];
    const buildBranch = (
      x0: number,
      y0: number,
      x1: number,
      y1: number,
      depth: number,
      width: number,
    ) => {
      const steps = depth === 0 ? 11 : 5;
      let px = x0;
      let py = y0;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const spread = depth === 0 ? 34 : 18;
        const nx = x0 + (x1 - x0) * t + (i < steps ? (Math.random() - 0.5) * spread : 0);
        const ny = y0 + (y1 - y0) * t + (i < steps ? (Math.random() - 0.5) * 8 : 0);
        segments.push({ x1: px, y1: py, x2: nx, y2: ny, width });

        // Fork child branches
        if (depth < 2 && i > 1 && i < steps - 1 && Math.random() > (depth === 0 ? 0.52 : 0.7)) {
          const dir = Math.random() > 0.5 ? 1 : -1;
          const bLen = (targetY - ny) * (0.35 + Math.random() * 0.45);
          buildBranch(
            nx,
            ny,
            nx + dir * (28 + Math.random() * 58),
            ny + Math.max(24, bLen),
            depth + 1,
            Math.max(0.8, width * 0.56),
          );
        }
        px = nx;
        py = ny;
      }
    };

    buildBranch(originX, originY, originX + (Math.random() - 0.5) * 90, targetY, 0, 2.8);

    const bolt: LightningBolt = {
      color,
      segments,
      originX,
      originY,
      age: 0,
      duration: 0.34 + Math.random() * 0.24,
      peakIntensity: 0.78 + Math.random() * 0.22,
      flickerPhase: Math.random() * Math.PI * 2,
    };
    this.bolts.push(bolt);
    this.flashColor = color;
    this.flashIntensity = Math.max(this.flashIntensity, bolt.peakIntensity);
    this.audioHooks.onThunder?.(color);
  }

  private triggerImpact(): void {
    this.phase = 'hitstop';
    this.phaseTime = 0;
    this.swordTipY = GROUND_Y + 8; // Initial bite into the stone
    this.swordAngle = 0.048;
    this.swordWobbleAmp = 0.065;
    this.shakeMag = 16;
    this.impactGlow = 1.0;
    this.shockwaveRadius = 10;
    this.shockwaveAlpha = 0.95;

    // Synchronized triple-hue distant storm surge on impact
    this.spawnLightning('white', 585);
    this.spawnLightning('green', 240);
    this.audioHooks.onSlam?.();

    // Eject jagged rock shards & pebbles from the impact crater
    const rockShades = ['#3d4452', '#525b6e', '#262b36', '#697389', '#1d212b'];
    for (let i = 0; i < 34; i++) {
      const spread = (Math.random() - 0.5) * 2.3;
      const speed = 130 + Math.random() * 290;
      this.debris.push({
        x: SWORD_X + (Math.random() - 0.5) * 24,
        y: GROUND_Y + 2,
        vx: Math.sin(spread) * speed,
        vy: -Math.abs(Math.cos(spread) * speed * (0.7 + Math.random() * 0.55)),
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 14,
        size: 2.5 + Math.random() * 5.8,
        shade: rockShades[i % rockShades.length],
        life: 0,
        maxLife: 0.55 + Math.random() * 0.65,
      });
    }

    // Billowing stone dust cloud puffs
    for (let i = 0; i < 18; i++) {
      const dir = i % 2 === 0 ? 1 : -1;
      const spd = 25 + Math.random() * 115;
      this.dust.push({
        x: SWORD_X + (Math.random() - 0.5) * 28,
        y: GROUND_Y + 4 + (Math.random() - 0.5) * 8,
        vx: dir * spd,
        vy: -14 - Math.random() * 34,
        radius: 8 + Math.random() * 10,
        maxRadius: 34 + Math.random() * 38,
        alpha: 0.34 + Math.random() * 0.24,
        life: 0,
        maxLife: 0.85 + Math.random() * 0.8,
        tint: i % 3 === 0 ? 'rgba(175, 130, 225, 1)' : 'rgba(130, 142, 162, 1)',
      });
    }
  }

  private start(): void {
    this.lastTime = performance.now();
    const tick = (now: number) => {
      if (this.disposed) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
      this.lastTime = now;
      this.update(dt);
      this.draw();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  dispose(): void {
    this.disposed = true;
    this.canvas.removeEventListener('click', this.handleCanvasClick);
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private update(dt: number): void {
    this.elapsed += dt;

    // 1. Storm lightning scheduler (white, purple, green)
    if (!this.reducedMotion) {
      this.nextBoltTimer -= dt;
      if (this.nextBoltTimer <= 0) {
        this.spawnLightning();
        // Occasional rapid double-strike in a different hue!
        if (Math.random() < 0.36) {
          this.nextBoltTimer = 0.14 + Math.random() * 0.22;
        } else {
          this.nextBoltTimer = 1.15 + Math.random() * 1.95;
        }
      }
    }

    // Update active bolts & global flash intensity
    let maxFlash = 0;
    let dominantColor: LightningColor = this.flashColor;
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i];
      b.age += dt;
      if (b.age >= b.duration) {
        this.bolts.splice(i, 1);
        continue;
      }
      const norm = b.age / b.duration;
      // Double-strobe envelope typical of real lightning
      const strobe =
        norm < 0.16
          ? 1.0
          : norm < 0.3
            ? 0.32
            : norm < 0.46
              ? 0.88
              : Math.pow(Math.max(0, 1 - (norm - 0.46) / 0.54), 1.6);
      const val = b.peakIntensity * strobe;
      if (val > maxFlash) {
        maxFlash = val;
        dominantColor = b.color;
      }
    }
    this.flashIntensity = Math.max(maxFlash, this.flashIntensity * Math.exp(-dt * 9));
    if (maxFlash > 0.05) {
      this.flashColor = dominantColor;
    }

    // 2. Sword drop -> slam -> stone crack -> sink animation
    this.phaseTime += dt;
    if (this.phase === 'delay') {
      if (this.phaseTime >= 0.32) {
        this.phase = 'falling';
        this.phaseTime = 0;
        this.swordTipY = -50;
        this.swordVelY = 420;
      }
    } else if (this.phase === 'falling') {
      // Heavy accelerating plunge
      this.swordVelY += 4400 * dt;
      this.swordTipY += this.swordVelY * dt;

      // Trailing skyfall wind streaks
      if (Math.random() < 0.85) {
        this.skyfallStreaks.push({
          x: SWORD_X + (Math.random() - 0.5) * 34,
          y: this.swordTipY - 40 - Math.random() * 140,
          len: 32 + Math.random() * 54,
          alpha: 0.45 + Math.random() * 0.35,
        });
      }

      if (this.swordTipY >= GROUND_Y + 8) {
        this.triggerImpact();
      }
    } else if (this.phase === 'hitstop') {
      // Brief 48ms impact freeze-frame for crunch & weight
      this.crackReveal = Math.min(0.45, this.phaseTime / 0.048 * 0.45);
      if (this.phaseTime >= 0.048) {
        this.phase = 'sinking';
        this.phaseTime = 0;
        this.audioHooks.onCrack?.();
      }
    } else if (this.phase === 'sinking') {
      // Blade grinds and sinks another ~34px ("a few inches") deep into the cracking stone
      const sinkDur = 0.48;
      const t = Math.min(1, this.phaseTime / sinkDur);
      // Heavy friction ease-out
      const ease = 1 - Math.pow(1 - t, 2.7);
      this.swordTipY = GROUND_Y + 8 + SINK_EXTRA_PX * ease;
      this.crackReveal = Math.min(1, 0.45 + ease * 0.55);

      // Subtle grinding micro-shake while sinking into stone
      if (t < 0.85) {
        this.shakeMag = Math.max(this.shakeMag, (1 - t) * 4.2);
        if (Math.random() < 0.42) {
          this.debris.push({
            x: SWORD_X + (Math.random() - 0.5) * 18,
            y: GROUND_Y + 2,
            vx: (Math.random() - 0.5) * 85,
            vy: -45 - Math.random() * 85,
            rot: Math.random() * Math.PI * 2,
            vrot: (Math.random() - 0.5) * 10,
            size: 1.8 + Math.random() * 3.0,
            shade: '#596378',
            life: 0,
            maxLife: 0.35 + Math.random() * 0.35,
          });
        }
      }

      if (t >= 1) {
        this.phase = 'embedded';
        this.phaseTime = 0;
        this.swordTipY = GROUND_Y + 8 + SINK_EXTRA_PX;
        this.crackReveal = 1;
      }
    }

    // Damped metallic wobble after slam
    if (this.swordWobbleAmp > 0.0005) {
      this.swordWobbleAmp *= Math.exp(-dt * 4.8);
      this.swordAngle = 0.045 + Math.sin(this.elapsed * this.swordWobbleFreq) * this.swordWobbleAmp;
    } else if (this.phase === 'embedded') {
      this.swordAngle = 0.045;
    }

    // Decay impact glow, shockwave, and camera shake
    this.impactGlow = Math.max(0, this.impactGlow - dt * 1.15);
    if (this.shockwaveAlpha > 0.005) {
      this.shockwaveRadius += dt * 310;
      this.shockwaveAlpha = Math.max(0, this.shockwaveAlpha - dt * 2.1);
    }
    if (this.shakeMag > 0.1) {
      this.shakeMag *= Math.exp(-dt * 11.5);
      this.shakeX = (Math.random() - 0.5) * 2 * this.shakeMag;
      this.shakeY = (Math.random() - 0.5) * 2 * this.shakeMag;
    } else {
      this.shakeMag = 0;
      this.shakeX = 0;
      this.shakeY = 0;
    }

    // 3. Particles: skyfall streaks, rock debris, dust puffs, arcane embers
    for (let i = this.skyfallStreaks.length - 1; i >= 0; i--) {
      const s = this.skyfallStreaks[i];
      s.y += dt * 240;
      s.alpha -= dt * 3.1;
      if (s.alpha <= 0) this.skyfallStreaks.splice(i, 1);
    }

    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.life += dt;
      if (d.life >= d.maxLife) {
        this.debris.splice(i, 1);
        continue;
      }
      d.vy += 680 * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.rot += d.vrot * dt;
      // Bounce once on stony ground
      if (d.y > GROUND_Y + 8 && d.vy > 0) {
        d.y = GROUND_Y + 8;
        d.vy *= -0.32;
        d.vx *= 0.65;
      }
    }

    for (let i = this.dust.length - 1; i >= 0; i--) {
      const p = this.dust[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.dust.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= Math.exp(-dt * 2.2);
      p.vy *= Math.exp(-dt * 1.4);
    }

    // Ambient arcane embers rising off embedded Pip
    if (this.phase === 'embedded' && !this.reducedMotion && Math.random() < dt * 7.5) {
      const palette = ['#c46bff', '#4dff9b', '#ffba52', '#e4eeff'];
      this.embers.push({
        x: SWORD_X + (Math.random() - 0.5) * 34,
        y: GROUND_Y - 12 - Math.random() * 145,
        vx: (Math.random() - 0.5) * 16 + 6,
        vy: -18 - Math.random() * 28,
        size: 1.2 + Math.random() * 2.1,
        life: 0,
        maxLife: 1.2 + Math.random() * 1.4,
        color: palette[Math.floor(Math.random() * palette.length)],
      });
    }
    for (let i = this.embers.length - 1; i >= 0; i--) {
      const e = this.embers[i];
      e.life += dt;
      if (e.life >= e.maxLife) {
        this.embers.splice(i, 1);
        continue;
      }
      e.x += (e.vx + Math.sin(this.elapsed * 3 + i) * 7) * dt;
      e.y += e.vy * dt;
    }

    // Mist & slanted storm rain
    if (!this.reducedMotion) {
      for (const m of this.mist) {
        m.x += m.speed * dt;
        if (m.x - m.w * 0.5 > W + 40) m.x = -m.w * 0.5 - 40;
      }
      for (const r of this.rain) {
        r.x -= r.speed * 0.24 * dt;
        r.y += r.speed * dt;
        if (r.y > H + 20) {
          r.y = -20;
          r.x = Math.random() * (W + 160);
        }
      }
    }
  }

  private draw(): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(this.shakeX, this.shakeY);

    const hasPaintedBg = this.imgBackdrop.complete && this.imgBackdrop.naturalWidth > 0;
    if (hasPaintedBg) {
      this.drawPaintedBackdrop(ctx);
      this.drawLightningBolts(ctx);
      this.drawMist(ctx, 2, this.mist.length);
      this.drawStoneCracks(ctx);
      this.drawSkyfallStreaks(ctx);
      this.drawSword(ctx);
      this.drawImpactVfx(ctx);
      this.drawRainAndEmbers(ctx);
      this.drawVignette(ctx);
    } else {
      // Procedural fallback while painted oil backdrop decodes
      this.drawSkyAndClouds(ctx);
      this.drawLightningBolts(ctx);
      this.drawDistantMountainsAndCastle(ctx);
      this.drawForestLayer(ctx, 0);
      this.drawMist(ctx, 0, 4);
      this.drawForestLayer(ctx, 1);
      this.drawStonyGround(ctx);
      this.drawStoneCracks(ctx);
      this.drawSkyfallStreaks(ctx);
      this.drawSword(ctx);
      this.drawImpactVfx(ctx);
      this.drawMist(ctx, 4, this.mist.length);
      this.drawForestLayer(ctx, 2);
      this.drawRainAndEmbers(ctx);
      this.drawVignette(ctx);
    }

    ctx.restore();
  }

  private drawPaintedBackdrop(ctx: CanvasRenderingContext2D): void {
    const flash = this.flashIntensity;
    const pal = LIGHTNING_PALETTE[this.flashColor];

    // Overscan slightly by 24px so camera shake never reveals black edges
    ctx.drawImage(this.imgBackdrop, -20, -14, W + 40, H + 28);

    // Dynamic storm-sky & wet-stone lightning illumination over the oil painting
    if (flash > 0.015) {
      const originX = this.bolts.length > 0 ? this.bolts[0].originX : 580;

      ctx.save();
      ctx.globalCompositeOperation = 'screen';

      // Sky cloud burst behind the menacing castle
      const skyGlow = ctx.createRadialGradient(originX, 118, 12, originX, 150, 460);
      skyGlow.addColorStop(0, pal.skyTint);
      skyGlow.addColorStop(0.45, pal.glow);
      skyGlow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = flash * 0.48;
      ctx.fillStyle = skyGlow;
      ctx.fillRect(-20, -14, W + 40, 390);

      // Wet flagstone specular reflection on the stony clearing
      const wetStone = ctx.createRadialGradient(SWORD_X + 30, GROUND_Y + 6, 12, SWORD_X + 30, GROUND_Y + 10, 300);
      wetStone.addColorStop(0, pal.rim);
      wetStone.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = flash * 0.24;
      ctx.fillStyle = wetStone;
      ctx.fillRect(-20, 395, W + 40, 160);

      ctx.restore();
    }

    // Subtle breathing eerie glow on the castle's painted emerald & violet windows
    const pulse = 0.65 + 0.35 * Math.sin(this.elapsed * 3.1);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const castleGlow = ctx.createRadialGradient(638, 210, 4, 638, 210, 74);
    castleGlow.addColorStop(0, `rgba(140, 255, 185, ${0.12 * pulse + flash * 0.14})`);
    castleGlow.addColorStop(0.5, `rgba(176, 86, 255, ${0.09 * pulse + flash * 0.12})`);
    castleGlow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = castleGlow;
    ctx.beginPath();
    ctx.arc(638, 210, 74, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawSkyAndClouds(ctx: CanvasRenderingContext2D): void {
    const flash = this.flashIntensity;
    const pal = LIGHTNING_PALETTE[this.flashColor];

    // Deep nocturnal Frazetta storm sky gradient
    const sky = ctx.createLinearGradient(0, 0, 0, 355);
    sky.addColorStop(0, '#070812');
    sky.addColorStop(0.45, '#111326');
    sky.addColorStop(0.78, '#1a1c31');
    sky.addColorStop(1, '#232235');
    ctx.fillStyle = sky;
    ctx.fillRect(-20, -20, W + 40, 380);

    // Dynamic storm cloud illumination when white / purple / green lightning flashes
    if (flash > 0.01) {
      const originX = this.bolts.length > 0 ? this.bolts[0].originX : 560;
      const rad = ctx.createRadialGradient(originX, 110, 15, originX, 145, 520);
      rad.addColorStop(0, pal.skyTint);
      rad.addColorStop(0.45, pal.glow);
      rad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.save();
      ctx.globalAlpha = flash * 0.42;
      ctx.fillStyle = rad;
      ctx.fillRect(0, 0, W, 360);
      ctx.restore();
    }

    // Layered brooding storm cloud banks drifting slowly
    const drift = this.elapsed * 6.5;
    for (let i = 0; i < 8; i++) {
      const cx = ((i * 155 + drift * (0.4 + (i % 3) * 0.22)) % (W + 260)) - 130;
      const cy = 44 + (i % 3) * 44;
      const rx = 120 + (i % 4) * 42;
      const ry = 32 + (i % 3) * 14;

      const grad = ctx.createRadialGradient(cx, cy - ry * 0.25, rx * 0.1, cx, cy, rx);
      grad.addColorStop(0, 'rgba(28, 30, 48, 0.72)');
      grad.addColorStop(0.65, 'rgba(14, 15, 27, 0.56)');
      grad.addColorStop(1, 'rgba(8, 9, 18, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawLightningBolts(ctx: CanvasRenderingContext2D): void {
    for (const b of this.bolts) {
      const norm = b.age / b.duration;
      const strobe =
        norm < 0.16
          ? 1.0
          : norm < 0.3
            ? 0.28
            : norm < 0.46
              ? 0.88
              : Math.pow(Math.max(0, 1 - (norm - 0.46) / 0.54), 1.6);
      const alpha = strobe * b.peakIntensity;
      if (alpha <= 0.02) continue;

      const pal = LIGHTNING_PALETTE[b.color];

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Outer atmospheric bloom halo
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = alpha * 0.45;
      ctx.strokeStyle = pal.glow;
      ctx.shadowColor = pal.glow;
      ctx.shadowBlur = 22;
      for (const s of b.segments) {
        ctx.lineWidth = s.width * 3.4;
        ctx.beginPath();
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(s.x2, s.y2);
        ctx.stroke();
      }

      // Crisp incandescent core
      ctx.globalAlpha = Math.min(1, alpha * 1.1);
      ctx.strokeStyle = pal.core;
      ctx.shadowBlur = 8;
      for (const s of b.segments) {
        ctx.lineWidth = s.width;
        ctx.beginPath();
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(s.x2, s.y2);
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  private drawDistantMountainsAndCastle(ctx: CanvasRenderingContext2D): void {
    const flash = this.flashIntensity;
    const pal = LIGHTNING_PALETTE[this.flashColor];

    // Far jagged mountain range
    ctx.fillStyle = '#0d0e1a';
    ctx.beginPath();
    ctx.moveTo(-20, 350);
    ctx.lineTo(70, 268);
    ctx.lineTo(175, 294);
    ctx.lineTo(290, 244);
    ctx.lineTo(410, 286);
    ctx.lineTo(505, 248);
    // Castle crag peak around x = 570..645
    ctx.lineTo(548, 212);
    ctx.lineTo(632, 212);
    ctx.lineTo(682, 256);
    ctx.lineTo(780, 232);
    ctx.lineTo(885, 272);
    ctx.lineTo(980, 246);
    ctx.lineTo(980, 360);
    ctx.closePath();
    ctx.fill();

    // Distant menacing gothic castle perched on the crag (x ~ 546..636, y ~ 106..218)
    const cx = 590;
    const baseY = 216;

    const drawCastlePath = () => {
      ctx.beginPath();
      // Left outer curtain wall & turret
      ctx.moveTo(cx - 46, baseY);
      ctx.lineTo(cx - 46, baseY - 46);
      ctx.lineTo(cx - 52, baseY - 48);
      ctx.lineTo(cx - 43, baseY - 82); // sharp left spire
      ctx.lineTo(cx - 34, baseY - 48);
      ctx.lineTo(cx - 37, baseY - 46);
      ctx.lineTo(cx - 37, baseY - 36);

      // Battlement wall to left-inner tower
      ctx.lineTo(cx - 26, baseY - 36);
      ctx.lineTo(cx - 26, baseY - 68);
      ctx.lineTo(cx - 30, baseY - 70);
      ctx.lineTo(cx - 21, baseY - 102); // tall secondary spire
      ctx.lineTo(cx - 12, baseY - 70);
      ctx.lineTo(cx - 16, baseY - 68);
      ctx.lineTo(cx - 16, baseY - 52);

      // Central menacing citadel keep & needle spire
      ctx.lineTo(cx - 10, baseY - 52);
      ctx.lineTo(cx - 10, baseY - 84);
      ctx.lineTo(cx - 14, baseY - 86);
      ctx.lineTo(cx, baseY - 134); // towering central spire
      ctx.lineTo(cx + 14, baseY - 86);
      ctx.lineTo(cx + 10, baseY - 84);
      ctx.lineTo(cx + 10, baseY - 54);

      // Right inner spire
      ctx.lineTo(cx + 17, baseY - 54);
      ctx.lineTo(cx + 17, baseY - 74);
      ctx.lineTo(cx + 13, baseY - 76);
      ctx.lineTo(cx + 23, baseY - 108);
      ctx.lineTo(cx + 32, baseY - 76);
      ctx.lineTo(cx + 28, baseY - 74);
      ctx.lineTo(cx + 28, baseY - 38);

      // Right outer bastion & barbican spire
      ctx.lineTo(cx + 38, baseY - 38);
      ctx.lineTo(cx + 38, baseY - 54);
      ctx.lineTo(cx + 34, baseY - 56);
      ctx.lineTo(cx + 43, baseY - 84);
      ctx.lineTo(cx + 51, baseY - 56);
      ctx.lineTo(cx + 47, baseY - 54);
      ctx.lineTo(cx + 47, baseY);
      ctx.closePath();
    };

    ctx.save();
    drawCastlePath();
    ctx.fillStyle = '#070811';
    ctx.fill();

    // Eerie lightning rim highlight along the menacing castle silhouette
    if (flash > 0.04) {
      ctx.strokeStyle = pal.rim;
      ctx.lineWidth = 1.4;
      ctx.globalAlpha = flash * 0.78;
      ctx.stroke();
    }

    // Faint menacing glowing slit windows in the castle keep
    const flicker = 0.65 + 0.35 * Math.sin(this.elapsed * 4.3);
    ctx.fillStyle = `rgba(176, 255, 198, ${0.42 * flicker})`;
    const windows = [
      [cx - 2, baseY - 76, 4, 8],
      [cx - 22, baseY - 58, 3, 6],
      [cx + 21, baseY - 62, 3, 6],
      [cx - 42, baseY - 34, 2.5, 5],
      [cx + 41, baseY - 38, 2.5, 5],
    ];
    for (const [wx, wy, ww, wh] of windows) {
      ctx.fillRect(wx, wy, ww, wh);
    }
    ctx.restore();
  }

  private drawForestLayer(ctx: CanvasRenderingContext2D, layer: 0 | 1 | 2): void {
    const flash = this.flashIntensity;
    const pal = LIGHTNING_PALETTE[this.flashColor];
    const fill = layer === 0 ? '#0b0d17' : layer === 1 ? '#070910' : '#04050a';

    ctx.save();
    ctx.fillStyle = fill;

    // Ground ridge base for far & mid forest layers
    if (layer === 0) {
      ctx.beginPath();
      ctx.moveTo(-20, 355);
      ctx.quadraticCurveTo(220, 314, 480, 336);
      ctx.quadraticCurveTo(730, 320, 980, 344);
      ctx.lineTo(980, 420);
      ctx.lineTo(-20, 420);
      ctx.closePath();
      ctx.fill();
    }

    const windSway = this.reducedMotion ? 0 : Math.sin(this.elapsed * 1.35) * (layer === 2 ? 3.5 : 1.6);

    for (const tree of this.trees) {
      if (tree.layer !== layer) continue;
      const sway = windSway * Math.sin(tree.seed + this.elapsed * 0.7);
      const tx = tree.x;
      const ty = tree.baseY;
      const h = tree.height;
      const w = tree.width;

      ctx.beginPath();
      if (tree.kind === 'pine') {
        // Multi-tiered jagged dark conifer
        ctx.moveTo(tx - w * 0.14, ty);
        ctx.lineTo(tx - w * 0.1, ty - h * 0.18);
        const tiers = layer === 0 ? 4 : 5;
        for (let t = 0; t < tiers; t++) {
          const frac = t / tiers;
          const nextFrac = (t + 1) / tiers;
          const tierW = w * 0.56 * (1 - frac * 0.72);
          const yBot = ty - h * (0.16 + frac * 0.74);
          const yTop = ty - h * (0.16 + nextFrac * 0.74);
          ctx.lineTo(tx - tierW + sway * frac, yBot);
          ctx.lineTo(tx - tierW * 0.42 + sway * nextFrac, yTop);
        }
        ctx.lineTo(tx + sway, ty - h);
        for (let t = tiers - 1; t >= 0; t--) {
          const frac = t / tiers;
          const nextFrac = (t + 1) / tiers;
          const tierW = w * 0.56 * (1 - frac * 0.72);
          const yBot = ty - h * (0.16 + frac * 0.74);
          const yTop = ty - h * (0.16 + nextFrac * 0.74);
          ctx.lineTo(tx + tierW * 0.42 + sway * nextFrac, yTop);
          ctx.lineTo(tx + tierW + sway * frac, yBot);
        }
        ctx.lineTo(tx + w * 0.1, ty - h * 0.18);
        ctx.lineTo(tx + w * 0.14, ty);
        ctx.closePath();
        ctx.fill();
      } else {
        // Twisted dark-woods deadwood / gnarled oak silhouette
        const lean = Math.sin(tree.seed) * w * 0.28 + sway;
        ctx.moveTo(tx - w * 0.18, ty);
        ctx.quadraticCurveTo(tx - w * 0.08, ty - h * 0.45, tx + lean * 0.5 - w * 0.06, ty - h * 0.78);
        ctx.lineTo(tx + lean - w * 0.42, ty - h * 0.92);
        ctx.lineTo(tx + lean - w * 0.14, ty - h * 0.84);
        ctx.lineTo(tx + lean, ty - h);
        ctx.lineTo(tx + lean + w * 0.12, ty - h * 0.82);
        ctx.lineTo(tx + lean + w * 0.44, ty - h * 0.89);
        ctx.lineTo(tx + lean * 0.5 + w * 0.08, ty - h * 0.72);
        ctx.quadraticCurveTo(tx + w * 0.1, ty - h * 0.42, tx + w * 0.18, ty);
        ctx.closePath();
        ctx.fill();
      }

      // Subtle lightning rim light on midground/far treetops
      if (layer < 2 && flash > 0.12) {
        ctx.save();
        ctx.strokeStyle = pal.rim;
        ctx.globalAlpha = flash * (layer === 0 ? 0.24 : 0.16);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
    }

    ctx.restore();
  }

  private drawMist(ctx: CanvasRenderingContext2D, startIdx: number, endIdx: number): void {
    const flash = this.flashIntensity;
    const pal = LIGHTNING_PALETTE[this.flashColor];
    ctx.save();
    for (let i = startIdx; i < Math.min(endIdx, this.mist.length); i++) {
      const m = this.mist[i];
      const grad = ctx.createRadialGradient(m.x, m.y, 10, m.x, m.y, m.w * 0.5);
      grad.addColorStop(0, `rgba(145, 162, 195, ${m.alpha + flash * 0.05})`);
      grad.addColorStop(1, 'rgba(20, 24, 38, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(m.x, m.y, m.w * 0.5, m.h, 0, 0, Math.PI * 2);
      ctx.fill();

      if (flash > 0.15) {
        ctx.globalAlpha = flash * 0.08;
        ctx.fillStyle = pal.glow;
        ctx.beginPath();
        ctx.ellipse(m.x, m.y, m.w * 0.35, m.h * 0.7, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
    ctx.restore();
  }

  private drawStonyGround(ctx: CanvasRenderingContext2D): void {
    const flash = this.flashIntensity;
    const pal = LIGHTNING_PALETTE[this.flashColor];

    // Stony foreground plateau silhouette
    const groundGrad = ctx.createLinearGradient(0, 396, 0, H);
    groundGrad.addColorStop(0, '#222633');
    groundGrad.addColorStop(0.28, '#171a24');
    groundGrad.addColorStop(0.7, '#101219');
    groundGrad.addColorStop(1, '#08090e');

    ctx.beginPath();
    ctx.moveTo(-20, 412);
    ctx.lineTo(130, 404);
    ctx.lineTo(245, 410);
    ctx.lineTo(355, 402);
    ctx.lineTo(485, 412);
    ctx.lineTo(620, 406);
    ctx.lineTo(790, 416);
    ctx.lineTo(980, 404);
    ctx.lineTo(980, H + 20);
    ctx.lineTo(-20, H + 20);
    ctx.closePath();
    ctx.fillStyle = groundGrad;
    ctx.fill();

    // Sculpted rocky facets & wet slate ledges across the clearing
    const rocks: [number, number, number, number, string][] = [
      [145, 424, 96, 18, '#262b3a'],
      [255, 434, 150, 22, '#2a2f40'],
      [385, 426, 128, 17, '#222736'],
      [510, 444, 165, 24, '#1d212e'],
      [215, 466, 210, 26, '#1a1e2a'],
      [660, 432, 140, 20, '#1b1f2b'],
    ];
    for (const [rx, ry, rw, rh, col] of rocks) {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.ellipse(rx, ry, rw * 0.5, rh * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Wet-stone lightning sheen across the clearing
    if (flash > 0.03) {
      const sheen = ctx.createRadialGradient(SWORD_X + 70, 436, 10, SWORD_X + 70, 446, 360);
      sheen.addColorStop(0, pal.rim);
      sheen.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.save();
      ctx.globalAlpha = flash * 0.22;
      ctx.fillStyle = sheen;
      ctx.fillRect(0, 400, W, 145);
      ctx.restore();
    }

    // Top rim edge of the stony plateau
    ctx.save();
    ctx.strokeStyle = flash > 0.08 ? pal.rim : 'rgba(130, 146, 178, 0.22)';
    ctx.globalAlpha = flash > 0.08 ? 0.25 + flash * 0.4 : 1;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-20, 412);
    ctx.lineTo(130, 404);
    ctx.lineTo(245, 410);
    ctx.lineTo(355, 402);
    ctx.lineTo(485, 412);
    ctx.lineTo(620, 406);
    ctx.lineTo(790, 416);
    ctx.lineTo(980, 404);
    ctx.stroke();
    ctx.restore();
  }

  private drawStoneCracks(ctx: CanvasRenderingContext2D): void {
    if (this.crackReveal <= 0.01) return;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Impact crater socket darkness right around where the blade penetrates the stone
    const craterAlpha = Math.min(1, this.crackReveal * 1.3);
    ctx.fillStyle = `rgba(5, 6, 10, ${0.88 * craterAlpha})`;
    ctx.beginPath();
    ctx.ellipse(SWORD_X, GROUND_Y + 4, 26 * craterAlpha, 8.5 * craterAlpha, 0, 0, Math.PI * 2);
    ctx.fill();

    // Subtle arcane glow inside the fresh fissure immediately after impact
    if (this.impactGlow > 0.01) {
      const glow = ctx.createRadialGradient(SWORD_X, GROUND_Y + 4, 2, SWORD_X, GROUND_Y + 4, 86);
      glow.addColorStop(0, `rgba(195, 110, 255, ${this.impactGlow * 0.65})`);
      glow.addColorStop(0.5, `rgba(60, 255, 150, ${this.impactGlow * 0.28})`);
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.ellipse(SWORD_X, GROUND_Y + 4, 88, 28, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const crack of this.cracks) {
      const localProgress = Math.max(0, Math.min(1, (this.crackReveal - crack.revealDelay) / (1 - crack.revealDelay)));
      if (localProgress <= 0) continue;

      const drawPolyline = (pts: { x: number; y: number }[], width: number, frac: number) => {
        const totalSegs = pts.length - 1;
        const maxSeg = totalSegs * frac;
        if (maxSeg <= 0) return;

        // Faint stone chip highlight lip along crack edge
        ctx.strokeStyle = 'rgba(135, 150, 178, 0.34)';
        ctx.lineWidth = width + 1.4;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y + 1);
        for (let i = 1; i <= Math.floor(maxSeg); i++) {
          ctx.lineTo(pts[i].x, pts[i].y + 1);
        }
        ctx.stroke();

        // Deep jagged obsidian fissure
        ctx.strokeStyle = '#05060b';
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i <= Math.floor(maxSeg); i++) {
          ctx.lineTo(pts[i].x, pts[i].y);
        }
        const rem = maxSeg - Math.floor(maxSeg);
        const idx = Math.floor(maxSeg);
        if (rem > 0 && idx < totalSegs) {
          const p0 = pts[idx];
          const p1 = pts[idx + 1];
          ctx.lineTo(p0.x + (p1.x - p0.x) * rem, p0.y + (p1.y - p0.y) * rem);
        }
        ctx.stroke();

        // Brief arcane violet-green spark glow deep in the crack right on slam
        if (this.impactGlow > 0.05) {
          ctx.strokeStyle = `rgba(196, 118, 255, ${this.impactGlow * 0.6})`;
          ctx.lineWidth = Math.max(0.8, width * 0.45);
          ctx.stroke();
        }
      };

      drawPolyline(crack.points, crack.width, localProgress);
      if (localProgress > 0.45) {
        const bFrac = (localProgress - 0.45) / 0.55;
        for (const br of crack.branches) {
          drawPolyline(br, crack.width * 0.58, bFrac);
        }
      }
    }

    ctx.restore();
  }

  private drawSkyfallStreaks(ctx: CanvasRenderingContext2D): void {
    if (this.skyfallStreaks.length === 0) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const s of this.skyfallStreaks) {
      const grad = ctx.createLinearGradient(s.x, s.y - s.len, s.x, s.y);
      grad.addColorStop(0, 'rgba(200, 130, 255, 0)');
      grad.addColorStop(1, `rgba(225, 210, 255, ${s.alpha})`);
      ctx.strokeStyle = grad;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(s.x, s.y - s.len);
      ctx.lineTo(s.x, s.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawSword(ctx: CanvasRenderingContext2D): void {
    if (this.phase === 'delay') return;

    ctx.save();

    // Clip everything below the stony ground fissure line once the blade bites into rock,
    // so Pip genuinely sinks several inches INSIDE the cracked stone!
    if (this.phase !== 'falling') {
      ctx.beginPath();
      ctx.rect(0, 0, W, GROUND_Y + 5);
      ctx.clip();
    }

    // Pivot around the entry point / tip
    ctx.translate(SWORD_X, this.swordTipY);
    ctx.rotate(this.swordAngle);

    // Subtle ambient aura behind Pip
    const eyePulse = 0.72 + 0.28 * Math.sin(this.elapsed * 2.6);
    const aura = ctx.createRadialGradient(0, -SWORD_DRAW_H * 0.62, 4, 0, -SWORD_DRAW_H * 0.62, 82);
    aura.addColorStop(0, `rgba(176, 86, 255, ${0.28 * eyePulse + this.flashIntensity * 0.16})`);
    aura.addColorStop(0.55, `rgba(48, 224, 130, ${0.1 * eyePulse})`);
    aura.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(0, -SWORD_DRAW_H * 0.62, 82, 0, Math.PI * 2);
    ctx.fill();

    const loaded = this.imgPipSword.complete && this.imgPipSword.naturalWidth > 0;

    if (loaded) {
      const dx = -SWORD_DRAW_W * 0.5;
      const dy = -SWORD_DRAW_H;

      // Grounded drop shadow for depth against the painted stony clearing
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.84)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetX = 7;
      ctx.shadowOffsetY = 6;
      ctx.drawImage(this.imgPipSword, dx, dy, SWORD_DRAW_W, SWORD_DRAW_H);
      ctx.restore();

      // Living sentient violet eye pulse on Pip's crossguard (centered at ~35.5% from top of pip_title_sword.png)
      const eyeY = dy + SWORD_DRAW_H * 0.355;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const eyeGlow = ctx.createRadialGradient(0, eyeY, 1, 0, eyeY, 22);
      eyeGlow.addColorStop(0, `rgba(235, 160, 255, ${0.72 * eyePulse})`);
      eyeGlow.addColorStop(0.5, `rgba(176, 62, 255, ${0.34 * eyePulse})`);
      eyeGlow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = eyeGlow;
      ctx.beginPath();
      ctx.arc(0, eyeY, 22, 0, Math.PI * 2);
      ctx.fill();

      // Luminous emerald rune shimmer along the blade fuller
      const runeGlow = ctx.createLinearGradient(0, dy + SWORD_DRAW_H * 0.45, 0, dy + SWORD_DRAW_H * 0.84);
      runeGlow.addColorStop(0, 'rgba(60, 255, 150, 0)');
      runeGlow.addColorStop(0.5, `rgba(74, 255, 156, ${0.22 * eyePulse + this.flashIntensity * 0.2})`);
      runeGlow.addColorStop(1, 'rgba(60, 255, 150, 0)');
      ctx.fillStyle = runeGlow;
      ctx.fillRect(-7, dy + SWORD_DRAW_H * 0.45, 14, SWORD_DRAW_H * 0.39);
      ctx.restore();
    } else {
      // Crisp procedural fallback while images decode
      ctx.fillStyle = '#8b95a8';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(-14, -185);
      ctx.lineTo(14, -185);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#6c5130';
      ctx.fillRect(-38, -195, 76, 14);
      ctx.fillStyle = '#3b281c';
      ctx.fillRect(-7, -245, 14, 52);
      ctx.fillStyle = '#c45cff';
      ctx.beginPath();
      ctx.ellipse(0, -188, 10, 5, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();

    // Foreground rock lip overlapping the very front of the blade entry so it looks truly wedged in stone
    if (this.phase !== 'falling') {
      ctx.save();
      ctx.fillStyle = '#1b1f2c';
      ctx.beginPath();
      ctx.moveTo(SWORD_X - 24, GROUND_Y + 6);
      ctx.lineTo(SWORD_X - 10, GROUND_Y + 2);
      ctx.lineTo(SWORD_X + 12, GROUND_Y + 3);
      ctx.lineTo(SWORD_X + 25, GROUND_Y + 7);
      ctx.lineTo(SWORD_X + 18, GROUND_Y + 12);
      ctx.lineTo(SWORD_X - 18, GROUND_Y + 12);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  private drawImpactVfx(ctx: CanvasRenderingContext2D): void {
    // Expanding ground shockwave ring on slam
    if (this.shockwaveAlpha > 0.01) {
      ctx.save();
      ctx.strokeStyle = `rgba(218, 178, 255, ${this.shockwaveAlpha * 0.7})`;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.ellipse(SWORD_X, GROUND_Y + 4, this.shockwaveRadius, this.shockwaveRadius * 0.28, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Billowing stone dust puffs
    for (const p of this.dust) {
      const t = p.life / p.maxLife;
      const r = p.radius + (p.maxRadius - p.radius) * Math.pow(t, 0.65);
      const a = p.alpha * (1 - t);
      if (a <= 0.005) continue;
      const grad = ctx.createRadialGradient(p.x, p.y, 1, p.x, p.y, r);
      grad.addColorStop(0, p.tint.replace('1)', `${a})`));
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Flying jagged rock shards
    for (const d of this.debris) {
      const a = Math.max(0, 1 - d.life / d.maxLife);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.translate(d.x, d.y);
      ctx.rotate(d.rot);
      ctx.fillStyle = d.shade;
      ctx.beginPath();
      ctx.moveTo(-d.size, -d.size * 0.5);
      ctx.lineTo(d.size * 0.6, -d.size * 0.8);
      ctx.lineTo(d.size, d.size * 0.4);
      ctx.lineTo(-d.size * 0.3, d.size * 0.7);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  private drawRainAndEmbers(ctx: CanvasRenderingContext2D): void {
    // Faint slanted storm rain
    ctx.save();
    ctx.strokeStyle = 'rgba(185, 208, 240, 0.32)';
    ctx.lineWidth = 1;
    for (const r of this.rain) {
      ctx.globalAlpha = r.alpha + this.flashIntensity * 0.14;
      ctx.beginPath();
      ctx.moveTo(r.x, r.y);
      ctx.lineTo(r.x - r.len * 0.24, r.y + r.len);
      ctx.stroke();
    }
    ctx.restore();

    // Floating arcane embers around Pip
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const e of this.embers) {
      const t = e.life / e.maxLife;
      const a = Math.sin(t * Math.PI) * 0.85;
      ctx.globalAlpha = a;
      ctx.fillStyle = e.color;
      ctx.beginPath();
      ctx.arc(e.x, e.y, e.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawVignette(ctx: CanvasRenderingContext2D): void {
    const vig = ctx.createRadialGradient(W * 0.42, H * 0.48, 160, W * 0.5, H * 0.5, W * 0.68);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(0.7, 'rgba(4, 5, 10, 0.34)');
    vig.addColorStop(1, 'rgba(2, 3, 7, 0.82)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, W, H);
  }
}
