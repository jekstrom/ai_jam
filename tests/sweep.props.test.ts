/** Property tests for qa.sweep: determinism, fault injection & repro, step budget, wall-clock guard, CSV/JSON consistency. */
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import * as fc from 'fast-check';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';
import { parseCsv } from '../tools/contentops/csv.ts';
import type { SweepReport } from '../tools/qa/sweep.ts';
import { checkAsync } from './support/params.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const faultyAdapterPath = join(repoRoot, 'tests/support/faultyAdapter.ts');
const registry = createDefaultToolRegistry();

let tmp: string;
let ctx: ReturnType<typeof createDefaultToolContext>;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'aijam-sweep-'));
  cpSync(join(repoRoot, 'content'), join(tmp, 'content'), { recursive: true });
  cpSync(join(repoRoot, 'tools/qa/sweep.config.json'), join(tmp, 'tools/qa/sweep.config.json'));
  ctx = createDefaultToolContext({ repoRoot: tmp, contentDir: join(tmp, 'content'), schemasDir: join(tmp, 'schemas') });
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

async function invoke(input: unknown) {
  return registry.invoke('qa.sweep', input, ctx);
}

interface SweepData {
  passed: boolean;
  errorCount: number;
  warningCount: number;
  skipped: boolean;
  report: SweepReport;
  reportPath: string | null;
  csvPath: string | null;
  written: boolean;
}

async function callSweep(input: unknown): Promise<SweepData> {
  const r = await invoke(input);
  if (!r.ok) throw new Error(`qa.sweep failed: ${JSON.stringify(r.error)}`);
  return r.data as SweepData;
}

