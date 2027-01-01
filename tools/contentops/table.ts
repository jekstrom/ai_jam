import { zodToJsonSchema } from '../core/registry.ts';
import { ContentEntrySchema, type ContentEntry } from '../../src/content/schemas.ts';

/**
 * Spreadsheet column schema derived from the Zod ContentEntrySchema (via its JSON Schema):
 * - scalar fields -> one column each
 * - arrays of scalars (tags, refs) -> one column, values joined with "|"
 * - records of numbers (stats) -> one "stats.<key>" column per key seen in the exported entries
 * - arrays of objects (effects) -> indexed dotted paths, e.g. effects.0.trigger.kind,
 *   effects.0.conditions.1.probability, effects.0.actions.0.amount
 */

type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  oneOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  additionalProperties?: JsonSchema | boolean;
  const?: unknown;
  enum?: unknown[];
};

export type ColumnType = 'string' | 'number' | 'boolean' | 'integer' | 'list' | 'json';

export interface ColumnSpec {
  name: string;
  type: ColumnType;
  /** Path segments template; numeric indexes are literal. */
  path: Array<string | number>;
}

export interface TableLimits {
  maxEffects: number;
  maxConditions: number;
  maxActions: number;
}

export const DEFAULT_LIMITS: TableLimits = { maxEffects: 3, maxConditions: 3, maxActions: 3 };

export const LIST_SEPARATOR = '|';

function variants(s: JsonSchema): JsonSchema[] {
  return s.oneOf ?? s.anyOf ?? [s];
}

function scalarType(s: JsonSchema): ColumnType {
  const types = new Set<string>();
  for (const v of variants(s)) {
    const t = Array.isArray(v.type) ? v.type : v.type ? [v.type] : [];
    for (const x of t) types.add(x);
    if (v.const !== undefined) types.add(typeof v.const);
    if (v.enum) for (const e of v.enum) types.add(typeof e);
  }
  if (types.size === 1) {
    const t = [...types][0];
    if (t === 'number' || t === 'integer' || t === 'boolean' || t === 'string') return t;
  }
  return 'json';
}

function isObjectUnion(s: JsonSchema): boolean {
  return variants(s).every((v) => v.type === 'object' || v.properties !== undefined);
}

/** Union of property names across union variants, in first-seen order with "kind" first. */
function unionProperties(s: JsonSchema): Array<[string, JsonSchema]> {
  const map = new Map<string, JsonSchema>();
  for (const v of variants(s)) {
    for (const [k, p] of Object.entries(v.properties ?? {})) {
      if (!map.has(k)) map.set(k, p);
      else if (p.oneOf || p.anyOf) map.set(k, p);
    }
  }
  const entries = [...map.entries()];
  entries.sort(([a], [b]) => (a === 'kind' ? -1 : b === 'kind' ? 1 : 0));
  return entries;
}

function flattenObjectSchema(
  s: JsonSchema,
  prefix: Array<string | number>,
  limits: TableLimits,
  out: ColumnSpec[],
  depth = 0,
  entries: ReadonlyArray<ContentEntry> = [],
  header: ReadonlyArray<string> = [],
): void {
  for (const [key, prop] of unionProperties(s)) {
    const path = [...prefix, key];
    const name = path.join('.');
    if (prop.type === 'array') {
      const items = prop.items ?? {};
      if (isObjectUnion(items) && depth < 4) {
        let count = key === 'effects' ? limits.maxEffects : key === 'conditions' ? limits.maxConditions : key === 'actions' ? limits.maxActions : 3;
        if (path[0] === 'enemy') {
          for (const entry of entries) {
            const value = getPath(entry, path);
            if (Array.isArray(value)) count = Math.max(count, value.length);
          }
          const max = key === 'intents' ? 20 : 100;
          for (const column of header) {
            if (!column.startsWith(name + '.')) continue;
            const index = column.slice(name.length + 1).split('.')[0];
            if (/^(0|[1-9][0-9]?)$/.test(index) && Number(index) < max) count = Math.max(count, Number(index) + 1);
          }
        }
        for (let i = 0; i < count; i++) flattenObjectSchema(items, [...path, i], limits, out, depth + 1, entries, header);
      } else {
        out.push({ name, type: 'list', path });
      }
      continue;
    }
    if (prop.type === 'object' && prop.additionalProperties && typeof prop.additionalProperties === 'object') {
      // Dynamic record (stats): columns are added from data.
      continue;
    }
    if (isObjectUnion(prop) && unionProperties(prop).length > 0) {
      flattenObjectSchema(prop, path, limits, out, depth + 1, entries, header);
      continue;
    }
    out.push({ name, type: scalarType(prop), path });
  }
}

