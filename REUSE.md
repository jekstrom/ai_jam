# Reuse disclosure

The jam rules require disclosing substantial reuse of earlier work. The following generic pieces were **adapted from James Ekstrom's earlier prototype** (a browser game prototype built before the jam) and stripped of all game-specific content (no game rules, content, art, or names were carried over):

| Here | Adapted from (earlier prototype) | Changes |
| --- | --- | --- |
| `src/ui/viewport.ts` | `src/ui/viewport.ts` (full-window scaling, fullscreen toggle) | Logical size moved to `src/engine/config.ts`; otherwise the same approach |
| `src/engine/rng.ts` | `src/engine/rng.ts` (Mulberry32 seeded RNG) | Added `hashSeed` |
| `src/engine/stepper.ts` | idea of `src/engine/combatStep.ts` (step-by-step mode) | Rewritten as a game-agnostic pause / step one event / resume controller plus a fixed-timestep helper |
| `src/engine/save.ts` | `src/engine/save.ts` (localStorage save/load with defaults) | Generalized: versioned envelope, injected storage, recursive defaults for missing fields, migrations |
| Build setup | `package.json`, `tsconfig.json`, `vite.config.ts` | Same Vite + TypeScript + Vitest setup |
| Three-tier dice architecture & perf targets (`src/dice/`, `docs/DICE_SPIKE.md`) | Design idea and frame-budget targets from James's pre-jam Pip prototype (Tier 1 Rapier hero dice, Tier 2 SoA heightfield granular sim, Tier 3 baked GPU texture) | Rebuilt from scratch for `ai_jam`; zero code, shaders or prose copied |
| `src/dice/diceRenderer.ts` | Architectural ideas from James Ekstrom's pre-jam Pip dice perf test (`polyhedralPerf.ts` and `TECH_ARCHITECTURE.md`): one instanced draw call per geometry bucket, GPU vertex-shader rotation from quaternion without per-die CPU sin/cos, and the three-tier hero/granular/baked-dune split | Rebuilt from scratch in Three.js (`three/webgpu` and `three/tsl`) with automatic WebGL2 fallback, GPU transform interpolation, dynamic face buckets, and a toggleable GPU particle fluid layer; no code, shaders, or text were copied |

Everything else (test scene, HUD, capture, packaging, validation, trailer, evidence, LLM helper, schema core, generic content/effect engine, CLI/MCP tool registry, docs) was written for this repo.

## Design ideas from PIP — the Sword

James allowed ideas from his unfinished PIP — the Sword project, including his PIP vision doc, to carry over as design ideas for this entry. `docs/CONCEPT.md` describes these ideas in new wording, and we will rebuild them from scratch. The core reuses dice-driven combat with attack and parry trays, Hydra-style die copying, big-number handling, two health bars for the sword and its carrier, parried damage landing on the sword and building Blade Heat, the sword outliving its carrier and lying on the floor until another one picks it up, host veterancy, traits inherited from dead hosts, host willpower and map drives, the four host classes (warrior, thief, ranger and sorceress), positional blade sockets, and the three-act pacing. The stretch list also reuses ideas for suspicion, mutiny and infamy, hijacking monsters, enemy dice, die surgery, jackpots, sensory escalation, endgame builds, blade shapes, endless mode and async features. James's PIP storyboard was also used as idea input for the Act 1 beats, the acid enemy, the dice escalation, the jackpot spill, the monolith die and the trailer beats. Growing dice faces without a cap is also reused as an idea from PIP. `docs/SLICE.md` also uses ideas from James's PIP vision doc and storyboard, written in new words: hosts that carry the sword, separate host HP and sword steel bars, Blade Heat after steel loss, Floor Mode with generated candidate hosts, Ghost Traits and Death Notches, named blade sockets, host levels, shrines and alignment, the storyboard beats for the fall, the map whisper and the acid enemy, and dice that change shape as they gain faces. No PIP code, art, prompts or docs were copied.

## Third-party libraries

| Package | Use | License |
| --- | --- | --- |
| zod | Runtime schema validation and JSON Schema generation | MIT |
| @dimforge/rapier3d-compat | 3D convex-hull rigid-body physics (WASM, lazy-loaded in worker) | Apache-2.0 |
| three | WebGPU and WebGL2 3D rendering, instancing, and TSL shaders | MIT |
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

- The sword's name **Pip** comes from James's pre-jam sword concept, reused as a name and idea only; no text, code or art from that project was copied.
