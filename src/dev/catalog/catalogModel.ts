import { AssetManifestSchema, ContentEntrySchema, type AssetManifest, type ContentEntry } from '../../content/schemas.ts';
import { renderEntryRulesText } from '../../content/text.ts';

/**
 * Pure, DOM-free catalog model shared by the dev catalog page (src/dev/catalog/catalogPage.ts)
 * and the headless content.catalog tool (tools/contentops). Both return the same shape.
 */

export interface CatalogAsset {
  id: string;
  kind: 'image' | 'audio' | 'data';
  path: string;
}

export interface CatalogEntry {
  id: string;
  kind: ContentEntry['kind'];
  name: string;
  tags: string[];
  cost: number | null;
  difficulty: number | null;
  stats: Record<string, number>;
  refs: string[];
  rulesText: string[];
  asset: CatalogAsset | null;
  source: string;
}

export interface CatalogFilter {
  kind?: string;
  tag?: string;
  /** Case-insensitive substring match on id, name, or rules text. */
  search?: string;
}

export interface CatalogData {
  schemaVersion: 1;
  entries: CatalogEntry[];
  kinds: string[];
  tags: string[];
  totalEntries: number;
  issues: Array<{ source: string; message: string }>;
}

export interface RawCatalogSource {
  source: string;
  data: unknown;
}

export function buildCatalog(
  rawEntries: ReadonlyArray<RawCatalogSource>,
  rawManifest: unknown,
  filter: CatalogFilter = {},
): CatalogData {
  const issues: CatalogData['issues'] = [];
  let manifest: AssetManifest | null = null;
  if (rawManifest !== undefined && rawManifest !== null) {
    const parsed = AssetManifestSchema.safeParse(rawManifest);
    if (parsed.success) manifest = parsed.data;
    else issues.push({ source: 'assets/manifest.json', message: parsed.error.issues[0]?.message ?? 'invalid manifest' });
  }
  const assets = new Map((manifest?.assets ?? []).map((a) => [a.id as string, a]));

  const all: CatalogEntry[] = [];
  for (const raw of rawEntries) {
    const parsed = ContentEntrySchema.safeParse(raw.data);
    if (!parsed.success) {
      issues.push({ source: raw.source, message: parsed.error.issues[0]?.message ?? 'invalid entry' });
      continue;
    }
    const e = parsed.data;
    let rulesText: string[];
    try {
      rulesText = renderEntryRulesText(e);
    } catch (err) {
      rulesText = [];
      issues.push({ source: raw.source, message: err instanceof Error ? err.message : String(err) });
    }
    const asset = e.assetId ? assets.get(e.assetId) : undefined;
    all.push({
      id: e.id,
      kind: e.kind,
      name: e.name,
      tags: [...e.tags],
      cost: e.cost ?? null,
      difficulty: e.difficulty ?? null,
      stats: Object.fromEntries(Object.entries(e.stats).sort(([a], [b]) => (a < b ? -1 : 1))),
      refs: [...e.refs],
      rulesText,
      asset: asset ? { id: asset.id, kind: asset.kind, path: asset.path } : null,
      source: raw.source,
    });
  }
  all.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const search = filter.search?.trim().toLowerCase();
  const entries = all.filter((e) => {
    if (filter.kind && e.kind !== filter.kind) return false;
    if (filter.tag && !e.tags.includes(filter.tag)) return false;
    if (search) {
      const hay = [e.id, e.name, ...e.rulesText].join(' ').toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  return {
    schemaVersion: 1,
    entries,
    kinds: [...new Set(all.map((e) => e.kind as string))].sort(),
    tags: [...new Set(all.flatMap((e) => e.tags))].sort(),
    totalEntries: all.length,
    issues,
  };
}

/** Typed hook a game implements so the catalog can spawn an entry into the running game. */
export interface CatalogSpawnHook {
  (entryId: string): CatalogSpawnResult | Promise<CatalogSpawnResult>;
}

export interface CatalogSpawnResult {
  ok: boolean;
  message?: string;
}

export const CATALOG_SPAWN_GLOBAL = '__contentCatalogSpawn';

export function getCatalogSpawnHook(target: unknown = globalThis): CatalogSpawnHook | null {
  const hook = (target as Record<string, unknown> | undefined)?.[CATALOG_SPAWN_GLOBAL];
  return typeof hook === 'function' ? (hook as CatalogSpawnHook) : null;
}

/** Games call this once during dev startup to expose their spawn implementation. */
export function registerCatalogSpawnHook(hook: CatalogSpawnHook, target: Record<string, unknown> = globalThis as unknown as Record<string, unknown>): void {
  target[CATALOG_SPAWN_GLOBAL] = hook;
}
