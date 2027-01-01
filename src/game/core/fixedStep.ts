/**
 * Fixed 60 Hz simulation accumulator with interpolation alpha for 120/144/240 Hz displays.
 * Zero heap allocations in advance().
 */
export const FIXED_SIM_HZ = 60;
export const FIXED_SIM_DT = 1 / FIXED_SIM_HZ;
export const MAX_FRAME_DT = 0.25;

export class FixedStepAccumulator {
  private accumulator = 0;
  private _totalTicks = 0;
  private _alpha = 0;
  readonly fixedDt: number;
  readonly maxFrameDt: number;

  constructor(fixedDt = FIXED_SIM_DT, maxFrameDt = MAX_FRAME_DT) {
    this.fixedDt = fixedDt > 0 && Number.isFinite(fixedDt) ? fixedDt : FIXED_SIM_DT;
    this.maxFrameDt = maxFrameDt > 0 && Number.isFinite(maxFrameDt) ? maxFrameDt : MAX_FRAME_DT;
  }

  get totalTicks(): number {
    return this._totalTicks;
  }

  get alpha(): number {
    return this._alpha;
  }

  reset(): void {
    this.accumulator = 0;
    this._totalTicks = 0;
    this._alpha = 0;
  }

  /**
   * Advances the accumulator by frameDtSeconds and invokes onStep(fixedDt)
   * zero or more times. Returns the number of fixed simulation steps executed.
   */
  advance(frameDtSeconds: number, onStep: (dt: number) => void): number {
    if (!Number.isFinite(frameDtSeconds) || frameDtSeconds <= 0) {
      return 0;
    }
    const clamped = frameDtSeconds > this.maxFrameDt ? this.maxFrameDt : frameDtSeconds;
    this.accumulator += clamped;

    let steps = 0;
    const dt = this.fixedDt;
    while (this.accumulator >= dt) {
      this.accumulator -= dt;
      this._totalTicks += 1;
      steps += 1;
      onStep(dt);
    }
    this._alpha = this.accumulator / dt;
    return steps;
  }
}
