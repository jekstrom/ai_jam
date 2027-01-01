import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { registerToolPack, type ToolRegistry } from '../core/index.ts';
import { defineTool, ToolExecutionError } from '../core/types.ts';
import { formatCanonicalJson, loadContentSources, writeEntryFile, writeTableFile } from '../core/contentStore.ts';
import { WeightedTableSchema, type WeightedTable } from '../../src/content/schemas.ts';
import { ContentEntrySchema, ContentKindSchema, ProvenanceEntrySchema, type ContentEntry } from '../../src/content/schemas.ts';
import { ContentIdSchema, TableIdSchema } from '../../src/content/ids.ts';
import { createDefaultBlockRegistry } from '../../src/content/blocks.ts';
import { renderEntryRulesText } from '../../src/content/text.ts';
import { validateContent } from '../../src/content/validator.ts';
import { zodToJsonSchema } from '../core/registry.ts';
import { defaultWorkerCount, simulate } from '../qa/runner.ts';
import { PolicySpecSchema } from '../qa/policies.ts';
import { EXAMPLE_ADAPTER_ID } from '../qa/adapters.ts';
import { GeminiError, buildTextRequest, geminiStructuredGenerator, sha256, type StructuredGenerator } from './geminiStructured.ts';
import {
  AiProviderSchema,
  RequestPreviewSchema,
  RoutingError,
  TargetSchema,
  providerLabel,
  readLlmConfig,
  resolveTextRoute,
  type RequestPreview,
} from '../llm/routing.ts';

export const DRAFTS_DIR = '_drafts';

const IssueSchema = z.strictObject({ code: z.string(), message: z.string(), path: z.string() });
const ScoreSchema = z
  .strictObject({
    adapter: z.string(),
    baselineWinRate: z.number(),
    winRate: z.number(),
    winRateDelta: z.number(),
    runsPicked: z.number().int().min(0),
    pickRate: z.number(),
    winContribution: z.number().nullable(),
  })
  .nullable();

export const DraftFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('content.draft'),
  status: z.enum(['staged', 'rejected']),
  entry: ContentEntrySchema,
  rulesText: z.array(z.string()),
  validation: z.strictObject({ valid: z.boolean(), issues: z.array(IssueSchema) }),
  score: ScoreSchema,
  provenance: ProvenanceEntrySchema,
});
export type DraftFile = z.infer<typeof DraftFileSchema>;

let generator: StructuredGenerator = geminiStructuredGenerator;

/** Test hook: replace the Gemini caller with a mock. Pass null to restore the real caller. */
export function setStructuredGenerator(mock: StructuredGenerator | null): void {
  generator = mock ?? geminiStructuredGenerator;
}

const draftsDir = (contentDir: string): string => join(contentDir, DRAFTS_DIR);
const draftPath = (contentDir: string, id: string): string => join(draftsDir(contentDir), `${id}.draft.json`);

function blockSummary(): string {
  const reg = createDefaultBlockRegistry();
  return [
    `triggers: ${reg.listTriggerKinds().join(', ')}`,
    `conditions: ${reg.listConditionKinds().join(', ')}`,
    `actions: ${reg.listActionKinds().join(', ')}`,
  ].join('\n');
}

