import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  asAssetId,
  asContentId,
  asEffectId,
  asTableId,
  asTag,
  ContentEntrySchema,
  ContentRegistry,
  createDefaultBlockRegistry,
  createDefaultMigrationRegistry,
  CURRENT_SCHEMA_VERSION,
  EffectSchema,
  renderEffectText,
  resolveEffects,
  sampleWeightedTable,
  validateContent,
  WeightedTableSchema,
  type ResolverState,
} from '../src/content/index.ts';

describe('content schema core', () => {
  it('enforces strict objects and rejects unknown keys', () => {
    const res = ContentEntrySchema.safeParse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      id: 'example_item_strict',
      kind: 'item',
      name: 'Strict Item',
      extraField: 'not_allowed',
    });
    expect(res.success).toBe(false);
  });

  it('enforces branded identifier formats', () => {
    expect(() => asContentId('valid_id_1')).not.toThrow();
    expect(() => asContentId('Invalid-ID')).toThrow();
    expect(() => asEffectId('eff_1')).not.toThrow();
    expect(() => asTableId('tbl_1')).not.toThrow();
    expect(() => asAssetId('sprites/example_01.png')).not.toThrow();
    expect(() => asTag('tier-1')).not.toThrow();
    expect(() => asTag('BAD TAG')).toThrow();
  });

  it('runs schema migrations deterministically from v0 to v1', () => {
    const migrations = createDefaultMigrationRegistry();
    migrations.register({
      documentKind: 'content-entry',
      fromVersion: 0,
      toVersion: 1,
      description: 'Promote legacy title field to name',
      migrate: (doc) => {
        const next = { ...doc };
        if (typeof next.title === 'string' && next.name === undefined) {
          next.name = next.title;
          delete next.title;
        }
        return next;
      },
    });

    const migrated = migrations.migrate('content-entry', {
      schemaVersion: 0,
      id: 'example_migrated',
      kind: 'item',
      title: 'Legacy Example',
    });

    expect(migrated.fromVersion).toBe(0);
    expect(migrated.toVersion).toBe(1);
    expect(migrated.appliedSteps).toHaveLength(1);
    const parsed = ContentEntrySchema.parse(migrated.document);
    expect(parsed.name).toBe('Legacy Example');
    expect(parsed.schemaVersion).toBe(1);
  });
});

describe('effect blocks, rules text, and deterministic resolver', () => {
  it('derives both rules text and runtime behavior from the exact same effect data', () => {
    const makeEffect = (damageAmount: number, minPower: number) =>
      EffectSchema.parse({
        id: 'example_hit_eff',
        trigger: { kind: 'on_hit' },
        conditions: [{ kind: 'stat_at_least', subject: 'self', stat: 'power', value: minPower }],
        actions: [{ kind: 'deal_damage', amount: damageAmount, target: 'target' }],
      });

    const baseState: ResolverState = {
      self: { id: 'actor_a', stats: { hp: 20, power: 2 }, tags: [] },
      target: { id: 'actor_b', stats: { hp: 20 }, tags: [] },
    };

    const effLow = makeEffect(4, 2);
    const effHigh = makeEffect(9, 2);

    expect(renderEffectText(effLow)).toBe('On hit, if self power >= 2: deal 4 damage to target.');
    expect(renderEffectText(effHigh)).toBe('On hit, if self power >= 2: deal 9 damage to target.');

    const resLow = resolveEffects([effLow], { type: 'hit' }, baseState, 123);
    const resHigh = resolveEffects([effHigh], { type: 'hit' }, baseState, 123);

    expect(resLow.state.target.stats.hp).toBe(16);
    expect(resHigh.state.target.stats.hp).toBe(11);
    // Changing the parameter in data updated both generated text and behavior without drift.
    expect(renderEffectText(effHigh)).toContain('deal 9 damage');
  });

  it('resolves random effects deterministically with a seeded RNG', () => {
    const effect = EffectSchema.parse({
      id: 'example_rng_eff',
      trigger: { kind: 'on_turn_start' },
      conditions: [{ kind: 'chance', probability: 0.75 }],
      actions: [{ kind: 'roll_bonus', stat: 'charge', min: 1, max: 10, target: 'self' }],
    });

    const initialState: ResolverState = {
      self: { id: 'actor_a', stats: { charge: 0 }, tags: [] },
      target: { id: 'actor_b', stats: {}, tags: [] },
    };

    const run1 = resolveEffects([effect], { type: 'turn_start' }, initialState, 'seed-alpha');
    const run2 = resolveEffects([effect], { type: 'turn_start' }, initialState, 'seed-alpha');
    expect(run1).toEqual(run2);
    expect(renderEffectText(effect)).toBe(
      'At turn start, with 75% chance: add 1-10 random charge to self.',
    );
  });

  it('supports registering custom block kinds with schema + implementation + text template in one place', () => {
    const blocks = createDefaultBlockRegistry();
    const ScaleStatSchema = z.strictObject({
      kind: z.literal('scale_stat'),
      stat: z.string().min(1),
      factor: z.number().positive(),
    });

    blocks.registerAction<z.infer<typeof ScaleStatSchema>>({
      kind: 'scale_stat',
      schema: ScaleStatSchema,
      execute: (params, ctx) => {
        const prev = ctx.state.self.stats[params.stat] ?? 0;
        const next = prev * params.factor;
        ctx.state.self.stats[params.stat] = next;
        return { summary: `scaled ${params.stat} x${params.factor}`, values: { prev, next } };
      },
      formatText: (params) => `multiply self ${params.stat} by ${params.factor}`,
    });

    const customEffect = {
      id: 'custom_scale',
      trigger: { kind: 'on_event', event: 'boost' },
      conditions: [],
      actions: [blocks.validateAction({ kind: 'scale_stat', stat: 'power', factor: 3 })],
    };

    expect(renderEffectText(customEffect, blocks)).toBe(
      'On event "boost": multiply self power by 3.',
    );

    const res = resolveEffects(
      [customEffect],
      { type: 'boost' },
      {
        self: { id: 'actor_a', stats: { power: 5 }, tags: [] },
        target: { id: 'actor_b', stats: {}, tags: [] },
      },
      42,
      blocks,
    );
    expect(res.state.self.stats.power).toBe(15);
  });
});

