# Tooling Conventions & Formal Contract

Every tool in this repository is built **headless-first** so AI agents and humans operate through the exact same validated interface (CLI and MCP). No workflow may require a GUI-only step.

## 1. Tool Definition Contract

Every tool MUST be registered in `ToolRegistry` (`tools/core/registry.ts`) via `defineTool(...)` (`tools/core/types.ts`) with the following fields:

| Field | Requirement |
| --- | --- |
| `name` | Namespaced identifier matching `/^[a-z][a-z0-9_]*\.[a-z][a-zA-Z0-9_]*$/` (e.g. `content.validate`, `table.sample`, `dev.jump`). |
| `description` | Concise description of what the tool does and its invariants. |
| `inputSchema` | Strict Zod schema (`z.strictObject` or discriminated union of strict objects; no passthrough). |
| `outputSchema` | Strict Zod schema validated on every return before emitting JSON. |
| `errorCodes` | Exhaustive list of `ToolErrorCode` values the tool may raise. |
| `sideEffect` | `"read"` \| `"write"` \| `"generate"`. |
| `supportsDryRun` | MUST be `true` for all `write` tools; `input.dryRun` defaults to `false` and prevents disk/state mutation when `true`. |
| `idempotency` | `"idempotent"` \| `"non-idempotent"` \| `"conditionally-idempotent"`, paired with `idempotencyNotes`. |
| `deterministicSeedField` | Required whenever randomness is involved (e.g. `"seed"` on `table.sample`). Randomness MUST use `SeededRng` (`src/engine/rng.ts`). |

## 2. Result Envelope & Structured Errors

Every invocation (CLI or MCP) returns JSON matching one of two shapes:

```json
{
  "ok": true,
  "tool": "content.validate",
  "data": { ... },
  "dryRun": false
}
```

```json
{
  "ok": false,
  "tool": "content.get",
  "error": {
    "code": "NOT_FOUND",
    "message": "entry \"missing_id\" not found",
    "path": "id",
    "details": {}
  }
}
```

Allowed `ToolErrorCode` values (also exported in `schemas/tool-error.schema.json`):
`INVALID_INPUT`, `INVALID_OUTPUT`, `TOOL_NOT_FOUND`, `NOT_FOUND`, `ALREADY_EXISTS`, `VALIDATION_FAILED`, `MISSING_KEY`, `IO_ERROR`, `SCHEMA_DRIFT`, `INTERNAL_ERROR`.

`MISSING_KEY` means a required provider API key is not set in the environment (`GEMINI_API_KEY` for `art.generate`, `content.draft` and `llm.generate` with Gemini, `OPENAI_API_KEY` for the same tools with OpenAI, `ELEVENLABS_API_KEY` for `audio.generate`).

### Validator results

`content.validate`, `level.validate`, `art.validatePreset` and `art.check` are checks, so a completed check returns `ok: true` even when the content is invalid. They share these top-level fields in `data`:

- `passed` (boolean): `true` when `errorCount` is 0. Warnings do not make `passed` false.
- `errorCount` and `warningCount` (integers). For `art.check`, each failed asset counts as one error and `warningCount` is 0.
- `failOnInvalid` (input, default `false`): when `true`, a check with `passed: false` returns `ok: false` with error code `VALIDATION_FAILED` instead, and the counts are in `error.details`.

`content.validate`, `level.validate` and `art.validatePreset` keep their existing `valid` field, which equals `passed`.

`qa.playtime` and `qa.sweep` follow the same `passed` field. When no game adapter is configured they return `skipped: true` together with `passed: false`, because a skipped gate has not passed. Otherwise `passed` is the playtime gate result or whether the sweep finished with zero flagged runs.

`trailer.check` also returns `passed`, true when both the total length (at least 60 s) and the unedited gameplay length (at least 30 s) are met.

### CLI help

`npm run tool -- --help` lists every tool with the CLI options. `npm run tool -- <tool.name> --help` prints that tool's description, side effect, error codes, and input and output JSON Schemas.

The CLI exits with code `0` on `ok: true`, code `1` on tool execution failure, and code `2` on CLI argument/JSON parse errors. The MCP server sets `isError: !result.ok`.

## 3. Schema Single Source of Truth & Versioning