export function deriveColumns(entries: ReadonlyArray<ContentEntry>, limits: TableLimits = DEFAULT_LIMITS, header: ReadonlyArray<string> = []): ColumnSpec[] {
  const schema = zodToJsonSchema(ContentEntrySchema) as JsonSchema;
  const cols: ColumnSpec[] = [];
  flattenObjectSchema(schema, [], limits, cols, 0, entries, header);
  // Insert dynamic record columns (e.g. stats.<key>) right after the preceding fixed column group.
  const recordKeys = Object.entries(schema.properties ?? {}).filter(
    ([, p]) => p.type === 'object' && p.additionalProperties && typeof p.additionalProperties === 'object',
  );
  for (const [recordName] of recordKeys) {
    const keys = [...new Set(entries.flatMap((e) => Object.keys(((e as unknown as Record<string, unknown>)[recordName] ?? {}) as object)))].sort();
    const insertAt = cols.findIndex((c) => c.name === 'effects.0.id');
    const newCols = keys.map((k) => ({ name: `${recordName}.${k}`, type: 'number' as ColumnType, path: [recordName, k] }));
    if (insertAt >= 0) cols.splice(insertAt, 0, ...newCols);
    else cols.push(...newCols);
  }
  return cols;
}

function getPath(obj: unknown, path: Array<string | number>): unknown {
  let cur: unknown = obj;
  for (const seg of path) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string | number, unknown>)[seg];
  }
  return cur;
}

export function entryToRow(entry: ContentEntry, columns: ReadonlyArray<ColumnSpec>): Record<string, string> {
  const row: Record<string, string> = {};
  for (const col of columns) {
    const v = getPath(entry, col.path);
    if (v === undefined || v === null) row[col.name] = '';
    else if (Array.isArray(v)) row[col.name] = col.type === 'list' ? v.map(String).join(LIST_SEPARATOR) : JSON.stringify(v);
    else if (typeof v === 'object') row[col.name] = JSON.stringify(v);
    else row[col.name] = String(v);
  }
  return row;
}

export interface CellError {
  column: string;
  message: string;
}

function setPath(obj: Record<string, unknown>, path: Array<string | number>, value: unknown): void {
  let cur: Record<string | number, unknown> = obj;
  for (let i = 0; i < path.length - 1; i++) {
    const seg = path[i];
    const nextSeg = path[i + 1];
    if (cur[seg] === undefined) cur[seg] = typeof nextSeg === 'number' ? [] : {};
    cur = cur[seg] as Record<string | number, unknown>;
  }
  cur[path[path.length - 1]] = value;
}

function parseColumnPath(name: string): Array<string | number> | null {
  const parts = name.split('.');
  if (parts.some((p) => p.length === 0)) return null;
  return parts.map((p) => (/^\d+$/.test(p) ? Number(p) : p));
}

/**
 * Rebuild an entry object from a CSV row. Empty cells are treated as "absent".
 * Indexed array slots that are entirely empty are skipped; gaps are reported as errors.
 */
