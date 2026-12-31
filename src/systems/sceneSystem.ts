/**
 * Simulation system for the neutral test scene, as a hot-swappable module.
 * Editing this file (or testScene.ts) swaps the logic in place; the run continues.
 */
import type { SceneEvent, SceneState } from '../engine/testScene.ts';
import { TestScene } from '../engine/testScene.ts';
import type { HotSwappable } from '../devloop/hotSwap.ts';

export interface SceneTuning {
  speed: number;
  squareSize: number;
  hueStepMin: number;
  hueStepMax: number;
}

export interface SceneSystem extends HotSwappable {
  readonly id: 'scene';
  /** Advances one fixed step, mutating state. */
  step(state: SceneState, dt: number, tuning: SceneTuning): SceneEvent;
}

export const system: SceneSystem = {
  id: 'scene',
  revision: 1,
  step(state, dt, tuning) {
    return new TestScene(state).step(dt, tuning);
  },
};

// No self-accept here: the update propagates to src/main.ts, which accepts this
// module and swaps the new implementation into its HotSlot.
