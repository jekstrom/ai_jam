import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  ContentEntrySchema,
  ContentKindSchema,
  EffectSchema,
  EXPORTED_SCHEMAS,
  WeightedTableSchema,
} from '../../src/content/schemas.ts';
import { ContentIdSchema, TableIdSchema, TagSchema } from '../../src/content/ids.ts';
import { sampleWeightedTable } from '../../src/content/tables.ts';
import { renderEffectText, renderEntryRulesText, renderSliceRulesText } from '../../src/content/text.ts';
import { validateContent } from '../../src/content/validator.ts';
import { countsFromIssues, enforceFailOnInvalid, failOnInvalidField, validationResultFields } from './validation.ts';
import { loadLevelSources } from '../level/store.ts';
import { loadAnimSources } from '../anim/store.ts';
import {
  deleteContentFile,
  formatCanonicalJson,
  loadContentSources,
  writeEntryFile,
  writeTableFile,
} from './contentStore.ts';
import { ReleaseConfigSchema, ReleaseLogSchema } from '../release/schemas.ts';
import { TelemetryConfigSchema, TelemetryEventSchema } from '../../src/systems/telemetrySchema.ts';
import { SweepConfigFileSchema } from '../qa/sweep.ts';
import { ToolRegistry, zodToJsonSchema } from './registry.ts';

const ALL_EXPORTED_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  ...EXPORTED_SCHEMAS,
  'release-config': ReleaseConfigSchema,
  'release-log': ReleaseLogSchema,
  'telemetry-config': TelemetryConfigSchema,
  'telemetry-event': TelemetryEventSchema,
  'sweep-config': SweepConfigFileSchema,
};
import { defineTool, ToolExecutionError } from './types.ts';

const ToolSummaryOutputSchema = z.strictObject({
  name: z.string(),
  description: z.string(),
  sideEffect: z.enum(['read', 'write', 'generate']),
  supportsDryRun: z.boolean(),
  idempotency: z.enum(['idempotent', 'non-idempotent', 'conditionally-idempotent']),
  deterministicSeedField: z.string().optional(),
});

