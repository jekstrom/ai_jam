/**
 * Finds and runs headless Blender for model3d.render.
 *
 * Search order: BLENDER_PATH, `blender` on PATH, then portable installs under
 * ~/.local/opt/blender-* and /opt/blender-*. When nothing is found the tool returns
 * IO_ERROR with details.requirement = "blender", so callers and tests can tell a missing
 * install apart from a failed render.
 */
import { execFile } from 'node:child_process';
import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ToolExecutionError } from '../core/types.ts';

const execFileAsync = promisify(execFile);

export const BLENDER_SCRIPT_PATH = fileURLToPath(new URL('./blender/render_sprites.py', import.meta.url));

export interface BlenderRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type BlenderRunner = (binary: string, args: readonly string[], timeoutMs: number) => Promise<BlenderRunResult>;

export interface BlenderInstall {
  path: string;
  version: string;
}

let runnerOverride: BlenderRunner | null = null;
let finderOverride: (() => string | null) | null | undefined;

/** Test hook: replace Blender execution. */
export function setBlenderRunnerOverride(r: BlenderRunner | null): void {
  runnerOverride = r;
}

/** Test hook: replace Blender discovery. Pass undefined to restore the real search. */
export function setBlenderFinderOverride(f: (() => string | null) | undefined): void {
  finderOverride = f;
}

function isExecutable(p: string): boolean {
  try {
    accessSync(p, constants.X_OK);
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function portableInstalls(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((n) => n.startsWith('blender'))
      .sort()
      .reverse()
      .map((n) => join(dir, n, 'blender'));
  } catch {
    return [];
  }
}

export function findBlender(env: NodeJS.ProcessEnv = process.env): string | null {
  if (finderOverride !== undefined) return finderOverride ? finderOverride() : null;
  const candidates: string[] = [];
  if (env.BLENDER_PATH && env.BLENDER_PATH.trim() !== '') candidates.push(env.BLENDER_PATH.trim());
  for (const d of (env.PATH ?? '').split(delimiter).filter(Boolean)) candidates.push(join(d, 'blender'));
  candidates.push(...portableInstalls(join(homedir(), '.local', 'opt')));
  candidates.push(...portableInstalls('/opt'));
  for (const c of candidates) {
    if (isExecutable(c)) return c;
  }
  return null;
}

export const defaultBlenderRunner: BlenderRunner = async (binary, args, timeoutMs) => {
  try {
    const res = await execFileAsync(binary, [...args], { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' });
    return { code: 0, stdout: String(res.stdout), stderr: String(res.stderr) };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string; killed?: boolean };
    return {
      code: typeof e.code === 'number' ? e.code : 1,
      stdout: String(e.stdout ?? ''),
      stderr: String(e.stderr ?? '') || e.message,
    };
  }
};

export function getBlenderRunner(): BlenderRunner {
  return runnerOverride ?? defaultBlenderRunner;
}

/** Requires check: returns the Blender path and version, or throws IO_ERROR when Blender is missing. */
export async function requireBlender(): Promise<BlenderInstall> {
  const path = findBlender();
  if (!path) {
    throw new ToolExecutionError(
      'IO_ERROR',
      'Blender is not installed. Install the official portable Blender tarball under ~/.local/opt or /opt, or set BLENDER_PATH to the blender binary.',
      { details: { requirement: 'blender', installed: false } },
    );
  }
  const res = await getBlenderRunner()(path, ['--version'], 60_000);
  const match = /Blender\s+([0-9][^\s]*)/.exec(res.stdout);
  if (res.code !== 0 || !match) {
    throw new ToolExecutionError('IO_ERROR', `Blender at ${path} did not report a version`, {
      details: { requirement: 'blender', installed: true, path, stderr: res.stderr.slice(-500) },
    });
  }
  return { path, version: match[1] };
}
