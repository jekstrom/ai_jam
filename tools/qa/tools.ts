import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { registerToolPack, type ToolRegistry } from '../core/index.ts';
import { validationResultFields } from '../core/validation.ts';
import { defineTool } from '../core/types.ts';
import { ToolExecutionError } from '../core/types.ts';
import { formatCanonicalJson } from '../core/contentStore.ts';
import { EXAMPLE_ADAPTER_ID } from './adapters.ts';
import { PolicySpecSchema } from './policies.ts';
import { defaultWorkerCount, simulate } from './runner.ts';
import { PolicyError } from './policies.ts';
import type { SimulationReport } from './simulate.ts';
import { SimulationReportSchema } from './simulate.ts';
import { evaluatePlaytime, PlaytimeReportSchema, PlaytimeThresholdsSchema, TimeCostModelSchema } from './playtime.ts';
import { resolveRepoPath, toRepoRelative } from './paths.ts';
import { eventsToJsonl, simulationTelemetryEvents } from '../telemetry/simEvents.ts';

const SeedSchema = z.number().int().min(0).max(0xffffffff);

export const SeedsSpecSchema = z.union([
  z.strictObject({
    start: SeedSchema.default(1),
    count: z.number().int().min(1).max(100000).default(100),
  }),
  z.strictObject({
    list: z.array(SeedSchema).min(1).max(100000),
  }),
]);

export function expandSeeds(spec: z.infer<typeof SeedsSpecSchema> | undefined): number[] {
  if (!spec) return Array.from({ length: 100 }, (_, i) => i + 1);
  if ('list' in spec) return [...new Set(spec.list)];
  return Array.from({ length: spec.count }, (_, i) => (spec.start + i) >>> 0);
}

const SimulateInputSchema = z.strictObject({
  adapter: z.string().min(1).default(EXAMPLE_ADAPTER_ID),
  seeds: SeedsSpecSchema.optional(),
  masterSeed: SeedSchema.default(1),
  policy: PolicySpecSchema.default({ kind: 'random' }),
  config: z.record(z.string(), z.unknown()).default({}),
  workers: z.number().int().min(1).max(64).optional(),
  maxActions: z.number().int().min(1).max(1000000).default(10000),
  outlierZ: z.number().positive().default(2),
  /** Write the report to this repo-relative JSON path (default: do not write). */
  reportPath: z.string().min(1).optional(),
  /** Write telemetry events for every simulated run to this repo-relative JSONL path (default: do not write). */
  telemetryPath: z.string().min(1).optional(),
  dryRun: z.boolean().default(false),
});

const SimulateOutputSchema = z.strictObject({
  report: SimulationReportSchema,
  reportPath: z.string().nullable(),
  written: z.boolean(),
  telemetryPath: z.string().nullable(),
  telemetryEvents: z.number().int().min(0),
});

function writeTelemetryJsonl(repoRoot: string, rel: string, records: SimulationReport['records'], masterSeed: number, dryRun: boolean): { path: string; count: number } {
  const full = resolveRepoPath(repoRoot, rel, 'telemetryPath');
  const events = simulationTelemetryEvents(records, masterSeed);
  if (!dryRun) {
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, eventsToJsonl(events), 'utf8');
  }
  return { path: toRepoRelative(repoRoot, full), count: events.length };
}

function writeJson(repoRoot: string, rel: string, data: unknown, dryRun: boolean): string {
  const full = resolveRepoPath(repoRoot, rel, 'reportPath');
  if (!dryRun) {
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, formatCanonicalJson(data), 'utf8');
  }
  return toRepoRelative(repoRoot, full);
}

async function runSimulation(input: z.infer<typeof SimulateInputSchema>, ctx: { repoRoot: string; contentDir: string }) {
  const seeds = expandSeeds(input.seeds);
  try {
    return await simulate({
      adapterRef: input.adapter,
      loadContext: { repoRoot: ctx.repoRoot, contentDir: ctx.contentDir },
      seeds,
      masterSeed: input.masterSeed,
      workers: input.workers ?? defaultWorkerCount(seeds.length),
      maxActions: input.maxActions,
      policy: input.policy,
      config: input.config,
      outlierZ: input.outlierZ,
    });
  } catch (err) {
    if (err instanceof PolicyError) throw new ToolExecutionError('INVALID_INPUT', err.message, { path: 'policy' });
    throw err;
  }
}

