import { describe, expect, it } from 'vitest';
import { hashSeed, SeededRng } from '../src/engine/rng.ts';

describe('SeededRng', () => {
  it('is deterministic for the same seed', () => {
    const a = new SeededRng(42);
    const b = new SeededRng(42);
    const xs = Array.from({ length: 20 }, () => a.nextFloat());
    const ys = Array.from({ length: 20 }, () => b.nextFloat());
    expect(xs).toEqual(ys);
  });

  it('differs across seeds and stays in range', () => {
    const a = new SeededRng(1);
    const b = new SeededRng(2);
    expect(a.nextFloat()).not.toBe(b.nextFloat());
    const r = new SeededRng(7);
    for (let i = 0; i < 1000; i++) {
      const v = r.nextFloat();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      const n = r.intRange(3, 6);
      expect(n).toBeGreaterThanOrEqual(3);
      expect(n).toBeLessThanOrEqual(6);
    }
  });

  it('resumes from a saved state', () => {
    const a = new SeededRng(99);
    a.nextFloat();
    const saved = a.state;
    const next = a.nextFloat();
    const b = new SeededRng(0);
    b.state = saved;
    expect(b.nextFloat()).toBe(next);
  });

  it('shuffles without losing items', () => {
    const items = [1, 2, 3, 4, 5, 6, 7, 8];
    const out = new SeededRng(5).shuffle(items.slice());
    expect(out.slice().sort((x, y) => x - y)).toEqual(items);
  });

  it('hashes strings to stable 32-bit seeds', () => {
    expect(hashSeed('abc')).toBe(hashSeed('abc'));
    expect(hashSeed('abc')).not.toBe(hashSeed('abd'));
  });
});
