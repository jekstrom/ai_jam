import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { SeededRng } from '../../src/engine/rng.ts';
import type { ComboScalar, ComboValue, GameAdapter, OutcomeStatus, SweepCombo, SweepComboDimension } from './adapter.ts';
import { createPolicy, PolicySpecSchema, type PolicySpec } from './policies.ts';
import { distribution, DistributionSchema, runRng, type Distribution } from './simulate.ts';

const SeedSchema = z.number().int().min(0).max(0xffffffff);

export const SweepSeedsSpecSchema = z.union([
  z.strictObject({
    start: SeedSchema.default(1),
    count: z.number().int().min(1).max(100000).default(1000),
  }),
  z.strictObject({
    list: z.array(SeedSchema).min(1).max(100000),
  }),
]);

export const ComboScalarSchema: z.ZodType<ComboScalar> = z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);

export const ComboValueSchema: z.ZodType<ComboValue> = z.union([
  ComboScalarSchema,
  z.array(ComboScalarSchema),
]);

export const SweepComboDimensionSchema = z.strictObject({
  name: z.string().min(1),
  options: z.array(ComboScalarSchema).min(1),
  pickCount: z.number().int().min(1).max(64).default(1),
});

export const SweepComboSchema = z.record(z.string(), ComboValueSchema);

export const FlagKindSchema = z.enum(['nan', 'infinity', 'hang_step_budget', 'hang_wall_clock', 'throw']);
export type FlagKind = z.infer<typeof FlagKindSchema>;

export const FlaggedRunSchema = z.strictObject({
  seed: z.number().int(),
  masterSeed: z.number().int(),
  combo: SweepComboSchema,
  flags: z.array(FlagKindSchema).min(1),
  step: z.number().int().min(0),
  detail: z.string(),
  policy: PolicySpecSchema,
  config: z.unknown(),
  reproCommand: z.string(),
  reproInput: z.record(z.string(), z.unknown()),
});
export type FlaggedRun = z.infer<typeof FlaggedRunSchema>;

export const LocationStatsSchema = z.strictObject({
  location: z.string(),
  runs: z.number().int().min(0),
  wins: z.number().int().min(0),
  deaths: z.number().int().min(0),
  draws: z.number().int().min(0),
  incomplete: z.number().int().min(0),
  winRate: z.number().min(0).max(1),
  deathRate: z.number().min(0).max(1),
  meanActions: z.number().min(0),
  medianActions: z.number().min(0),
});
export type LocationStats = z.infer<typeof LocationStatsSchema>;

export const ComboStatsSchema = z.strictObject({
  comboKey: z.string(),
  combo: SweepComboSchema,
  runs: z.number().int().min(0),
  wins: z.number().int().min(0),
  deaths: z.number().int().min(0),
  flagged: z.number().int().min(0),
  winRate: z.number().min(0).max(1),
  meanActions: z.number().min(0),
});
export type ComboStats = z.infer<typeof ComboStatsSchema>;

export const TimeToFirstWinSchema = z.strictObject({
  won: z.boolean(),
  firstWinRunIndex: z.number().int().min(1).nullable(),
  firstWinSeed: z.number().int().nullable(),
  firstWinGameTimeSeconds: z.number().nullable(),
  cumulativeGameTimeSecondsToFirstWin: z.number().nullable(),
});
export type TimeToFirstWin = z.infer<typeof TimeToFirstWinSchema>;

export const SweepReportSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('qa.sweepReport'),
  adapter: z.string(),
  policy: PolicySpecSchema,
  masterSeed: z.number().int(),
  workers: z.number().int().min(1),
  stepBudget: z.number().int().min(1),
  maxWallMsPerRun: z.number().int().min(1),
  config: z.unknown(),
  runs: z.number().int().min(0),
  outcomes: z.strictObject({
    win: z.number().int().min(0),
    loss: z.number().int().min(0),
    draw: z.number().int().min(0),
    incomplete: z.number().int().min(0),
  }),
  winRate: z.number().min(0).max(1),
  endingRate: z.number().min(0).max(1),
  flagRate: z.number().min(0).max(1),
  flaggedRunsCount: z.number().int().min(0),
  flagCounts: z.strictObject({
    nan: z.number().int().min(0),
    infinity: z.number().int().min(0),
    hang_step_budget: z.number().int().min(0),
    hang_wall_clock: z.number().int().min(0),
    throw: z.number().int().min(0),
  }),
  lengthActions: DistributionSchema,
  gameTimeSeconds: DistributionSchema,
  timeToFirstWin: TimeToFirstWinSchema,
  byLocation: z.array(LocationStatsSchema),
  byCombo: z.array(ComboStatsSchema),
  flaggedRuns: z.array(FlaggedRunSchema),
});
export type SweepReport = z.infer<typeof SweepReportSchema>;

