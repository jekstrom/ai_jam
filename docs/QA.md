# QA tooling: headless simulation and playtime gate

All QA tools are registered tool packs, so they are available through `npm run tool -- <name> --input '<json>'`
and through the MCP server (`npm run mcp`). They follow `docs/TOOLING.md`: strict Zod input/output schemas,
structured errors, `dryRun` on writes, and deterministic seeded runs. Everything here is generic and is
demonstrated on the neutral `example.counter` adapter and the `example_item_*` fixtures.

## Game adapter contract (`tools/qa/adapter.ts`)

The future game implements `GameAdapter<TState, TAction, TConfig>` in a DOM-free module:

| Member | Purpose |
| --- | --- |
| `id`, `description` | Stable adapter id and summary |
| `configSchema`, `actionSchema` | Strict Zod schemas; config defaults come from parsing `{}` |
| `init(seed, config)` | Start a full run at its beginning |
| `legalActions(state)` | Legal actions in a stable order |
| `applyAction(state, action, rng)` | Return the next state (no mutation); use `rng` for adapter randomness |
| `isTerminal(state)` | Whether the run has stopped |
| `outcome(state)` | `{ status: win\|loss\|draw\|incomplete, reachedEnding, reason? }` |
| `metrics(state)` | Numeric metrics aggregated across runs |
| `elapsedGameTimeSeconds(state)` | Adapter's own in-game time estimate |
| `actionKind?(action)` | Label used for per-action time costs (default: `action.kind`) |
| `contentUsage?(state)` | Per entry `{ offered, picked, used }` counts, for content stats |
| `scoreAction?(state, action)` | Heuristic for the greedy policy |
| `isBeginning?(state)` | Defaults to true for the initial state |
| `comboDimensions?(config)` | Optional item/build dimensions that `qa.sweep` samples per run |
| `applyCombo?(config, combo)` | Optional hook that applies a sampled combo to the run config |
| `location?(state)` | Optional progress label (e.g. floor or room) used by `qa.sweep` to group deaths and runs |

An adapter module exports `createAdapter({ repoRoot, contentDir, entries })` (or a default adapter). Tools refer to it
by module path relative to the repo root, e.g. `src/game/qaAdapter.ts`. The builtin `example.counter`
(`tools/qa/exampleAdapter.ts`) is a neutral counter used by tests and docs; it is not a game design.

## Bot policies (`tools/qa/policies.ts`)

- `{ "kind": "random" }`: uniformly picks a legal action.
- `{ "kind": "greedy", "scorer": "adapter" | "metric:<name>", "epsilon": 0 }`: picks the highest-scoring legal action;
  ties go to the first in legal-action order. `metric:` probes each action without perturbing the run's RNG.
- `{ "kind": "scripted", "actions": [...], "afterScript": "stop" | "random" }`: replays fixed actions; an illegal scripted action stops the run as `incomplete`.

## `qa.simulate`

Runs N seeds in parallel worker threads. Each run's RNG streams derive from `(masterSeed, runSeed)`, so results are
identical regardless of worker count.

```bash
npm run tool -- qa.simulate --input '{"adapter":"example.counter","seeds":{"start":1,"count":200},"masterSeed":1,"policy":{"kind":"random"},"reportPath":"reports/qa/simulate.json"}'
```

Inputs: `adapter`, `seeds` (`{start,count}` or `{list}`), `masterSeed`, `policy`, `config` (adapter config),
`workers`, `maxActions`, `outlierZ` (default 2), `reportPath`, `dryRun`.

Report (`qa.simulationReport`, schemaVersion 1): `winRate`, `endingRate`, outcome counts, `lengthActions` and
`adapterGameTimeSeconds` distributions (min/max/mean/stddev/p10/p25/median/p75/p90), per-metric distributions,
`actionKinds` totals, per-content stats (`runsOffered`, `runsPicked`, `runsUsed`, totals, `pickRate`,
`winRateWhenPicked`, `winRateWhenNotPicked`, `winContribution` = difference of those two win rates; correlation only),
outliers (runs shorter/longer than `outlierZ` standard deviations, and incomplete runs), and every per-seed record.

## `qa.playtime`

Estimates real-time run length as the sum over actions of a per-action time cost, plus fixed overhead, times a multiplier:

