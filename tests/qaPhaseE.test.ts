import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';
import { setStructuredGenerator } from '../tools/contentops/drafts.ts';
import { buildCatalog } from '../src/dev/catalog/catalogModel.ts';
import { parseCsv } from '../tools/contentops/csv.ts';

const repoRoot = resolve(__dirname, '..');
const registry = createDefaultToolRegistry();

let tmp: string;
let ctx: ReturnType<typeof createDefaultToolContext>;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'aijam-qa-'));
  cpSync(join(repoRoot, 'content'), join(tmp, 'content'), { recursive: true });
  cpSync(join(repoRoot, 'docs'), join(tmp, 'docs'), { recursive: true });
  ctx = createDefaultToolContext({ repoRoot: tmp, contentDir: join(tmp, 'content'), schemasDir: join(tmp, 'schemas') });
});

afterEach(() => {
  setStructuredGenerator(null);
  rmSync(tmp, { recursive: true, force: true });
});

type Ok<T> = { ok: true; data: T };
async function call<T = Record<string, unknown>>(name: string, input: unknown): Promise<T> {
  const r = await registry.invoke(name, input, ctx);
  if (!r.ok) throw new Error(`${name} failed: ${JSON.stringify(r.error)}`);
  return (r as Ok<T>).data;
}

describe('qa.simulate', () => {
  it('is deterministic and independent of worker count', async () => {
    const a = await call<{ report: Record<string, unknown> }>('qa.simulate', { seeds: { count: 40 }, workers: 1, policy: { kind: 'random' } });
    const b = await call<{ report: Record<string, unknown> }>('qa.simulate', { seeds: { count: 40 }, workers: 3, policy: { kind: 'random' } });
    const strip = (r: Record<string, unknown>) => ({ ...r, workers: 0 });
    expect(strip(a.report)).toEqual(strip(b.report));
    expect(a.report.runs).toBe(40);
  });

  it('supports greedy and scripted policies and reports content stats', async () => {
    const greedy = await call<{ report: { winRate: number; content: Array<{ id: string }> } }>('qa.simulate', {
      seeds: { count: 10 },
      policy: { kind: 'greedy' },
    });
    expect(greedy.report.winRate).toBe(1);
    expect(greedy.report.content.map((c) => c.id)).toEqual(['example_item_a', 'example_item_b']);

    const scripted = await call<{ report: { records: Array<{ actions: number; status: string }> } }>('qa.simulate', {
      seeds: { list: [5] },
      policy: { kind: 'scripted', actions: [{ kind: 'skip' }], afterScript: 'stop' },
    });
    expect(scripted.report.records[0].actions).toBe(1);
    expect(scripted.report.records[0].status).toBe('incomplete');
  });

  it('writes a typed report unless dryRun', async () => {
    const dry = await call<{ written: boolean }>('qa.simulate', { seeds: { count: 3 }, reportPath: 'reports/qa/t.json', dryRun: true });
    expect(dry.written).toBe(false);
    expect(existsSync(join(tmp, 'reports/qa/t.json'))).toBe(false);
    const wet = await call<{ written: boolean }>('qa.simulate', { seeds: { count: 3 }, reportPath: 'reports/qa/t.json' });
    expect(wet.written).toBe(true);
    expect(JSON.parse(readFileSync(join(tmp, 'reports/qa/t.json'), 'utf8')).kind).toBe('qa.simulationReport');
    const outside = await registry.invoke('qa.simulate', { reportPath: '../escape.json' }, ctx);
    expect(outside.ok).toBe(false);
  });

  it('rejects unknown adapters with NOT_FOUND', async () => {
    const r = await registry.invoke('qa.simulate', { adapter: 'nope' }, ctx);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NOT_FOUND');
  });
});

describe('qa.playtime', () => {
  it('skips when no adapter is configured', async () => {
    cpSync(join(repoRoot, 'tools/qa/playtime.config.json'), join(tmp, 'tools/qa/playtime.config.json'));
    const r = await call<{ skipped: boolean }>('qa.playtime', {});
    expect(r.skipped).toBe(true);
  });

  it('estimates minutes from per-action costs and gates on thresholds', async () => {
    const pass = await call<{ skipped: boolean; report: { statisticMinutes: number; passed: boolean } }>('qa.playtime', {
      adapter: 'example.counter',
      seeds: { count: 20 },
      timeCosts: { defaultActionSeconds: 60 },
    });
    expect(pass.skipped).toBe(false);
    expect(pass.report.statisticMinutes).toBeGreaterThanOrEqual(30);
    expect(pass.report.passed).toBe(true);

    const fail = await registry.invoke(
      'qa.playtime',
      { adapter: 'example.counter', seeds: { count: 20 }, timeCosts: { defaultActionSeconds: 1 }, failOnGate: true },
      ctx,
    );
    expect(fail.ok).toBe(false);
    if (!fail.ok) expect(fail.error.code).toBe('VALIDATION_FAILED');
  });
});

describe('content catalog', () => {
  it('returns entries with generated rules text and supports filters', async () => {
    const all = await call<{ entries: Array<{ id: string; rulesText: string[] }>; totalEntries: number }>('content.catalog', {});
    expect(all.totalEntries).toBe(2);
    expect(all.entries[0].rulesText[0]).toContain('deal 3 damage');
    const items = await call<{ entries: Array<{ id: string }> }>('content.catalog', { kind: 'item' });
    expect(items.entries.map((e) => e.id)).toEqual(['example_item_a']);
    const local = buildCatalog(
      ['example_item_a', 'example_item_b'].map((id) => ({
        source: `entries/${id}.json`,
        data: JSON.parse(readFileSync(join(tmp, 'content/entries', `${id}.json`), 'utf8')),
      })),
      JSON.parse(readFileSync(join(tmp, 'content/assets/manifest.json'), 'utf8')),
    );
    expect(local).toEqual(all);
  });
});