export const SweepProfileSchema = z.strictObject({
  seeds: SweepSeedsSpecSchema,
  reportPath: z.string().min(1),
  csvPath: z.string().min(1),
  failOnFlags: z.boolean().default(true),
});

export const SweepConfigFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  /** Adapter id or module path. Set to null to skip CI sweep explicitly. */
  adapter: z.string().min(1).nullable(),
  masterSeed: SeedSchema.default(1),
  policy: PolicySpecSchema.default({ kind: 'random' }),
  config: z.record(z.string(), z.unknown()).default({}),
  stepBudget: z.number().int().min(1).max(1000000).default(10000),
  maxWallMsPerRun: z.number().int().min(1).max(60000).default(2000),
  comboPool: z.array(SweepComboDimensionSchema).optional(),
  ci: SweepProfileSchema,
  nightly: SweepProfileSchema,
});
export type SweepConfigFile = z.infer<typeof SweepConfigFileSchema>;

export interface SweepRunResult {
  seed: number;
  combo: SweepCombo;
  status: OutcomeStatus;
  win: boolean;
  reachedEnding: boolean;
  actions: number;
  gameTimeSeconds: number | null;
  location: string;
  flags: FlagKind[];
  flagStep: number;
  flagDetail: string;
}

export interface SweepRunOptions {
  stepBudget: number;
  maxWallMsPerRun: number;
  policy: PolicySpec;
  baseConfig: unknown;
  dimensions: readonly SweepComboDimension[];
  fixedCombo?: SweepCombo;
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

export function canonicalComboKey(combo: SweepCombo): string {
  const sorted = Object.fromEntries(
    Object.entries(combo).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  return JSON.stringify(sorted);
}

/** Resolve combo dimensions from explicit pool, adapter hook, or loaded content entries. */
export function resolveComboDimensions<S, A, C>(
  adapter: GameAdapter<S, A, C>,
  baseConfig: C,
  comboPool: readonly SweepComboDimension[] | undefined,
  entryIds: readonly string[],
): SweepComboDimension[] {
  if (comboPool && comboPool.length > 0) {
    return comboPool.map((d) => ({
      name: d.name,
      options: [...d.options],
      ...(d.pickCount !== undefined ? { pickCount: d.pickCount } : {}),
    }));
  }
  if (adapter.comboDimensions) {
    return adapter.comboDimensions(baseConfig).map((d) => ({
      name: d.name,
      options: [...d.options],
      ...(d.pickCount !== undefined ? { pickCount: d.pickCount } : {}),
    }));
  }
  if (entryIds.length > 0) {
    return [{ name: 'contentEntry', options: [...entryIds].sort(), pickCount: 1 }];
  }
  return [];
}

/** Sample one combo deterministically from (masterSeed, runSeed). */
export function sampleCombo(
  dimensions: readonly SweepComboDimension[],
  masterSeed: number,
  runSeed: number,
  fixedCombo?: SweepCombo,
): SweepCombo {
  if (fixedCombo) {
    return Object.fromEntries(
      Object.entries(fixedCombo)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]),
    );
  }
  const rng: SeededRng = runRng(masterSeed, runSeed, 'combo');
  const combo: SweepCombo = {};
  for (const dim of dimensions) {
    if (dim.options.length === 0) continue;
    const pickCount = dim.pickCount ?? 1;
    if (pickCount <= 1) {
      combo[dim.name] = dim.options[rng.intRange(0, dim.options.length - 1)];
    } else {
      const copy = [...dim.options];
      const count = Math.min(pickCount, copy.length);
      const picked: ComboScalar[] = [];
      for (let i = 0; i < count; i++) {
        const idx = rng.intRange(i, copy.length - 1);
        const tmp = copy[i];
        copy[i] = copy[idx];
        copy[idx] = tmp;
        picked.push(copy[i]);
      }
      combo[dim.name] = picked;
    }
  }
  return combo;
}

