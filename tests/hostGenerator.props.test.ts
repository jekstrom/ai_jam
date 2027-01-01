/**
 * ENG-03 property tests: seeded host generator (core + host.generate tool).
 *
 * Verifies SLICE.md §5.4, §8.1 ENG-03, and §10 invariants:
 * - Same (seed, index) always generates the exact same host.
 * - 3 candidates from the same seed always have distinct full names.
 * - Reads ONLY content tables and entries (changing tables changes output, missing table fails).
 * - Host HP reflects class HP + boon/flaw host_hp deltas, clamped to >= 1.
 * - Host generation never perturbs dice/offers/rooms streams.
 * - `host.generate` CLI/MCP registry tool matches core output exactly.
 */
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { ContentEntrySchema, WeightedTableSchema } from '../src/content/schemas.ts';
import {
  GeneratedHostSchema,
  REQUIRED_HOST_TABLES,
  createRunStreams,
  generateHost,
  generateHostCandidates,
  type HostEntryLike,
  type HostGeneratorContent,
  type HostTableLike,
} from '../src/game/core/index.ts';
import { loadContentSources } from '../tools/core/contentStore.ts';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const registry = createDefaultToolRegistry();
const toolCtx = createDefaultToolContext({ repoRoot });

let liveContent: HostGeneratorContent;

beforeAll(async () => {
  const sources = await loadContentSources(toolCtx.contentDir);
  const tablesById: Record<string, HostTableLike> = {};
  const entriesById: Record<string, HostEntryLike> = {};

  for (const raw of sources.tables) {
    const parsed = WeightedTableSchema.parse(raw.data);
    tablesById[parsed.id] = parsed;
  }
  for (const raw of sources.entries) {
    const parsed = ContentEntrySchema.parse(raw.data);
    entriesById[parsed.id] = parsed;
  }
  liveContent = { tablesById, entriesById };
});

describe('ENG-03 seeded host generator', () => {
  it('generates identical hosts for identical (seed, index) and distinct names across 3 candidates', async () => {
    await check(
      'hostGenerator.determinismAndUniqueNames',
      fc.property(
        fc.oneof(fc.integer({ min: -100_000, max: 100_000 }), fc.string({ minLength: 1, maxLength: 24 })),
        fc.integer({ min: 0, max: 50 }),
        (seed, index) => {
          const singleA = generateHost(seed, index, liveContent);
          const singleB = generateHost(seed, index, liveContent);
          expect(GeneratedHostSchema.parse(singleA)).toEqual(singleB);

          const batchA = generateHostCandidates(seed, 3, liveContent);
          const batchB = generateHostCandidates(seed, 3, liveContent);
          expect(batchA).toEqual(batchB);
          expect(batchA.length).toBe(3);

          const uniqueNames = new Set(batchA.map((h) => h.name));
          expect(uniqueNames.size).toBe(3);

          // Every generated host obeys class/trait HP math and table membership.
          for (const host of batchA) {
            expect(host.hp).toBe(host.maxHp);
            expect(host.hp).toBeGreaterThanOrEqual(1);
            expect(host.level).toBe(1);
            expect(host.xp).toBe(0);
            expect(host.traits.map((t) => t.kind)).toEqual(['boon', 'flaw']);

            const classEntry = liveContent.entriesById[host.classEntryId];
            expect(classEntry?.hostClass).toBeDefined();
            let expectedHp = classEntry!.hostClass!.hp;
            for (const trait of host.traits) {
              const mod = liveContent.entriesById[trait.id]?.hostPart?.modifier;
              if (mod?.kind === 'host_hp' && typeof mod.amount === 'number') {
                expectedHp += mod.amount;
              }
            }
            expect(host.maxHp).toBe(Math.max(1, expectedHp));
            expect(host.parryStyle).toBe(classEntry!.hostClass!.parryStyle);
            expect(host.trayBonus).toBe(classEntry!.hostClass!.trayBonus);
            expect(host.classPassive).toBe(classEntry!.hostClass!.passive);
          }

          // Stream isolation: dice stream output is unaffected by host generation.
          const streamsBefore = createRunStreams(seed);
          const rollBefore = streamsBefore.dice.intRange(1, 6);
          generateHostCandidates(seed, 3, liveContent);
          const streamsAfter = createRunStreams(seed);
          expect(streamsAfter.dice.intRange(1, 6)).toBe(rollBefore);
        },
      ),
    );
  });

  it('reads exclusively from content tables (fails on missing table, reflects custom table edits)', () => {
    for (const tableId of REQUIRED_HOST_TABLES) {
      const strippedTables = { ...liveContent.tablesById };
      delete strippedTables[tableId];
      expect(() => generateHost(7, 0, { tablesById: strippedTables, entriesById: liveContent.entriesById })).toThrow(
        tableId,
      );
    }

    // Custom table restricting class strictly to ranger and first name strictly to Tamsin.
    const customTables: Record<string, HostTableLike> = {
      ...liveContent.tablesById,
      host_classes: { id: 'host_classes', entries: [{ refId: 'host_class_ranger', weight: 1 }] },
      host_names_first: { id: 'host_names_first', entries: [{ refId: 'name_first_tamsin', weight: 1 }] },
    };
    const host = generateHost(42, 0, { tablesById: customTables, entriesById: liveContent.entriesById });
    expect(host.classId).toBe('ranger');
    expect(host.firstName).toBe('Tamsin');
    expect(host.parryStyle).toBe('parry_deflect');
    expect(host.trayBonus).toBe('tray_ranger_steady_guard');
    expect(host.classPassive).toBe('passive_ranger_watchful');
  });

  it('exposes host.generate through the tool registry matching pure core output', async () => {
    const res3 = await registry.invoke('host.generate', { seed: 7 }, toolCtx);
    expect(res3.ok).toBe(true);
    if (!res3.ok) return;
    const data3 = res3.data as { seed: number; startIndex: number; count: number; hosts: unknown[] };
    expect(data3.seed).toBe(7);
    expect(data3.startIndex).toBe(0);
    expect(data3.count).toBe(3);
    expect(data3.hosts).toEqual(generateHostCandidates(7, 3, liveContent));

    const resSingle = await registry.invoke('host.generate', { seed: 'barrow-seed', index: 4 }, toolCtx);
    expect(resSingle.ok).toBe(true);
    if (!resSingle.ok) return;
    const dataSingle = resSingle.data as { startIndex: number; count: number; hosts: unknown[] };
    expect(dataSingle.startIndex).toBe(4);
    expect(dataSingle.count).toBe(1);
    expect(dataSingle.hosts).toEqual([generateHost('barrow-seed', 4, liveContent)]);
  });
});
