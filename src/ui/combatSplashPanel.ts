/**
 * Composable Black-and-White Heavy Metal / Savage Sword of Conan Comic-Panel Impact Splash.
 *
 * Swappable architecture: register any `attacker_<hostClass>.png` and `victim_<enemyId>.png`
 * transparent monochrome illustration layers. When the player attacks, splashes a tilted
 * gritty comic-book panel onto the screen for ~1.45s with:
 *  - Ink-washed halftone & radial speedlines inside the rough inked comic frame
 *  - Swappable Victim layer on the right recoiling violently
 *  - Swappable Attacker layer on the left lunging forward with Pip's sword & slash arc
 *    PHYSICALLY EXTENDING BEYOND THE COMIC PANEL BORDER!
 *  - Animated frame-breaking slash streak, flying ink-splatter droplets, hitstop flash & punch-in VFX
 */

export interface ComicSplashRequest {
  attackerId: string;
  enemyId: string;
  damageLabel?: string;
  isCrit?: boolean;
  /** Total splash duration in ms (defaults to 1500ms). */
  durationMs?: number;
}

const ATTACKER_VARIANT_SETS: Readonly<Record<string, readonly string[]>> = {
  warrior: [
    'assets/splash/attacker_warrior.png',
    'assets/splash/attacker_warrior_v2.png',
    'assets/splash/attacker_warrior_v3.png',
    'assets/splash/attacker_warrior_v4.png',
    'assets/splash/attacker_warrior_v5.png',
    'assets/splash/attacker_warrior_v6.png',
    'assets/splash/attacker_warrior_v7.png',
    'assets/splash/attacker_warrior_v8.png',
    'assets/splash/attacker_warrior_v9.png',
    'assets/splash/attacker_warrior_v10.png',
  ],
  sorceress: [
    'assets/splash/attacker_sorceress.png',
    'assets/splash/attacker_sorceress_v2.png',
    'assets/splash/attacker_sorceress_v3.png',
    'assets/splash/attacker_sorceress_v4.png',
    'assets/splash/attacker_sorceress_v5.png',
    'assets/splash/attacker_sorceress_v6.png',
    'assets/splash/attacker_sorceress_v7.png',
    'assets/splash/attacker_sorceress_v8.png',
    'assets/splash/attacker_sorceress_v9.png',
    'assets/splash/attacker_sorceress_v10.png',
  ],
  ranger: [
    'assets/splash/attacker_ranger.png',
    'assets/splash/attacker_ranger_v2.png',
    'assets/splash/attacker_ranger_v3.png',
    'assets/splash/attacker_ranger_v4.png',
    'assets/splash/attacker_ranger_v5.png',
    'assets/splash/attacker_ranger_v6.png',
    'assets/splash/attacker_ranger_v7.png',
    'assets/splash/attacker_ranger_v8.png',
    'assets/splash/attacker_ranger_v9.png',
    'assets/splash/attacker_ranger_v10.png',
  ],
  thief: [
    'assets/splash/attacker_thief.png',
    'assets/splash/attacker_thief_v2.png',
    'assets/splash/attacker_thief_v3.png',
    'assets/splash/attacker_thief_v4.png',
    'assets/splash/attacker_thief_v5.png',
    'assets/splash/attacker_thief_v6.png',
    'assets/splash/attacker_thief_v7.png',
    'assets/splash/attacker_thief_v8.png',
    'assets/splash/attacker_thief_v9.png',
    'assets/splash/attacker_thief_v10.png',
  ],
};

const GOBLIN_VICTIM_VARIANTS: readonly string[] = [
  'assets/splash/victim_goblin.png',
  'assets/splash/victim_goblin_v2.png',
  'assets/splash/victim_goblin_v3.png',
  'assets/splash/victim_goblin_v4.png',
  'assets/splash/victim_goblin_v5.png',
  'assets/splash/victim_goblin_v6.png',
  'assets/splash/victim_goblin_v7.png',
  'assets/splash/victim_goblin_v8.png',
  'assets/splash/victim_goblin_v9.png',
  'assets/splash/victim_goblin_v10.png',
];

const VICTIM_VARIANT_SETS: Readonly<Record<string, readonly string[]>> = {
  enemy_grave_goblin: GOBLIN_VICTIM_VARIANTS,
  goblin: GOBLIN_VICTIM_VARIANTS,
};

/** Classifies an attack's weight from its damage label & crit flag -> light [0..3], medium [3..6], heavy [7..9]. */
function pickWeightBand(damageLabel?: string, isCrit?: boolean): readonly [number, number] {
  if (isCrit) return [7, 9];
  const digits = damageLabel ? Number.parseFloat(damageLabel.replace(/[^0-9.]/g, '')) : Number.NaN;
  if (!Number.isFinite(digits) || digits <= 0) return [0, 9];
  if (digits < 12) return [0, 3];
  if (digits < 28) return [3, 6];
  return [7, 9];
}

