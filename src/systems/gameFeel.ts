/**
 * Game-feel helpers: hit-pause, screen flash, squash & stretch, number popups.
 * All effects respect reducedMotion. DOM-free core with optional Canvas 2D draw().
 */
import { z } from 'zod';

export const HitPauseConfigSchema = z.strictObject({
  duration: z.number().min(0).max(2).finite(),
});

export const ScreenFlashConfigSchema = z.strictObject({
  color: z.string().min(1).default('#ffffff'),
  alpha: z.number().min(0).max(1).finite().default(0.35),
  duration: z.number().min(0.01).max(3).finite().default(0.18),
});

export type ScreenFlashConfig = z.infer<typeof ScreenFlashConfigSchema>;

export const SquashStretchConfigSchema = z.strictObject({
  scaleX: z.number().min(0.2).max(3).finite().default(1.25),
  scaleY: z.number().min(0.2).max(3).finite().default(0.8),
  duration: z.number().min(0.01).max(2).finite().default(0.16),
});

export type SquashStretchConfig = z.infer<typeof SquashStretchConfigSchema>;

export const NumberPopupConfigSchema = z.strictObject({
  x: z.number().finite(),
  y: z.number().finite(),
  text: z.string().min(1).max(32),
  color: z.string().min(1).default('#ffffff'),
  duration: z.number().min(0.05).max(5).finite().default(0.75),
  rise: z.number().min(0).max(300).finite().default(36),
});

export type NumberPopupConfig = z.infer<typeof NumberPopupConfigSchema>;

interface ActiveFlash {
  color: string;
  initialAlpha: number;
  duration: number;
  elapsed: number;
}

interface ActiveSquash {
  scaleX: number;
  scaleY: number;
  duration: number;
  elapsed: number;
}

export interface ActivePopup {
  x: number;
  y: number;
  startY: number;
  text: string;
  color: string;
  duration: number;
  elapsed: number;
  rise: number;
  alpha: number;
}

export class GameFeel {
  private hitPauseRemaining = 0;
  private flash: ActiveFlash | null = null;
  private readonly squashes = new Map<string, ActiveSquash>();
  private readonly popups: ActivePopup[] = [];
  private readonly getReducedMotion: () => boolean;

  constructor(options?: { getReducedMotion?: () => boolean }) {
    this.getReducedMotion = options?.getReducedMotion ?? (() => false);
  }

  get isReducedMotion(): boolean {
    return this.getReducedMotion();
  }

  get hitPauseLeft(): number {
    return this.hitPauseRemaining;
  }

  get popupCount(): number {
    return this.popups.length;
  }

  get activePopups(): readonly ActivePopup[] {
    return this.popups;
  }

  get flashAlpha(): number {
    if (!this.flash || this.isReducedMotion) return 0;
    const t = Math.min(1, this.flash.elapsed / this.flash.duration);
    return Math.max(0, this.flash.initialAlpha * (1 - t));
  }

  triggerHitPause(duration: number): void {
    const parsed = HitPauseConfigSchema.parse({ duration });
    if (this.isReducedMotion) return;
    this.hitPauseRemaining = Math.max(this.hitPauseRemaining, parsed.duration);
  }

  /**
   * Consumes frame dt against any active hit-pause.
   * Returns the effective simulation dt (0 while frozen, or full/remaining dt).
   */
  consumeSimulationDt(dt: number): number {
    if (!Number.isFinite(dt) || dt <= 0) return 0;
    if (this.isReducedMotion || this.hitPauseRemaining <= 0) {
      this.hitPauseRemaining = 0;
      return dt;
    }
    if (dt <= this.hitPauseRemaining) {
      this.hitPauseRemaining -= dt;
      return 0;
    }
    const leftover = dt - this.hitPauseRemaining;
    this.hitPauseRemaining = 0;
    return leftover;
  }

  triggerFlash(config: z.input<typeof ScreenFlashConfigSchema>): void {
    const parsed = ScreenFlashConfigSchema.parse(config);
    if (this.isReducedMotion) return;
    this.flash = {
      color: parsed.color,
      initialAlpha: parsed.alpha,
      duration: parsed.duration,
      elapsed: 0,
    };
  }

  triggerSquash(id: string, config: z.input<typeof SquashStretchConfigSchema>): void {
    const parsed = SquashStretchConfigSchema.parse(config);
    if (this.isReducedMotion) return;
    this.squashes.set(id, {
      scaleX: parsed.scaleX,
      scaleY: parsed.scaleY,
      duration: parsed.duration,
      elapsed: 0,
    });
  }

  getSquash(id: string): { scaleX: number; scaleY: number } {
    if (this.isReducedMotion) return { scaleX: 1, scaleY: 1 };
    const sq = this.squashes.get(id);
    if (!sq) return { scaleX: 1, scaleY: 1 };
    const t = Math.min(1, sq.elapsed / sq.duration);
    const ease = 1 - (1 - t) * (1 - t);
    return {
      scaleX: sq.scaleX + (1 - sq.scaleX) * ease,
      scaleY: sq.scaleY + (1 - sq.scaleY) * ease,
    };
  }

  spawnPopup(config: z.input<typeof NumberPopupConfigSchema>): void {
    const parsed = NumberPopupConfigSchema.parse(config);
    this.popups.push({
      x: parsed.x,
      y: parsed.y,
      startY: parsed.y,
      text: parsed.text,
      color: parsed.color,
      duration: parsed.duration,
      elapsed: 0,
      rise: this.isReducedMotion ? 0 : parsed.rise,
      alpha: 1,
    });
  }

  update(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0) return;

    if (this.flash) {
      this.flash.elapsed += dt;
      if (this.flash.elapsed >= this.flash.duration) this.flash = null;
    }

    for (const [id, sq] of this.squashes) {
      sq.elapsed += dt;
      if (sq.elapsed >= sq.duration) this.squashes.delete(id);
    }

    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      p.elapsed += dt;
      if (p.elapsed >= p.duration) {
        this.popups.splice(i, 1);
        continue;
      }
      const t = p.elapsed / p.duration;
      const easeOut = 1 - (1 - t) * (1 - t);
      p.y = p.startY - p.rise * easeOut;
      p.alpha = Math.max(0, 1 - t * t);
    }
  }

  clear(): void {
    this.hitPauseRemaining = 0;
    this.flash = null;
    this.squashes.clear();
    this.popups.length = 0;
  }

  drawPopups(ctx: CanvasRenderingContext2D): void {
    if (this.popups.length === 0) return;
    ctx.save();
    ctx.font = 'bold 16px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const p of this.popups) {
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = '#000000';
      ctx.fillText(p.text, p.x + 1, p.y + 1);
      ctx.fillStyle = p.color;
      ctx.fillText(p.text, p.x, p.y);
    }
    ctx.restore();
  }

  drawFlash(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    const alpha = this.flashAlpha;
    if (!this.flash || alpha <= 0) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = this.flash.color;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }
}