- **Zod is the single source of truth** (`src/content/ids.ts`, `src/content/blocks.ts`, `src/content/schemas.ts`).
- All objects use `z.strictObject(...)` (unknown keys fail validation).
- Entity, effect, table, asset, and tag identifiers use **branded types** (`ContentId`, `EffectId`, `TableId`, `AssetId`, `Tag`).
- JSON Schema files are emitted into `schemas/*.schema.json` via `npm run schemas:export` and checked for drift in CI via `npm run schemas:check`.
- Every persisted content document carries `schemaVersion: number` (currently `1`). Breaking schema changes increment `CURRENT_SCHEMA_VERSION` in `src/content/migrations.ts` and register a deterministic `MigrationStep` in `MigrationRegistry`.

## 4. Effect Blocks & Drift-Free Rules Text

Items and abilities compose effects from typed **Trigger**, **Condition**, and **Action** blocks registered in `BlockRegistry` (`src/content/blocks.ts`).
Each block kind is declared **once** with:
1. Its strict Zod `schema`
2. Its deterministic runtime `matches` / `evaluate` / `execute` implementation (DOM-free, seeded RNG)
3. Its `formatText` template

Rules text is always generated from the effect data via `renderEffectText()` (`src/content/text.ts`) or the `content.renderText` tool. Hand-written duplicate descriptions are avoided so tooltips cannot drift from gameplay logic.

## 5. Provenance & AI Disclosure Log

Tools with `sideEffect: "generate"` (and asset manifest entries) record a `ProvenanceEntry` (`schemas/provenance.schema.json`) containing `schemaVersion`, `timestamp`, `tool`, `discipline`, optional `provider`, optional `model`, `promptHash`, `seed`, `inputs`, and `outputs`. This feeds directly into `docs/AI_LOG.md` for jam disclosure.

## 6. Registering Additional Tools (e.g. Phase B Dev Bridge)

Other modules register their tools without modifying `builtinTools.ts` by importing `defineTool` and `registerToolPack` from `tools/core/index.ts`:

```ts
import { z } from 'zod';
import { defineTool, registerToolPack, type ToolRegistry } from '../core/index.ts';

export function registerDevTools(registry: ToolRegistry): void {
  registry.register(
    defineTool({
      name: 'dev.jump',
      description: 'Jump the running dev game instance to a scene and seed.',
      inputSchema: z.strictObject({
        scene: z.string().min(1),
        seed: z.union([z.number().int(), z.string().min(1)]).optional(),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        url: z.string(),
        applied: z.boolean(),
      }),
      errorCodes: ['INVALID_INPUT', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Jumping to the same scene and seed resets to the same state.',
      deterministicSeedField: 'seed',
      handler: async (input) => {
        const url = `http://localhost:5173/?scene=${encodeURIComponent(input.scene)}`;
        return { url, applied: !input.dryRun };
      },
    }),
  );
}

