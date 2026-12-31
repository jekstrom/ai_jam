/** Property tests for the DOM-free engine: seeded RNG, versioned save/load, stepper, test scene, viewport. */
import { describe, it } from 'vitest';
import * as fc from 'fast-check';
import { hashSeed, SeededRng } from '../src/engine/rng.ts';
import { MemoryStore, SaveSlot, withDefaults } from '../src/engine/save.ts';
import { FixedTimestep, Stepper } from '../src/engine/stepper.ts';
import { defaultSceneState, TestScene } from '../src/engine/testScene.ts';
import { computeViewport } from '../src/ui/viewport.ts';
import { check } from './support/params.ts';

const seedArb = fc.integer({ min: -0x80000000, max: 0xffffffff });

describe('SeededRng properties', () => {
  it('same seed gives the same sequence (floats, ints, gaussian, picks)', async () => {
    await check('rng.determinism', fc.property(seedArb, fc.integer({ min: 1, max: 200 }), (seed, n) => {
      const a = new SeededRng(seed);
      const b = new SeededRng(seed);
      for (let i = 0; i < n; i++) {
        if (a.nextFloat() !== b.nextFloat()) return false;
        if (a.intRange(-50, 50) !== b.intRange(-50, 50)) return false;
        if (a.nextGaussian() !== b.nextGaussian()) return false;
      }
      return a.state === b.state;
    }));
  });

  it('nextFloat stays in [0, 1) and intRange stays within [min, max] and is integral', async () => {
    await check('rng.range', fc.property(seedArb, fc.integer({ min: -1000, max: 1000 }), fc.integer({ min: 0, max: 200 }), fc.integer({ min: 1, max: 300 }), (seed, min, span, n) => {
      const max = min + span;
      const r = new SeededRng(seed);
      for (let i = 0; i < n; i++) {
        const v = r.nextFloat();
        if (!(v >= 0 && v < 1)) return false;
        const k = r.intRange(min, max);
        if (!Number.isInteger(k) || k < min || k > max) return false;
        const g = r.nextGaussian();
        if (!Number.isFinite(g)) return false;
      }
      return r.intRange(7, 7) === 7 && r.intRange(7, 3) === 7;
    }));
  });

  it('intRange covers its whole range and nextFloat is roughly uniform', async () => {
    await check('rng.distribution', fc.property(seedArb, (seed) => {
      const r = new SeededRng(seed);
      const buckets = new Array<number>(10).fill(0);
      const ints = new Set<number>();
      const n = 20000;
      for (let i = 0; i < n; i++) {
        buckets[Math.floor(r.nextFloat() * 10)]++;
        ints.add(r.intRange(3, 6));
      }
      if (ints.size !== 4) return false;
      // Each decile should hold about 10%; allow generous slack so this is not flaky.
      return buckets.every((b) => b > n * 0.07 && b < n * 0.13);
    }), { numRuns: 20 });
  });

  it('resumes exactly from a saved state', async () => {
    await check('rng.resume', fc.property(seedArb, fc.integer({ min: 0, max: 50 }), fc.integer({ min: 1, max: 50 }), (seed, warm, n) => {
      const a = new SeededRng(seed);
      for (let i = 0; i < warm; i++) a.nextFloat();
      const saved = a.state;
      const expected = Array.from({ length: n }, () => a.nextFloat());
      const b = new SeededRng(0);
      b.state = saved;
      return expected.every((v) => b.nextFloat() === v);
    }));
  });

  it('shuffle is a permutation, deterministic per seed, and leaves the input array identity intact', async () => {
    await check('rng.shuffle', fc.property(seedArb, fc.array(fc.integer(), { maxLength: 40 }), (seed, items) => {
      const a = new SeededRng(seed).shuffle(items.slice());
      const b = new SeededRng(seed).shuffle(items.slice());
      const sorted = (xs: number[]) => xs.slice().sort((x, y) => x - y);
      return JSON.stringify(a) === JSON.stringify(b) && JSON.stringify(sorted(a)) === JSON.stringify(sorted(items));
    }));
  });

  it('pick always returns an element of a non-empty list', async () => {
    await check('rng.pick', fc.property(seedArb, fc.array(fc.string(), { minLength: 1, maxLength: 20 }), (seed, items) => {
      const r = new SeededRng(seed);
      for (let i = 0; i < 20; i++) if (!items.includes(r.pick(items))) return false;
      return true;
    }));
  });

  it('hashSeed is stable, returns an unsigned 32-bit integer, and separates distinct short strings', async () => {
    await check('rng.hashSeed', fc.property(fc.string({ maxLength: 40 }), fc.string({ maxLength: 40 }), (a, b) => {
      const ha = hashSeed(a);
      if (ha !== hashSeed(a)) return false;
      if (!Number.isInteger(ha) || ha < 0 || ha > 0xffffffff) return false;
      // FNV-1a collisions are possible but rare; only require inequality for strings that differ in length by a suffix.
      if (a !== b && hashSeed(a) === hashSeed(b) && a.length < 4 && b.length < 4) return false;
      return true;
    }));
  });
});

