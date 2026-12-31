/**
 * Browser DOM & Gamepad API adapter for src/systems/input.ts.
 */
import type { GamepadLike, InputManager } from '../systems/input.ts';

export function attachBrowserInput(manager: InputManager, target: Window = window): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;
    manager.setKey(e.code, true);
  };
  const onKeyUp = (e: KeyboardEvent) => manager.setKey(e.code, false);
  const onMouseDown = (e: MouseEvent) => manager.setMouseButton(e.button, true);
  const onMouseUp = (e: MouseEvent) => manager.setMouseButton(e.button, false);
  const onBlur = () => manager.clearDevices();

  target.addEventListener('keydown', onKeyDown);
  target.addEventListener('keyup', onKeyUp);
  target.addEventListener('mousedown', onMouseDown);
  target.addEventListener('mouseup', onMouseUp);
  target.addEventListener('blur', onBlur);

  return () => {
    target.removeEventListener('keydown', onKeyDown);
    target.removeEventListener('keyup', onKeyUp);
    target.removeEventListener('mousedown', onMouseDown);
    target.removeEventListener('mouseup', onMouseUp);
    target.removeEventListener('blur', onBlur);
  };
}

export function pollBrowserGamepads(): readonly (GamepadLike | null)[] {
  try {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return [];
    return Array.from(navigator.getGamepads());
  } catch {
    return [];
  }
}
