import { SeededRng } from '../../src/engine/rng.ts';
import type { ContentEntry } from '../../src/content/schemas.ts';
import { z } from 'zod';
import type { ContentUsage, GameAdapter, GameOutcome, SweepCombo, SweepComboDimension } from './adapter.ts';

/**
 * Neutral example adapter used by tests and docs. It is NOT a game design:
 * each turn the bot is offered a few content entries from the loaded content,
 * picks one (adding its `stats.power`, default 1, to a running total) or skips,
 * and the run ends when the total reaches `goal` (win) or `maxTurns` pass (loss).
 */

export const ExampleConfigSchema = z.strictObject({
  goal: z.number().int().min(1).default(30),
  maxTurns: z.number().int().min(1).default(40),
  offerCount: z.number().int().min(1).max(10).default(3),
  /** Restrict offers to these entry ids (default: every loaded entry). */
  entryIds: z.array(z.string().min(1)).optional(),
});
export type ExampleConfig = z.infer<typeof ExampleConfigSchema>;

export const ExampleActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pick'), entryId: z.string().min(1) }),
  z.strictObject({ kind: z.literal('skip') }),
]);
export type ExampleAction = z.infer<typeof ExampleActionSchema>;

export interface ExampleState {
  turn: number;
  total: number;
  offers: string[];
  offered: Record<string, number>;
  picked: Record<string, number>;
  used: Record<string, number>;
  config: ExampleConfig;
}

export interface ExampleContent {
  id: string;
  power: number;
}

function bump(rec: Record<string, number>, id: string): void {
  rec[id] = (rec[id] ?? 0) + 1;
}

export function toExampleContent(entries: ReadonlyArray<ContentEntry>): ExampleContent[] {
  return entries
    .map((e) => ({ id: e.id as string, power: e.stats.power ?? 1 }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function createExampleAdapter(
  content: ReadonlyArray<ExampleContent>,
): GameAdapter<ExampleState, ExampleAction, ExampleConfig> {
  const pool = [...content].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const power = new Map(pool.map((c) => [c.id, c.power]));

  const activePool = (config: ExampleConfig): ExampleContent[] =>
    config.entryIds ? pool.filter((c) => config.entryIds!.includes(c.id)) : pool;

  const drawOffers = (config: ExampleConfig, rng: SeededRng): string[] => {
    const active = activePool(config);
    if (active.length === 0) return [];
    const offers: string[] = [];
    for (let i = 0; i < config.offerCount; i++) offers.push(rng.pick(active).id);
    return offers;
  };

  return {
    id: 'example.counter',
    description: 'Neutral example: pick offered content entries to reach a goal total before maxTurns.',
    configSchema: ExampleConfigSchema,
    actionSchema: ExampleActionSchema,
    init(seed, config) {
      const local = new SeededRng((seed ^ 0x5bd1e995) >>> 0);
      const offers = drawOffers(config, local);
      const offered: Record<string, number> = {};
      for (const o of offers) bump(offered, o);
      return { turn: 0, total: 0, offers, offered, picked: {}, used: {}, config };
    },
    legalActions(state) {
      const ids = [...new Set(state.offers)].sort();
      return [...ids.map((entryId) => ({ kind: 'pick' as const, entryId })), { kind: 'skip' as const }];
    },
    applyAction(state, action, rng) {
      const next: ExampleState = {
        ...state,
        offered: { ...state.offered },
        picked: { ...state.picked },
        used: { ...state.used },
      };
      if (action.kind === 'pick') {
        if (!state.offers.includes(action.entryId)) {
          throw new Error(`example.counter: entry "${action.entryId}" is not currently offered`);
        }
        next.total += power.get(action.entryId) ?? 1;
        bump(next.picked, action.entryId);
        bump(next.used, action.entryId);
      }
      next.turn += 1;
      // The runner's RNG drives adapter randomness after init, keeping replays exact.
      next.offers = drawOffers(state.config, rng);
      for (const o of next.offers) bump(next.offered, o);
      return next;
    },
    isTerminal(state) {
      return state.total >= state.config.goal || state.turn >= state.config.maxTurns;
    },
    outcome(state): GameOutcome {
      if (state.total >= state.config.goal) return { status: 'win', reachedEnding: true, reason: 'goal reached' };
      if (state.turn >= state.config.maxTurns) return { status: 'loss', reachedEnding: true, reason: 'maxTurns reached' };
      return { status: 'incomplete', reachedEnding: false, reason: 'stopped before an ending' };
    },
    metrics(state) {
      return { turns: state.turn, total: state.total };
    },
    elapsedGameTimeSeconds(state) {
      return state.turn * 10;
    },
    contentUsage(state) {
      const out: Record<string, ContentUsage> = {};
      const ids = new Set([...Object.keys(state.offered), ...Object.keys(state.picked)]);
      for (const id of [...ids].sort()) {
        out[id] = { offered: state.offered[id] ?? 0, picked: state.picked[id] ?? 0, used: state.used[id] ?? 0 };
      }
      return out;
    },
    scoreAction(_state, action) {
      if (action.kind === 'skip') return 0;
      return power.get(action.entryId) ?? 1;
    },
    comboDimensions(): readonly SweepComboDimension[] {
      const dims: SweepComboDimension[] = [{ name: 'offerCount', options: [1, 2, 3] }];
      if (pool.length > 0) {
        dims.unshift({ name: 'entryPool', options: ['all', ...pool.map((c) => c.id)] });
      }
      return dims;
    },
    applyCombo(config: ExampleConfig, combo: SweepCombo): ExampleConfig {
      const next: ExampleConfig = { ...config };
      if (typeof combo.entryPool === 'string' && combo.entryPool !== 'all') {
        next.entryIds = [combo.entryPool];
      }
      if (typeof combo.offerCount === 'number' && Number.isInteger(combo.offerCount)) {
        next.offerCount = combo.offerCount;
      }
      return next;
    },
    location(state) {
      return `stage-${Math.floor(state.turn / 10) + 1}`;
    },
  };
}
