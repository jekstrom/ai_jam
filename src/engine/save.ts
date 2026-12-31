/**
 * Versioned save/load to a key-value store (localStorage in the browser).
 * Missing fields are filled from defaults, so saves from older builds keep
 * loading after new fields are added. Adapted from an earlier prototype by
 * James Ekstrom (see REUSE.md), generalized and stripped of game content.
 *
 * No DOM: the storage is injected, which also makes it testable.
 */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SaveEnvelope<T> {
  version: number;
  savedAt: string;
  data: T;
}

export interface SaveSlotOptions<T> {
  key: string;
  version: number;
  defaults: () => T;
  /** Optional migration from an older stored version to the current shape. */
  migrate?: (data: unknown, fromVersion: number) => unknown;
  storage?: KeyValueStore | null;
}

export type PlainObject = Record<string, unknown>;

export function isPlainObject(value: unknown): value is PlainObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Deep-fills `loaded` with values from `defaults`.
 * - Objects merge recursively.
 * - A missing value, or one whose type differs from the default, uses the default.
 * - Arrays are taken as-is when the loaded value is an array.
 * - Keys not present in defaults are kept.
 */
export function withDefaults<T>(defaults: T, loaded: unknown): T {
  if (loaded === undefined || loaded === null) return clone(defaults);
  if (isPlainObject(defaults)) {
    if (!isPlainObject(loaded)) return clone(defaults);
    const out: PlainObject = {};
    for (const [k, dv] of Object.entries(defaults)) {
      out[k] = k in loaded ? withDefaults(dv, loaded[k]) : clone(dv);
    }
    for (const [k, lv] of Object.entries(loaded)) {
      if (!(k in defaults)) out[k] = lv;
    }
    return out as T;
  }
  if (Array.isArray(defaults)) {
    return (Array.isArray(loaded) ? loaded : clone(defaults)) as T;
  }
  if (typeof defaults === 'number') {
    return (typeof loaded === 'number' && Number.isFinite(loaded) ? loaded : defaults) as T;
  }
  if (defaults === null || defaults === undefined) return loaded as T;
  return (typeof loaded === typeof defaults ? loaded : defaults) as T;
}

function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function browserStorage(): KeyValueStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export class SaveSlot<T> {
  readonly key: string;
  readonly version: number;
  private readonly defaults: () => T;
  private readonly migrate?: (data: unknown, fromVersion: number) => unknown;
  private readonly storage: KeyValueStore | null;

  constructor(options: SaveSlotOptions<T>) {
    this.key = options.key;
    this.version = options.version;
    this.defaults = options.defaults;
    this.migrate = options.migrate;
    this.storage = options.storage === undefined ? browserStorage() : options.storage;
  }

  save(data: T): boolean {
    if (!this.storage) return false;
    const envelope: SaveEnvelope<T> = { version: this.version, savedAt: new Date().toISOString(), data };
    try {
      this.storage.setItem(this.key, JSON.stringify(envelope));
      return true;
    } catch {
      return false; // quota exceeded or storage blocked
    }
  }

  /** Returns the saved data with defaults applied, or null if there is no usable save. */
  load(): T | null {
    if (!this.storage) return null;
    let raw: string | null;
    try {
      raw = this.storage.getItem(this.key);
    } catch {
      return null;
    }
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!isPlainObject(parsed)) return null;
      // Older unversioned payloads are treated as version 0 with the payload as data.
      const hasEnvelope = typeof parsed.version === 'number' && 'data' in parsed;
      const fromVersion = hasEnvelope ? (parsed.version as number) : 0;
      if (fromVersion > this.version) return null; // saved by a newer build
      let data: unknown = hasEnvelope ? parsed.data : parsed;
      if (fromVersion < this.version && this.migrate) data = this.migrate(data, fromVersion);
      return withDefaults(this.defaults(), data);
    } catch {
      return null;
    }
  }

  clear(): void {
    try {
      this.storage?.removeItem(this.key);
    } catch {
      // ignore
    }
  }
}

/** In-memory store for tests and environments without localStorage. */
export class MemoryStore implements KeyValueStore {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}
