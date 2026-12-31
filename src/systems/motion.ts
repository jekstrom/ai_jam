/**
 * Tweens & easing functions, timers, and deterministic sequences.
 * DOM-free and driven purely by update(dt).
 */
import { z } from 'zod';

export const EasingNameSchema = z.enum([
  'linear',
  'quadIn',
  'quadOut',
  'quadInOut',
  'cubicIn',
  'cubicOut',
  'cubicInOut',
  'sineIn',
  'sineOut',
  'sineInOut',
  'backOut',
  'bounceOut',
]);

export type EasingName = z.infer<typeof EasingNameSchema>;

export type EasingFn = (t: number) => number;

function clamp01(t: number): number {
  if (!Number.isFinite(t)) return 0;
  return t <= 0 ? 0 : t >= 1 ? 1 : t;
}

export const EASINGS: Readonly<Record<EasingName, EasingFn>> = {
  linear: (t) => clamp01(t),
  quadIn: (t) => { const x = clamp01(t); return x * x; },
  quadOut: (t) => { const x = clamp01(t); return 1 - (1 - x) * (1 - x); },
  quadInOut: (t) => { const x = clamp01(t); return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2; },
  cubicIn: (t) => { const x = clamp01(t); return x * x * x; },
  cubicOut: (t) => { const x = clamp01(t); return 1 - Math.pow(1 - x, 3); },
  cubicInOut: (t) => { const x = clamp01(t); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; },
  sineIn: (t) => { const x = clamp01(t); return x === 1 ? 1 : 1 - Math.cos((x * Math.PI) / 2); },
  sineOut: (t) => { const x = clamp01(t); return x === 1 ? 1 : Math.sin((x * Math.PI) / 2); },
  sineInOut: (t) => { const x = clamp01(t); if (x === 0) return 0; if (x === 1) return 1; return -(Math.cos(Math.PI * x) - 1) / 2; },
  backOut: (t) => {
    const x = clamp01(t);
    if (x === 0) return 0;
    if (x === 1) return 1;
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  },
  bounceOut: (t) => {
    const x = clamp01(t);
    if (x === 0) return 0;
    if (x === 1) return 1;
    const n1 = 7.5625;
    const d1 = 2.75;
    if (x < 1 / d1) return n1 * x * x;
    if (x < 2 / d1) { const y = x - 1.5 / d1; return n1 * y * y + 0.75; }
    if (x < 2.5 / d1) { const y = x - 2.25 / d1; return n1 * y * y + 0.9375; }
    const y = x - 2.625 / d1;
    return n1 * y * y + 0.984375;
  },
};

export const TweenConfigSchema = z.strictObject({
  from: z.number().finite(),
  to: z.number().finite(),
  duration: z.number().min(0).finite(),
  delay: z.number().min(0).finite().default(0),
  easing: EasingNameSchema.default('cubicOut'),
  yoyo: z.boolean().default(false),
  repeat: z.number().int().min(0).default(0),
});

export type TweenConfig = z.infer<typeof TweenConfigSchema>;

export interface TweenHandle {
  readonly id: number;
  cancel(): void;
  readonly done: boolean;
  readonly value: number;
}

interface ActiveTween {
  id: number;
  from: number;
  to: number;
  duration: number;
  delay: number;
  easing: EasingFn;
  yoyo: boolean;
  repeatsLeft: number;
  elapsed: number;
  value: number;
  done: boolean;
  onUpdate?: (value: number) => void;
  onComplete?: (finalValue: number) => void;
}

export class TweenManager {
  private nextId = 1;
  private readonly tweens: ActiveTween[] = [];

  add(
    config: z.input<typeof TweenConfigSchema>,
    callbacks?: { onUpdate?: (value: number) => void; onComplete?: (finalValue: number) => void },
  ): TweenHandle {
    const parsed = TweenConfigSchema.parse(config);
    const item: ActiveTween = {
      id: this.nextId++,
      from: parsed.from,
      to: parsed.to,
      duration: parsed.duration,
      delay: parsed.delay,
      easing: EASINGS[parsed.easing],
      yoyo: parsed.yoyo,
      repeatsLeft: parsed.repeat,
      elapsed: 0,
      value: parsed.from,
      done: false,
      onUpdate: callbacks?.onUpdate,
      onComplete: callbacks?.onComplete,
    };

    if (item.duration === 0 && item.delay === 0 && item.repeatsLeft === 0) {
      item.value = item.to;
      item.done = true;
      item.onUpdate?.(item.value);
      item.onComplete?.(item.value);
    } else {
      this.tweens.push(item);
    }

    return {
      id: item.id,
      cancel: () => { item.done = true; },
      get done() { return item.done; },
      get value() { return item.value; },
    };
  }

  get activeCount(): number {
    return this.tweens.length;
  }

  clear(): void {
    this.tweens.length = 0;
  }

