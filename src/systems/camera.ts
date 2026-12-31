/**
 * Reusable 2D camera: target follow with deadzone & lerp, world bounds clamping,
 * zoom clamping, deterministic trauma-based shake, and screen<->world transforms.
 * Respects reducedMotion. DOM-free core with optional Canvas 2D applyToContext().
 */
import { z } from 'zod';
import { SeededRng } from '../engine/rng.ts';

export const RectSchema = z.strictObject({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().min(0).finite(),
  height: z.number().min(0).finite(),
});

export type Rect = z.infer<typeof RectSchema>;

export const CameraConfigSchema = z.strictObject({
  viewportWidth: z.number().positive().finite().default(1280),
  viewportHeight: z.number().positive().finite().default(720),
  x: z.number().finite().default(640),
  y: z.number().finite().default(360),
  zoom: z.number().positive().finite().default(1),
  minZoom: z.number().positive().finite().default(0.25),
  maxZoom: z.number().positive().finite().default(4),
  deadzoneWidth: z.number().min(0).finite().default(120),
  deadzoneHeight: z.number().min(0).finite().default(80),
  followLerp: z.number().min(0).max(1).finite().default(0.15),
  bounds: RectSchema.nullable().default(null),
  maxShakeOffset: z.number().min(0).finite().default(18),
  maxShakeAngle: z.number().min(0).finite().default(0.03),
  traumaDecay: z.number().min(0).finite().default(1.6),
  seed: z.number().int().default(1337),
});

export type CameraConfig = z.infer<typeof CameraConfigSchema>;

export interface Vec2 {
  x: number;
  y: number;
}

export class Camera2D {
  viewportWidth: number;
  viewportHeight: number;
  x: number;
  y: number;
  private _zoom: number;
  minZoom: number;
  maxZoom: number;
  deadzoneWidth: number;
  deadzoneHeight: number;
  followLerp: number;
  bounds: Rect | null;
  maxShakeOffset: number;
  maxShakeAngle: number;
  traumaDecay: number;

  private trauma = 0;
  private shakeX = 0;
  private shakeY = 0;
  private shakeAngle = 0;
  private readonly rng: SeededRng;
  private readonly getReducedMotion: () => boolean;

  constructor(config?: z.input<typeof CameraConfigSchema>, options?: { getReducedMotion?: () => boolean }) {
    const parsed = CameraConfigSchema.parse(config ?? {});
    this.viewportWidth = parsed.viewportWidth;
    this.viewportHeight = parsed.viewportHeight;
    this.minZoom = Math.min(parsed.minZoom, parsed.maxZoom);
    this.maxZoom = Math.max(parsed.minZoom, parsed.maxZoom);
    this._zoom = Math.min(this.maxZoom, Math.max(this.minZoom, parsed.zoom));
    this.x = parsed.x;
    this.y = parsed.y;
    this.deadzoneWidth = parsed.deadzoneWidth;
    this.deadzoneHeight = parsed.deadzoneHeight;
    this.followLerp = parsed.followLerp;
    this.bounds = parsed.bounds ? { ...parsed.bounds } : null;
    this.maxShakeOffset = parsed.maxShakeOffset;
    this.maxShakeAngle = parsed.maxShakeAngle;
    this.traumaDecay = parsed.traumaDecay;
    this.rng = new SeededRng(parsed.seed);
    this.getReducedMotion = options?.getReducedMotion ?? (() => false);
    this.clampToBounds();
  }

  get zoom(): number {
    return this._zoom;
  }

  setZoom(value: number): number {
    if (!Number.isFinite(value)) return this._zoom;
    this._zoom = Math.min(this.maxZoom, Math.max(this.minZoom, value));
    this.clampToBounds();
    return this._zoom;
  }

  setViewport(width: number, height: number): void {
    if (Number.isFinite(width) && width > 0) this.viewportWidth = width;
    if (Number.isFinite(height) && height > 0) this.viewportHeight = height;
    this.clampToBounds();
  }

  setBounds(bounds: Rect | null): void {
    this.bounds = bounds ? RectSchema.parse(bounds) : null;
    this.clampToBounds();
  }

  get currentTrauma(): number {
    return this.trauma;
  }

  get shakeOffset(): { x: number; y: number; angle: number } {
    return { x: this.shakeX, y: this.shakeY, angle: this.shakeAngle };
  }