```json
{ "defaultActionSeconds": 5, "perActionSeconds": { "pick": 6 }, "fixedOverheadSeconds": 60, "multiplier": 1 }
```

The gate checks the jam requirement of 30+ minutes with a clear beginning and ending:

| Check | Default |
| --- | --- |
| `minMinutes` on the chosen statistic (`median` by default; `min`, `p10`, `p25`, `mean` allowed) | 30 |
| `beginning`: every run started at the beginning | required |
| `ending`: fraction of runs reaching a designed ending | >= 0.9 |
| `completeRunRate`: runs with both beginning and ending | >= 0.9 |

Inputs: `adapter`, simulation options, `timeCosts`, `thresholds`, `simulationReportPath` (evaluate a saved
`qa.simulate` report instead), `reportPath`, `failOnGate`, `dryRun`. If no adapter is given and
`tools/qa/playtime.config.json` has `"adapter": null`, the tool returns `skipped: true`.

CI runs `npm run qa:playtime` (`tools/qa/playtimeGate.ts`), which reads `tools/qa/playtime.config.json` and passes
`failOnGate: true`. It is skipped until the game adapter is named in that file.

## `qa.sweep` (balance sweep)

Runs N seeded headless games across sampled item/build combinations with a per-run step budget and wall-clock guard.
Results are deterministic for the same `masterSeed`, `seeds`, `policy`, `config` and combo pool regardless of worker count.

```bash
npm run -s tool -- qa.sweep --input '{"profile":"ci","dryRun":true}'
npm run qa:sweep:ci      # fast fixed-seed CI sweep (fails on any flag)
npm run qa:sweep         # larger nightly/manual sweep (2000 seeds by default)
```

### Hooking the game adapter (one-line change)

`tools/qa/sweep.config.json` holds the shared sweep defaults and the `ci` and `nightly` profiles. While no game adapter
exists, it runs against the neutral `example.counter` fixture so the CI gate stays active. When the Engine Programmer adds
the game adapter, change one line in `tools/qa/sweep.config.json`:

```json
"adapter": "src/game/qaAdapter.ts"
```

### Optional adapter hooks for sweeps

- `comboDimensions?(config)`: return an array of `{ name, options, pickCount? }` dimensions (for example starting loadout,
  relics or modifiers). If omitted and no `comboPool` is passed in input/config, `qa.sweep` falls back to loaded content entries.
- `applyCombo?(config, combo)`: return the run's config with the sampled `combo` applied.
- `location?(state)`: return a short progress label such as `"floor-2"` or `"room-5"` for grouping deaths and runs. If
  omitted, `qa.sweep` checks numeric metrics named `floor`, `room`, `depth`, `stage` or `level`, and falls back to `"unknown"`.

### Flags and reports

Every run is checked for five failure flags: `nan`, `infinity`, `hang_step_budget`, `hang_wall_clock` (guarded both inside
the loop and by a worker watchdog that terminates stuck runs), and `throw`. Each flagged run records its exact `seed`,
`masterSeed`, `combo`, `policy`, `config`, `step`, `detail`, `reproInput` and a ready-to-paste `reproCommand`.

`qa.sweep` writes JSON (`reportPath`, e.g. `reports/qa/sweep.json`) and RFC 4180 CSV (`csvPath`, e.g. `reports/qa/sweep.csv`)
under gitignored `reports/`: win rate, action-length and game-time distributions, deaths and outcomes by location, combo stats,
time-to-first-win (run index, seed, winning run game time, and cumulative game time), and the flagged-run list. Passing
`failOnFlags: true` returns `VALIDATION_FAILED` if any run is flagged.

CI runs `npm run qa:sweep:ci` on every push to `master`. `.github/workflows/nightly-sweep.yml` runs `npm run qa:sweep` on a
nightly schedule and on manual dispatch, uploading `reports/qa/sweep.json` and `reports/qa/sweep.csv` as an artifact.

## Agent workflow

1. `qa.simulate` with a fixed `masterSeed` and seed range; save `reportPath`.
2. Compare win rates and content `winContribution` between content revisions (same seeds).
3. `qa.playtime` with the agreed time-cost model; inspect failing `checks`.
4. Reproduce an outlier by running `seeds: { list: [<seed>] }` with the same policy.

A committed sample report from the neutral example adapter is at `docs/samples/qa-simulate-example.json`.
