# Engine handoff files

These are the working files referenced in `docs/ENGINE_HANDOFF.md` that had only been on the team's box.

- `aic-hosts.json` holds draft content entries for the three fixed starting hosts (`host_brannoc`, `host_sella`, `host_vesna`). They haven't been authored or validated yet.
- `diceprof/` holds benchmark and profiling scripts (`bench-hullbudget.mts`, `bench-cutoffs.ts`, `bench-reshape.ts`, `alloc.mjs` and others), Neon prompts and outputs for the hull budget, face generator, collider and tests, and benchmark result tables. Run the benchmarks from a checkout of `wip/hull-budget`, under `flock /workspace/.ai_jam-heavy.lock` on the shared box.

CI logs were left out. Nothing in this folder is wired into the build.
