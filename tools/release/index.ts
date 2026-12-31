import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { z } from 'zod';
import { defineTool, ToolExecutionError } from '../core/types.ts';
import type { ToolRegistry } from '../core/registry.ts';
import {
  CONFIG_PATH, DRY_RUN_LOG, RELEASE_LOG, RESCAN_WARNING,
  butlerError, decideUpload, errorMessage, guarded, packageInfo, profile,
  readConfig, readLog, readRemote, redact, safePath, saveEntry, sha256, writeJson,
} from './core.ts';
import { releaseDeps, type ReleaseDeps } from './deps.ts';
import {
  DecisionSchema, ReleaseConfigSchema, ReleaseLogSchema, RemoteSchema,
  type Decision, type ReleaseConfig, type ReleaseEntry, type Remote,
} from './schemas.ts';

// @ts-expect-error plain JS module
import * as zipValidator from '../../scripts/zip-validate.mjs';

const ZipResultSchema = z.object({
  ok: z.boolean(),
  errors: z.array(z.string()),
  warnings: z.array(z.string()),
  sha256: z.string(),
  bytes: z.number().int().nonnegative(),
});
const validateZip = (zipValidator as unknown as { validateZip: (path: string, options?: { requireIndex?: boolean }) => unknown }).validateZip;

async function butlerInfo(deps: ReleaseDeps, root: string) {
  const binary = deps.findButler();
  if (!binary) return { installed: false, path: null, version: null, error: 'butler is not installed' };
  const r = await deps.runButler(binary, ['-V'], root);
  if (r.code !== 0) return { installed: false, path: binary, version: null, error: 'butler -V failed: ' + butlerError(r, deps) };
  return { installed: true, path: binary, version: redact((r.stdout || r.stderr).split('\n')[0] ?? '', deps), error: null };
}

const ButlerInfoSchema = z.strictObject({
  installed: z.boolean(),
  path: z.string().nullable(),
  version: z.string().nullable(),
  error: z.string().nullable(),
});

async function inspectReady(deps: ReleaseDeps, root: string, config: ReleaseConfig): Promise<{ remote: Remote; decision: Decision; butler: string; key: string }> {
  if (config.gameSlug === null) {
    throw new ToolExecutionError('VALIDATION_FAILED', 'No itch.io game slug is set. Create the itch.io page, then set gameSlug in ' + CONFIG_PATH + '.', { path: 'gameSlug' });
  }
  const butler = deps.findButler();
  if (!butler) throw new ToolExecutionError('NOT_FOUND', 'butler is not installed');
  const key = deps.getKey();
  if (!key) throw new ToolExecutionError('VALIDATION_FAILED', 'BUTLER_API_KEY is not set');
  const user = await profile(deps, key);
  if (user.username.toLowerCase() !== config.itchUser) {
    throw new ToolExecutionError('VALIDATION_FAILED', 'BUTLER_API_KEY belongs to ' + user.username + ', but ' + CONFIG_PATH + ' names ' + config.itchUser + '.');
  }
  const remote = await readRemote(deps, root, config, butler, key);
  return { remote, decision: decideUpload(config, remote), butler, key };
}

function acquireLock(root: string): () => void {
  const path = join(tmpdir(), 'ai-jam-release-' + sha256(Buffer.from(resolve(root))).slice(0, 20) + '.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, 'wx', 0o600);
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      return () => {
        try { unlinkSync(path); } catch { /* already removed */ }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      let stale = false;
      try {
        const pid = Number(readFileSync(path, 'utf8'));
        if (Number.isInteger(pid) && pid > 0) {
          try { process.kill(pid, 0); } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ESRCH') stale = true;
          }
        }
      } catch { /* lock may have disappeared */ }
      if (!stale) throw new ToolExecutionError('VALIDATION_FAILED', 'Another release operation is running in this checkout.');
      try { unlinkSync(path); } catch { /* already removed */ }
    }
  }
  throw new ToolExecutionError('VALIDATION_FAILED', 'Could not acquire the release lock.');
}

