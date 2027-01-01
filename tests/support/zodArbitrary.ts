/**
 * Derive fast-check arbitraries from Zod 4 schemas.
 *
 * Walks the schema's internal definition (_zod.def) and builds a generator for
 * each node. Values are generated in "input" shape (fields with defaults may be
 * omitted). Every candidate is finally filtered through schema.safeParse, so
 * refinements (custom checks) and anything the walker approximates still yield
 * only valid values. Unknown node types fall back to fc.anything() plus the
 * same filter.
 */
import * as fc from 'fast-check';
import type { z } from 'zod';

interface CheckDef {
  check?: string;
  format?: string;
  minimum?: number;
  maximum?: number;
  inclusive?: boolean;
  pattern?: RegExp;
  value?: number;
}

interface Def {
  type: string;
  checks?: Array<{ _zod: { def: CheckDef } }>;
  format?: string;
  shape?: Record<string, z.ZodType>;
  catchall?: z.ZodType;
  innerType?: z.ZodType;
  element?: z.ZodType;
  keyType?: z.ZodType;
  valueType?: z.ZodType;
  options?: z.ZodType[];
  values?: unknown[];
  entries?: Record<string, string | number>;
  getter?: () => z.ZodType;
  in?: z.ZodType;
  out?: z.ZodType;
}

function defOf(schema: z.ZodType): Def {
  return (schema as unknown as { _zod: { def: Def } })._zod.def;
}

export interface ArbOptions {
  /** Maximum generated array length (default 4). */
  maxArrayLength?: number;
  /** Maximum generated string length (default 24). */
  maxStringLength?: number;
  /** Probability of omitting an optional/defaulted key (default 0.3). */
  omitChance?: number;
}

interface Ctx extends Required<ArbOptions> {
  depth: number;
}

const LOWER = 'abcdefghijklmnopqrstuvwxyz'.split('');
const ID_TAIL = 'abcdefghijklmnopqrstuvwxyz0123456789_'.split('');

function identArb(maxLen: number): fc.Arbitrary<string> {
  return fc
    .tuple(fc.constantFrom(...LOWER), fc.array(fc.constantFrom(...ID_TAIL), { maxLength: Math.max(0, Math.min(maxLen, 16) - 1) }))
    .map(([h, t]) => h + t.join(''));
}

/** Generators for the regex formats used by the repository's schemas. */
function regexArb(pattern: RegExp, ctx: Ctx): fc.Arbitrary<string> | null {
  const src = pattern.source;
  switch (src) {
    case '^[a-z][a-z0-9_]*$':
      return identArb(16);
    case '^[a-z][a-z0-9_-]*$':
      return fc
        .tuple(fc.constantFrom(...LOWER), fc.array(fc.constantFrom(...ID_TAIL, '-'), { maxLength: 12 }))
        .map(([h, t]) => h + t.join(''));
    case '^[a-z][a-z0-9_./-]*$':
      return fc
        .tuple(fc.constantFrom(...LOWER), fc.array(fc.constantFrom(...ID_TAIL, '-', '.', '/'), { maxLength: 16 }))
        .map(([h, t]) => h + t.join(''));
    case '^[a-z0-9_]*$':
      return fc.array(fc.constantFrom(...ID_TAIL), { maxLength: 8 }).map((t) => t.join(''));
    case '^[a-f0-9]{64}$':
      return fc.array(fc.constantFrom(...'0123456789abcdef'.split('')), { minLength: 64, maxLength: 64 }).map((t) => t.join(''));
    case '^#[0-9a-fA-F]{6}$':
      return fc.array(fc.constantFrom(...'0123456789abcdefABCDEF'.split('')), { minLength: 6, maxLength: 6 }).map((t) => '#' + t.join(''));
    case '^[a-zA-Z0-9_-]+$':
      return fc
        .array(
          fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'.split('')),
          { minLength: 1, maxLength: 12 },
        )
        .map((t) => t.join(''));
    case '^(adapter|metric:[A-Za-z_][A-Za-z0-9_]*)$':
      return fc.oneof(fc.constant('adapter'), identArb(10).map((s) => 'metric:' + s));
    default:
      void ctx;
      return null;
  }
}

