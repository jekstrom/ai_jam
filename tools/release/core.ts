import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import type { ToolErrorCode } from '../../src/content/schemas.ts';
import { ToolExecutionError } from '../core/types.ts';
import type { ReleaseDeps } from './deps.ts';
import {
  ButlerBuildSchema, ReleaseConfigSchema, ReleaseLogSchema,
  type Channel, type Decision, type ReleaseConfig, type ReleaseEntry, type Remote,
} from './schemas.ts';

export const CONFIG_PATH = 'release.config.json';
export const RELEASE_LOG = 'docs/releases.json';
export const DRY_RUN_LOG = 'reports/release-dry-runs.json';
export const RESCAN_WARNING = 'Changing the build after submitting to the jam requires updating the ZIP and resubmitting it for scanning and review. The jam records the SHA-256 of the ZIP it downloads from itch.io.';
export const JAM_START_MS = Date.parse('2027-01-01T06:00:00.000Z');

export function redact(text: string, deps: ReleaseDeps): string {
  const key = deps.getKey();
  if (!key) return text;
  return text.split(key).join('[REDACTED]').split(encodeURIComponent(key)).join('[REDACTED]');
}

export function errorMessage(err: unknown, deps: ReleaseDeps): string {
  return redact(err instanceof Error ? err.message : String(err), deps);
}

export function safePath(root: string, rel: string): string {
  let cur = root;
  for (const part of rel.split('/')) {
    cur = join(cur, part);
    try {
      if (lstatSync(cur).isSymbolicLink()) {
        throw new ToolExecutionError('VALIDATION_FAILED', 'Refusing to use symbolic link: ' + rel);
      }
    } catch (err) {
      if (err instanceof ToolExecutionError) throw err;
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new ToolExecutionError('IO_ERROR', 'Could not inspect ' + rel);
      }
    }
  }
  return cur;
}

function readJson(root: string, rel: string): unknown {
  const path = safePath(root, rel);
  if (!existsSync(path)) throw new ToolExecutionError('NOT_FOUND', rel + ' does not exist', { path: rel });
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new ToolExecutionError('IO_ERROR', 'Could not read ' + rel, { path: rel });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ToolExecutionError('VALIDATION_FAILED', rel + ' is not valid JSON', { path: rel });
  }
}

export function readConfig(root: string): ReleaseConfig {
  const parsed = ReleaseConfigSchema.safeParse(readJson(root, CONFIG_PATH));
  if (!parsed.success) {
    throw new ToolExecutionError('VALIDATION_FAILED', 'Invalid ' + CONFIG_PATH + ': ' + parsed.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join('; '), { path: CONFIG_PATH });
  }
  return parsed.data;
}

export function writeJson(root: string, rel: string, value: unknown): void {
  const path = safePath(root, rel);
  const tmp = path + '.tmp';
  try {
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(tmp) && lstatSync(tmp).isSymbolicLink()) throw new Error('temporary file is a symbolic link');
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
    renameSync(tmp, path);
  } catch {
    throw new ToolExecutionError('IO_ERROR', 'Could not write ' + rel, { path: rel });
  }
}

export function readLog(root: string, rel: string): z.infer<typeof ReleaseLogSchema> {
  const path = safePath(root, rel);
  if (!existsSync(path)) return { schemaVersion: 1, entries: [] };
  const parsed = ReleaseLogSchema.safeParse(readJson(root, rel));
  if (!parsed.success) throw new ToolExecutionError('VALIDATION_FAILED', 'Invalid release log: ' + rel, { path: rel });
  return parsed.data;
}

export function saveEntry(root: string, rel: string, entry: ReleaseEntry, index?: number): number {
  const log = readLog(root, rel);
  const at = index ?? log.entries.length;
  log.entries[at] = entry;
  writeJson(root, rel, ReleaseLogSchema.parse(log));
  return at;
}

const obj = z.record(z.string(), z.unknown());
function asObject(v: unknown, what: string): Record<string, unknown> {
  const p = obj.safeParse(v);
  if (!p.success) throw new ToolExecutionError('IO_ERROR', 'Unexpected itch.io response for ' + what);
  return p.data;
}

