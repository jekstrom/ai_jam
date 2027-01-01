/**
 * NEXT-05 property & integration tests for src/game/qaAdapter.ts (`pip.slice`).
 *
 * Verifies the adapter loads cleanly through tools/qa/adapters.ts, runs
 * deterministically through the real `qa.simulate` tool for random & greedy
 * policies, tracks content usage and metrics, and meets the SLICE.md §10
 * 5-room floor pacing sanity check with greedy policy.
 */
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { loadAdapter } from '../tools/qa/adapters.ts';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const registry = createDefaultToolRegistry();
const toolCtx = createDefaultToolContext({ repoRoot });

describe('NEXT-05 pip.slice headless QA adapter', () => {
  it('loads via loadAdapter and runs deterministically through qa.simulate for random and greedy policies', async () => {
    const adapter = await loadAdapter('src/game/qaAdapter.ts', {
      repoRoot,
      contentDir: toolCtx.contentDir,
    });
    expect(adapter.id).toBe('pip.slice');

    const simGreedyA = await registry.invoke(
      'qa.simulate',
      {
        adapter: 'src/game/qaAdapter.ts',
        seeds: { start: 1, count: 20 },
        policy: { kind: 'greedy' },
      },
      toolCtx,
    );
    const simGreedyB = await registry.invoke(
      'qa.simulate',
      {
        adapter: 'src/game/qaAdapter.ts',
        seeds: { start: 1, count: 20 },
        policy: { kind: 'greedy' },
      },
      toolCtx,
    );
    expect(simGreedyA.ok).toBe(true);
    expect(simGreedyB.ok).toBe(true);
    if (!simGreedyA.ok || !simGreedyB.ok) return;

    const dataA = (simGreedyA.data as {
      report: {
        runs: number;
        outcomes: { win: number; loss: number; incomplete: number };
        metrics: Record<string, { mean: number; min: number; max: number }>;
      };
    }).report;
    const dataB = (simGreedyB.data as { report: typeof dataA }).report;
    expect(dataA.outcomes).toEqual(dataB.outcomes);
    expect(dataA.metrics).toEqual(dataB.metrics);
    expect(dataA.runs).toBe(20);
    expect(dataA.outcomes.incomplete).toBe(0);
    expect(dataA.outcomes.win / dataA.runs).toBeGreaterThanOrEqual(0.85);
    expect(dataA.metrics.turns.mean).toBeGreaterThanOrEqual(2);
    expect(dataA.metrics.turns.mean).toBeLessThanOrEqual(10);

    // 5-room Barrow Thrall floor with Floor Mode + Whetstone via qa.simulate.
    const simFloor = await registry.invoke(
      'qa.simulate',
      {
        adapter: 'src/game/qaAdapter.ts',
        seeds: { start: 1, count: 25 },
        policy: { kind: 'greedy' },
        config: {
          enemyId: 'enemy_barrow_thrall',
          rooms: 5,
          edgeRuneId: 'rune_warrior_whetstone',
          floorMode: true,
        },
      },
      toolCtx,
    );
    expect(simFloor.ok).toBe(true);
    if (!simFloor.ok) return;
    const floorData = (simFloor.data as { report: typeof dataA }).report;
    expect(floorData.outcomes.win / floorData.runs).toBeGreaterThanOrEqual(0.9);
    // Floor 1 Whetstone face band (SLICE.md §10): max die faces <= 6 + 6 * 5 = 36!
    expect(floorData.metrics.maxDieFaces.max).toBeLessThanOrEqual(36);
  });

  it('never mutates input state and terminates cleanly under arbitrary seeds and policies', async () => {
    const adapter = await loadAdapter('src/game/qaAdapter.ts', {
      repoRoot,
      contentDir: toolCtx.contentDir,
    });
    const config = adapter.configSchema.parse({});

    await check(
      'qaAdapter.immutabilityAndTermination',
      fc.property(
        fc.integer({ min: 1, max: 10_000 }),
        fc.array(fc.integer({ min: 0, max: 10 }), { minLength: 10, maxLength: 60 }),
        (seed, choices) => {
          let state = adapter.init(seed, config);
          expect(adapter.isBeginning?.(state)).toBe(true);
          for (const pick of choices) {
            if (adapter.isTerminal(state)) break;
            const actions = adapter.legalActions(state);
            expect(actions.length).toBeGreaterThan(0);
            const action = actions[pick % actions.length];
            const beforeJson = JSON.stringify(state);
            const next = adapter.applyAction(state, action, null as never);
            expect(JSON.stringify(state)).toBe(beforeJson);
            state = next;
          }
          const m = adapter.metrics(state);
          expect(m.steelLeft).toBeGreaterThanOrEqual(0);
          expect(m.steelLeft).toBeLessThanOrEqual(40);
          expect(m.hostHpLeft).toBeGreaterThanOrEqual(0);
          expect(m.diceCount).toBeGreaterThanOrEqual(3);
        },
      ),
    );
  });
});