registerToolPack(registerDevTools);
```

To have the CLI and MCP server load the pack automatically, import the pack module in `tools/core/index.ts` (or pass `extraPacks: [registerDevTools]` to `createDefaultToolRegistry()`).

## 7. Release Packaging Boundary

Everything under `tools/`, `scripts/`, and `schemas/` is Node-only development tooling and MUST NOT be imported by `src/main.ts` or bundled into `dist-zip/*.zip`.

## 8. Testing

Toolchain behaviour is checked with property-based tests (fast-check) and fuzzing. There are no example-based unit tests.

| Command | What it runs |
| --- | --- |
| `npm test` | Property tests in `tests/*.props.test.ts`. Default seed `20270101`, 100 runs per property. |
| `npm run test:fuzz` | `tests/registry.fuzz.ts` via `vitest.fuzz.config.ts`. Default 10 cases per target. |
| `npm run test:e2e` | Playwright dev-loop end-to-end test. Unchanged, and not part of `npm test`. |
| `npm run lint:toolchain` | ESLint plus type-aware rules (`no-floating-promises`, `no-explicit-any`, `no-misused-promises`, `await-thenable`) on toolchain code. |

Seeds and run counts:

- `PROP_SEED` / `PROP_RUNS` control property tests. `FUZZ_SEED` / `FUZZ_RUNS` control the fuzzer. Either seed may be `random`; the seed actually used is printed so a failure can be reproduced.
- On failure the seed, shrink path and shrunk counterexample are printed and written to `test-failures/<label>.json`.

Property files: `engine` (RNG, save/load, stepper, viewport), `content` (schemas, migrations, effect text, tables, validator), `levels`, `assets` (PNG codec, image ops, art/audio tools with mocked providers), `devloop`, `qa` (simulation, playtime, catalog, CSV round trip, drafting), `zip`, `llm`, `providers` (Gemini and OpenAI selection, mocked requests),  `tools` (registry, CLI, MCP stdio), and `release` (release config, mocked butler publishing and refusal rules).

The registry fuzzer calls every registered tool, including dev bridge operations, with generated valid inputs and mutated invalid inputs (wrong types, extra keys, deleted keys, `__proto__` / `constructor` keys, huge strings, unicode). Write and generate tools run with `dryRun: true`. Image, audio, ffmpeg and structured-generation providers are stubbed, the dev bridge is a local stub WebSocket server, and file access is rooted in a temporary sandbox. It asserts that calls never throw past the registry, failures are structured envelopes with declared error codes (never `INTERNAL_ERROR`), successful outputs match the tool output schema, nothing is written outside the sandbox, and each call finishes within 10 seconds. It also fuzzes the CLI with malformed JSON and the MCP stdio server with malformed lines.

CI: `.github/workflows/ci.yml` covers the game build. `.github/workflows/toolchain.yml` runs when toolchain paths change and uploads `test-failures/` if a check fails.

## 9. Workspace root (sandboxes outside the repo)

By default every tool reads and writes inside the current working directory (the repo root). To aim the whole toolchain at another folder, for example a throwaway sandbox outside the repository, pass `--root <dir>` to `npm run tool` or to the MCP server, or set `AI_JAM_ROOT=<dir>`. Precedence: `--root`, then `AI_JAM_ROOT`, then `process.cwd()`.

With a workspace root set:

- `contentDir` defaults to `<root>/content` (override with `--content-dir`), and `schemasDir` defaults to `<root>/schemas`.
- Relative tool paths (`.staging/...`, `public/assets/...`, `captures/...`, `reports/...`) resolve against `<root>`, and paths that escape `<root>` are refused.
- `docs/AI_LOG.md` disclosure rows are appended under `<root>/docs/`.
- Toolchain configuration (`tools/assets/models.json`, `tools/llm/models.json`) still loads from the toolchain installation, so the sandbox does not need a copy of `tools/`.

```json
{
  "mcpServers": {
    "ai-jam-sandbox": {
      "command": "node",
      "args": ["tools/mcp/server.ts", "--root", "/workspace/ai-jam-dryrun/toy"],
      "cwd": "."
    }
  }
}
```

The dev bridge tools do not locate the dev server from the workspace root. They connect to a URL: `devUrl` in the tool input, then `$DEVLOOP_URL`, then `http://localhost:5173`. `--root` and `AI_JAM_ROOT` only choose where file tools read and write. The dev server itself serves and writes under the directory it was started in, which bridge tools report as `bridge.status.root`. So for a sandbox, start the dev server inside the sandbox and pass its URL as `devUrl` (or set `DEVLOOP_URL`).

The dev bridge writes screenshots, recordings and `data/tunables.json` under the Vite project root, so start the dev server with that root too (for example `npx vite --port 5199` from the sandbox, with the starter's `vite.config.ts`, `index.html`, `src/`, `tools/` and `data/` copied in and `node_modules` linked). Pass `devUrl` to bridge tools when the server is not on port 5173.

Input JSON Schemas reported by MCP `tools/list` and `tool.describe` use input mode, so fields with defaults are not listed as `required`.

## 10. Runtime asset manifest

`art.promote` and `audio.promote` register assets in `content/assets/manifest.json`, with repository paths such as `public/assets/art/<id>.png`. The runtime `AssetLoader` fetches `./assets/manifest.json`. The Vite plugin `runtimeAssetManifestPlugin()` (`tools/assets/runtimeManifestPlugin.ts`, registered in `vite.config.ts`) publishes the manifest there:

- In dev, it serves `/assets/manifest.json` from `content/assets/manifest.json` on every request.
- In builds, it writes `dist/assets/manifest.json`, which `npm run package` puts in the release ZIP.

In both cases it rewrites `public/` path prefixes to site paths (`assets/art/...`). It also rewrites atlas JSON files listed in the manifest so a bare sheet file name becomes the sheet's site path, because `AssetLoader` fetches `atlas.image` relative to the page. Nothing is written into `public/`, and the canonical manifest stays in `content/assets/manifest.json`. `e2e/asset-manifest.e2e.test.ts` promotes an image, an atlas and a sound, then loads each by id in dev and from the extracted release ZIP.

## 11. Packaging and trailer tools

| Tool | Side effect | Dry run | Purpose |
|---|---|---|---|
| `build.package` | write | yes | Runs `npm run package` for the workspace root (`--root` / `AI_JAM_ROOT`): builds, writes `dist-zip/<name>-<version>.zip`, validates it, and returns `path`, `absolutePath`, `bytes`, `sha256`, `entries`, `valid`, `errors` and `warnings`. A failed ZIP validation returns `VALIDATION_FAILED`. |
| `trailer.convert` | write | yes | Converts a recording to 1920x1080 H.264/AAC MP4 at 60 fps, like `npm run trailer -- convert`. Returns the output path, duration, size and SHA-256. |
| `trailer.check` | read | no | Checks trailer lengths, like `npm run trailer -- check`: `gameplay` clips and optional `other` clips. Returns per-clip durations, `gameplaySeconds`, `totalSeconds`, `okTotal`, `okGameplay` and `passed`. |
| `audio.list` | read | no | Lists audio assets in the manifest, optionally filtered by tag or id prefix, and optionally staged files. |
| `audio.inspect` | read | no | Inspects an audio file by manifest `id` or `path` with ffprobe and ffmpeg: duration, container format, codec, sample rate, channels, integrated loudness (LUFS), loudness range, sha256, manifest entry and provenance. |

## 12. Choosing Gemini or OpenAI

Gemini is the default for text and images. `llm.generate`, `content.draft` and `art.generate` accept optional `provider` (`"gemini"` or `"openai"`) and `model` inputs through both the CLI and MCP. If both are omitted, the tool reads the defaults from `tools/llm/models.json` (text) or `tools/assets/models.json` (images). If only `model` is given and that model belongs to a known provider, the tool uses that provider. A `model` that conflicts with an explicit `provider` is rejected.

```bash
npm run tool -- llm.generate --input '{"provider":"openai","prompt":"...","dryRun":true}'
npm run tool -- llm.generate --input '{"provider":"openai","role":"small","prompt":"..."}'
npm run tool -- content.draft --input '{"provider":"openai","model":"gpt-6.2-sol","count":1,"dryRun":true}'
npm run tool -- art.generate --input '{"provider":"openai","presetId":"test_style","assetClass":"icon","slots":{"subject":"gray circle"},"seed":1,"dryRun":true}'
```

| Use | Default (Gemini) | OpenAI, under `alternateProviders.openai` |
| --- | --- | --- |
| Heavy text (`role: "heavy"`, default) | `gemini-4-neon` | `gpt-6.3-astra`, then fallback `gpt-6.2-sol` |
| Small text jobs (`role: "small"`) | not configured | `gpt-6-luna` |
| Images | `gemini-3.1-flash-image` | `gpt-image-2.6-sunburst`, then fallback `gpt-image-2.6-flare` |

With `role: "small"` and no provider or model, the tool uses OpenAI because only OpenAI has a small model configured. The `grunt` role of `npm run llm` remains disabled.

Both `models.json` files are validated with strict Zod schemas, and each provider entry has a `provider` field. Text tools read `tools/llm/models.json` from the toolchain installation.

OpenAI tries its configured `fallbackModels` when the provider returns HTTP 404, 408, 429 or 5xx, when the network request fails, or when the response contains no image. It does not fall back for invalid requests, authentication errors, refusals or a missing key. Passing an explicit `model` calls only that model. `fallbackModels` must stay within the same provider. To try another provider after those models, add `"crossProviderFallbacks": [{"provider": "gemini", "model": "gemini-4-neon"}]` to a provider entry. Gemini calls keep their previous behavior and do not try fallbacks unless the entry sets `"enableFallbacks": true` or lists cross-provider fallbacks. Set `"enableFallbacks": false` to turn off all fallbacks for an entry.

Dry runs need no key and never call a provider. They return the planned HTTP request without credentials: `data.request` for `llm.generate` and `content.draft`, and `data.requests` for `art.generate`. Reference image data is replaced with the file path in these previews.

Provenance records `provider` and the exact `model`, and `docs/AI_LOG.md` rows name both. `llm.generate` and `content.draft` append a row when they generate text; promoting art or audio appends a row for assets.

The standalone helper also accepts these choices:

```bash
npm run llm -- --role heavy --provider openai --prompt "..." [--model ID] [--dry-run]
npm run llm -- --list-models --provider openai
```

CI runs the property tests with mocked provider requests and does not need either API key.

## 13. 3D model tools

`model3d.balance`, `model3d.generate`, `model3d.status`, `model3d.render`, `model3d.list`, `model3d.inspect` and `model3d.promote` make 3D models with the Tripo API and render them to sprite frames with headless Blender. They follow the same contract as the other tools. `model3d.balance`, `model3d.generate` and `model3d.status` need `TRIPO_API_KEY` and return `MISSING_KEY` when it is unset; dry runs of generate and status do not need it. See `docs/MODELS3D.md`.
