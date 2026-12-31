import { z } from 'zod';
import { ToolExecutionError } from './types.ts';

/**
 * Uniform validator result convention (see docs/TOOLING.md, "Validator results").
 * `passed` is true when there are no error-severity issues; warnings do not fail a check.
 */
export const validationResultFields = {
  passed: z.boolean().describe('True when errorCount is 0. Warnings do not make passed false.'),
  errorCount: z.number().int().min(0),
  warningCount: z.number().int().min(0),
};

export const failOnInvalidField = z
  .boolean()
  .default(false)
  .describe('When true, a failed check (passed: false) returns the VALIDATION_FAILED error instead of ok: true.');

export interface ValidationCounts {
  passed: boolean;
  errorCount: number;
  warningCount: number;
}

export function countsFromIssues(issues: ReadonlyArray<{ severity: string }>): ValidationCounts {
  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;
  return { passed: errorCount === 0, errorCount, warningCount };
}

export function enforceFailOnInvalid(tool: string, failOnInvalid: boolean, counts: ValidationCounts, details?: unknown): void {
  if (failOnInvalid && !counts.passed) {
    throw new ToolExecutionError('VALIDATION_FAILED', `${tool} failed: ${counts.errorCount} error(s)`, {
      details: { passed: false, errorCount: counts.errorCount, warningCount: counts.warningCount, ...(details !== undefined ? { issues: details } : {}) },
    });
  }
}
