import { describe, expect, it } from 'vitest';
import { MemoryStore, SaveSlot, withDefaults } from '../src/engine/save.ts';

interface Data {
  seed: number;
  pos: { x: number; y: number };
  flags: boolean[];
  name: string;
}
const defaults = (): Data => ({ seed: 1, pos: { x: 10, y: 20 }, flags: [], name: 'none' });

describe('versioned save/load', () => {
  it('round-trips data', () => {
    const store = new MemoryStore();
    const slot = new SaveSlot<Data>({ key: 'k', version: 1, defaults, storage: store });
    expect(slot.save({ seed: 5, pos: { x: 1, y: 2 }, flags: [true], name: 'a' })).toBe(true);
    expect(slot.load()).toEqual({ seed: 5, pos: { x: 1, y: 2 }, flags: [true], name: 'a' });
  });

  it('fills missing fields from defaults', () => {
    const store = new MemoryStore();
    store.setItem('k', JSON.stringify({ version: 1, savedAt: '', data: { seed: 9, pos: { x: 3 } } }));
    const slot = new SaveSlot<Data>({ key: 'k', version: 1, defaults, storage: store });
    expect(slot.load()).toEqual({ seed: 9, pos: { x: 3, y: 20 }, flags: [], name: 'none' });
  });

  it('replaces fields of the wrong type with defaults', () => {
    expect(withDefaults(defaults(), { seed: 'x', pos: 4, flags: 'no', name: 7 })).toEqual(defaults());
  });

  it('loads older unversioned payloads and migrates older versions', () => {
    const store = new MemoryStore();
    store.setItem('k', JSON.stringify({ seed: 4 }));
    const slot = new SaveSlot<Data>({
      key: 'k', version: 2, defaults, storage: store,
      migrate: (d) => d,
    });
    expect(slot.load()?.seed).toBe(4);

    store.setItem('k', JSON.stringify({ version: 1, data: { oldSeed: 8 } }));
    const slot2 = new SaveSlot<Data>({
      key: 'k', version: 2, defaults, storage: store,
      migrate: (d) => ({ seed: (d as { oldSeed: number }).oldSeed }),
    });
    expect(slot2.load()).toEqual({ ...defaults(), seed: 8 });
  });

  it('rejects saves from a newer version, corrupt JSON, and missing saves', () => {
    const store = new MemoryStore();
    const slot = new SaveSlot<Data>({ key: 'k', version: 1, defaults, storage: store });
    expect(slot.load()).toBeNull();
    store.setItem('k', '{not json');
    expect(slot.load()).toBeNull();
    store.setItem('k', JSON.stringify({ version: 99, data: {} }));
    expect(slot.load()).toBeNull();
    slot.clear();
    expect(store.getItem('k')).toBeNull();
  });
});
