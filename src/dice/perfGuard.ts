import { z } from 'zod';
import {
  HERO_DIE_CAP_DEFAULT,
  HERO_DIE_CAP_MAX,
  HERO_DIE_CAP_MIN,
} from './handoff.ts';
export const PERF_GUARD_STORAGE_KEY = 'starter_perf_guard_v1';

export const PerfGuardSettingsSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    enabled: z.boolean().default(true),
    targetFrameMs: z.number().finite().min(8).max(100).default(33),
    minHeroCap: z.number().int().min(HERO_DIE_CAP_MIN).max(HERO_DIE_CAP_MAX).default(600),
    maxHeroCap: z.number().int().min(HERO_DIE_CAP_MIN).max(HERO_DIE_CAP_MAX).default(HERO_DIE_CAP_DEFAULT),
    stepDownFactor: z.number().finite().min(0.25).max(0.95).default(0.65),
    stepUpAmount: z.number().int().min(25).max(500).default(100),
    windowSize: z.number().int().min(5).max(120).default(30),
    hysteresisLowRatio: z.number().finite().min(0.3).max(0.9).default(0.72),
    cooldownFrames: z.number().int().min(1).max(300).default(30),
  })
  .strict()
  .refine((v) => v.minHeroCap <= v.maxHeroCap, {
    message: 'minHeroCap must be less than or equal to maxHeroCap',
  });

export type PerfGuardSettings = z.infer<typeof PerfGuardSettingsSchema>;

export const PerfGuardPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    targetFrameMs: z.number().finite().min(8).max(100).optional(),
    minHeroCap: z.number().int().min(HERO_DIE_CAP_MIN).max(HERO_DIE_CAP_MAX).optional(),
    maxHeroCap: z.number().int().min(HERO_DIE_CAP_MIN).max(HERO_DIE_CAP_MAX).optional(),
    stepDownFactor: z.number().finite().min(0.25).max(0.95).optional(),
    stepUpAmount: z.number().int().min(25).max(500).optional(),
    windowSize: z.number().int().min(5).max(120).optional(),
    hysteresisLowRatio: z.number().finite().min(0.3).max(0.9).optional(),
    cooldownFrames: z.number().int().min(1).max(300).optional(),
  })
  .strict();

export type PerfGuardPatch = z.infer<typeof PerfGuardPatchSchema>;

export interface PerfGuardStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type PerfGuardDirection = 'down' | 'up' | 'manual' | 'none';

export interface PerfGuardWorkerStats {
  workerMeanStepMs: number;
  workerP95StepMs: number;
  ticksPerSec: number;
  droppedSeconds: number;
  eventRingOverflows: number;
  heroDieCap: number;
}

/** The feed or client owns the caps; the guard only sets the frontend's render limit. */
export interface PerfGuardCapSource {
  setRenderCapLimit(limit: number): unknown;
  getEffectiveCap(): number;
  getRenderCapLimit(): number;
  getEngineAutoTuneCap(): number;
  readonly guardWorkerStats?: Readonly<PerfGuardWorkerStats>;
}

export interface PerfGuardReport extends PerfGuardWorkerStats {
  renderCapLimit: number;
  effectiveCap: number;
  engineAutoTuneCap: number;
}

export interface PerfGuardCapChangeEvent extends PerfGuardReport {
  fromCap: number;
  toCap: number;
  avgFrameMs: number;
  direction: Exclude<PerfGuardDirection, 'none'>;
}

export interface PerfGuardStatus extends PerfGuardReport {
  settings: PerfGuardSettings;
  /** Effective hero-die cap, kept for existing callers. */
  currentCap: number;
  avgFrameMs: number;
  p95FrameMs: number;
  sampleCount: number;
  adjustments: number;
  lastDirection: PerfGuardDirection;
}

export interface PerfGuardOptions {
  storage?: PerfGuardStorage | null;
  storageKey?: string;
  onCapChange?: (event: PerfGuardCapChangeEvent) => void;
  source?: PerfGuardCapSource;
}

export function defaultPerfGuardSettings(): PerfGuardSettings {
  return PerfGuardSettingsSchema.parse({});
}

function browserStorage(): PerfGuardStorage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore restricted storage access.
  }
  return null;
}

/**
 * Tracks rolling frame time and automatically lowers the hero-die cap when
 * frame time stays above targetFrameMs (default 33 ms), with hysteresis so it
 * does not oscillate.
 */
