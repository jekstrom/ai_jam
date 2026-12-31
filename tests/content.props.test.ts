/** Property tests for the content core: schemas, IDs, migrations, effect text, resolver, weighted tables, registry, validator. */
import { describe, it } from 'vitest';
import * as fc from 'fast-check';
import type { z } from 'zod';
import {
  asAssetId,
  asContentId,
  asEffectId,
  asTableId,
  asTag,
  AssetManifestSchema,
  ContentEntrySchema,
  ContentRegistry,
  createDefaultBlockRegistry,
  EffectSchema,
  MigrationRegistry,
  renderEffectText,
  resolveEffects,
  sampleWeightedTable,
  validateContent,
  WeightedTableSchema,
  type EffectDefinition,
  type ResolverState,
} from '../src/content/index.ts';
import { arbFromZod, invalidArbFromZod } from './support/zodArbitrary.ts';
import { check } from './support/params.ts';

const effectArb = arbFromZod(EffectSchema, { maxArrayLength: 3 }) as fc.Arbitrary<EffectDefinition>;
const entryArb = arbFromZod(ContentEntrySchema, { maxArrayLength: 3 });
const tableArb = arbFromZod(WeightedTableSchema, { maxArrayLength: 4 });

function jsonClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

describe('schema properties (arbitraries derived from Zod)', () => {
  const schemas: Array<[string, z.ZodType]> = [
    ['EffectSchema', EffectSchema],
    ['ContentEntrySchema', ContentEntrySchema],
    ['WeightedTableSchema', WeightedTableSchema],
    ['AssetManifestSchema', AssetManifestSchema],
  ];
  for (const [name, schema] of schemas) {
    it(`${name}: every generated value parses, and parse/serialize/parse is stable`, async () => {
      await check(`schema.valid.${name}`, fc.property(arbFromZod(schema, { maxArrayLength: 3 }), (value) => {
        const first = schema.safeParse(value);
        if (!first.success) return false;
        const second = schema.safeParse(jsonClone(first.data));
        return second.success && JSON.stringify(second.data) === JSON.stringify(first.data);
      }));
    });

    it(`${name}: mutated values are rejected with structured issues`, async () => {
      await check(`schema.invalid.${name}`, fc.property(invalidArbFromZod(schema, { maxArrayLength: 3 }), (value) => {
        const res = schema.safeParse(value);
        if (res.success) return false;
        return res.error.issues.length > 0 && res.error.issues.every((i) => typeof i.code === 'string' && typeof i.message === 'string' && Array.isArray(i.path));
      }));
    });

    it(`${name}: adding an unknown key to a valid object is always rejected (strict objects)`, async () => {
      await check(`schema.strict.${name}`, fc.property(arbFromZod(schema, { maxArrayLength: 3 }), fc.string({ minLength: 1 }).filter((k) => k !== '__proto__'), (value, key) => {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) return true;
        const copy = { ...(value as Record<string, unknown>) };
        if (key in copy || ['schemaVersion', 'id'].includes(key)) return true;
        copy[key] = 'unexpected';
        return !schema.safeParse(copy).success;
      }));
    });
  }

  it('branded identifier constructors accept exactly the strings their schemas accept', async () => {
    const ctors: Array<[string, (s: string) => unknown, RegExp]> = [
      ['content', asContentId, /^[a-z][a-z0-9_]*$/],
      ['effect', asEffectId, /^[a-z][a-z0-9_]*$/],
      ['table', asTableId, /^[a-z][a-z0-9_]*$/],
      ['asset', asAssetId, /^[a-z][a-z0-9_./-]*$/],
      ['tag', asTag, /^[a-z][a-z0-9_-]*$/],
    ];
    const strings = fc.oneof(fc.string({ maxLength: 20 }), fc.stringMatching(/^[a-z][a-z0-9_./-]{0,20}$/), fc.constant(''));
    await check('ids.branded', fc.property(strings, (s) => {
      for (const [, ctor, re] of ctors) {
        let threw = false;
        try { ctor(s); } catch { threw = true; }
        const ok = re.test(s) && s.length >= 1 && s.length <= 128;
        // Length caps differ per ID kind; only compare when clearly within or outside the pattern.
        if (s.length <= 48 && threw === ok) return false;
      }
      return true;
    }));
  });
});

