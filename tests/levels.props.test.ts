/** Property tests for level tooling: room schemas, seeded floor generation, placement, LDtk import, level validation. */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'vitest';
import * as fc from 'fast-check';
import { connectorsMatch, generateFloor, reachableInstances, LevelGenerationError } from '../src/level/generator.ts';
import { populateFloor } from '../src/level/placement.ts';
import { importLdtkProject } from '../src/level/ldtk.ts';
import { FloorSpecSchema, RoomChunkSchema, type RoomChunk } from '../src/level/schemas.ts';
import { validateContent } from '../src/content/validator.ts';
import { WeightedTableSchema } from '../src/content/schemas.ts';
import { loadLevelSources, parseRooms, parseSpecs } from '../tools/level/store.ts';
import { arbFromZod, invalidArbFromZod } from './support/zodArbitrary.ts';
import { check } from './support/params.ts';

const contentDir = join(resolve(import.meta.dirname, '..'), 'content');
const src = loadLevelSources(contentDir);
const rooms: RoomChunk[] = parseRooms(src.rooms);
const spec = parseSpecs(src.specs).find((s) => s.id === 'test_floor')!;
const table = WeightedTableSchema.parse(JSON.parse(readFileSync(join(contentDir, 'tables/example_table_a.json'), 'utf8')));
const roomById = new Map(rooms.map((r) => [r.id as string, r]));

const seedArb = fc.oneof(fc.integer({ min: 0, max: 0xffffffff }), fc.string({ minLength: 1, maxLength: 12 }));

describe('level schema properties', () => {
  it('generated room chunks parse and survive a JSON round trip', async () => {
    await check('levels.roomSchema', fc.property(arbFromZod(RoomChunkSchema, { maxArrayLength: 3 }), (room) => {
      const a = RoomChunkSchema.safeParse(room);
      if (!a.success) return false;
      const b = RoomChunkSchema.safeParse(JSON.parse(JSON.stringify(a.data)));
      return b.success && JSON.stringify(a.data) === JSON.stringify(b.data);
    }), { numRuns: 50 });
  });

  it('room chunks with a layer whose data length disagrees with width*height are rejected', async () => {
    await check('levels.layerLength', fc.property(fc.constantFrom(...rooms), fc.integer({ min: 1, max: 5 }), (room, extra) => {
      const layer = room.layers[0];
      const bad = { ...room, layers: [{ ...layer, data: [...layer.data, ...new Array<number>(extra).fill(0)] }] };
      return !RoomChunkSchema.safeParse(bad).success;
    }));
  });

  it('rooms with unknown keys are rejected, and arbitrary invalid values fail with structured issues', async () => {
    await check('levels.roomInvalid', fc.property(fc.constantFrom(...rooms), invalidArbFromZod(RoomChunkSchema, { maxArrayLength: 2 }), (room, bad) => {
      if (RoomChunkSchema.safeParse({ ...room, surprise: true }).success) return false;
      const res = RoomChunkSchema.safeParse(bad);
      return !res.success && res.error.issues.length > 0;
    }), { numRuns: 50 });
  });
});

describe('floor generator properties', () => {
  it('is deterministic for the same seed and independent of room input order', async () => {
    await check('levels.determinism', fc.property(seedArb, (seed) => {
      const a = generateFloor(spec, rooms, { seed });
      const b = generateFloor(spec, [...rooms].reverse(), { seed });
      return JSON.stringify(a) === JSON.stringify(b);
    }));
  });

  it('different seeds produce more than one layout', () => {
    const layouts = new Set(Array.from({ length: 24 }, (_, i) => JSON.stringify(generateFloor(spec, rooms, { seed: i }).rooms)));
    if (layouts.size < 2) throw new Error('generator produced a single layout across 24 seeds');
  });

  it('every room is reachable, cells are unique, room count is within bounds, and start/end roles are unique', async () => {
    await check('levels.invariants', fc.property(seedArb, (seed) => {
      const floor = generateFloor(spec, rooms, { seed });
      if (floor.stats.roomCount < spec.minRooms || floor.stats.roomCount > spec.maxRooms) return false;
      if (floor.stats.roomCount !== floor.rooms.length) return false;
      if (reachableInstances(floor).size !== floor.rooms.length) return false;
      const cells = new Set(floor.rooms.map((r) => `${r.gx},${r.gy}`));
      if (cells.size !== floor.rooms.length) return false;
      if (floor.rooms.filter((r) => r.role === 'start').length !== 1) return false;
      const end = floor.rooms.filter((r) => r.role === 'end');
      if (end.length !== 1 || !end[0].tags.includes('end')) return false;
      const ids = floor.rooms.map((r) => r.instanceId);
      return new Set(ids).size === ids.length;
    }));
  });

  it('every connection joins adjacent rooms through matching opposite connectors', async () => {
    const delta: Record<string, [number, number]> = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
    await check('levels.connectors', fc.property(seedArb, (seed) => {
      const floor = generateFloor(spec, rooms, { seed });
      const byInst = new Map(floor.rooms.map((r) => [r.instanceId, r]));
      for (const c of floor.connections) {
        const from = byInst.get(c.from);
        const to = byInst.get(c.to);
        if (!from || !to) return false;
        const [dx, dy] = delta[c.direction];
        if (from.gx + dx !== to.gx || from.gy + dy !== to.gy) return false;
        const fc1 = roomById.get(from.roomId)?.connectors.find((k) => k.id === c.fromConnector);
        const fc2 = roomById.get(to.roomId)?.connectors.find((k) => k.id === c.toConnector);
        if (!fc1 || !fc2) return false;
        if (fc1.direction !== c.direction) return false;
        if (!connectorsMatch(fc1, fc2)) return false;
      }
      return floor.stats.connections === floor.connections.length;
    }));
  });

  it('required room tags are satisfied, or generation fails with a structured error', async () => {
    await check('levels.requiredTags', fc.property(seedArb, fc.constantFrom('branch', 'test', 'nonexistent_tag'), fc.integer({ min: 1, max: 5 }), (seed, tag, attempts) => {
      const required = FloorSpecSchema.parse({ ...spec, requiredRoomTags: [tag], maxAttempts: attempts });
      try {
        const floor = generateFloor(required, rooms, { seed });
        return floor.rooms.some((r) => r.tags.includes(tag));
      } catch (err) {
        // Generation may also fail for unrelated reasons (e.g. maxAttempts exhausted), so any structured failure is acceptable.
        return err instanceof LevelGenerationError;
      }
    }), { numRuns: 40 });
  });
});

