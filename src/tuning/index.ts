/**
 * The live tunables registry for this app, stored in a hot slot so tuned values
 * survive HMR. Initial values come from data/tunables.json (written back by the
 * dev panel / dev bridge).
 *
 * After HMR the slot may hold a registry built from older declarations. It is
 * rebuilt from the current declarations, carrying over values that are still valid.
 */
import tunablesFile from '../../data/tunables.json';
import { getOrCreateHotSlot } from '../devloop/hotState.ts';
import { TUNABLE_DEFS } from './defs.ts';
import { TunablesFileSchema, TunablesRegistry } from './registry.ts';

export interface TunablesHost {
  registry: TunablesRegistry;
  loadWarnings: string[];
}

function fresh(): TunablesHost {
  const registry = new TunablesRegistry(TUNABLE_DEFS);
  const { warnings } = registry.loadFile(tunablesFile);
  for (const w of warnings) console.warn('[tunables] ' + w);
  return { registry, loadWarnings: warnings };
}

export function getTunables(): TunablesHost {
  const slot = getOrCreateHotSlot<TunablesHost>('tunables', fresh);
  const host = slot.get();
  if (host.registry?.decls !== TUNABLE_DEFS) {
    const next = fresh();
    const previous = typeof host.registry?.all === 'function' ? host.registry.all() : {};
    next.registry.setMany(previous, { ignoreUnknown: true });
    slot.set(next);
    return next;
  }
  return host;
}

export { TUNABLE_DEFS };

// Saving or editing data/tunables.json updates the live registry in place.
// Without this boundary Vite reloads the whole page on every write-back.
if (import.meta.hot) {
  let fromDevServerFile: string | null = null;
  let previousFile: unknown = tunablesFile;
  import.meta.hot.on('ai-jam:tunables-written', (data: { file: string; dev: boolean }) => {
    fromDevServerFile = data.dev ? data.file : null;
  });
  import.meta.hot.accept('../../data/tunables.json', (mod) => {
    const next = (mod as { default?: unknown } | undefined)?.default;
    if (next === undefined) return;
    const host = getTunables();
    const parsed = TunablesFileSchema.safeParse(next);
    const dev = fromDevServerFile !== null && fromDevServerFile === JSON.stringify(next);
    fromDevServerFile = null;
    let warnings: string[] = [];
    if (!parsed.success) {
      warnings = host.registry.loadFile(next).warnings;
    } else {
      // Dev-server write-backs with explicit values are applied to the game
      // before the write returns. Applying them again later could undo a newer change.
      if (!dev) {
        const before = TunablesFileSchema.safeParse(previousFile);
        const old: Record<string, unknown> = before.success ? before.data.values : {};
        const patch: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(parsed.data.values)) {
          if (old[key] !== value) patch[key] = value;
        }
        for (const key of Object.keys(old)) {
          if (!Object.hasOwn(parsed.data.values, key) && host.registry.has(key)) {
            patch[key] = host.registry.decl(key).default;
          }
        }
        warnings = host.registry.loadFile({ version: 1, values: patch }).warnings;
      }
      previousFile = next;
    }
    host.loadWarnings = warnings;
    for (const w of warnings) console.warn('[tunables] ' + w);
    window.dispatchEvent(new Event('ai-jam:tunables-file'));
  });
}
