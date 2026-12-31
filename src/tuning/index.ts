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
import { TunablesRegistry } from './registry.ts';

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
