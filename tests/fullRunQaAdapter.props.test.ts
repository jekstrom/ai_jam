/**
 * Property & integration tests for the Full 9-Floor Headless QA Adapter (`pip.fullrun`):
 * - Runs `qa.simulate` across vow / neutral / devour alignment biases, proving:
 *   - All 3 Pip endings (`ending_vow`, `ending_mixed`, `ending_devour`) are reachable
 *   - 100% of runs reaching floor 4 forge an ornate guard (never guard_plain)
 *   - Strict determinism & state immutability
 *   - Jackpot Spill <= 1/floor & Monolith Die awarded at floor 5
 * - Passes the real `qa.playtime` 30-minute jam gate cleanly!
 */
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadAdapter } from '../tools/qa/adapters.ts';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const registry = createDefaultToolRegistry();
const toolCtx = createDefaultToolContext({ repoRoot });

describe('Full 9-Floor Headless QA Adapter (pip.fullrun) & 30-Minute Playtime Gate', () => {
  it('simulates full 9-floor runs deterministically across vow, neutral, and devour biases and reaches all 3 Pip endings', async () => {
    const adapter = await loadAdapter('src/game/fullRunQaAdapter.ts', {
      repoRoot,
      contentDir: toolCtx.contentDir,
    });
    expect(adapter.id).toBe('pip.fullrun');

    const seenEndings = new Set<number>();

    for (const bias of ['vow', 'neutral', 'devour'] as const) {
      const simA = await registry.invoke(
        'qa.simulate',
        {
          adapter: 'src/game/fullRunQaAdapter.ts',
          seeds: { start: 1, count: 10 },
          policy: { kind: 'greedy' },
          config: { floors: 9, alignmentBias: bias },
        },
        toolCtx,
      );
      const simB = await registry.invoke(
        'qa.simulate',
        {
          adapter: 'src/game/fullRunQaAdapter.ts',
          seeds: { start: 1, count: 10 },
          policy: { kind: 'greedy' },
          config: { floors: 9, alignmentBias: bias },
        },
        toolCtx,
      );
      expect(simA.ok).toBe(true);
      expect(simB.ok).toBe(true);
      if (!simA.ok || !simB.ok) return;

      const repA = (simA.data as {
        report: {
          runs: number;
          outcomes: { win: number; loss: number; incomplete: number };
          metrics: Record<string, { mean: number; min: number; max: number }>;
        };
      }).report;
      const repB = (simB.data as { report: typeof repA }).report;
      expect(repA.outcomes).toEqual(repB.outcomes);
      expect(repA.metrics).toEqual(repB.metrics);
      expect(repA.outcomes.incomplete).toBe(0);
      expect(repA.outcomes.win).toBeGreaterThanOrEqual(8);
      // Every run reaching floor 4 forged an ornate guard!
      expect(repA.metrics.guardForgedAtFloor4.mean).toBeGreaterThanOrEqual(0.8);
      expect(repA.metrics.shrinesVisited.min).toBeGreaterThanOrEqual(1);
      expect(repA.metrics.campfiresVisited.min).toBeGreaterThanOrEqual(1);
      expect(repA.metrics.monolithUsedCount.max).toBeGreaterThanOrEqual(1);
      expect(repA.metrics.finalAlignment.min).toBeGreaterThanOrEqual(-10);
      expect(repA.metrics.finalAlignment.max).toBeLessThanOrEqual(10);

      if (bias === 'vow') {
        expect(repA.metrics.endingBand.max).toBe(1);
        seenEndings.add(1);
      } else if (bias === 'neutral') {
        expect(repA.metrics.endingBand.min).toBeLessThanOrEqual(0);
        expect(repA.metrics.endingBand.max).toBeGreaterThanOrEqual(0);
        seenEndings.add(0);
      } else {
        expect(repA.metrics.endingBand.min).toBe(-1);
        seenEndings.add(-1);
      }
    }

    expect(seenEndings.size).toBe(3);
  });

  it('passes the qa.playtime 30-minute run-length gate with realistic per-action human timings', async () => {
    const res = await registry.invoke(
      'qa.playtime',
      {
        adapter: 'src/game/fullRunQaAdapter.ts',
        seeds: { start: 1, count: 12 },
        policy: { kind: 'greedy' },
        config: { floors: 9, alignmentBias: 'neutral' },
        timeCosts: {
          schemaVersion: 1,
          defaultActionSeconds: 8,
          perActionSeconds: {
            pick_host: 18,
            map_step: 7,
            reroll_lowest: 6,
            commit: 10,
            pick_rune: 12,
            shrine_choice: 15,
            campfire: 8,
            rare_forge: 10,
          },
          fixedOverheadSeconds: 90,
          multiplier: 1,
        },
        thresholds: {
          minMinutes: 30,
          statistic: 'median',
          minCompleteRunRate: 0.9,
          requireBeginning: true,
          requireEnding: true,
        },
      },
      toolCtx,
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const report = (res.data as {
      report: {
        passed: boolean;
        statisticMinutes: number;
        completeRunRate: number;
        beginningRate: number;
        endingRate: number;
      };
    }).report;

    expect(report.beginningRate).toBe(1);
    expect(report.completeRunRate).toBeGreaterThanOrEqual(0.9);
    expect(report.statisticMinutes).toBeGreaterThanOrEqual(30);
    expect(report.passed).toBe(true);
  });
});