export class PerfGuard {
  private settings: PerfGuardSettings;
  private readonly storage: PerfGuardStorage | null;
  private readonly storageKey: string;
  private readonly onCapChange?: (event: PerfGuardCapChangeEvent) => void;

  private source: PerfGuardCapSource | null = null;
  private renderLimit = HERO_DIE_CAP_DEFAULT;

  private get currentCap(): number {
    return this.source ? this.source.getRenderCapLimit() : this.renderLimit;
  }

  private set currentCap(cap: number) {
    this.renderLimit = cap;
    if (this.source) this.source.setRenderCapLimit(cap);
  }

  /** Connects the guard to a feed or client and applies the guard's current render limit. */
  attach(source: PerfGuardCapSource): void {
    const limit = this.currentCap;
    this.source = source;
    this.renderLimit = limit;
    if (source.getRenderCapLimit() !== limit) source.setRenderCapLimit(limit);
    this.resetSamples();
  }

  detach(source: PerfGuardCapSource): void {
    if (this.source !== source) return;
    this.renderLimit = source.getRenderCapLimit();
    this.source = null;
  }

  private report(): PerfGuardReport {
    const renderCapLimit = this.currentCap;
    const w = this.source?.guardWorkerStats;
    return {
      renderCapLimit,
      effectiveCap: this.source ? this.source.getEffectiveCap() : renderCapLimit,
      engineAutoTuneCap: this.source ? this.source.getEngineAutoTuneCap() : HERO_DIE_CAP_DEFAULT,
      workerMeanStepMs: w?.workerMeanStepMs ?? 0,
      workerP95StepMs: w?.workerP95StepMs ?? 0,
      ticksPerSec: w?.ticksPerSec ?? 0,
      droppedSeconds: w?.droppedSeconds ?? 0,
      eventRingOverflows: w?.eventRingOverflows ?? 0,
      heroDieCap: w?.heroDieCap ?? (this.source ? this.source.getEffectiveCap() : renderCapLimit),
    };
  }
  private samples: number[] = [];
  private sampleIndex = 0;
  private framesSinceChange = 0;
  private adjustments = 0;
  private lastDirection: PerfGuardDirection = 'none';
  private listeners = new Set<(status: PerfGuardStatus) => void>();

  constructor(options: PerfGuardOptions = {}) {
    this.storage = options.storage === undefined ? browserStorage() : options.storage;
    this.storageKey = options.storageKey ?? PERF_GUARD_STORAGE_KEY;
    this.onCapChange = options.onCapChange;
    this.settings = this.loadSettings();
    this.currentCap = this.settings.maxHeroCap;
    this.framesSinceChange = this.settings.cooldownFrames;
    if (options.source) this.attach(options.source);
  }

  private loadSettings(): PerfGuardSettings {
    if (!this.storage) return defaultPerfGuardSettings();
    try {
      const raw = this.storage.getItem(this.storageKey);
      if (!raw) return defaultPerfGuardSettings();
      const parsed = PerfGuardSettingsSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : defaultPerfGuardSettings();
    } catch {
      return defaultPerfGuardSettings();
    }
  }

