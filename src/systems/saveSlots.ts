/**
 * Multi-slot versioned save system built on top of src/engine/save.ts.
 * Provides Zod-validated slot envelopes, typed sequential migrations,
 * slot metadata indexing, copy/delete, and JSON export/import.
 *
 * DOM-free: accepts an injected KeyValueStore (defaults to localStorage).
 */
import { z } from 'zod';
import { isPlainObject, type KeyValueStore } from '../engine/save.ts';

export const SaveSlotIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9_-]+$/, 'Slot ID must be alphanumeric, dash, or underscore');

export type SaveSlotId = z.infer<typeof SaveSlotIdSchema>;

export const SaveSlotMetaSchema = z.strictObject({
  slotId: SaveSlotIdSchema,
  version: z.number().int().min(1),
  savedAt: z.string().min(1),
  label: z.string().max(120).default(''),
  playtimeSeconds: z.number().min(0).finite().default(0),
});

export type SaveSlotMeta = z.infer<typeof SaveSlotMetaSchema>;

export const SaveSlotEnvelopeSchema = z.strictObject({
  meta: SaveSlotMetaSchema,
  data: z.unknown(),
});

export type SaveSlotEnvelope = z.infer<typeof SaveSlotEnvelopeSchema>;

export const SaveSlotIndexSchema = z.strictObject({
  schemaVersion: z.literal(1),
  slots: z.record(SaveSlotIdSchema, SaveSlotMetaSchema),
});

export type SaveSlotIndex = z.infer<typeof SaveSlotIndexSchema>;

export type MigrationFn = (data: unknown) => unknown;

export interface SaveSlotManagerOptions<T> {
  namespace: string;
  currentVersion: number;
  schema: z.ZodType<T>;
  /** Sequential migrations keyed by source version: migrations[v] transforms v -> v + 1. */
  migrations?: Readonly<Record<number, MigrationFn>>;
  storage?: KeyValueStore | null;
  now?: () => Date;
}

export interface LoadedSaveSlot<T> {
  meta: SaveSlotMeta;
  data: T;
  migratedFrom: number | null;
}