export const PLAYTIME_CONFIG_PATH = 'tools/qa/playtime.config.json';

export const PlaytimeConfigFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  /** Null until the game implements an adapter; CI skips the gate while null. */
  adapter: z.string().min(1).nullable(),
  seeds: SeedsSpecSchema.optional(),
  masterSeed: SeedSchema.default(1),
  policy: PolicySpecSchema.default({ kind: 'random' }),
  config: z.record(z.string(), z.unknown()).default({}),
  maxActions: z.number().int().min(1).default(100000),
  timeCosts: TimeCostModelSchema.prefault({}),
  thresholds: PlaytimeThresholdsSchema.prefault({}),
});

const PlaytimeInputSchema = z.strictObject({
  /** Adapter id or module path. Defaults to the adapter in tools/qa/playtime.config.json. */
  adapter: z.string().min(1).optional(),
  seeds: SeedsSpecSchema.optional(),
  masterSeed: SeedSchema.optional(),
  policy: PolicySpecSchema.optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  maxActions: z.number().int().min(1).optional(),
  workers: z.number().int().min(1).max(64).optional(),
  timeCosts: TimeCostModelSchema.optional(),
  thresholds: PlaytimeThresholdsSchema.optional(),
  /** Evaluate an existing qa.simulate report instead of simulating. */
  simulationReportPath: z.string().min(1).optional(),
  reportPath: z.string().min(1).optional(),
  /** Write telemetry events for every simulated run to this repo-relative JSONL path (default: do not write). */
  telemetryPath: z.string().min(1).optional(),
  /** Return VALIDATION_FAILED when the gate fails (used by CI). */
  failOnGate: z.boolean().default(false),
  dryRun: z.boolean().default(false),
});

const PlaytimeOutputSchema = z.strictObject({
  ...validationResultFields,
  skipped: z.boolean(),
  skipReason: z.string().nullable(),
  report: PlaytimeReportSchema.nullable(),
  reportPath: z.string().nullable(),
  written: z.boolean(),
  telemetryPath: z.string().nullable(),
  telemetryEvents: z.number().int().min(0),
});

