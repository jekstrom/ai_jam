import { describe, expect, it, vi } from 'vitest';
import { getOrCreateHotSlot, hasHotSlot, resetHotSlots } from '../src/devloop/hotState.ts';
import { HotSlot } from '../src/devloop/hotSwap.ts';
import { TunablesRegistry, serializeTunablesFile, validateDecls, type TunableDecls } from '../src/tuning/registry.ts';
import { TUNABLE_DEFS } from '../src/tuning/defs.ts';
import { parseJumpRequest, parseJumpSearch } from '../src/devloop/jumps.ts';
import { stateForJump } from '../src/devloop/jumpState.ts';
import { LogBuffer } from '../src/devloop/logs.ts';
import { DEVLOOP_OPERATIONS, describeOperations, findOperation } from '../tools/devbridge/operations.ts';
import { buildTunablesFile, safeOutputPath } from '../tools/devbridge/vitePlugin.ts';
import { DevloopError } from '../src/devloop/errors.ts';

describe('hot state slots', () => {
  it('creates once and restores on later evaluations', () => {
    resetHotSlots();
    const a = getOrCreateHotSlot('k', () => ({ n: 1 }));
    expect(a.restored).toBe(false);
    a.get().n = 5;
    const b = getOrCreateHotSlot('k', () => ({ n: 1 }));
    expect(b.restored).toBe(true);
    expect(b.get().n).toBe(5);
    expect(hasHotSlot('k')).toBe(true);
    b.clear();
    expect(hasHotSlot('k')).toBe(false);
  });

  it('migrates restored values', () => {
    resetHotSlots();
    getOrCreateHotSlot<{ v: number }>('m', () => ({ v: 1 }));
    const again = getOrCreateHotSlot<{ v: number; w: number }>('m', () => ({ v: 0, w: 0 }), (prev) => ({ ...(prev as { v: number }), w: 2 }));
    expect(again.get()).toEqual({ v: 1, w: 2 });
  });
});

describe('hot swap slots', () => {
  it('swaps implementations in place and notifies listeners', () => {
    const slot = new HotSlot('s', { id: 'scene', revision: 1 });
    const listener = vi.fn();
    slot.onSwap(listener);
    slot.swap({ id: 'scene', revision: 2 });
    expect(slot.current.revision).toBe(2);
    expect(slot.swapCount).toBe(1);
    expect(listener).toHaveBeenCalledOnce();
  });

  it('refuses a swap with a different id or no implementation', () => {
    const slot = new HotSlot('s', { id: 'scene' });
    expect(() => slot.swap({ id: 'other' })).toThrow(/id changed/);
    expect(() => slot.swap(undefined)).toThrow(/no implementation/);
    expect(slot.current.id).toBe('scene');
    expect(slot.swapCount).toBe(0);
  });
});

describe('tunables registry', () => {
  it('starter declarations are valid', () => {
    expect(validateDecls(TUNABLE_DEFS)).toEqual([]);
  });

  it('reports bad declarations', () => {
    const bad: TunableDecls = {
      'scene.x': { kind: 'number', group: 'scene', description: '', default: 50, min: 0, max: 10 },
      bad: { kind: 'boolean', group: 'g', description: '', default: true },
    };
    const problems = validateDecls(bad);
    expect(problems.some((p) => p.includes('default'))).toBe(true);
    expect(problems.some((p) => p.includes('key must be'))).toBe(true);
  });

  it('validates ranges, types and enum options', () => {
    const r = new TunablesRegistry(TUNABLE_DEFS);
    expect(r.getNumber('scene.speed')).toBe(180);
    r.set('scene.speed', 300);
    expect(r.getNumber('scene.speed')).toBe(300);
    expect(() => r.set('scene.speed', 5000)).toThrow(DevloopError);
    expect(() => r.set('scene.speed', 'fast')).toThrow(/Invalid value/);
    expect(() => r.set('scene.hueStepMin', 1.5)).toThrow(/Invalid value/);
    expect(() => r.set('render.background', 'pink')).toThrow(/Invalid value/);
    expect(() => r.set('nope.x', 1)).toThrow(/Unknown tunable/);
    r.set('render.background', 'slate');
    expect(r.get('render.background')).toBe('slate');
  });

  it('applies patches atomically', () => {
    const r = new TunablesRegistry(TUNABLE_DEFS);
    expect(() => r.setMany({ 'scene.speed': 250, 'scene.squareSize': -1 })).toThrow();
    expect(r.getNumber('scene.speed')).toBe(180);
    const res = r.setMany({ 'scene.speed': 250, 'render.showBorder': false });
    expect(res.changed.sort()).toEqual(['render.showBorder', 'scene.speed']);
  });

  it('notifies listeners and resets to defaults', () => {
    const r = new TunablesRegistry(TUNABLE_DEFS);
    const l = vi.fn();
    r.onChange(l);
    r.set('scene.speed', 200);
    expect(l).toHaveBeenCalledWith('scene.speed', 200, 180);
    r.resetAll();
    expect(r.getNumber('scene.speed')).toBe(180);
  });

  it('loads data files with warnings for unknown or invalid entries', () => {
    const r = new TunablesRegistry(TUNABLE_DEFS);
    const res = r.loadFile({ version: 1, values: { 'scene.speed': 222, 'old.key': 1, 'scene.squareSize': 9999 } });
    expect(res.applied).toEqual(['scene.speed']);
    expect(res.warnings.length).toBe(2);
    expect(r.getNumber('scene.squareSize')).toBe(48);
    expect(r.loadFile({ nope: true }).warnings.length).toBeGreaterThan(0);
  });

  it('serialises deterministically and describes schemas', () => {
    const r = new TunablesRegistry(TUNABLE_DEFS);
    const text = serializeTunablesFile(r.toFile());
    expect(text.endsWith('\n')).toBe(true);
    expect(text.indexOf('render.background')).toBeLessThan(text.indexOf('scene.speed'));
    const d = r.describe().find((x) => x.key === 'scene.speed')!;
    expect(d.schema).toMatchObject({ type: 'number', minimum: 0, maximum: 1200 });
  });
});

