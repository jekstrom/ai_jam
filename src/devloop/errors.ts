/**
 * Structured errors shared by every dev-loop operation (browser, dev server, Node client).
 * Every failure is { code, message, details? } so automation can branch on `code`.
 */
import { z } from 'zod';

export const ERROR_CODES = [
  'INVALID_INPUT',
  'UNKNOWN_OPERATION',
  'UNKNOWN_TUNABLE',
  'INVALID_TUNABLE_VALUE',
  'UNKNOWN_SCENE',
  'UNKNOWN_PRESET',
  'INVALID_JUMP',
  'NO_GAME_CONNECTED',
  'GAME_DISCONNECTED',
  'TIMEOUT',
  'INVALID_PATH',
  'WRITE_FAILED',
  'NOT_DEV',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const ToolErrorSchema = z.object({
  code: z.enum(ERROR_CODES),
  message: z.string(),
  details: z.unknown().optional(),
});

export type ToolError = z.infer<typeof ToolErrorSchema>;

export class DevloopError extends Error {
  readonly code: ErrorCode;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'DevloopError';
    this.code = code;
    this.details = details;
  }

  toToolError(): ToolError {
    return this.details === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, details: this.details };
  }
}

export function toToolError(err: unknown): ToolError {
  if (err instanceof DevloopError) return err.toToolError();
  if (err instanceof z.ZodError) {
    return { code: 'INVALID_INPUT', message: 'Input failed validation', details: z.treeifyError(err) };
  }
  if (err instanceof Error) return { code: 'INTERNAL', message: err.message };
  return { code: 'INTERNAL', message: String(err) };
}

/** Formats Zod issues as short "path: message" strings. */
export function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((i) => (i.path.length ? `${i.path.map(String).join('.')}: ${i.message}` : i.message));
}
