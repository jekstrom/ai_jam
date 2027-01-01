import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import { registerToolPack, type ToolRegistry } from '../core/index.ts';
import { defineTool, ToolExecutionError } from '../core/types.ts';
import { loadContentSources, writeEntryFile } from '../core/contentStore.ts';
import { resolveRepoPath, toRepoRelative } from '../qa/paths.ts';
import { ContentEntrySchema, ContentKindSchema, type ContentEntry } from '../../src/content/schemas.ts';
import { TagSchema } from '../../src/content/ids.ts';
import { validateContent } from '../../src/content/validator.ts';
import { buildCatalog } from '../../src/dev/catalog/catalogModel.ts';
import { CsvParseError, parseCsv, writeCsv } from './csv.ts';
import { DEFAULT_LIMITS, deriveColumns, diffEntries, entryToRow, rowToEntry, type FieldChange } from './table.ts';

const CatalogEntrySchema = z.strictObject({
  id: z.string(),
  kind: ContentKindSchema,
  name: z.string(),
  tags: z.array(z.string()),
  cost: z.number().nullable(),
  difficulty: z.number().nullable(),
  stats: z.record(z.string(), z.number()),
  refs: z.array(z.string()),
  rulesText: z.array(z.string()),
  asset: z.strictObject({ id: z.string(), kind: z.enum(['image', 'audio', 'data']), path: z.string() }).nullable(),
  source: z.string(),
});

const ColumnSchema = z.strictObject({
  name: z.string(),
  type: z.enum(['string', 'number', 'boolean', 'integer', 'list', 'json']),
});

const LimitsSchema = z.strictObject({
  maxEffects: z.number().int().min(1).max(20).default(DEFAULT_LIMITS.maxEffects),
  maxConditions: z.number().int().min(1).max(20).default(DEFAULT_LIMITS.maxConditions),
  maxActions: z.number().int().min(1).max(20).default(DEFAULT_LIMITS.maxActions),
});

async function loadEntriesWithSource(contentDir: string): Promise<Array<{ source: string; entry: ContentEntry }>> {
  const sources = await loadContentSources(contentDir);
  const out: Array<{ source: string; entry: ContentEntry }> = [];
  for (const raw of sources.entries) {
    const parsed = ContentEntrySchema.safeParse(raw.data);
    if (!parsed.success) {
      throw new ToolExecutionError('VALIDATION_FAILED', `Content entry at ${raw.source} failed schema validation`, { path: raw.source });
    }
    out.push({ source: raw.source, entry: parsed.data });
  }
  return out.sort((a, b) => (a.entry.id < b.entry.id ? -1 : 1));
}

