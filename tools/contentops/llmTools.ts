import { z } from 'zod';
import { ProvenanceEntrySchema, type ProvenanceEntry } from '../../src/content/schemas.ts';
import { registerToolPack, type ToolRegistry } from '../core/index.ts';
import { defineTool, ToolExecutionError } from '../core/types.ts';
import { appendAiLogRow, formatAiLogRow, provenanceLogLabel, resolveInsideRepo } from '../assets/manifestOps.ts';
import {
  AiProviderSchema,
  RequestPreviewSchema,
  RoutingError,
  TargetSchema,
  readLlmConfig,
  resolveTextRoute,
} from '../llm/routing.ts';
import { GeminiError, buildTextRequest, generateText, sha256 } from './geminiStructured.ts';

const LlmInputSchema = z.strictObject({
  prompt: z.string().min(1).refine((s) => s.trim().length > 0, 'prompt must not be blank'),
  system: z.string().optional(),
  provider: AiProviderSchema.optional().describe('Text provider: gemini or openai. Defaults to tools/llm/models.json.'),
  model: z.string().min(1).optional().describe('Model ID for the selected provider. Defaults to the configured model.'),
  role: z.enum(['heavy', 'small']).default('heavy').describe('heavy is the default; small uses the cheaper model configured for the provider.'),
  discipline: z.enum(['design', 'code', 'art', 'audio', 'writing', 'video', 'other']).default('other'),
  dryRun: z.boolean().default(false),
});

const LlmOutputSchema = z.strictObject({
  provider: AiProviderSchema,
  model: z.string(),
  text: z.string(),
  dryRun: z.boolean(),
  request: RequestPreviewSchema.optional().describe('dryRun only: the HTTP request that would be sent, without credentials.'),
  fallbacks: z.array(TargetSchema).optional(),
  provenance: ProvenanceEntrySchema.optional(),
  aiLogAppended: z.boolean(),
});

export function registerLlmTools(registry: ToolRegistry): void {
  registry.register(
    defineTool({
      name: 'llm.generate',
      description:
        'Generate text with Gemini (default) or OpenAI using the models in tools/llm/models.json. Returns provenance and appends a disclosure row to docs/AI_LOG.md. dryRun returns the request without calling the provider or writing files.',
      inputSchema: LlmInputSchema,
      outputSchema: LlmOutputSchema,
      errorCodes: ['INVALID_INPUT', 'MISSING_KEY', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'generate',
      supportsDryRun: true,
      idempotency: 'non-idempotent',
      idempotencyNotes: 'Each call asks the model again.',
      handler: async (input, ctx) => {
        try {
          const route = resolveTextRoute(readLlmConfig(), input);
          if (input.dryRun) {
            return {
              provider: route.provider,
              model: route.model,
              text: '',
              dryRun: true,
              request: buildTextRequest(route, 0, { prompt: input.prompt, system: input.system }),
              fallbacks: route.chain.slice(1),
              aiLogAppended: false,
            };
          }
          resolveInsideRepo(ctx.repoRoot, 'docs/AI_LOG.md');
          const result = await generateText({
            prompt: input.prompt,
            ...(input.system !== undefined ? { system: input.system } : {}),
            provider: route.provider,
            ...(input.model !== undefined ? { model: input.model } : {}),
            role: input.role,
          });
          const provenance: ProvenanceEntry = {
            schemaVersion: 1,
            timestamp: new Date().toISOString(),
            tool: 'llm.generate',
            discipline: input.discipline,
            provider: result.provider,
            model: result.model,
            promptHash: sha256(input.system ? `${input.system}\n${input.prompt}` : input.prompt),
            inputs: [`role=${input.role}`],
            outputs: [],
          };
          const log = appendAiLogRow(
            ctx.repoRoot,
            formatAiLogRow({
              date: provenance.timestamp.slice(0, 10),
              discipline: input.discipline,
              toolAndModel: provenanceLogLabel(provenance),
              purpose: `Generated text (role ${input.role}, prompt sha256 ${provenance.promptHash!.slice(0, 12)})`,
              review: 'Pending review',
            }),
          );
          return {
            provider: result.provider,
            model: result.model,
            text: result.text,
            dryRun: false,
            provenance,
            aiLogAppended: log.appended,
          };
        } catch (err) {
          if (err instanceof RoutingError) throw new ToolExecutionError(err.code, err.message);
          if (err instanceof GeminiError) {
            throw new ToolExecutionError(err.missingKey ? 'MISSING_KEY' : err.kind === 'config' ? 'INVALID_INPUT' : 'IO_ERROR', err.message);
          }
          throw err;
        }
      },
    }),
  );
}

registerToolPack(registerLlmTools);