describe('placement properties', () => {
  it('is deterministic per seed and never exceeds the floor budget', async () => {
    await check('levels.placement', fc.property(seedArb, fc.option(fc.integer({ min: 0, max: 30 }), { nil: undefined }), (seed, budget) => {
      const floor = generateFloor(spec, rooms, { seed });
      const placement = budget === undefined ? spec.placement : { ...spec.placement!, budget };
      const a = populateFloor({ floor, rooms, tables: [table], placement, seed });
      const b = populateFloor({ floor, rooms, tables: [table], placement, seed });
      if (JSON.stringify(a) !== JSON.stringify(b)) return false;
      if (a.budget.used > a.budget.total) return false;
      const sum = a.placements.reduce((s, p) => s + p.cost, 0);
      if (Math.abs(sum - a.budget.used) > 1e-6) return false;
      if (budget !== undefined && a.budget.total !== budget) return false;
      const instances = new Set(floor.rooms.map((r) => r.instanceId));
      return a.placements.every((p) => instances.has(p.instanceId));
    }), { numRuns: 60 });
  });

  it('respects a large min distance by placing at most one item for that rule', async () => {
    await check('levels.minDistance', fc.property(seedArb, (seed) => {
      const floor = generateFloor(spec, rooms, { seed });
      const placement = { budget: 1000, rules: [{ ...spec.placement!.rules[0], minDistance: 100000 }] };
      const res = populateFloor({ floor, rooms, tables: [table], placement, seed });
      const spawns = res.placements.filter((p) => p.ruleId === 'spawns');
      return spawns.length <= 1;
    }), { numRuns: 40 });
  });
});

describe('LDtk import properties', () => {
  const project = JSON.parse(readFileSync(join(contentDir, 'levels/ldtk/example_neutral.ldtk'), 'utf8')) as unknown;

  it('imports the neutral example deterministically', () => {
    const a = importLdtkProject(project, { sourcePath: 'content/levels/ldtk/example_neutral.ldtk' });
    const b = importLdtkProject(JSON.parse(JSON.stringify(project)), { sourcePath: 'content/levels/ldtk/example_neutral.ldtk' });
    if (a.issues.length !== 0 || JSON.stringify(a) !== JSON.stringify(b)) throw new Error('LDtk import not deterministic or reported issues');
    if (JSON.stringify(a.rooms.map((r) => r.id)) !== JSON.stringify(['ldtk_room_a', 'ldtk_room_b'])) throw new Error('unexpected room ids');
    for (const r of a.rooms) if (!RoomChunkSchema.safeParse(r).success) throw new Error('imported room fails schema');
  });

  it('never throws on arbitrary JSON and reports issues instead', async () => {
    await check('levels.ldtkFuzz', fc.property(fc.oneof(fc.anything(), fc.jsonValue(), fc.dictionary(fc.string(), fc.anything())), (input) => {
      try {
        const res = importLdtkProject(input, { sourcePath: 'x.ldtk' });
        return Array.isArray(res.rooms) && Array.isArray(res.issues) && res.rooms.every((r) => RoomChunkSchema.safeParse(r).success);
      } catch {
        return false;
      }
    }));
  });
});

describe('level validation properties', () => {
  it('unmatchable connectors, unused rooms and missing tables are always reported', async () => {
    await check('levels.validation', fc.property(fc.constantFrom(...rooms), (base) => {
      const tagged = rooms.map((r) => ({ ...r, connectors: r.connectors.map((c) => ({ ...c, tags: ['plain'] })) }));
      const weird = RoomChunkSchema.parse({
        ...base,
        id: 'test_room_orphan',
        tags: ['orphan'],
        connectors: [{ id: 'x', direction: 'north', offset: 0, tags: ['sealed_only'] }, { id: 'y', direction: 'west', offset: 0, tags: [] }],
        markers: [{ id: 'm0', kind: 'spawn', x: 0, y: 0, tableId: 'missing_table', tags: [], count: 1 }],
      });
      const report = validateContent({
        entries: [],
        tables: [],
        rooms: [...tagged, weird].map((r) => ({ source: `levels/rooms/${r.id}.json`, data: r })),
        floorSpecs: [{ source: 'levels/specs/test_floor.json', data: spec }],
      });
      const codes = report.issues.map((i) => i.code);
      return codes.includes('UNMATCHABLE_CONNECTOR') && codes.includes('UNUSED_ROOM') && codes.includes('MISSING_TABLE_REF') && !report.valid;
    }), { numRuns: 10 });
  });

  it('validation without level sources does not report level summary fields', () => {
    const report = validateContent({ entries: [], tables: [] });
    if (report.summary.roomsChecked !== undefined || !report.valid) throw new Error('unexpected level summary');
  });
});
