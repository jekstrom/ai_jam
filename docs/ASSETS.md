# Art & Audio Asset Pipeline

Headless-first, schema-validated art and audio tooling for AI agents and humans. Every operation is registered in `ToolRegistry` (`tools/assets/`) and exposed identically via `npm run tool` (CLI) and `npm run mcp` (MCP stdio server).

> **Jam Compliance:** Before kickoff (Jan 1, 2027 00:00 Central), only generic pipeline tooling and neutral test fixtures (such as `test_style`) live in this repository. Game-specific style presets, prompts, art, and audio begin after kickoff. Every AI-generated asset carries a `ProvenanceEntry` and appends a disclosure row to `docs/AI_LOG.md` upon promotion.
>
> **Rig Parts, Not Frame Strips:** This pipeline intentionally omits frame-by-frame animation generation. Use asset class `"part"` and `art.process`'s `splitLayers` to produce separate layers/parts animated in code via rigs and tweens.

---

## Architecture & Directories

| Path | Role |
| --- | --- |
| `src/assets/schemas.ts` | Zod schemas for `StylePreset` and `SpriteAtlas` (exported to `schemas/style-preset.schema.json` and `schemas/sprite-atlas.schema.json`). |
| `src/assets/loader.ts` | Runtime `AssetLoader` with cache-busting texture/atlas reload and dev-only Vite HMR listener. |
| `tools/assets/models.json` | Model configuration for Gemini and OpenAI image generation and ElevenLabs audio endpoints (never hardcoded in TS). |
| `tools/assets/viteAssetHmr.ts` | Dev-only Vite plugin (`apply: 'serve'`) watching `content/assets/manifest.json` and `public/assets/`. Stripped from release builds and ZIPs. |
| `content/assets/presets/*.json` | Typed `StylePreset` definitions (neutral `test_style.json` included as fixture). |
| `content/assets/manifest.json` | Canonical `AssetManifest` checked by `npm run content:validate`. |
| `.staging/art/`, `.staging/audio/` | Gitignored staging directories for raw and intermediate generations + `.provenance.json` sidecars. |
| `public/assets/art/`, `public/assets/audio/` | Promoted, release-ready assets bundled by Vite into `dist/` and `dist-zip/*.zip`. |

---

## Dependencies & Environment Variables

- **Gemini Image Generation (`art.generate`)**: requires `GEMINI_API_KEY` in the environment. Model ID is configured in `tools/assets/models.json` (default `gemini-3.1-flash-image`). Missing key fails cleanly with structured error code `MISSING_KEY`.
- **OpenAI Image Generation (`art.generate`)**: selected with `"provider": "openai"`; requires `OPENAI_API_KEY` in the environment. Missing key fails with `MISSING_KEY`.
- **ElevenLabs Audio Generation (`audio.generate`)**: requires `ELEVENLABS_API_KEY` in the environment. Missing key fails cleanly with `MISSING_KEY`. API keys are never printed or written to disk.
- **Audio Processing (`audio.process`) & Non-PNG Conversion**: requires `ffmpeg` installed as a local dev dependency (not bundled into the game). Pure-TS PNG encode/decode (`tools/assets/png.ts`) handles all standard 8-bit PNGs with zero external dependencies.

---

## Tool Reference

All tools follow `docs/TOOLING.md`: strict Zod input/output schemas, structured `ToolError` codes, `dryRun` on all writes, and deterministic execution where applicable.

### Art Tools

| Tool | Side Effect | Dry Run | Seed Field | Purpose |
| --- | --- | --- | --- | --- |
| `art.validatePreset` | `read` | no | — | Validate one preset (`presetId` or `path`) or all presets in `content/assets/presets/`. Checks schema, palette duplicates, grid alignment, template slots, and reference image existence. |
| `art.generate` | `generate` | yes | `seed` | Render prompt from preset + `assetClass` + `slots`, attach preset `referenceImages` as conditioning, call the Gemini image API (default) or the OpenAI image API, write raw outputs + `.provenance.json` sidecars to `.staging/art`. |
| `art.process` | `write` | yes | — | Deterministic pixel pipeline: background removal (`chroma` or `edge_flood`), trim/pad/nearest-neighbour resize to grid, palette quantization (`none`, `bayer2x2`, `bayer4x4`, `floyd_steinberg`), pixel outline, and optional `splitLayers` into named rig part PNGs. |
| `art.check` | `read` | no | — | Consistency gate: checks palette compliance %, grid alignment, target resolution match, and transparent background against a `StylePreset`. Returns `passed: boolean` and detailed per-file issues. |
| `art.pack` | `write` | yes | — | Deterministic shelf packer (sorted by height desc, name asc) producing a packed PNG and a typed `SpriteAtlas` JSON with frame rects, pivots, and optional `part` tags. |
| `art.promote` | `write` | yes | — | Copies an approved staged asset into `public/assets/art/`, computes `sha256`, updates `content/assets/manifest.json` with provenance, and appends a disclosure row to `docs/AI_LOG.md`. |
| `art.list` | `read` | no | — | List manifest entries (filterable by `kind`, `tag`, `prefix`), available presets, and optionally staged files. |
| `art.inspect` | `read` | no | — | Inspect an asset by manifest `id` or `path`: size, `sha256`, PNG dimensions/color summary, atlas frame list, and provenance. |