describe('spreadsheet round trip', () => {
  it('exports and re-imports unchanged content', async () => {
    for (const kind of ['item', 'modifier']) {
      const ex = await call<{ csv: string; columns: Array<{ name: string }> }>('content.exportTable', { kind });
      expect(ex.columns.some((c) => c.name === 'effects.0.trigger.kind')).toBe(true);
      const im = await call<{ summary: { unchanged: number }; applied: boolean }>('content.importTable', { kind, csv: ex.csv });
      expect(im.summary.unchanged).toBe(1);
    }
  });

  it('shows a diff, honours dryRun, and refuses partial bad imports', async () => {
    const ex = await call<{ csv: string }>('content.exportTable', { kind: 'item' });
    const { header } = parseCsv(ex.csv);
    const nameIdx = header.indexOf('name');
    const lines = ex.csv.trim().split('\n');
    const cells = lines[1].split(',');
    cells[nameIdx] = 'Renamed, Example';
    const edited = `${lines[0]}\n${cells.map((c) => (c.includes(',') ? `"${c}"` : c)).join(',')}\n`;
    const path = join(tmp, 'content/entries/example_item_a.json');
    const before = readFileSync(path, 'utf8');

    const dry = await call<{ applied: boolean; diff: Array<{ change: string; fields: Array<{ path: string }> }> }>('content.importTable', {
      kind: 'item',
      csv: edited,
      dryRun: true,
    });
    expect(dry.applied).toBe(false);
    expect(dry.diff[0].change).toBe('updated');
    expect(dry.diff[0].fields[0].path).toBe('name');
    expect(readFileSync(path, 'utf8')).toBe(before);

    const bad = `${edited.trim()}\nitem,1,Bad Id,Bad,example,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,\n`;
    const refused = await registry.invoke('content.importTable', { kind: 'item', csv: bad }, ctx);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_FAILED');
    expect(readFileSync(path, 'utf8')).toBe(before);

    const wet = await call<{ applied: boolean }>('content.importTable', { kind: 'item', csv: edited });
    expect(wet.applied).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8')).name).toBe('Renamed, Example');
  });
});

describe('bulk drafting', () => {
  const base = JSON.parse(readFileSync(join(repoRoot, 'content/entries/example_item_a.json'), 'utf8')) as Record<string, unknown>;

  it('stages valid drafts, rejects invalid ones, and promotes', async () => {
    let seenSchema: unknown;
    setStructuredGenerator(async (req) => {
      seenSchema = req.jsonSchema;
      return {
        model: 'mock-gemini',
        text: JSON.stringify([
          { ...base, id: 'example_draft_ok', name: 'Example Draft OK' },
          { ...base, id: 'example_draft_bad', effects: [{ id: 'x', trigger: { kind: 'on_hit' }, conditions: [], actions: [] }] },
          { ...base, id: 'example_item_a' },
        ]),
      };
    });
    const r = await call<{ staged: number; rejected: number; aiLogAppended: boolean; drafts: Array<{ status: string }> }>('content.draft', {
      count: 3,
      kind: 'item',
      score: { runs: 5 },
    });
    expect(seenSchema).toBeTruthy();
    expect(r.staged).toBe(1);
    expect(r.rejected).toBe(2);
    expect(r.aiLogAppended).toBe(true);
    expect(readFileSync(join(tmp, 'docs/AI_LOG.md'), 'utf8')).toContain('content.draft');
    const draft = JSON.parse(readFileSync(join(tmp, 'content/_drafts/example_draft_ok.draft.json'), 'utf8'));
    expect(draft.provenance.model).toBe('mock-gemini');
    expect(draft.score.adapter).toBe('example.counter');
    expect(existsSync(join(tmp, 'content/_drafts/example_draft_bad.draft.json'))).toBe(false);

    const list = await call<{ drafts: unknown[] }>('content.draftList', {});
    expect(list.drafts.length).toBe(1);

    const dryPromote = await call<{ draftRemoved: boolean }>('content.promoteDraft', { id: 'example_draft_ok', dryRun: true });
    expect(dryPromote.draftRemoved).toBe(false);
    expect(existsSync(join(tmp, 'content/entries/example_draft_ok.json'))).toBe(false);

    const promoted = await call<{ draftRemoved: boolean }>('content.promoteDraft', { id: 'example_draft_ok' });
    expect(promoted.draftRemoved).toBe(true);
    expect(existsSync(join(tmp, 'content/entries/example_draft_ok.json'))).toBe(true);
    const again = await registry.invoke('content.promoteDraft', { id: 'example_draft_ok' }, ctx);
    expect(again.ok).toBe(false);
  });

  it('dryRun writes nothing', async () => {
    setStructuredGenerator(async () => ({ model: 'mock-gemini', text: JSON.stringify([{ ...base, id: 'example_draft_dry' }]) }));
    const r = await call<{ staged: number; drafts: Array<{ written: boolean }> }>('content.draft', { count: 1, dryRun: true });
    expect(r.staged).toBe(1);
    expect(r.drafts[0].written).toBe(false);
    expect(existsSync(join(tmp, 'content/_drafts'))).toBe(false);
  });

  it('reports non-JSON model output as VALIDATION_FAILED', async () => {
    setStructuredGenerator(async () => ({ model: 'mock-gemini', text: 'not json' }));
    const r = await registry.invoke('content.draft', { count: 1 }, ctx);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('VALIDATION_FAILED');
  });
});
