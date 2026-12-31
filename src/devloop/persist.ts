/**
 * sessionStorage mirror of the game store, so the run also survives a full page
 * reload triggered by Vite (editing a module that no boundary accepts) or by the
 * dev server restarting. Dev only; keyed per tab.
 *
 * Only plain data is mirrored: scene state, scene id, stepper mode and counters,
 * last jump. Tunables are mirrored too, so unsaved tuning survives a reload.
 */
import type { SceneState } from '../engine/testScene.ts';
import type { StepperMode } from '../engine/stepper.ts';
import type { JumpInfo } from './store.ts';
import type { TunableValue } from '../tuning/registry.ts';

const KEY = 'aijam.devloop.mirror.v1';

export interface StoreMirror {
  version: 1;
  savedAt: number;
  sceneId: string;
  scene: SceneState;
  stepperMode: StepperMode;
  eventsApplied: number;
  lastJump: JumpInfo | null;
  reloads: number;
  tunables: Record<string, TunableValue>;
}

export function saveMirror(mirror: StoreMirror): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(mirror));
  } catch {
    // Storage may be unavailable (private mode, blocked); HMR still preserves state in memory.
  }
}

export function loadMirror(maxAgeMs = 10 * 60 * 1000): StoreMirror | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const m = JSON.parse(raw) as StoreMirror;
    if (m.version !== 1 || typeof m.scene !== 'object' || m.scene === null) return null;
    if (Date.now() - m.savedAt > maxAgeMs) return null;
    return m;
  } catch {
    return null;
  }
}

export function clearMirror(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
}