const LOCATION_METRIC_KEYS = ['floor', 'room', 'depth', 'stage', 'level'] as const;

export function resolveLocation<S, A, C>(
  adapter: GameAdapter<S, A, C>,
  state: S,
  metrics: Record<string, number>,
): string {
  if (adapter.location) {
    const loc = adapter.location(state);
    if (typeof loc === 'string' && loc.trim().length > 0) return loc.trim();
  }
  for (const key of LOCATION_METRIC_KEYS) {
    const val = metrics[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      return `${key}-${val}`;
    }
  }
  return 'unknown';
}

export function checkNonFinite(
  metrics: Record<string, number>,
  elapsedGameTimeSeconds: number,
): { flags: FlagKind[]; details: string[] } {
  const flags = new Set<FlagKind>();
  const details: string[] = [];
  for (const key of Object.keys(metrics).sort()) {
    const v = metrics[key];
    if (typeof v !== 'number' || Number.isNaN(v)) {
      flags.add('nan');
      details.push(`metric "${key}" is NaN`);
    } else if (!Number.isFinite(v)) {
      flags.add('infinity');
      details.push(`metric "${key}" is ${String(v)}`);
    }
  }
  if (typeof elapsedGameTimeSeconds !== 'number' || Number.isNaN(elapsedGameTimeSeconds)) {
    flags.add('nan');
    details.push('elapsedGameTimeSeconds is NaN');
  } else if (!Number.isFinite(elapsedGameTimeSeconds)) {
    flags.add('infinity');
    details.push(`elapsedGameTimeSeconds is ${String(elapsedGameTimeSeconds)}`);
  }
  return { flags: [...flags], details };
}

export function buildRepro(params: {
  adapterRef: string;
  seed: number;
  masterSeed: number;
  combo: SweepCombo;
  policy: PolicySpec;
  config: unknown;
  stepBudget: number;
  maxWallMsPerRun: number;
}): { reproInput: Record<string, unknown>; reproCommand: string } {
  const reproInput: Record<string, unknown> = {
    adapter: params.adapterRef,
    seeds: { list: [params.seed] },
    masterSeed: params.masterSeed,
    policy: params.policy,
    config: params.config,
    stepBudget: params.stepBudget,
    maxWallMsPerRun: params.maxWallMsPerRun,
    fixedCombo: params.combo,
    dryRun: true,
  };
  const json = JSON.stringify(reproInput);
  const reproCommand = `npm run -s tool -- qa.sweep --input '${json.replace(/'/g, "'\\''")}'`;
  return { reproInput, reproCommand };
}

