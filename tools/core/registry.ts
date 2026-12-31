import { z } from 'zod';
import {
  ToolExecutionError,
  type ToolContext,
  type ToolDefinition,
  type ToolResult,
} from './types.ts';

const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]*\.[a-z][a-zA-Z0-9_]*$/;

export interface ToolSummary {
  name: string;
  description: string;
  sideEffect: ToolDefinition['sideEffect'];
  supportsDryRun: boolean;
  idempotency: ToolDefinition['idempotency'];
  deterministicSeedField?: string;
}

export interface ToolDescription extends ToolSummary {
  errorCodes: readonly string[];
  idempotencyNotes: string;
  inputJsonSchema: Record<string, unknown>;
  outputJsonSchema: Record<string, unknown>;
}

export function zodToJsonSchema(schema: z.ZodType, io: 'input' | 'output' = 'output'): Record<string, unknown> {
  return z.toJSONSchema(schema, { io, unrepresentable: 'any' }) as Record<string, unknown>;
}

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  register<TInput, TOutput>(def: ToolDefinition<TInput, TOutput>): this {
    if (!TOOL_NAME_PATTERN.test(def.name)) {
      throw new Error(
        `Tool name "${def.name}" must be namespaced (pattern ${TOOL_NAME_PATTERN.source})`,
      );
    }
    if (this.tools.has(def.name)) {
      throw new Error(`Tool "${def.name}" is already registered`);
    }
    if (def.sideEffect === 'write' && !def.supportsDryRun) {
      throw new Error(`Write tool "${def.name}" must declare supportsDryRun: true`);
    }
    this.tools.set(def.name, def as unknown as ToolDefinition);
    return this;
  }

  registerAll(defs: ReadonlyArray<ToolDefinition<never, unknown>>): this {
    for (const def of defs) {
      this.register(def as unknown as ToolDefinition);
    }
    return this;
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  list(): ToolSummary[] {
    return [...this.tools.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => ({
        name: t.name,
        description: t.description,
        sideEffect: t.sideEffect,
        supportsDryRun: t.supportsDryRun,
        idempotency: t.idempotency,
        ...(t.deterministicSeedField ? { deterministicSeedField: t.deterministicSeedField } : {}),
      }));
  }

  describe(name: string): ToolDescription | undefined {
    const t = this.tools.get(name);
    if (!t) return undefined;
    return {
      name: t.name,
      description: t.description,
      sideEffect: t.sideEffect,
      supportsDryRun: t.supportsDryRun,
      idempotency: t.idempotency,
      idempotencyNotes: t.idempotencyNotes,
      errorCodes: [...t.errorCodes],
      ...(t.deterministicSeedField ? { deterministicSeedField: t.deterministicSeedField } : {}),
      inputJsonSchema: zodToJsonSchema(t.inputSchema, 'input'),
      outputJsonSchema: zodToJsonSchema(t.outputSchema),
    };
  }

  async invoke(name: string, rawInput: unknown, ctx: ToolContext): Promise<ToolResult> {
    const def = this.tools.get(name);
    if (!def) {
      return {
        ok: false,
        tool: name,
        error: {
          code: 'TOOL_NOT_FOUND',
          message: `Unknown tool "${name}"`,
          details: { availableTools: this.list().map((t) => t.name) },
        },
      };
    }

    const parsedInput = def.inputSchema.safeParse(rawInput ?? {});
    if (!parsedInput.success) {
      const first = parsedInput.error.issues[0];
      return {
        ok: false,
        tool: name,
        error: {
          code: 'INVALID_INPUT',
          message: first ? first.message : 'Invalid tool input',
          ...(first && first.path.length > 0 ? { path: first.path.join('.') } : {}),
          details: {
            issues: parsedInput.error.issues.map((i) => ({
              path: i.path.join('.'),
              message: i.message,
              code: i.code,
            })),
          },
        },
      };
    }

    const dryRun =
      typeof parsedInput.data === 'object' &&
      parsedInput.data !== null &&
      'dryRun' in parsedInput.data &&
      Boolean((parsedInput.data as { dryRun?: unknown }).dryRun);

    try {
      const rawOutput = await def.handler(parsedInput.data, ctx);
      const parsedOutput = def.outputSchema.safeParse(rawOutput);
      if (!parsedOutput.success) {
        return {
          ok: false,
          tool: name,
          error: {
            code: 'INVALID_OUTPUT',
            message: `Tool "${name}" produced output that failed schema validation`,
            details: {
              issues: parsedOutput.error.issues.map((i) => ({
                path: i.path.join('.'),
                message: i.message,
              })),
            },
          },
        };
      }
      return {
        ok: true,
        tool: name,
        data: parsedOutput.data,
        ...(def.supportsDryRun ? { dryRun } : {}),
      };
    } catch (err) {
      if (err instanceof ToolExecutionError) {
        return {
          ok: false,
          tool: name,
          error: err.toToolError(),
        };
      }
      return {
        ok: false,
        tool: name,
        error: {
          code: 'INTERNAL_ERROR',
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }
}
