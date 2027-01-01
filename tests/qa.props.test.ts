/** Property tests for QA simulation, playtime, catalog, CSV round trips and bulk drafting. */
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import * as fc from 'fast-check';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';
import { setStructuredGenerator } from '../tools/contentops/drafts.ts';
import { buildCatalog } from '../src/dev/catalog/catalogModel.ts';
import { parseCsv } from '../tools/contentops/csv.ts';
import { checkAsync } from './support/params.ts';

const repoRoot = resolve(import.meta.dirname, '..');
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

async function invoke(name: string, input: unknown) {
  return registry.invoke(name, input, ctx);
}

async function call<T = Record<string, unknown>>(name: string, input: unknown): Promise<T> {
  const r = await registry.invoke(name, input, ctx);
  if (!r.ok) throw new Error(`${name} failed: ${JSON.stringify(r.error)}`);
  return r.data as T;
}

/**
 * These checks describe the neutral example content. Real game content can change
 * win rates, catalog ids and spreadsheet rows, so the three tests that depend on
 * that content run against a copy of the example entries and tables.
 */
function useNeutralContent(): void {
  rmSync(join(tmp, 'content', 'entries'), { recursive: true, force: true });
  rmSync(join(tmp, 'content', 'tables'), { recursive: true, force: true });
  cpSync(join(repoRoot, 'tests/fixtures/neutral-content/entries'), join(tmp, 'content', 'entries'), { recursive: true });
  cpSync(join(repoRoot, 'tests/fixtures/neutral-content/tables'), join(tmp, 'content', 'tables'), { recursive: true });
}

