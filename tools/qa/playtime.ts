import { z } from 'zod';
import { distribution, DistributionSchema, type SimulationReport } from './simulate.ts';

/** Real-time cost model: seconds a human spends per action kind, plus fixed overheads. */
export const TimeCostModelSchema = z.strictObject({
  schemaVersion: z.literal(1).default(1),
  /** Seconds for any action kind not listed in perActionSeconds. */
  defaultActionSeconds: z.number().min(0).finite().default(5),
  perActionSeconds: z.record(z.string().min(1), z.number().min(0).finite()).default({}),
  /** Fixed seconds added once per run (menus, intro, ending screens). */
  fixedOverheadSeconds: z.number().min(0).finite().default(0),
  /** Multiplier applied to the whole estimate (e.g. 1.2 for a slower first-time player). */
  multiplier: z.number().positive().finite().default(1),
});
export type TimeCostModel = z.infer<typeof TimeCostModelSchema>;

export const PlaytimeThresholdsSchema = z.strictObject({
  /** Jam rule: 30+ minutes of play. */
  minMinutes: z.number().min(0).default(30),
  /** Which statistic of the per-run estimates is compared against minMinutes. */
  statistic: z.enum(['min', 'p10', 'p25', 'median', 'mean']).default('median'),
  /** Minimum fraction of runs that started at the beginning and reached an ending. */
  minCompleteRunRate: z.number().min(0).max(1).default(0.9),
  requireBeginning: z.boolean().default(true),
  requireEnding: z.boolean().default(true),
});
export type PlaytimeThresholds = z.infer<typeof PlaytimeThresholdsSchema>;

export const PlaytimeReportSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('qa.playtimeReport'),
  adapter: z.string(),
  runs: z.number().int().min(0),
  timeCosts: TimeCostModelSchema,
  thresholds: PlaytimeThresholdsSchema,
  estimatedSeconds: DistributionSchema,
  estimatedMinutes: DistributionSchema,
  statisticMinutes: z.number(),
  completeRunRate: z.number(),
  beginningRate: z.number(),
  endingRate: z.number(),
  checks: z.array(
    z.strictObject({
      name: z.enum(['minMinutes', 'beginning', 'ending', 'completeRunRate']),
      passed: z.boolean(),
      actual: z.number(),
      required: z.number(),
      detail: z.string(),
    }),
  ),
  passed: z.boolean(),
  perRun: z.array(
    z.strictObject({
      seed: z.number().int(),
      actions: z.number().int().min(0),
      estimatedSeconds: z.number(),
      complete: z.boolean(),
    }),
  ),
});
export type PlaytimeReport = z.infer<typeof PlaytimeReportSchema>;

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

export function estimateRunSeconds(
  actionKinds: Record<string, number>,
  costs: TimeCostModel,
): number {
  let seconds = costs.fixedOverheadSeconds;
  for (const [kind, count] of Object.entries(actionKinds)) {
    seconds += (costs.perActionSeconds[kind] ?? costs.defaultActionSeconds) * count;
  }
  return round(seconds * costs.multiplier);
}

export function evaluatePlaytime(
  sim: SimulationReport,
  costsInput: unknown,
  thresholdsInput: unknown,
): PlaytimeReport {
  const costs = TimeCostModelSchema.parse(costsInput ?? {});
  const thresholds = PlaytimeThresholdsSchema.parse(thresholdsInput ?? {});
  const perRun = sim.records.map((r) => ({
    seed: r.seed,
    actions: r.actions,
    estimatedSeconds: estimateRunSeconds(r.actionKinds, costs),
    complete: r.beganAtStart && r.reachedEnding,
  }));
  const n = perRun.length;
  const estimatedSeconds = distribution(perRun.map((r) => r.estimatedSeconds));
  const estimatedMinutes = distribution(perRun.map((r) => r.estimatedSeconds / 60));
  const statisticMinutes = estimatedMinutes[thresholds.statistic];
  const beginningRate = n > 0 ? round(sim.records.filter((r) => r.beganAtStart).length / n) : 0;
  const endingRate = n > 0 ? round(sim.records.filter((r) => r.reachedEnding).length / n) : 0;
  const completeRunRate = n > 0 ? round(perRun.filter((r) => r.complete).length / n) : 0;

  const checks: PlaytimeReport['checks'] = [
    {
      name: 'minMinutes',
      passed: n > 0 && statisticMinutes >= thresholds.minMinutes,
      actual: statisticMinutes,
      required: thresholds.minMinutes,
      detail: `${thresholds.statistic} estimated run length in minutes`,
    },
  ];
  if (thresholds.requireBeginning) {
    checks.push({
      name: 'beginning',
      passed: n > 0 && beginningRate === 1,
      actual: beginningRate,
      required: 1,
      detail: 'fraction of runs that started at the beginning',
    });
  }
  if (thresholds.requireEnding) {
    checks.push({
      name: 'ending',
      passed: n > 0 && endingRate >= thresholds.minCompleteRunRate,
      actual: endingRate,
      required: thresholds.minCompleteRunRate,
      detail: 'fraction of runs that reached a designed ending',
    });
  }
  checks.push({
    name: 'completeRunRate',
    passed: n > 0 && completeRunRate >= thresholds.minCompleteRunRate,
    actual: completeRunRate,
    required: thresholds.minCompleteRunRate,
    detail: 'fraction of runs with both a beginning and an ending',
  });

  return {
    schemaVersion: 1,
    kind: 'qa.playtimeReport',
    adapter: sim.adapter,
    runs: n,
    timeCosts: costs,
    thresholds,
    estimatedSeconds,
    estimatedMinutes,
    statisticMinutes,
    completeRunRate,
    beginningRate,
    endingRate,
    checks,
    passed: checks.every((c) => c.passed),
    perRun,
  };
}