### Audio Tools

| Tool | Side Effect | Dry Run | Seed Field | Purpose |
| --- | --- | --- | --- | --- |
| `audio.generate` | `generate` | yes | `seed` | Generate staged `sfx` or `music` via ElevenLabs HTTP API (`ELEVENLABS_API_KEY`), writing audio + `.provenance.json` sidecar to `.staging/audio`. |
| `audio.process` | `write` | yes | — | Normalize loudness (EBU R128 `loudnorm`), trim silence (`silenceremove`), apply fades, and convert to `ogg`, `mp3`, or `wav` via `ffmpeg`. |
| `audio.promote` | `write` | yes | — | Copies an approved staged audio file into `public/assets/audio/`, computes `sha256`, updates `content/assets/manifest.json`, and appends a row to `docs/AI_LOG.md`. |

---

## Agent End-to-End Workflows

### Art: Preset -> Generate -> Process -> Check -> Pack -> Promote

```bash
# 1. Validate the style preset
npm run tool -- art.validatePreset --input '{"presetId":"test_style"}'

# 2. Generate raw candidate(s) into .staging/art/ (use dryRun: true to preview prompt first)
npm run tool -- art.generate --input '{"presetId":"test_style","assetClass":"icon","slots":{"subject":"plain gray circle"},"seed":42,"count":1,"name":"gray_circle"}'

# 3. Clean up deterministically: remove chroma bg, resize to preset grid, snap to locked palette
npm run tool -- art.process --input '{"inputPath":".staging/art/gray_circle.png","outputPath":".staging/art/gray_circle_clean.png","presetId":"test_style","assetClass":"icon"}'

# 4. Run consistency gate (100% palette compliance, grid alignment, transparent background)
npm run tool -- art.check --input '{"presetId":"test_style","assetClass":"icon","paths":[".staging/art/gray_circle_clean.png"]}'

# 5. (Optional) Pack multiple static sprites or rig parts into a typed atlas
npm run tool -- art.pack --input '{"atlasId":"test_atlas","inputs":[{"name":"circle","path":".staging/art/gray_circle_clean.png","part":"body"}],"outputImagePath":".staging/art/test_atlas.png","outputAtlasPath":".staging/art/test_atlas.json"}'

# 6. Promote approved asset into public/assets/art/, content/assets/manifest.json, and docs/AI_LOG.md
npm run tool -- art.promote --input '{"id":"test_gray_circle","sourcePath":".staging/art/gray_circle_clean.png","tags":["neutral"]}'
```

### Audio: Generate -> Process -> Promote

```bash
# 1. Generate raw SFX or music (requires ELEVENLABS_API_KEY)
npm run tool -- audio.generate --input '{"kind":"sfx","prompt":"short crisp UI click","durationSeconds":0.5,"name":"ui_click_raw"}'

# 2. Normalize loudness, trim silence, convert to OGG
npm run tool -- audio.process --input '{"inputPath":".staging/audio/ui_click_raw.mp3","outputPath":".staging/audio/ui_click.ogg","format":"ogg","targetLufs":-16}'

# 3. Promote to public/assets/audio/, manifest, and docs/AI_LOG.md
npm run tool -- audio.promote --input '{"id":"sfx_ui_click","sourcePath":".staging/audio/ui_click.ogg","tags":["ui","sfx"]}'
```

---

### Cleaning coloured edges

Set `art.process` `edgeDespill` to recolour spill near transparent pixels and image borders. By default it finds green and lime hues within 12 pixels. Use `edgeWidth`, `hueMin`, `hueMax`, `minSaturation` and `minBrightness` to choose which pixels it changes. If `hueMin` is greater than `hueMax`, the hue range wraps through red.

In each rectangle listed in `overlapZones`, the tool replaces matching pixels with nearby interior colours. Rectangle coordinates refer to the image after resizing and before splitting layers. Outside those rectangles, it keeps a darker version of the rim. `rimStrength` controls how much of that rim remains, from 0 (replace it completely) to 1. `rimMaxBrightness` limits its brightness, and `rimColor` optionally tints it. The tool changes only RGB values of visible pixels, so dimensions, crops and pivots stay the same. It runs after palette quantization and before adding an outline.

