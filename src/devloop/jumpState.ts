/**
 * Applies a resolved debug jump to the neutral test scene's state.
 * Kept apart from jumps.ts so the Vite config's import graph stays free of game modules.
 */
import { CANVAS_H, CANVAS_W } from '../engine/config.ts';
import { defaultSceneState, SQUARE_SIZE, type SceneState } from '../engine/testScene.ts';
import type { ResolvedJump } from './jumps.ts';

/** Builds the starting state for a resolved jump. */
export function stateForJump(jump: ResolvedJump, fallbackSeed?: number): SceneState {
  const seed = jump.seed ?? fallbackSeed ?? 12345;
  const state = defaultSceneState(seed);
  switch (jump.preset ?? 'default') {
    case 'default':
    case 'center':
      break;
    case 'topLeft':
      state.x = 0;
      state.y = 0;
      state.vx = Math.abs(state.vx);
      state.vy = Math.abs(state.vy);
      break;
    case 'bottomRight':
      state.x = CANVAS_W - SQUARE_SIZE;
      state.y = CANVAS_H - SQUARE_SIZE;
      state.vx = -Math.abs(state.vx);
      state.vy = -Math.abs(state.vy);
      break;
  }
  return state;
}
