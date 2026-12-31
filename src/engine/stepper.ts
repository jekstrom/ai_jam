/**
 * Game-agnostic step-by-step debugger for a fixed-step simulation.
 *
 * The idea comes from the step-by-step mode of an earlier prototype by James
 * Ekstrom (see REUSE.md), rewritten so it knows nothing about any game:
 * the simulation is a function that advances one event and returns it.
 *
 * - running: events advance normally (driven by the frame loop)
 * - paused:  nothing advances until step() or resume()
 * - step():  applies exactly one simulation event, then stays paused
 *
 * Pure control logic, no DOM. Stepper state is never part of a save.
 */
export type StepperMode = 'running' | 'paused';

export interface StepRecord<E> {
  /** 1-based count of events applied since creation/reset. */
  index: number;
  event: E;
}

export class Stepper<E> {
  private mode: StepperMode = 'running';
  private applied = 0;
  private lastRecord: StepRecord<E> | null = null;
  private readonly log: StepRecord<E>[] = [];
  private readonly historyLimit: number;
  private readonly advance: () => E;

  constructor(advance: () => E, historyLimit = 50) {
    this.advance = advance;
    this.historyLimit = Math.max(1, historyLimit);
  }

  get isPaused(): boolean {
    return this.mode === 'paused';
  }

  get currentMode(): StepperMode {
    return this.mode;
  }

  get eventsApplied(): number {
    return this.applied;
  }

  get last(): StepRecord<E> | null {
    return this.lastRecord;
  }

  get history(): readonly StepRecord<E>[] {
    return this.log;
  }

  pause(): void {
    this.mode = 'paused';
  }

  resume(): void {
    this.mode = 'running';
  }

  togglePause(): void {
    this.mode = this.mode === 'paused' ? 'running' : 'paused';
  }

  /** Applies exactly one simulation event and leaves the stepper paused. */
  step(): StepRecord<E> {
    this.mode = 'paused';
    return this.applyOne();
  }

  /**
   * Applies up to `count` events if running, and returns how many ran.
   * While paused nothing runs (use step()).
   */
  run(count: number): number {
    if (this.mode === 'paused') return 0;
    let n = 0;
    for (; n < count; n++) this.applyOne();
    return n;
  }

  reset(): void {
    this.applied = 0;
    this.lastRecord = null;
    this.log.length = 0;
  }

  private applyOne(): StepRecord<E> {
    const event = this.advance();
    this.applied += 1;
    const record = { index: this.applied, event };
    this.lastRecord = record;
    this.log.push(record);
    if (this.log.length > this.historyLimit) this.log.shift();
    return record;
  }
}

/**
 * Fixed-timestep accumulator. Converts variable frame times into a whole
 * number of simulation events, capped so a long stall cannot cause a spiral.
 */
export class FixedTimestep {
  private accumulator = 0;
  readonly dt: number;
  readonly maxStepsPerFrame: number;

  constructor(dt: number, maxStepsPerFrame = 8) {
    this.dt = dt;
    this.maxStepsPerFrame = maxStepsPerFrame;
  }

  /** Adds elapsed seconds and returns how many fixed steps are due. */
  add(elapsedSeconds: number): number {
    if (!Number.isFinite(elapsedSeconds) || elapsedSeconds <= 0) return 0;
    this.accumulator += Math.min(elapsedSeconds, this.dt * this.maxStepsPerFrame);
    let steps = Math.floor(this.accumulator / this.dt + 1e-9);
    if (steps > this.maxStepsPerFrame) steps = this.maxStepsPerFrame;
    this.accumulator -= steps * this.dt;
    if (this.accumulator < 0) this.accumulator = 0;
    return steps;
  }

  clear(): void {
    this.accumulator = 0;
  }
}