export function registerBuiltinTools(registry: ToolRegistry): void {
  // 1. tool.list
  registry.register(
    defineTool({
      name: 'tool.list',
      description: 'List all registered tools with their side-effect class, dryRun support, and idempotency.',
      inputSchema: z.strictObject({
        namespace: z.string().min(1).optional(),
      }),
      outputSchema: z.strictObject({
        count: z.number().int().min(0),
        tools: z.array(ToolSummaryOutputSchema),
      }),
      errorCodes: ['INVALID_INPUT'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Pure read of the in-memory tool registry.',
      handler: (input) => {
        const all = registry.list();
        const filtered = input.namespace
          ? all.filter((t) => t.name.startsWith(`${input.namespace}.`))
          : all;
        return { count: filtered.length, tools: filtered };
      },
    }),
  );

  // 2. tool.describe
  registry.register(
    defineTool({
      name: 'tool.describe',
      description: 'Return full metadata and JSON Schemas (input and output) for a registered tool.',
      inputSchema: z.strictObject({
        name: z.string().min(1),
      }),
      outputSchema: z.strictObject({
        name: z.string(),
        description: z.string(),
        sideEffect: z.enum(['read', 'write', 'generate']),
        supportsDryRun: z.boolean(),
        idempotency: z.enum(['idempotent', 'non-idempotent', 'conditionally-idempotent']),
        idempotencyNotes: z.string(),
        errorCodes: z.array(z.string()),
        deterministicSeedField: z.string().optional(),
        inputJsonSchema: z.record(z.string(), z.unknown()),
        outputJsonSchema: z.record(z.string(), z.unknown()),
      }),
      errorCodes: ['INVALID_INPUT', 'TOOL_NOT_FOUND'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Pure read of the in-memory tool registry.',
      handler: (input) => {
        const desc = registry.describe(input.name);
        if (!desc) {
          throw new ToolExecutionError('TOOL_NOT_FOUND', `Unknown tool "${input.name}"`, {
            path: 'name',
          });
        }
        return {
          ...desc,
          errorCodes: [...desc.errorCodes],
        };
      },
    }),
  );

  // 3. content.list
  registry.register(
    defineTool({
      name: 'content.list',
      description: 'List content entries and/or weighted tables from the content directory, optionally filtered by kind or tag.',
      inputSchema: z.strictObject({
        recordType: z.enum(['entry', 'table', 'all']).default('all'),
        kind: ContentKindSchema.optional(),
        tag: TagSchema.optional(),
      }),
      outputSchema: z.strictObject({
        entries: z.array(
          z.strictObject({
            id: z.string(),
            kind: ContentKindSchema,
            name: z.string(),
            tags: z.array(z.string()),
            source: z.string(),
          }),
        ),
        tables: z.array(
          z.strictObject({
            id: z.string(),
            tags: z.array(z.string()),
            entryCount: z.number().int().min(0),
            source: z.string(),
          }),
        ),
      }),
      errorCodes: ['INVALID_INPUT', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Reads content files from disk without modifying state.',
      handler: async (input, ctx) => {
        const sources = await loadContentSources(ctx.contentDir);
        const entries: Array<{
          id: string;
          kind: z.infer<typeof ContentKindSchema>;
          name: string;
          tags: string[];
          source: string;
        }> = [];
        const tables: Array<{
          id: string;
          tags: string[];
          entryCount: number;
          source: string;
        }> = [];

        if (input.recordType === 'entry' || input.recordType === 'all') {
          for (const raw of sources.entries) {
            const parsed = ContentEntrySchema.safeParse(raw.data);
            if (!parsed.success) {
              throw new ToolExecutionError(
                'VALIDATION_FAILED',
                `Content entry at ${raw.source} failed schema validation`,
                { path: raw.source },
              );
            }
            const e = parsed.data;
            if (input.kind && e.kind !== input.kind) continue;
            if (input.tag && !e.tags.includes(input.tag)) continue;
            entries.push({
              id: e.id,
              kind: e.kind,
              name: e.name,
              tags: [...e.tags],
              source: raw.source,
            });
          }
        }

        if (input.recordType === 'table' || input.recordType === 'all') {
          for (const raw of sources.tables) {
            const parsed = WeightedTableSchema.safeParse(raw.data);
            if (!parsed.success) {
              throw new ToolExecutionError(
                'VALIDATION_FAILED',
                `Weighted table at ${raw.source} failed schema validation`,
                { path: raw.source },
              );
            }
            const t = parsed.data;
            if (input.tag && !t.tags.includes(input.tag)) continue;
            tables.push({
              id: t.id,
              tags: [...t.tags],
              entryCount: t.entries.length,
              source: raw.source,
            });
          }
        }

        entries.sort((a, b) => a.id.localeCompare(b.id));
        tables.sort((a, b) => a.id.localeCompare(b.id));
        return { entries, tables };
      },
    }),
  );

  // 4. content.get
  registry.register(
    defineTool({
      name: 'content.get',
      description: 'Fetch a single content entry or weighted table by ID, including generated rules text for entries.',
      inputSchema: z.strictObject({
        id: z.string().min(1),
        recordType: z.enum(['entry', 'table']).default('entry'),
      }),
      outputSchema: z.strictObject({
        recordType: z.enum(['entry', 'table']),
        source: z.string(),
        record: z.record(z.string(), z.unknown()),
        rulesText: z.array(z.string()).optional(),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Reads a single record from disk without side effects.',
      handler: async (input, ctx) => {
        const sources = await loadContentSources(ctx.contentDir);
        if (input.recordType === 'entry') {
          for (const raw of sources.entries) {
            const parsed = ContentEntrySchema.safeParse(raw.data);
            if (parsed.success && parsed.data.id === input.id) {
              return {
                recordType: 'entry' as const,
                source: raw.source,
                record: parsed.data as unknown as Record<string, unknown>,
                rulesText: renderEntryRulesText(parsed.data),
              };
            }
          }
        } else {
          for (const raw of sources.tables) {
            const parsed = WeightedTableSchema.safeParse(raw.data);
            if (parsed.success && parsed.data.id === input.id) {
              return {
                recordType: 'table' as const,
                source: raw.source,
                record: parsed.data as unknown as Record<string, unknown>,
              };
            }
          }
        }
        throw new ToolExecutionError(
          'NOT_FOUND',
          `${input.recordType} "${input.id}" not found`,
          { path: 'id' },
        );
      },
    }),
  );

  // 5. content.validate
  registry.register(
    defineTool({
      name: 'content.validate',
      description: 'Validate all content entries, weighted tables, asset manifest, and level rooms/floor specs (content/levels) for schema compliance, unique IDs, references, reachability, asset refs, and text templates.',
      inputSchema: z.strictObject({
        unreachableSeverity: z.enum(['error', 'warning']).default('error'),
        unusedRoomSeverity: z.enum(['error', 'warning']).default('warning'),
        failOnInvalid: failOnInvalidField,
      }),
      outputSchema: z.strictObject({
        ...validationResultFields,
        valid: z.boolean(),
        summary: z.strictObject({
          entriesChecked: z.number().int().min(0),
          tablesChecked: z.number().int().min(0),
          assetsChecked: z.number().int().min(0),
          roomsChecked: z.number().int().min(0).optional(),
          floorSpecsChecked: z.number().int().min(0).optional(),
          rigsChecked: z.number().int().min(0).optional(),
          clipsChecked: z.number().int().min(0).optional(),
          errorCount: z.number().int().min(0),
          warningCount: z.number().int().min(0),
        }),
        issues: z.array(
          z.strictObject({
            code: z.enum([
              'SCHEMA_ERROR',
              'DUPLICATE_ID',
              'DANGLING_REF',
              'UNREACHABLE_ENTRY',
              'MISSING_ASSET_REF',
              'MISSING_TEXT_TEMPLATE',
              'LEVEL_SCHEMA_ERROR',
              'LEVEL_DUPLICATE_ID',
              'UNMATCHABLE_CONNECTOR',
              'UNUSED_ROOM',
              'MISSING_TABLE_REF',
              'MISSING_ROOM_REF',
              'UNSATISFIABLE_SPEC',
              'ANIM_SCHEMA_ERROR',
              'ANIM_VALIDATION_ERROR',
            ]),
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
      idempotencyNotes: 'Read-only validation pass over the content directory.',
      handler: async (input, ctx) => {
        const sources = await loadContentSources(ctx.contentDir);
        const levels = loadLevelSources(ctx.contentDir);
        const anims = loadAnimSources(ctx.contentDir);
        const report = validateContent({
          rigs: anims.rigs,
          clips: anims.clips,
          entries: sources.entries,
          tables: sources.tables,
          assetManifest: sources.assetManifest,
          unreachableSeverity: input.unreachableSeverity,
          rooms: levels.rooms,
          floorSpecs: levels.specs,
          unusedRoomSeverity: input.unusedRoomSeverity,
        });
        const counts = countsFromIssues(report.issues);
        enforceFailOnInvalid('content.validate', input.failOnInvalid, counts, report.issues);
        return { ...counts, ...report };
      },
    }),
  );


const UpsertIssueSchema = z.strictObject({
  code: z.string(),
  severity: z.enum(['warning']),
  message: z.string(),
  path: z.string(),
  source: z.string().optional(),
});

/**
 * Reference checks for a record about to be upserted, evaluated against current content with the
 * record substituted in. Reported as warnings so entries and tables can be added in any order.
 */
async function upsertReferenceIssues(
  contentDir: string,
  recordType: 'entry' | 'table',
  record: { id: string },
): Promise<Array<z.infer<typeof UpsertIssueSchema>>> {
  const sources = await loadContentSources(contentDir);
  const source = `${recordType === 'entry' ? 'entries' : 'tables'}/${record.id}.json`;
  const entries = recordType === 'entry' ? [...sources.entries.filter((e) => e.source !== source), { source, data: record }] : sources.entries;
  const tables = recordType === 'table' ? [...sources.tables.filter((t) => t.source !== source), { source, data: record }] : sources.tables;
  const report = validateContent({
    entries,
    tables,
    assetManifest: sources.assetManifest,
    unreachableSeverity: 'warning',
  });
  const refCodes = new Set(['MISSING_ASSET_REF', 'DANGLING_REF', 'UNREACHABLE_ENTRY']);
  return report.issues
    .filter((i) => refCodes.has(i.code))
    .filter((i) => i.source === source || (recordType === 'entry' && i.code === 'DANGLING_REF' && i.message.includes(`"${record.id}"`)))
    .map((i) => ({ code: i.code, severity: 'warning' as const, message: i.message, path: i.path, ...(i.source ? { source: i.source } : {}) }));
}

  // 6. content.upsert
  registry.register(
    defineTool({
      name: 'content.upsert',
      description: 'Validate and create or update a content entry or weighted table in canonical JSON format. Supports dryRun.',
      // Discriminated on recordType so validation errors name the exact field and problem
      // instead of a bare "Invalid input" from an undiscriminated union.
      inputSchema: z.discriminatedUnion('recordType', [
        z.strictObject({
          recordType: z.literal('entry'),
          record: ContentEntrySchema,
          dryRun: z.boolean().default(false),
        }),
        z.strictObject({
          recordType: z.literal('table'),
          record: WeightedTableSchema,
          dryRun: z.boolean().default(false),
        }),
      ]),
      outputSchema: z.strictObject({
        action: z.enum(['created', 'updated']),
        recordType: z.enum(['entry', 'table']),
        id: z.string(),
        path: z.string(),
        dryRun: z.boolean(),
        formatted: z.string(),
        issues: z.array(UpsertIssueSchema),
      }),
      errorCodes: ['INVALID_INPUT', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Upserting the same validated record produces the identical canonical file on disk.',
      handler: async (input, ctx) => {
        if (input.recordType === 'entry') {
          const parsed = ContentEntrySchema.safeParse(input.record);
          if (!parsed.success) {
            throw new ToolExecutionError(
              'INVALID_INPUT',
              'record does not match ContentEntrySchema for recordType "entry"',
              { path: 'record' },
            );
          }
          const res = writeEntryFile(ctx.contentDir, parsed.data, input.dryRun);
          return {
            action: res.action,
            recordType: 'entry' as const,
            id: parsed.data.id,
            path: res.path,
            dryRun: input.dryRun,
            formatted: res.formatted,
            issues: await upsertReferenceIssues(ctx.contentDir, 'entry', parsed.data),
          };
        }
        const parsed = WeightedTableSchema.safeParse(input.record);
        if (!parsed.success) {
          throw new ToolExecutionError(
            'INVALID_INPUT',
            'record does not match WeightedTableSchema for recordType "table"',
            { path: 'record' },
          );
        }
        const res = writeTableFile(ctx.contentDir, parsed.data, input.dryRun);
        return {
          action: res.action,
          recordType: 'table' as const,
          id: parsed.data.id,
          path: res.path,
          dryRun: input.dryRun,
          formatted: res.formatted,
          issues: await upsertReferenceIssues(ctx.contentDir, 'table', parsed.data),
        };
      },
    }),
  );

  // 7. content.delete
  registry.register(
    defineTool({
      name: 'content.delete',
      description: 'Delete a content entry or weighted table file by ID. Supports dryRun.',
      inputSchema: z.strictObject({
        recordType: z.enum(['entry', 'table']).default('entry'),
        id: z.union([ContentIdSchema, TableIdSchema]),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        deleted: z.boolean(),
        recordType: z.enum(['entry', 'table']),
        id: z.string(),
        path: z.string(),
        dryRun: z.boolean(),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'conditionally-idempotent',
      idempotencyNotes: 'First delete succeeds; subsequent deletes of the same ID return NOT_FOUND.',
      handler: (input, ctx) => {
        const res = deleteContentFile(ctx.contentDir, input.recordType, input.id, input.dryRun);
        if (!res.existed) {
          throw new ToolExecutionError(
            'NOT_FOUND',
            `${input.recordType} "${input.id}" does not exist at ${res.path}`,
            { path: 'id' },
          );
        }
        return {
          deleted: !input.dryRun,
          recordType: input.recordType,
          id: input.id,
          path: res.path,
          dryRun: input.dryRun,
        };
      },
    }),
  );

  // 8. content.renderText
  registry.register(
    defineTool({
      name: 'content.renderText',
      description: 'Render canonical rules text directly from an effect definition or from a stored content entry ID.',
      inputSchema: z
        .strictObject({
          effect: EffectSchema.optional(),
          entryId: ContentIdSchema.optional(),
        })
        .refine((v) => (v.effect !== undefined) !== (v.entryId !== undefined), {
          message: 'Provide exactly one of effect or entryId',
        }),
      outputSchema: z.strictObject({
        lines: z.array(
          z.strictObject({
            effectId: z.string(),
            text: z.string(),
          }),
        ),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Pure deterministic text rendering from block templates.',
      handler: async (input, ctx) => {
        if (input.effect !== undefined) {
          return {
            lines: [
              {
                effectId: input.effect.id,
                text: renderEffectText(input.effect),
              },
            ],
          };
        }
        const sources = await loadContentSources(ctx.contentDir);
        for (const raw of sources.entries) {
          const parsed = ContentEntrySchema.safeParse(raw.data);
          if (parsed.success && parsed.data.id === input.entryId) {
            return {
              lines: renderSliceRulesText(parsed.data)
                .map((text, i) => ({ effectId: 'content_' + (i + 1), text }))
                .concat(parsed.data.effects.map((eff) => ({
                effectId: eff.id,
                text: renderEffectText(eff),
              }))),
            };
          }
        }
        throw new ToolExecutionError('NOT_FOUND', `Entry "${input.entryId}" not found`, {
          path: 'entryId',
        });
      },
    }),
  );

  // 9. table.sample
  registry.register(
    defineTool({
      name: 'table.sample',
      description: 'Deterministically sample entries from a weighted table (by ID or inline) using a seed, optional count, difficulty budget, and tier.',
      inputSchema: z.strictObject({
        tableId: TableIdSchema.optional(),
        table: WeightedTableSchema.optional(),
        seed: z.union([z.number().int(), z.string().min(1)]),
        count: z.number().int().min(1).max(1000).optional(),
        budget: z.number().min(0).finite().optional(),
        tier: z.number().int().min(0).optional(),
        allowDuplicates: z.boolean().default(true),
      }).refine((val) => val.tableId !== undefined || val.table !== undefined, {
        message: 'Provide either tableId or inline table',
        path: ['tableId'],
      }),
      outputSchema: z.strictObject({
        tableId: z.string(),
        seedUsed: z.number().int(),
        picks: z.array(
          z.strictObject({
            refId: z.string(),
            cost: z.number(),
            weight: z.number(),
            entryExists: z.boolean(),
          }),
        ),
        totalCost: z.number(),
        remainingBudget: z.number().nullable(),
        missingEntries: z.array(z.string()).describe('Distinct picked refIds with no file in content/entries/.'),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Deterministic for a given table definition and seed.',
      deterministicSeedField: 'seed',
      handler: async (input, ctx) => {
        let targetTable = input.table;
        if (!targetTable && input.tableId) {
          const sources = await loadContentSources(ctx.contentDir);
          for (const raw of sources.tables) {
            const parsed = WeightedTableSchema.safeParse(raw.data);
            if (parsed.success && parsed.data.id === input.tableId) {
              targetTable = parsed.data;
              break;
            }
          }
          if (!targetTable) {
            throw new ToolExecutionError('NOT_FOUND', `Table "${input.tableId}" not found`, {
              path: 'tableId',
            });
          }
        }
        if (!targetTable) {
          throw new ToolExecutionError('INVALID_INPUT', 'Provide either tableId or inline table');
        }
        const sampled = sampleWeightedTable(targetTable, {
          seed: input.seed,
          count: input.count,
          budget: input.budget,
          tier: input.tier,
          allowDuplicates: input.allowDuplicates,
        });
        const picks = sampled.picks.map((p) => ({ ...p, entryExists: existsSync(join(ctx.contentDir, 'entries', `${p.refId}.json`)) }));
        const missingEntries = [...new Set(picks.filter((p) => !p.entryExists).map((p) => p.refId))].sort();
        return { ...sampled, picks, missingEntries };
      },
    }),
  );

  // 10. schema.export
  registry.register(
    defineTool({
      name: 'schema.export',
      description: 'Export JSON Schema files from Zod definitions into schemas/*.schema.json and report any drift. Supports dryRun.',
      inputSchema: z.strictObject({
        dryRun: z.boolean().default(false),
        only: z.array(z.string().min(1)).optional(),
      }),
      outputSchema: z.strictObject({
        dryRun: z.boolean(),
        inSync: z.boolean(),
        files: z.array(
          z.strictObject({
            name: z.string(),
            path: z.string(),
            status: z.enum(['unchanged', 'created', 'updated', 'drifted', 'missing']),
          }),
        ),
      }),
      errorCodes: ['INVALID_INPUT', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Re-exporting from unchanged Zod schemas produces byte-identical JSON Schema files.',
      handler: (input, ctx) => {
        const names = input.only
          ? input.only.filter((n) => n in ALL_EXPORTED_SCHEMAS)
          : Object.keys(ALL_EXPORTED_SCHEMAS).sort();

        if (!input.dryRun) {
          mkdirSync(ctx.schemasDir, { recursive: true });
        }

        const files: Array<{
          name: string;
          path: string;
          status: 'unchanged' | 'created' | 'updated' | 'drifted' | 'missing';
        }> = [];
        let inSync = true;

        for (const name of names) {
          const schema = ALL_EXPORTED_SCHEMAS[name];
          const jsonSchema = {
            $id: `https://ai-jam.local/schemas/${name}.schema.json`,
            ...zodToJsonSchema(schema),
          };
          const formatted = formatCanonicalJson(jsonSchema);
          const relPath = `schemas/${name}.schema.json`;
          const fullPath = join(ctx.schemasDir, `${name}.schema.json`);
          const existed = existsSync(fullPath);
          const existingContent = existed ? readFileSync(fullPath, 'utf8') : null;

          if (existingContent === formatted) {
            files.push({ name, path: relPath, status: 'unchanged' });
            continue;
          }

          inSync = false;
          if (input.dryRun) {
            files.push({ name, path: relPath, status: existed ? 'drifted' : 'missing' });
          } else {
            writeFileSync(fullPath, formatted, 'utf8');
            files.push({ name, path: relPath, status: existed ? 'updated' : 'created' });
          }
        }

        return {
          dryRun: input.dryRun,
          inSync: input.dryRun ? inSync : true,
          files,
        };
      },
    }),
  );
}
