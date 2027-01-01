# Reuse disclosure

The jam rules require disclosing substantial reuse of earlier work. The following generic pieces were **adapted from James Ekstrom's earlier prototype** (a browser game prototype built before the jam) and stripped of all game-specific content (no game rules, content, art, or names were carried over):

| Here | Adapted from (earlier prototype) | Changes |
| --- | --- | --- |
| `src/ui/viewport.ts` | `src/ui/viewport.ts` (full-window scaling, fullscreen toggle) | Logical size moved to `src/engine/config.ts`; otherwise the same approach |
| `src/engine/rng.ts` | `src/engine/rng.ts` (Mulberry32 seeded RNG) | Added `hashSeed` |
| `src/engine/stepper.ts` | idea of `src/engine/combatStep.ts` (step-by-step mode) | Rewritten as a game-agnostic pause / step one event / resume controller plus a fixed-timestep helper |
| `src/engine/save.ts` | `src/engine/save.ts` (localStorage save/load with defaults) | Generalized: versioned envelope, injected storage, recursive defaults for missing fields, migrations |
| Build setup | `package.json`, `tsconfig.json`, `vite.config.ts` | Same Vite + TypeScript + Vitest setup |

Everything else (test scene, HUD, capture, packaging, validation, trailer, evidence, LLM helper, schema core, generic content/effect engine, CLI/MCP tool registry, docs) was written for this repo.

## Design ideas from PIP — the Sword

James allowed ideas from his unfinished PIP — the Sword project to carry over as design ideas for this entry, rebuilt from scratch. `docs/CONCEPT.md` names the ideas it reuses: dice-driven combat with attack and parry trays, parried damage landing on the sword (rebuilt from scratch), sword sockets and runes, positional rune order, Hydra-style die copying, the sword outliving its carrier (rebuilt from scratch), big-number handling, and the four carrier types (warrior, thief, ranger and sorceress), which are the starting characters and base classes. No PIP code, art, prompts or docs were copied.

## Third-party libraries

| Package | Use | License |
| --- | --- | --- |
| zod | Runtime schema validation and JSON Schema generation | MIT |
| @modelcontextprotocol/sdk | Node-only stdio MCP server (not bundled in browser build) | MIT |
| vite | Dev server and bundler | MIT |
| vitest | Tests | MIT |
| typescript | Type checking | Apache-2.0 |
| playwright-core | Headless screenshots for `npm run evidence` | Apache-2.0 |
| @types/node | Node type definitions | MIT |
| eslint, @eslint/js | Linting | MIT |
| typescript-eslint | TypeScript linting | MIT |
| globals | ESLint global definitions | MIT |

Runtime browser bundle: only this repo's code (and `zod` if content validation is imported at runtime; `@modelcontextprotocol/sdk` and `tools/` are Node-only and excluded from the browser ZIP).
External tools: ffmpeg/ffprobe (LGPL/GPL depending on build) are called as separate command-line programs and are not bundled.