  private persist(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(this.storageKey, JSON.stringify(this.settings));
    } catch {
      // Ignore quota errors.
    }
  }

  private notify(): void {
    const snap = this.status();
    for (const fn of this.listeners) fn(snap);
  }

  subscribe(fn: (status: PerfGuardStatus) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getSettings(): PerfGuardSettings {
    return { ...this.settings };
  }

  updateSettings(patch: PerfGuardPatch): PerfGuardSettings {
    const validatedPatch = PerfGuardPatchSchema.parse(patch);
    const merged = { ...this.settings, ...validatedPatch };
    if (merged.minHeroCap > merged.maxHeroCap) {
      if (validatedPatch.minHeroCap !== undefined && validatedPatch.maxHeroCap === undefined) {
        merged.maxHeroCap = merged.minHeroCap;
      } else if (validatedPatch.maxHeroCap !== undefined && validatedPatch.minHeroCap === undefined) {
        merged.minHeroCap = merged.maxHeroCap;
      }
    }
    this.settings = PerfGuardSettingsSchema.parse(merged);
    if (this.samples.length > this.settings.windowSize) {
      this.samples = this.samples.slice(-this.settings.windowSize);
      this.sampleIndex = this.samples.length % this.settings.windowSize;
    }
    const bounded = Math.max(this.settings.minHeroCap, Math.min(this.settings.maxHeroCap, this.currentCap));
    if (bounded !== this.currentCap) {
      this.changeCap(bounded, 'manual');
    }
    this.persist();
    this.notify();
    return this.getSettings();
  }

  resetSettings(): PerfGuardSettings {
    this.settings = defaultPerfGuardSettings();
    this.samples = [];
    this.sampleIndex = 0;
    this.framesSinceChange = this.settings.cooldownFrames;
    this.changeCap(this.settings.maxHeroCap, 'manual');
    this.persist();
    this.notify();
    return this.getSettings();
  }

  setManualCap(cap: number): number {
    const clamped = Number.isFinite(cap) ? Math.round(cap) : this.currentCap;
    const bounded = Math.max(this.settings.minHeroCap, Math.min(this.settings.maxHeroCap, clamped));
    this.changeCap(bounded, 'manual');
    this.notify();
    return this.currentCap;
  }

  getCurrentCap(): number {
    return this.currentCap;
  }

  resetSamples(): void {
    this.samples = [];
    this.sampleIndex = 0;
    this.framesSinceChange = this.settings.cooldownFrames;
  }

  private changeCap(nextCap: number, direction: Exclude<PerfGuardDirection, 'none'>): void {
    if (nextCap === this.currentCap) return;
    const fromCap = this.currentCap;
    this.currentCap = Number.isFinite(nextCap)
      ? Math.max(HERO_DIE_CAP_MIN, Math.min(HERO_DIE_CAP_MAX, Math.round(nextCap)))
      : fromCap;
    if (this.currentCap === fromCap) return;
    this.framesSinceChange = 0;
    this.adjustments += 1;
    this.lastDirection = direction;
    this.onCapChange?.({
      fromCap,
      toCap: this.currentCap,
      avgFrameMs: this.getAverageFrameMs(),
      direction,
      ...this.report(),
    });
  }

  getAverageFrameMs(): number {
    if (this.samples.length === 0) return 0;
    let sum = 0;
    for (let i = 0; i < this.samples.length; i++) sum += this.samples[i];
    return sum / this.samples.length;
  }

  getP95FrameMs(): number {
    if (this.samples.length === 0) return 0;
    const sorted = [...this.samples].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
    return sorted[idx];
  }

  recordFrame(frameMs: number): PerfGuardStatus {
    this.sampleFrame(frameMs);
    return this.status();
  }

  /** Records a frame without allocating a status object; used by the render loop. */
  sampleFrame(frameMs: number): void {
    if (!Number.isFinite(frameMs) || frameMs < 0) return;
    const clampedMs = Math.min(1000, frameMs);
    if (this.samples.length < this.settings.windowSize) {
      this.samples.push(clampedMs);
    } else {
      this.samples[this.sampleIndex] = clampedMs;
      this.sampleIndex = (this.sampleIndex + 1) % this.settings.windowSize;
    }
    this.framesSinceChange += 1;

    const minSamples = Math.min(10, this.settings.windowSize);
    if (
      this.settings.enabled &&
      this.samples.length >= minSamples &&
      this.framesSinceChange >= this.settings.cooldownFrames
    ) {
      const avg = this.getAverageFrameMs();
      const recoverThreshold = this.settings.targetFrameMs * this.settings.hysteresisLowRatio;
      if (avg > this.settings.targetFrameMs && this.currentCap > this.settings.minHeroCap) {
        // Start below the cap that is actually in effect, so a slow render frame removes hero dice.
        // Worker timing is the engine auto-tune's job; these samples are render frame times only.
        const base = this.source ? Math.min(this.currentCap, this.source.getEffectiveCap()) : this.currentCap;
        const reduced = Math.max(
          this.settings.minHeroCap,
          Math.min(this.currentCap - 1, Math.floor(base * this.settings.stepDownFactor)),
        );
        this.changeCap(reduced, 'down');
        this.notify();
      } else if (avg < recoverThreshold && this.currentCap < this.settings.maxHeroCap) {
        const raised = Math.min(this.settings.maxHeroCap, this.currentCap + this.settings.stepUpAmount);
        this.changeCap(raised, 'up');
        this.notify();
      }
    }
  }

  status(): PerfGuardStatus {
    const report = this.report();
    return {
      ...report,
      settings: this.getSettings(),
      currentCap: report.effectiveCap,
      avgFrameMs: Number(this.getAverageFrameMs().toFixed(2)),
      p95FrameMs: Number(this.getP95FrameMs().toFixed(2)),
      sampleCount: this.samples.length,
      adjustments: this.adjustments,
      lastDirection: this.lastDirection,
    };
  }
}