  addTrauma(amount: number): void {
    if (!Number.isFinite(amount) || amount <= 0) return;
    this.trauma = Math.min(1, Math.max(0, this.trauma + amount));
  }

  /**
   * Computes the desired camera center when following a target with a deadzone,
   * lerps smoothly toward it, clamps to world bounds, and updates trauma shake.
   */
  follow(target: Vec2, dt: number): void {
    if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) return;
    const halfDzW = this.deadzoneWidth * 0.5;
    const halfDzH = this.deadzoneHeight * 0.5;

    let desiredX = this.x;
    let desiredY = this.y;

    const dx = target.x - this.x;
    const dy = target.y - this.y;
    if (Math.abs(dx) > halfDzW) {
      desiredX = target.x - Math.sign(dx) * halfDzW;
    }
    if (Math.abs(dy) > halfDzH) {
      desiredY = target.y - Math.sign(dy) * halfDzH;
    }

    const alpha = this.followLerp >= 1 || !Number.isFinite(dt) || dt <= 0
      ? this.followLerp
      : 1 - Math.pow(1 - this.followLerp, dt * 60);
    const t = Math.min(1, Math.max(0, alpha));

    this.x += (desiredX - this.x) * t;
    this.y += (desiredY - this.y) * t;
    this.clampToBounds();
    this.updateShake(dt);
  }

  updateShake(dt: number): void {
    if (!Number.isFinite(dt) || dt < 0) return;
    if (this.trauma > 0) {
      this.trauma = Math.max(0, this.trauma - this.traumaDecay * dt);
    }
    if (this.trauma <= 0 || this.getReducedMotion()) {
      this.shakeX = 0;
      this.shakeY = 0;
      this.shakeAngle = 0;
      return;
    }
    const power = this.trauma * this.trauma;
    this.shakeX = (this.rng.nextFloat() * 2 - 1) * this.maxShakeOffset * power;
    this.shakeY = (this.rng.nextFloat() * 2 - 1) * this.maxShakeOffset * power;
    this.shakeAngle = (this.rng.nextFloat() * 2 - 1) * this.maxShakeAngle * power;
  }

  clampToBounds(): void {
    if (!this.bounds) return;
    const halfViewW = (this.viewportWidth * 0.5) / this._zoom;
    const halfViewH = (this.viewportHeight * 0.5) / this._zoom;
    const minX = this.bounds.x + halfViewW;
    const maxX = this.bounds.x + this.bounds.width - halfViewW;
    const minY = this.bounds.y + halfViewH;
    const maxY = this.bounds.y + this.bounds.height - halfViewH;

    if (minX > maxX) {
      this.x = this.bounds.x + this.bounds.width * 0.5;
    } else {
      this.x = Math.min(maxX, Math.max(minX, this.x));
    }

    if (minY > maxY) {
      this.y = this.bounds.y + this.bounds.height * 0.5;
    } else {
      this.y = Math.min(maxY, Math.max(minY, this.y));
    }
  }

  /** Visible world rectangle (ignoring transient shake rotation). */
  visibleWorldRect(): Rect {
    const w = this.viewportWidth / this._zoom;
    const h = this.viewportHeight / this._zoom;
    return {
      x: this.x - w * 0.5,
      y: this.y - h * 0.5,
      width: w,
      height: h,
    };
  }

  screenToWorld(sx: number, sy: number): Vec2 {
    return {
      x: (sx - this.viewportWidth * 0.5) / this._zoom + this.x,
      y: (sy - this.viewportHeight * 0.5) / this._zoom + this.y,
    };
  }

  worldToScreen(wx: number, wy: number): Vec2 {
    return {
      x: (wx - this.x) * this._zoom + this.viewportWidth * 0.5,
      y: (wy - this.y) * this._zoom + this.viewportHeight * 0.5,
    };
  }

  applyToContext(ctx: CanvasRenderingContext2D): void {
    ctx.translate(this.viewportWidth * 0.5 + this.shakeX, this.viewportHeight * 0.5 + this.shakeY);
    if (this.shakeAngle !== 0) ctx.rotate(this.shakeAngle);
    ctx.scale(this._zoom, this._zoom);
    ctx.translate(-this.x, -this.y);
  }
}
