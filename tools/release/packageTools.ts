import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import { defineTool, ToolExecutionError, type ToolRegistry } from '../core/index.ts';
import { resolveInsideRepo, sha256File, toPosixRelPath } from '../assets/manifestOps.ts';
// @ts-expect-error plain JS module without type declarations
import { validateZip } from '../../scripts/zip-validate.mjs';
// @ts-expect-error plain JS module without type declarations
import { checkTrailer, probeDuration } from '../../scripts/trailer.mjs';

const execFileAsync = promisify(execFile);
const scriptsDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts');

function repoPath(repoRoot: string, p: string): string {
  return isAbsolute(p) ? resolveInsideRepo(repoRoot, p) : resolveInsideRepo(repoRoot, p);
}

export function registerPackagingTools(registry: ToolRegistry): void {
  registry.register(
    defineTool({
      name: 'build.package',
      description:
        'Build the browser export of the workspace root, write dist-zip/<name>-<version>.zip with index.html at the root, and validate it (npm run package). Returns the ZIP path, size in bytes, SHA-256, entry count and validation errors/warnings. Supports dryRun (reports the planned ZIP path without building).',
      inputSchema: z.strictObject({
        skipBuild: z.boolean().default(false).describe('Package the existing dist/ without running the build.'),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        path: z.string(),
        absolutePath: z.string(),
        bytes: z.number().int().min(0).nullable(),
        sha256: z.string().nullable(),
        entries: z.number().int().min(0).nullable(),
        valid: z.boolean().nullable(),
        errors: z.array(z.string()),
        warnings: z.array(z.string()),
        dryRun: z.boolean(),
        written: z.boolean(),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Rebuilding unchanged sources produces an equivalent ZIP.',
      handler: async (input, ctx) => {
        const pkgPath = join(ctx.repoRoot, 'package.json');
        if (!existsSync(pkgPath)) throw new ToolExecutionError('NOT_FOUND', `No package.json in workspace root ${ctx.repoRoot}`);
        const { readFileSync } = await import('node:fs');
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name: string; version: string };
        const zipAbs = join(ctx.repoRoot, 'dist-zip', `${pkg.name}-${pkg.version}.zip`);
        const planned = {
          path: toPosixRelPath(ctx.repoRoot, zipAbs),
          absolutePath: zipAbs,
          dryRun: input.dryRun,
        };
        if (input.dryRun) {
          return { ...planned, bytes: null, sha256: null, entries: null, valid: null, errors: [], warnings: [], written: false };
        }
        const args = [join(scriptsDir, 'package.mjs'), '--root', ctx.repoRoot, ...(input.skipBuild ? ['--skip-build'] : [])];
        let log = '';
        try {
          const res = await execFileAsync(process.execPath, args, { cwd: ctx.repoRoot, maxBuffer: 32 * 1024 * 1024 });
          log = `${res.stdout}\n${res.stderr}`;
        } catch (err) {
          const e = err as { stdout?: string; stderr?: string; message?: string };
          if (!existsSync(zipAbs)) {
            throw new ToolExecutionError('IO_ERROR', `Packaging failed: ${(e.stderr || e.message || '').slice(-2000)}`);
          }
          log = `${e.stdout ?? ''}\n${e.stderr ?? ''}`;
        }
        const r = validateZip(zipAbs) as { bytes: number; sha256: string; entries: number; errors: string[]; warnings: string[]; ok: boolean };
        if (!r.ok) {
          throw new ToolExecutionError('VALIDATION_FAILED', `ZIP validation failed for ${planned.path}`, {
            details: { errors: r.errors, warnings: r.warnings, log: log.slice(-2000) },
          });
        }
        return { ...planned, bytes: r.bytes, sha256: r.sha256, entries: r.entries, valid: r.ok, errors: r.errors, warnings: r.warnings, written: true };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'trailer.convert',
      description:
        'Convert a gameplay recording (WebM or other ffmpeg input) to a 1920x1080 H.264/AAC MP4 at 60 fps with faststart (npm run trailer -- convert). Default output is the input path with -1080p.mp4. Supports dryRun.',
      inputSchema: z.strictObject({
        input: z.string().min(1),
        output: z.string().min(1).optional(),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        input: z.string(),
        output: z.string(),
        absoluteOutput: z.string(),
        durationSeconds: z.number().nullable(),
        bytes: z.number().int().min(0).nullable(),
        sha256: z.string().nullable(),
        dryRun: z.boolean(),
        written: z.boolean(),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Converting the same input again rewrites the same output.',
      handler: async (input, ctx) => {
        const inAbs = repoPath(ctx.repoRoot, input.input);
        if (!existsSync(inAbs)) throw new ToolExecutionError('NOT_FOUND', `No such file: ${input.input}`, { path: 'input' });
        const outAbs = input.output ? repoPath(ctx.repoRoot, input.output) : inAbs.replace(/\.[^./]+$/, '') + '-1080p.mp4';
        if (!outAbs.endsWith('.mp4')) throw new ToolExecutionError('INVALID_INPUT', 'output must end in .mp4', { path: 'output' });
        const base = {
          input: toPosixRelPath(ctx.repoRoot, inAbs),
          output: toPosixRelPath(ctx.repoRoot, outAbs),
          absoluteOutput: outAbs,
          dryRun: input.dryRun,
        };
        if (input.dryRun) return { ...base, durationSeconds: null, bytes: null, sha256: null, written: false };
        mkdirSync(dirname(outAbs), { recursive: true });
        try {
          // Same arguments as scripts/trailer.mjs convert, but ffmpeg output is captured so it
          // never leaks onto the MCP stdio channel.
          await execFileAsync('ffmpeg', [
            '-y', '-i', inAbs,
            '-vf', 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,fps=60,format=yuv420p',
            '-c:v', 'libx264', '-preset', 'slow', '-crf', '18',
            '-c:a', 'aac', '-b:a', '192k',
            '-movflags', '+faststart',
            outAbs,
          ], { maxBuffer: 32 * 1024 * 1024 });
        } catch (err) {
          const e = err as { stderr?: string; message?: string };
          throw new ToolExecutionError('IO_ERROR', `ffmpeg conversion failed: ${(e.stderr || e.message || String(err)).slice(-1500)}`);
        }
        return { ...base, durationSeconds: probeDuration(outAbs) as number, bytes: statSync(outAbs).size, sha256: sha256File(outAbs), written: true };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'trailer.check',
      description:
        'Check trailer length rules (npm run trailer -- check): total duration of all clips at least 60 s, and unedited gameplay clips at least 30 s. Returns per-clip durations and passed.',
      inputSchema: z.strictObject({
        gameplay: z.array(z.string().min(1)).min(1),
        other: z.array(z.string().min(1)).default([]),
      }),
      outputSchema: z.strictObject({
        passed: z.boolean(),
        clips: z.array(z.strictObject({ path: z.string(), seconds: z.number(), gameplay: z.boolean() })),
        gameplaySeconds: z.number(),
        totalSeconds: z.number(),
        okTotal: z.boolean(),
        okGameplay: z.boolean(),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'IO_ERROR'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Read-only duration check.',
      handler: (input, ctx) => {
        const resolveAll = (list: string[], field: string): string[] =>
          list.map((p) => {
            const abs = repoPath(ctx.repoRoot, p);
            if (!existsSync(abs)) throw new ToolExecutionError('NOT_FOUND', `No such file: ${p}`, { path: field });
            return abs;
          });
        const g = resolveAll(input.gameplay, 'gameplay');
        const o = resolveAll(input.other, 'other');
        let r: { clips: Array<{ f: string; d: number }>; gameplaySeconds: number; total: number; okTotal: boolean; okGameplay: boolean };
        try {
          r = checkTrailer(g, o);
        } catch (err) {
          throw new ToolExecutionError('IO_ERROR', `Could not read clip durations: ${err instanceof Error ? err.message : String(err)}`);
        }
        const gset = new Set(g);
        return {
          passed: r.okTotal && r.okGameplay,
          clips: r.clips.map((c) => ({ path: relative(ctx.repoRoot, c.f).split('\\').join('/') || c.f, seconds: c.d, gameplay: gset.has(c.f) })),
          gameplaySeconds: r.gameplaySeconds,
          totalSeconds: r.total,
          okTotal: r.okTotal,
          okGameplay: r.okGameplay,
        };
      },
    }),
  );
}
