import { isAbsolute, relative, resolve } from 'node:path';
import { ToolExecutionError } from '../core/types.ts';

/** Resolve a repo-relative output path and refuse paths that escape the repository. */
export function resolveRepoPath(repoRoot: string, p: string, field = 'path'): string {
  const full = isAbsolute(p) ? resolve(p) : resolve(repoRoot, p);
  const rel = relative(repoRoot, full);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new ToolExecutionError('INVALID_INPUT', `Path "${p}" is outside the repository`, { path: field });
  }
  return full;
}

export function toRepoRelative(repoRoot: string, full: string): string {
  return relative(repoRoot, full).split('\\').join('/');
}
