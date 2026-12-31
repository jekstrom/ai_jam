import { execFile, execFileSync } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { ToolExecutionError } from '../core/types.ts';

export interface ProcessResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ReleaseDeps {
  findButler(): string | null;
  runButler(binary: string, args: string[], root: string, key?: string): Promise<ProcessResult>;
  fetchJson(path: string, key: string): Promise<unknown>;
  buildAndPackage(root: string): Promise<ProcessResult>;
  getKey(): string | undefined;
  now(): Date;
  gitCommit(root: string): string | null;
}

function run(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeout: number): Promise<ProcessResult> {
  return new Promise((done) => {
    const child = execFile(cmd, args, { cwd, env, timeout, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      let code = 0;
      if (err) code = typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
        ? Number((err as unknown as { code: number }).code)
        : 1;
      done({ code, stdout: stdout ?? '', stderr: (stderr ?? '') || (err && !stdout ? err.message : '') });
    });
    child.stdin?.end();
  });
}

function withoutSecrets(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL|_PAT$/i.test(name)) delete env[name];
  }
  return env;
}

export const defaultReleaseDeps: ReleaseDeps = {
  findButler() {
    const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
    const candidates = [
      ...dirs.map((d) => join(d, 'butler')),
      join(homedir(), '.local', 'bin', 'butler'),
      join(homedir(), '.local', 'opt', 'butler', 'butler'),
      resolve('.cache', 'butler', 'butler'),
    ];
    for (const p of candidates) {
      try {
        accessSync(p, constants.X_OK);
        if (statSync(p).isFile()) return resolve(p);
      } catch {
        // Try the next location.
      }
    }
    return null;
  },
  runButler(binary, args, root, key) {
    const env = withoutSecrets();
    if (key) env.BUTLER_API_KEY = key;
    // Point butler at a nonexistent identity file so it only uses BUTLER_API_KEY.
    const identity = join(tmpdir(), 'ai-jam-butler-no-saved-credentials');
    return run(binary, ['--identity', identity, ...args], root, env, args.includes('push') ? 30 * 60_000 : 60_000);
  },
  async fetchJson(path, key) {
    let response: Response;
    try {
      response = await fetch('https://api.itch.io' + path, {
        headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new ToolExecutionError('IO_ERROR', 'Could not reach the itch.io API at ' + path);
    }
    if (!response.ok) {
      throw new ToolExecutionError('VALIDATION_FAILED', 'itch.io API ' + path + ' returned HTTP ' + String(response.status), {
        details: { status: response.status },
      });
    }
    try {
      return await response.json() as unknown;
    } catch {
      throw new ToolExecutionError('IO_ERROR', 'itch.io API ' + path + ' returned invalid JSON');
    }
  },
  async buildAndPackage(root) {
    const env = withoutSecrets();
    const built = await run('npm', ['run', 'build'], root, env, 10 * 60_000);
    if (built.code !== 0) return { code: built.code, stdout: '', stderr: 'Build failed: ' + (built.stderr || built.stdout).slice(-2000) };
    return run(process.execPath, [join(root, 'scripts', 'package.mjs'), '--skip-build'], root, env, 10 * 60_000);
  },
  getKey() {
    const key = process.env.BUTLER_API_KEY?.trim();
    return key ? key : undefined;
  },
  now() {
    return new Date();
  },
  gitCommit(root) {
    try {
      return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return null;
    }
  },
};

let override: ReleaseDeps | null = null;
export function setReleaseDepsOverride(next: ReleaseDeps | null): void {
  override = next;
}
export function releaseDeps(): ReleaseDeps {
  return override ?? defaultReleaseDeps;
}
