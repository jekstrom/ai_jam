import { z } from 'zod';
import type { GameAdapter, GameOutcome, SweepCombo, SweepComboDimension } from '../../tools/qa/adapter.ts';

/**
 * Neutral test fixture adapter for qa.sweep fault-injection property tests.
 * Injects deterministic NaN, Infinity, throw, step-budget hang, or wall-clock hang
 * when a run matches the configured trigger seed/combo and step.
 */
export const FaultyConfigSchema = z.strictObject({
  fault: z.enum(['none', 'nan', 'infinity', 'throw', 'hang_step_budget', 'hang_wall_clock']).default('none'),
  triggerSeed: z.number().int().optional(),
  triggerSlot: z.string().optional(),
  triggerStep: z.number().int().min(0).default(2),
  maxTurns: z.number().int().min(1).default(10),
  busyWaitMs: z.number().int().min(1).max(5000).default(120),
  slot: z.string().default('alpha'),
});
export type FaultyConfig = z.infer<typeof FaultyConfigSchema>;

export const FaultyActionSchema = z.strictObject({
  kind: z.literal('step'),
});
export type FaultyAction = z.infer<typeof FaultyActionSchema>;

export interface FaultyState {
  seed: number;
  turn: number;
  score: number;
  elapsed: number;
  config: FaultyConfig;
}

function matchesTrigger(seed: number, config: FaultyConfig): boolean {
  if (config.fault === 'none') return false;
  if (config.triggerSeed !== undefined && seed !== config.triggerSeed) return false;
  if (config.triggerSlot !== undefined && config.slot !== config.triggerSlot) return false;
  return true;
}

export function createAdapter(): GameAdapter<FaultyState, FaultyAction, FaultyConfig> {
  return {
    id: 'test.faulty',
    description: 'Neutral fault-injection fixture for sweep property tests.',
    configSchema: FaultyConfigSchema,
    actionSchema: FaultyActionSchema,
    init(seed, config) {
      const state: FaultyState = { seed, turn: 0, score: 0, elapsed: 0, config };
      if (matchesTrigger(seed, config) && config.triggerStep === 0) {
        if (config.fault === 'throw') throw new Error(`injected init throw on seed ${seed}`);
        if (config.fault === 'nan') state.score = Number.NaN;
        if (config.fault === 'infinity') state.score = Number.POSITIVE_INFINITY;
        if (config.fault === 'hang_wall_clock') {
          const until = Date.now() + config.busyWaitMs;
          while (Date.now() < until) {
            // intentional synchronous busy wait to verify watchdog preemption
          }
        }
      }
      return state;
    },
    legalActions() {
      return [{ kind: 'step' }];
    },
    applyAction(state) {
      const nextTurn = state.turn + 1;
      let nextScore = state.score + 1;
      const nextElapsed = state.elapsed + 5;
      if (matchesTrigger(state.seed, state.config) && nextTurn === state.config.triggerStep) {
        if (state.config.fault === 'throw') {
          throw new Error(`injected step throw on seed ${state.seed} slot ${state.config.slot}`);
        }
        if (state.config.fault === 'nan') nextScore = Number.NaN;
        if (state.config.fault === 'infinity') nextScore = Number.POSITIVE_INFINITY;
        if (state.config.fault === 'hang_wall_clock') {
          const until = Date.now() + state.config.busyWaitMs;
          while (Date.now() < until) {
            // intentional synchronous busy wait to verify watchdog preemption
          }
        }
      }
      return { ...state, turn: nextTurn, score: nextScore, elapsed: nextElapsed };
    },
    isTerminal(state) {
      if (matchesTrigger(state.seed, state.config) && state.config.fault === 'hang_step_budget') {
        return false;
      }
      return state.turn >= state.config.maxTurns;
    },
    outcome(state): GameOutcome {
      if (state.turn >= state.config.maxTurns) {
        const win = (state.seed % 2) === 0;
        return { status: win ? 'win' : 'loss', reachedEnding: true, reason: win ? 'cleared' : 'defeated' };
      }
      return { status: 'incomplete', reachedEnding: false, reason: 'not finished' };
    },
    metrics(state) {
      return { turns: state.turn, score: state.score, floor: Math.floor(state.turn / 3) + 1 };
    },
    elapsedGameTimeSeconds(state) {
      return state.elapsed;
    },
    comboDimensions(): readonly SweepComboDimension[] {
      return [
        { name: 'slot', options: ['alpha', 'beta', 'gamma'] },
      ];
    },
    applyCombo(config: FaultyConfig, combo: SweepCombo): FaultyConfig {
      return {
        ...config,
        ...(typeof combo.slot === 'string' ? { slot: combo.slot } : {}),
      };
    },
    location(state) {
      return `floor-${Math.floor(state.turn / 3) + 1}`;
    },
  };
}
