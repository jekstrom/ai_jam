import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ContentEntrySchema, type ContentEntry } from '../../src/content/schemas.ts';
import { loadContentSources } from '../core/contentStore.ts';
import { ToolExecutionError } from '../core/types.ts';
import type { GameAdapter } from './adapter.ts';
import { createExampleAdapter, toExampleContent } from './exampleAdapter.ts';

export interface AdapterLoadContext {
  repoRoot: string;
  contentDir: string;
  /** Extra entries (e.g. staged drafts) merged over loaded content by id. */
  extraEntries?: ReadonlyArray<ContentEntry>;
  /** Entry ids removed from loaded content (e.g. to compute a baseline without a draft). */
  excludeEntryIds?: ReadonlyArray<string>;
}

export interface AdapterModule {
  /** Factory exported by a game adapter module. */
  createAdapter?: (ctx: { repoRoot: string; contentDir: string; entries: ContentEntry[] }) => GameAdapter | Promise<GameAdapter>;
  default?: GameAdapter | AdapterModule['createAdapter'];
}

export const EXAMPLE_ADAPTER_ID = 'example.counter';

export async function loadEntries(ctx: AdapterLoadContext): Promise<ContentEntry[]> {
  const sources = await loadContentSources(ctx.contentDir);
  const byId = new Map<string, ContentEntry>();
  for (const raw of sources.entries) {
    const parsed = ContentEntrySchema.safeParse(raw.data);
    if (!parsed.success) {
      throw new ToolExecutionError('VALIDATION_FAILED', `Content entry at ${raw.source} failed schema validation`, {
        path: raw.source,
      });
    }
    byId.set(parsed.data.id, parsed.data);
  }
  for (const id of ctx.excludeEntryIds ?? []) byId.delete(id);
  for (const e of ctx.extraEntries ?? []) byId.set(e.id, e);
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

function assertAdapter(value: unknown, source: string): GameAdapter {
  const a = value as Partial<GameAdapter> | undefined;
  const required: Array<keyof GameAdapter> = [
    'id',
    'configSchema',
    'actionSchema',
    'init',
    'legalActions',
    'applyAction',
    'isTerminal',
    'outcome',
    'metrics',
    'elapsedGameTimeSeconds',
  ];
  const missing = required.filter((k) => a?.[k] === undefined);
  if (!a || missing.length > 0) {
    throw new ToolExecutionError('VALIDATION_FAILED', `Adapter from ${source} is missing: ${missing.join(', ')}`, {
      path: 'adapter',
    });
  }
  return a as GameAdapter;
}

/**
 * Resolve an adapter by id ("example.counter") or by module path relative to the repo root
 * (e.g. "src/game/qaAdapter.ts"). A module exports `createAdapter(ctx)` or a default adapter.
 */
export async function loadAdapter(ref: string, ctx: AdapterLoadContext): Promise<GameAdapter> {
  const entries = await loadEntries(ctx);
  if (ref === EXAMPLE_ADAPTER_ID) {
    return createExampleAdapter(toExampleContent(entries)) as GameAdapter;
  }
  if (!/[./]/.test(ref)) {
    throw new ToolExecutionError('NOT_FOUND', `Unknown adapter "${ref}". Use "${EXAMPLE_ADAPTER_ID}" or a module path.`, {
      path: 'adapter',
      details: { builtin: [EXAMPLE_ADAPTER_ID] },
    });
  }
  const full = isAbsolute(ref) ? ref : resolve(join(ctx.repoRoot, ref));
  if (!existsSync(full)) {
    throw new ToolExecutionError('NOT_FOUND', `Adapter module "${ref}" not found`, { path: 'adapter' });
  }
  const mod = (await import(`${pathToFileURL(full).href}?t=${Date.now()}`)) as AdapterModule;
  const factory = mod.createAdapter ?? (typeof mod.default === 'function' ? (mod.default as AdapterModule['createAdapter']) : undefined);
  if (factory) {
    return assertAdapter(await factory({ repoRoot: ctx.repoRoot, contentDir: ctx.contentDir, entries }), ref);
  }
  return assertAdapter(mod.default, ref);
}