export function registerContentOpsTools(registry: ToolRegistry): void {
  registry.register(
    defineTool({
      name: 'content.catalog',
      description:
        'Return the dev content catalog as JSON: every entry with generated rules text, asset reference, tags, stats, plus available kinds and tags. Same data as the dev catalog page (catalog.html). Filter by kind, tag, or search text.',
      inputSchema: z.strictObject({
        kind: ContentKindSchema.optional(),
        tag: TagSchema.optional(),
        search: z.string().optional(),
      }),
      outputSchema: z.strictObject({
        schemaVersion: z.literal(1),
        entries: z.array(CatalogEntrySchema),
        kinds: z.array(z.string()),
        tags: z.array(z.string()),
        totalEntries: z.number().int().min(0),
        issues: z.array(z.strictObject({ source: z.string(), message: z.string() })),
      }),
      errorCodes: ['INVALID_INPUT', 'IO_ERROR'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Read-only.',
      handler: async (input, ctx) => {
        const sources = await loadContentSources(ctx.contentDir);
        return buildCatalog(sources.entries, sources.assetManifest?.data, {
          kind: input.kind,
          tag: input.tag,
          search: input.search,
        });
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'content.exportTable',
      description:
        'Export all content entries of one kind as CSV. Columns are derived from the Zod ContentEntrySchema with nested effect params flattened to dotted paths (effects.0.actions.1.amount); tags/refs are "|"-joined. Optionally writes the CSV to a repo path.',
      inputSchema: z.strictObject({
        kind: ContentKindSchema,
        limits: LimitsSchema.prefault({}),
        outputPath: z.string().min(1).optional(),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        kind: ContentKindSchema,
        columns: z.array(ColumnSchema),
        rowCount: z.number().int().min(0),
        csv: z.string(),
        outputPath: z.string().nullable(),
        written: z.boolean(),
      }),
      errorCodes: ['INVALID_INPUT', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Unchanged content produces byte-identical CSV.',
      handler: async (input, ctx) => {
        const entries = (await loadEntriesWithSource(ctx.contentDir)).map((e) => e.entry).filter((e) => e.kind === input.kind);
        const limits = input.limits;
        for (const e of entries) {
          const tooMany =
            e.effects.length > limits.maxEffects ||
            e.effects.some((f) => f.conditions.length > limits.maxConditions || f.actions.length > limits.maxActions);
          if (tooMany) {
            throw new ToolExecutionError('VALIDATION_FAILED', `Entry "${e.id}" exceeds the table limits; raise limits.maxEffects/maxConditions/maxActions`, {
              path: 'limits',
              details: { id: e.id },
            });
          }
        }
        const columns = deriveColumns(entries, limits);
        const csv = writeCsv(columns.map((c) => c.name), entries.map((e) => entryToRow(e, columns)));
        let outputPath: string | null = null;
        if (input.outputPath) {
          const full = resolveRepoPath(ctx.repoRoot, input.outputPath, 'outputPath');
          outputPath = toRepoRelative(ctx.repoRoot, full);
          if (!input.dryRun) {
            mkdirSync(dirname(full), { recursive: true });
            writeFileSync(full, csv, 'utf8');
          }
        }
        return {
          kind: input.kind,
          columns: columns.map((c) => ({ name: c.name, type: c.type })),
          rowCount: entries.length,
          csv,
          outputPath,
          written: outputPath !== null && !input.dryRun,
        };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'content.importTable',
      description:
        'Import a CSV produced by content.exportTable for one kind. Validates every row (cell types, ContentEntrySchema, id/kind consistency, duplicates) and the resulting content set; if any row is invalid nothing is written and the tool fails with VALIDATION_FAILED (errors and diff in error.details). Returns a typed diff (created/updated/unchanged with per-field changes). Rows absent from the CSV are never deleted. Supports dryRun.',
      inputSchema: z.strictObject({
        kind: ContentKindSchema,
        csv: z.string().optional(),
        inputPath: z.string().min(1).optional(),
        limits: LimitsSchema.prefault({}),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        kind: ContentKindSchema,
        rowsRead: z.number().int().min(0),
        applied: z.boolean(),
        summary: z.strictObject({
          created: z.number().int().min(0),
          updated: z.number().int().min(0),
          unchanged: z.number().int().min(0),
        }),
        diff: z.array(
          z.strictObject({
            id: z.string(),
            line: z.number().int(),
            change: z.enum(['created', 'updated', 'unchanged']),
            path: z.string(),
            fields: z.array(z.strictObject({ path: z.string(), before: z.unknown(), after: z.unknown() })),
          }),
        ),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Importing the same CSV twice yields no further changes.',
      handler: async (input, ctx) => {
        if ((input.csv === undefined) === (input.inputPath === undefined)) {
          throw new ToolExecutionError('INVALID_INPUT', 'Pass exactly one of "csv" or "inputPath"');
        }
        let text = input.csv ?? '';
        if (input.inputPath) {
          const full = resolveRepoPath(ctx.repoRoot, input.inputPath, 'inputPath');
          if (!existsSync(full)) throw new ToolExecutionError('NOT_FOUND', `CSV "${input.inputPath}" not found`, { path: 'inputPath' });
          text = readFileSync(full, 'utf8');
        }
        let parsedCsv;
        try {
          parsedCsv = parseCsv(text);
        } catch (err) {
          if (err instanceof CsvParseError) throw new ToolExecutionError('INVALID_INPUT', `CSV parse error on line ${err.line}: ${err.message}`);
          throw err;
        }
        const header = parsedCsv.header;
        if (!header.includes('id') || !header.includes('kind')) {
          throw new ToolExecutionError('INVALID_INPUT', 'CSV header must include "id" and "kind" columns');
        }
        const dupCols = header.filter((h, i) => header.indexOf(h) !== i);
        if (dupCols.length > 0) throw new ToolExecutionError('INVALID_INPUT', `Duplicate CSV columns: ${[...new Set(dupCols)].join(', ')}`);

        const existing = await loadEntriesWithSource(ctx.contentDir);
        const existingById = new Map(existing.map((e) => [e.entry.id as string, e]));
        const kindEntries = existing.map((e) => e.entry).filter((e) => e.kind === input.kind);
        const columns = deriveColumns(kindEntries, input.limits, header);

        type Err = { line: number; id: string | null; column: string | null; message: string };
        const errors: Err[] = [];
        const candidates: Array<{ line: number; entry: ContentEntry }> = [];
        const seen = new Map<string, number>();

        for (const rec of parsedCsv.rows) {
          if (rec.cells.length !== header.length) {
            errors.push({ line: rec.line, id: rec.cells[0] ?? null, column: null, message: `Expected ${header.length} cells, got ${rec.cells.length}` });
            continue;
          }
          const row: Record<string, string> = {};
          header.forEach((h, i) => (row[h] = rec.cells[i]));
          const idGuess = row.id?.trim() || null;
          const { entry, errors: cellErrors } = rowToEntry(row, columns);
          for (const ce of cellErrors) errors.push({ line: rec.line, id: idGuess, column: ce.column, message: ce.message });
          const parsed = ContentEntrySchema.safeParse(entry);
          if (!parsed.success) {
            for (const issue of parsed.error.issues) {
              errors.push({ line: rec.line, id: idGuess, column: issue.path.join('.') || null, message: issue.message });
            }
            continue;
          }
          const e = parsed.data;
          if (e.kind !== input.kind) {
            errors.push({ line: rec.line, id: e.id, column: 'kind', message: `Row kind "${e.kind}" does not match import kind "${input.kind}"` });
          }
          const prev = existingById.get(e.id);
          if (prev && prev.entry.kind !== e.kind) {
            errors.push({ line: rec.line, id: e.id, column: 'kind', message: `Entry "${e.id}" exists as kind "${prev.entry.kind}"` });
          }
          if (seen.has(e.id)) {
            errors.push({ line: rec.line, id: e.id, column: 'id', message: `Duplicate id "${e.id}" (first on line ${seen.get(e.id)})` });
          } else {
            seen.set(e.id, rec.line);
          }
          if (cellErrors.length === 0) candidates.push({ line: rec.line, entry: e });
        }

        // Validate the resulting content set (refs, assets, text templates). Unreachable entries are warnings here.
        if (errors.length === 0) {
          const sources = await loadContentSources(ctx.contentDir);
          const merged = new Map(existing.map((e) => [e.entry.id as string, { source: e.source, data: e.entry as unknown }]));
          for (const c of candidates) merged.set(c.entry.id, { source: `entries/${c.entry.id}.json`, data: c.entry });
          const report = validateContent({
            entries: [...merged.values()],
            tables: sources.tables,
            assetManifest: sources.assetManifest,
            unreachableSeverity: 'warning',
          });
          const importedIds = new Set(candidates.map((c) => c.entry.id as string));
          for (const issue of report.issues) {
            if (issue.severity !== 'error') continue;
            const m = /^entries\/([a-z0-9_]+)\.json$/.exec(issue.source ?? '');
            if (m && !importedIds.has(m[1])) continue; // pre-existing problem elsewhere
            const line = m ? (candidates.find((c) => c.entry.id === m[1])?.line ?? 0) : 0;
            errors.push({ line, id: m ? m[1] : null, column: issue.path, message: `${issue.code}: ${issue.message}` });
          }
        }

        const diff = candidates.map((c) => {
          const prev = existingById.get(c.entry.id);
          const fields: FieldChange[] = prev ? diffEntries(prev.entry, c.entry) : diffEntries(undefined, c.entry).map((f) => ({ ...f, path: '$' }));
          const change = !prev ? 'created' : fields.length > 0 ? 'updated' : 'unchanged';
          return {
            id: c.entry.id as string,
            line: c.line,
            change: change as 'created' | 'updated' | 'unchanged',
            path: `entries/${c.entry.id}.json`,
            fields: change === 'created' ? [] : fields,
          };
        });
        const summary = {
          created: diff.filter((d) => d.change === 'created').length,
          updated: diff.filter((d) => d.change === 'updated').length,
          unchanged: diff.filter((d) => d.change === 'unchanged').length,
        };

        if (errors.length > 0) {
          throw new ToolExecutionError(
            'VALIDATION_FAILED',
            `Import refused: ${errors.length} problem(s) found; nothing was written`,
            { details: { rowsRead: parsedCsv.rows.length, applied: false, errors, diff } },
          );
        }
        if (!input.dryRun) {
          for (const c of candidates) {
            const d = diff.find((x) => x.id === c.entry.id);
            if (d && d.change !== 'unchanged') writeEntryFile(ctx.contentDir, c.entry, false);
          }
        }
        return {
          kind: input.kind,
          rowsRead: parsedCsv.rows.length,
          applied: !input.dryRun,
          summary,
          diff,
        };
      },
    }),
  );
}

registerToolPack(registerContentOpsTools);

