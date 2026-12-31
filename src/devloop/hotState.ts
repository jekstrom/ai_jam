/**
 * State that survives Vite hot module replacement and full page reloads of the
 * dev server's module graph.
 *
 * Vite keeps `import.meta.hot.data` for a module across its own HMR updates, but
 * a full reload (or an update that is not accepted) re-evaluates every module.
 * So each persistent slot lives on `globalThis` under a registered symbol, which
 * survives both. Release builds get the same behaviour, which is harmless: the
 * slot is simply created once.
 */

const REGISTRY_KEY = Symbol.for('aijam.devloop.hotState');

type Registry = Map<string, unknown>;

function registry(): Registry {
  const g = globalThis as unknown as Record<symbol, Registry | undefined>;
  let reg = g[REGISTRY_KEY];
  if (!reg) {
    reg = new Map();
    g[REGISTRY_KEY] = reg;
  }
  return reg;
}

export interface HotSlot<T> {
  readonly key: string;
  /** True when the value already existed (i.e. this evaluation is a reload). */
  readonly restored: boolean;
  get(): T;
  set(value: T): void;
  /** Removes the slot so the next getOrCreateHotSlot starts fresh. */
  clear(): void;
}

/**
 * Returns the persistent slot `key`, creating it with `create()` on first use.
 * `migrate` runs on restored values so a changed state shape can be upgraded
 * instead of crashing the reloaded code.
 */
export function getOrCreateHotSlot<T>(
  key: string,
  create: () => T,
  migrate?: (previous: unknown) => T,
): HotSlot<T> {
  const reg = registry();
  const restored = reg.has(key);
  if (!restored) reg.set(key, create());
  else if (migrate) reg.set(key, migrate(reg.get(key)));
  return {
    key,
    restored,
    get: () => reg.get(key) as T,
    set: (value: T) => void reg.set(key, value),
    clear: () => void reg.delete(key),
  };
}

export function hasHotSlot(key: string): boolean {
  return registry().has(key);
}

/** Test helper: forgets every slot. */
export function resetHotSlots(): void {
  registry().clear();
}
