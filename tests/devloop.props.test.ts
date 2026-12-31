/** Property tests for the dev loop: hot slots, hot swap, tunables, jumps, logs, operations, dev server helpers. */
import { describe, it } from 'vitest';
import * as fc from 'fast-check';
import { resolve, sep } from 'node:path';
import { getOrCreateHotSlot, hasHotSlot, resetHotSlots } from '../src/devloop/hotState.ts';
import { HotSlot } from '../src/devloop/hotSwap.ts';
import { TunablesRegistry, serializeTunablesFile, validateDecls, type TunableDecls } from '../src/tuning/registry.ts';
import { TUNABLE_DEFS } from '../src/tuning/defs.ts';
import { parseJumpRequest, parseJumpSearch } from '../src/devloop/jumps.ts';
import { stateForJump } from '../src/devloop/jumpState.ts';
import { LogBuffer } from '../src/devloop/logs.ts';
import { DEVLOOP_OPERATIONS, describeOperations, findOperation } from '../src/devloop/operations.ts';
import { buildTunablesFile, safeOutputPath } from '../tools/devbridge/vitePlugin.ts';
import { check } from './support/params.ts';

const keyArb = fc.stringMatching(/^[a-z][a-z0-9]{0,6}$/);

describe('hot state slot properties', () => {
  it('creates once, restores the latest value on later evaluations, and forgets cleared keys', async () => {
    await check('hotState.restore', fc.property(keyArb, fc.array(fc.integer(), { minLength: 1, maxLength: 8 }), (key, values) => {
      resetHotSlots();
      let slot = getOrCreateHotSlot(key, () => ({ n: values[0] }));
      if (slot.restored || slot.get().n !== values[0]) return false;
      for (const v of values.slice(1)) {
        slot.get().n = v;
        slot = getOrCreateHotSlot(key, () => ({ n: -1 }));
        if (!slot.restored || slot.get().n !== v) return false;
      }
      if (!hasHotSlot(key)) return false;
      slot.clear();
      if (hasHotSlot(key)) return false;
      const fresh = getOrCreateHotSlot(key, () => ({ n: 7 }));
      return !fresh.restored && fresh.get().n === 7;
    }));
  });

  it('migrates restored values through the migration function', async () => {
    await check('hotState.migrate', fc.property(keyArb, fc.integer(), fc.integer(), (key, v, w) => {
      resetHotSlots();
      getOrCreateHotSlot<{ v: number }>(key, () => ({ v }));
      const again = getOrCreateHotSlot<{ v: number; w: number }>(key, () => ({ v: 0, w: 0 }), (prev) => ({ ...(prev as { v: number }), w }));
      return again.restored && again.get().v === v && again.get().w === w;
    }));
  });
});

describe('hot swap slot properties', () => {
  it('swaps in place, counts swaps, and notifies every listener with next and previous', async () => {
    await check('hotSwap.sequence', fc.property(fc.array(fc.nat({ max: 1000 }), { maxLength: 20 }), fc.integer({ min: 1, max: 3 }), (revisions, listeners) => {
      const slot = new HotSlot('s', { id: 'scene', revision: -1 });
      const seen: Array<Array<[number | undefined, number | undefined]>> = Array.from({ length: listeners }, () => []);
      for (const s of seen) slot.onSwap((next, prev) => s.push([next.revision, prev.revision]));
      let prevRev: number | undefined = -1;
      for (const r of revisions) {
        slot.swap({ id: 'scene', revision: r });
        if (slot.current.revision !== r) return false;
        for (const s of seen) {
          const last = s[s.length - 1];
          if (s.length !== slot.swapCount || last[0] !== r || last[1] !== prevRev) return false;
        }
        prevRev = r;
      }
      return slot.swapCount === revisions.length;
    }));
  });

  it('refuses swaps with a different id or no implementation and leaves the slot unchanged', async () => {
    await check('hotSwap.refuses', fc.property(fc.string({ minLength: 1, maxLength: 8 }).filter((s) => s !== 'scene'), fc.boolean(), (otherId, missing) => {
      const slot = new HotSlot('s', { id: 'scene', revision: 1 });
      let threw = false;
      try {
        slot.swap((missing ? undefined : { id: otherId }) as { id: string; revision: number });
      } catch (e) {
        threw = e instanceof Error && (missing ? /no implementation/ : /id changed/).test(e.message);
      }
      return threw && slot.current.id === 'scene' && slot.swapCount === 0;
    }));
  });
});

type NumDecl = { kind: 'number'; group: string; description: string; default: number; min: number; max: number; integer?: boolean };
const numDeclArb: fc.Arbitrary<NumDecl> = fc
  .tuple(fc.integer({ min: -100, max: 100 }), fc.integer({ min: 0, max: 200 }), fc.boolean())
  .chain(([min, span, integer]) =>
    fc.integer({ min, max: min + span }).map((def) => ({ kind: 'number' as const, group: 'g', description: '', default: def, min, max: min + span, ...(integer ? { integer } : {}) })),
  );