const PushInput = z.strictObject({
  dryRun: z.boolean().default(true),
  version: z.string().min(1).max(100).regex(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/).optional(),
  expectedSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

const PushOutput = z.strictObject({
  dryRun: z.boolean(),
  uploaded: z.boolean(),
  canPush: z.boolean(),
  target: z.string().nullable(),
  action: DecisionSchema.shape.action,
  blockers: z.array(z.string()),
  version: z.string(),
  zip: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  sizeBytes: z.number().int().nonnegative(),
  validated: z.literal(true),
  command: z.array(z.string()).nullable(),
  log: z.string(),
  warnings: z.array(z.string()),
});

async function pushHandler(input: z.infer<typeof PushInput>, root: string): Promise<z.infer<typeof PushOutput>> {
  const deps = releaseDeps();
  const config = readConfig(root);
  const dryRun = input.dryRun;

  // Actual uploads fail before building when the target is not ready.
  if (!dryRun) {
    const pre = await inspectReady(deps, root, config);
    if (pre.decision.action === 'refused') {
      throw new ToolExecutionError('VALIDATION_FAILED', 'Release refused: ' + pre.decision.reasons.join(' '), {
        details: { blockers: pre.decision.reasons, warning: RESCAN_WARNING },
      });
    }
  }

  const pkg = packageInfo(root);
  const version = input.version ?? pkg.version;
  const logPath = dryRun ? DRY_RUN_LOG : RELEASE_LOG;
  readLog(root, logPath); // Fail before changing anything if the existing log is corrupt.

  const zipPath = safePath(root, pkg.zip);
  rmSync(zipPath, { force: true });
  const built = await deps.buildAndPackage(root);
  safePath(root, pkg.zip);
  if (!existsSync(zipPath)) {
    throw new ToolExecutionError('VALIDATION_FAILED', 'Build or packaging failed: ' + redact((built.stderr || built.stdout || 'no ZIP was produced').slice(-2000), deps));
  }

  const validation = ZipResultSchema.parse(validateZip(zipPath, { requireIndex: true }));
  const bytes = readFileSync(zipPath);
  const hash = sha256(bytes);
  if (!validation.ok || built.code !== 0) {
    throw new ToolExecutionError('VALIDATION_FAILED', 'ZIP validation failed: ' + redact(
      validation.errors.length > 0 ? validation.errors.join('; ') : (built.stderr || built.stdout || 'package command failed').slice(-2000),
      deps,
    ), { details: { zip: pkg.zip, sha256: hash, sizeBytes: bytes.length, errors: validation.errors } });
  }
  if (validation.sha256 !== hash || validation.bytes !== bytes.length) {
    throw new ToolExecutionError('VALIDATION_FAILED', 'The ZIP changed during validation.');
  }
  if (input.expectedSha256 !== undefined && input.expectedSha256 !== hash) {
    throw new ToolExecutionError('VALIDATION_FAILED', 'The packaged ZIP does not match expectedSha256.', {
      details: { expectedSha256: input.expectedSha256, sha256: hash, sizeBytes: bytes.length },
    });
  }

  const target = config.gameSlug === null ? null : config.itchUser + '/' + config.gameSlug + ':' + config.channel;
  const command = target === null ? null : ['butler', 'push', pkg.zip, target, '--userversion', version];

  let decision: Decision = { action: 'refused', reasons: [] };
  let ready: Awaited<ReturnType<typeof inspectReady>> | null = null;
  try {
    const latest = readConfig(root);
    if (JSON.stringify(latest) !== JSON.stringify(config)) {
      throw new ToolExecutionError('VALIDATION_FAILED', CONFIG_PATH + ' changed while the release was being built.');
    }
    ready = await inspectReady(deps, root, config);
    decision = ready.decision;
  } catch (err) {
    if (!dryRun) {
      saveEntry(root, logPath, {
        timestamp: deps.now().toISOString(), status: 'refused', zip: pkg.zip, sha256: hash,
        sizeBytes: bytes.length, version, commit: deps.gitCommit(root), target, action: 'refused',
        message: errorMessage(err, deps),
      });
      throw err;
    }
    decision = { action: 'refused', reasons: [errorMessage(err, deps)] };
  }

  const entry: ReleaseEntry = {
    timestamp: deps.now().toISOString(),
    status: decision.action === 'refused' ? 'refused' : dryRun ? 'dry-run' : 'prepared',
    zip: pkg.zip,
    sha256: hash,
    sizeBytes: bytes.length,
    version,
    commit: deps.gitCommit(root),
    target,
    action: decision.action,
    message: decision.reasons.length > 0 ? decision.reasons.join(' ') : null,
  };
  const index = saveEntry(root, logPath, entry);

  if (!dryRun) {
    if (!ready || target === null || decision.action === 'refused') {
      throw new ToolExecutionError('VALIDATION_FAILED', 'Release refused: ' + decision.reasons.join(' '), {
        details: { blockers: decision.reasons, sha256: hash, sizeBytes: bytes.length, log: logPath, warning: RESCAN_WARNING },
      });
    }
    // Upload a private snapshot of exactly the bytes that were validated and recorded.
    const snapshotDir = mkdtempSync(join(tmpdir(), 'ai-jam-release-upload-'));
    const snapshot = join(snapshotDir, basename(pkg.zip));
    try {
      writeFileSync(snapshot, bytes);
      const result = await deps.runButler(ready.butler, ['push', snapshot, target, '--userversion', version], root, ready.key);
      if (result.code !== 0) {
        throw new ToolExecutionError('IO_ERROR', 'butler push failed: ' + butlerError(result, deps));
      }
    } catch (err) {
      saveEntry(root, logPath, { ...entry, status: 'failed', message: errorMessage(err, deps) }, index);
      throw new ToolExecutionError('IO_ERROR', errorMessage(err, deps) + '. Check release.status before retrying; the upload may have reached itch.io.', {
        details: { sha256: hash, sizeBytes: bytes.length, log: logPath, warning: RESCAN_WARNING },
      });
    } finally {
      rmSync(snapshotDir, { recursive: true, force: true });
    }

    const warnings: string[] = [];
    try {
      const after = await readRemote(deps, root, config, ready.butler, ready.key);
      if (after.uploads.length > 1 || after.channels.length > 1
        || after.uploads.some((u) => u.channel !== config.channel)
        || after.channels.some((c) => c.name !== config.channel)) {
        warnings.push('The page now has unexpected uploads or channels. Fix the itch.io page before submitting to the jam.');
      }
    } catch (err) {
      warnings.push('Upload succeeded, but the follow-up status check failed: ' + errorMessage(err, deps));
    }
    saveEntry(root, logPath, { ...entry, status: 'uploaded', message: warnings.length > 0 ? warnings.join(' ') : null }, index);
    return {
      dryRun, uploaded: true, canPush: true, target, action: decision.action, blockers: [],
      version, zip: pkg.zip, sha256: hash, sizeBytes: bytes.length, validated: true,
      command, log: logPath,
      warnings: [RESCAN_WARNING, ...validation.warnings, ...warnings],
    };
  }

  const blocked = decision.action === 'refused';
  return {
    dryRun, uploaded: false, canPush: !blocked, target, action: decision.action,
    blockers: decision.reasons, version, zip: pkg.zip, sha256: hash, sizeBytes: bytes.length,
    validated: true, command, log: logPath,
    warnings: [
      RESCAN_WARNING,
      ...validation.warnings,
      ...(blocked ? ['Dry run only: an actual push would be refused.'] : ['Dry run only: nothing was uploaded.']),
      ...(decision.action === 'create' ? ['After the first upload, edit the itch.io page and enable "This file will be played in the browser" for this ZIP.'] : []),
    ],
  };
}

const StatusOutput = z.strictObject({
  config: ReleaseConfigSchema,
  butler: ButlerInfoSchema,
  key: z.strictObject({
    present: z.boolean(),
    valid: z.boolean(),
    username: z.string().nullable(),
    userId: z.number().int().nullable(),
    matchesConfig: z.boolean(),
    error: z.string().nullable(),
  }),
  pageUrl: z.string().nullable(),
  remote: RemoteSchema.nullable(),
  decision: DecisionSchema.nullable(),
  ready: z.boolean(),
  problems: z.array(z.string()),
  warnings: z.array(z.string()),
});

export function registerReleaseTools(registry: ToolRegistry): void {
  registry.register(defineTool({
    name: 'release.status',
    description: 'Read release.config.json, check butler and BUTLER_API_KEY, and list the itch.io channels and all uploads for the configured game.',
    inputSchema: z.strictObject({}),
    outputSchema: StatusOutput,
    errorCodes: ['NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
    sideEffect: 'read',
    supportsDryRun: false,
    idempotency: 'idempotent',
    idempotencyNotes: 'Read-only.',
    handler: async (_input, ctx) => {
      const deps = releaseDeps();
      const root = ctx.repoRoot;
      return guarded(deps, async () => {
        const config = readConfig(root);
        const butler = await butlerInfo(deps, root);
        const problems: string[] = [];
        if (!butler.installed) problems.push(butler.error ?? 'butler is not installed');
        const key = deps.getKey();
        const keyInfo: z.infer<typeof StatusOutput>['key'] = {
          present: Boolean(key), valid: false, username: null, userId: null, matchesConfig: false, error: null,
        };
        if (!key) {
          keyInfo.error = 'BUTLER_API_KEY is not set';
        } else {
          try {
            const user = await profile(deps, key);
            keyInfo.valid = true;
            keyInfo.username = user.username;
            keyInfo.userId = user.id;
            keyInfo.matchesConfig = user.username.toLowerCase() === config.itchUser;
            if (!keyInfo.matchesConfig) keyInfo.error = 'The key belongs to a different itch.io account than ' + CONFIG_PATH + '.';
          } catch (err) {
            keyInfo.error = errorMessage(err, deps);
          }
        }
        if (keyInfo.error) problems.push(keyInfo.error);

        let remote: Remote | null = null;
        let decision: Decision | null = null;
        if (config.gameSlug === null) {
          problems.push('No itch.io game slug is set in ' + CONFIG_PATH + '.');
        } else if (butler.installed && butler.path && key && keyInfo.valid) {
          try {
            remote = await readRemote(deps, root, config, butler.path, key);
            decision = decideUpload(config, remote);
            problems.push(...decision.reasons);
          } catch (err) {
            problems.push(errorMessage(err, deps));
          }
        }
        return {
          config,
          butler,
          key: keyInfo,
          pageUrl: config.gameSlug === null ? null : 'https://' + config.itchUser + '.itch.io/' + config.gameSlug,
          remote,
          decision,
          ready: problems.length === 0,
          problems,
          warnings: [RESCAN_WARNING],
        };
      });
    },
  }));

  registry.register(defineTool({
    name: 'release.push',
    description: 'Build, package and validate the game ZIP, record its SHA-256 and size, and upload it to the single configured itch.io channel. Defaults to a dry run that uploads nothing.',
    inputSchema: PushInput,
    outputSchema: PushOutput,
    errorCodes: ['NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
    sideEffect: 'write',
    supportsDryRun: true,
    idempotency: 'non-idempotent',
    idempotencyNotes: 'Each actual push creates a new butler build in the same channel and appends to the release log. Dry runs write ignored build output and a dry-run record.',
    handler: async (input, ctx) => {
      const deps = releaseDeps();
      return guarded(deps, async () => {
        const unlock = acquireLock(ctx.repoRoot);
        try {
          return await pushHandler(input, ctx.repoRoot);
        } finally {
          unlock();
        }
      });
    },
  }));

  registry.register(defineTool({
    name: 'release.configure',
    description: 'Update release.config.json, for example to set the itch.io game slug after the page is created. Does not contact itch.io.',
    inputSchema: z.strictObject({
      changes: z.strictObject({
        itchUser: ReleaseConfigSchema.shape.itchUser.optional(),
        gameSlug: ReleaseConfigSchema.shape.gameSlug.optional(),
        channel: ReleaseConfigSchema.shape.channel.optional(),
        allowReplaceSameChannel: z.boolean().optional(),
      }),
      dryRun: z.boolean().default(true),
    }),
    outputSchema: z.strictObject({
      before: ReleaseConfigSchema,
      after: ReleaseConfigSchema,
      applied: z.boolean(),
    }),
    errorCodes: ['NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
    sideEffect: 'write',
    supportsDryRun: true,
    idempotency: 'idempotent',
    idempotencyNotes: 'Applying the same changes again leaves the same configuration.',
    handler: async (input, ctx) => {
      const deps = releaseDeps();
      return guarded(deps, async () => {
        const root = ctx.repoRoot;
        const unlock = acquireLock(root);
        try {
          const before = readConfig(root);
          const c = input.changes;
          const after = ReleaseConfigSchema.parse({
            ...before,
            ...(c.itchUser !== undefined ? { itchUser: c.itchUser } : {}),
            ...(c.gameSlug !== undefined ? { gameSlug: c.gameSlug } : {}),
            ...(c.channel !== undefined ? { channel: c.channel } : {}),
            uploadPolicy: {
              ...before.uploadPolicy,
              ...(c.allowReplaceSameChannel !== undefined ? { allowReplaceSameChannel: c.allowReplaceSameChannel } : {}),
            },
          });
          if (!input.dryRun) writeJson(root, CONFIG_PATH, after);
          return { before, after, applied: !input.dryRun };
        } finally {
          unlock();
        }
      });
    },
  }));

  registry.register(defineTool({
    name: 'release.history',
    description: 'Read the recorded release log: actual uploads from docs/releases.json or local dry runs from reports/release-dry-runs.json.',
    inputSchema: z.strictObject({ kind: z.enum(['uploads', 'dry-runs']).default('uploads') }),
    outputSchema: ReleaseLogSchema,
    errorCodes: ['NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
    sideEffect: 'read',
    supportsDryRun: false,
    idempotency: 'idempotent',
    idempotencyNotes: 'Read-only.',
    handler: (input, ctx) => readLog(ctx.repoRoot, input.kind === 'uploads' ? RELEASE_LOG : DRY_RUN_LOG),
  }));
}
