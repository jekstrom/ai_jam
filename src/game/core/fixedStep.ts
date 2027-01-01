/**
 * Fixed 60 Hz simulation accumulator with interpolation alpha for 120/144/240 Hz displays.
 * Zero heap allocations in advance().
 */
export const FIXED_SIM_HZ = 60;
export const FIXED_SIM_DT = 1 / FIXED_SIM_HZ;
export const MAX_FRAME_DT = 0.25;
/** Maximum catch-up steps in one rendered frame. Excess whole steps are discarded. */
export const MAX_STEPS_PER_FRAME = 5;

export class FixedStepAccumulator {
  private accumulator = 0;
  private _totalTicks = 0;
  private _alpha = 0;
  private _droppedSeconds = 0;
  readonly fixedDt: number;
  readonly maxFrameDt: number;
  readonly maxStepsPerFrame: number;

  constructor(fixedDt = FIXED_SIM_DT, maxFrameDt = MAX_FRAME_DT, maxStepsPerFrame = MAX_STEPS_PER_FRAME) {
    this.fixedDt = fixedDt > 0 && Number.isFinite(fixedDt) ? fixedDt : FIXED_SIM_DT;
    this.maxFrameDt = maxFrameDt > 0 && Number.isFinite(maxFrameDt) ? maxFrameDt : MAX_FRAME_DT;
    this.maxStepsPerFrame =
      maxStepsPerFrame >= 1 && Number.isFinite(maxStepsPerFrame) ? Math.floor(maxStepsPerFrame) : MAX_STEPS_PER_FRAME;
  }

  get totalTicks(): number {
    return this._totalTicks;
  }

  get alpha(): number {
    return this._alpha;
  }

  /** Wall-clock time discarded to prevent a spiral of death. */
  get droppedSeconds(): number {
    return this._droppedSeconds;
  }

  reset(): void {
    this.accumulator = 0;
    this._totalTicks = 0;
    this._alpha = 0;
    this._droppedSeconds = 0;
  }

  /**
   * Advances the accumulator by frameDtSeconds and invokes onStep(fixedDt)
   * zero or more times. Returns the number of fixed simulation steps executed.
   */
  /** @hotpath */
  advance(frameDtSeconds: number, onStep: (dt: number) => void): number {
    if (!Number.isFinite(frameDtSeconds) || frameDtSeconds <= 0) {
      return 0;
    }
    const clamped = frameDtSeconds > this.maxFrameDt ? this.maxFrameDt : frameDtSeconds;
    this._droppedSeconds += frameDtSeconds - clamped;
    this.accumulator += clamped;

    let steps = 0;
    const dt = this.fixedDt;
    // Absorb floating-point error when many small frame times add up to one fixed step.
    const epsilon = dt * 1e-9;
    while (this.accumulator + epsilon >= dt) {
      if (steps >= this.maxStepsPerFrame) {
        const dropped = Math.floor((this.accumulator + epsilon) / dt);
        this._droppedSeconds += dropped * dt;
        this.accumulator -= dropped * dt;
        if (this.accumulator < 0) this.accumulator = 0;
        break;
      }
      this.accumulator -= dt;
      if (this.accumulator < 0) this.accumulator = 0;
      this._totalTicks += 1;
      steps += 1;
      onStep(dt);
    }
    this._alpha = Math.min(this.accumulator / dt, 1);
    return steps;
  }
}
