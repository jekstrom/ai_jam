# AI Game Jam starter (generic tooling)

Genre-neutral starter and tooling prepared **before** Asmongold's AI Game Jam 2027 (https://joinaigamejam.com/).
There is no game here: the only scene is a neutral test scene (a bouncing square with an FPS counter) that exercises the tooling.

**Game-specific work begins only after Jan 1, 2027 00:00 Central (Dec 31, 2026 10:00 PM Pacific).**
Until then this repo holds only general-purpose tooling. The git history is the primary evidence of when work happened; `docs/DEVLOG.md` and `evidence/` are supporting, dated records. See `docs/JAM.md` for the rules summary.

Code adapted from an earlier prototype is disclosed in [REUSE.md](REUSE.md).

## Setup

Requires Node 22.18+ (Node 24 recommended; the LLM helper runs TypeScript directly), npm, and ffmpeg/ffprobe for trailer conversion.

```bash
npm install
npm run dev        # http://localhost:5173
```

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server (capture hotkey F9 is available here only) |
| `npm run build` | Type-check and build to `dist/` with relative asset paths |
| `npm run lint` | ESLint (flat config) |
| `npm test` | Vitest suite (offline, no secrets needed) |
| `npm run package` | Build, write `dist-zip/<name>-<version>.zip` (index.html at root), validate it, print SHA-256 |
| `npm run validate-zip -- <file.zip>` | Validate any ZIP against the itch.io upload rules |
| `npm run trailer -- convert <in.webm> [out.mp4]` | Convert a capture to 1920x1080 MP4 |
| `npm run trailer -- duration <file...>` | Print clip durations |
| `npm run trailer -- check --gameplay <clip...> [--other <clip...>]` | Check >= 60 s total and >= 30 s unedited gameplay |
| `npm run evidence -- "what changed"` | Screenshot into `evidence/YYYY-MM-DD/` and append to `docs/DEVLOG.md` |
| `npm run llm -- --role heavy --prompt "..."` | Send a heavy-job prompt to Gemini |
| `npm run llm -- --list-models` | List Gemini model IDs that support generateContent |

## Controls (test scene)

- **P** pause/resume, **.** step one simulation event
- **S** save, **L** load, **R** reset
- **F** fullscreen, **H** hide HUD/debug overlays (clean shot)
- **F9** start/stop canvas recording (dev builds only)

## Layout

- `src/engine/` DOM-free logic: seeded RNG, stepper, versioned save/load, test scene
- `src/ui/` viewport scaling + fullscreen, DOM HUD layer
- `src/dev/capture.ts` dev-only MediaRecorder capture
- `scripts/` packaging, ZIP validation, trailer, evidence
- `tools/llm/` model routing CLI and `models.json`
- `docs/` jam rules, trailer notes, devlog, AI disclosure log

## Model keys

The LLM helper is Gemini-only for now: it reads `GEMINI_API_KEY` from the environment and fails with a clear message if it is missing. Grunt work is done by the Grok Bot orchestrator; only heavy jobs go to Gemini. `--role grunt` is kept as a disabled stub that says so. Put the model IDs in `tools/llm/models.json` (they are placeholders). Never commit keys; `.env` is ignored.

## Continuous integration

[CI](.github/workflows/ci.yml) runs on pushes to `master` and on manual dispatch: install, lint, test, build, and package. It uploads the ZIP as the `ai-jam-build` artifact with `overwrite: true`.