function readPlaytimeConfig(repoRoot: string): z.infer<typeof PlaytimeConfigFileSchema> | null {
  const full = join(repoRoot, PLAYTIME_CONFIG_PATH);
  if (!existsSync(full)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(full, 'utf8'));
  } catch (err) {
    throw new ToolExecutionError('IO_ERROR', `Could not parse ${PLAYTIME_CONFIG_PATH}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const parsed = PlaytimeConfigFileSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ToolExecutionError('VALIDATION_FAILED', `${PLAYTIME_CONFIG_PATH} is invalid: ${parsed.error.issues[0]?.message ?? ''}`, {
      path: parsed.error.issues[0]?.path.join('.'),
    });
  }
  return parsed.data;
}

export function registerQaTools(registry: ToolRegistry): void {
  registry.register(
    defineTool({
      name: 'qa.simulate',
      description:
        'Run a headless game adapter over N seeds with a bot policy (random, greedy, scripted) in parallel worker threads. Deterministic for a given masterSeed/seeds/policy/config regardless of worker count. Returns win rate, length distribution, per-content usage and win contribution, and outliers. Optionally writes the typed JSON report.',
      inputSchema: SimulateInputSchema,
      outputSchema: SimulateOutputSchema,
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR', 'INTERNAL_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Same inputs produce the same report; writing the same reportPath overwrites with identical content.',
      deterministicSeedField: 'masterSeed',
      handler: async (input, ctx) => {
        const report = await runSimulation(input, ctx);
        let reportPath: string | null = null;
        if (input.reportPath) reportPath = writeJson(ctx.repoRoot, input.reportPath, report, input.dryRun);
        let telemetry: { path: string; count: number } | null = null;
        if (input.telemetryPath) telemetry = writeTelemetryJsonl(ctx.repoRoot, input.telemetryPath, report.records, input.masterSeed, input.dryRun);
        return {
          report,
          reportPath,
          written: reportPath !== null && !input.dryRun,
          telemetryPath: telemetry?.path ?? null,
          telemetryEvents: telemetry?.count ?? 0,
        };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'qa.playtime',
      description:
        'Estimate full-run real-time length from simulated actions times configurable per-action time costs, and evaluate the jam gate (30+ minutes with a clear beginning and ending). Skips when no game adapter is configured.',
      inputSchema: PlaytimeInputSchema,
      outputSchema: PlaytimeOutputSchema,
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR', 'INTERNAL_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Same inputs produce the same report.',
      deterministicSeedField: 'masterSeed',
      handler: async (input, ctx) => {
        const fileCfg = readPlaytimeConfig(ctx.repoRoot);
        let sim: z.infer<typeof SimulationReportSchema>;
        if (input.simulationReportPath) {
          const full = resolveRepoPath(ctx.repoRoot, input.simulationReportPath, 'simulationReportPath');
          if (!existsSync(full)) throw new ToolExecutionError('NOT_FOUND', `Report "${input.simulationReportPath}" not found`, { path: 'simulationReportPath' });
          const parsed = SimulationReportSchema.safeParse(JSON.parse(readFileSync(full, 'utf8')));
          if (!parsed.success) {
            throw new ToolExecutionError('VALIDATION_FAILED', `"${input.simulationReportPath}" is not a qa.simulationReport`, {
              path: 'simulationReportPath',
            });
          }
          sim = parsed.data;
        } else {
          const adapter = input.adapter ?? fileCfg?.adapter ?? null;
          if (!adapter) {
            return {
              passed: false,
              errorCount: 0,
              warningCount: 0,
              skipped: true,
              skipReason: `No game adapter configured (set "adapter" in ${PLAYTIME_CONFIG_PATH} or pass "adapter").`,
              report: null,
              reportPath: null,
              written: false,
              telemetryPath: null,
              telemetryEvents: 0,
            };
          }
          sim = await runSimulation(
            {
              adapter,
              seeds: input.seeds ?? fileCfg?.seeds,
              masterSeed: input.masterSeed ?? fileCfg?.masterSeed ?? 1,
              policy: input.policy ?? fileCfg?.policy ?? { kind: 'random' },
              config: input.config ?? fileCfg?.config ?? {},
              workers: input.workers,
              maxActions: input.maxActions ?? fileCfg?.maxActions ?? 100000,
              outlierZ: 2,
              dryRun: true,
            },
            ctx,
          );
        }
        const report = evaluatePlaytime(sim, input.timeCosts ?? fileCfg?.timeCosts ?? {}, input.thresholds ?? fileCfg?.thresholds ?? {});
        let reportPath: string | null = null;
        if (input.reportPath) reportPath = writeJson(ctx.repoRoot, input.reportPath, report, input.dryRun);
        if (input.failOnGate && !report.passed) {
          throw new ToolExecutionError('VALIDATION_FAILED', 'Playtime gate failed', {
            details: { checks: report.checks.filter((c) => !c.passed) },
          });
        }
        let telemetry: { path: string; count: number } | null = null;
        if (input.telemetryPath) {
          telemetry = writeTelemetryJsonl(ctx.repoRoot, input.telemetryPath, sim.records, input.masterSeed ?? fileCfg?.masterSeed ?? 1, input.dryRun);
        }
        return {
          passed: report.passed,
          errorCount: report.checks.filter((c) => !c.passed).length,
          warningCount: 0,
          skipped: false,
          skipReason: null,
          report,
          reportPath,
          written: reportPath !== null && !input.dryRun,
          telemetryPath: telemetry?.path ?? null,
          telemetryEvents: telemetry?.count ?? 0,
        };
      },
    }),
  );
}

registerToolPack(registerQaTools);