describe('migration properties', () => {
  it('a chain of registered steps advances exactly to the target and records each step', async () => {
    await check('migrations.chain', fc.property(fc.integer({ min: 1, max: 6 }), fc.dictionary(fc.string({ minLength: 1, maxLength: 5 }).filter((k) => k !== 'schemaVersion' && k !== '__proto__'), fc.integer()), (target, payload) => {
      const reg = new MigrationRegistry();
      for (let v = 0; v < target; v++) {
        reg.register({ documentKind: 'doc', fromVersion: v, toVersion: v + 1, description: `step ${v}`, migrate: (d) => ({ ...d, [`m${v}`]: true }) });
      }
      const res = reg.migrate('doc', { ...payload, schemaVersion: 0 }, target);
      if (res.fromVersion !== 0 || res.toVersion !== target || res.appliedSteps.length !== target) return false;
      if (res.document.schemaVersion !== target) return false;
      for (let v = 0; v < target; v++) if (res.document[`m${v}`] !== true) return false;
      // Idempotent once at target.
      const again = reg.migrate('doc', res.document, target);
      return again.appliedSteps.length === 0 && JSON.stringify(again.document) === JSON.stringify(res.document);
    }));
  });

  it('documents newer than the target, or missing a step, are rejected', async () => {
    await check('migrations.reject', fc.property(fc.integer({ min: 1, max: 5 }), fc.integer({ min: 1, max: 5 }), (target, extra) => {
      const reg = new MigrationRegistry();
      let newer = false;
      try { reg.migrate('doc', { schemaVersion: target + extra }, target); } catch { newer = true; }
      let missing = false;
      try { reg.migrate('doc', { schemaVersion: 0 }, target); } catch { missing = true; }
      return newer && missing;
    }));
  });
});

describe('effect text and resolver properties', () => {
  it('rules text is a pure function of the effect data', async () => {
    await check('text.pure', fc.property(effectArb, (effect) => {
      const a = renderEffectText(effect);
      const b = renderEffectText(jsonClone(effect));
      const c = renderEffectText(effect, createDefaultBlockRegistry());
      return a === b && a === c && a.length > 0 && a.endsWith('.');
    }));
  });

  it('every registered trigger, condition and action block renders non-empty text', async () => {
    const blocks = createDefaultBlockRegistry();
    const kinds = [...blocks.listTriggerKinds(), ...blocks.listConditionKinds(), ...blocks.listActionKinds()];
    await check('text.everyBlock', fc.property(effectArb, fc.nat(), (effect, n) => {
      // Build an effect that uses the chosen trigger, and include the chosen condition/action.
      const triggers = blocks.listTriggerKinds();
      const conditions = blocks.listConditionKinds();
      const actions = blocks.listActionKinds();
      const t = triggers[n % triggers.length];
      const c = conditions[n % conditions.length];
      const a = actions[n % actions.length];
      const trigger = t === 'on_event' ? { kind: t, event: 'custom' } : { kind: t };
      const cond = c === 'has_tag' ? { kind: c, subject: 'self', tag: 'alpha' } : c === 'chance' ? { kind: c, probability: 0.5 } : { kind: c, subject: 'self', stat: 'power', value: 1 };
      const act = a === 'add_tag' ? { kind: a, tag: 'beta', target: 'self' } : a === 'roll_bonus' ? { kind: a, stat: 'charge', min: 1, max: 3, target: 'self' } : a === 'modify_stat' ? { kind: a, stat: 'power', delta: 2, target: 'self' } : { kind: a, amount: 2, target: 'target' };
      const parsed = EffectSchema.safeParse({ ...effect, trigger, conditions: [cond], actions: [act] });
      if (!parsed.success) return false;
      const text = renderEffectText(parsed.data);
      return text.length > 3 && !text.includes('undefined') && !text.includes('NaN');
    }));
    if (kinds.length === 0) throw new Error('no blocks registered');
  });

  it('different action parameters generally produce different text (text reflects data)', async () => {
    await check('text.reflectsData', fc.property(effectArb, fc.integer({ min: 0, max: 1000 }), fc.integer({ min: 0, max: 1000 }), (effect, a, b) => {
      if (a === b) return true;
      const mk = (amount: number) => EffectSchema.parse({ ...effect, conditions: [], actions: [{ kind: 'deal_damage', amount, target: 'target' }] });
      return renderEffectText(mk(a)) !== renderEffectText(mk(b));
    }));
  });

  it('resolving effects is deterministic for the same seed and does not mutate the input state', async () => {
    const stateArb: fc.Arbitrary<ResolverState> = fc.record({
      self: fc.record({ id: fc.constant('actor_a'), stats: fc.dictionary(fc.constantFrom('hp', 'power', 'charge'), fc.integer({ min: -100, max: 100 })), tags: fc.array(fc.constantFrom('alpha', 'beta'), { maxLength: 2 }) }),
      target: fc.record({ id: fc.constant('actor_b'), stats: fc.dictionary(fc.constantFrom('hp', 'power', 'charge'), fc.integer({ min: -100, max: 100 })), tags: fc.array(fc.constantFrom('alpha', 'beta'), { maxLength: 2 }) }),
    });
    const eventArb = fc.constantFrom('hit', 'turn_start', 'turn_end', 'defeat', 'custom').map((type) => ({ type }));
    await check('resolver.determinism', fc.property(fc.array(effectArb, { maxLength: 3 }), stateArb, eventArb, fc.oneof(fc.integer(), fc.string()), (effects, state, event, seed) => {
      const before = JSON.stringify(state);
      const r1 = resolveEffects(effects, event, state, seed);
      const r2 = resolveEffects(effects, event, state, seed);
      return JSON.stringify(r1) === JSON.stringify(r2) && JSON.stringify(state) === before && r1.steps.length === effects.length;
    }));
  });
});