/** Run one seeded game with combo sampling, step budget, wall-clock guard, and fault detection. */
export function playSweepRun<S, A, C>(
  adapter: GameAdapter<S, A, C>,
  runSeed: number,
  masterSeed: number,
  options: SweepRunOptions,
): SweepRunResult {
  const combo = sampleCombo(options.dimensions, masterSeed, runSeed, options.fixedCombo);
  const startedAt = performance.now();
  let actions = 0;
  let lastLocation = 'unknown';
  let lastGameTime: number | null = null;

  try {
    const baseConfig = adapter.configSchema.parse(options.baseConfig ?? {});
    const runConfig = adapter.applyCombo
      ? adapter.configSchema.parse(adapter.applyCombo(baseConfig, combo))
      : baseConfig;
    const policy = createPolicy<S, A, C>(options.policy, adapter);
    const policyRng = runRng(masterSeed, runSeed, 'policy');
    const adapterRng = runRng(masterSeed, runSeed, 'adapter');

    let state = adapter.init(runSeed, runConfig);

    const inspectState = (): { flags: FlagKind[]; details: string[]; metrics: Record<string, number>; elapsed: number } => {
      const metrics = adapter.metrics(state);
      const elapsed = adapter.elapsedGameTimeSeconds(state);
      if (Number.isFinite(elapsed)) lastGameTime = elapsed;
      lastLocation = resolveLocation(adapter, state, metrics);
      const checked = checkNonFinite(metrics, elapsed);
      return { ...checked, metrics, elapsed };
    };

    const initCheck = inspectState();
    if (initCheck.flags.length > 0) {
      return {
        seed: runSeed,
        combo,
        status: 'incomplete',
        win: false,
        reachedEnding: false,
        actions: 0,
        gameTimeSeconds: Number.isFinite(initCheck.elapsed) ? initCheck.elapsed : null,
        location: lastLocation,
        flags: initCheck.flags,
        flagStep: 0,
        flagDetail: `step 0 (init): ${initCheck.details.join('; ')}`,
      };
    }

    let flagged: { flags: FlagKind[]; step: number; detail: string } | null = null;

    while (!adapter.isTerminal(state)) {
      if (performance.now() - startedAt > options.maxWallMsPerRun) {
        flagged = {
          flags: ['hang_wall_clock'],
          step: actions,
          detail: `exceeded maxWallMsPerRun (${options.maxWallMsPerRun} ms) at step ${actions}`,
        };
        break;
      }
      if (actions >= options.stepBudget) {
        flagged = {
          flags: ['hang_step_budget'],
          step: actions,
          detail: `exceeded stepBudget (${options.stepBudget} steps) without reaching terminal state`,
        };
        break;
      }
      const legal = adapter.legalActions(state);
      const decision = policy.choose(state, legal, policyRng, actions);
      if (decision.action === null) {
        break;
      }
      state = adapter.applyAction(state, decision.action, adapterRng);
      actions++;

      if (performance.now() - startedAt > options.maxWallMsPerRun) {
        flagged = {
          flags: ['hang_wall_clock'],
          step: actions,
          detail: `exceeded maxWallMsPerRun (${options.maxWallMsPerRun} ms) after step ${actions}`,
        };
        break;
      }

      const stepCheck = inspectState();
      if (stepCheck.flags.length > 0) {
        flagged = {
          flags: stepCheck.flags,
          step: actions,
          detail: `step ${actions}: ${stepCheck.details.join('; ')}`,
        };
        break;
      }
    }

    const terminal = adapter.isTerminal(state);
    const outcome = adapter.outcome(state);
    const finalMetrics = adapter.metrics(state);
    const finalElapsed = adapter.elapsedGameTimeSeconds(state);
    lastLocation = resolveLocation(adapter, state, finalMetrics);
    if (Number.isFinite(finalElapsed)) lastGameTime = finalElapsed;

    const finalCheck = checkNonFinite(finalMetrics, finalElapsed);
    if (!flagged && finalCheck.flags.length > 0) {
      flagged = {
        flags: finalCheck.flags,
        step: actions,
        detail: `final state (step ${actions}): ${finalCheck.details.join('; ')}`,
      };
    }

    const status: OutcomeStatus = flagged ? 'incomplete' : terminal ? outcome.status : 'incomplete';
    return {
      seed: runSeed,
      combo,
      status,
      win: status === 'win',
      reachedEnding: !flagged && terminal && outcome.reachedEnding,
      actions,
      gameTimeSeconds: Number.isFinite(finalElapsed) ? finalElapsed : lastGameTime,
      location: lastLocation,
      flags: flagged ? flagged.flags : [],
      flagStep: flagged ? flagged.step : actions,
      flagDetail: flagged ? flagged.detail : '',
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      seed: runSeed,
      combo,
      status: 'incomplete',
      win: false,
      reachedEnding: false,
      actions,
      gameTimeSeconds: lastGameTime,
      location: lastLocation,
      flags: ['throw'],
      flagStep: actions,
      flagDetail: `step ${actions}: threw ${message}`,
    };
  }
}

