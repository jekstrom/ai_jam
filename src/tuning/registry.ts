/**
 * Typed tunables registry.
 *
 * A tunable is declared once with a Zod schema (type, range, default, group,
 * description). The registry holds the live values, validates every change,
 * and can serialise its declarations (including JSON Schema) for tools.
 *
 * Values are plain JSON (number | boolean | string) so they round-trip through
 * the data file, the dev panel and the dev bridge unchanged.
 */
import { z } from 'zod';
import { DevloopError, formatIssues } from '../devloop/errors.ts';

export type TunableValue = number | boolean | string;

interface TunableBase {
  group: string;
  description: string;
}

export interface NumberTunable extends TunableBase {
  kind: 'number';
  default: number;
  min: number;
  max: number;
  step?: number;
  integer?: boolean;
}

export interface BooleanTunable extends TunableBase {
  kind: 'boolean';
  default: boolean;
}

export interface EnumTunable extends TunableBase {
  kind: 'enum';
  default: string;
  options: readonly [string, ...string[]];
}

export type TunableDecl = NumberTunable | BooleanTunable | EnumTunable;
export type TunableDecls = Record<string, TunableDecl>;

export type TunableValues<D extends TunableDecls> = {
  [K in keyof D]: D[K] extends NumberTunable ? number : D[K] extends BooleanTunable ? boolean : string;
};

/** Zod schema for one declared tunable's value. */
export function tunableValueSchema(decl: TunableDecl): z.ZodType<TunableValue> {
  switch (decl.kind) {
    case 'number': {
      let s = decl.integer ? z.int() : z.number();
      s = s.min(decl.min).max(decl.max);
      return s;
    }
    case 'boolean':
      return z.boolean();
    case 'enum':
      return z.enum(decl.options);
  }
}

/** Declaration-file schema: validates src/tuning/defs.ts-style declarations structurally. */
export const TunableDeclSchema: z.ZodType<TunableDecl> = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('number'),
    group: z.string().min(1),
    description: z.string(),
    default: z.number(),
    min: z.number(),
    max: z.number(),
    step: z.number().positive().optional(),
    integer: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('boolean'),
    group: z.string().min(1),
    description: z.string(),
    default: z.boolean(),
  }),
  z.object({
    kind: z.literal('enum'),
    group: z.string().min(1),
    description: z.string(),
    default: z.string(),
    options: z.array(z.string()).min(1) as unknown as z.ZodType<readonly [string, ...string[]]>,
  }),
]);

export const TUNABLE_KEY_PATTERN = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;

/** Checks declarations for mistakes the type system cannot catch (defaults out of range, bad keys). */
export function validateDecls(decls: TunableDecls): string[] {
  const problems: string[] = [];
  for (const [key, decl] of Object.entries(decls)) {
    if (!TUNABLE_KEY_PATTERN.test(key)) problems.push(`${key}: key must be dotted lowerCamelCase, e.g. "group.name"`);
    const d = TunableDeclSchema.safeParse(decl);
    if (!d.success) {
      problems.push(...formatIssues(d.error).map((m) => `${key}: ${m}`));
      continue;
    }
    if (decl.kind === 'number' && decl.min > decl.max) problems.push(`${key}: min > max`);
    if (decl.kind === 'enum' && !decl.options.includes(decl.default)) problems.push(`${key}: default not in options`);
    const v = tunableValueSchema(decl).safeParse(decl.default);
    if (!v.success) problems.push(`${key}: default ${JSON.stringify(decl.default)} is invalid (${formatIssues(v.error).join('; ')})`);
  }
  return problems;
}

export interface TunableDescriptor {
  key: string;
  kind: TunableDecl['kind'];
  group: string;
  description: string;
  default: TunableValue;
  value: TunableValue;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  options?: string[];
  schema: unknown;
}

export interface TunablesFile {
  version: 1;
  values: Record<string, TunableValue>;
}

export const TunablesFileSchema = z.object({
  version: z.literal(1),
  values: z.record(z.string(), z.union([z.number(), z.boolean(), z.string()])),
});

export type TunableListener = (key: string, value: TunableValue, previous: TunableValue) => void;

export class TunablesRegistry<D extends TunableDecls = TunableDecls> {
  readonly decls: D;
  private values: Record<string, TunableValue> = {};
  private readonly listeners = new Set<TunableListener>();

  constructor(decls: D) {
    const problems = validateDecls(decls);
    if (problems.length) {
      throw new DevloopError('INVALID_TUNABLE_VALUE', 'Invalid tunable declarations', problems);
    }
    this.decls = decls;
    this.resetAll(false);
  }

  keys(): string[] {
    return Object.keys(this.decls);
  }

  has(key: string): boolean {
    return Object.hasOwn(this.decls, key);
  }

  decl(key: string): TunableDecl {
    const d = this.decls[key];
    if (!d) throw new DevloopError('UNKNOWN_TUNABLE', `Unknown tunable "${key}"`, { known: this.keys() });
    return d;
  }

  get<K extends keyof D & string>(key: K): TunableValues<D>[K] {
    this.decl(key);
    return this.values[key] as TunableValues<D>[K];
  }

  getNumber(key: string): number {
    const d = this.decl(key);
    if (d.kind !== 'number') throw new DevloopError('INVALID_TUNABLE_VALUE', `Tunable "${key}" is not a number`);
    return this.values[key] as number;
  }