describe('weighted table properties', () => {
  const optsArb = fc.record({
    seed: fc.oneof(fc.integer({ min: 0, max: 0xffffffff }), fc.string({ minLength: 1, maxLength: 10 })),
    budget: fc.option(fc.integer({ min: 0, max: 50 }), { nil: undefined }),
    tier: fc.option(fc.integer({ min: 0, max: 6 }), { nil: undefined }),
    count: fc.option(fc.integer({ min: 1, max: 10 }), { nil: undefined }),
    allowDuplicates: fc.option(fc.boolean(), { nil: undefined }),
  });

  it('sampling is deterministic per seed', async () => {
    await check('table.determinism', fc.property(tableArb, optsArb, (table, opts) => {
      const t = WeightedTableSchema.parse(table);
      return JSON.stringify(sampleWeightedTable(t, opts)) === JSON.stringify(sampleWeightedTable(t, opts));
    }));
  });

  it('picks respect budget, count, tier bounds and duplicate policy, and come from the table', async () => {
    await check('table.constraints', fc.property(tableArb, optsArb, (table, opts) => {
      const t = WeightedTableSchema.parse(table);
      const res = sampleWeightedTable(t, opts);
      const budget = opts.budget ?? t.defaultBudget;
      if (budget !== undefined && res.totalCost > budget + 1e-9) return false;
      if (opts.count !== undefined && res.picks.length > opts.count) return false;
      const sum = res.picks.reduce((s, p) => s + p.cost, 0);
      if (Math.abs(sum - res.totalCost) > 1e-6) return false;
      for (const p of res.picks) {
        const matches = t.entries.filter((e) => e.refId === p.refId);
        if (matches.length === 0) return false;
        if (opts.tier !== undefined) {
          const eligible = matches.some((e) => (e.minTier === undefined || opts.tier! >= e.minTier) && (e.maxTier === undefined || opts.tier! <= e.maxTier));
          if (!eligible) return false;
        }
      }
      if (opts.allowDuplicates === false) {
        const ids = res.picks.map((p) => p.refId);
        if (new Set(ids).size !== ids.length) return false;
      }
      return true;
    }));
  });

  it('single picks follow the weights (distribution sanity)', async () => {
    await check('table.weights', fc.property(fc.integer({ min: 1, max: 20 }), fc.integer({ min: 1, max: 20 }), (wa, wb) => {
      const t = WeightedTableSchema.parse({
        schemaVersion: 1,
        id: 'tbl_weights',
        entries: [
          { refId: 'entry_a', weight: wa, cost: 0 },
          { refId: 'entry_b', weight: wb, cost: 0 },
        ],
      });
      const n = 4000;
      let a = 0;
      for (let seed = 0; seed < n; seed++) {
        const r = sampleWeightedTable(t, { seed, count: 1 });
        if (r.picks[0]?.refId === 'entry_a') a++;
      }
      const expected = wa / (wa + wb);
      return Math.abs(a / n - expected) < 0.05;
    }), { numRuns: 15 });
  });

  it('regression: budget-only sampling with vanishingly small costs terminates with bounded output', async () => {
    await check('table.tinyCostTerminates', fc.property(fc.integer({ min: 0, max: 1000 }), fc.double({ min: 0, max: 1e-6, noNaN: true }), fc.integer({ min: 1, max: 1000 }), (seed, cost, budget) => {
      const t = WeightedTableSchema.parse({ schemaVersion: 1, id: 'tbl_tiny', defaultBudget: budget, entries: [{ refId: 'entry_a', weight: 1, cost }, { refId: 'entry_b', weight: 2, cost: cost / 2 }] });
      const r = sampleWeightedTable(t, { seed });
      return r.picks.length <= 2 && r.totalCost <= budget;
    }));
  });
});