function stringArb(def: Def, ctx: Ctx): fc.Arbitrary<string> {
  let min = 0;
  let max = ctx.maxStringLength;
  let pattern: RegExp | undefined;
  let format: string | undefined = def.format;
  for (const c of def.checks ?? []) {
    const cd = c._zod.def;
    if (cd.check === 'min_length' && cd.minimum !== undefined) min = Math.max(min, cd.minimum);
    if (cd.check === 'max_length' && cd.maximum !== undefined) max = Math.min(max, cd.maximum);
    if (cd.check === 'length_equals' && cd.minimum !== undefined) {
      min = cd.minimum;
      max = cd.minimum;
    }
    if (cd.pattern instanceof RegExp) pattern = cd.pattern;
    if (cd.format && cd.format !== 'regex' && !(cd.pattern instanceof RegExp)) format = cd.format;
  }
  if (pattern) {
    const known = regexArb(pattern, ctx);
    if (known) return known.filter((s) => pattern.test(s));
    return fc.string({ minLength: min, maxLength: Math.max(min, max) }).filter((s) => pattern.test(s));
  }
  if (format === 'url') return fc.webUrl();
  if (format === 'uuid') return fc.uuid();
  const base = fc.oneof(
    { weight: 6, arbitrary: fc.string({ minLength: min, maxLength: Math.max(min, max) }) },
    { weight: 2, arbitrary: identArb(Math.max(min + 1, Math.min(max, 12))) },
    { weight: 1, arbitrary: fc.string({ unit: 'grapheme', minLength: min, maxLength: Math.max(min, Math.min(max, 12)) }) },
  );
  return base.filter((s) => s.length >= min && s.length <= Math.max(min, max));
}

function numberArb(def: Def): fc.Arbitrary<number> {
  let isInt = def.format === 'safeint' || def.format === 'int' || def.format === 'int32' || def.format === 'uint32';
  let min = -1000;
  let max = 1000;
  let minExclusive = false;
  let maxExclusive = false;
  for (const c of def.checks ?? []) {
    const cd = c._zod.def;
    if (cd.format && ['safeint', 'int32', 'uint32', 'int'].includes(cd.format)) isInt = true;
    if (cd.check === 'greater_than' && cd.value !== undefined) {
      min = cd.value;
      minExclusive = cd.inclusive === false;
    }
    if (cd.check === 'less_than' && cd.value !== undefined) {
      max = cd.value;
      maxExclusive = cd.inclusive === false;
    }
    if (cd.check === 'number_format' && cd.format && cd.format.includes('int')) isInt = true;
  }
  if (isInt) {
    let lo = minExclusive ? Math.floor(min) + 1 : Math.ceil(min);
    let hi = maxExclusive ? Math.ceil(max) - 1 : Math.floor(max);
    if (lo < -1_000_000) lo = -1_000_000;
    if (hi > 1_000_000) hi = 1_000_000;
    if (lo > hi) lo = hi;
    return fc.integer({ min: lo, max: hi });
  }
  let lo = minExclusive ? min + 1e-3 : min;
  let hi = maxExclusive ? max - 1e-3 : max;
  if (lo < -1e6) lo = -1e6;
  if (hi > 1e6) hi = 1e6;
  if (lo > hi) lo = hi;
  return fc.double({ min: lo, max: hi, noNaN: true, noDefaultInfinity: true });
}

