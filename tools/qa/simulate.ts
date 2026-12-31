import { z } from 'zod';
import { SeededRng, hashSeed } from '../../src/engine/rng.ts';
import { defaultActionKind, type GameAdapter, type OutcomeStatus } from './adapter.ts';
import { createPolicy, PolicySpecSchema, type PolicySpec } from './policies.ts';
export { PolicyError } from './policies.ts';

export const RunRecordSchema = z.strictObject({
  seed: z.number().int(),
  status: z.enum(['win', 'loss', 'draw', 'incomplete']),
  win: z.boolean(),
  reachedEnding: z.boolean(),
  beganAtStart: z.boolean(),
  reason: z.string().optional(),
  stopReason: z.string().optional(),
  actions: z.number().int().min(0),
  actionKinds: z.record(z.string(), z.number().int().min(0)),
  adapterGameTimeSeconds: z.number(),
  metrics: z.record(z.string(), z.number()),
  content: z.record(
    z.string(),
    z.strictObject({
      offered: z.number().int().min(0),
      picked: z.number().int().min(0),
      used: z.number().int().min(0),
    }),
  ),
});
export type RunRecord = z.infer<typeof RunRecordSchema>;

export interface RunOptions {
  maxActions: number;
  policy: PolicySpec;
  config: unknown;
  /** Record the action trace (only used for debugging single runs). */
  trace?: boolean;
}

export interface RunTrace {
  seed: number;
  actions: unknown[];
}

/** Derive an independent RNG stream for a run from the master seed and run seed. */
export function runRng(masterSeed: number, runSeed: number, stream: string): SeededRng {
  return new SeededRng(hashSeed(`${masterSeed}:${runSeed}:${stream}`));
}

export function playRun<S, A, C>(
  adapter: GameAdapter<S, A, C>,
  runSeed: number,
  masterSeed: number,
  options: RunOptions,
): { record: RunRecord; trace: unknown[] } {
  const config = adapter.configSchema.parse(options.config ?? {});
  const policy = createPolicy<S, A, C>(options.policy, adapter);
  const policyRng = runRng(masterSeed, runSeed, 'policy');
  const adapterRng = runRng(masterSeed, runSeed, 'adapter');

  let state = adapter.init(runSeed, config);
  const beganAtStart = adapter.isBeginning ? adapter.isBeginning(state) : true;
  const actionKinds: Record<string, number> = {};
  const trace: unknown[] = [];
  let actions = 0;
  let stopReason: string | undefined;

  while (!adapter.isTerminal(state)) {
    if (actions >= options.maxActions) {
      stopReason = 'maxActions reached';
      break;
    }
    const legal = adapter.legalActions(state);
    const decision = policy.choose(state, legal, policyRng, actions);
    if (decision.action === null) {
      stopReason = decision.reason ?? 'policy stopped';
      break;
    }
    const kind = adapter.actionKind ? adapter.actionKind(decision.action) : defaultActionKind(decision.action);
    actionKinds[kind] = (actionKinds[kind] ?? 0) + 1;
    if (options.trace) trace.push(decision.action);
    state = adapter.applyAction(state, decision.action, adapterRng);
    actions++;
  }

  const outcome = adapter.outcome(state);
  const status: OutcomeStatus = adapter.isTerminal(state) ? outcome.status : 'incomplete';
  const usage = adapter.contentUsage ? adapter.contentUsage(state) : {};
  const content: RunRecord['content'] = {};
  for (const id of Object.keys(usage).sort()) {
    const u = usage[id];
    content[id] = { offered: u.offered ?? 0, picked: u.picked ?? 0, used: u.used ?? 0 };
  }

  const record: RunRecord = {
    seed: runSeed,
    status,
    win: status === 'win',
    reachedEnding: adapter.isTerminal(state) && outcome.reachedEnding,
    beganAtStart,
    ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
    ...(stopReason !== undefined ? { stopReason } : {}),
    actions,
    actionKinds: Object.fromEntries(Object.entries(actionKinds).sort(([a], [b]) => (a < b ? -1 : 1))),
    adapterGameTimeSeconds: adapter.elapsedGameTimeSeconds(state),
    metrics: Object.fromEntries(Object.entries(adapter.metrics(state)).sort(([a], [b]) => (a < b ? -1 : 1))),
    content,
  };
  return { record, trace };
}

