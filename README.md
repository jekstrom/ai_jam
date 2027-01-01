# AI Game Jam starter (generic tooling)

Genre-neutral starter and tooling prepared **before** Asmongold's AI Game Jam 2027 (https://joinaigamejam.com/).
There is no game here: the only scene is a neutral test scene (a bouncing square with an FPS counter) that exercises the tooling.

**Game-specific work begins only after Jan 1, 2027 00:00 Central (Dec 31, 2026 10:00 PM Pacific).**
Until then this repo holds only general-purpose tooling. The git history is the primary evidence of when work happened; `docs/DEVLOG.md` and `evidence/` are supporting, dated records. See `docs/JAM.md` for the rules summary and `docs/TOOLING.md` for the formal tool/schema contract.

Code adapted from an earlier prototype is disclosed in [REUSE.md](REUSE.md).

## Setup

Requires Node 22.18+ (Node 24 recommended; tooling runs TypeScript directly), npm, and ffmpeg/ffprobe for trailer conversion.

```bash
npm install
npm run dev        # http://localhost:5173
```

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server (capture hotkey F9 is available here only) |
| `npm run build` | Type-check (`src`, `tools`, `tools/llm`) and build to `dist/` with relative asset paths |
| `npm run lint` | ESLint (flat config) |
| `npm test` | Property-based Vitest suite (fast-check, fixed seed, offline, no secrets needed) |
| `npm run test:fuzz` | Registry fuzzer plus CLI/MCP fuzz (fixed seed; override with `FUZZ_SEED` / `FUZZ_RUNS`) |
| `npm run lint:toolchain` | ESLint with type-aware rules for toolchain code |
| `npm run typecheck` | Type-check `src`, `tools`, and `tools/llm` |
| `npm run content:validate` | Validate `content/` against Zod schemas, IDs, references, reachability, assets, and text templates |
| `npm run schemas:export` | Emit JSON Schema files from Zod into `schemas/*.schema.json` |
| `npm run schemas:check` | Fail if committed `schemas/*.schema.json` drift from Zod definitions |
| `npm run tool -- <name> --input '<json>'` | Invoke any registered tool headlessly via CLI (JSON in / JSON out) |
| `npm run mcp` | Start the stdio MCP server exposing all registered tools |
| `npm run package` | Build, write `dist-zip/<name>-<version>.zip` (index.html at root), validate it, print SHA-256 |
| `npm run release:status` / `npm run release:push` | Check itch.io release status; build and validate a release (dry run unless `dryRun` is false). See `docs/RELEASE.md` |
| `npm run validate-zip -- <file.zip>` | Validate any ZIP against the itch.io upload rules |
| `npm run trailer -- convert <in.webm> [out.mp4]` | Convert a capture to 1920x1080 MP4 |
| `npm run trailer -- duration <file...>` | Print clip durations |
| `npm run trailer -- check --gameplay <clip...> [--other <clip...>]` | Check >= 60 s total and >= 30 s unedited gameplay |
| `npm run evidence -- "what changed"` | Screenshot into `evidence/YYYY-MM-DD/` and append to `docs/DEVLOG.md` |
| `npm run llm -- --role heavy --prompt "..."` | Send a heavy-job prompt to Gemini (default) or OpenAI with `--provider openai` |
| `npm run llm -- --list-models` | List Gemini model IDs that support generateContent |
| `npm run bridge -- list` / `call <op> [json]` | Dev bridge CLI: drive the running dev game (see `docs/DEVLOOP.md`) |
| `npm run preview:serve` | Build and serve the release build on all interfaces (phone/tailnet preview) |
| `npm run test:e2e` | Dev-loop end-to-end test (dev server + headless Chrome). In CI it runs only from the manual E2E workflow (`.github/workflows/e2e.yml`) |

## Connecting an AI Agent via MCP

`.mcp.json` at the repository root defines the stdio MCP server:

```json
{
  "mcpServers": {
    "ai-jam-tooling": {
      "command": "node",
      "args": ["tools/mcp/server.ts"],
      "cwd": "."
    }
  }
}
```

Any MCP client (Cursor, Claude Desktop, custom agent harness) can launch `node tools/mcp/server.ts` with `cwd` set to the repo root. Every registered tool is exposed with its generated JSON Schema.

