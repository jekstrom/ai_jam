/**
 * Neutral "hello canvas" test scene: a square that bounces around the stage.
 * It exists only to exercise the starter tooling (RNG, stepper, save/load,
 * viewport, capture). Replace it once the jam starts.
 * DOM-free.
 */
import { CANVAS_H, CANVAS_W } from './config.ts';
import { SeededRng } from './rng.ts';

export const SQUARE_SIZE = 48;

export interface SceneState {
  seed: number;
  rngState: number;
  tick: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  bounces: number;
  hue: number;
}

export type SceneEventKind = 'tick' | 'bounce';

export interface SceneEvent {
  kind: SceneEventKind;
  tick: number;
  /** Walls hit during this event, e.g. "left", "top". */
  walls: string[];
}

export function defaultSceneState(seed = 12345): SceneState {
  const rng = new SeededRng(seed);
  const speed = 180;
  const angle = rng.nextFloat() * Math.PI * 2;
  return {
    seed,
    rngState: rng.state,
    tick: 0,
    x: (CANVAS_W - SQUARE_SIZE) / 2,
    y: (CANVAS_H - SQUARE_SIZE) / 2,
    vx: Math.cos(angle) * speed || speed,
    vy: Math.sin(angle) * speed || speed * 0.7,
    bounces: 0,
    hue: rng.intRange(0, 359),
  };
}

/** Tunable parameters read live on every step, so tuning applies immediately. */
export interface SceneStepParams {
  speed: number;
  squareSize: number;
  hueStepMin: number;
  hueStepMax: number;
}

export const DEFAULT_STEP_PARAMS: SceneStepParams = {
  speed: 180,
  squareSize: SQUARE_SIZE,
  hueStepMin: 30,
  hueStepMax: 90,
};

export class TestScene {
  state: SceneState;

  constructor(state: SceneState = defaultSceneState()) {
    this.state = state;
  }

  /** Advances one fixed step (one simulation event). */
  step(dt: number, params: SceneStepParams = DEFAULT_STEP_PARAMS): SceneEvent {
    const s = this.state;
    s.tick += 1;
    // Keep the velocity direction but use the live tuned speed.
    const current = Math.hypot(s.vx, s.vy);
    if (current > 0 && params.speed >= 0) {
      s.vx = (s.vx / current) * params.speed;
      s.vy = (s.vy / current) * params.speed;
    }
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    const walls: string[] = [];
    const size = params.squareSize;
    const maxX = Math.max(0, CANVAS_W - size);
    const maxY = Math.max(0, CANVAS_H - size);
    if (s.x < 0) { s.x = 0; s.vx = Math.abs(s.vx); walls.push('left'); }
    else if (s.x > maxX) { s.x = maxX; s.vx = -Math.abs(s.vx); walls.push('right'); }
    if (s.y < 0) { s.y = 0; s.vy = Math.abs(s.vy); walls.push('top'); }
    else if (s.y > maxY) { s.y = maxY; s.vy = -Math.abs(s.vy); walls.push('bottom'); }
    if (walls.length > 0) {
      s.bounces += walls.length;
      // Deterministic colour change on bounce, driven by the saved RNG state.
      const rng = new SeededRng(s.rngState);
      rng.state = s.rngState;
      const lo = Math.min(params.hueStepMin, params.hueStepMax);
      const hi = Math.max(params.hueStepMin, params.hueStepMax);
      s.hue = (s.hue + rng.intRange(lo, hi)) % 360;
      s.rngState = rng.state;
    }
    return { kind: walls.length > 0 ? 'bounce' : 'tick', tick: s.tick, walls };
  }
}
