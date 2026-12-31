import { mkdtempSync, readFileSync, existsSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { generateFloor, reachableInstances } from '../src/level/generator.ts';
import { populateFloor } from '../src/level/placement.ts';
import { importLdtkProject } from '../src/level/ldtk.ts';
import { FloorSpecSchema, RoomChunkSchema, type RoomChunk } from '../src/level/schemas.ts';
import { validateContent } from '../src/content/validator.ts';
import { WeightedTableSchema } from '../src/content/schemas.ts';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';
import { loadLevelSources, parseRooms, parseSpecs } from '../tools/level/store.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const contentDir = join(repoRoot, 'content');

function fixtures(): { rooms: RoomChunk[]; spec: ReturnType<typeof FloorSpecSchema.parse> } {
  const src = loadLevelSources(contentDir);
  return { rooms: parseRooms(src.rooms), spec: parseSpecs(src.specs).find((s) => s.id === 'test_floor')! };
}

function tempRepo(): { repoRoot: string; contentDir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'ai-jam-levels-'));
  cpSync(contentDir, join(dir, 'content'), { recursive: true });
  return { repoRoot: dir, contentDir: join(dir, 'content') };
}

describe('level schemas', () => {
  it('accepts the neutral room fixtures and rejects inconsistent layers', () => {
    const { rooms } = fixtures();
    expect(rooms.length).toBeGreaterThanOrEqual(4);
    const bad = { ...rooms[0], layers: [{ ...rooms[0].layers[0], data: [0] }] };
    expect(RoomChunkSchema.safeParse(bad).success).toBe(false);
    const unknown = { ...rooms[0], surprise: true };
    expect(RoomChunkSchema.safeParse(unknown).success).toBe(false);
  });
});

describe('generator', () => {
  it('is deterministic for the same seed and varies across seeds', () => {
    const { rooms, spec } = fixtures();
    for (const seed of ['a', 'b', 7, 42]) {
      const f1 = generateFloor(spec, rooms, { seed });
      const f2 = generateFloor(spec, [...rooms].reverse(), { seed });
      expect(JSON.stringify(f1)).toBe(JSON.stringify(f2));
    }
    const layouts = new Set(Array.from({ length: 12 }, (_, i) => JSON.stringify(generateFloor(spec, rooms, { seed: i }).rooms)));
    expect(layouts.size).toBeGreaterThan(1);
  });

  it('produces reachable floors honouring constraints for many seeds', () => {
    const { rooms, spec } = fixtures();
    for (let seed = 0; seed < 60; seed++) {
      const floor = generateFloor(spec, rooms, { seed });
      expect(floor.stats.roomCount).toBeGreaterThanOrEqual(spec.minRooms);
      expect(floor.stats.roomCount).toBeLessThanOrEqual(spec.maxRooms);
      expect(reachableInstances(floor).size).toBe(floor.rooms.length);
      const cells = new Set(floor.rooms.map((r) => `${r.gx},${r.gy}`));
      expect(cells.size).toBe(floor.rooms.length);
      expect(floor.rooms.filter((r) => r.role === 'start')).toHaveLength(1);
      const end = floor.rooms.filter((r) => r.role === 'end');
      expect(end).toHaveLength(1);
      expect(end[0].tags).toContain('end');
      expect(floor.rooms.find((r) => r.role === 'start')!.tags).toContain('start');
    }
  });

  it('satisfies required room tags or fails with a structured error', () => {
    const { rooms, spec } = fixtures();
    const required = FloorSpecSchema.parse({ ...spec, requiredRoomTags: ['branch'] });
    for (let seed = 0; seed < 10; seed++) {
      const floor = generateFloor(required, rooms, { seed });
      expect(floor.rooms.some((r) => r.tags.includes('branch'))).toBe(true);
    }
    const impossible = FloorSpecSchema.parse({ ...spec, requiredRoomTags: ['nonexistent'], maxAttempts: 3 });
    expect(() => generateFloor(impossible, rooms, { seed: 1 })).toThrow(/Could not generate/);
  });
});

