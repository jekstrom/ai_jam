/**
 * Browser- and Node-safe content bundle for the first playable slice.
 * Imports the validated JSON entries authored through `content.upsert` so
 * live tuning edits to content files take effect without code changes.
 */
import dieMemoryD6 from '../../content/entries/die_memory_d6.json' with { type: 'json' };
import enemyAcidOoze from '../../content/entries/enemy_acid_ooze.json' with { type: 'json' };
import enemyGraveGoblin from '../../content/entries/enemy_grave_goblin.json' with { type: 'json' };
import hostBrannoc from '../../content/entries/host_brannoc.json' with { type: 'json' };
import hostClassSorceress from '../../content/entries/host_class_sorceress.json' with { type: 'json' };
import hostClassThief from '../../content/entries/host_class_thief.json' with { type: 'json' };
import hostClassWarrior from '../../content/entries/host_class_warrior.json' with { type: 'json' };
import hostSella from '../../content/entries/host_sella.json' with { type: 'json' };
import hostVesna from '../../content/entries/host_vesna.json' with { type: 'json' };
import runeWarriorWhetstone from '../../content/entries/rune_warrior_whetstone.json' with { type: 'json' };
import type { ContentEntryLike } from './core/fightContentAdapter.ts';

const SLICE_ENTRIES: Readonly<Record<string, ContentEntryLike>> = Object.freeze({
  die_memory_d6: dieMemoryD6 as unknown as ContentEntryLike,
  enemy_acid_ooze: enemyAcidOoze as unknown as ContentEntryLike,
  enemy_grave_goblin: enemyGraveGoblin as unknown as ContentEntryLike,
  host_brannoc: hostBrannoc as unknown as ContentEntryLike,
  host_sella: hostSella as unknown as ContentEntryLike,
  host_vesna: hostVesna as unknown as ContentEntryLike,
  host_class_warrior: hostClassWarrior as unknown as ContentEntryLike,
  host_class_thief: hostClassThief as unknown as ContentEntryLike,
  host_class_sorceress: hostClassSorceress as unknown as ContentEntryLike,
  rune_warrior_whetstone: runeWarriorWhetstone as unknown as ContentEntryLike,
});

export function getSliceContentEntries(): Readonly<Record<string, ContentEntryLike>> {
  return SLICE_ENTRIES;
}