describe('content registry properties', () => {
  it('listEntries filters by kind and tag, is sorted by id, and duplicate registration throws', async () => {
    await check('registry.filters', fc.property(fc.array(entryArb, { maxLength: 8 }), fc.constantFrom('item', 'entity', 'ability', 'modifier', 'room'), (raws, kind) => {
      const reg = new ContentRegistry();
      const entries = raws.map((r) => ContentEntrySchema.parse(r));
      const unique = new Map(entries.map((e) => [e.id as string, e]));
      for (const e of unique.values()) reg.registerEntry(e);
      const byKind = reg.listEntries({ kind: kind as never });
      if (!byKind.every((e) => e.kind === kind)) return false;
      const all = reg.listEntries();
      const ids = all.map((e) => e.id as string);
      if (JSON.stringify(ids) !== JSON.stringify(ids.slice().sort((a, b) => a.localeCompare(b)))) return false;
      if (all.length !== unique.size) return false;
      for (const e of unique.values()) {
        for (const tag of e.tags) {
          if (!reg.listEntries({ tag }).some((x) => x.id === e.id)) return false;
        }
      }
      const first = [...unique.values()][0];
      if (first) {
        let threw = false;
        try { reg.registerEntry(first); } catch { threw = true; }
        if (!threw) return false;
      }
      return true;
    }));
  });
});