export function aggregateSweep(
  results: readonly SweepRunResult[],
  meta: {
    adapterId: string;
    adapterRef: string;
    policy: PolicySpec;
    masterSeed: number;
    workers: number;
    stepBudget: number;
    maxWallMsPerRun: number;
    config: unknown;
  },
): SweepReport {
  const sorted = [...results].sort((a, b) => a.seed - b.seed);
  const n = sorted.length;
  const outcomes = { win: 0, loss: 0, draw: 0, incomplete: 0 };
  const flagCounts = { nan: 0, infinity: 0, hang_step_budget: 0, hang_wall_clock: 0, throw: 0 };
  const flaggedRuns: FlaggedRun[] = [];
  let reachedEndingCount = 0;

  let firstWinRunIndex: number | null = null;
  let firstWinSeed: number | null = null;
  let firstWinGameTimeSeconds: number | null = null;
  let cumulativeGameTime = 0;
  let cumulativeGameTimeToFirstWin: number | null = null;

  const locationMap = new Map<string, SweepRunResult[]>();
  const comboMap = new Map<string, { combo: SweepCombo; runs: SweepRunResult[] }>();

  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i];
    outcomes[r.status]++;
    if (r.reachedEnding) reachedEndingCount++;
    if (r.gameTimeSeconds !== null && Number.isFinite(r.gameTimeSeconds)) {
      cumulativeGameTime += r.gameTimeSeconds;
    }
    if (firstWinRunIndex === null && r.win) {
      firstWinRunIndex = i + 1;
      firstWinSeed = r.seed;
      firstWinGameTimeSeconds = r.gameTimeSeconds !== null && Number.isFinite(r.gameTimeSeconds) ? round(r.gameTimeSeconds) : 0;
      cumulativeGameTimeToFirstWin = round(cumulativeGameTime);
    }

    const locList = locationMap.get(r.location) ?? [];
    locList.push(r);
    locationMap.set(r.location, locList);

    const key = canonicalComboKey(r.combo);
    const existing = comboMap.get(key);
    if (existing) existing.runs.push(r);
    else comboMap.set(key, { combo: r.combo, runs: [r] });

    if (r.flags.length > 0) {
      for (const f of r.flags) flagCounts[f]++;
      const { reproInput, reproCommand } = buildRepro({
        adapterRef: meta.adapterRef,
        seed: r.seed,
        masterSeed: meta.masterSeed,
        combo: r.combo,
        policy: meta.policy,
        config: meta.config,
        stepBudget: meta.stepBudget,
        maxWallMsPerRun: meta.maxWallMsPerRun,
      });
      flaggedRuns.push({
        seed: r.seed,
        masterSeed: meta.masterSeed,
        combo: r.combo,
        flags: r.flags,
        step: r.flagStep,
        detail: r.flagDetail,
        policy: meta.policy,
        config: meta.config,
        reproCommand,
        reproInput,
      });
    }
  }

  const lengthActions: Distribution = distribution(sorted.map((r) => r.actions));
  const finiteGameTimes = sorted
    .map((r) => r.gameTimeSeconds)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const gameTimeSeconds: Distribution = distribution(finiteGameTimes);

  const byLocation: LocationStats[] = [...locationMap.keys()]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((location) => {
      const group = locationMap.get(location)!;
      const count = group.length;
      const wins = group.filter((r) => r.status === 'win').length;
      const deaths = group.filter((r) => r.status === 'loss').length;
      const draws = group.filter((r) => r.status === 'draw').length;
      const incomplete = group.filter((r) => r.status === 'incomplete').length;
      const dist = distribution(group.map((r) => r.actions));
      return {
        location,
        runs: count,
        wins,
        deaths,
        draws,
        incomplete,
        winRate: count > 0 ? round(wins / count) : 0,
        deathRate: count > 0 ? round(deaths / count) : 0,
        meanActions: dist.mean,
        medianActions: dist.median,
      };
    });

  const byCombo: ComboStats[] = [...comboMap.keys()]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((comboKey) => {
      const entry = comboMap.get(comboKey)!;
      const count = entry.runs.length;
      const wins = entry.runs.filter((r) => r.status === 'win').length;
      const deaths = entry.runs.filter((r) => r.status === 'loss').length;
      const flagged = entry.runs.filter((r) => r.flags.length > 0).length;
      const dist = distribution(entry.runs.map((r) => r.actions));
      return {
        comboKey,
        combo: entry.combo,
        runs: count,
        wins,
        deaths,
        flagged,
        winRate: count > 0 ? round(wins / count) : 0,
        meanActions: dist.mean,
      };
    });

  return {
    schemaVersion: 1,
    kind: 'qa.sweepReport',
    adapter: meta.adapterId,
    policy: meta.policy,
    masterSeed: meta.masterSeed,
    workers: meta.workers,
    stepBudget: meta.stepBudget,
    maxWallMsPerRun: meta.maxWallMsPerRun,
    config: meta.config,
    runs: n,
    outcomes,
    winRate: n > 0 ? round(outcomes.win / n) : 0,
    endingRate: n > 0 ? round(reachedEndingCount / n) : 0,
    flagRate: n > 0 ? round(flaggedRuns.length / n) : 0,
    flaggedRunsCount: flaggedRuns.length,
    flagCounts,
    lengthActions,
    gameTimeSeconds,
    timeToFirstWin: {
      won: firstWinRunIndex !== null,
      firstWinRunIndex,
      firstWinSeed,
      firstWinGameTimeSeconds,
      cumulativeGameTimeSecondsToFirstWin: cumulativeGameTimeToFirstWin,
    },
    byLocation,
    byCombo,
    flaggedRuns,
  };
}

function csvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  const s = String(value);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

const CSV_HEADER = [
  'section',
  'key',
  'runs',
  'wins',
  'deaths',
  'draws',
  'incomplete',
  'flagged',
  'win_rate',
  'death_rate',
  'min_actions',
  'p10_actions',
  'p25_actions',
  'median_actions',
  'mean_actions',
  'p75_actions',
  'p90_actions',
  'max_actions',
  'first_win_run_index',
  'first_win_seed',
  'first_win_game_time_s',
  'cumulative_game_time_to_first_win_s',
  'seed',
  'combo',
  'flags',
  'step',
  'detail',
] as const;

export function formatSweepCsv(report: SweepReport): string {
  const lines: string[] = [CSV_HEADER.join(',')];
  const overallDeathRate = report.runs > 0 ? round(report.outcomes.loss / report.runs) : 0;

  lines.push(
    [
      'overall',
      'all',
      report.runs,
      report.outcomes.win,
      report.outcomes.loss,
      report.outcomes.draw,
      report.outcomes.incomplete,
      report.flaggedRunsCount,
      report.winRate,
      overallDeathRate,
      report.lengthActions.min,
      report.lengthActions.p10,
      report.lengthActions.p25,
      report.lengthActions.median,
      report.lengthActions.mean,
      report.lengthActions.p75,
      report.lengthActions.p90,
      report.lengthActions.max,
      report.timeToFirstWin.firstWinRunIndex,
      report.timeToFirstWin.firstWinSeed,
      report.timeToFirstWin.firstWinGameTimeSeconds,
      report.timeToFirstWin.cumulativeGameTimeSecondsToFirstWin,
      '',
      '',
      '',
      '',
      '',
    ]
      .map(csvCell)
      .join(','),
  );

  for (const loc of report.byLocation) {
    lines.push(
      [
        'location',
        loc.location,
        loc.runs,
        loc.wins,
        loc.deaths,
        loc.draws,
        loc.incomplete,
        '',
        loc.winRate,
        loc.deathRate,
        '',
        '',
        '',
        loc.medianActions,
        loc.meanActions,
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
      ]
        .map(csvCell)
        .join(','),
    );
  }

  for (const c of report.byCombo) {
    lines.push(
      [
        'combo',
        c.comboKey,
        c.runs,
        c.wins,
        c.deaths,
        '',
        '',
        c.flagged,
        c.winRate,
        c.runs > 0 ? round(c.deaths / c.runs) : 0,
        '',
        '',
        '',
        '',
        c.meanActions,
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        c.comboKey,
        '',
        '',
        '',
      ]
        .map(csvCell)
        .join(','),
    );
  }

  for (const f of report.flaggedRuns) {
    lines.push(
      [
        'flagged',
        `seed:${f.seed}`,
        1,
        0,
        0,
        0,
        1,
        1,
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        f.seed,
        canonicalComboKey(f.combo),
        f.flags.join('|'),
        f.step,
        f.detail,
      ]
        .map(csvCell)
        .join(','),
    );
  }

  return lines.join('\n') + '\n';
}
