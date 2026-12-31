/**
 * Deterministic particle system with typed Zod emitter configs.
 * Respects reducedMotion (suppresses or reduces bursts) and enforces maxParticles cap.
 */
import { z } from 'zod';
import { SeededRng } from '../engine/rng.ts';

export const RangeTupleSchema = z.tuple([z.number().finite(), z.number().finite()]);

export const ParticleShapeSchema = z.enum(['circle', 'square', 'ring']);
export type ParticleShape = z.infer<typeof ParticleShapeSchema>;

export const EmitterConfigSchema = z.strictObject({
  maxParticles: z.number().int().min(1).max(2000).default(200),
  burstCount: z.number().int().min(1).max(200).default(12),
  lifetime: RangeTupleSchema.default([0.25, 0.65]),
  speed: RangeTupleSchema.default([40, 180]),
  angle: RangeTupleSchema.default([0, Math.PI * 2]),
  size: RangeTupleSchema.default([3, 7]),
  endSize: z.number().min(0).finite().default(0),
  gravityX: z.number().finite().default(0),
  gravityY: z.number().finite().default(120),
  drag: z.number().min(0).max(10).finite().default(1.2),
  color: z.string().min(1).default('#ffffff'),
  shape: ParticleShapeSchema.default('circle'),
  alphaStart: z.number().min(0).max(1).finite().default(1),
  alphaEnd: z.number().min(0).max(1).finite().default(0),
});

export type EmitterConfig = z.infer<typeof EmitterConfigSchema>;

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  lifetime: number;
  startSize: number;
  endSize: number;
  size: number;
  gravityX: number;
  gravityY: number;
  drag: number;
  color: string;
  shape: ParticleShape;
  alphaStart: number;
  alphaEnd: number;
  alpha: number;
}

export class ParticleSystem {
  readonly maxParticles: number;
  private readonly particles: Particle[] = [];
  private readonly rng: SeededRng;
  private readonly getReducedMotion: () => boolean;

  constructor(options?: { maxParticles?: number; seed?: number; getReducedMotion?: () => boolean }) {
    this.maxParticles = Math.max(1, Math.min(5000, Math.floor(options?.maxParticles ?? 400)));
    this.rng = new SeededRng(options?.seed ?? 4242);
    this.getReducedMotion = options?.getReducedMotion ?? (() => false);
  }

  get count(): number {
    return this.particles.length;
  }

  get active(): readonly Particle[] {
    return this.particles;
  }

  private randRange(range: readonly [number, number]): number {
    const low = Math.min(range[0], range[1]);
    const high = Math.max(range[0], range[1]);
    return low + (high - low) * this.rng.nextFloat();
  }

  emitBurst(x: number, y: number, config: z.input<typeof EmitterConfigSchema>, countOverride?: number): number {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
    const cfg = EmitterConfigSchema.parse(config);
    const requested = countOverride !== undefined ? Math.max(0, Math.floor(countOverride)) : cfg.burstCount;
    if (this.getReducedMotion()) return 0;

    const cap = Math.min(this.maxParticles, cfg.maxParticles);
    let spawned = 0;
    for (let i = 0; i < requested; i++) {
      if (this.particles.length >= cap) {
        // Recycle oldest particle so count never exceeds cap.
        this.particles.shift();
      }
      const angle = this.randRange(cfg.angle);
      const speed = Math.max(0, this.randRange(cfg.speed));
      const lifetime = Math.max(0.01, this.randRange(cfg.lifetime));
      const startSize = Math.max(0.5, this.randRange(cfg.size));
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        age: 0,
        lifetime,
        startSize,
        endSize: cfg.endSize,
        size: startSize,
        gravityX: cfg.gravityX,
        gravityY: cfg.gravityY,
        drag: cfg.drag,
        color: cfg.color,
        shape: cfg.shape,
        alphaStart: cfg.alphaStart,
        alphaEnd: cfg.alphaEnd,
        alpha: cfg.alphaStart,
      });
      spawned += 1;
    }
    return spawned;
  }

  update(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += dt;
      if (p.age >= p.lifetime) {
        this.particles.splice(i, 1);
        continue;
      }
      const damp = Math.max(0, 1 - p.drag * dt);
      p.vx = (p.vx + p.gravityX * dt) * damp;
      p.vy = (p.vy + p.gravityY * dt) * damp;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const t = p.age / p.lifetime;
      p.size = Math.max(0, p.startSize + (p.endSize - p.startSize) * t);
      p.alpha = Math.min(1, Math.max(0, p.alphaStart + (p.alphaEnd - p.alphaStart) * t));
    }
  }

  clear(): void {
    this.particles.length = 0;
  }

  draw(ctx: CanvasRenderingContext2D): void {
    if (this.particles.length === 0) return;
    ctx.save();
    for (const p of this.particles) {
      if (p.alpha <= 0.005 || p.size <= 0.05) continue;
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = p.color;
      ctx.strokeStyle = p.color;
      if (p.shape === 'square') {
        const half = p.size * 0.5;
        ctx.fillRect(p.x - half, p.y - half, p.size, p.size);
      } else if (p.shape === 'ring') {
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 0.5, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 0.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }
}