function build(schema: z.ZodType, ctx: Ctx): fc.Arbitrary<unknown> {
  const def = defOf(schema);
  if (ctx.depth > 14) return fc.constant(undefined);
  const next = { ...ctx, depth: ctx.depth + 1 };
  switch (def.type) {
    case 'string':
      return stringArb(def, ctx);
    case 'number':
    case 'int':
      return numberArb(def);
    case 'boolean':
      return fc.boolean();
    case 'null':
      return fc.constant(null);
    case 'undefined':
    case 'void':
      return fc.constant(undefined);
    case 'literal': {
      const vals = def.values ?? [];
      return vals.length > 0 ? fc.constantFrom(...vals) : fc.constant(undefined);
    }
    case 'enum':
      return fc.constantFrom(...Object.values(def.entries ?? {}));
    case 'optional':
    case 'exactOptional':
      return fc.option(build(def.innerType!, next), { nil: undefined, freq: Math.round(1 / Math.max(0.01, ctx.omitChance)) });
    case 'nullable':
      return fc.option(build(def.innerType!, next), { nil: null, freq: 5 });
    case 'default':
    case 'prefault':
    case 'catch':
    case 'readonly':
    case 'nonoptional':
      return build(def.innerType!, next);
    case 'array': {
      let minLen = 0;
      let maxLen = ctx.maxArrayLength;
      for (const c of def.checks ?? []) {
        const cd = c._zod.def;
        if (cd.check === 'min_length' && cd.minimum !== undefined) minLen = cd.minimum;
        if (cd.check === 'max_length' && cd.maximum !== undefined) maxLen = Math.min(maxLen, cd.maximum);
      }
      maxLen = Math.max(minLen, maxLen);
      return fc.array(build(def.element!, next), { minLength: minLen, maxLength: maxLen });
    }
    case 'tuple': {
      const items = (def as unknown as { items: z.ZodType[] }).items ?? [];
      return fc.tuple(...items.map((i) => build(i, next)));
    }
    case 'record': {
      const keyArb = def.keyType ? (build(def.keyType, next) as fc.Arbitrary<string>) : identArb(8);
      return fc
        .array(fc.tuple(keyArb, build(def.valueType!, next)), { maxLength: 3 })
        .map((pairs) => Object.fromEntries(pairs));
    }
    case 'object': {
      const shape = def.shape ?? {};
      const entries = Object.entries(shape);
      return fc
        .tuple(...entries.map(([, v]) => build(v, next)))
        .chain((values) => {
          const optionalFlags = entries.map(([, v]) => {
            const t = defOf(v).type;
            return t === 'optional' || t === 'exactOptional' || t === 'default' || t === 'prefault';
          });
          return fc.array(fc.boolean(), { minLength: entries.length, maxLength: entries.length }).map((omit) => {
            const out: Record<string, unknown> = {};
            entries.forEach(([k], i) => {
              const v = values[i];
              if (v === undefined && optionalFlags[i] && (omit[i] || defOf(entries[i][1]).type !== 'optional')) {
                if (omit[i]) return;
              }
              if (v === undefined && optionalFlags[i] && omit[i]) return;
              out[k] = v;
            });
            return out;
          });
        });
    }
    case 'union': {
      const options = def.options ?? [];
      return fc.oneof(...options.map((o) => build(o, next)));
    }
    case 'intersection': {
      const left = def as unknown as { left: z.ZodType; right: z.ZodType };
      return fc.tuple(build(left.left, next), build(left.right, next)).map(([a, b]) => ({ ...(a as object), ...(b as object) }));
    }
    case 'lazy':
      return fc.constant(undefined).chain(() => build(def.getter!(), next));
    case 'pipe':
      return build(def.in!, next);
    case 'unknown':
    case 'any':
      return fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.constant(null));
    default:
      return fc.anything();
  }
}

/** Arbitrary producing values that pass schema.safeParse. */
export function arbFromZod(schema: z.ZodType, options: ArbOptions = {}): fc.Arbitrary<unknown> {
  const ctx: Ctx = {
    maxArrayLength: options.maxArrayLength ?? 4,
    maxStringLength: options.maxStringLength ?? 24,
    omitChance: options.omitChance ?? 0.3,
    depth: 0,
  };
  return build(schema, ctx).filter((v) => schema.safeParse(v).success);
}