function assetUrl(relPath: string): string {
  const base = import.meta.env.BASE_URL || './';
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return `${prefix}${relPath}`;
}

interface InkDroplet {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  isWhite: boolean;
}

export class CombatSplashPanel {
  readonly root: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly imgCache = new Map<string, HTMLImageElement>();

  private active = false;
  private elapsed = 0;
  private durationSec = 1.5;
  private currentReq: ComicSplashRequest | null = null;
  private attackerImg: HTMLImageElement | null = null;
  private victimImg: HTMLImageElement | null = null;
  private lastAttackerVariant = -1;
  private lastVictimVariant = -1;
  private droplets: InkDroplet[] = [];
  private raf = 0;
  private lastTs = 0;
  private disposed = false;

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'combat-splash-overlay';
    this.root.dataset.testid = 'combat-splash-panel';
    this.root.style.cssText =
      'position:absolute;inset:0;pointer-events:none;z-index:42;display:none;overflow:hidden;';

    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;';
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D context for CombatSplashPanel.');
    this.ctx = ctx;
    this.root.appendChild(this.canvas);

    // Preload default Warrior + Goblin composable splash layers
    this.preload('warrior', 'goblin');
  }

  private getImage(relPath: string): HTMLImageElement {
    const url = assetUrl(relPath);
    const cached = this.imgCache.get(url);
    if (cached) return cached;
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    this.imgCache.set(url, img);
    return img;
  }

  preload(attackerId: string, enemyId: string): void {
    const atkSet = ATTACKER_VARIANT_SETS[attackerId] ?? ATTACKER_VARIANT_SETS.warrior;
    const vicSet = VICTIM_VARIANT_SETS[enemyId] ?? GOBLIN_VICTIM_VARIANTS;
    for (const rel of atkSet) this.getImage(rel);
    for (const rel of vicSet) this.getImage(rel);
  }

  private pickVariantIndex(setLen: number, band: readonly [number, number], lastIdx: number): number {
    const lo = Math.max(0, Math.min(setLen - 1, band[0]));
    const hi = Math.max(lo, Math.min(setLen - 1, band[1]));
    const candidates: number[] = [];
    for (let i = lo; i <= hi; i += 1) {
      if (i !== lastIdx) candidates.push(i);
    }
    if (candidates.length === 0) return lo;
    return candidates[Math.floor(Math.random() * candidates.length)];
  }

  /** Triggers a weight-matched, non-repeating composable comic-panel impact splash for ~1.5s! */
  trigger(req: ComicSplashRequest): void {
    if (this.disposed) return;
    const atkSet = ATTACKER_VARIANT_SETS[req.attackerId] ?? ATTACKER_VARIANT_SETS.warrior;
    const vicSet = VICTIM_VARIANT_SETS[req.enemyId] ?? GOBLIN_VICTIM_VARIANTS;
    const band = pickWeightBand(req.damageLabel, req.isCrit);
    const atkIdx = this.pickVariantIndex(atkSet.length, band, this.lastAttackerVariant);
    const vicIdx = this.pickVariantIndex(vicSet.length, band, this.lastVictimVariant);
    this.lastAttackerVariant = atkIdx;
    this.lastVictimVariant = vicIdx;
    this.attackerImg = this.getImage(atkSet[atkIdx]);
    this.victimImg = this.getImage(vicSet[vicIdx]);

    this.currentReq = req;
    this.durationSec = Math.max(0.8, (req.durationMs ?? 1500) / 1000);
    this.elapsed = 0;
    this.active = true;
    this.root.style.display = 'block';

    // Spawn explosive black & white ink-splatter droplets bursting outward from the slash point
    this.droplets = [];
    for (let i = 0; i < 42; i += 1) {
      const a = -0.75 + (Math.random() - 0.5) * 2.4;
      const spd = 0.25 + Math.random() * 0.95;
      this.droplets.push({
        x: 0.56 + (Math.random() - 0.5) * 0.08,
        y: 0.44 + (Math.random() - 0.5) * 0.08,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        r: 2 + Math.random() * 6.5,
        isWhite: i % 3 === 0,
      });
    }

    if (!this.raf) {
      this.lastTs = performance.now();
      this.raf = requestAnimationFrame(this.tick);
    }
  }

  private tick = (now: number): void => {
    if (this.disposed || !this.active) {
      this.raf = 0;
      return;
    }
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTs) / 1000));
    this.lastTs = now;
    this.elapsed += dt;

    if (this.elapsed >= this.durationSec) {
      this.active = false;
      this.root.style.display = 'none';
      this.raf = 0;
      return;
    }

    for (const d of this.droplets) {
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.vx *= Math.exp(-dt * 3.8);
      d.vy *= Math.exp(-dt * 3.8);
    }

    this.draw();
    this.raf = requestAnimationFrame(this.tick);
  };

  private draw(): void {
    const rect = this.root.getBoundingClientRect();
    const w = Math.max(640, Math.round(rect.width || 1280));
    const h = Math.max(360, Math.round(rect.height || 720));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const t = this.elapsed / this.durationSec;
    // Punchy comic-book slam-in (0..0.11), tense gritty hold (0.11..0.82), snappy whip-out (0.82..1.0)
    const enter = Math.min(1, t / 0.11);
    const exit = t > 0.82 ? Math.max(0, 1 - (t - 0.82) / 0.18) : 1;
    const alpha = Math.min(1, enter * 1.4) * exit;
    const scale = 1.16 - 0.16 * (1 - Math.pow(1 - enter, 3)) + (1 - exit) * 0.08;

    // Micro impact shake in the first 350ms
    const shakeAmt = t < 0.28 ? (1 - t / 0.28) * 11 * (w / 1280) : 0;
    const sx = (Math.random() - 0.5) * 2 * shakeAmt;
    const sy = (Math.random() - 0.5) * 2 * shakeAmt;

    // Dim backing slightly so the monochrome Heavy Metal comic panel pops violently
    ctx.save();
    ctx.fillStyle = `rgba(6, 5, 8, ${(0.56 * alpha).toFixed(3)})`;
    ctx.fillRect(0, 0, w, h);

    // Subtle white impact strobe on frame 0..80ms
    if (t < 0.06) {
      ctx.fillStyle = `rgba(255, 255, 255, ${((1 - t / 0.06) * 0.42).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    }

    ctx.globalAlpha = alpha;
    ctx.translate(w * 0.5 + sx, h * 0.47 + sy);
    ctx.scale(scale, scale);
    ctx.rotate(-0.025); // Dramatic slightly tilted comic-panel angle

    // Comic panel box dimensions (leaves room outside for the sword slash to BREAK THE FRAME!)
    const pw = w * 0.68;
    const ph = h * 0.54;
    const px = -pw * 0.5;
    const py = -ph * 0.5;

    // ------------------------------------------------------------------
    // 1. COMIC PANEL INTERIOR (Clipped to rough inked Heavy Metal panel)
    // ------------------------------------------------------------------
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(px + 6, py);
    ctx.lineTo(px + pw, py - 8);
    ctx.lineTo(px + pw - 10, py + ph + 4);
    ctx.lineTo(px - 6, py + ph - 4);
    ctx.closePath();
    ctx.clip();

    // Gritty dark monochrome ink-wash paper backdrop
    const bgGrad = ctx.createRadialGradient(pw * 0.08, -ph * 0.06, 20, 0, 0, pw * 0.62);
    bgGrad.addColorStop(0, '#e8e4da');
    bgGrad.addColorStop(0.32, '#8b8882');
    bgGrad.addColorStop(0.7, '#272526');
    bgGrad.addColorStop(1, '#09090b');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(px - 20, py - 20, pw + 40, ph + 40);

    // Classic Heavy Metal / manga-ink radial action speedlines centered on the slash impact
    ctx.save();
    ctx.translate(pw * 0.12, -ph * 0.05);
    for (let i = 0; i < 64; i += 1) {
      const a = (i / 64) * Math.PI * 2 + (i % 2) * 0.02;
      const r0 = pw * (0.14 + (i % 5) * 0.03);
      const r1 = pw * 0.72;
      ctx.strokeStyle = i % 3 === 0 ? 'rgba(255,255,255,0.42)' : 'rgba(8,8,10,0.68)';
      ctx.lineWidth = i % 4 === 0 ? 3.2 : 1.4;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ctx.stroke();
    }
    ctx.restore();

    // ------------------------------------------------------------------
    // 2. SWAPPABLE VICTIM LAYER (Right side — recoiling violently inside & breaking right edge)
    // ------------------------------------------------------------------
    const recoilShift = Math.min(1, t / 0.35) * pw * 0.035;
    if (this.victimImg && this.victimImg.complete && this.victimImg.naturalWidth > 0) {
      const vAspect = this.victimImg.naturalWidth / this.victimImg.naturalHeight;
      const vh = ph * 1.06;
      const vw = vh * vAspect;
      ctx.drawImage(this.victimImg, pw * 0.02 + recoilShift, -vh * 0.51, vw, vh);
    }

    ctx.restore(); // End interior panel clip!

    // ------------------------------------------------------------------
    // 3. ROUGH INKED COMIC PANEL BORDER (Outer white gutter + heavy black ink frame)
    // ------------------------------------------------------------------
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(px + 6, py);
    ctx.lineTo(px + pw, py - 8);
    ctx.lineTo(px + pw - 10, py + ph + 4);
    ctx.lineTo(px - 6, py + ph - 4);
    ctx.closePath();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
    ctx.shadowBlur = 26;
    ctx.strokeStyle = '#f2ede2';
    ctx.lineWidth = 10;
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#070709';
    ctx.lineWidth = 5.5;
    ctx.stroke();
    ctx.restore();

    // ------------------------------------------------------------------
    // 4. SWAPPABLE ATTACKER LAYER — DRAWN UNCLIPPED SO SWORD & SLASH BREAK OUT OF THE FRAME!
    // ------------------------------------------------------------------
    const lungeShift = (1 - Math.pow(1 - Math.min(1, t / 0.16), 3)) * pw * 0.05;
    if (this.attackerImg && this.attackerImg.complete && this.attackerImg.naturalWidth > 0) {
      const aAspect = this.attackerImg.naturalWidth / this.attackerImg.naturalHeight;
      const ah = ph * 1.24;
      const aw = ah * aAspect;
      // Positioned left-center so the Warrior's boots/cape anchor the left & Pip's blade + slash arc
      // physically pierce RIGHT THROUGH AND BEYOND the comic panel's right & top border!
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
      ctx.shadowBlur = 14;
      ctx.drawImage(this.attackerImg, px - pw * 0.04 + lungeShift, -ah * 0.51, aw, ah);
      ctx.restore();
    }

    // ------------------------------------------------------------------
    // 5. FRAME-BREAKING SLASH ARC & FLYING INK SPLATTER VFX (Beyond Panel Border!)
    // ------------------------------------------------------------------
    const slashT = Math.min(1, t / 0.22);
    const slashAlpha = t < 0.45 ? 1 : Math.max(0, 1 - (t - 0.45) / 0.35);
    if (slashAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = alpha * slashAlpha;
      const xStart = px + pw * 0.26;
      const yStart = py + ph * 0.78;
      const xEnd = px + pw * (1.16 * slashT + 0.26 * (1 - slashT)); // Extends 16% BEYOND right panel edge!
      const yEnd = py - ph * (0.18 * slashT - 0.78 * (1 - slashT)); // Extends 18% ABOVE top panel edge!

      // Razor-sharp white-hot slash tear breaking past the frame
      ctx.strokeStyle = '#ffffff';
      ctx.shadowColor = this.currentReq?.isCrit ? '#5ef59b' : '#ffffff';
      ctx.shadowBlur = 18;
      ctx.lineWidth = 7 * (1 - t * 0.35);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(xStart, yStart);
      ctx.quadraticCurveTo(px + pw * 0.88, py + ph * 0.38, xEnd, yEnd);
      ctx.stroke();

      // Secondary drybrush ink shadow trail alongside the slash
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#08080a';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(xStart + 6, yStart + 7);
      ctx.quadraticCurveTo(px + pw * 0.89, py + ph * 0.42, xEnd + 10, yEnd + 9);
      ctx.stroke();
      ctx.restore();
    }

    // Ink-splatter droplets flying out past the panel border
    ctx.save();
    for (const d of this.droplets) {
      const dx = (d.x - 0.5) * w;
      const dy = (d.y - 0.47) * h;
      ctx.fillStyle = d.isWhite ? '#f7f4ec' : '#08080b';
      ctx.beginPath();
      ctx.arc(dx, dy, d.r * (w / 1280) * (1 - t * 0.35), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Bold comic-book damage callout breaking the top-right corner of the panel!
    if (this.currentReq?.damageLabel) {
      ctx.save();
      ctx.rotate(0.05);
      const fontPx = Math.round(h * 0.088);
      ctx.font = `900 ${fontPx}px "Bebas Neue", Impact, sans-serif`;
      ctx.textAlign = 'right';
      const tx = px + pw * 1.06;
      const ty = py + ph * 0.14;
      ctx.lineWidth = 9;
      ctx.strokeStyle = '#070709';
      ctx.strokeText(this.currentReq.damageLabel, tx, ty);
      ctx.fillStyle = this.currentReq.isCrit ? '#7cffb2' : '#f7f2e4';
      ctx.fillText(this.currentReq.damageLabel, tx, ty);
      ctx.restore();
    }

    ctx.restore();
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    this.root.remove();
  }
}