// itch.io returns an empty object instead of an empty array for some collections.
function collection(v: unknown, what: string): unknown[] {
  if (Array.isArray(v)) return v as unknown[];
  if (v !== null && typeof v === 'object') return Object.values(v as Record<string, unknown>);
  throw new ToolExecutionError('IO_ERROR', 'Unexpected itch.io response for ' + what);
}

function field(o: Record<string, unknown>, camel: string, snake: string): unknown {
  return o[snake] !== undefined ? o[snake] : o[camel];
}
function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}
function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}
function requiredId(v: unknown, what: string): number {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0) return v;
  throw new ToolExecutionError('IO_ERROR', 'itch.io returned an invalid id for ' + what);
}

export async function profile(deps: ReleaseDeps, key: string): Promise<{ username: string; id: number }> {
  const data = asObject(await deps.fetchJson('/profile', key), 'profile');
  const user = asObject(data.user, 'profile user');
  if (typeof user.username !== 'string' || user.username.length === 0) {
    throw new ToolExecutionError('IO_ERROR', 'itch.io profile has no username');
  }
  return { username: user.username, id: requiredId(user.id, 'profile user') };
}

export function butlerError(result: { stdout: string; stderr: string }, deps: ReleaseDeps): string {
  for (const line of result.stdout.split('\n')) {
    try {
      const m = asObject(JSON.parse(line) as unknown, 'butler');
      if (m.type === 'error' && typeof m.message === 'string') return redact(m.message.split('\n')[0] ?? '', deps);
    } catch {
      // Not a JSON line.
    }
  }
  const first = (result.stderr || result.stdout).split('\n').find((l) => l.trim().length > 0) ?? 'unknown error';
  return redact(first.slice(0, 500), deps);
}

function convertBuild(v: z.infer<typeof ButlerBuildSchema> | null | undefined) {
  return v ? { id: v.id, state: v.state, version: v.version, userVersion: v.userVersion } : null;
}

export function parseButlerStatus(stdout: string): Channel[] {
  const schema = z.object({
    type: z.literal('result'),
    value: z.object({
      channels: z.array(z.object({
        name: z.string(),
        uploadId: z.number().int().nonnegative().optional(),
        head: ButlerBuildSchema.nullish(),
        pending: ButlerBuildSchema.nullish(),
      })).nullable(),
    }),
  });
  for (const line of stdout.split('\n')) {
    let value: unknown;
    try { value = JSON.parse(line) as unknown; } catch { continue; }
    const p = schema.safeParse(value);
    if (p.success) {
      return (p.data.value.channels ?? []).map((c) => ({
        name: c.name,
        uploadId: c.uploadId ?? null,
        head: convertBuild(c.head),
        pending: convertBuild(c.pending),
      }));
    }
  }
  throw new ToolExecutionError('IO_ERROR', 'butler status did not return a readable channel list');
}

function gameMatches(url: string, config: ReleaseConfig): boolean {
  try {
    const u = new URL(url);
    return u.hostname.toLowerCase() === config.itchUser + '.itch.io'
      && u.pathname.replace(/\/+$/, '') === '/' + String(config.gameSlug);
  } catch {
    return false;
  }
}

export async function readRemote(deps: ReleaseDeps, root: string, config: ReleaseConfig, butler: string, key: string): Promise<Remote> {
  if (config.gameSlug === null) throw new ToolExecutionError('VALIDATION_FAILED', 'No game slug is set in ' + CONFIG_PATH);
  const target = config.itchUser + '/' + config.gameSlug;
  const status = await deps.runButler(butler, ['--json', 'status', target], root, key);
  if (status.code !== 0) {
    throw new ToolExecutionError('IO_ERROR', 'butler status failed for ' + target + ': ' + butlerError(status, deps));
  }
  const channels = parseButlerStatus(status.stdout);

  // butler status lists butler channels only. Read every upload as well, so a
  // manually uploaded file on the page is also detected.
  const gamesData = asObject(await deps.fetchJson('/profile/games', key), 'profile games');
  const games = collection(gamesData.games, 'profile games').map((g) => asObject(g, 'game'));
  const matches = games.filter((g) => gameMatches(str(g.url), config));
  const game = matches[0];
  if (!game || matches.length !== 1) {
    throw new ToolExecutionError('NOT_FOUND', 'Could not identify ' + target + ' among the itch.io account\'s games');
  }
  const gameId = requiredId(game.id, 'game');
  const uploadsData = asObject(await deps.fetchJson('/games/' + String(gameId) + '/uploads', key), 'game uploads');
  const uploads = collection(uploadsData.uploads, 'game uploads').map((raw) => {
    const u = asObject(raw, 'upload');
    return {
      id: requiredId(u.id, 'upload'),
      filename: str(u.filename),
      channel: str(field(u, 'channelName', 'channel_name')),
      sizeBytes: Math.max(0, num(u.size)),
      type: str(u.type),
    };
  });
  const created = field(game, 'createdAt', 'created_at');
  const published = field(game, 'publishedAt', 'published_at');
  return {
    game: {
      id: gameId,
      url: str(game.url),
      type: str(game.type),
      minPrice: num(field(game, 'minPrice', 'min_price')),
      createdAt: typeof created === 'string' && created ? created : null,
      publishedAt: typeof published === 'string' && published ? published : null,
    },
    channels,
    uploads,
  };
}