describe('tunables registry properties', () => {
  it('starter declarations are valid, and defaults outside range or bad keys are reported', async () => {
    await check('tunables.decls', fc.property(numDeclArb, fc.integer({ min: 1, max: 50 }), fc.boolean(), (decl, over, badKey) => {
      if (validateDecls(TUNABLE_DEFS).length !== 0) return false;
      const bad: TunableDecls = {
        [badKey ? 'Bad Key' : 'g.x']: { ...decl, default: decl.max + over },
      };
      const problems = validateDecls(bad);
      return problems.some((p) => p.includes('default')) && (!badKey || problems.some((p) => p.includes('key must be')));
    }));
  });

  it('accepts exactly the in-range values of the right type and rejects everything else without changing state', async () => {
    const r0 = new TunablesRegistry(TUNABLE_DEFS);
    const speed = TUNABLE_DEFS['scene.speed'];
    await check('tunables.setNumber', fc.property(fc.oneof(fc.double({ noNaN: true, min: -2000, max: 2000 }), fc.integer({ min: -100, max: 1500 }), fc.string(), fc.boolean(), fc.constant(null)), (v) => {
      const r = new TunablesRegistry(TUNABLE_DEFS);
      const before = r.getNumber('scene.speed');
      const valid = typeof v === 'number' && Number.isFinite(v) && v >= speed.min && v <= speed.max;
      let ok = true;
      try { r.set('scene.speed', v); } catch { ok = false; }
      if (valid) return ok && r.getNumber('scene.speed') === v;
      return !ok && r.getNumber('scene.speed') === before;
    }));
    void r0;
    await check('tunables.setOther', fc.property(fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.double()), fc.constantFrom('scene.hueStepMin', 'render.background', 'render.showBorder', 'nope.x'), (v, key) => {
      const r = new TunablesRegistry(TUNABLE_DEFS);
      const before = JSON.stringify(r.toFile());
      let ok = true;
      try { r.set(key as Parameters<typeof r.set>[0], v); } catch { ok = false; }
      let valid = false;
      if (key === 'scene.hueStepMin') valid = typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 360;
      if (key === 'render.background') valid = typeof v === 'string' && ['dark', 'darker', 'slate'].includes(v);
      if (key === 'render.showBorder') valid = typeof v === 'boolean';
      if (valid) return ok && r.get(key as Parameters<typeof r.get>[0]) === v;
      return !ok && JSON.stringify(r.toFile()) === before;
    }));
  });

  it('applies patches atomically: any invalid entry leaves every value unchanged', async () => {
    await check('tunables.atomic', fc.property(fc.integer({ min: 0, max: 1200 }), fc.integer({ min: -1000, max: 1000 }), fc.boolean(), (speed, size, bad) => {
      const r = new TunablesRegistry(TUNABLE_DEFS);
      const before = JSON.stringify(r.toFile());
      const patch = { 'scene.speed': speed, 'scene.squareSize': bad ? -1 - Math.abs(size) : 4 + (Math.abs(size) % 200) };
      let ok = true;
      let changed: string[] = [];
      try { changed = r.setMany(patch).changed; } catch { ok = false; }
      if (bad) return !ok && JSON.stringify(r.toFile()) === before;
      if (!ok) return false;
      const expectChanged = [speed !== 180 ? 'scene.speed' : null, patch['scene.squareSize'] !== 48 ? 'scene.squareSize' : null].filter(Boolean).sort();
      return JSON.stringify([...changed].sort()) === JSON.stringify(expectChanged) && r.getNumber('scene.speed') === speed;
    }));
  });

  it('notifies listeners with new and old values, and resetAll restores defaults', async () => {
    await check('tunables.notify', fc.property(fc.array(fc.integer({ min: 0, max: 1200 }), { minLength: 1, maxLength: 10 }), (values) => {
      const r = new TunablesRegistry(TUNABLE_DEFS);
      const calls: Array<[string, unknown, unknown]> = [];
      r.onChange((k, n, o) => calls.push([k, n, o]));
      let prev = 180;
      let expected = 0;
      for (const v of values) {
        r.set('scene.speed', v);
        if (v !== prev) {
          expected++;
          const last = calls[calls.length - 1];
          if (!last || last[0] !== 'scene.speed' || last[1] !== v || last[2] !== prev) return false;
        }
        prev = v;
      }
      if (calls.length !== expected) return false;
      r.resetAll();
      return r.getNumber('scene.speed') === 180;
    }));
  });

  it('loads data files, applying valid known entries and warning about unknown or invalid ones', async () => {
    await check('tunables.loadFile', fc.property(fc.integer({ min: 0, max: 1200 }), fc.integer({ min: 241, max: 9999 }), fc.boolean(), (speed, bigSize, junk) => {
      const r = new TunablesRegistry(TUNABLE_DEFS);
      if (junk) return r.loadFile({ nope: true }).warnings.length > 0;
      const res = r.loadFile({ version: 1, values: { 'scene.speed': speed, 'old.key': 1, 'scene.squareSize': bigSize } });
      return res.applied.length === 1 && res.applied[0] === 'scene.speed' && res.warnings.length === 2 && r.getNumber('scene.squareSize') === 48 && r.getNumber('scene.speed') === speed;
    }));
  });

  it('serialises deterministically with sorted keys and describes numeric schemas with their range', async () => {
    await check('tunables.serialize', fc.property(fc.integer({ min: 0, max: 1200 }), fc.boolean(), (speed, border) => {
      const a = new TunablesRegistry(TUNABLE_DEFS);
      const b = new TunablesRegistry(TUNABLE_DEFS);
      for (const r of [a, b]) { r.set('scene.speed', speed); r.set('render.showBorder', border); }
      const text = serializeTunablesFile(a.toFile());
      if (text !== serializeTunablesFile(b.toFile()) || !text.endsWith('\n')) return false;
      const keys = Object.keys((JSON.parse(text) as { values: Record<string, unknown> }).values);
      if (JSON.stringify(keys) !== JSON.stringify([...keys].sort())) return false;
      const d = a.describe().find((x) => x.key === 'scene.speed');
      const schema = d?.schema as { type?: string; minimum?: number; maximum?: number } | undefined;
      return schema?.type === 'number' && schema.minimum === 0 && schema.maximum === 1200;
    }));
  });
});