// ---------- aggregation ----------

export const DistributionSchema = z.strictObject({
  count: z.number().int().min(0),
  min: z.number(),
  max: z.number(),
  mean: z.number(),
  stddev: z.number(),
  p10: z.number(),
  p25: z.number(),
  median: z.number(),
  p75: z.number(),
  p90: z.number(),
});
export type Distribution = z.infer<typeof DistributionSchema>;

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export function distribution(values: readonly number[]): Distribution {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return { count: 0, min: 0, max: 0, mean: 0, stddev: 0, p10: 0, p25: 0, median: 0, p75: 0, p90: 0 };
  const mean = sorted.reduce((a, b) => a + b, 0) / n;
  const variance = sorted.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  return {
    count: n,
    min: sorted[0],
    max: sorted[n - 1],
    mean: round(mean),
    stddev: round(Math.sqrt(variance)),
    p10: round(percentile(sorted, 0.1)),
    p25: round(percentile(sorted, 0.25)),
    median: round(percentile(sorted, 0.5)),
    p75: round(percentile(sorted, 0.75)),
    p90: round(percentile(sorted, 0.9)),
  };
}

export const ContentStatsSchema = z.strictObject({
  id: z.string(),
  runsOffered: z.number().int().min(0),
  runsPicked: z.number().int().min(0),
  runsUsed: z.number().int().min(0),
  totalOffered: z.number().int().min(0),
  totalPicked: z.number().int().min(0),
  totalUsed: z.number().int().min(0),
  pickRate: z.number(),
  winRateWhenPicked: z.number().nullable(),
  winRateWhenNotPicked: z.number().nullable(),
  /** winRateWhenPicked - winRateWhenNotPicked (null if either group is empty). Correlation, not causation. */
  winContribution: z.number().nullable(),
});
export type ContentStats = z.infer<typeof ContentStatsSchema>;

export const OutlierSchema = z.strictObject({
  seed: z.number().int(),
  kind: z.enum(['short', 'long', 'incomplete', 'error']),
  actions: z.number().int().min(0),
  status: z.enum(['win', 'loss', 'draw', 'incomplete']),
  detail: z.string(),
});

export const SimulationReportSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('qa.simulationReport'),
  adapter: z.string(),
  policy: PolicySpecSchema,
  masterSeed: z.number().int(),
  seeds: z.array(z.number().int()),
  workers: z.number().int().min(1),
  maxActions: z.number().int().min(1),
  config: z.unknown(),
  runs: z.number().int().min(0),
  outcomes: z.strictObject({
    win: z.number().int().min(0),
    loss: z.number().int().min(0),
    draw: z.number().int().min(0),
    incomplete: z.number().int().min(0),
  }),
  winRate: z.number(),
  endingRate: z.number(),
  lengthActions: DistributionSchema,
  adapterGameTimeSeconds: DistributionSchema,
  metrics: z.record(z.string(), DistributionSchema),
  actionKinds: z.record(z.string(), z.number().int().min(0)),
  content: z.array(ContentStatsSchema),
  outliers: z.array(OutlierSchema),
  records: z.array(RunRecordSchema),
});
export type SimulationReport = z.infer<typeof SimulationReportSchema>;