  update(dt: number, options?: { reducedMotion?: boolean }): void {
    if (!Number.isFinite(dt) || dt < 0) return;
    const snap = options?.reducedMotion === true;

    for (let i = this.tweens.length - 1; i >= 0; i--) {
      const tw = this.tweens[i];
      if (tw.done) {
        this.tweens.splice(i, 1);
        continue;
      }

      if (snap) {
        tw.value = tw.yoyo && tw.repeatsLeft % 2 === 1 ? tw.from : tw.to;
        tw.done = true;
        tw.onUpdate?.(tw.value);
        tw.onComplete?.(tw.value);
        this.tweens.splice(i, 1);
        continue;
      }

      let remaining = dt;
      if (tw.delay > 0) {
        const used = Math.min(tw.delay, remaining);
        tw.delay -= used;
        remaining -= used;
        if (tw.delay > 0) continue;
      }

      tw.elapsed += remaining;
      if (tw.duration <= 0 || tw.elapsed >= tw.duration) {
        if (tw.repeatsLeft > 0) {
          const overflow = tw.duration > 0 ? tw.elapsed - tw.duration : 0;
          tw.repeatsLeft -= 1;
          if (tw.yoyo) {
            const tmp = tw.from;
            tw.from = tw.to;
            tw.to = tmp;
          }
          tw.elapsed = tw.duration > 0 ? Math.min(overflow, tw.duration) : 0;
          const t = tw.duration > 0 ? clamp01(tw.elapsed / tw.duration) : 1;
          tw.value = tw.from + (tw.to - tw.from) * tw.easing(t);
          tw.onUpdate?.(tw.value);
        } else {
          // Guarantee exact end value on completion.
          tw.value = tw.to;
          tw.done = true;
          tw.onUpdate?.(tw.value);
          tw.onComplete?.(tw.value);
          this.tweens.splice(i, 1);
        }
      } else {
        const t = clamp01(tw.elapsed / tw.duration);
        tw.value = tw.from + (tw.to - tw.from) * tw.easing(t);
        tw.onUpdate?.(tw.value);
      }
    }
  }
}

export const TimerConfigSchema = z.strictObject({
  duration: z.number().min(0).finite(),
  repeat: z.boolean().default(false),
});

export type TimerConfig = z.infer<typeof TimerConfigSchema>;

export interface TimerHandle {
  readonly id: number;
  cancel(): void;
  readonly done: boolean;
}

interface ActiveTimer {
  id: number;
  duration: number;
  elapsed: number;
  repeat: boolean;
  done: boolean;
  callback: () => void;
}

export class TimerManager {
  private nextId = 1;
  private readonly timers: ActiveTimer[] = [];

  after(duration: number, callback: () => void): TimerHandle {
    return this.add({ duration, repeat: false }, callback);
  }

  every(duration: number, callback: () => void): TimerHandle {
    return this.add({ duration: Math.max(1e-6, duration), repeat: true }, callback);
  }

  add(config: z.input<typeof TimerConfigSchema>, callback: () => void): TimerHandle {
    const parsed = TimerConfigSchema.parse(config);
    const timer: ActiveTimer = {
      id: this.nextId++,
      duration: parsed.duration,
      elapsed: 0,
      repeat: parsed.repeat,
      done: false,
      callback,
    };
    this.timers.push(timer);
    return {
      id: timer.id,
      cancel: () => { timer.done = true; },
      get done() { return timer.done; },
    };
  }

  get activeCount(): number {
    return this.timers.length;
  }

  clear(): void {
    this.timers.length = 0;
  }

  update(dt: number): void {
    if (!Number.isFinite(dt) || dt < 0) return;
    for (let i = this.timers.length - 1; i >= 0; i--) {
      const t = this.timers[i];
      if (t.done) {
        this.timers.splice(i, 1);
        continue;
      }
      t.elapsed += dt;
      if (t.duration === 0) {
        t.done = true;
        t.callback();
        this.timers.splice(i, 1);
        continue;
      }
      if (t.repeat) {
        let guard = 0;
        while (t.elapsed >= t.duration && !t.done && guard++ < 1000) {
          t.elapsed -= t.duration;
          t.callback();
        }
        if (t.done) this.timers.splice(i, 1);
      } else if (t.elapsed >= t.duration) {
        t.done = true;
        t.callback();
        this.timers.splice(i, 1);
      }
    }
  }
}

export type SequenceStep =
  | { kind: 'wait'; duration: number }
  | { kind: 'call'; fn: () => void };

export class SequenceRunner {
  private readonly steps: SequenceStep[];
  private index = 0;
  private waitElapsed = 0;
  private finished = false;

  constructor(steps: readonly SequenceStep[]) {
    this.steps = [...steps];
    if (this.steps.length === 0) this.finished = true;
  }

  get done(): boolean {
    return this.finished;
  }

  update(dt: number): void {
    if (this.finished || !Number.isFinite(dt) || dt < 0) return;
    let remaining = dt;
    while (!this.finished && this.index < this.steps.length) {
      const step = this.steps[this.index];
      if (step.kind === 'call') {
        this.index += 1;
        step.fn();
      } else {
        const needed = Math.max(0, step.duration - this.waitElapsed);
        if (remaining >= needed) {
          remaining -= needed;
          this.waitElapsed = 0;
          this.index += 1;
        } else {
          this.waitElapsed += remaining;
          return;
        }
      }
    }
    if (this.index >= this.steps.length) {
      this.finished = true;
    }
  }
}
