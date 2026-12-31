import type { z } from 'zod';
import type { ProvenanceEntry, ToolError, ToolErrorCode } from '../../src/content/schemas.ts';

export type ToolSideEffect = 'read' | 'write' | 'generate';

export type ToolIdempotency =
  | 'idempotent'
  | 'non-idempotent'
  | 'conditionally-idempotent';

export interface ToolContext {
  repoRoot: string;
  contentDir: string;
  schemasDir: string;
}

export interface ToolDefinition<TInput = unknown, TOutput = unknown> {
  /** Namespaced tool identifier, e.g. "content.validate" or "dev.jump". */
  name: string;
  description: string;
  inputSchema: z.ZodType<TInput>;
  outputSchema: z.ZodType<TOutput>;
  errorCodes: readonly ToolErrorCode[];
  sideEffect: ToolSideEffect;
  supportsDryRun: boolean;
  idempotency: ToolIdempotency;
  idempotencyNotes: string;
  deterministicSeedField?: string;
  handler: (input: TInput, ctx: ToolContext) => Promise<TOutput> | TOutput;
}

export interface ToolSuccessResult<TOutput = unknown> {
  ok: true;
  tool: string;
  data: TOutput;
  dryRun?: boolean;
  provenance?: ProvenanceEntry;
}

export interface ToolFailureResult {
  ok: false;
  tool: string;
  error: ToolError;
}

export type ToolResult<TOutput = unknown> = ToolSuccessResult<TOutput> | ToolFailureResult;

export class ToolExecutionError extends Error {
  readonly code: ToolErrorCode;
  readonly path?: string;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ToolErrorCode,
    message: string,
    options?: { path?: string; details?: Record<string, unknown> },
  ) {
    super(message);
    this.name = 'ToolExecutionError';
    this.code = code;
    this.path = options?.path;
    this.details = options?.details;
  }

  toToolError(): ToolError {
    return {
      code: this.code,
      message: this.message,
      ...(this.path !== undefined ? { path: this.path } : {}),
      ...(this.details !== undefined ? { details: this.details } : {}),
    };
  }
}

export function defineTool<TInput, TOutput>(
  def: ToolDefinition<TInput, TOutput>,
): ToolDefinition<TInput, TOutput> {
  return def;
}
