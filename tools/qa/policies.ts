import { z } from 'zod';
import { SeededRng } from '../../src/engine/rng.ts';
import { actionKey, type GameAdapter } from './adapter.ts';

/**
 * Bot policy specification (JSON-serialisable, so it can be passed via CLI/MCP).
 * - random: uniformly pick a legal action.
 * - greedy: pick the legal action with the highest score. Scorer "adapter" uses
 *   adapter.scoreAction; "metric:<name>" applies each action to a probe and reads that metric.
 *   epsilon is the probability of picking at random instead (exploration).
 * - scripted: play a fixed list of actions; each must be legal when its turn comes.
 */
export const PolicySpecSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('random'),
  }),
  z.strictObject({
    kind: z.literal('greedy'),
    scorer: z.string().regex(/^(adapter|metric:[A-Za-z_][A-Za-z0-9_]*)$/).default('adapter'),
    epsilon: z.number().min(0).max(1).default(0),
  }),
  z.strictObject({
    kind: z.literal('scripted'),
    actions: z.array(z.unknown()).min(1),
    afterScript: z.enum(['random', 'stop']).default('stop'),
  }),
]);
export type PolicySpec = z.infer<typeof PolicySpecSchema>;

export interface PolicyDecision<TAction> {
  action: TAction | null;
  reason?: string;
}

export interface Policy<TState, TAction> {
  readonly kind: PolicySpec['kind'];
  choose(state: TState, legal: readonly TAction[], rng: SeededRng, step: number): PolicyDecision<TAction>;
}

export class PolicyError extends Error {}

export function createPolicy<TState, TAction, TConfig>(
  spec: PolicySpec,
  adapter: GameAdapter<TState, TAction, TConfig>,
): Policy<TState, TAction> {
  if (spec.kind === 'random') {
    return {
      kind: 'random',
      choose(_state, legal, rng) {
        if (legal.length === 0) return { action: null, reason: 'no legal actions' };
        return { action: legal[rng.intRange(0, legal.length - 1)] };
      },
    };
  }

  if (spec.kind === 'greedy') {
    const scorer = spec.scorer;
    if (scorer === 'adapter' && !adapter.scoreAction) {
      throw new PolicyError(`Adapter "${adapter.id}" does not implement scoreAction; use scorer "metric:<name>"`);
    }
    const score = (state: TState, action: TAction, rng: SeededRng): number => {
      if (scorer === 'adapter') return adapter.scoreAction!(state, action);
      const metric = scorer.slice('metric:'.length);
      // Probe with a copy of the RNG state so probing never perturbs the real run.
      const probeRng = new SeededRng(1);
      probeRng.state = rng.state;
      const next = adapter.applyAction(state, action, probeRng);
      const value = adapter.metrics(next)[metric];
      if (typeof value !== 'number') {
        throw new PolicyError(`Metric "${metric}" is not reported by adapter "${adapter.id}"`);
      }
      return value;
    };
    return {
      kind: 'greedy',
      choose(state, legal, rng) {
        if (legal.length === 0) return { action: null, reason: 'no legal actions' };
        if (spec.epsilon > 0 && rng.nextFloat() < spec.epsilon) {
          return { action: legal[rng.intRange(0, legal.length - 1)] };
        }
        let best = legal[0];
        let bestScore = score(state, best, rng);
        for (let i = 1; i < legal.length; i++) {
          const s = score(state, legal[i], rng);
          if (s > bestScore) {
            best = legal[i];
            bestScore = s;
          }
        }
        return { action: best };
      },
    };
  }

  const script = spec.actions.map((a, i) => {
    const parsed = adapter.actionSchema.safeParse(a);
    if (!parsed.success) {
      throw new PolicyError(
        `Scripted action #${i} is invalid for adapter "${adapter.id}": ${parsed.error.issues[0]?.message ?? 'invalid'}`,
      );
    }
    return parsed.data;
  });
  return {
    kind: 'scripted',
    choose(_state, legal, rng, step) {
      if (step < script.length) {
        const want = actionKey(script[step]);
        const found = legal.find((a) => actionKey(a) === want);
        if (found === undefined) return { action: null, reason: `scripted action #${step} is not legal` };
        return { action: found };
      }
      if (spec.afterScript === 'random' && legal.length > 0) {
        return { action: legal[rng.intRange(0, legal.length - 1)] };
      }
      return { action: null, reason: 'script exhausted' };
    },
  };
}