describe('debug jump properties', () => {
  it('treats searches without jump params as no jump', async () => {
    await check('jumps.absent', fc.property(fc.dictionary(fc.constantFrom('foo', 'bar', 'x'), fc.string({ maxLength: 5 })), (q) => {
      const r = parseJumpSearch('?' + new URLSearchParams(q).toString());
      return r.ok && !r.present;
    }));
  });

  it('parses numeric seeds exactly and hashes string seeds deterministically and non-zero', async () => {
    await check('jumps.seeds', fc.property(fc.integer({ min: 0, max: 0xffffffff }), fc.string({ minLength: 1, maxLength: 12 }).filter((s) => !/^\d+$/.test(s) && !s.includes('&') && !s.includes('=')), fc.constantFrom('default', 'center', 'topLeft', 'bottomRight'), (seed, str, preset) => {
      const n = parseJumpSearch(`?scene=test&seed=${seed}&preset=${preset}`);
      if (!n.ok || !n.present || n.jump.seed !== seed || n.jump.scene !== 'test' || n.jump.preset !== preset) return false;
      const q = '?seed=' + encodeURIComponent(str);
      const a = parseJumpSearch(q);
      const b = parseJumpSearch(q);
      return a.ok && b.ok && typeof a.jump.seed === 'number' && a.jump.seed !== 0 && a.jump.seed === b.jump.seed;
    }));
  });

  it('reports unknown scenes, presets, out-of-range, negative and repeated seeds', async () => {
    await check('jumps.invalid', fc.property(fc.constantFrom('scene', 'preset', 'big', 'neg', 'dup'), fc.stringMatching(/^[a-z]{1,6}$/).filter((s) => s !== 'test' && !['default', 'center', 'topLeft', 'bottomRight'].includes(s)), fc.integer({ min: 1, max: 1000 }), (kind, word, n) => {
      const code = (q: string) => { const r = parseJumpSearch(q); return r.ok ? 'ok' : r.error.code; };
      if (kind === 'scene') return code(`?scene=${word}`) === 'UNKNOWN_SCENE';
      if (kind === 'preset') return code(`?preset=${word}`) === 'UNKNOWN_PRESET';
      if (kind === 'big') return code(`?seed=${0xffffffff + n}`) === 'INVALID_JUMP';
      if (kind === 'neg') return code(`?seed=-${n}`) !== 'ok';
      return code(`?seed=${n}&seed=${n + 1}`) !== 'ok';
    }));
  });

  it('validates structured requests strictly and builds deterministic preset states', async () => {
    await check('jumps.structured', fc.property(fc.integer({ min: 0, max: 0xffffffff }), fc.string({ maxLength: 5 }), (seed, extra) => {
      if (!parseJumpRequest({ seed }).ok) return false;
      if (parseJumpRequest({ seed, ['extra_' + extra]: 1 }).ok) return false;
      if (parseJumpRequest({ scene: 'other' }).ok) return false;
      const a = stateForJump({ scene: 'test', seed, preset: 'topLeft' });
      const b = stateForJump({ scene: 'test', seed, preset: 'topLeft' });
      const br = stateForJump({ scene: 'test', seed, preset: 'bottomRight' });
      return JSON.stringify(a) === JSON.stringify(b) && a.seed === seed && a.x === 0 && a.y === 0 && br.vx < 0;
    }));
  });
});