function defaultStorage(): KeyValueStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function createMemoryStore(): KeyValueStore {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

/**
 * Runs sequential typed migrations from `fromVersion` up to `targetVersion`.
 * Throws if `fromVersion > targetVersion` or if a required migration step is missing.
 */
export function runMigrations(
  data: unknown,
  fromVersion: number,
  targetVersion: number,
  migrations: Readonly<Record<number, MigrationFn>> = {},
): unknown {
  if (!Number.isInteger(fromVersion) || fromVersion < 0) {
    throw new Error(`Invalid source save version: ${String(fromVersion)}`);
  }
  if (!Number.isInteger(targetVersion) || targetVersion < 1) {
    throw new Error(`Invalid target save version: ${String(targetVersion)}`);
  }
  if (fromVersion > targetVersion) {
    throw new Error(`Cannot downgrade save from v${fromVersion} to v${targetVersion}`);
  }
  let current = data;
  for (let v = fromVersion; v < targetVersion; v++) {
    const step = migrations[v];
    if (!step) {
      throw new Error(`Missing migration step from v${v} to v${v + 1}`);
    }
    current = step(current);
  }
  return current;
}

export class SaveSlotManager<T> {
  readonly namespace: string;
  readonly currentVersion: number;
  private readonly schema: z.ZodType<T>;
  private readonly migrations: Readonly<Record<number, MigrationFn>>;
  private readonly storage: KeyValueStore | null;
  private readonly now: () => Date;

  constructor(options: SaveSlotManagerOptions<T>) {
    if (!Number.isInteger(options.currentVersion) || options.currentVersion < 1) {
      throw new Error('currentVersion must be a positive integer');
    }
    this.namespace = options.namespace;
    this.currentVersion = options.currentVersion;
    this.schema = options.schema;
    this.migrations = options.migrations ?? {};
    this.storage = options.storage === undefined ? defaultStorage() : options.storage;
    this.now = options.now ?? (() => new Date());
  }

  private indexKey(): string {
    return `${this.namespace}:__index__`;
  }

  private slotKey(slotId: SaveSlotId): string {
    return `${this.namespace}:slot:${slotId}`;
  }

  private readIndex(): SaveSlotIndex {
    const empty: SaveSlotIndex = { schemaVersion: 1, slots: {} };
    if (!this.storage) return empty;
    try {
      const raw = this.storage.getItem(this.indexKey());
      if (!raw) return empty;
      const parsed = SaveSlotIndexSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : empty;
    } catch {
      return empty;
    }
  }

  private writeIndex(index: SaveSlotIndex): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(this.indexKey(), JSON.stringify(index));
    } catch {
      // Storage quota or blocked storage.
    }
  }

  listSlots(): SaveSlotMeta[] {
    const index = this.readIndex();
    return Object.values(index.slots).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }

  hasSlot(slotId: SaveSlotId): boolean {
    SaveSlotIdSchema.parse(slotId);
    if (!this.storage) return false;
    try {
      return this.storage.getItem(this.slotKey(slotId)) !== null;
    } catch {
      return false;
    }
  }

  writeSlot(
    slotId: SaveSlotId,
    data: T,
    metaInput?: { label?: string; playtimeSeconds?: number },
  ): { ok: true; meta: SaveSlotMeta } | { ok: false; reason: string } {
    const idParsed = SaveSlotIdSchema.safeParse(slotId);
    if (!idParsed.success) return { ok: false, reason: idParsed.error.message };
    const dataParsed = this.schema.safeParse(data);
    if (!dataParsed.success) return { ok: false, reason: dataParsed.error.message };
    if (!this.storage) return { ok: false, reason: 'Storage unavailable' };

    const meta = SaveSlotMetaSchema.parse({
      slotId: idParsed.data,
      version: this.currentVersion,
      savedAt: this.now().toISOString(),
      label: metaInput?.label ?? '',
      playtimeSeconds: metaInput?.playtimeSeconds ?? 0,
    });
    const envelope: SaveSlotEnvelope = { meta, data: dataParsed.data };
    try {
      this.storage.setItem(this.slotKey(idParsed.data), JSON.stringify(envelope));
      const index = this.readIndex();
      index.slots[idParsed.data] = meta;
      this.writeIndex(index);
      return { ok: true, meta };
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }

  readSlot(slotId: SaveSlotId): LoadedSaveSlot<T> | null {
    const idParsed = SaveSlotIdSchema.safeParse(slotId);
    if (!idParsed.success || !this.storage) return null;
    let raw: string | null;
    try {
      raw = this.storage.getItem(this.slotKey(idParsed.data));
    } catch {
      return null;
    }
    if (!raw) return null;
    return this.parseEnvelopeJson(raw, idParsed.data);
  }

  private parseEnvelopeJson(raw: string, fallbackSlotId: SaveSlotId): LoadedSaveSlot<T> | null {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      return null;
    }
    const envParsed = SaveSlotEnvelopeSchema.safeParse(parsedJson);
    let meta: SaveSlotMeta;
    let payload: unknown;
    let fromVersion: number;

    if (envParsed.success) {
      meta = envParsed.data.meta;
      payload = envParsed.data.data;
      fromVersion = meta.version;
    } else if (isPlainObject(parsedJson) && 'data' in parsedJson && typeof parsedJson.version === 'number') {
      // Legacy SaveEnvelope<T> shape from src/engine/save.ts
      fromVersion = parsedJson.version;
      payload = parsedJson.data;
      meta = {
        slotId: fallbackSlotId,
        version: Math.max(1, Math.floor(fromVersion)),
        savedAt: typeof parsedJson.savedAt === 'string' ? parsedJson.savedAt : this.now().toISOString(),
        label: '',
        playtimeSeconds: 0,
      };
    } else {
      return null;
    }

    let migratedPayload: unknown;
    let migratedFrom: number | null = null;
    if (fromVersion !== this.currentVersion) {
      try {
        migratedPayload = runMigrations(payload, fromVersion, this.currentVersion, this.migrations);
        migratedFrom = fromVersion;
      } catch {
        return null;
      }
    } else {
      migratedPayload = payload;
    }

    const validated = this.schema.safeParse(migratedPayload);
    if (!validated.success) return null;

    return {
      meta: { ...meta, version: this.currentVersion },
      data: validated.data,
      migratedFrom,
    };
  }

  deleteSlot(slotId: SaveSlotId): boolean {
    const idParsed = SaveSlotIdSchema.safeParse(slotId);
    if (!idParsed.success || !this.storage) return false;
    try {
      this.storage.removeItem(this.slotKey(idParsed.data));
      const index = this.readIndex();
      delete index.slots[idParsed.data];
      this.writeIndex(index);
      return true;
    } catch {
      return false;
    }
  }

  copySlot(fromId: SaveSlotId, toId: SaveSlotId): boolean {
    const loaded = this.readSlot(fromId);
    if (!loaded) return false;
    const res = this.writeSlot(toId, loaded.data, {
      label: loaded.meta.label,
      playtimeSeconds: loaded.meta.playtimeSeconds,
    });
    return res.ok;
  }

  exportSlot(slotId: SaveSlotId): string | null {
    const loaded = this.readSlot(slotId);
    if (!loaded) return null;
    return JSON.stringify({ meta: loaded.meta, data: loaded.data }, null, 2);
  }

  importSlot(slotId: SaveSlotId, json: string): { ok: true; loaded: LoadedSaveSlot<T> } | { ok: false; reason: string } {
    const idParsed = SaveSlotIdSchema.safeParse(slotId);
    if (!idParsed.success) return { ok: false, reason: idParsed.error.message };
    const loaded = this.parseEnvelopeJson(json, idParsed.data);
    if (!loaded) return { ok: false, reason: 'Invalid or incompatible save payload' };
    const written = this.writeSlot(idParsed.data, loaded.data, {
      label: loaded.meta.label,
      playtimeSeconds: loaded.meta.playtimeSeconds,
    });
    if (!written.ok) return written;
    return { ok: true, loaded: { ...loaded, meta: written.meta } };
  }

  getLatestSlot(): SaveSlotMeta | null {
    const list = this.listSlots();
    return list[0] ?? null;
  }
}
