import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  FloorSpecSchema,
  GeneratedFloorSchema,
  PopulatedFloorSchema,
  RoomChunkSchema,
  type FloorSpec,
  type GeneratedFloor,
  type PopulatedFloor,
  type RoomChunk,
} from '../../src/level/schemas.ts';
import { generateFloor, LevelGenerationError } from '../../src/level/generator.ts';
import { populateFloor } from '../../src/level/placement.ts';
import { importLdtkProject, LdtkMappingSchema } from '../../src/level/ldtk.ts';
import { validateLevels } from '../../src/level/validate.ts';
import { ContentIdSchema, TagSchema } from '../../src/content/ids.ts';
import { defineTool, ToolExecutionError, type ToolContext, type ToolRegistry } from '../core/index.ts';
import { countsFromIssues, enforceFailOnInvalid, failOnInvalidField, validationResultFields } from '../core/validation.ts';
import {
  deleteLevelFile,
  levelFilePath,
  loadLevelSources,
  loadTablesAndEntries,
  parseRooms,
  parseSpecs,
  readJsonFile,
  relToRepo,
  resolveInRepo,
  writeBinary,
  writeLevelFile,
  writeTextFile,
} from './store.ts';
import { renderContactSheet, renderFloor } from './render.ts';

const SeedSchema = z.union([z.number().int().min(0), z.string().min(1).max(128)]);

const WriteResultSchema = z.strictObject({
  action: z.enum(['created', 'updated']),
  id: z.string(),
  path: z.string(),
  dryRun: z.boolean(),
  formatted: z.string(),
});

function loadRooms(ctx: ToolContext): RoomChunk[] {
  return parseRooms(loadLevelSources(ctx.contentDir).rooms);
}

function loadSpecs(ctx: ToolContext): FloorSpec[] {
  return parseSpecs(loadLevelSources(ctx.contentDir).specs);
}

function findSpec(ctx: ToolContext, specId: string | undefined, inline: FloorSpec | undefined): FloorSpec {
  if (inline) return inline;
  const specs = loadSpecs(ctx);
  if (specId) {
    const s = specs.find((x) => x.id === specId);
    if (!s) throw new ToolExecutionError('NOT_FOUND', `Floor spec "${specId}" not found`, { path: 'specId' });
    return s;
  }
  if (specs.length === 1) return specs[0];
  throw new ToolExecutionError('INVALID_INPUT', 'Provide specId or an inline spec', {
    path: 'specId',
    details: { availableSpecs: specs.map((s) => s.id) },
  });
}

function resolveRooms(ctx: ToolContext, inline: RoomChunk[] | undefined): RoomChunk[] {
  return inline ?? loadRooms(ctx);
}

function runGenerate(spec: FloorSpec, rooms: RoomChunk[], seed: number | string): GeneratedFloor {
  try {
    return generateFloor(spec, rooms, { seed });
  } catch (err) {
    if (err instanceof LevelGenerationError) {
      throw new ToolExecutionError('VALIDATION_FAILED', err.message, { details: err.details });
    }
    throw err;
  }
}

async function resolveFloor(
  ctx: ToolContext,
  input: { floor?: GeneratedFloor; specId?: string; spec?: FloorSpec; seed?: number | string; rooms?: RoomChunk[] },
): Promise<{ floor: GeneratedFloor; rooms: RoomChunk[]; spec?: FloorSpec }> {
  const rooms = resolveRooms(ctx, input.rooms);
  if (input.floor) return { floor: input.floor, rooms };
  if (input.seed === undefined) {
    throw new ToolExecutionError('INVALID_INPUT', 'Provide either a floor or a seed (with specId/spec)', { path: 'seed' });
  }
  const spec = findSpec(ctx, input.specId, input.spec);
  return { floor: runGenerate(spec, rooms, input.seed), rooms, spec };
}