function appendAiLog(repoRoot: string, line: string): boolean {
  const path = join(repoRoot, 'docs', 'AI_LOG.md');
  if (!existsSync(path)) return false;
  const current = readFileSync(path, 'utf8');
  writeFileSync(path, (current.endsWith('\n') ? current : current + '\n') + line + '\n', 'utf8');
  return true;
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

const DraftInputSchema = z.strictObject({
  count: z.number().int().min(1).max(25).default(3),
  kind: ContentKindSchema.default('item'),
  /** Free-form neutral guidance, e.g. "vary the trigger kinds". */
  brief: z.string().max(4000).default(''),
  seed: z.number().int().min(0).optional(),
  /** Score drafts by adding each to the simulation pool of this adapter. */
  score: z
    .strictObject({
      adapter: z.string().min(1).default(EXAMPLE_ADAPTER_ID),
      runs: z.number().int().min(1).max(5000).default(50),
      masterSeed: z.number().int().min(0).default(1),
      policy: PolicySpecSchema.default({ kind: 'random' }),
      config: z.record(z.string(), z.unknown()).default({}),
    })
    .optional(),
  /** Text provider. Defaults to tools/llm/models.json (Gemini). */
  provider: AiProviderSchema.optional().describe('Text provider: gemini or openai. Defaults to tools/llm/models.json.'),
  model: z.string().min(1).optional().describe('Model ID for the selected provider. Defaults to the configured model.'),
  role: z.enum(['heavy', 'small']).optional().describe('heavy (default) or small, the cheaper model for small jobs.'),
  /** Also stage drafts that failed validation (marked status "rejected") for inspection. */
  keepRejected: z.boolean().default(false),
  dryRun: z.boolean().default(false),
});

const DraftResultSchema = z.strictObject({
  index: z.number().int().min(0),
  id: z.string().nullable(),
  status: z.enum(['staged', 'rejected', 'invalid']),
  rulesText: z.array(z.string()),
  issues: z.array(z.string()),
  score: ScoreSchema,
  path: z.string().nullable(),
  written: z.boolean(),
  entry: z.unknown(),
});

const DraftOutputSchema = z.strictObject({
  model: z.string(),
  provider: AiProviderSchema.optional(),
  requested: z.number().int().min(1),
  received: z.number().int().min(0),
  staged: z.number().int().min(0),
  rejected: z.number().int().min(0),
  promptHash: z.string(),
  drafts: z.array(DraftResultSchema),
  aiLogAppended: z.boolean(),
  dryRun: z.boolean(),
  prompt: z.string().optional().describe('dryRun only: the prompt that would be sent to the model.'),
  request: RequestPreviewSchema.optional().describe('dryRun only: the HTTP request that would be sent, without credentials.'),
  fallbacks: z.array(TargetSchema).optional().describe('dryRun only: models tried if the first model fails.'),
});

function configuredHeavyModel(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const cfg = JSON.parse(readFileSync(join(here, '..', 'llm', 'models.json'), 'utf8')) as { heavy?: { model?: string } };
    return cfg.heavy?.model ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

export function registerDraftTools(registry: ToolRegistry): void {
  registry.register(
    defineTool({
      name: 'content.draft',
      description:
        'Ask Gemini or OpenAI (provider defaults to tools/llm/models.json; structured JSON output constrained to the content entry JSON Schema and registered block kinds) for N new content entries, validate each against the schema and content rules, render rules text, optionally score each with qa.simulate, and stage passing drafts in content/_drafts/ with provenance. Appends an AI disclosure row to docs/AI_LOG.md. Supports dryRun: returns the prompt that would be sent and never calls the provider, matching art.generate and audio.generate.',
      inputSchema: DraftInputSchema,
      outputSchema: DraftOutputSchema,
      errorCodes: ['INVALID_INPUT', 'MISSING_KEY', 'VALIDATION_FAILED', 'IO_ERROR', 'INTERNAL_ERROR'],
      sideEffect: 'generate',
      supportsDryRun: true,
      idempotency: 'non-idempotent',
      idempotencyNotes: 'Each call asks the model again; ids that already exist in content or drafts are rejected rather than overwritten.',
      deterministicSeedField: 'seed',
      handler: async (input, ctx) => {
        const entrySchema = zodToJsonSchema(ContentEntrySchema);
        const responseSchema = { type: 'array', items: entrySchema };
        const sources = await loadContentSources(ctx.contentDir);
        const existing = new Set<string>();
        for (const s of sources.entries) {
          const id = (s.data as { id?: unknown })?.id;
          if (typeof id === 'string') existing.add(id);
        }
        const stagedIds = new Set<string>();
        if (existsSync(draftsDir(ctx.contentDir))) {
          for (const f of readdirSync(draftsDir(ctx.contentDir))) {
            const m = /^([a-z0-9_]+)\.draft\.json$/.exec(f);
            if (m) stagedIds.add(m[1]);
          }
        }
        const system =
          'You generate content entries for a game content pipeline. Reply with JSON only: an array of content entries that strictly match the provided JSON Schema. Use only the registered block kinds.';
        const prompt = [
          `Generate exactly ${input.count} new content entries of kind "${input.kind}".`,
          'Registered effect block kinds:',
          blockSummary(),
          `Existing ids (do not reuse): ${[...existing, ...stagedIds].sort().join(', ') || '(none)'}`,
          'Use schemaVersion 1. Ids must match ^[a-z][a-z0-9_]*$.',
          input.brief ? `Guidance: ${input.brief}` : '',
          'JSON Schema for one entry:',
          JSON.stringify(entrySchema),
        ]
          .filter(Boolean)
          .join('\n');
        const promptHash = sha256(`${system}\n${prompt}`);

        const selection = {
          ...(input.provider !== undefined ? { provider: input.provider } : {}),
          ...(input.model !== undefined ? { model: input.model } : {}),
          ...(input.role !== undefined ? { role: input.role } : {}),
        };
        let route: ReturnType<typeof resolveTextRoute> | undefined;
        try {
          route = resolveTextRoute(readLlmConfig(), selection);
        } catch (err) {
          const preserveDefaultDryRun = input.dryRun && Object.keys(selection).length === 0;
          if (!preserveDefaultDryRun && (Object.keys(selection).length > 0 || generator === geminiStructuredGenerator)) {
            throw new ToolExecutionError(
              err instanceof RoutingError ? err.code : 'INVALID_INPUT',
              err instanceof Error ? err.message : String(err),
            );
          }
        }
        if (input.dryRun) {
          const request: RequestPreview | undefined = route
            ? buildTextRequest(route, 0, { prompt, system, jsonSchema: responseSchema, seed: input.seed })
            : undefined;
          return {
            model: route?.model ?? configuredHeavyModel(),
            ...(route ? { provider: route.provider, request, fallbacks: route.chain.slice(1) } : {}),
            requested: input.count,
            received: 0,
            staged: 0,
            rejected: 0,
            promptHash,
            drafts: [],
            aiLogAppended: false,
            dryRun: true,
            prompt: `${system}\n\n${prompt}`,
          };
        }

        let response;
        try {
          response = await generator({ prompt, system, jsonSchema: responseSchema, seed: input.seed, ...selection });
        } catch (err) {
          if (err instanceof GeminiError) {
            const missingKey = err.missingKey;
            throw new ToolExecutionError(missingKey ? 'MISSING_KEY' : err.kind === 'config' ? 'INVALID_INPUT' : 'IO_ERROR', err.message);
          }
          throw err;
        }

        const usedProvider = response.provider ?? route?.provider ?? input.provider ?? 'gemini';

        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(response.text.trim().replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, ''));
        } catch {
          throw new ToolExecutionError('VALIDATION_FAILED', 'Model response was not valid JSON', {
            details: { excerpt: response.text.slice(0, 300) },
          });
        }
        const list: unknown[] = Array.isArray(parsedJson)
          ? parsedJson
          : parsedJson && typeof parsedJson === 'object' && Array.isArray((parsedJson as { entries?: unknown }).entries)
            ? (parsedJson as { entries: unknown[] }).entries
            : [parsedJson];

        let baselineWinRate: number | null = null;
        const simCommon = input.score
          ? {
              adapterRef: input.score.adapter,
              seeds: Array.from({ length: input.score.runs }, (_, i) => i + 1),
              masterSeed: input.score.masterSeed,
              workers: defaultWorkerCount(input.score.runs),
              maxActions: 10000,
              policy: input.score.policy,
              config: input.score.config,
              outlierZ: 2,
            }
          : null;
        if (simCommon) {
          const base = await simulate({ ...simCommon, loadContext: { repoRoot: ctx.repoRoot, contentDir: ctx.contentDir } });
          baselineWinRate = base.winRate;
        }

        const drafts: z.infer<typeof DraftResultSchema>[] = [];
        const timestamp = new Date().toISOString();
        const batchIds = new Set<string>();

        for (let i = 0; i < list.length; i++) {
          const raw = list[i];
          const issues: string[] = [];
          const parsed = ContentEntrySchema.safeParse(raw);
          let entry: ContentEntry | null = null;
          let rulesText: string[] = [];
          if (!parsed.success) {
            for (const issue of parsed.error.issues) issues.push(`${issue.path.join('.') || '$'}: ${issue.message}`);
          } else {
            entry = parsed.data;
            if (existing.has(entry.id)) issues.push(`id "${entry.id}" already exists in content`);
            if (stagedIds.has(entry.id)) issues.push(`id "${entry.id}" already exists in content/${DRAFTS_DIR}`);
            if (batchIds.has(entry.id)) issues.push(`id "${entry.id}" is duplicated within this batch`);
            batchIds.add(entry.id);
            if (entry.kind !== input.kind) issues.push(`kind "${entry.kind}" does not match requested kind "${input.kind}"`);
            const report = validateContent({
              entries: [...sources.entries, { source: `entries/${entry.id}.json`, data: entry }],
              tables: sources.tables,
              assetManifest: sources.assetManifest,
              unreachableSeverity: 'warning',
            });
            for (const issue of report.issues) {
              if (issue.severity !== 'error') continue;
              if (issue.source !== `entries/${entry.id}.json`) continue;
              issues.push(`${issue.code} ${issue.path}: ${issue.message}`);
            }
            try {
              rulesText = renderEntryRulesText(entry);
            } catch (err) {
              issues.push(err instanceof Error ? err.message : String(err));
            }
          }

          let score: DraftFile['score'] = null;
          if (entry && issues.length === 0 && simCommon && baselineWinRate !== null) {
            const sim = await simulate({
              ...simCommon,
              loadContext: { repoRoot: ctx.repoRoot, contentDir: ctx.contentDir, extraEntries: [entry] },
            });
            const c = sim.content.find((x) => x.id === entry!.id);
            score = {
              adapter: sim.adapter,
              baselineWinRate,
              winRate: sim.winRate,
              winRateDelta: round(sim.winRate - baselineWinRate),
              runsPicked: c?.runsPicked ?? 0,
              pickRate: c?.pickRate ?? 0,
              winContribution: c?.winContribution ?? null,
            };
          }

          const ok = entry !== null && issues.length === 0;
          const status: 'staged' | 'rejected' | 'invalid' = ok ? 'staged' : entry ? 'rejected' : 'invalid';
          let path: string | null = null;
          let written = false;
          if (entry && (ok || input.keepRejected) && !stagedIds.has(entry.id) && !existing.has(entry.id)) {
            const draft: DraftFile = {
              schemaVersion: 1,
              kind: 'content.draft',
              status: ok ? 'staged' : 'rejected',
              entry,
              rulesText,
              validation: { valid: ok, issues: issues.map((m) => ({ code: 'DRAFT_ISSUE', message: m, path: '' })) },
              score,
              provenance: {
                schemaVersion: 1,
                timestamp,
                tool: 'content.draft',
                discipline: 'design',
                provider: usedProvider,
                model: response.model,
                promptHash,
                ...(input.seed !== undefined ? { seed: input.seed } : {}),
                inputs: [`kind=${input.kind}`, `count=${input.count}`],
                outputs: [`content/${DRAFTS_DIR}/${entry.id}.draft.json`],
                notes: 'AI-generated draft; requires human review before promotion.',
              },
            };
            path = `content/${DRAFTS_DIR}/${entry.id}.draft.json`;
            if (!input.dryRun) {
              mkdirSync(draftsDir(ctx.contentDir), { recursive: true });
              writeFileSync(draftPath(ctx.contentDir, entry.id), formatCanonicalJson(draft), 'utf8');
              written = true;
              stagedIds.add(entry.id);
            }
          }
          drafts.push({ index: i, id: entry?.id ?? null, status, rulesText, issues, score, path, written, entry: entry ?? raw });
        }

        let aiLogAppended = false;
        const staged = drafts.filter((d) => d.status === 'staged').length;
        if (drafts.some((d) => d.written)) {
          aiLogAppended = appendAiLog(
            ctx.repoRoot,
            `| ${timestamp.slice(0, 10)} | design | ${providerLabel(usedProvider)} (${response.model}) via content.draft | Drafted ${list.length} candidate ${input.kind} entries; ${staged} staged in content/_drafts/ (prompt sha256 ${promptHash.slice(0, 12)}) | Pending review; drafts are promoted only via content.promoteDraft |`,
          );
        }

        return {
          model: response.model,
          provider: usedProvider,
          requested: input.count,
          received: list.length,
          staged,
          rejected: drafts.length - staged,
          promptHash,
          drafts,
          dryRun: false,
          aiLogAppended,
        };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'content.draftList',
      description: 'List staged content drafts in content/_drafts/ with status, rules text, score, and provenance.',
      inputSchema: z.strictObject({}),
      outputSchema: z.strictObject({ drafts: z.array(DraftFileSchema) }),
      errorCodes: ['VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Read-only.',
      handler: (_input, ctx) => {
        const dir = draftsDir(ctx.contentDir);
        if (!existsSync(dir)) return { drafts: [] };
        const drafts: DraftFile[] = [];
        for (const f of readdirSync(dir).sort()) {
          if (!f.endsWith('.draft.json')) continue;
          let data: unknown;
          try {
            data = JSON.parse(readFileSync(join(dir, f), 'utf8'));
          } catch (err) {
            throw new ToolExecutionError('IO_ERROR', `Could not read draft ${f}: ${err instanceof Error ? err.message : String(err)}`);
          }
          const parsed = DraftFileSchema.safeParse(data);
          if (!parsed.success) {
            throw new ToolExecutionError('VALIDATION_FAILED', `Draft ${f} is invalid: ${parsed.error.issues[0]?.message ?? ''}`, { path: f });
          }
          drafts.push(parsed.data);
        }
        return { drafts };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'content.promoteDraft',
      description:
        'Move one staged draft from content/_drafts/ into content/entries/. Re-validates the entry; refuses rejected drafts, existing ids, and drafts that introduce content errors. Deletes the draft file after promotion unless keepDraft is true. Supports dryRun.',
      inputSchema: z.strictObject({
        id: ContentIdSchema,
        keepDraft: z.boolean().default(false),
        addToTable: z
          .strictObject({
            tableId: TableIdSchema,
            weight: z.number().positive().finite().default(1),
            cost: z.number().min(0).finite().default(0),
          })
          .optional()
          .describe('Also add the promoted entry to this existing weighted table so it is reachable.'),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        id: z.string(),
        entryPath: z.string(),
        draftPath: z.string(),
        draftRemoved: z.boolean(),
        entry: ContentEntrySchema,
        warnings: z.array(z.string()),
        addedToTable: z.string().nullable(),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'ALREADY_EXISTS', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'non-idempotent',
      idempotencyNotes: 'Promoting removes the draft, so a second call returns NOT_FOUND.',
      handler: async (input, ctx) => {
        const file = draftPath(ctx.contentDir, input.id);
        if (!existsSync(file)) throw new ToolExecutionError('NOT_FOUND', `Draft "${input.id}" not found in content/${DRAFTS_DIR}/`, { path: 'id' });
        const draft = DraftFileSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
        if (!draft.success) throw new ToolExecutionError('VALIDATION_FAILED', `Draft "${input.id}" is invalid`, { path: 'id' });
        if (draft.data.status !== 'staged') {
          throw new ToolExecutionError('VALIDATION_FAILED', `Draft "${input.id}" is marked rejected and cannot be promoted`, { path: 'id' });
        }
        const entry = draft.data.entry;
        if (existsSync(join(ctx.contentDir, 'entries', `${entry.id}.json`))) {
          throw new ToolExecutionError('ALREADY_EXISTS', `Entry "${entry.id}" already exists in content/entries/`, { path: 'id' });
        }
        const sources = await loadContentSources(ctx.contentDir);
        let nextTable: WeightedTable | null = null;
        let tables = sources.tables;
        if (input.addToTable) {
          const tSource = `tables/${input.addToTable.tableId}.json`;
          const raw = sources.tables.find((t) => t.source === tSource);
          if (!raw) throw new ToolExecutionError('NOT_FOUND', `Table "${input.addToTable.tableId}" not found in content/tables/`, { path: 'addToTable.tableId' });
          const parsedTable = WeightedTableSchema.safeParse(raw.data);
          if (!parsedTable.success) throw new ToolExecutionError('VALIDATION_FAILED', `Table "${input.addToTable.tableId}" is invalid`, { path: 'addToTable.tableId' });
          const rows = parsedTable.data.entries.filter((e) => e.refId !== entry.id);
          nextTable = { ...parsedTable.data, entries: [...rows, { refId: entry.id, weight: input.addToTable.weight, cost: input.addToTable.cost }] };
          tables = [...sources.tables.filter((t) => t.source !== tSource), { source: tSource, data: nextTable }];
        }
        const report = validateContent({
          entries: [...sources.entries, { source: `entries/${entry.id}.json`, data: entry }],
          tables,
          assetManifest: sources.assetManifest,
          unreachableSeverity: 'warning',
        });
        const errors = report.issues.filter((i) => i.severity === 'error');
        if (errors.length > 0) {
          throw new ToolExecutionError('VALIDATION_FAILED', `Draft "${input.id}" fails content validation`, { details: { issues: errors } });
        }
        const written = writeEntryFile(ctx.contentDir, entry, input.dryRun);
        if (nextTable) writeTableFile(ctx.contentDir, nextTable, input.dryRun);
        let draftRemoved = false;
        if (!input.dryRun && !input.keepDraft) {
          unlinkSync(file);
          draftRemoved = true;
        }
        return {
          id: entry.id,
          entryPath: `content/${written.path}`,
          draftPath: `content/${DRAFTS_DIR}/${input.id}.draft.json`,
          draftRemoved,
          entry,
          warnings: report.issues.filter((i) => i.severity === 'warning').map((i) => `${i.code}: ${i.message}`),
          addedToTable: nextTable ? nextTable.id : null,
        };
      },
    }),
  );
}

registerToolPack(registerDraftTools);