export function rowToEntry(
  row: Record<string, string>,
  columns: ReadonlyArray<ColumnSpec>,
): { entry: unknown; errors: CellError[] } {
  const errors: CellError[] = [];
  const byName = new Map(columns.map((c) => [c.name, c]));
  const out: Record<string, unknown> = {};
  // Collect indexed values grouped by array path.
  const arrays = new Map<string, Map<number, Record<string, unknown>>>();

  for (const [name, rawCell] of Object.entries(row)) {
    const cell = rawCell.trim();
    const spec = byName.get(name);
    const path = spec?.path ?? parseColumnPath(name);
    if (!path) {
      errors.push({ column: name, message: 'Invalid column name' });
      continue;
    }
    if (!spec && !(path[0] === 'stats' && path.length === 2)) {
      errors.push({ column: name, message: 'Unknown column (not part of the content entry table schema)' });
      continue;
    }
    if (cell === '') continue;
    const type: ColumnType = spec?.type ?? 'number';
    let value: unknown;
    if (type === 'number' || type === 'integer') {
      const n = Number(cell);
      if (!Number.isFinite(n)) {
        errors.push({ column: name, message: `Expected a number, got "${cell}"` });
        continue;
      }
      value = n;
    } else if (type === 'boolean') {
      if (cell !== 'true' && cell !== 'false') {
        errors.push({ column: name, message: `Expected true or false, got "${cell}"` });
        continue;
      }
      value = cell === 'true';
    } else if (type === 'list') {
      value = cell.split(LIST_SEPARATOR).map((s) => s.trim()).filter((s) => s.length > 0);
    } else if (type === 'json') {
      try {
        value = JSON.parse(cell);
      } catch {
        errors.push({ column: name, message: 'Expected JSON' });
        continue;
      }
    } else {
      value = cell;
    }

    const idxPos = path.findIndex((p) => typeof p === 'number');
    if (idxPos < 0) {
      setPath(out, path, value);
      continue;
    }
    // Support one level of nested indexed arrays by building arrays afterwards.
    const arrayPath = path.slice(0, idxPos).join('.');
    const index = path[idxPos] as number;
    const rest = path.slice(idxPos + 1);
    const key = `${arrayPath}`;
    if (!arrays.has(key)) arrays.set(key, new Map());
    const slots = arrays.get(key)!;
    if (!slots.has(index)) slots.set(index, {});
    setPath(slots.get(index)!, rest, value);
  }

  // Assemble arrays from outermost to innermost.
  const arrayKeys = [...arrays.keys()].sort((a, b) => a.split('.').length - b.split('.').length);
  for (const key of arrayKeys) {
    const slots = arrays.get(key)!;
    const indices = [...slots.keys()].sort((a, b) => a - b);
    const max = indices[indices.length - 1];
    const arr: unknown[] = [];
    for (let i = 0; i <= max; i++) {
      if (!slots.has(i)) {
        errors.push({ column: `${key}.${i}`, message: `Gap in ${key}: index ${i} is empty but ${max} is set` });
        arr.push({});
      } else {
        arr.push(slots.get(i));
      }
    }
    setPath(out, parseColumnPath(key)!, arr);
  }
  return { entry: out, errors };
}

export interface FieldChange {
  path: string;
  before: unknown;
  after: unknown;
}

export function diffEntries(before: unknown, after: unknown, prefix = ''): FieldChange[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  if (
    before !== null && after !== null && typeof before === 'object' && typeof after === 'object' &&
    Array.isArray(before) === Array.isArray(after)
  ) {
    const keys = [...new Set([...Object.keys(before as object), ...Object.keys(after as object)])].sort();
    const changes: FieldChange[] = [];
    for (const k of keys) {
      const p = prefix ? (Array.isArray(after) ? `${prefix}[${k}]` : `${prefix}.${k}`) : Array.isArray(after) ? `[${k}]` : k;
      changes.push(...diffEntries((before as Record<string, unknown>)[k], (after as Record<string, unknown>)[k], p));
    }
    return changes;
  }
  return [{ path: prefix || '$', before: before ?? null, after: after ?? null }];
}