describe('content validator properties', () => {
  const idArb = fc.stringMatching(/^[a-z][a-z0-9_]{0,10}$/);

  function baseEntries(ids: string[]) {
    return ids.map((id) => ({ source: `entries/${id}.json`, data: { schemaVersion: 1, id, kind: 'item', name: `Entry ${id}`, refs: [] } }));
  }

  it('valid, fully referenced content passes', async () => {
    await check('validator.valid', fc.property(fc.uniqueArray(idArb, { minLength: 1, maxLength: 6 }), (ids) => {
      const report = validateContent({
        entries: baseEntries(ids),
        tables: [{ source: 'tables/t.json', data: { schemaVersion: 1, id: 'tbl_all', entries: ids.map((id) => ({ refId: id, weight: 1, cost: 1 })) } }],
      });
      return report.valid && report.issues.filter((i) => i.severity === 'error').length === 0;
    }));
  });

  it('injected dangling refs are always reported', async () => {
    await check('validator.dangling', fc.property(fc.uniqueArray(idArb, { minLength: 1, maxLength: 6 }), idArb, fc.boolean(), (ids, missing, inTable) => {
      fc.pre(!ids.includes(missing));
      const entries = baseEntries(ids);
      const tableEntries = ids.map((id) => ({ refId: id, weight: 1, cost: 1 }));
      if (inTable) tableEntries.push({ refId: missing, weight: 1, cost: 1 });
      else (entries[0].data.refs as string[]).push(missing);
      const report = validateContent({ entries, tables: [{ source: 'tables/t.json', data: { schemaVersion: 1, id: 'tbl_all', entries: tableEntries } }] });
      return !report.valid && report.issues.some((i) => i.code === 'DANGLING_REF' && i.message.includes(missing));
    }));
  });

  it('injected duplicate IDs are always reported', async () => {
    await check('validator.duplicates', fc.property(fc.uniqueArray(idArb, { minLength: 1, maxLength: 6 }), fc.nat(), (ids, n) => {
      const dup = ids[n % ids.length];
      const entries = [...baseEntries(ids), { source: 'entries/dup.json', data: { schemaVersion: 1, id: dup, kind: 'item', name: 'Dup', refs: [] } }];
      const report = validateContent({ entries, tables: [{ source: 'tables/t.json', data: { schemaVersion: 1, id: 'tbl_all', entries: ids.map((id) => ({ refId: id, weight: 1, cost: 1 })) } }] });
      return !report.valid && report.issues.some((i) => i.code === 'DUPLICATE_ID');
    }));
  });

  it('injected missing asset references are always reported', async () => {
    await check('validator.missingAsset', fc.property(fc.uniqueArray(idArb, { minLength: 1, maxLength: 6 }), idArb, idArb, (ids, asset, missing) => {
      fc.pre(asset !== missing);
      const entries = baseEntries(ids).map((e, i) => (i === 0 ? { ...e, data: { ...e.data, assetId: missing } } : { ...e, data: { ...e.data, assetId: asset } }));
      const report = validateContent({
        entries,
        tables: [{ source: 'tables/t.json', data: { schemaVersion: 1, id: 'tbl_all', entries: ids.map((id) => ({ refId: id, weight: 1, cost: 1 })) } }],
        assetManifest: { source: 'assets/manifest.json', data: { schemaVersion: 1, assets: [{ id: asset, kind: 'data', path: 'a.json' }] } },
      });
      return !report.valid && report.issues.some((i) => i.code === 'MISSING_ASSET_REF' && i.message.includes(missing));
    }));
  });

  it('entries not referenced by any table or entry are reported unreachable', async () => {
    await check('validator.unreachable', fc.property(fc.uniqueArray(idArb, { minLength: 2, maxLength: 6 }), (ids) => {
      const entries = baseEntries(ids);
      const referenced = ids.slice(1);
      const report = validateContent({ entries, tables: [{ source: 'tables/t.json', data: { schemaVersion: 1, id: 'tbl_all', entries: referenced.map((id) => ({ refId: id, weight: 1, cost: 1 })) } }] });
      return report.issues.some((i) => i.code === 'UNREACHABLE_ENTRY' && i.message.includes(`"${ids[0]}"`));
    }));
  });

  it('effects whose block kinds are missing from the block registry are reported as missing text templates', async () => {
    await check('validator.missingTemplate', fc.property(effectArb, idArb, (effect, id) => {
      const EmptyRegistry = createDefaultBlockRegistry().constructor as new () => ReturnType<typeof createDefaultBlockRegistry>;
      const report = validateContent({
        entries: [{ source: 'entries/e.json', data: { schemaVersion: 1, id, kind: 'item', name: 'E', effects: [effect] } }],
        tables: [{ source: 'tables/t.json', data: { schemaVersion: 1, id: 'tbl_1', entries: [{ refId: id, weight: 1, cost: 1 }] } }],
        blockRegistry: new EmptyRegistry(),
      });
      return !report.valid && report.issues.some((i) => i.code === 'MISSING_TEXT_TEMPLATE');
    }));
  });

  it('schema-invalid entries are reported as SCHEMA_ERROR and never crash the validator', async () => {
    await check('validator.schemaError', fc.property(invalidArbFromZod(ContentEntrySchema), (bad) => {
      const report = validateContent({ entries: [{ source: 'entries/bad.json', data: bad }], tables: [] });
      return !report.valid && report.issues.some((i) => i.code === 'SCHEMA_ERROR');
    }));
  });

  it('validation is deterministic and issue counts match the summary', async () => {
    await check('validator.deterministic', fc.property(fc.array(fc.oneof(entryArb, invalidArbFromZod(ContentEntrySchema)), { maxLength: 5 }), (datas) => {
      const input = { entries: datas.map((data, i) => ({ source: `entries/${i}.json`, data })), tables: [] };
      const a = validateContent(input);
      const b = validateContent(input);
      return JSON.stringify(a) === JSON.stringify(b) && a.summary.errorCount === a.issues.filter((i) => i.severity === 'error').length && a.valid === (a.summary.errorCount === 0);
    }));
  });
});
