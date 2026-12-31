import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ContentEntry, WeightedTable } from '../../src/content/schemas.ts';
import type { RawContentSource } from '../../src/content/validator.ts';

export interface LoadedContentSources {
  entries: RawContentSource[];
  tables: RawContentSource[];
  assetManifest?: RawContentSource;
}

async function loadDataFile(fullPath: string): Promise<unknown> {
  const ext = extname(fullPath);
  if (ext === '.json') {
    const raw = readFileSync(fullPath, 'utf8');
    return JSON.parse(raw) as unknown;
  }
  if (ext === '.ts' || ext === '.mjs' || ext === '.js') {
    const url = `${pathToFileURL(fullPath).href}?t=${Date.now()}`;
    const mod = (await import(url)) as { default?: unknown };
    return mod.default;
  }
  throw new Error(`Unsupported content file extension: ${ext}`);
}

async function loadDirectory(
  baseDir: string,
  subDir: string,
): Promise<RawContentSource[]> {
  const targetDir = join(baseDir, subDir);
  if (!existsSync(targetDir)) return [];
  const names = readdirSync(targetDir)
    .filter((f) => ['.json', '.ts', '.mjs', '.js'].includes(extname(f)))
    .sort();

  const results: RawContentSource[] = [];
  for (const name of names) {
    const full = join(targetDir, name);
    const data = await loadDataFile(full);
    results.push({
      source: relative(baseDir, full).replaceAll('\\', '/'),
      data,
    });
  }
  return results;
}

export async function loadContentSources(contentDir: string): Promise<LoadedContentSources> {
  const [entries, tables] = await Promise.all([
    loadDirectory(contentDir, 'entries'),
    loadDirectory(contentDir, 'tables'),
  ]);

  const manifestPath = join(contentDir, 'assets', 'manifest.json');
  let assetManifest: RawContentSource | undefined;
  if (existsSync(manifestPath)) {
    assetManifest = {
      source: 'assets/manifest.json',
      data: await loadDataFile(manifestPath),
    };
  }

  return { entries, tables, assetManifest };
}

export function formatCanonicalJson(data: unknown): string {
  return JSON.stringify(data, null, 2) + '\n';
}

export function entryFilePath(contentDir: string, id: string): string {
  return join(contentDir, 'entries', `${id}.json`);
}

export function tableFilePath(contentDir: string, id: string): string {
  return join(contentDir, 'tables', `${id}.json`);
}

export function writeEntryFile(
  contentDir: string,
  entry: ContentEntry,
  dryRun: boolean,
): { action: 'created' | 'updated'; path: string; formatted: string } {
  const fullPath = entryFilePath(contentDir, entry.id);
  const existed = existsSync(fullPath);
  const formatted = formatCanonicalJson(entry);
  if (!dryRun) {
    mkdirSync(join(contentDir, 'entries'), { recursive: true });
    writeFileSync(fullPath, formatted, 'utf8');
  }
  return {
    action: existed ? 'updated' : 'created',
    path: relative(contentDir, fullPath).replaceAll('\\', '/'),
    formatted,
  };
}

export function writeTableFile(
  contentDir: string,
  table: WeightedTable,
  dryRun: boolean,
): { action: 'created' | 'updated'; path: string; formatted: string } {
  const fullPath = tableFilePath(contentDir, table.id);
  const existed = existsSync(fullPath);
  const formatted = formatCanonicalJson(table);
  if (!dryRun) {
    mkdirSync(join(contentDir, 'tables'), { recursive: true });
    writeFileSync(fullPath, formatted, 'utf8');
  }
  return {
    action: existed ? 'updated' : 'created',
    path: relative(contentDir, fullPath).replaceAll('\\', '/'),
    formatted,
  };
}

export function deleteContentFile(
  contentDir: string,
  recordType: 'entry' | 'table',
  id: string,
  dryRun: boolean,
): { existed: boolean; path: string } {
  const fullPath =
    recordType === 'entry' ? entryFilePath(contentDir, id) : tableFilePath(contentDir, id);
  const existed = existsSync(fullPath);
  if (existed && !dryRun) {
    unlinkSync(fullPath);
  }
  return {
    existed,
    path: relative(contentDir, fullPath).replaceAll('\\', '/'),
  };
}