export function decideUpload(config: ReleaseConfig, remote: Remote): Decision {
  const reasons: string[] = [];
  const { channels, uploads, game } = remote;

  if (game.type !== 'html') reasons.push('The itch.io page must have Kind of project set to HTML.');
  if (game.minPrice > 0) reasons.push('The itch.io game must be free.');
  if (game.createdAt === null || !Number.isFinite(Date.parse(game.createdAt)) || Date.parse(game.createdAt) < JAM_START_MS) {
    reasons.push('The itch.io page must be a new page created on or after Jan 1, 2027 00:00 Central.');
  }
  if (game.publishedAt !== null && (!Number.isFinite(Date.parse(game.publishedAt)) || Date.parse(game.publishedAt) < JAM_START_MS)) {
    reasons.push('The itch.io page was published before the jam started.');
  }

  if (channels.length > config.uploadPolicy.maxUploads || uploads.length > config.uploadPolicy.maxUploads) {
    reasons.push('The itch.io page already has more than one channel or upload.');
  }
  for (const c of channels) {
    if (c.name !== config.channel) reasons.push('The itch.io page already has another channel: ' + c.name + '.');
    if (c.pending) reasons.push('Channel ' + c.name + ' still has a pending build; wait for itch.io to finish processing it.');
  }
  for (const u of uploads) {
    if (u.channel !== config.channel) {
      reasons.push('The itch.io page already has an upload outside the ' + config.channel + ' channel: ' + (u.filename || String(u.id)) + '. Pushing would create a second upload.');
    }
  }

  const empty = channels.length === 0 && uploads.length === 0;
  if (!empty && reasons.length === 0) {
    const c = channels[0];
    const u = uploads[0];
    if (!c || !u || (c.uploadId !== null && c.uploadId !== u.id)) {
      reasons.push('The itch.io channel list and upload list disagree; check the page before pushing.');
    } else if (!config.uploadPolicy.allowReplaceSameChannel) {
      reasons.push('Replacing the existing upload is disabled in ' + CONFIG_PATH + '.');
    }
  }
  if (reasons.length > 0) return { action: 'refused', reasons };
  return { action: empty ? 'create' : 'replace', reasons: [] };
}

export function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

export function packageInfo(root: string): { name: string; version: string; zip: string } {
  const raw = asObject(readJson(root, 'package.json'), 'package.json');
  const p = z.object({ name: z.string().min(1), version: z.string().min(1) }).safeParse(raw);
  if (!p.success) throw new ToolExecutionError('VALIDATION_FAILED', 'package.json needs a name and version');
  const file = p.data.name + '-' + p.data.version + '.zip';
  if (basename(file) !== file || file.includes('\\')) {
    throw new ToolExecutionError('VALIDATION_FAILED', 'package.json produces an invalid ZIP filename');
  }
  return { ...p.data, zip: 'dist-zip/' + file };
}

export async function guarded<T>(deps: ReleaseDeps, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ToolExecutionError) {
      const details = err.details
        ? JSON.parse(redact(JSON.stringify(err.details), deps)) as Record<string, unknown>
        : undefined;
      throw new ToolExecutionError(err.code as ToolErrorCode, redact(err.message, deps), {
        ...(err.path !== undefined ? { path: err.path } : {}),
        ...(details !== undefined ? { details } : {}),
      });
    }
    throw new ToolExecutionError('IO_ERROR', errorMessage(err, deps) || 'Release operation failed');
  }
}
