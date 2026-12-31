/**
 * Typed scene flow & state machine with deterministic fade transitions.
 * Enforces declared transitions across the required game loop:
 * boot -> title -> game -> pause -> ending/credits -> title.
 *
 * DOM-free and fully inspectable / drivable via the dev bridge.
 */
import { z } from 'zod';

export const FlowSceneIdSchema = z.enum([
  'boot',
  'title',
  'game',
  'pause',
  'ending',
  'credits',
]);

export type FlowSceneId = z.infer<typeof FlowSceneIdSchema>;

export const FadePhaseSchema = z.enum(['idle', 'fade-out', 'fade-in']);
export type FadePhase = z.infer<typeof FadePhaseSchema>;

export const TransitionConfigSchema = z.strictObject({
  durationSeconds: z.number().min(0).max(5).finite().default(0.25),
  instant: z.boolean().default(false),
});

export type TransitionConfig = z.infer<typeof TransitionConfigSchema>;

export const FlowSnapshotSchema = z.strictObject({
  current: FlowSceneIdSchema,
  previous: FlowSceneIdSchema.nullable(),
  pending: FlowSceneIdSchema.nullable(),
  fadePhase: FadePhaseSchema,
  fadeAlpha: z.number().min(0).max(1),
  allowedTransitions: z.array(FlowSceneIdSchema),
  transitionCount: z.number().int().min(0),
});

export type FlowSnapshot = z.infer<typeof FlowSnapshotSchema>;

export const DEFAULT_FLOW_TRANSITIONS: Readonly<Record<FlowSceneId, readonly FlowSceneId[]>> = {
  boot: ['title', 'game'],
  title: ['game', 'credits'],
  game: ['pause', 'ending', 'title'],
  pause: ['game', 'title', 'ending'],
  ending: ['credits', 'title', 'game'],
  credits: ['title'],
};

export interface StateMachineTransition<S extends string> {
  from: S;
  to: S;
}

/**
 * Generic finite state machine that only permits declared edges.
 */
export class StateMachine<S extends string> {
  private currentState: S;
  private previousState: S | null = null;
  private readonly transitions: Readonly<Record<S, readonly S[]>>;
  private readonly listeners = new Set<(event: StateMachineTransition<S>) => void>();

  constructor(initial: S, transitions: Readonly<Record<S, readonly S[]>>) {
    this.currentState = initial;
    this.transitions = transitions;
  }

  get state(): S {
    return this.currentState;
  }

  get previous(): S | null {
    return this.previousState;
  }

  allowed(): readonly S[] {
    return this.transitions[this.currentState] ?? [];
  }

  canTransition(to: S): boolean {
    return this.allowed().includes(to);
  }

  transition(to: S): { ok: true; from: S; to: S } | { ok: false; reason: string } {
    if (!this.canTransition(to)) {
      return {
        ok: false,
        reason: `Transition "${this.currentState}" -> "${to}" is not allowed. Allowed: ${this.allowed().join(', ') || '(none)'}`,
      };
    }
    const from = this.currentState;
    this.previousState = from;
    this.currentState = to;
    for (const listener of this.listeners) listener({ from, to });
    return { ok: true, from, to };
  }

  subscribe(listener: (event: StateMachineTransition<S>) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
}

export type FlowListener = (snapshot: FlowSnapshot) => void;

export class SceneFlow {
  private readonly machine: StateMachine<FlowSceneId>;
  private pendingTarget: FlowSceneId | null = null;
  private fadePhase: FadePhase = 'idle';
  private fadeAlpha = 0;
  private fadeDuration = 0.25;
  private transitionCount = 0;
  private readonly listeners = new Set<FlowListener>();
  private readonly getReducedMotion: () => boolean;

  constructor(options?: {
    initial?: FlowSceneId;
    transitions?: Readonly<Record<FlowSceneId, readonly FlowSceneId[]>>;
    defaultFadeSeconds?: number;
    getReducedMotion?: () => boolean;
  }) {
    this.machine = new StateMachine<FlowSceneId>(
      options?.initial ?? 'boot',
      options?.transitions ?? DEFAULT_FLOW_TRANSITIONS,
    );
    this.fadeDuration = Math.max(0, options?.defaultFadeSeconds ?? 0.25);
    this.getReducedMotion = options?.getReducedMotion ?? (() => false);
  }