async function populate(
  ctx: ToolContext,
  floor: GeneratedFloor,
  rooms: RoomChunk[],
  spec: FloorSpec | undefined,
  seed: number | string,
  budget: number | undefined,
): Promise<PopulatedFloor> {
  const { tables, entries } = await loadTablesAndEntries(ctx.contentDir);
  const s = spec ?? loadSpecs(ctx).find((x) => x.id === floor.specId);
  return populateFloor({ floor, rooms, tables, entries, placement: s?.placement, seed, budget });
}

const FloorSourceFields = {
  floor: GeneratedFloorSchema.optional(),
  specId: ContentIdSchema.optional(),
  spec: FloorSpecSchema.optional(),
  seed: SeedSchema.optional(),
  rooms: z.array(RoomChunkSchema).optional(),
};

export function registerLevelTools(registry: ToolRegistry): void {
  // ---- Rooms (JSON authoring without LDtk) ----
  registry.register(
    defineTool({
      name: 'level.room_upsert',
      description: 'Validate and create or update a room chunk as canonical JSON in content/levels/rooms/<id>.json. Supports dryRun.',
      inputSchema: z.strictObject({ room: RoomChunkSchema, dryRun: z.boolean().default(false) }),
      outputSchema: WriteResultSchema,
      errorCodes: ['INVALID_INPUT', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Writing the same room twice yields the identical file.',
      handler: (input, ctx) => {
        const res = writeLevelFile(ctx.repoRoot, ctx.contentDir, 'room', input.room, input.dryRun);
        return { ...res, id: input.room.id, dryRun: input.dryRun };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'level.room_get',
      description: 'Fetch one room chunk by id.',
      inputSchema: z.strictObject({ id: ContentIdSchema }),
      outputSchema: z.strictObject({ room: RoomChunkSchema, path: z.string() }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Read-only.',
      handler: (input, ctx) => {
        const sources = loadLevelSources(ctx.contentDir).rooms;
        const rooms = parseRooms(sources);
        const idx = rooms.findIndex((r) => r.id === input.id);
        if (idx < 0) throw new ToolExecutionError('NOT_FOUND', `Room "${input.id}" not found`, { path: 'id' });
        return { room: rooms[idx], path: sources[idx].source };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'level.room_list',
      description: 'List room chunks, optionally filtered by tag.',
      inputSchema: z.strictObject({ tag: TagSchema.optional() }),
      outputSchema: z.strictObject({
        count: z.number().int().min(0),
        rooms: z.array(
          z.strictObject({
            id: z.string(),
            width: z.number().int(),
            height: z.number().int(),
            tags: z.array(z.string()),
            connectors: z.array(z.string()),
            markerCount: z.number().int().min(0),
            difficulty: z.number(),
            source: z.string().optional(),
          }),
        ),
      }),
      errorCodes: ['INVALID_INPUT', 'VALIDATION_FAILED'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Read-only.',
      handler: (input, ctx) => {
        const rooms = loadRooms(ctx)
          .filter((r) => !input.tag || r.tags.includes(input.tag))
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((r) => ({
            id: r.id,
            width: r.width,
            height: r.height,
            tags: [...r.tags],
            connectors: r.connectors.map((c) => `${c.direction}${c.tags.length ? ':' + c.tags.join('+') : ''}`),
            markerCount: r.markers.length,
            difficulty: r.difficulty,
            ...(r.source ? { source: r.source.path } : {}),
          }));
        return { count: rooms.length, rooms };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'level.room_delete',
      description: 'Delete a room chunk file by id. Supports dryRun.',
      inputSchema: z.strictObject({ id: ContentIdSchema, dryRun: z.boolean().default(false) }),
      outputSchema: z.strictObject({ id: z.string(), deleted: z.boolean(), path: z.string(), dryRun: z.boolean() }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'conditionally-idempotent',
      idempotencyNotes: 'Deleting an existing room succeeds; deleting it again returns NOT_FOUND.',
      handler: (input, ctx) => {
        const res = deleteLevelFile(ctx.repoRoot, ctx.contentDir, 'room', input.id, input.dryRun);
        if (!res.existed) throw new ToolExecutionError('NOT_FOUND', `Room "${input.id}" not found`, { path: 'id' });
        return { id: input.id, deleted: !input.dryRun, path: res.path, dryRun: input.dryRun };
      },
    }),
  );

  // ---- Floor specs ----
  registry.register(
    defineTool({
      name: 'level.spec_upsert',
      description: 'Validate and create or update a floor generator spec in content/levels/specs/<id>.json. Supports dryRun.',
      inputSchema: z.strictObject({ spec: FloorSpecSchema, dryRun: z.boolean().default(false) }),
      outputSchema: WriteResultSchema,
      errorCodes: ['INVALID_INPUT', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Writing the same spec twice yields the identical file.',
      handler: (input, ctx) => {
        const res = writeLevelFile(ctx.repoRoot, ctx.contentDir, 'spec', input.spec, input.dryRun);
        return { ...res, id: input.spec.id, dryRun: input.dryRun };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'level.spec_list',
      description: 'List floor generator specs.',
      inputSchema: z.strictObject({}),
      outputSchema: z.strictObject({ specs: z.array(FloorSpecSchema) }),
      errorCodes: ['INVALID_INPUT', 'VALIDATION_FAILED'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Read-only.',
      handler: (_input, ctx) => ({ specs: loadSpecs(ctx).sort((a, b) => a.id.localeCompare(b.id)) }),
    }),
  );

  // ---- LDtk import ----
  registry.register(
    defineTool({
      name: 'level.import',
      description:
        'Import an LDtk project JSON (.ldtk): each level becomes a room chunk (IntGrid/tile layers, Connector/marker/Trigger entities, level fields tags/difficulty/weight/roomId). Writes rooms unless dryRun or write=false.',
      inputSchema: z.strictObject({
        path: z.string().min(1),
        write: z.boolean().default(true),
        overwrite: z.boolean().default(true),
        mapping: LdtkMappingSchema.partial().optional(),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        path: z.string(),
        dryRun: z.boolean(),
        rooms: z.array(RoomChunkSchema),
        written: z.array(z.strictObject({ id: z.string(), action: z.enum(['created', 'updated', 'skipped']), path: z.string() })),
        issues: z.array(z.strictObject({ level: z.string(), message: z.string(), path: z.string().optional(), severity: z.enum(['error', 'warning']).optional(), code: z.string().optional() })),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'IO_ERROR', 'VALIDATION_FAILED'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Re-importing an unchanged LDtk file rewrites byte-identical room files.',
      handler: async (input, ctx) => {
        const full = resolveInRepo(ctx.repoRoot, input.path);
        const project = readJsonFile(full, `LDtk project "${input.path}"`);
        const result = importLdtkProject(project, {
          sourcePath: relToRepo(ctx.repoRoot, full),
          mapping: input.mapping,
        });
        if (result.rooms.length === 0 && result.issues.length > 0) {
          throw new ToolExecutionError('VALIDATION_FAILED', 'LDtk import produced no rooms', {
            path: 'path',
            details: { issues: result.issues },
          });
        }
        const written: Array<{ id: string; action: 'created' | 'updated' | 'skipped'; path: string }> = [];
        for (const room of result.rooms) {
          const exists = existsSync(levelFilePath(ctx.contentDir, 'room', room.id));
          if (exists && !input.overwrite) {
            written.push({ id: room.id, action: 'skipped', path: relToRepo(ctx.repoRoot, levelFilePath(ctx.contentDir, 'room', room.id)) });
            continue;
          }
          const res = writeLevelFile(ctx.repoRoot, ctx.contentDir, 'room', room, input.dryRun || !input.write);
          written.push({ id: room.id, action: res.action, path: res.path });
        }
        const { tables } = await loadTablesAndEntries(ctx.contentDir);
        const tableIds = new Set(tables.map((t) => t.id as string));
        const tableIssues: Array<{ level: string; message: string; path?: string; severity: 'warning'; code: string }> = [];
        for (const room of result.rooms) {
          room.markers.forEach((m, i) => {
            if (m.tableId && !tableIds.has(m.tableId)) {
              tableIssues.push({ level: room.id, message: `MISSING_TABLE_REF: marker "${m.id}" references missing table "${m.tableId}"`, path: `markers[${i}].tableId`, severity: 'warning', code: 'MISSING_TABLE_REF' });
            }
          });
        }
        return { path: relToRepo(ctx.repoRoot, full), dryRun: input.dryRun, rooms: result.rooms, written, issues: [...result.issues, ...tableIssues] };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'level.watch',
      description:
        'One-shot sync for automation: re-imports every .ldtk file in a directory (default content/levels/ldtk) whose rooms are missing or older than the source. The dev server additionally watches these files live and hot-reloads the game.',
      inputSchema: z.strictObject({
        dir: z.string().min(1).default('content/levels/ldtk'),
        force: z.boolean().default(false),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        dir: z.string(),
        dryRun: z.boolean(),
        files: z.array(
          z.strictObject({
            path: z.string(),
            status: z.enum(['reimported', 'wouldReimport', 'up_to_date', 'failed']),
            rooms: z.array(z.string()),
            issues: z.array(z.string()),
          }),
        ),
      }),
      errorCodes: ['INVALID_INPUT', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Running twice without source changes reports up_to_date the second time.',
      handler: (input, ctx) => {
        const dir = resolveInRepo(ctx.repoRoot, input.dir);
        const files: Array<{ path: string; status: 'reimported' | 'wouldReimport' | 'up_to_date' | 'failed'; rooms: string[]; issues: string[] }> = [];
        if (!existsSync(dir)) return { dir: relToRepo(ctx.repoRoot, dir), dryRun: input.dryRun, files };
        for (const name of readdirSync(dir).filter((f) => f.endsWith('.ldtk')).sort()) {
          const full = join(dir, name);
          const rel = relToRepo(ctx.repoRoot, full);
          let project: unknown;
          try {
            project = readJsonFile(full, rel);
          } catch (err) {
            files.push({ path: rel, status: 'failed', rooms: [], issues: [err instanceof Error ? err.message : String(err)] });
            continue;
          }
          const result = importLdtkProject(project, { sourcePath: rel });
          const srcMtime = statSync(full).mtimeMs;
          const stale =
            input.force ||
            result.rooms.some((r) => {
              const p = levelFilePath(ctx.contentDir, 'room', r.id);
              return !existsSync(p) || statSync(p).mtimeMs < srcMtime;
            });
          const issues = result.issues.map((i) => `${i.level}: ${i.message}`);
          if (result.rooms.length === 0) {
            files.push({ path: rel, status: 'failed', rooms: [], issues });
            continue;
          }
          if (stale) {
            for (const room of result.rooms) writeLevelFile(ctx.repoRoot, ctx.contentDir, 'room', room, input.dryRun);
          }
          files.push({ path: rel, status: stale ? (input.dryRun ? 'wouldReimport' : 'reimported') : 'up_to_date', rooms: result.rooms.map((r) => r.id), issues });
        }
        return { dir: relToRepo(ctx.repoRoot, dir), dryRun: input.dryRun, files };
      },
    }),
  );

  // ---- Generation ----
  registry.register(
    defineTool({
      name: 'level.generate',
      description:
        'Deterministically stitch room chunks into a floor for a seed (critical path from start to end plus branches, connector matching). Returns floor JSON and stats.',
      inputSchema: z.strictObject({
        specId: ContentIdSchema.optional(),
        spec: FloorSpecSchema.optional(),
        seed: SeedSchema,
        rooms: z.array(RoomChunkSchema).optional(),
      }),
      outputSchema: z.strictObject({ floor: GeneratedFloorSchema }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Pure function of spec, rooms and seed.',
      deterministicSeedField: 'seed',
      handler: (input, ctx) => {
        const spec = findSpec(ctx, input.specId, input.spec);
        return { floor: runGenerate(spec, resolveRooms(ctx, input.rooms), input.seed) };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'level.populate',
      description:
        'Populate a generated floor (given directly, or generated from spec + seed) using weighted tables, placement rules and a per-floor difficulty budget. Deterministic.',
      inputSchema: z.strictObject({
        ...FloorSourceFields,
        placementSeed: SeedSchema.optional(),
        budget: z.number().min(0).optional(),
      }),
      outputSchema: z.strictObject({ populated: PopulatedFloorSchema }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Pure function of floor, tables, rules and seed.',
      deterministicSeedField: 'placementSeed',
      handler: async (input, ctx) => {
        const { floor, rooms, spec } = await resolveFloor(ctx, input);
        const seed = input.placementSeed ?? input.seed ?? floor.seed;
        return { populated: await populate(ctx, floor, rooms, spec, seed, input.budget) };
      },
    }),
  );

  // ---- Preview ----
  registry.register(
    defineTool({
      name: 'level.preview',
      description:
        'Render a floor for one seed, or a batch of seeds as a contact sheet plus summary stats (room count distribution, dead ends, budget usage), to PNG headlessly. Supports dryRun.',
      inputSchema: z.strictObject({
        specId: ContentIdSchema.optional(),
        spec: FloorSpecSchema.optional(),
        seed: SeedSchema.optional(),
        seeds: z.array(SeedSchema).max(400).optional(),
        count: z.number().int().min(1).max(400).optional(),
        seedPrefix: z.string().max(64).default('seed'),
        columns: z.number().int().min(1).max(20).default(4),
        tilePx: z.number().int().min(2).max(32).default(6),
        populate: z.boolean().default(true),
        outDir: z.string().min(1).default('captures/levels'),
        rooms: z.array(RoomChunkSchema).optional(),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        dryRun: z.boolean(),
        specId: z.string(),
        files: z.array(z.string()),
        contactSheet: z.string().optional(),
        summaryPath: z.string().optional(),
        floors: z.array(
          z.strictObject({
            seed: SeedSchema,
            ok: z.boolean(),
            error: z.string().optional(),
            roomCount: z.number().int().optional(),
            deadEnds: z.number().int().optional(),
            branchRooms: z.number().int().optional(),
            placements: z.number().int().optional(),
            budgetUsage: z.number().optional(),
            png: z.string().optional(),
          }),
        ),
        summary: z.strictObject({
          attempted: z.number().int(),
          succeeded: z.number().int(),
          failed: z.number().int(),
          roomCountDistribution: z.record(z.string(), z.number().int()),
          meanRooms: z.number(),
          meanDeadEnds: z.number(),
          meanBudgetUsage: z.number(),
        }),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Same inputs produce byte-identical PNGs.',
      deterministicSeedField: 'seed',
      handler: async (input, ctx) => {
        const spec = findSpec(ctx, input.specId, input.spec);
        const rooms = resolveRooms(ctx, input.rooms);
        let seeds: Array<number | string>;
        if (input.seeds) seeds = input.seeds;
        else if (input.count) seeds = Array.from({ length: input.count }, (_, i) => `${input.seedPrefix}-${i + 1}`);
        else if (input.seed !== undefined) seeds = [input.seed];
        else throw new ToolExecutionError('INVALID_INPUT', 'Provide seed, seeds or count', { path: 'seed' });
        resolveInRepo(ctx.repoRoot, input.outDir);

        const files: string[] = [];
        const floors: Array<{
          seed: number | string;
          ok: boolean;
          error?: string;
          roomCount?: number;
          deadEnds?: number;
          branchRooms?: number;
          placements?: number;
          budgetUsage?: number;
          png?: string;
        }> = [];
        const images: Array<{ label: string; image: ReturnType<typeof renderFloor> }> = [];
        const batch = seeds.length > 1;

        for (const seed of seeds) {
          let floor: GeneratedFloor;
          try {
            floor = runGenerate(spec, rooms, seed);
          } catch (err) {
            floors.push({ seed, ok: false, error: err instanceof Error ? err.message : String(err) });
            continue;
          }
          const populated = input.populate ? await populate(ctx, floor, rooms, spec, seed, undefined) : undefined;
          const img = renderFloor(floor, rooms, { tilePx: input.tilePx, populated });
          const safeSeed = String(seed).replace(/[^a-zA-Z0-9_-]+/g, '_');
          const png = `${input.outDir}/${spec.id}-${safeSeed}.png`;
          if (!batch) files.push(writeBinary(ctx.repoRoot, png, img.toPng(), input.dryRun));
          images.push({ label: `${safeSeed} n=${floor.stats.roomCount}`, image: img });
          floors.push({
            seed,
            ok: true,
            roomCount: floor.stats.roomCount,
            deadEnds: floor.stats.deadEnds,
            branchRooms: floor.stats.branchRooms,
            placements: populated?.placements.length,
            budgetUsage: populated?.budget.usage,
            png: batch ? undefined : png,
          });
        }

        let contactSheet: string | undefined;
        let summaryPath: string | undefined;
        const ok = floors.filter((f) => f.ok);
        const dist: Record<string, number> = {};
        for (const f of ok) dist[String(f.roomCount)] = (dist[String(f.roomCount)] ?? 0) + 1;
        const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
        const summary = {
          attempted: floors.length,
          succeeded: ok.length,
          failed: floors.length - ok.length,
          roomCountDistribution: dist,
          meanRooms: mean(ok.map((f) => f.roomCount ?? 0)),
          meanDeadEnds: mean(ok.map((f) => f.deadEnds ?? 0)),
          meanBudgetUsage: mean(ok.map((f) => f.budgetUsage ?? 0)),
        };
        if (batch && images.length > 0) {
          contactSheet = writeBinary(
            ctx.repoRoot,
            `${input.outDir}/${spec.id}-contact-sheet.png`,
            renderContactSheet(images, input.columns).toPng(),
            input.dryRun,
          );
          files.push(contactSheet);
          summaryPath = writeTextFile(
            ctx.repoRoot,
            `${input.outDir}/${spec.id}-summary.json`,
            JSON.stringify({ specId: spec.id, summary, floors }, null, 2) + '\n',
            input.dryRun,
          );
          files.push(summaryPath);
        }
        return {
          dryRun: input.dryRun,
          specId: spec.id,
          files,
          ...(contactSheet ? { contactSheet } : {}),
          ...(summaryPath ? { summaryPath } : {}),
          floors,
          summary,
        };
      },
    }),
  );

  // ---- Validation ----
  registry.register(
    defineTool({
      name: 'level.validate',
      description:
        'Validate room chunks and floor specs: schema, duplicate ids, connectors that can never match, rooms unused by any spec, spawn markers referencing missing tables, unsatisfiable specs.',
      inputSchema: z.strictObject({ unusedRoomSeverity: z.enum(['error', 'warning']).default('warning'), failOnInvalid: failOnInvalidField }),
      outputSchema: z.strictObject({
        ...validationResultFields,
        valid: z.boolean(),
        roomsChecked: z.number().int(),
        specsChecked: z.number().int(),
        issues: z.array(
          z.strictObject({
            code: z.string(),
            severity: z.enum(['error', 'warning']),
            message: z.string(),
            path: z.string(),
            source: z.string().optional(),
          }),
        ),
      }),
      errorCodes: ['INVALID_INPUT', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Read-only.',
      handler: async (input, ctx) => {
        const src = loadLevelSources(ctx.contentDir);
        const { tables } = await loadTablesAndEntries(ctx.contentDir);
        const rep = validateLevels({
          rooms: src.rooms,
          specs: src.specs,
          tableIds: new Set(tables.map((t) => t.id as string)),
          unusedRoomSeverity: input.unusedRoomSeverity,
        });
        const counts = countsFromIssues(rep.issues);
        enforceFailOnInvalid('level.validate', input.failOnInvalid, counts, rep.issues);
        return {
          ...counts,
          valid: !rep.issues.some((i) => i.severity === 'error'),
          roomsChecked: rep.roomsChecked,
          specsChecked: rep.specsChecked,
          issues: rep.issues,
        };
      },
    }),
  );
}