describe('qa.sweep properties', () => {
  it('produces identical JSON reports and CSV summaries for the same masterSeed regardless of worker count', async () => {
    await checkAsync(
      'sweep.determinism',
      fc.asyncProperty(
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 2, max: 4 }),
        fc.integer({ min: 1, max: 10000 }),
        fc.constantFrom('random', 'greedy'),
        async (count, workers, masterSeed, policyKind) => {
          const base = {
            adapter: 'example.counter',
            seeds: { start: 1, count },
            masterSeed,
            policy: { kind: policyKind },
          };
          const a = await callSweep({ ...base, workers: 1, reportPath: 'reports/a.json', csvPath: 'reports/a.csv' });
          const b = await callSweep({ ...base, workers, reportPath: 'reports/b.json', csvPath: 'reports/b.csv' });
          const { workers: _wa, ...restA } = a.report;
          const { workers: _wb, ...restB } = b.report;
          void _wa;
          void _wb;
          if (JSON.stringify(restA) !== JSON.stringify(restB)) return false;
          const csvA = readFileSync(join(tmp, 'reports/a.csv'), 'utf8');
          const csvB = readFileSync(join(tmp, 'reports/b.csv'), 'utf8');
          return csvA === csvB;
        },
      ),
      { numRuns: 10 },
    );
  });

  it('flags every injected nan, infinity, throw, and step-budget hang with a seed+combo that reproduces it', async () => {
    await checkAsync(
      'sweep.faultInjection',
      fc.asyncProperty(
        fc.constantFrom<'nan' | 'infinity' | 'throw' | 'hang_step_budget'>('nan', 'infinity', 'throw', 'hang_step_budget'),
        fc.integer({ min: 2, max: 12 }),
        fc.integer({ min: 0, max: 11 }),
        fc.integer({ min: 0, max: 4 }),
        fc.integer({ min: 1, max: 5000 }),
        async (fault, count, rawIdx, triggerStep, masterSeed) => {
          const triggerSeed = 1 + (rawIdx % count);
          const stepBudget = 6;
          const res = await callSweep({
            adapter: faultyAdapterPath,
            seeds: { start: 1, count },
            masterSeed,
            workers: 2,
            stepBudget,
            config: {
              fault,
              triggerSeed,
              triggerStep,
              maxTurns: 5,
            },
            dryRun: true,
          });
          if (res.passed) return false;
          if (res.report.flaggedRunsCount !== 1) return false;
          if (res.report.flagCounts[fault] !== 1) return false;
          const flagged = res.report.flaggedRuns[0];
          if (flagged.seed !== triggerSeed) return false;
          if (!flagged.flags.includes(fault)) return false;
          if (typeof flagged.combo.slot !== 'string') return false;
          if (!flagged.reproCommand.includes('qa.sweep')) return false;

          // Reproducing with the recorded reproInput flags the exact same seed, combo, and fault.
          const repro = await callSweep(flagged.reproInput);
          if (repro.report.runs !== 1 || repro.report.flaggedRunsCount !== 1) return false;
          const rf = repro.report.flaggedRuns[0];
          if (rf.seed !== flagged.seed) return false;
          if (JSON.stringify(rf.combo) !== JSON.stringify(flagged.combo)) return false;
          if (!rf.flags.includes(fault)) return false;

          // failOnFlags returns VALIDATION_FAILED.
          const strict = await invoke({
            ...flagged.reproInput,
            failOnFlags: true,
          });
          return !strict.ok && strict.error.code === 'VALIDATION_FAILED';
        },
      ),
      { numRuns: 12 },
    );
  });

  it('preempts and flags synchronous wall-clock hangs without freezing the sweep', async () => {
    await checkAsync(
      'sweep.wallClockGuard',
      fc.asyncProperty(
        fc.integer({ min: 2, max: 5 }),
        fc.integer({ min: 0, max: 4 }),
        fc.integer({ min: 1, max: 1000 }),
        async (count, rawIdx, masterSeed) => {
          const triggerSeed = 1 + (rawIdx % count);
          const res = await callSweep({
            adapter: faultyAdapterPath,
            seeds: { start: 1, count },
            masterSeed,
            workers: 2,
            maxWallMsPerRun: 40,
            config: {
              fault: 'hang_wall_clock',
              triggerSeed,
              triggerStep: 1,
              maxTurns: 4,
              busyWaitMs: 140,
            },
            dryRun: true,
          });
          if (res.passed || res.report.runs !== count) return false;
          const flagged = res.report.flaggedRuns.find((f) => f.seed === triggerSeed);
          if (!flagged || !flagged.flags.includes('hang_wall_clock')) return false;
          // Non-trigger seeds completed without timing out.
          const cleanCount = res.report.runs - res.report.flaggedRunsCount;
          if (cleanCount !== count - 1) return false;
          const repro = await callSweep(flagged.reproInput);
          return repro.report.flaggedRunsCount === 1 && repro.report.flaggedRuns[0].flags.includes('hang_wall_clock');
        },
      ),
      { numRuns: 4 },
    );
  });

  it('keeps JSON/CSV summaries consistent, honours stepBudget, dryRun, and path safety', async () => {
    await checkAsync(
      'sweep.summaryAndCsv',
      fc.asyncProperty(
        fc.integer({ min: 3, max: 25 }),
        fc.integer({ min: 5, max: 50 }),
        fc.integer({ min: 1, max: 5000 }),
        fc.stringMatching(/^[a-z]{1,6}$/),
        async (count, stepBudget, masterSeed, slug) => {
          const reportPath = `reports/qa/${slug}.json`;
          const csvPath = `reports/qa/${slug}.csv`;

          const dry = await callSweep({
            adapter: 'example.counter',
            seeds: { start: 1, count },
            masterSeed,
            workers: 1,
            stepBudget,
            reportPath,
            csvPath,
            dryRun: true,
          });
          if (dry.written || existsSync(join(tmp, reportPath)) || existsSync(join(tmp, csvPath))) return false;

          const wet = await callSweep({
            adapter: 'example.counter',
            seeds: { start: 1, count },
            masterSeed,
            workers: 1,
            stepBudget,
            reportPath,
            csvPath,
            dryRun: false,
          });
          if (!wet.written || !existsSync(join(tmp, reportPath)) || !existsSync(join(tmp, csvPath))) return false;

          const r = wet.report;
          const outcomeSum = r.outcomes.win + r.outcomes.loss + r.outcomes.draw + r.outcomes.incomplete;
          if (outcomeSum !== r.runs || r.runs !== count) return false;
          if (r.winRate < 0 || r.winRate > 1 || r.endingRate < 0 || r.endingRate > 1 || r.flagRate < 0 || r.flagRate > 1) return false;
          if (r.lengthActions.max > stepBudget) return false;

          const locRuns = r.byLocation.reduce((s, l) => s + l.runs, 0);
          const locWins = r.byLocation.reduce((s, l) => s + l.wins, 0);
          const locDeaths = r.byLocation.reduce((s, l) => s + l.deaths, 0);
          if (locRuns !== r.runs || locWins !== r.outcomes.win || locDeaths !== r.outcomes.loss) return false;
          if (r.byLocation.some((l) => l.winRate < 0 || l.winRate > 1 || l.deathRate < 0 || l.deathRate > 1)) return false;

          const comboRuns = r.byCombo.reduce((s, c) => s + c.runs, 0);
          const comboFlagged = r.byCombo.reduce((s, c) => s + c.flagged, 0);
          if (comboRuns !== r.runs || comboFlagged !== r.flaggedRunsCount) return false;

          // JSON on disk matches returned report.
          const diskJson = JSON.parse(readFileSync(join(tmp, reportPath), 'utf8')) as SweepReport;
          if (JSON.stringify(diskJson) !== JSON.stringify(r)) return false;

          // CSV parses cleanly and matches JSON counts.
          const parsed = parseCsv(readFileSync(join(tmp, csvPath), 'utf8'));
          const colCount = parsed.header.length;
          if (parsed.rows.some((row) => row.cells.length !== colCount)) return false;
          const overallRow = parsed.rows.find((row) => row.cells[0] === 'overall');
          if (!overallRow) return false;
          if (Number(overallRow.cells[2]) !== r.runs) return false;
          if (Number(overallRow.cells[3]) !== r.outcomes.win) return false;
          if (Number(overallRow.cells[4]) !== r.outcomes.loss) return false;
          if (Number(overallRow.cells[7]) !== r.flaggedRunsCount) return false;
          const csvLocRows = parsed.rows.filter((row) => row.cells[0] === 'location');
          if (csvLocRows.length !== r.byLocation.length) return false;
          const csvFlagRows = parsed.rows.filter((row) => row.cells[0] === 'flagged');
          if (csvFlagRows.length !== r.flaggedRunsCount) return false;

          // Escaping paths are rejected.
          const badJson = await invoke({ adapter: 'example.counter', seeds: { count: 1 }, reportPath: `../${slug}.json` });
          const badCsv = await invoke({ adapter: 'example.counter', seeds: { count: 1 }, csvPath: `../${slug}.csv` });
          return !badJson.ok && badJson.error.code === 'INVALID_INPUT' && !badCsv.ok && badCsv.error.code === 'INVALID_INPUT';
        },
      ),
      { numRuns: 10 },
    );
  });
});