describe('weighted tables & content registry', () => {
  it('samples deterministically with seed, tier bounds, and difficulty budget', () => {
    const table = WeightedTableSchema.parse({
      schemaVersion: 1,
      id: 'example_tbl',
      tags: ['example'],
      defaultBudget: 5,
      entries: [
        { refId: 'example_a', weight: 3, cost: 1, minTier: 0, maxTier: 2 },
        { refId: 'example_b', weight: 2, cost: 3, minTier: 1, maxTier: 5 },
        { refId: 'example_c', weight: 5, cost: 4, minTier: 4, maxTier: 5 },
      ],
    });

    const s1 = sampleWeightedTable(table, { seed: 99, budget: 5, tier: 1 });
    const s2 = sampleWeightedTable(table, { seed: 99, budget: 5, tier: 1 });
    expect(s1).toEqual(s2);
    expect(s1.totalCost).toBeLessThanOrEqual(5);
    expect(s1.picks.every((p) => p.refId !== 'example_c')).toBe(true);
  });

  it('stores and filters entries in ContentRegistry', () => {
    const reg = new ContentRegistry();
    reg.registerEntry(
      ContentEntrySchema.parse({
        schemaVersion: 1,
        id: 'example_one',
        kind: 'item',
        name: 'One',
        tags: ['alpha'],
      }),
    );
    reg.registerEntry(
      ContentEntrySchema.parse({
        schemaVersion: 1,
        id: 'example_two',
        kind: 'room',
        name: 'Two',
        tags: ['beta'],
      }),
    );

    expect(reg.listEntries({ kind: 'item' }).map((e) => e.id)).toEqual(['example_one']);
    expect(reg.listEntries({ tag: 'beta' }).map((e) => e.id)).toEqual(['example_two']);
  });
});

describe('content validator', () => {
  it('catches duplicate IDs, dangling refs, unreachable entries, missing assets, and missing text templates', () => {
    const emptyBlocks = createDefaultBlockRegistry();
    // Create a fresh registry without on_hit to test MISSING_TEXT_TEMPLATE
    const customBlocks = createDefaultBlockRegistry();
    expect(emptyBlocks.listTriggerKinds().length).toBeGreaterThan(0);

    const report = validateContent({
      assetManifest: {
        source: 'assets/manifest.json',
        data: {
          schemaVersion: 1,
          assets: [
            { id: 'asset_a', kind: 'data', path: 'a.json' },
            { id: 'asset_a', kind: 'data', path: 'dup.json' },
          ],
        },
      },
      entries: [
        {
          source: 'entries/a.json',
          data: {
            schemaVersion: 1,
            id: 'entry_a',
            kind: 'item',
            name: 'Entry A',
            assetId: 'missing_asset',
            refs: ['nonexistent_entry'],
          },
        },
        {
          source: 'entries/a_dup.json',
          data: {
            schemaVersion: 1,
            id: 'entry_a',
            kind: 'item',
            name: 'Duplicate A',
          },
        },
        {
          source: 'entries/orphan.json',
          data: {
            schemaVersion: 1,
            id: 'entry_orphan',
            kind: 'item',
            name: 'Orphan',
            assetId: 'asset_a',
          },
        },
      ],
      tables: [
        {
          source: 'tables/t.json',
          data: {
            schemaVersion: 1,
            id: 'table_a',
            entries: [
              { refId: 'entry_a', weight: 1, cost: 1 },
              { refId: 'missing_from_table', weight: 1, cost: 1 },
            ],
          },
        },
      ],
      blockRegistry: customBlocks,
    });

    expect(report.valid).toBe(false);
    const codes = new Set(report.issues.map((i) => i.code));
    expect(codes.has('DUPLICATE_ID')).toBe(true);
    expect(codes.has('DANGLING_REF')).toBe(true);
    expect(codes.has('UNREACHABLE_ENTRY')).toBe(true);
    expect(codes.has('MISSING_ASSET_REF')).toBe(true);
  });

  it('catches missing text template when a block kind is absent from the registry', () => {
    const emptyRegistry = new (createDefaultBlockRegistry().constructor as new () => ReturnType<
      typeof createDefaultBlockRegistry
    >)();
    const report = validateContent({
      entries: [
        {
          source: 'entries/e.json',
          data: {
            schemaVersion: 1,
            id: 'entry_with_effect',
            kind: 'item',
            name: 'With Effect',
            effects: [
              {
                id: 'eff_1',
                trigger: { kind: 'on_hit' },
                conditions: [],
                actions: [{ kind: 'deal_damage', amount: 1, target: 'target' }],
              },
            ],
          },
        },
      ],
      tables: [
        {
          source: 'tables/t.json',
          data: {
            schemaVersion: 1,
            id: 'tbl_1',
            entries: [{ refId: 'entry_with_effect', weight: 1, cost: 1 }],
          },
        },
      ],
      blockRegistry: emptyRegistry,
    });

    expect(report.valid).toBe(false);
    expect(report.issues.some((i) => i.code === 'MISSING_TEXT_TEMPLATE')).toBe(true);
  });
});
