import type { z } from 'zod';
import type { SeededRng } from '../../src/engine/rng.ts';

/**
 * Typed contract between the headless QA runner and a game.
 *
 * The future game implements `GameAdapter` (DOM-free, deterministic). The runner
 * owns all randomness that drives bot decisions and passes a seeded RNG in, so a
 * (adapter, seed, policy) triple always replays identically.
 *
 * Conventions:
 * - `init` must represent the beginning of a full run.
 * - `applyAction` must not mutate `state`; return the next state.
 * - `legalActions` must return a deterministic, stable ordering.
 */

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type ComboScalar = string | number | boolean | null;
export type ComboValue = ComboScalar | ComboScalar[];

/** A named choice dimension for balance sweeps (e.g. starting loadout, item pool, modifier). */
export interface SweepComboDimension {
  /** Stable dimension key recorded in sweep reports and repro inputs. */
  name: string;
  /** Candidate values to choose from. */
  options: readonly ComboScalar[];
  /** Distinct values to draw per run (default 1). When > 1, the sampled value is an array. */
  pickCount?: number;
}

/** One sampled combination across sweep dimensions. */
export type SweepCombo = Record<string, ComboValue>;

export type OutcomeStatus = 'win' | 'loss' | 'draw' | 'incomplete';

export interface GameOutcome {
  status: OutcomeStatus;
  /** True when the run reached a designed ending (win, loss, or draw screen), false if it stopped early. */
  reachedEnding: boolean;
  /** Optional human-readable reason, e.g. "goal reached". */
  reason?: string;
}

/** How a content entry took part in a run. */
export interface ContentUsage {
  /** Entry was offered to the player (e.g. appeared as a choice or drop). */
  offered?: number;
  /** Entry was chosen/acquired by the player. */
  picked?: number;
  /** Entry's effect was applied/triggered. */
  used?: number;
}

export interface GameAdapter<TState = unknown, TAction = unknown, TConfig = unknown> {
  /** Stable adapter id, e.g. "example.counter". */
  readonly id: string;
  readonly description: string;
  /** Strict schema for adapter config; defaults are applied by parsing `{}`. */
  readonly configSchema: z.ZodType<TConfig>;
  /** Strict schema for actions (used to validate scripted policies and to label actions). */
  readonly actionSchema: z.ZodType<TAction>;

  init(seed: number, config: TConfig): TState;
  legalActions(state: TState): readonly TAction[];
  applyAction(state: TState, action: TAction, rng: SeededRng): TState;
  isTerminal(state: TState): boolean;
  outcome(state: TState): GameOutcome;
  /** Numeric metrics for aggregation (e.g. score, turns). Keys must be stable. */
  metrics(state: TState): Record<string, number>;
  /** Adapter's own estimate of in-game elapsed time in seconds (may be 0 if not modelled). */
  elapsedGameTimeSeconds(state: TState): number;

  /** Stable label for an action, used for per-action time costs. Defaults to action.kind or JSON. */
  actionKind?(action: TAction): string;
  /** Content entries offered/picked/used during the run so far. */
  contentUsage?(state: TState): Record<string, ContentUsage>;
  /** Optional heuristic used by the "greedy" policy when no scorer is named. Higher is better. */
  scoreAction?(state: TState, action: TAction): number;
  /** True if `state` is the beginning of a run (defaults to actionCount === 0 tracking by the runner). */
  isBeginning?(state: TState): boolean;
  /** Optional combo dimensions that `qa.sweep` samples from when no explicit `comboPool` is passed. */
  comboDimensions?(config: TConfig): readonly SweepComboDimension[];
  /** Optional hook that applies a sampled combo to the base adapter config for one sweep run. */
  applyCombo?(config: TConfig, combo: SweepCombo): TConfig;
  /** Optional progress label (e.g. floor, room, depth) used by `qa.sweep` to group deaths and runs. */
  location?(state: TState): string;
}

export function defaultActionKind(action: unknown): string {
  if (typeof action === 'string') return action;
  if (action && typeof action === 'object' && typeof (action as { kind?: unknown }).kind === 'string') {
    return (action as { kind: string }).kind;
  }
  return JSON.stringify(action);
}

export function actionKey(action: unknown): string {
  return JSON.stringify(action, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}