describe('placement', () => {
  it('is deterministic and respects the floor budget', () => {
    const { rooms, spec } = fixtures();
    const table = WeightedTableSchema.parse(JSON.parse(readFileSync(join(contentDir, 'tables/example_table_a.json'), 'utf8')));
    for (let seed = 0; seed < 15; seed++) {
      const floor = generateFloor(spec, rooms, { seed });
      const a = populateFloor({ floor, rooms, tables: [table], placement: spec.placement, seed });
      const b = populateFloor({ floor, rooms, tables: [table], placement: spec.placement, seed });
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      expect(a.budget.used).toBeLessThanOrEqual(a.budget.total);
      expect(a.placements.length).toBeGreaterThan(0);
    }
  });

  it('honours min distance between placements of a rule', () => {
    const { rooms, spec } = fixtures();
    const table = WeightedTableSchema.parse(JSON.parse(readFileSync(join(contentDir, 'tables/example_table_a.json'), 'utf8')));
    const floor = generateFloor(spec, rooms, { seed: 3 });
    const placement = { budget: 1000, rules: [{ ...spec.placement!.rules[0], minDistance: 1000 }] };
    const res = populateFloor({ floor, rooms, tables: [table], placement, seed: 3 });
    const spawns = res.placements.filter((p) => p.ruleId === 'spawns');
    expect(spawns.length).toBeLessThanOrEqual(1);
    expect(res.unfilled.some((u) => u.reason === 'min_distance')).toBe(true);
  });
});

describe('LDtk import', () => {
  it('converts the neutral example project into room chunks', () => {
    const project = JSON.parse(readFileSync(join(contentDir, 'levels/ldtk/example_neutral.ldtk'), 'utf8'));
    const res = importLdtkProject(project, { sourcePath: 'content/levels/ldtk/example_neutral.ldtk' });
    expect(res.issues).toEqual([]);
    expect(res.rooms.map((r) => r.id)).toEqual(['ldtk_room_a', 'ldtk_room_b']);
    const a = res.rooms[0];
    expect(a.connectors.map((c) => c.direction).sort()).toEqual(['east', 'south']);
    expect(a.markers[0].tableId).toBe('example_table_a');
    expect(res.rooms[1].triggers).toHaveLength(1);
  });

  it('reports malformed projects instead of throwing', () => {
    const res = importLdtkProject({ levels: [{ identifier: 5 }] }, { sourcePath: 'x.ldtk' });
    expect(res.rooms).toEqual([]);
    expect(res.issues.length).toBeGreaterThan(0);
  });
});