export function aggregate(
  records: RunRecord[],
  meta: {
    adapter: string;
    policy: PolicySpec;
    masterSeed: number;
    workers: number;
    maxActions: number;
    config: unknown;
    outlierZ: number;
  },
): SimulationReport {
  const sorted = [...records].sort((a, b) => a.seed - b.seed);
  const outcomes = { win: 0, loss: 0, draw: 0, incomplete: 0 };
  for (const r of sorted) outcomes[r.status]++;
  const n = sorted.length;

  const lengths = distribution(sorted.map((r) => r.actions));
  const outliers: z.infer<typeof OutlierSchema>[] = [];
  for (const r of sorted) {
    if (r.status === 'incomplete') {
      outliers.push({ seed: r.seed, kind: 'incomplete', actions: r.actions, status: r.status, detail: r.stopReason ?? 'incomplete' });
      continue;
    }
    if (lengths.stddev > 0) {
      const z = (r.actions - lengths.mean) / lengths.stddev;
      if (z <= -meta.outlierZ) outliers.push({ seed: r.seed, kind: 'short', actions: r.actions, status: r.status, detail: `z=${round(z)}` });
      else if (z >= meta.outlierZ) outliers.push({ seed: r.seed, kind: 'long', actions: r.actions, status: r.status, detail: `z=${round(z)}` });
    }
  }

  const metricNames = [...new Set(sorted.flatMap((r) => Object.keys(r.metrics)))].sort();
  const metrics: Record<string, Distribution> = {};
  for (const m of metricNames) metrics[m] = distribution(sorted.map((r) => r.metrics[m] ?? 0));

  const actionKinds: Record<string, number> = {};
  for (const r of sorted) for (const [k, v] of Object.entries(r.actionKinds)) actionKinds[k] = (actionKinds[k] ?? 0) + v;

  const ids = [...new Set(sorted.flatMap((r) => Object.keys(r.content)))].sort();
  const content: ContentStats[] = ids.map((id) => {
    let runsOffered = 0, runsPicked = 0, runsUsed = 0, totalOffered = 0, totalPicked = 0, totalUsed = 0;
    let winsPicked = 0, winsNot = 0, notPicked = 0;
    for (const r of sorted) {
      const c = r.content[id] ?? { offered: 0, picked: 0, used: 0 };
      if (c.offered > 0) runsOffered++;
      if (c.picked > 0) runsPicked++;
      if (c.used > 0) runsUsed++;
      totalOffered += c.offered;
      totalPicked += c.picked;
      totalUsed += c.used;
      if (c.picked > 0) winsPicked += r.win ? 1 : 0;
      else {
        notPicked++;
        winsNot += r.win ? 1 : 0;
      }
    }
    const wp = runsPicked > 0 ? winsPicked / runsPicked : null;
    const wn = notPicked > 0 ? winsNot / notPicked : null;
    return {
      id,
      runsOffered,
      runsPicked,
      runsUsed,
      totalOffered,
      totalPicked,
      totalUsed,
      pickRate: totalOffered > 0 ? round(totalPicked / totalOffered) : 0,
      winRateWhenPicked: wp === null ? null : round(wp),
      winRateWhenNotPicked: wn === null ? null : round(wn),
      winContribution: wp === null || wn === null ? null : round(wp - wn),
    };
  });

  return {
    schemaVersion: 1,
    kind: 'qa.simulationReport',
    adapter: meta.adapter,
    policy: meta.policy,
    masterSeed: meta.masterSeed,
    seeds: sorted.map((r) => r.seed),
    workers: meta.workers,
    maxActions: meta.maxActions,
    config: meta.config,
    runs: n,
    outcomes,
    winRate: n > 0 ? round(outcomes.win / n) : 0,
    endingRate: n > 0 ? round(sorted.filter((r) => r.reachedEnding).length / n) : 0,
    lengthActions: lengths,
    adapterGameTimeSeconds: distribution(sorted.map((r) => r.adapterGameTimeSeconds)),
    metrics,
    actionKinds: Object.fromEntries(Object.entries(actionKinds).sort(([a], [b]) => (a < b ? -1 : 1))),
    content,
    outliers,
    records: sorted,
  };
}