### Splitting parts with a mask

Set `art.process` `mask` to keep the inside or outside of a polygon or ellipse. For a polygon, use `{"shape":{"type":"polygon","points":[{"x":0,"y":0},...]}}`; for an ellipse, give `cx`, `cy`, `rx` and `ry`. Coordinates refer to the image after resizing. `keep` is `inside` or `outside`. The tool keeps the selected region at its original alpha and fades outward across the boundary over `feather` pixels (default 3; 0 gives a hard edge). Process the same source twice with opposite `keep` values to get two parts that overlap softly at the cut. The mask runs after the outline and before layer splitting, and it keeps the canvas size and pivots.

## Atlas promotion

`art.pack` writes provenance sidecars for the atlas image and JSON, derived from the packed inputs. Promote the atlas image first, then promote the atlas JSON with `kind: "data"` into the same folder. `art.promote` rewrites the atlas `image` field to the sheet's file name, relative to the atlas JSON, which is what `AssetLoader.loadAtlas` fetches; it fails with `NOT_FOUND` if the sheet is not promoted next to it.

`audio.process` applies `fadeOutSeconds` to the end of the clip even when `fadeOutStartSeconds` is omitted.

Use `--root <dir>` (or `AI_JAM_ROOT`) to stage and promote assets in a folder outside the repo (see `docs/TOOLING.md`, section 9).

## 3D models as a source for sprites

The `model3d.*` tools can generate a 3D model with Tripo and render it with Blender into frames under `.staging/art/<name>/`. Those frames are normal PNGs with provenance sidecars, so `art.process`, `art.check`, `art.pack` and `art.promote` handle them like any other staged art. See `docs/MODELS3D.md`.

## Loading assets at boot

`Runtime.mount()` starts the boot loader, which creates `runtime.assets` and preloads images, audio and JSON data from the published manifest. Sprite atlases also load their sheet. The loader skips the starter's placeholder entry and GLB models. A manifest entry with `preload: false` is also skipped at boot and remains available to load by id on demand. `art.promote` and `audio.promote` accept `preload` and set it to false by default for reference files stored under `docs/`, such as concept art, because the game build does not ship those files. In dev, the runtime enables hot reload for textures and atlases after the first load.

Configure the number of concurrent loads and the timeout with the strict `BootAssetsConfigSchema` (`src/assets/bootSchemas.ts`). By default the loader loads six assets at a time and gives each load 15 seconds. See `docs/SYSTEMS.md` for lookup methods and the status operation.

## Asset Hot Reload in Development

During `npm run dev`, `assetHotReloadPlugin()` in `vite.config.ts` watches `content/assets/manifest.json` and `public/assets/**`. Whenever a tool promotes or overwrites an asset, Vite emits the custom HMR event `ai-jam:asset-changed`. Calling `loader.enableDevHotReload()` on `AssetLoader` (`src/assets/loader.ts`) reloads modified manifests, textures, and atlases in place with cache-busting query params without restarting the game state. Both the plugin (`apply: 'serve'`) and client listener (`import.meta.env.DEV`) are omitted from production builds and the release ZIP.

## OpenAI image generation

Pass `"provider": "openai"` to `art.generate`. The default OpenAI model is `gpt-image-2.6-sunburst`, configured in `tools/assets/models.json` under `alternateProviders.openai`. The tool maps the preset and inputs to the OpenAI request as follows:

- **Size**: uses the aspect ratio of the preset's `targetResolutions` for the asset class. Square targets get `1024x1024`; other targets get custom dimensions with about one megapixel. Override with `size`, for example `"1024x1536"`.
- **Background**: a preset with `backgroundMode: "transparent"` requests a transparent PNG when the model supports it. Chroma presets stay opaque so `art.process` can remove the chroma color; other presets are also opaque. Override with `background`: `transparent`, `opaque` or `auto`.
- **Quality**: uses the input `quality`, then the preset's optional `imageQuality`, then `quality` for the asset class in `tools/assets/models.json`. Values are `low`, `medium`, `high`, `xhigh`, `max` and `auto`. Icons, sprites, parts and tiles default to `medium`; portraits and backgrounds default to `high`.
- **Reference images**: preset `referenceImages` and `extraReferenceImages` are sent to `/v1/images/edits`. Without reference images, the tool calls `/v1/images/generations`.
- **Seed**: OpenAI's image API has no seed parameter. The tool still records the seed in provenance and derives seeds for additional images from it, but OpenAI images cannot be reproduced from the seed.

Each image's provenance records the provider and model, and `art.process` and `art.pack` carry them forward. See `docs/TOOLING.md`, section 12, for fallback rules.
