/**
 * Single game-state store. Lives in a hot slot (globalThis), so the current run
 * survives Vite HMR and full reloads triggered by edits.
 *
 * The store owns the simulation state, the stepper and the fixed-timestep clock.
 * Systems and renderers never own state; they receive it.
 *
 * The stepper's advance function calls through `advanceRef`, a stable object on
 * the store, so after a hot swap the stepper runs the NEW system without being
 * recreated (its pause mode and history survive too).
 */
import { FIXED_DT } from '../engine/config.ts';
import { defaultSceneState, type SceneEvent, type SceneState } from '../engine/testScene.ts';
import { FixedTimestep, Stepper, type StepperMode } from '../engine/stepper.ts';
import { getOrCreateHotSlot } from './hotState.ts';

export interface JumpInfo {
  scene: string;
  seed: number | null;
  preset: string | null;
  source: 'url' | 'api' | 'bridge';
}

export interface AdvanceRef {
  fn: (state: SceneState) => SceneEvent;
  tuning: () => { speed: number; squareSize: number; hueStepMin: number; hueStepMax: number };
}

export interface GameStore {
  /** Bumped when the store shape changes incompatibly; older stores are recreated. */
  storeVersion: number;
  sceneId: string;
  scene: SceneState;
  stepper: Stepper<SceneEvent>;
  clock: FixedTimestep;
  advanceRef: AdvanceRef;
  lastJump: JumpInfo | null;
  /** Counts reloads/HMR updates observed by the runtime. */
  reloads: number;
  startedAt: number;
  /** Where the state came from on this page load. */
  restoredFrom: 'memory' | 'session' | 'none';
}

export const STORE_VERSION = 1;
export const DEFAULT_SCENE_ID = 'test';

function createStore(): GameStore {
  const advanceRef: AdvanceRef = {
    fn: () => ({ kind: 'tick', tick: 0, walls: [] }),
    tuning: () => ({ speed: 180, squareSize: 48, hueStepMin: 30, hueStepMax: 90 }),
  };
  const store: GameStore = {
    storeVersion: STORE_VERSION,
    sceneId: DEFAULT_SCENE_ID,
    scene: defaultSceneState(),
    stepper: null as unknown as Stepper<SceneEvent>,
    clock: new FixedTimestep(FIXED_DT),
    advanceRef,
    lastJump: null,
    reloads: 0,
    startedAt: Date.now(),
    restoredFrom: 'none',
  };
  store.stepper = new Stepper<SceneEvent>(() => advanceRef.fn(store.scene));
  return store;
}

function isCompatible(previous: unknown): previous is GameStore {
  if (typeof previous !== 'object' || previous === null) return false;
  const p = previous as Partial<GameStore>;
  return p.storeVersion === STORE_VERSION && typeof p.scene === 'object' && p.scene !== null
    && typeof p.stepper?.run === 'function' && typeof p.advanceRef === 'object';
}

export function getGameStore(): GameStore {
  const slot = getOrCreateHotSlot<GameStore>('gameStore', createStore, (previous) => {
    if (!isCompatible(previous)) return createStore();
    previous.restoredFrom = 'memory';
    return previous;
  });
  return slot.get();
}

/** Replaces the simulation state (used by reset, load and jumps). Keeps the stepper instance. */
export function replaceScene(store: GameStore, sceneId: string, state: SceneState): void {
  store.sceneId = sceneId;
  store.scene = state;
  store.stepper.reset();
  store.clock.clear();
}

export function stepperMode(store: GameStore): StepperMode {
  return store.stepper.currentMode;
}