  get current(): FlowSceneId {
    return this.machine.state;
  }

  get phase(): FadePhase {
    return this.fadePhase;
  }

  get alpha(): number {
    return this.fadeAlpha;
  }

  canTransition(to: FlowSceneId): boolean {
    const effectiveFrom = this.pendingTarget ?? this.machine.state;
    if (this.pendingTarget) {
      return (DEFAULT_FLOW_TRANSITIONS[effectiveFrom] ?? []).includes(to);
    }
    return this.machine.canTransition(to);
  }

  /**
   * Requests a transition to `to`. Validates against declared transitions.
   * When `instant` is true, `durationSeconds` is 0, or reducedMotion is active,
   * the transition completes synchronously with no fade.
   */
  transition(
    to: FlowSceneId,
    config?: Partial<TransitionConfig>,
  ): { ok: true; snapshot: FlowSnapshot } | { ok: false; reason: string } {
    const parsedTarget = FlowSceneIdSchema.safeParse(to);
    if (!parsedTarget.success) {
      return { ok: false, reason: parsedTarget.error.message };
    }
    const cfg = TransitionConfigSchema.parse({
      durationSeconds: config?.durationSeconds ?? this.fadeDuration,
      instant: config?.instant ?? false,
    });

    // If mid-fade, finalize the pending swap first so transitions remain strictly declared.
    if (this.pendingTarget !== null) {
      this.machine.transition(this.pendingTarget);
      this.pendingTarget = null;
      this.fadePhase = 'idle';
      this.fadeAlpha = 0;
    }

    if (!this.machine.canTransition(parsedTarget.data)) {
      return {
        ok: false,
        reason: `Transition "${this.machine.state}" -> "${parsedTarget.data}" is not allowed. Allowed: ${this.machine.allowed().join(', ')}`,
      };
    }

    const effectiveDuration = cfg.instant || this.getReducedMotion() ? 0 : cfg.durationSeconds;
    if (effectiveDuration <= 0) {
      this.machine.transition(parsedTarget.data);
      this.fadePhase = 'idle';
      this.fadeAlpha = 0;
      this.transitionCount += 1;
      const snap = this.snapshot();
      this.emit(snap);
      return { ok: true, snapshot: snap };
    }

    this.pendingTarget = parsedTarget.data;
    this.fadeDuration = effectiveDuration;
    this.fadePhase = 'fade-out';
    this.fadeAlpha = 0;
    const snap = this.snapshot();
    this.emit(snap);
    return { ok: true, snapshot: snap };
  }

  /**
   * Advances active fade transition by `dt` seconds.
   * Deterministic: alpha stays in [0, 1] and always reaches idle.
   */
  update(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0 || this.fadePhase === 'idle') return;
    const halfDuration = Math.max(1e-6, this.fadeDuration * 0.5);
    let remaining = dt;

    if (this.fadePhase === 'fade-out') {
      const step = remaining / halfDuration;
      const next = this.fadeAlpha + step;
      if (next >= 1) {
        const overflow = (next - 1) * halfDuration;
        this.fadeAlpha = 1;
        if (this.pendingTarget !== null) {
          this.machine.transition(this.pendingTarget);
          this.pendingTarget = null;
          this.transitionCount += 1;
        }
        this.fadePhase = 'fade-in';
        remaining = overflow;
        this.emit(this.snapshot());
      } else {
        this.fadeAlpha = Math.min(1, Math.max(0, next));
        return;
      }
    }

    if (this.fadePhase === 'fade-in' && remaining > 0) {
      const step = remaining / halfDuration;
      const next = this.fadeAlpha - step;
      if (next <= 0) {
        this.fadeAlpha = 0;
        this.fadePhase = 'idle';
        this.emit(this.snapshot());
      } else {
        this.fadeAlpha = Math.min(1, Math.max(0, next));
      }
    }
  }

  snapshot(): FlowSnapshot {
    return {
      current: this.machine.state,
      previous: this.machine.previous,
      pending: this.pendingTarget,
      fadePhase: this.fadePhase,
      fadeAlpha: this.fadeAlpha,
      allowedTransitions: [...this.machine.allowed()],
      transitionCount: this.transitionCount,
    };
  }

  subscribe(listener: FlowListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(snap: FlowSnapshot): void {
    for (const listener of this.listeners) listener(snap);
  }
}