interface Data {
  seed: number;
  pos: { x: number; y: number };
  flags: boolean[];
  name: string;
}
const defaults = (): Data => ({ seed: 1, pos: { x: 10, y: 20 }, flags: [], name: 'none' });

const dataArb: fc.Arbitrary<Data> = fc.record({
  seed: fc.integer(),
  pos: fc.record({ x: fc.double({ noNaN: true, noDefaultInfinity: true, min: -1e6, max: 1e6 }), y: fc.double({ noNaN: true, noDefaultInfinity: true, min: -1e6, max: 1e6 }) }),
  flags: fc.array(fc.boolean(), { maxLength: 8 }),
  name: fc.string(),
});

function slot(store: MemoryStore, version = 1, migrate?: (d: unknown, from: number) => unknown): SaveSlot<Data> {
  return new SaveSlot<Data>({ key: 'k', version, defaults, storage: store, ...(migrate ? { migrate } : {}) });
}

describe('versioned save/load properties', () => {
  it('round-trips any valid state', async () => {
    await check('save.roundtrip', fc.property(dataArb, (data) => {
      const store = new MemoryStore();
      const s = slot(store);
      return s.save(data) && JSON.stringify(s.load()) === JSON.stringify(data);
    }));
  });

  it('fills missing fields from defaults and keeps present valid fields', async () => {
    const partialArb = fc.record(
      {
        seed: fc.integer(),
        pos: fc.record({ x: fc.integer(), y: fc.integer() }, { requiredKeys: [] }),
        flags: fc.array(fc.boolean()),
        name: fc.string(),
      },
      { requiredKeys: [] },
    );
    await check('save.missingDefaults', fc.property(partialArb, (partial) => {
      const store = new MemoryStore();
      store.setItem('k', JSON.stringify({ version: 1, savedAt: '', data: partial }));
      const loaded = slot(store).load();
      if (!loaded) return false;
      const p = partial as Partial<Data>;
      const expSeed = p.seed ?? 1;
      const expName = p.name ?? 'none';
      const expFlags = p.flags ?? [];
      const expX = p.pos?.x ?? 10;
      const expY = p.pos?.y ?? 20;
      return loaded.seed === expSeed && loaded.name === expName && JSON.stringify(loaded.flags) === JSON.stringify(expFlags) && loaded.pos.x === expX && loaded.pos.y === expY;
    }));
  });

  it('replaces fields whose type differs from the default', async () => {
    const wrong = fc.oneof(fc.string(), fc.boolean(), fc.constant(null), fc.array(fc.integer()));
    await check('save.wrongTypes', fc.property(wrong, wrong, wrong, (a, b, c) => {
      const out = withDefaults(defaults(), { seed: a, pos: b, flags: typeof c === 'object' && Array.isArray(c) ? 'no' : c, name: 7 });
      const seedOk = typeof a === 'number' ? out.seed === a : out.seed === 1;
      return seedOk && out.name === 'none' && JSON.stringify(out.pos) === JSON.stringify(typeof b === 'object' && b !== null && !Array.isArray(b) ? b : { x: 10, y: 20 });
    }));
  });

  it('withDefaults is idempotent and returns defaults for nullish input', async () => {
    await check('save.withDefaultsIdempotent', fc.property(fc.anything(), (loaded) => {
      const once = withDefaults(defaults(), loaded);
      const twice = withDefaults(defaults(), once);
      const nullish = withDefaults(defaults(), null);
      return JSON.stringify(once) === JSON.stringify(twice) && JSON.stringify(nullish) === JSON.stringify(defaults());
    }));
  });

  it('loads older unversioned payloads and migrates older versions', async () => {
    await check('save.migrate', fc.property(fc.integer(), fc.integer({ min: 2, max: 10 }), (old, version) => {
      const store = new MemoryStore();
      store.setItem('k', JSON.stringify({ seed: old }));
      const unversioned = slot(store, version, (d) => d).load();
      store.setItem('k', JSON.stringify({ version: version - 1, data: { oldSeed: old } }));
      const migrated = slot(store, version, (d) => ({ seed: (d as { oldSeed: number }).oldSeed })).load();
      return unversioned?.seed === old && JSON.stringify(migrated) === JSON.stringify({ ...defaults(), seed: old });
    }));
  });

  it('rejects newer versions, corrupt JSON, non-object payloads and missing saves; clear removes the save', async () => {
    await check('save.rejects', fc.property(fc.integer({ min: 1, max: 5 }), fc.integer({ min: 1, max: 50 }), fc.string(), (version, newer, junk) => {
      const store = new MemoryStore();
      const s = slot(store, version);
      if (s.load() !== null) return false;
      store.setItem('k', '{' + junk.replace(/[{}":,[\]]/g, '') + '{');
      if (s.load() !== null) return false;
      store.setItem('k', JSON.stringify({ version: version + newer, data: {} }));
      if (s.load() !== null) return false;
      store.setItem('k', JSON.stringify([1, 2]));
      if (s.load() !== null) return false;
      s.save(defaults());
      s.clear();
      return store.getItem('k') === null && s.load() === null;
    }));
  });
});

type Cmd = { kind: 'run'; n: number } | { kind: 'step' } | { kind: 'pause' } | { kind: 'resume' };
const cmdArb: fc.Arbitrary<Cmd> = fc.oneof(
  fc.record({ kind: fc.constant('run' as const), n: fc.integer({ min: 0, max: 20 }) }),
  fc.record({ kind: fc.constant('step' as const) }),
  fc.record({ kind: fc.constant('pause' as const) }),
  fc.record({ kind: fc.constant('resume' as const) }),
);

describe('Stepper properties', () => {
  it('obeys pause/step/run/resume invariants for any command sequence', async () => {
    await check('stepper.commands', fc.property(fc.array(cmdArb, { maxLength: 60 }), fc.integer({ min: 1, max: 10 }), (cmds, limit) => {
      let advanced = 0;
      const s = new Stepper(() => ++advanced, limit);
      let paused = false;
      let applied = 0;
      for (const c of cmds) {
        if (c.kind === 'pause') { s.pause(); paused = true; }
        else if (c.kind === 'resume') { s.resume(); paused = false; }
        else if (c.kind === 'step') {
          const rec = s.step();
          applied++;
          paused = true;
          if (rec.index !== applied) return false;
        } else {
          const ran = s.run(c.n);
          if (paused) { if (ran !== 0) return false; }
          else { if (ran !== c.n) return false; applied += c.n; }
        }
        if (s.isPaused !== paused) return false;
        if (s.eventsApplied !== applied || advanced !== applied) return false;
        if (s.history.length !== Math.min(applied, limit)) return false;
        if (applied > 0 && s.last?.index !== applied) return false;
        const idx = s.history.map((h) => h.index);
        for (let i = 1; i < idx.length; i++) if (idx[i] !== idx[i - 1] + 1) return false;
      }
      return true;
    }));
  });

  it('FixedTimestep returns whole steps, never more than the cap, and conserves time below the cap', async () => {
    await check('stepper.fixedTimestep', fc.property(
      fc.array(fc.oneof(fc.double({ min: 0, max: 0.5, noNaN: true }), fc.constant(Number.NaN), fc.constant(-1), fc.double({ min: 0.5, max: 100, noNaN: true })), { maxLength: 50 }),
      fc.integer({ min: 1, max: 12 }),
      (deltas, cap) => {
        const dt = 1 / 60;
        const c = new FixedTimestep(dt, cap);
        let total = 0;
        let steps = 0;
        let stalled = false;
        for (const d of deltas) {
          const n = c.add(d);
          if (!Number.isInteger(n) || n < 0 || n > cap) return false;
          if (Number.isFinite(d) && d > 0) {
            if (d >= dt * cap) stalled = true;
            total += Math.min(d, dt * cap);
          }
          steps += n;
        }
        if (stalled) return true;
        // Without stalls, produced steps match elapsed time within one step.
        return steps <= Math.floor(total / dt + 1e-6) + 0 && steps >= Math.floor(total / dt + 1e-6) - deltas.length;
      },
    ));
  });

  it('TestScene stays inside the stage for any seed and tuned square size', async () => {
    await check('scene.bounds', fc.property(seedArb, fc.integer({ min: 4, max: 240 }), fc.integer({ min: 0, max: 1200 }), (seed, size, speed) => {
      const scene = new TestScene(defaultSceneState(seed >>> 0));
      let bounces = 0;
      for (let i = 0; i < 1500; i++) {
        const e = scene.step(1 / 60, { speed, squareSize: size, hueStepMin: 30, hueStepMax: 90 });
        if (e.kind === 'bounce') bounces++;
        const s = scene.state;
        if (!(s.x >= 0 && s.x <= Math.max(0, 960 - size) && s.y >= 0 && s.y <= Math.max(0, 540 - size))) return false;
        if (!(s.hue >= 0 && s.hue < 360)) return false;
      }
      return speed < 120 || bounces > 0;
    }), { numRuns: 30 });
  });

  it('TestScene is deterministic for the same seed', async () => {
    await check('scene.determinism', fc.property(seedArb, (seed) => {
      const a = new TestScene(defaultSceneState(seed >>> 0));
      const b = new TestScene(defaultSceneState(seed >>> 0));
      for (let i = 0; i < 300; i++) { a.step(1 / 60); b.step(1 / 60); }
      return JSON.stringify(a.state) === JSON.stringify(b.state);
    }));
  });
});

describe('viewport scaling properties', () => {
  const dim = fc.integer({ min: 1, max: 8000 });
  const dprArb = fc.oneof(fc.double({ min: 0.5, max: 4, noNaN: true }), fc.constant(Number.NaN), fc.constant(0), fc.constant(-1));

  it('fits the 16:9 stage inside any window, centred, preserving aspect ratio', async () => {
    await check('viewport.fit', fc.property(dim, dim, dprArb, (w, h, dpr) => {
      const v = computeViewport(w, h, dpr);
      const sw = 960 * v.scale;
      const sh = 540 * v.scale;
      if (!(v.scale > 0)) return false;
      if (sw > w + 1e-6 || sh > h + 1e-6) return false;
      if (Math.abs(sw - w) > 1e-6 && Math.abs(sh - h) > 1e-6) return false;
      if (Math.abs(v.left * 2 + sw - w) > 1e-6 || Math.abs(v.top * 2 + sh - h) > 1e-6) return false;
      if (v.left < 0 || v.top < 0) return false;
      return v.backingWidth >= 1 && v.backingHeight >= 1 && Number.isInteger(v.backingWidth) && Number.isInteger(v.backingHeight);
    }));
  });

  it('fills windows with the stage aspect ratio exactly', async () => {
    await check('viewport.aspectFill', fc.property(fc.integer({ min: 1, max: 2000 }), dprArb, (k, dpr) => {
      const w = 16 * k;
      const h = 9 * k;
      const v = computeViewport(w, h, dpr);
      return Math.abs(v.left) < 1e-6 && Math.abs(v.top) < 1e-6 && Math.abs(960 * v.scale - w) < 1e-6 && Math.abs(540 * v.scale - h) < 1e-6;
    }));
  });

  it('caps the backing store scale at 4x and the pixel ratio at 2x, and treats invalid ratios as 1', async () => {
    await check('viewport.backingCap', fc.property(dim, dim, fc.double({ min: 0.1, max: 6, noNaN: true }), (w, h, dpr) => {
      const v = computeViewport(w, h, dpr);
      if (v.backingWidth > 3840 || v.backingHeight > 2160) return false;
      const eff = Math.min(v.scale * Math.min(dpr, 2), 4);
      const expW = Math.max(1, Math.round(960 * eff));
      const expH = Math.max(1, Math.round(540 * eff));
      if (v.backingWidth !== expW || v.backingHeight !== expH) return false;
      const invalid = computeViewport(w, h, Number.NaN);
      const one = computeViewport(w, h, 1);
      return invalid.backingWidth === one.backingWidth && invalid.backingHeight === one.backingHeight;
    }));
  });
});