describe('debug jumps', () => {
  it('treats missing params as no jump', () => {
    const r = parseJumpSearch('');
    expect(r.ok && !r.present).toBe(true);
    const r2 = parseJumpSearch('?foo=1');
    expect(r2.ok && !r2.present).toBe(true);
  });

  it('parses scene, numeric seed, string seed and preset', () => {
    const r = parseJumpSearch('?scene=test&seed=42&preset=topLeft');
    expect(r.ok && r.jump).toEqual({ scene: 'test', seed: 42, preset: 'topLeft' });
    const s = parseJumpSearch('?seed=hello');
    expect(s.ok && typeof s.jump.seed === 'number' && s.jump.seed !== 0).toBe(true);
    const again = parseJumpSearch('?seed=hello');
    expect(again.ok && s.ok && again.jump.seed === s.jump.seed).toBe(true);
  });

  it('reports unknown scenes, presets and bad seeds clearly', () => {
    const a = parseJumpSearch('?scene=castle');
    expect(!a.ok && a.error.code === 'UNKNOWN_SCENE' && a.error.message.includes('castle')).toBe(true);
    const b = parseJumpSearch('?preset=nope');
    expect(!b.ok && b.error.code === 'UNKNOWN_PRESET').toBe(true);
    const c = parseJumpSearch('?seed=99999999999');
    expect(!c.ok && c.error.code === 'INVALID_JUMP').toBe(true);
    const d = parseJumpSearch('?seed=-3');
    expect(d.ok).toBe(false);
    const e = parseJumpSearch('?seed=1&seed=2');
    expect(e.ok).toBe(false);
  });

  it('validates structured requests strictly', () => {
    expect(parseJumpRequest({ seed: 7 }).ok).toBe(true);
    expect(parseJumpRequest({ extra: 1 }).ok).toBe(false);
    expect(parseJumpRequest({ scene: 'other' }).ok).toBe(false);
  });

  it('builds preset states', () => {
    const s = stateForJump({ scene: 'test', seed: 42, preset: 'topLeft' });
    expect(s.seed).toBe(42);
    expect(s.x).toBe(0);
    expect(s.y).toBe(0);
    const b = stateForJump({ scene: 'test', seed: 42, preset: 'bottomRight' });
    expect(b.vx).toBeLessThan(0);
  });
});

describe('log buffer', () => {
  it('keeps a bounded ring and filters', () => {
    const b = new LogBuffer(3);
    b.push('log', 'console', ['a']);
    b.push('warn', 'console', ['b']);
    b.push('error', 'window', [new Error('c')]);
    b.push('log', 'console', ['d']);
    const all = b.recent();
    expect(all.entries.map((e) => e.message)).toEqual(['b', 'Error: c' + (all.entries[1].message.includes('\n') ? all.entries[1].message.slice(all.entries[1].message.indexOf('\n')) : ''), 'd']);
    expect(all.dropped).toBe(1);
    expect(b.recent({ level: 'warn' }).entries.length).toBe(1);
    expect(b.recent({ sinceSeq: 3 }).entries.length).toBe(1);
  });
});

describe('operation definitions', () => {
  it('have unique names and JSON Schemas', () => {
    const names = DEVLOOP_OPERATIONS.map((o) => o.name);
    expect(new Set(names).size).toBe(names.length);
    for (const d of describeOperations()) {
      expect(d.inputSchema).toMatchObject({ type: 'object' });
      expect(d.outputSchema).toBeTruthy();
    }
  });

  it('validate inputs', () => {
    expect(findOperation('sim.run')!.input.safeParse({ ticks: 10 }).success).toBe(true);
    expect(findOperation('sim.run')!.input.safeParse({ ticks: 0 }).success).toBe(false);
    expect(findOperation('sim.run')!.input.safeParse({ ticks: 1, extra: 1 }).success).toBe(false);
    expect(findOperation('tunables.set')!.input.safeParse({}).success).toBe(false);
  });
});

describe('dev server helpers', () => {
  it('builds a validated tunables file and rejects bad values', () => {
    const { written } = buildTunablesFile({ 'scene.speed': 321 }, {});
    expect(written['scene.speed']).toBe(321);
    expect(written['scene.squareSize']).toBe(48);
    expect(() => buildTunablesFile({ 'scene.speed': -5 }, {})).toThrow(DevloopError);
    expect(() => buildTunablesFile({ 'x.y': 1 }, {})).toThrow(/Unknown tunable|rejected/);
  });

  it('keeps screenshot paths inside the project', () => {
    expect(safeOutputPath('/repo', 'captures/a.png', '.png')).toBe('/repo/captures/a.png');
    expect(() => safeOutputPath('/repo', '../a.png', '.png')).toThrow(/escapes/);
    expect(() => safeOutputPath('/repo', '/tmp/a.png', '.png')).toThrow(/relative/);
    expect(() => safeOutputPath('/repo', 'a.txt', '.png')).toThrow(/end in/);
    expect(() => safeOutputPath('/repo', 'src/a.png', '.png')).toThrow(/Refusing/);
  });
});