### Worked Example: Adding a Content Entry via MCP

1. **Inspect available tools** by calling `tool.list` (or MCP `tools/list`).
2. **Dry-run the write** with `content.upsert` (`dryRun: true`) to verify schema compliance and see the canonical formatted output without touching disk:

```json
{
  "recordType": "entry",
  "dryRun": true,
  "record": {
    "schemaVersion": 1,
    "id": "example_item_c",
    "kind": "item",
    "name": "Example Item C",
    "tags": ["example"],
    "cost": 1,
    "assetId": "example_placeholder_icon",
    "stats": { "power": 1 },
    "effects": [
      {
        "id": "example_effect_c",
        "trigger": { "kind": "on_hit" },
        "conditions": [],
        "actions": [{ "kind": "deal_damage", "amount": 2, "target": "target" }]
      }
    ],
    "refs": []
  }
}
```

3. **Commit the entry** by calling `content.upsert` again with `"dryRun": false`, then add `example_item_c` to a weighted table via `content.upsert` (`"recordType": "table"`).
4. **Verify rules text & integrity** by calling `content.renderText` (`{"entryId": "example_item_c"}` -> `"On hit: deal 2 damage to target."`) and `content.validate` (`{}` -> `"valid": true`).

The exact same calls work from the CLI:
```bash
npm run tool -- content.renderText --input '{"entryId":"example_item_a"}'
npm run tool -- table.sample --input '{"tableId":"example_table_a","seed":42,"budget":3}'
```

## Controls (test scene)

- **P** pause/resume, **.** step one simulation event
- **S** save, **L** load, **R** reset
- **F** fullscreen, **H** hide HUD/debug overlays (clean shot)
- **F9** start/stop canvas recording (dev builds only)

## Layout

- `src/engine/` DOM-free logic: seeded RNG, stepper, versioned save/load, test scene
- `src/content/` DOM-free schema core, branded IDs, migrations, extensible effect blocks, deterministic resolver, weighted tables, validator
- `src/ui/` viewport scaling + fullscreen, DOM HUD layer
- `src/dev/capture.ts` dev-only MediaRecorder capture
- `content/` neutral fixture entries, tables, and asset manifest
- `schemas/` generated JSON Schema files (checked for drift in CI)
- `tools/core/` central tool registry and builtin tools
- `tools/cli.ts` & `tools/mcp/server.ts` headless CLI and stdio MCP server sharing the registry
- `tools/llm/` model routing CLI and `models.json`
- `scripts/` packaging, ZIP validation, trailer, evidence, content/schema CI checks
- `src/devloop/`, `src/tuning/`, `src/systems/`, `tools/devbridge/` dev loop: hot reload, tunables, debug jumps, dev bridge (`docs/DEVLOOP.md`)
- `docs/` jam rules, formal tooling contract (`TOOLING.md`), trailer notes, devlog, AI disclosure log
- `docs/CONCEPT.md` game concept, `docs/SLICE.md` first playable slice spec

## Model keys

The LLM helper uses Gemini by default and reads `GEMINI_API_KEY` from the environment. Pass `--provider openai` to use OpenAI with `OPENAI_API_KEY`. The same choice is available through the `llm.generate` tool (CLI and MCP), `content.draft` and `art.generate`. A missing key produces an error. Grunt work is done by the Grok Bot orchestrator. `--role grunt` is kept as a disabled stub that says so; `--role small --provider openai` uses the cheaper OpenAI model. Model IDs are in `tools/llm/models.json` and `tools/assets/models.json`; see `docs/TOOLING.md`, section 12. Never commit keys; `.env` is ignored.

## Continuous integration

[CI](.github/workflows/ci.yml) runs on pushes to `master` and on manual dispatch: install, lint, schema drift check, content validation, test, build, and package. It uploads the ZIP as the `ai-jam-build` artifact with `overwrite: true`. A separate [toolchain workflow](.github/workflows/toolchain.yml) runs on pushes and pull requests to `master` that touch toolchain paths: toolchain lint, typecheck, schema drift check, content validation, property tests, and the fuzzer at a higher run count. Failures upload `test-failures/` as the `toolchain-failures` artifact.