describe('log buffer properties', () => {
  it('keeps the newest entries within capacity, counts drops, and filters by level and seq', async () => {
    const levels = ['debug', 'log', 'info', 'warn', 'error'] as const;
    await check('logs.ring', fc.property(fc.integer({ min: 1, max: 10 }), fc.array(fc.tuple(fc.constantFrom(...levels), fc.string({ maxLength: 6 })), { maxLength: 40 }), (cap, items) => {
      const b = new LogBuffer(cap);
      items.forEach(([lvl, msg], i) => b.push(lvl, 'console', [`${i}:${msg}`]));
      const all = b.recent({ limit: 1000 });
      const kept = Math.min(cap, items.length);
      if (all.entries.length !== kept || all.dropped !== items.length - kept) return false;
      const start = items.length - kept;
      if (!all.entries.every((e, i) => e.message === `${start + i}:${items[start + i][1]}`)) return false;
      for (const lvl of levels) {
        const f = b.recent({ limit: 1000, level: lvl });
        if (f.entries.length !== all.entries.filter((e) => e.level === lvl).length) return false;
      }
      const mid = Math.floor(items.length / 2);
      return b.recent({ limit: 1000, sinceSeq: mid }).entries.every((e) => e.seq > mid);
    }));
  });
});

describe('operation definition properties', () => {
  it('every operation has a unique name and object JSON Schemas, and rejects unknown keys', async () => {
    const names = DEVLOOP_OPERATIONS.map((o) => o.name);
    if (new Set(names).size !== names.length) throw new Error('duplicate operation names');
    for (const d of describeOperations()) {
      if ((d.inputSchema as { type?: string }).type !== 'object' || !d.outputSchema) throw new Error(`bad schema for ${d.name}`);
    }
    await check('ops.strict', fc.property(fc.constantFrom(...names), fc.stringMatching(/^[a-z]{1,5}$/), (name, k) => {
      const op = findOperation(name)!;
      return !op.input.safeParse({ ['zz_' + k]: 1 }).success;
    }));
    if (!findOperation('sim.run')!.input.safeParse({ ticks: 10 }).success) throw new Error('sim.run rejected valid ticks');
    if (findOperation('sim.run')!.input.safeParse({ ticks: 0 }).success) throw new Error('sim.run accepted ticks 0');
    if (findOperation('tunables.set')!.input.safeParse({}).success) throw new Error('tunables.set accepted empty input');
  });
});

describe('dev server helper properties', () => {
  it('builds a validated tunables file and rejects bad or unknown values', async () => {
    await check('devserver.buildTunables', fc.property(fc.integer({ min: -50, max: 1300 }), fc.boolean(), (speed, unknown) => {
      const values: Record<string, unknown> = unknown ? { 'x.y': 1 } : { 'scene.speed': speed };
      let res: { written: Record<string, unknown> } | null = null;
      try { res = buildTunablesFile(values, {}); } catch { res = null; }
      const valid = !unknown && speed >= 0 && speed <= 1200;
      if (!valid) return res === null;
      return res !== null && res.written['scene.speed'] === speed && res.written['scene.squareSize'] === 48;
    }));
  });

  it('resolves safe relative paths and refuses escapes, absolute paths, wrong suffixes and protected dirs', async () => {
    const seg = fc.stringMatching(/^[a-z][a-z0-9]{0,5}$/);
    await check('devserver.safeOutputPath', fc.property(fc.array(seg, { minLength: 1, maxLength: 3 }), fc.constantFrom('.png', '.txt'), fc.constantFrom('ok', 'dotdot', 'abs', 'protected'), (segs, suffix, mode) => {
      const root = '/repo';
      let rel = segs.join('/') + suffix;
      if (mode === 'dotdot') rel = '../' + rel;
      if (mode === 'abs') rel = '/tmp/' + rel;
      if (mode === 'protected') rel = fcSafeProtected(segs) + suffix;
      let out: string | null = null;
      try { out = safeOutputPath(root, rel, '.png'); } catch { out = null; }
      const shouldPass = mode === 'ok' && suffix === '.png' && !['node_modules', '.git', 'src', 'tools'].includes(segs[0]);
      if (!shouldPass) return out === null;
      return out === resolve(root, rel) && out.startsWith(root + sep);
    }));
  });
});

function fcSafeProtected(segs: string[]): string {
  return ['src', ...segs].join('/');
}
