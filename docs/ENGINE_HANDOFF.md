# Engine handoff

James is taking over the fight loop with his own agents on Jan 1, 2027. This document records where the engine work stands, including work that exists only in local branches.

## Shared context

- **Target:** James wants a playable loop on master by 6 PM PT on Jan 1. The player picks a host, then fights one enemy with real dice in the Attack and Parry trays, and can see HP, steel and Blade Heat. The fight ends on a win or shatter screen, and the player can restart. Fast iterations follow after that. James's agents now own this loop.
- **Local branches:** The three WIP branches below exist only in clones on the shared box, which James's agents use too. None has passed the full gate. Build, package, fuzz and e2e were not run because of the queue for the heavy-job lock; the only exception is fuzz on the content branch (item 1), which passed. To land each branch, rebase it onto master, run the full gate with the heavy steps under the lock, push, and check CI. Never force-push.
- **Process:** James wants Gemini 4 Neon (`gemini-4-neon`, through the toolchain's `llm.generate`) to write new modules. The engineer writes the spec, then reviews the result, adds property tests and wires it in. Every generation is logged in `docs/AI_LOG.md`. Don't put anything from `/workspace/pip-reference` into prompts or the repo.

### Full gate

```bash
npm run lint && npm run lint:toolchain && npm run typecheck && npm run test && npm run test:fuzz && npm run schemas:check && npm run content:validate && npm run build && npm run package && npm run test:e2e
```

Run the heavy steps (property tests, fuzz, build, package, e2e and benchmarks) under `flock /workspace/.ai_jam-heavy.lock <cmd>`, for example `flock /workspace/.ai_jam-heavy.lock npm run build`. The whole team shares this lock because the box has 14 GB of RAM.

| Item | Status | Location |
| --- | --- | --- |
| 1. ENG-01/01b content fields | Done locally, not on master | `wip/content-schemas` in `/workspace/repos/ai_jam-content` |
| 2. ENG-02 streams and ENG-04 resolver | Done locally, not on master | `wip/fight-core` in `/workspace/repos/ai_jam-core` |
| 3. ENG-05 loop wiring | Not started | None |
| 4. ENG-03 `host.generate` | Deferred | None |
| 5. d12/d20 hull budget | Done locally, not on master | `wip/hull-budget` in `/workspace/repos/ai_jam-spike` |
| 6. Neon regeneration of spike modules | On hold, not started | Ten modules on master |

## First-fight numbers

The Systems Designer locked these numbers for today's build. They override section 3 of [SLICE.md](SLICE.md) wherever they differ, and a goblin replaces the Barrow Thrall.

### Pip at the start

- Pip has 3 Memory Dice (`die_memory_d6`), each with 6 faces. Seeded core math rolls each die from 1 to its face count.
- Steel is 40 out of 40. If steel reaches 0, Pip shatters and the run ends.
- Blade Heat is 0, and the edge socket is empty.

### Turn order

1. All dice roll, and the goblin shows its intent.
2. The player gets one reroll step for up to 2 dice. The Thief can reroll up to 3.
3. The player splits the dice between the Attack and Parry trays.
4. Attack damage is `floor((sum of attack dice + bonuses) × (1 + 0.10 × heat))`. Heat then resets to 0, even if the Attack tray is empty.
5. If the goblin is alive, it strikes. The parry absorbs `absorbed = min(parry total, intent)`. Steel loses the absorbed amount, adjusted by the host's parry style and never below 0. The host loses `overflow = intent − absorbed` HP. A full parry (parry total ≥ intent, and intent > 0) adds 1 Memory Die.
6. Heat becomes the amount of steel actually lost this turn.

A kill adds 1 Memory Die. New dice join the pool on the next turn. If Pip shatters on the same turn the host dies, the shatter takes precedence. If the host's HP reaches 0, a stub screen says "the host fell, Pip remains" and offers a restart.

### Fixed hosts

Today's build uses three fixed hosts. The host generator (ENG-03) is deferred. No class passives apply today; they'll become Ghost Traits later. That includes the Warrior's +2 steel after a win, which is neither applied nor shown.

| Host | HP | Ego | Drive | Parry style | Tray bonus |
| --- | --- | --- | --- | --- | --- |
| Warrior "Brannoc the Grim" | 12 | 3 | 2 | Brace: no change | +1 to each attack die |
| Thief "Sella Ashfinger" | 9 | 5 | 4 | Slip: on a full parry, steel loses `floor(absorbed/2)`; on a partial parry, it loses the full amount | Rerolls up to 3 dice |
| Sorceress "Vesna Nightcant" | 8 | 4 | 3 | Ward: steel loses 1 less, minimum 0 | +2 flat attack damage, added once before the heat multiplier |

Optionally, each host gets one boon chosen by seed: Hardy (+3 HP), Steady Hand (+1 to each parry die, which counts toward the full-parry check) or Blooded (+1 to each attack die).

### Grave Goblin

The Grave Goblin (`enemy_grave_goblin`) has 45 HP, and all its blows hit the host. It repeats this three-turn cycle:

| Turn in cycle | Move | Damage | Telegraph |
| --- | --- | --- | --- |
| 1 | Stab | 4 | Twirl |
| 2 | Feint | 3 | Crouch, with the warning "LUNGE NEXT" |
| 3 | Lunge | 8 | Leap |

The Systems Designer will author this entry through the content tools once the enemy-intent field is on master. That field is not on master yet (see item 1). If fights feel short, raise the goblin's HP to 50 before changing anything else.

### Designer's simulation

A player who parries sensibly wins 100% of the time in about 4 turns. A player who always attacks loses the host 34% of the time as the Warrior, 95% as the Thief and 59% as the Sorceress.

## Item 1: ENG-01/01b content fields

- **Status:** Done locally, not on master.
- **Location:** Unpushed branch `wip/content-schemas` at `9a7b0ac4d455c530e120649e896c19501e533d7b` in `/workspace/repos/ai_jam-content`. It has two commits on top of `a904999`: `6f1659d` (slice fields and content migration) and `9a7b0ac` (reject fractional face counts). The local `master` in that clone also points at `9a7b0ac`, so don't push it until the gate passes.
- **Files:** `src/content/sliceSchemas.ts`, `src/content/schemas.ts`, `src/content/text.ts`, `src/content/validator.ts` and `src/content/index.ts`; 24 entries under `content/entries/`, changed through `content.upsert`; the exported JSON in `schemas/`; `tests/sliceContent.props.test.ts` and `tests/diceNFace.props.test.ts`; `tools/core/builtinTools.ts`, `tools/contentops/table.ts` and `tools/contentops/tools.ts`; and the docs `docs/AI_LOG.md`, `docs/CONTENT_OPS.md`, `docs/SYSTEMS.md`, `docs/SLICE.md` and `docs/DICE_SPIKE.md`.
- **Dependencies:** None to land it. It gives the Systems Designer the field needed for the goblin, and it lets the loop load hosts and the goblin from content.
- **Authorship:** Neon wrote `src/content/sliceSchemas.ts`. It was then edited to add `name`, `amount`, `telegraph` and `warning`, plus `target`. The rest was written by hand, and all of it is logged.

**Done:** Lint, lint:toolchain, typecheck, all property tests, fuzz, schemas:check and content:validate passed.

**Left:** Build, package, e2e and the full gate before pushing. The rune socket field and rune migration aren't implemented. Runes, rewards, rooms, shrine, names and looks still have placeholders. The three fixed hosts were not authored; drafts for `host_brannoc`, `host_sella` and `host_vesna` are in `/workspace/ai-jam-team/engine-handoff/aic-hosts.json`. The goblin was not authored either, because the Systems Designer will add it.

### API and spec

All of these are re-exported from `src/content/index.ts`.

- **`enemy`:** `EnemySchema`/`Enemy` = `{ hp, target: 'host'|'steel', intents, roomVariants? }`. The `intents` list repeats, starting on turn 1. Each intent is `EnemyIntent` = `{ name, amount, telegraph?, warning? }`. Each `roomVariants` entry is `{ room, hp, intents }`. `getEnemyFight(enemy, roomId?)` returns the fight for a room. The module also exports `EnemyTargetSchema`, `EnemyFightSchema` and `EnemyRoomVariantSchema`.
- **`hostClass`:** `HostClassSchema`/`HostClass` = `{ class, hp, ego, mapDrive, startLevel, startXp, parryStyle, trayBonus, passive }`. The last three fields are content ids. `HostClassIdSchema` is also exported.
- **`hostPart`:** `HostPartSchema`/`HostPart` is a union of trait (boon or flaw), parry (brace, slip, deflect or ward), tray_bonus and class_passive. Each has a `HostModifier`.
- **`faces`:** A BigNum `{mantissa, exp10}` holding a whole number of at least 1, with no upper limit. Exports: `DieFacesBigNumSchema`, `DieFacesSchema` (keeps numeric input as a number and is used by `dice.reshape`), `StoredDieFacesSchema`, `DieContentSchema` (type `DieContentEntry`), `migrateDieContent` and `DEFAULT_DIE_FACES`.

**Migration:** Entries tagged `die`, or parsed with `DieContentSchema`, get `faces`. An existing value becomes a BigNum. If there isn't one, the migration takes it from the legacy `stats.faces` and then removes that stat, or defaults to 6. Legacy `face_1..face_N` stats are removed only if they list exactly 1 through N. Conflicting values fail validation. `schemaVersion` stays 1.

**Acceptance:** `schemas:check` and `content:validate` pass, existing entries still validate, fractional face counts are rejected, `faces` accepts values past 1e100, and entries without `faces` read as 6.

### Gotchas

- The thrall's base `enemy` is room 1. Rooms 2–5 are in `roomVariants`.
- Host classes keep their old `refs`.
- Enemy HP and damage are plain integers. Only faces are BigNum.
- `DieContentSchema.parse()` returns a type with an optional `faces`, but it always fills that field. `migrateDieContent()` returns the type where `faces` is required.
- The branch adds columns to the CSV export. The old export kept only 3 array items and would have dropped some of the thrall's rooms.

## Item 2: ENG-02 streams and ENG-04 resolver

- **Status:** Done locally, not on master.
- **Location:** Unpushed branch `wip/fight-core` at `145c965b30b1dd81e5a3b5a3dafb71693f7974a4` in `/workspace/repos/ai_jam-core`, based on `a904999`.
- **Files:** `src/game/core/runStreams.ts`, `src/game/core/fightContentAdapter.ts`, `src/game/core/fightResolver.ts`, `src/game/core/index.ts` (re-exports), `tests/fightCore.props.test.ts` (9 fast-check properties, all passing) and `docs/AI_LOG.md` (3 Neon rows). The branch did not change `bigNum.ts`, `diceRoll.ts`, `diceFlow.ts`, `fixedStep.ts`, `src/dice/**` or `src/content/**`.
- **Dependencies:** It uses the existing core on master. Switching the adapter to the new content fields depends on item 1.
- **Authorship:** Neon wrote all three modules. `runStreams.ts` and `fightContentAdapter.ts` were used as generated. `fightResolver.ts` was edited to work around the BigNum drift described below.

**Done:** Lint, typecheck, schemas:check, content:validate and `npx vitest run tests/fightCore.props.test.ts` passed.

**Left:** Run build, package, fuzz and e2e as part of the full gate, then push. After item 1 lands, switch the adapter to the new content fields.

### API

**`runStreams.ts` (ENG-02):**

- `RUN_STREAM_NAMES` (`['dice','offers','hosts','rooms']`), `RunStreamNameSchema`/`RunStreamName`, `RunSeedSchema`/`RunSeed`, `RunStreamsStateSchema`/`RunStreamsState`, `RunStreams`.
- `normalizeRunSeedKey(seed)`, `deriveStreamSeed(seed, stream)`, `createRunStreams(seed)`, `snapshotRunStreams(streams)`, `restoreRunStreams(state)`, `forkRunStream(streams, stream, salt)`.

**`fightContentAdapter.ts`:** This is the only file in the fight core that reads content, and it holds the locked defaults.

- Types: `ParryStyleId` (`'parry_brace'|'parry_slip'|'parry_ward'`), `TrayBonusId`, `HostTraitId` (`'trait_hardy'|'trait_steady_hand'|'trait_blooded'`), `HostClassId` (`'warrior'|'thief'|'sorceress'`), `EnemyIntent` (`{name, amount, telegraph, warning}`), `FightHostConfig`, `FightEnemyConfig`, `ContentEntryLike`.
- Constants: `DEFAULT_STARTING_DICE_COUNT` = 3, `DEFAULT_STARTING_DIE_FACES` = 6, `DEFAULT_STARTING_STEEL` = 40, `FIXED_HOSTS`, `DEFAULT_GRAVE_GOBLIN`, `DEFAULT_BARROW_THRALL_ROOM_1`.
- Functions: `getFixedHostByClass(classId, entriesById?)`, `listFixedHosts(entriesById?)`, `getGraveGoblinConfig(entriesById?)`, `getStartingDieFaces(entriesById?)`, `getEnemyIntentForTurn(enemy, turn)`.
- The adapter currently reads stats by name. After item 1 lands, change this one file to read the new `enemy` and `hostClass` fields.

**`fightResolver.ts` (ENG-04):**

- `STATISTICAL_POOL_THRESHOLD` = 256. Above this many dice, the resolver uses a statistical bulk pool that takes O(1) time.
- `DieTray`, `FightPhase`, `FightOutcome` (`'ongoing'|'victory'|'shattered'|'host_fell'`), `FightDie`, `BulkDicePool`, `FightState` and `TurnResolution`, each with a Zod schema, plus `DieRollOverride`.
- `getTotalPoolCount(state)`, `createFightState(options)`, `rollFightTurn(state, diceRng, options?)`, `rerollFightDice(state, dieIndices, diceRng, options?)`, `setDieTray(state, dieIndex, tray)`, `setFightTrays(state, parryIndices, bulkParryFraction?)`, `confirmFightTurn(state)`.
- Rolls use `rollUniform(streams.dice, die.faces)`, so they work with BigNum face counts.

### Checks

The seeded replay property `fight.section39WorkedExampleReplay` reproduces SLICE.md section 3.9 (seed 7, warrior against the Barrow Thrall in room 1) exactly:

- Turn 1 deals 18 damage, leaving the Thrall at 18, the host at 8, steel at 40 and heat at 0.
- Turn 2 deals 8 damage, leaving the Thrall at 10, the host at 6, steel at 36 and heat at 4.
- Turn 3 deals 15 damage and wins. Pip ends with 4 dice and 36 steel, and the host has 6 HP.

The goblin properties also pass: `fight.contentAdapter`, `fight.invariantsAndDeterminism` and `fight.graveGoblinSanity`. They check the intent cycle, that no passives apply, that a shatter wins over a host death on the same turn, and that bulk pools past 1e100 work in O(1) time. They also check pacing loosely: a Warrior who parries sensibly wins at least 70% of fights in 2–8 turns, and a Sorceress who always attacks loses hosts.

### Gotchas

1. `subBigNum(fromNumber(12), fromNumber(4))` returns 7.999999999999999, off by one unit in the last place, which would floor to 7. The resolver works around this with exact integer helpers below 1e14: `intAddBigNum`, `intSubNonNegBigNum`, `applyBladeHeatDamage` and `intHalfFloorBigNum`. `bigNum.ts` itself may deserve a fix later.
2. The rolls in SLICE.md 3.9 come from raw `new SeededRng(7).intRange(1,6)`, not from the streams or from `rollUniform`, which calls `nextFloat` twice. Live play uses the streams. The replay test passes a `rollDie` override.
3. The Sorceress's +2 applies only when at least one die is in the Attack tray. An empty Attack tray still spends the heat.
4. `check()` in `tests/support/params.ts` is async, so always await it.

## Item 3: ENG-05 loop wiring

- **Status:** Not started.
- **Location:** No code yet.
- **Planned files:** `src/devloop/operations.ts`, `src/dev/bridgeClient.ts`, `src/devloop/runtime.ts` and `tools/devbridge/toolPack.ts` for the dev bridge and MCP operations, with `WRITE_OPS` and `dryRunWrite` entries. A placeholder screen would go in `src/ui/`.
- **Done:** Only the plan below.
- **Dependencies:** Item 2. It also needs item 1 to load the hosts and the goblin from content.

### Planned spec

Create a slice `StateMachine` with the states `host_pick → fight → win | shatter | host_fell → restart`. Put it inside `SceneFlow` and drive it with the fixed stepper. Follow the first-fight numbers above.

Planned operations, none of which exist yet:

| Operation | Behavior |
| --- | --- |
| `fight.state` | Returns a read-only snapshot of `FightState`. |
| `fight.roll` | Rolls the dice for the turn. |
| `fight.reroll` | Takes die indices, up to `rerollLimit`. |
| `fight.setTray` | Assigns die indices to `'attack'` or `'parry'`. |
| `fight.confirm` | Returns `{state, resolution}`. |
| `slice.pickHost` | Picks `'warrior'`, `'thief'` or `'sorceress'`. |
| `slice.restart` | Restarts with seed+1 or with an explicit seed. |

Intents should give the Frontend the name, amount and telegraph id. If the Frontend's screens aren't ready, add a minimal placeholder DOM screen in `src/ui/`.

**Acceptance:** A Playwright e2e test plays one full fight to a win or a shatter and then restarts. Add the bridge and MCP operations and push in small steps that pass the gate.

## Item 4: ENG-03 host.generate

- **Status:** Deferred.
- **Location:** No code yet.
- **Files:** None yet. The tool would read the content tables.
- **Done:** Nothing. Today's build uses the three fixed hosts instead.
- **Left:** Build the seeded generator later.
- **Spec and acceptance:** See [SLICE.md](SLICE.md) section 8.1. Generation is seeded, the same seed and index give the same host, the three candidates have different names, and the generator reads only content tables.
- **Dependencies:** ENG-01 and ENG-02 (the content fields and the seeded streams).
- **API:** Planned as the `host.generate` CLI and MCP tool. It returns a host's class, traits, name, look, HP, Ego, map drive, parry style, tray bonus and class passive.

## Item 5: d12/d20 hull budget

- **Status:** Done locally, not on master.
- **Location:** Unpushed branch `wip/hull-budget` at `318492e28446fd6c2a1eb2c718f42c6756b77a1b` in `/workspace/repos/ai_jam-spike`. It's based on `6dcbc47`, which is behind master, so it needs a rebase.
- **Files:** `src/dice/hullBudget.ts` (new), `tests/diceHullBudget.props.test.ts` (new), `src/dice/physicsCore.ts`, `src/dice/colliderPolicy.ts`, `src/dice/physicsClient.ts`, `src/dice/physicsWorker.ts`, `src/dice/handoff.ts`, `src/dice/benchHarness.ts`, `src/devloop/operations.ts`, `src/dev/bridgeClient.ts`, `docs/DICE_SPIKE.md` and `docs/AI_LOG.md`.
- **Dependencies:** It's independent of today's fight loop. Both this branch and item 3 use `src/devloop/operations.ts` and `src/dev/bridgeClient.ts`, so check for conflicts when combining them.
- **Authorship:** Neon wrote `hullBudget.ts`. It was edited to replace a hot-path `RangeError` built from a template string with `return 0`, and to change the default budget from 200 to 1000.

**Done:** The TypeScript check and the 3 new property tests passed.

**Left:** Rebase and run lint, the full tests, fuzz, build, package and e2e. Confirm the live `hullBodiesActive` value, which hasn't been checked outside the property test.

### Spec

James chose real hull colliders for the first N dice in each throw, preferring dice nearest the camera or landing in the trays. The rest roll as balls.

`DEFAULT_HULL_BUDGET = 1000`. Face buckets from 12 to 100 use a 12-vertex icosahedron as a stand-in (`BUDGETED_HULL_STANDIN_FACES = 20`, `getBudgetedHullSpec()`). Buckets 9–11 already use a 6-vertex stand-in. Above 100 faces the die is a sphere, so it stays a ball.

The auto-tuner lowers the budget when p95 is above 14 ms. After 120 ticks under 10 ms, it raises the budget, up to the default. A die keeps its slot unless a challenger is closer than 0.85 times its distance. Swapping a die to a hull writes no reshape event. `HullBudgetTuner` is part of `DicePhysicsEngine` because `src/game/core` can't import `src/dice`.

### API

- Stats: `hullBudget`, `hullBodiesActive`, `hullBudgetForced`.
- Bridge operation: `dice.hullBudget` takes `{budget? (null resumes auto), focus? [x,y,z]}` and returns `{active, hullBudget, hullBodiesActive, hullBudgetForced}`.
- Also available through `DicePhysicsClient.hullBudget` and `window.__diceBench.hullBudget`.
- Engine: `setHullFocusPoint`, `forceHullBudget`, `getHullBudget`, `getHullBodiesActive`.
- Worker message kind: `hullBudget`.

### Measurements and acceptance

Measured with 2,000 d20s, spawned as 5 bursts of 400 with a throttle of 80. Each row shows step p95 in milliseconds for three repeats.

| Hull budget | Repeat 1 | Repeat 2 | Repeat 3 |
| --- | --- | --- | --- |
| 0 | 9.03 | 10.20 | 8.00 |
| 400 | 8.58 | 8.53 | 8.86 |
| 600 | 11.06 | 11.71 | 9.37 |
| 800 | 11.79 | 11.83 | 10.59 |
| 900 | 14.00 | 12.56 | 11.19 |
| 1000 | 14.47 | 15.63 | 13.08 |
| 1200 | 17.12 | 14.24 | 13.73 |
| 1400 | 23.96 | 15.79 | 17.26 |
| 1600 | 22.43 | 15.57 | 16.88 |
| 2000 | 19.82 | 20.92 | 19.93 |

The time for 95% of the dice to settle was about 2.57 s with no hulls, 2.62 s at 1000 and 2.53 s at 1200. The budget of 1000 was the largest tested where all three repeats stayed at or under 16.7 ms.

The benchmark scripts are copied to `/workspace/ai-jam-team/engine-handoff/diceprof/`, including `bench-hullbudget.mts`, `bench-cutoffs.ts`, `bench-reshape.ts` and `alloc.mjs`. Run them from the spike clone:

```bash
cd /workspace/repos/ai_jam-spike
flock /workspace/.ai_jam-heavy.lock npx tsx /workspace/ai-jam-team/engine-handoff/diceprof/bench-hullbudget.mts budget 0,1000,1200 standin12
```

The benchmark labels its shape column "exact" even when it runs stand-in shapes.

## Item 6: Neon regeneration of the 10 hand-written spike modules

- **Status:** On hold until the loop is playable. Not started.
- **Location and files:** On master: `src/game/core/bigNum.ts`, `diceRoll.ts`, `diceFlow.ts` and `fixedStep.ts` in the same folder, and in `src/dice/`: `polyhedra.ts`, `physicsCore.ts`, `physicsWorker.ts`, `physicsClient.ts`, `benchHarness.ts` and `frameDriver.ts`.
- **Done:** Nothing.
- **Left:** James wants `gemini-4-neon` to regenerate all ten, one module at a time.
- **Spec and acceptance:** Write a spec for each module from its current behavior and interface, and have Neon generate it. Swap a module in only if the property tests, the zero-GC lint and allocation tests, the cross-rate determinism test and the e2e tests all pass, and `bench:dice` stays within 10% of the current numbers (2,000 dice, p95 ≤ 16.7 ms). Keep the old version as a fallback, and keep the public API the same. Log each generation in `docs/AI_LOG.md`.
- **Dependencies:** A playable loop. Four of these modules (`physicsCore.ts`, `physicsWorker.ts`, `physicsClient.ts` and `benchHarness.ts`) also change in item 5, so include that branch's changes if it lands first.
- **API:** The existing public API of each module, unchanged.

## Gotchas for the fight-loop team

- James renamed the sword from "Oath" to **Pip**. Use "Pip" in every player-facing string, including the host-death screen, which should say "the host fell, Pip remains". Older docs and code may still show the previous name; replace it so no player-facing "Oath" text goes in. Leave code identifiers unchanged when updating those strings.

## Known issues

- QA found that Tier 2 bursts of 2,400 dice take 276–945 frames to settle. Nobody has diagnosed it yet. If the cause is in the physics, the engine programmer will look at it after 6 PM.
- `/workspace/repos/ai_jam` holds uncommitted Frontend work (the UI kit and the combat adapter in `src/game/combat/*`), so don't reset that clone.
- `bigNum.ts` can drift by a tiny amount during subtraction, as described in item 2.
- **Unowned, for the fight-loop team:** QA found that `floorBigNum` in `src/game/core/bigNum.ts` (around line 329, in the function starting at line 323) isn't exact for whole numbers. It scales the mantissa by 10^exp10 using doubles and then floors. As a result, `floorBigNum(fromNumber(n))` is wrong for 127 of the integers from 1 to 1000: 113 gives 112, and 201 gives 200. In play, `resolveFacesBigNum(113)` returns 112, so growing a die by 1 face gets stuck at 112, and `rollDicePool` can drop a die. This doesn't affect the 6 PM slice because face counts stay under 100. QA suggests keeping values below 2^53 as exact integers, or rounding to the nearest integer within a relative epsilon before flooring. QA is holding back the exact-integer property tests until this is fixed. It's the same kind of floating-point error as the 1-ULP drift in item 2.

## How to run tests and benchmarks

- Dice benchmark: `flock /workspace/.ai_jam-heavy.lock npm run bench:dice`, or open the game with `?spike=dicebench`.
- Dice tests on master: `npx vitest run tests/diceNFace.props.test.ts tests/diceRuntime.props.test.ts tests/diceCapAndSync.props.test.ts`.
- Content tests on `wip/content-schemas`: `npx vitest run tests/sliceContent.props.test.ts tests/diceNFace.props.test.ts`.
- Fight tests on `wip/fight-core`: `npx vitest run tests/fightCore.props.test.ts`.
- Hull budget tests on `wip/hull-budget`: `npx vitest run tests/diceHullBudget.props.test.ts`.
