/**
 * ENG-03 CLI and MCP tool pack: `host.generate`.
 *
 * Loads live content tables and entries from ctx.contentDir and generates
 * deterministic host candidates via src/game/core/hostGenerator.ts.
 */
import { z } from 'zod';
import { ContentEntrySchema, WeightedTableSchema } from '../../src/content/schemas.ts';
import {
  GeneratedHostSchema,
  RunSeedSchema,
  generateHostCandidates,
  type HostEntryLike,
  type HostTableLike,
} from '../../src/game/core/index.ts';
import { loadContentSources } from '../core/contentStore.ts';
import {
  defineTool,
  registerToolPack,
  ToolExecutionError,
  type ToolRegistry,
} from '../core/index.ts';

export function registerHostTools(registry: ToolRegistry): void {
  registry.register(
    defineTool({
      name: 'host.generate',
      description:
        'Deterministically generate one or more host candidates from the live host content tables (class, traits, name, look, HP, Ego, map drive, parry style, tray bonus, class passive).',
      inputSchema: z.strictObject({
        seed: RunSeedSchema,
        index: z.number().int().min(0).max(10_000).optional(),
        count: z.number().int().min(1).max(12).optional(),
      }),
      outputSchema: z.strictObject({
        seed: RunSeedSchema,
        startIndex: z.number().int().min(0),
        count: z.number().int().min(1),
        hosts: z.array(GeneratedHostSchema),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Pure deterministic generation from seed, index/count, and content tables on disk.',
      deterministicSeedField: 'seed',
      handler: async (input, ctx) => {
        const sources = await loadContentSources(ctx.contentDir);
        const tablesById: Record<string, HostTableLike> = {};
        const entriesById: Record<string, HostEntryLike> = {};

        for (const raw of sources.tables) {
          const parsed = WeightedTableSchema.safeParse(raw.data);
          if (!parsed.success) {
            throw new ToolExecutionError(
              'VALIDATION_FAILED',
              `Weighted table at ${raw.source} failed schema validation`,
              { path: raw.source },
            );
          }
          tablesById[parsed.data.id] = parsed.data;
        }

        for (const raw of sources.entries) {
          const parsed = ContentEntrySchema.safeParse(raw.data);
          if (!parsed.success) {
            throw new ToolExecutionError(
              'VALIDATION_FAILED',
              `Content entry at ${raw.source} failed schema validation`,
              { path: raw.source },
            );
          }
          entriesById[parsed.data.id] = parsed.data;
        }

        const startIndex = input.index ?? 0;
        const count = input.count ?? (input.index !== undefined ? 1 : 3);

        try {
          const hosts = generateHostCandidates(input.seed, count, { tablesById, entriesById }, { startIndex });
          return {
            seed: input.seed,
            startIndex,
            count: hosts.length,
            hosts,
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const code = message.startsWith('Missing ') ? 'NOT_FOUND' : 'VALIDATION_FAILED';
          throw new ToolExecutionError(code, message);
        }
      },
    }),
  );
}

registerToolPack(registerHostTools);
