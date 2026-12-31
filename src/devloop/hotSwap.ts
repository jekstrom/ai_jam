/**
 * Typed contract for hot-swappable systems and renderers.
 *
 * A swappable module exports one implementation object with a stable `id`.
 * The runtime holds it in a HotSlot and calls through the slot every frame, so
 * replacing the implementation never touches game state.
 *
 * Pattern for a swappable module (see src/systems/sceneSystem.ts):
 *
 *   export const system: SceneSystem = { id: 'scene', ... };
 *   hotAcceptSelf(import.meta.hot);          // re-evaluate in place, no full reload
 *
 * and in the runtime (src/main.ts):
 *
 *   hotAcceptSwap(import.meta.hot, './systems/sceneSystem.ts', (mod) => slot.swap(mod.system));
 */

export interface HotSwappable {
  /** Stable identity. A swap is refused if the id changes. */
  readonly id: string;
  /** Bumped by authors when the implementation's contract changes; informational. */
  readonly revision?: number;
}

export interface SwapRecord {
  id: string;
  at: number;
  count: number;
}

export class HotSlot<T extends HotSwappable> {
  readonly name: string;
  private impl: T;
  private swaps = 0;
  private lastSwapAt: number | null = null;
  private readonly listeners = new Set<(next: T, previous: T) => void>();

  constructor(name: string, impl: T) {
    this.name = name;
    this.impl = impl;
  }

  get current(): T {
    return this.impl;
  }

  get swapCount(): number {
    return this.swaps;
  }

  get lastSwap(): number | null {
    return this.lastSwapAt;
  }

  /**
   * Replaces the implementation. State is untouched. Throws if the new
   * implementation is missing or has a different id, leaving the old one active.
   */
  swap(next: T | undefined | null, now: number = Date.now()): T {
    if (!next || typeof next !== 'object' || typeof next.id !== 'string') {
      throw new Error(`Hot swap of "${this.name}" refused: module has no implementation with an id`);
    }
    if (next.id !== this.impl.id) {
      throw new Error(`Hot swap of "${this.name}" refused: id changed from "${this.impl.id}" to "${next.id}"`);
    }
    const previous = this.impl;
    this.impl = next;
    this.swaps += 1;
    this.lastSwapAt = now;
    for (const l of this.listeners) l(next, previous);
    return previous;
  }

  onSwap(listener: (next: T, previous: T) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  record(): SwapRecord {
    return { id: this.impl.id, at: this.lastSwapAt ?? 0, count: this.swaps };
  }
}

// NOTE: Vite finds HMR boundaries by scanning source text for literal
// `import.meta.hot.accept(...)` calls. Calls hidden inside helper functions are
// NOT detected, so write them literally in the module (see src/main.ts and
// src/systems/*.ts):
//
//   // swappable module
//   if (import.meta.hot) import.meta.hot.accept();
//
//   // runtime that owns the slot
//   if (import.meta.hot) {
//     import.meta.hot.accept('./systems/sceneSystem.ts', (mod) => {
//       slot.swap((mod as typeof SceneSystemModule | undefined)?.system!);
//     });
//   }