/** Arbitrary producing JSON-like values that FAIL schema.safeParse (invalid inputs). */
export function invalidArbFromZod(schema: z.ZodType, options: ArbOptions = {}): fc.Arbitrary<unknown> {
  const valid = arbFromZod(schema, options);
  const junk = fc.oneof(
    fc.constant(null),
    fc.integer(),
    fc.string(),
    fc.boolean(),
    fc.array(fc.anything(), { maxLength: 3 }),
    fc.constant(''),
  );
  const mutated = valid.chain((v) =>
    fc.tuple(fc.nat(), mutationArb()).map(([n, m]) => mutate(v, n, m)),
  );
  return fc.oneof({ weight: 3, arbitrary: mutated }, { weight: 1, arbitrary: junk }).filter((v) => !schema.safeParse(v).success);
}

type Mutation =
  | { kind: 'extraKey' }
  | { kind: 'wrongType' }
  | { kind: 'deleteKey' }
  | { kind: 'proto' }
  | { kind: 'huge' }
  | { kind: 'unicode' };

function mutationArb(): fc.Arbitrary<Mutation> {
  return fc.constantFrom<Mutation>(
    { kind: 'extraKey' },
    { kind: 'wrongType' },
    { kind: 'deleteKey' },
    { kind: 'proto' },
    { kind: 'huge' },
    { kind: 'unicode' },
  );
}

function cloneJson(v: unknown): unknown {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

/** Collect paths to every node in a JSON value. */
function paths(v: unknown, prefix: Array<string | number> = [], out: Array<Array<string | number>> = []): Array<Array<string | number>> {
  out.push(prefix);
  if (Array.isArray(v)) v.forEach((x, i) => paths(x, [...prefix, i], out));
  else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) paths(x, [...prefix, k], out);
  return out;
}

function getAt(root: unknown, path: Array<string | number>): unknown {
  let cur = root;
  for (const p of path) cur = (cur as Record<string | number, unknown>)[p];
  return cur;
}

function setAt(root: unknown, path: Array<string | number>, value: unknown): unknown {
  if (path.length === 0) return value;
  const parent = getAt(root, path.slice(0, -1)) as Record<string | number, unknown>;
  parent[path[path.length - 1]] = value;
  return root;
}

export function mutate(value: unknown, pick: number, m: Mutation): unknown {
  const root = cloneJson(value);
  const all = paths(root);
  const path = all[pick % all.length];
  const node = getAt(root, path);
  const isObj = node !== null && typeof node === 'object' && !Array.isArray(node);
  switch (m.kind) {
    case 'extraKey':
      if (isObj) {
        (node as Record<string, unknown>).__unexpected_extra_key__ = 1;
        return root;
      }
      return setAt(root, path, { unexpected: true, ...(isObj ? (node as object) : {}) });
    case 'wrongType': {
      const replacement =
        typeof node === 'string' ? 12345 : typeof node === 'number' ? 'not-a-number' : typeof node === 'boolean' ? 'yes' : Array.isArray(node) ? 'not-an-array' : 42;
      return setAt(root, path, replacement);
    }
    case 'deleteKey': {
      if (path.length === 0) return undefined;
      const parentPath = path.slice(0, -1);
      const parent = getAt(root, parentPath);
      if (parent !== null && typeof parent === 'object' && !Array.isArray(parent)) {
        delete (parent as Record<string, unknown>)[path[path.length - 1] as string];
        return root;
      }
      return setAt(root, path, null);
    }
    case 'proto': {
      if (isObj) {
        Object.defineProperty(node, '__proto__', { value: { polluted: true }, enumerable: true, configurable: true, writable: true });
        Object.defineProperty(node, 'constructor', { value: { prototype: {} }, enumerable: true, configurable: true, writable: true });
        return root;
      }
      return JSON.parse('{"__proto__": {"polluted": true}, "constructor": {"prototype": {"polluted": true}}}');
    }
    case 'huge':
      return setAt(root, path, 'x'.repeat(20000));
    case 'unicode':
      return setAt(root, path, '\u0000\uFFFD\u202E\uD83D\uDE00\u{10FFFF}é中文');
  }
}