describe('level tools', () => {
  it('registers all level tools in the default registry', () => {
    const names = createDefaultToolRegistry().list().map((t) => t.name);
    for (const n of [
      'level.room_upsert', 'level.room_get', 'level.room_list', 'level.room_delete',
      'level.spec_upsert', 'level.spec_list', 'level.import', 'level.watch',
      'level.generate', 'level.populate', 'level.preview', 'level.validate',
    ]) {
      expect(names).toContain(n);
    }
  });

  it('supports JSON room authoring with dryRun', async () => {
    const tmp = tempRepo();
    const registry = createDefaultToolRegistry();
    const ctx = createDefaultToolContext(tmp);
    const { rooms } = fixtures();
    const room = { ...rooms[1], id: 'test_room_copy' };
    const dry = await registry.invoke('level.room_upsert', { room, dryRun: true }, ctx);
    expect(dry.ok).toBe(true);
    expect(existsSync(join(tmp.contentDir, 'levels/rooms/test_room_copy.json'))).toBe(false);
    const wet = await registry.invoke('level.room_upsert', { room }, ctx);
    expect(wet.ok).toBe(true);
    const got = await registry.invoke('level.room_get', { id: 'test_room_copy' }, ctx);
    expect(got.ok && (got.data as { room: { id: string } }).room.id).toBe('test_room_copy');
    const del = await registry.invoke('level.room_delete', { id: 'test_room_copy' }, ctx);
    expect(del.ok).toBe(true);
    const missing = await registry.invoke('level.room_get', { id: 'test_room_copy' }, ctx);
    expect(!missing.ok && missing.error.code).toBe('NOT_FOUND');
  });

  it('imports LDtk, syncs via watch, and refuses paths outside the repo', async () => {
    const tmp = tempRepo();
    const registry = createDefaultToolRegistry();
    const ctx = createDefaultToolContext(tmp);
    const imp = await registry.invoke('level.import', { path: 'content/levels/ldtk/example_neutral.ldtk' }, ctx);
    expect(imp.ok).toBe(true);
    expect(existsSync(join(tmp.contentDir, 'levels/rooms/ldtk_room_a.json'))).toBe(true);
    const watch = await registry.invoke('level.watch', {}, ctx);
    expect(watch.ok && (watch.data as { files: Array<{ status: string }> }).files[0].status).toBe('up_to_date');
    const escape = await registry.invoke('level.import', { path: '../outside.ldtk' }, ctx);
    expect(!escape.ok && escape.error.code).toBe('INVALID_INPUT');
  });

  it('renders previews and a batch contact sheet as valid PNGs', async () => {
    const tmp = tempRepo();
    const registry = createDefaultToolRegistry();
    const ctx = createDefaultToolContext(tmp);
    const single = await registry.invoke('level.preview', { seed: 'x' }, ctx);
    expect(single.ok).toBe(true);
    const batch = await registry.invoke('level.preview', { count: 6, columns: 3 }, ctx);
    expect(batch.ok).toBe(true);
    const again = await registry.invoke('level.preview', { count: 6, columns: 3, dryRun: true }, ctx);
    expect(again.ok).toBe(true);
    const png = readFileSync(join(tmp.repoRoot, 'captures/levels/test_floor-contact-sheet.png'));
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const w = png.readUInt32BE(16);
    const h = png.readUInt32BE(20);
    expect(w).toBeGreaterThan(100);
    // IDAT inflates
    const idatLen = png.readUInt32BE(33);
    expect(inflateSync(png.subarray(41, 41 + idatLen)).length).toBe((w * 4 + 1) * h);
    if (batch.ok && again.ok) {
      expect(JSON.stringify((batch.data as { summary: unknown }).summary)).toBe(JSON.stringify((again.data as { summary: unknown }).summary));
    }
  });
});

describe('level validation integration', () => {
  it('flags unmatchable connectors, unused rooms and missing tables', () => {
    const { rooms, spec } = fixtures();
    const tagged = rooms.map((r) => ({ ...r, connectors: r.connectors.map((c) => ({ ...c, tags: ['plain'] })) }));
    const weird = RoomChunkSchema.parse({
      ...rooms[1],
      id: 'test_room_orphan',
      tags: ['orphan'],
      connectors: [{ id: 'x', direction: 'north', offset: 1, tags: ['sealed_only'] }, { id: 'y', direction: 'west', offset: 1, tags: [] }],
      markers: [{ id: 'm0', kind: 'spawn', x: 1, y: 1, tableId: 'missing_table', tags: [], count: 1 }],
    });
    const report = validateContent({
      entries: [],
      tables: [],
      rooms: [...tagged, weird].map((r) => ({ source: `levels/rooms/${r.id}.json`, data: r })),
      floorSpecs: [{ source: 'levels/specs/test_floor.json', data: spec }],
    });
    const codes = report.issues.map((i) => i.code);
    expect(codes).toContain('UNMATCHABLE_CONNECTOR');
    expect(codes).toContain('UNUSED_ROOM');
    expect(codes).toContain('MISSING_TABLE_REF');
    expect(report.valid).toBe(false);
  });

  it('leaves existing validation unchanged when no level sources are supplied', () => {
    const report = validateContent({ entries: [], tables: [] });
    expect(report.summary.roomsChecked).toBeUndefined();
    expect(report.valid).toBe(true);
  });
});
