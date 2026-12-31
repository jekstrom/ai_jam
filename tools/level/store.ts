import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ContentEntrySchema, WeightedTableSchema, type ContentEntry, type WeightedTable } from '../../src/content/schemas.ts';
import { FloorSpecSchema, RoomChunkSchema, type FloorSpec, type RoomChunk } from '../../src/level/schemas.ts';
import type { RawContentSource } from '../../src/content/validator.ts';
import { formatCanonicalJson, loadContentSources } from '../core/contentStore.ts';
import { ToolExecutionError } from '../core/types.ts';

export type LevelRecordKind = 'room' | 'spec';

export function levelsDir(contentDir: string): string {
  return join(contentDir, 'levels');
}

function subdir(contentDir: string, kind: LevelRecordKind): string {
  return join(levelsDir(contentDir), kind === 'room' ? 'rooms' : 'specs');
}

export function levelFilePath(contentDir: string, kind: LevelRecordKind, id: string): string {
  return join(subdir(contentDir, kind), `${id}.json`);
}

export function relToRepo(repoRoot: string, full: string): string {
  return relative(repoRoot, full).split(sep).join('/');
}

/** Resolves a repo-relative path and refuses to escape the repo root. */
export function resolveInRepo(repoRoot: string, p: string): string {
  const full = isAbsolute(p) ? resolve(p) : resolve(repoRoot, p);
  const rel = relative(repoRoot, full);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new ToolExecutionError('INVALID_INPUT', `Path "${p}" is outside the repository`, { path: 'path' });
  }
  return full;
}

function readJson(full: string, label: string): unknown {
  try {
    return JSON.parse(readFileSync(full, 'utf8')) as unknown;
  } catch (err) {
    throw new ToolExecutionError('IO_ERROR', `Failed to read ${label}: ${err instanceof Error ? err.message : String(err)}`, {
      details: { path: full },
    });
  }
}

export interface LoadedLevelSources {
  rooms: RawContentSource[];
  specs: RawContentSource[];
}

export function loadLevelSources(contentDir: string): LoadedLevelSources {
  const load = (kind: LevelRecordKind): RawContentSource[] => {
    const dir = subdir(contentDir, kind);
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => ({ source: `levels/${kind === 'room' ? 'rooms' : 'specs'}/${f}`, data: readJson(join(dir, f), f) }));
  };
  return { rooms: load('room'), specs: load('spec') };
}

export function parseRooms(sources: ReadonlyArray<RawContentSource>): RoomChunk[] {
  return sources.map((s) => {
    const r = RoomChunkSchema.safeParse(s.data);
    if (!r.success) {
      throw new ToolExecutionError('VALIDATION_FAILED', `Room file ${s.source} failed schema validation`, {
        path: s.source,
        details: { issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
      });
    }
    return r.data;
  });
}

export function parseSpecs(sources: ReadonlyArray<RawContentSource>): FloorSpec[] {
  return sources.map((s) => {
    const r = FloorSpecSchema.safeParse(s.data);
    if (!r.success) {
      throw new ToolExecutionError('VALIDATION_FAILED', `Floor spec file ${s.source} failed schema validation`, {
        path: s.source,
        details: { issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
      });
    }
    return r.data;
  });
}

export async function loadTablesAndEntries(contentDir: string): Promise<{ tables: WeightedTable[]; entries: ContentEntry[] }> {
  const src = await loadContentSources(contentDir);
  const tables: WeightedTable[] = [];
  const entries: ContentEntry[] = [];
  for (const t of src.tables) {
    const p = WeightedTableSchema.safeParse(t.data);
    if (p.success) tables.push(p.data);
  }
  for (const e of src.entries) {
    const p = ContentEntrySchema.safeParse(e.data);
    if (p.success) entries.push(p.data);
  }
  return { tables, entries };
}

export function writeLevelFile(
  repoRoot: string,
  contentDir: string,
  kind: LevelRecordKind,
  record: RoomChunk | FloorSpec,
  dryRun: boolean,
): { action: 'created' | 'updated'; path: string; formatted: string } {
  const full = levelFilePath(contentDir, kind, record.id);
  const existed = existsSync(full);
  const formatted = formatCanonicalJson(record);
  if (!dryRun) {
    mkdirSync(subdir(contentDir, kind), { recursive: true });
    writeFileSync(full, formatted, 'utf8');
  }
  return { action: existed ? 'updated' : 'created', path: relToRepo(repoRoot, full), formatted };
}

export function deleteLevelFile(
  repoRoot: string,
  contentDir: string,
  kind: LevelRecordKind,
  id: string,
  dryRun: boolean,
): { existed: boolean; path: string } {
  const full = levelFilePath(contentDir, kind, id);
  const existed = existsSync(full);
  if (existed && !dryRun) unlinkSync(full);
  return { existed, path: relToRepo(repoRoot, full) };
}

export function writeBinary(repoRoot: string, relPath: string, data: Uint8Array, dryRun: boolean): string {
  const full = resolveInRepo(repoRoot, relPath);
  if (!dryRun) {
    mkdirSync(resolve(full, '..'), { recursive: true });
    writeFileSync(full, data);
  }
  return relToRepo(repoRoot, full);
}

export function writeTextFile(repoRoot: string, relPath: string, text: string, dryRun: boolean): string {
  return writeBinary(repoRoot, relPath, Buffer.from(text, 'utf8'), dryRun);
}

export function readJsonFile(full: string, label: string): unknown {
  if (!existsSync(full)) {
    throw new ToolExecutionError('NOT_FOUND', `${label} not found`, { details: { path: full } });
  }
  return readJson(full, label);
}