function quote(c: string): string {
  return /[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c;
}

describe('qa.simulate properties', () => {
  it('is deterministic and independent of worker count', async () => {
    await checkAsync('qa.workers', fc.asyncProperty(fc.integer({ min: 1, max: 30 }), fc.integer({ min: 1, max: 4 }), fc.constantFrom('random', 'greedy'), async (count, workers, policy) => {
      const a = await call<{ report: Record<string, unknown> }>('qa.simulate', { seeds: { count }, workers: 1, policy: { kind: policy } });
      const b = await call<{ report: Record<string, unknown> }>('qa.simulate', { seeds: { count }, workers, policy: { kind: policy } });
      const strip = (r: Record<string, unknown>) => ({ ...r, workers: 0 });
      return JSON.stringify(strip(a.report)) === JSON.stringify(strip(b.report)) && a.report.runs === count;
    }), { numRuns: 12 });
  });

  it('supports greedy and scripted policies and reports content stats', async () => {
    useNeutralContent();
    await checkAsync('qa.policies', fc.asyncProperty(fc.integer({ min: 1, max: 15 }), fc.integer({ min: 0, max: 1000 }), async (count, seed) => {
      const greedy = await call<{ report: { winRate: number; content: Array<{ id: string }> } }>('qa.simulate', { seeds: { count }, policy: { kind: 'greedy' } });
      if (greedy.report.winRate !== 1) return false;
      if (JSON.stringify(greedy.report.content.map((c) => c.id)) !== JSON.stringify(['example_item_a', 'example_item_b'])) return false;
      const scripted = await call<{ report: { records: Array<{ actions: number; status: string }> } }>('qa.simulate', {
        seeds: { list: [seed] },
        policy: { kind: 'scripted', actions: [{ kind: 'skip' }], afterScript: 'stop' },
      });
      return scripted.report.records[0].actions === 1 && scripted.report.records[0].status === 'incomplete';
    }), { numRuns: 8 });
  });

  it('writes a typed report unless dryRun, and refuses paths outside the repo', async () => {
    await checkAsync('qa.report', fc.asyncProperty(fc.integer({ min: 1, max: 6 }), fc.stringMatching(/^[a-z]{1,6}$/), async (count, name) => {
      const reportPath = `reports/qa/${name}.json`;
      const dry = await call<{ written: boolean }>('qa.simulate', { seeds: { count }, reportPath, dryRun: true });
      if (dry.written || existsSync(join(tmp, reportPath))) return false;
      const wet = await call<{ written: boolean }>('qa.simulate', { seeds: { count }, reportPath });
      if (!wet.written) return false;
      if (JSON.parse(readFileSync(join(tmp, reportPath), 'utf8')).kind !== 'qa.simulationReport') return false;
      const outside = await invoke('qa.simulate', { seeds: { count }, reportPath: `../${name}.json` });
      return !outside.ok;
    }), { numRuns: 6 });
  });

  it('rejects unknown adapters with NOT_FOUND', async () => {
    await checkAsync('qa.unknownAdapter', fc.asyncProperty(fc.stringMatching(/^[a-z]{1,8}$/).filter((s) => s !== 'example'), async (adapter) => {
      const r = await invoke('qa.simulate', { adapter });
      return !r.ok && r.error.code === 'NOT_FOUND';
    }), { numRuns: 8 });
  });
});

describe('qa.playtime properties', () => {
  it('skips when no adapter is configured', async () => {
    cpSync(join(repoRoot, 'tools/qa/playtime.config.json'), join(tmp, 'tools/qa/playtime.config.json'));
    const r = await call<{ skipped: boolean }>('qa.playtime', {});
    if (!r.skipped) throw new Error('playtime did not skip without adapter');
  });

  it('estimates minutes from per-action costs and gates on thresholds', async () => {
    await checkAsync('qa.playtime', fc.asyncProperty(fc.integer({ min: 5, max: 20 }), async (count) => {
      const pass = await call<{ skipped: boolean; report: { statisticMinutes: number; passed: boolean } }>('qa.playtime', {
        adapter: 'example.counter', seeds: { count }, timeCosts: { defaultActionSeconds: 60 },
      });
      if (pass.skipped || pass.report.statisticMinutes < 30 || !pass.report.passed) return false;
      const fail = await invoke('qa.playtime', { adapter: 'example.counter', seeds: { count }, timeCosts: { defaultActionSeconds: 1 }, failOnGate: true });
      return !fail.ok && fail.error.code === 'VALIDATION_FAILED';
    }), { numRuns: 5 });
  });
});

describe('content catalog properties', () => {
  it('returns entries with generated rules text, supports filters, and matches the catalog model', async () => {
    useNeutralContent();
    await checkAsync('catalog.filters', fc.asyncProperty(fc.constantFrom(undefined, 'item', 'modifier', 'nothing'), async (kind) => {
      const all = await call<{ entries: Array<{ id: string; kind: string; rulesText: string[] }>; totalEntries: number }>('content.catalog', {});
      if (all.totalEntries !== all.entries.length || !all.entries.every((e) => e.rulesText.length > 0)) return false;
      const local = buildCatalog(
        ['example_item_a', 'example_item_b'].map((id) => ({ source: `entries/${id}.json`, data: JSON.parse(readFileSync(join(tmp, 'content/entries', `${id}.json`), 'utf8')) })),
        JSON.parse(readFileSync(join(tmp, 'content/assets/manifest.json'), 'utf8')),
      );
      if (JSON.stringify(local) !== JSON.stringify(all)) return false;
      if (kind === undefined) return true;
      const res = await invoke('content.catalog', { kind });
      if (!['item', 'entity', 'ability', 'modifier', 'room'].includes(kind)) return !res.ok && res.error.code === 'INVALID_INPUT';
      if (!res.ok) return false;
      const f = res.data as { entries: Array<{ kind: string }> };
      return f.entries.every((e) => e.kind === kind) && f.entries.length === all.entries.filter((e) => e.kind === kind).length;
    }), { numRuns: 4 });
  });
});

describe('spreadsheet round trip properties', () => {
  it('exports and re-imports unchanged content for every kind', async () => {
    await checkAsync('csv.identity', fc.asyncProperty(fc.constantFrom('item', 'modifier'), async (kind) => {
      const ex = await call<{ csv: string; columns: Array<{ name: string }> }>('content.exportTable', { kind });
      if (!ex.columns.some((c) => c.name === 'effects.0.trigger.kind')) return false;
      const again = await call<{ csv: string }>('content.exportTable', { kind });
      if (again.csv !== ex.csv) return false;
      const im = await call<{ summary: { unchanged: number; updated?: number; added?: number }; applied: boolean }>('content.importTable', { kind, csv: ex.csv });
      const re = await call<{ csv: string }>('content.exportTable', { kind });
      return im.summary.unchanged >= 1 && re.csv === ex.csv;
    }), { numRuns: 4 });
  });

  it('shows a diff, honours dryRun, and a single bad row aborts the whole import', async () => {
    useNeutralContent();
    await checkAsync('csv.editAndBadRow', fc.asyncProperty(fc.stringMatching(/^[A-Za-z][A-Za-z ,]{0,12}$/), async (newName) => {
      const ex = await call<{ csv: string }>('content.exportTable', { kind: 'item' });
      const { header } = parseCsv(ex.csv);
      const nameIdx = header.indexOf('name');
      const lines = ex.csv.replace(/\n$/, '').split('\n');
      const cells = parseCsv(ex.csv).rows[0].cells.slice();
      cells[nameIdx] = newName;
      const edited = `${lines[0]}\n${cells.map(quote).join(',')}\n`;
      const path = join(tmp, 'content/entries/example_item_a.json');
      const before = readFileSync(path, 'utf8');

      const dry = await call<{ applied: boolean; diff: Array<{ change: string; fields: Array<{ path: string }> }> }>('content.importTable', { kind: 'item', csv: edited, dryRun: true });
      if (dry.applied || readFileSync(path, 'utf8') !== before) { return false; }
      const changed = JSON.parse(before).name !== newName;
      if (changed && (dry.diff[0]?.change !== 'updated' || !dry.diff[0].fields.some((f) => f.path === 'name'))) return false;

      const blank = header.map(() => '');
      blank[header.indexOf('kind')] = 'item';
      blank[header.indexOf('id')] = 'Bad Id';
      if (header.includes('name')) blank[header.indexOf('name')] = 'Bad';
      const bad = `${edited.trim()}\n${blank.map(quote).join(',')}\n`;
      const refused = await invoke('content.importTable', { kind: 'item', csv: bad });
      if (refused.ok || refused.error.code !== 'VALIDATION_FAILED') { return false; }
      if (readFileSync(path, 'utf8') !== before) { return false; }

      const wet = await call<{ applied: boolean }>('content.importTable', { kind: 'item', csv: edited });
      return wet.applied && JSON.parse(readFileSync(path, 'utf8')).name === newName.trim();
    }), { numRuns: 10 });
  });
});

describe('bulk drafting properties', () => {
  const base = JSON.parse(readFileSync(join(repoRoot, 'content/entries/example_item_a.json'), 'utf8')) as Record<string, unknown>;

  it('stages valid drafts, rejects invalid and duplicate ones, and promotes once', async () => {
    await checkAsync('draft.stagePromote', fc.asyncProperty(fc.stringMatching(/^[a-z][a-z0-9_]{0,8}$/).filter((s) => !['example_item_a', 'example_item_b'].includes(s)), async (id) => {

      rmSync(join(tmp, 'content'), { recursive: true, force: true });
      cpSync(join(repoRoot, 'content'), join(tmp, 'content'), { recursive: true });
      let seenSchema: unknown;
      setStructuredGenerator(async (req) => {
        seenSchema = req.jsonSchema;
        return {
          model: 'mock-gemini',
          text: JSON.stringify([
            { ...base, id: `draft_${id}`, name: 'Example Draft OK' },
            { ...base, id: `bad_${id}`, effects: [{ id: 'x', trigger: { kind: 'on_hit' }, conditions: [], actions: [] }] },
            { ...base, id: 'example_item_a' },
          ]),
        };
      });
      const r = await call<{ staged: number; rejected: number; aiLogAppended: boolean }>('content.draft', { count: 3, kind: 'item', score: { runs: 5 } });
      if (!seenSchema || r.staged !== 1 || r.rejected !== 2 || !r.aiLogAppended) return false;
      if (!readFileSync(join(tmp, 'docs/AI_LOG.md'), 'utf8').includes('content.draft')) return false;
      const draft = JSON.parse(readFileSync(join(tmp, 'content/_drafts', `draft_${id}.draft.json`), 'utf8'));
      if (draft.provenance.model !== 'mock-gemini' || draft.score.adapter !== 'example.counter') return false;
      if (existsSync(join(tmp, 'content/_drafts', `bad_${id}.draft.json`))) return false;
      const list = await call<{ drafts: unknown[] }>('content.draftList', {});
      if (list.drafts.length !== 1) return false;
      const dry = await call<{ draftRemoved: boolean }>('content.promoteDraft', { id: `draft_${id}`, dryRun: true });
      if (dry.draftRemoved || existsSync(join(tmp, 'content/entries', `draft_${id}.json`))) return false;
      const promoted = await call<{ draftRemoved: boolean }>('content.promoteDraft', { id: `draft_${id}` });
      if (!promoted.draftRemoved || !existsSync(join(tmp, 'content/entries', `draft_${id}.json`))) return false;
      const again = await invoke('content.promoteDraft', { id: `draft_${id}` });
      return !again.ok;
    }), { numRuns: 4 });
  });

  it('dryRun writes nothing', async () => {
    await checkAsync('draft.dryRun', fc.asyncProperty(fc.stringMatching(/^[a-z][a-z0-9_]{0,8}$/), async (id) => {
      // Dry runs preview the prompt and never call the model.
      let called = false;
      setStructuredGenerator(async () => {
        called = true;
        return { model: 'mock-gemini', text: JSON.stringify([{ ...base, id: `dry_${id}` }]) };
      });
      const r = await call<{ staged: number; dryRun: boolean; prompt?: string; drafts: Array<{ written: boolean }> }>('content.draft', { count: 1, dryRun: true });
      return !called && r.staged === 0 && r.dryRun === true && typeof r.prompt === 'string' && r.drafts.length === 0 && !existsSync(join(tmp, 'content/_drafts'));
    }), { numRuns: 4 });
  });

  it('reports non-JSON model output as VALIDATION_FAILED', async () => {
    await checkAsync('draft.nonJson', fc.asyncProperty(fc.string({ maxLength: 30 }).filter((s) => { try { JSON.parse(s); return false; } catch { return true; } }), async (text) => {
      setStructuredGenerator(async () => ({ model: 'mock-gemini', text }));
      const r = await invoke('content.draft', { count: 1 });
      return !r.ok && r.error.code === 'VALIDATION_FAILED';
    }), { numRuns: 10 });
  });
});