  getBoolean(key: string): boolean {
    const d = this.decl(key);
    if (d.kind !== 'boolean') throw new DevloopError('INVALID_TUNABLE_VALUE', `Tunable "${key}" is not a boolean`);
    return this.values[key] as boolean;
  }

  all(): Record<string, TunableValue> {
    return { ...this.values };
  }

  /** Validates and sets one value. Returns the previous value. Throws DevloopError on failure. */
  set(key: string, value: unknown): TunableValue {
    const decl = this.decl(key);
    const parsed = tunableValueSchema(decl).safeParse(value);
    if (!parsed.success) {
      throw new DevloopError('INVALID_TUNABLE_VALUE', `Invalid value for "${key}": ${formatIssues(parsed.error).join('; ')}`, {
        key,
        value,
        issues: formatIssues(parsed.error),
      });
    }
    const previous = this.values[key];
    this.values[key] = parsed.data;
    if (previous !== parsed.data) for (const l of this.listeners) l(key, parsed.data, previous);
    return previous;
  }

  /**
   * Sets several values atomically: if any is invalid nothing changes.
   * Unknown keys are errors unless `ignoreUnknown` is set (used when loading a file
   * that still lists tunables removed from code).
   */
  setMany(patch: Record<string, unknown>, opts: { ignoreUnknown?: boolean } = {}): { changed: string[]; ignored: string[] } {
    const errors: ToolErrorLike[] = [];
    const ignored: string[] = [];
    const accepted: [string, TunableValue][] = [];
    for (const [key, value] of Object.entries(patch)) {
      if (!this.has(key)) {
        if (opts.ignoreUnknown) ignored.push(key);
        else errors.push({ key, message: 'unknown tunable' });
        continue;
      }
      const parsed = tunableValueSchema(this.decls[key]).safeParse(value);
      if (!parsed.success) errors.push({ key, message: formatIssues(parsed.error).join('; ') });
      else accepted.push([key, parsed.data]);
    }
    if (errors.length) {
      const unknown = errors.some((e) => e.message === 'unknown tunable');
      throw new DevloopError(unknown ? 'UNKNOWN_TUNABLE' : 'INVALID_TUNABLE_VALUE', 'Tunable patch rejected; no values changed', errors);
    }
    const changed: string[] = [];
    for (const [key, value] of accepted) {
      if (this.values[key] !== value) changed.push(key);
      this.set(key, value);
    }
    return { changed, ignored };
  }

  reset(key: string): void {
    this.set(key, this.decl(key).default);
  }

  resetAll(notify = true): void {
    for (const [key, decl] of Object.entries(this.decls)) {
      const previous = this.values[key];
      this.values[key] = decl.default;
      if (notify && previous !== undefined && previous !== decl.default) {
        for (const l of this.listeners) l(key, decl.default, previous);
      }
    }
  }

  onChange(listener: TunableListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  describe(): TunableDescriptor[] {
    return Object.entries(this.decls).map(([key, d]) => ({
      key,
      kind: d.kind,
      group: d.group,
      description: d.description,
      default: d.default,
      value: this.values[key],
      ...(d.kind === 'number' ? { min: d.min, max: d.max, step: d.step, integer: d.integer } : {}),
      ...(d.kind === 'enum' ? { options: [...d.options] } : {}),
      schema: z.toJSONSchema(tunableValueSchema(d), { io: 'input' }),
    }));
  }

  /** Object schema of a full values record (all keys optional), for docs and tools. */
  valuesSchema(): z.ZodObject<Record<string, z.ZodType>> {
    const shape: Record<string, z.ZodType> = {};
    for (const [key, d] of Object.entries(this.decls)) shape[key] = tunableValueSchema(d).optional();
    return z.object(shape).strict();
  }

  toFile(): TunablesFile {
    const values: Record<string, TunableValue> = {};
    for (const key of this.keys().sort()) values[key] = this.values[key];
    return { version: 1, values };
  }

  /**
   * Loads a data file. Invalid files are reported, not thrown: valid entries apply,
   * invalid ones keep their current value. Unknown keys are ignored with a warning.
   */
  loadFile(raw: unknown): { applied: string[]; warnings: string[] } {
    const parsed = TunablesFileSchema.safeParse(raw);
    if (!parsed.success) return { applied: [], warnings: formatIssues(parsed.error).map((m) => `tunables file: ${m}`) };
    const warnings: string[] = [];
    const applied: string[] = [];
    for (const [key, value] of Object.entries(parsed.data.values)) {
      if (!this.has(key)) {
        warnings.push(`tunables file: unknown tunable "${key}" ignored`);
        continue;
      }
      try {
        this.set(key, value);
        applied.push(key);
      } catch (err) {
        warnings.push(`tunables file: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return { applied, warnings };
  }
}

interface ToolErrorLike {
  key: string;
  message: string;
}

/** Serialises a tunables file deterministically (sorted keys, 2-space indent, trailing newline). */
export function serializeTunablesFile(file: TunablesFile): string {
  const values: Record<string, TunableValue> = {};
  for (const key of Object.keys(file.values).sort()) values[key] = file.values[key];
  return JSON.stringify({ version: 1, values }, null, 2) + '\n';
}
