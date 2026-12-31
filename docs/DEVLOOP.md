# Dev loop: hot reload, live tuning, debug jumps, dev bridge, preview

Generic development tooling for fast iteration. Nothing here is game-specific; the neutral test scene is the only thing it drives. Everything is headless-first: every action is a typed operation with Zod input/output schemas and structured errors, and the GUI pieces (tuning panel, error overlay) are views over the same operations.

All of this is **dev-only** unless noted. The tuning panel, dev bridge client, capture recorder and session mirror are loaded only when `import.meta.env.DEV` is true, and the bridge server is a Vite plugin with `apply: 'serve'`. The release build and ZIP contain none of them (checked by searching `dist/`). The tunables registry, store and jump parsing are small and ship with the game, because the game reads tunables at runtime.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server on port 5173 (all interfaces). Hot reload, tuning panel, dev bridge. |
| `npm run bridge -- list` | Lists dev bridge operations with JSON Schema for input and output (no server needed). |
| `npm run bridge -- status [--url http://localhost:5173]` | Bridge status: connected game pages. |
| `npm run bridge -- call <op> ['<json input>'] [--url ...]` | Calls one operation. Prints `{ ok, op, output }` or `{ ok: false, error }`; exit code 1 on error. |
| `npm run tool -- <op> [--input '<json>']` | Same operations through the shared tool registry (see below). |
| `npm run mcp` | MCP server exposing the same registry. |
| `npm run preview:serve [-- --port 4173] [--no-build] [--dev]` | Builds and serves the release build on all interfaces for phone testing. `--dev` serves the dev server instead. |
| `npm run test:e2e` | Starts the dev server and headless Chrome and exercises the bridge. Not part of `npm test`; runs in a separate CI job (`e2e`). |

## 1. State-preserving hot reload

- **One store.** `src/devloop/store.ts` holds the scene state, the stepper and the fixed-timestep clock. It lives in a *hot slot* (`src/devloop/hotState.ts`): a value kept on `globalThis` under a registered symbol, so it survives module re-evaluation.
- **Hot-swappable systems.** `src/systems/sceneSystem.ts` and `src/systems/sceneRenderer.ts` each export one implementation object with a stable `id` (`HotSwappable` in `src/devloop/hotSwap.ts`). The runtime keeps each in a `HotSlot` and calls through the slot every frame. The stepper calls the system through a stable reference on the store, so a swap keeps pause mode and step history.
- **Wiring.** `src/main.ts` imports both modules at runtime (not `import type`) and accepts them:
  ```ts
  if (import.meta.hot) {
    import.meta.hot.accept('./systems/sceneSystem.ts', (mod) => {
      runtime.system.swap((mod as typeof SceneSystemModule | undefined)?.system!);
    });
  }
  ```
  A swap with a missing implementation or a changed `id` is refused and logged; the old implementation stays.
- **Full reloads.** Editing a module that nothing accepts (for example `runtime.ts` or `main.ts`) makes Vite reload the page. In dev, the store is mirrored to `sessionStorage` every 250 ms and on `pagehide` (`src/devloop/persist.ts`). After a reload, the mirror is restored, including pause mode, last jump and unsaved tunable values. A fresh navigation (typing a URL) starts normally. Add `?fresh=1` to force a clean start on reload. Mirrors older than 10 minutes are ignored.
- **Vite config graph.** `vite.config.ts` imports the bridge plugin, so anything the plugin imports restarts the dev server when edited. Keep game modules out of that graph (`jumps.ts` is separate from `jumpState.ts` for this reason).

Limits:
- Changing the shape of the state is not migrated automatically. If the stored object is incompatible with `STORE_VERSION`, the store is recreated. Bump `STORE_VERSION` in `store.ts` when you change the shape incompatibly.
- Closures captured before a swap (event listeners added by a system, timers) keep the old code. Systems should be plain objects called through the slot.
- Vite only detects literal `import.meta.hot.accept(...)` calls in the module source. Wrapping them in a helper does not create an HMR boundary. A self-accepting dependency does not notify importers that accept it, which is why the system modules do not self-accept.
- Module-level side effects in a swapped module run again.
- Swap counters reset after a full reload.

## 2. Live tuning

- **Declarations:** `src/tuning/defs.ts`. Each key is dotted `group.name` and declares `kind` (`number`, `boolean`, `enum`), `group`, `description`, `default`, and for numbers `min`, `max`, optional `step` and `integer`, and for enums `options`. `validateDecls` checks defaults and ranges at startup.
- **Registry:** `src/tuning/registry.ts`. `get`, `set`, `setMany` (atomic: if any value is invalid nothing changes), `reset`, `resetAll`, `onChange`, `describe` (includes JSON Schema per tunable), `loadFile`.
- **Data file:** `data/tunables.json` (`{ "version": 1, "values": { ... } }`). Loaded at startup; unknown keys and invalid values produce warnings and are ignored.
- **Panel:** lil-gui, dev only, top left under the stats. `?tune=0` hides it. "Save to data/tunables.json" posts to the dev server.
- **Write-back:** `POST /__devloop/tunables` with `{ "values": { ... } }`, or the `tunables.write` operation. The dev server validates against the declarations and writes atomically (temp file + rename, sorted keys). Invalid input returns HTTP 400 with a structured error and leaves the file untouched. Writing or editing `data/tunables.json` updates the running game in place without reloading it. Explicit values passed to `tunables.write` are applied to the running game before the call returns. Manual edits apply the entries whose file values changed.

## 3. Debug jumps

URL query and typed API share `JumpRequestSchema` (`src/devloop/jumps.ts`):

| Param | Type | Notes |
| --- | --- | --- |
| `scene` | `"test"` | Only the neutral test scene exists before kickoff. |
| `seed` | integer 0..4294967295 or string | Strings are hashed with `hashSeed`. |
| `preset` | `"default"` \| `"center"` \| `"topLeft"` \| `"bottomRight"` | Starting position. |

Examples: `?scene=test&seed=42&preset=topLeft`, `?seed=hello`.

- Typed API in the browser console: `__devloop.jump({ seed: 42, preset: 'topLeft' })`. It throws `DevloopError` on invalid input.
- Invalid URL params show a red overlay with the error code (`UNKNOWN_SCENE`, `UNKNOWN_PRESET`, `INVALID_JUMP`) and the game continues with its normal start. Other query params are ignored.
- A jump replaces the scene state and resets the stepper counters. It does not change the pause mode.

## 4. Dev bridge

WebSocket endpoint `ws://<dev server>/__devloop/bridge` on the Vite dev server.

- The game page connects with `?role=game` (dev only).
- Automation clients connect with `?role=client`.
- Protocol (JSON text frames), see `src/devloop/protocol.ts`:
  - client to server: `{ "type": "request", "id", "op", "input" }`
  - server to client: `{ "type": "response", "id", "ok": true, "output" }` or `{ "type": "response", "id", "ok": false, "error": { "code", "message", "details?" } }`
- If several game pages are open, the most recently connected one answers.
- `GET /__devloop/ops` returns the operation list with JSON Schemas over HTTP.

Node client: `tools/devbridge/client.ts` (`DevBridgeClient.connect()`, `call(op, input)`, `waitForGame()`). CLI: `npm run bridge`.

### Operations

Operation definitions (name, description, target, input and output schemas) are in `src/devloop/operations.ts`. Run `npm run bridge -- list` for full JSON Schema.

| Operation | Target | Input | Output |
| --- | --- | --- | --- |
| `bridge.status` | server | `{}` | `{ protocol, games: [{ id, page, connectedAt }], clients, root, tunablesFile }` |
| `ops.list` | server | `{}` | `{ operations: [{ name, description, target, inputSchema, outputSchema }] }` |
| `state.snapshot` | game | `{}` | `{ sceneId, scene, sim, tunables, lastJump, jumpError, hot: { reloads, systemSwaps, rendererSwaps, storeRestored }, page }` |
| `tunables.list` | game | `{ group? }` | `{ tunables: [{ key, kind, group, description, default, value, min?, max?, step?, integer?, options?, schema }] }` |
| `tunables.set` | game | `{ values: { key: value } }` | `{ changed: string[], values }` |
| `tunables.reset` | game | `{ keys?: string[] }` | `{ values }` |
| `tunables.write` | server | `{ values? }` (default: the game's current values) | `{ path, written, bytes }` |
| `debug.jump` | game | `{ scene?, seed?, preset? }` | `{ jump, scene }` |
| `sim.pause` | game | `{}` | `{ mode, eventsApplied, last }` |
| `sim.resume` | game | `{}` | `{ mode, eventsApplied, last }` |
| `sim.step` | game | `{ count?: 1..100000 }` | `{ mode: 'paused', eventsApplied, last, stepped: StepRecord[] }` |
| `sim.run` | game | `{ ticks: 1..1000000 }` | `{ mode, eventsApplied, last, ran, elapsedMs, bounces }` (runs immediately, ignores pause, restores the previous mode) |
| `capture.screenshot` | game + server | `{ path?: relative .png }` | `{ path, absolutePath, width, height, bytes, target: 'canvas' }` (default `captures/screenshots/<timestamp>.png`) |
| `capture.recordStart` | game | `{}` | `{ recording, alreadyRecording }` (starts the same canvas recorder as F9) |
| `capture.recordStop` | game + server | `{ path?: relative .webm }` | `{ path, absolutePath, bytes, seconds, mimeType }` (default `captures/recordings/<timestamp>.webm`) |
| `logs.recent` | game | `{ limit?: 1..1000, level?, sinceSeq? }` | `{ entries: [{ seq, time, level, source, message }], latestSeq, dropped }` |

All inputs are strict objects: unknown keys are rejected. `sim.step` and `sim.run` reuse the starter `Stepper`.

Error codes: `INVALID_INPUT`, `UNKNOWN_OPERATION`, `UNKNOWN_TUNABLE`, `INVALID_TUNABLE_VALUE`, `UNKNOWN_SCENE`, `UNKNOWN_PRESET`, `INVALID_JUMP`, `NO_GAME_CONNECTED`, `GAME_DISCONNECTED`, `TIMEOUT`, `INVALID_PATH`, `WRITE_FAILED`, `NOT_DEV`, `INTERNAL`.

Screenshot paths must be relative, end in `.png`, stay inside the project, and not be in `src/`, `tools/`, `node_modules/` or `.git/`. `captures/` is gitignored.

### Registry, CLI and MCP

`tools/devbridge/toolPack.ts` registers every operation above in the shared tool registry. `tools/cli.ts` and `tools/mcp/server.ts` import it, so `npm run tool` and `npm run mcp` expose them. The pack is not imported from `tools/core/index.ts`, because that would create an import cycle.

- Extra input field `devUrl` on every operation (default `$DEVLOOP_URL`, then `http://localhost:5173`).
- Write operations (`tunables.set`, `tunables.reset`, `tunables.write`, `debug.jump`, `sim.pause`, `sim.resume`, `sim.step`, `sim.run`, `capture.screenshot`) accept `dryRun: true`. A dry run validates and reports what would happen without changing the game or files.
- Bridge error codes are mapped to the registry codes: not found → `NOT_FOUND`, invalid tunable → `VALIDATION_FAILED`, connection problems → `IO_ERROR`. The original code is kept in `details.bridgeCode`.

```bash
npm run dev &                                   # keep a browser tab open on http://localhost:5173
npm run tool -- state.snapshot
npm run tool -- tunables.set --input '{"values":{"scene.speed":300}}'
npm run tool -- tunables.write --input '{"dryRun":true}'
npm run tool -- sim.run --input '{"ticks":600}'
npm run tool -- capture.screenshot --input '{"path":"captures/screenshots/check.png"}'
```

## 5. Preview on the tailnet

```bash
npm run preview:serve              # build, then serve dist/ on 0.0.0.0:4173
npm run preview:serve -- --dev     # serve the dev server (HMR, panel, bridge) on 0.0.0.0:5173
npm run preview:serve -- --port 8080
```

The script prints localhost, LAN and, if the `tailscale` CLI is installed, tailnet URLs. It does not change firewall or network settings.

This box is not a Tailscale node (no `tailscale` CLI), so run the preview on a machine that is on the tailnet, such as James's desktop. Find its name with `tailscale status` (MagicDNS suffix `tailf7f2fd.ts.net`). Then, from a phone on the tailnet, open:

```
http://<machine-name>.tailf7f2fd.ts.net:4173/        release build
http://<machine-name>.tailf7f2fd.ts.net:5173/?seed=42  dev server (--dev)
```

The release preview has no tuning panel, bridge or capture. Use `--dev` to test those from the phone. If the phone cannot connect, the machine's firewall may block the port; that is for James to decide.

## 6. Tests

- `npm test`: property-based tests, including `tests/devloop.props.test.ts` (hot slots, swap rules, tunables, jumps, logs, operation schemas, path safety). Offline.
- `npm run test:e2e`: `e2e/devloop.e2e.test.ts`. Starts an in-process dev server on an OS-assigned port and headless Chrome (or Playwright Chromium with `CHROME_PATH=playwright`), then checks every bridge operation, URL jumps and the error overlay, in-place system swaps, and state kept across a full reload. It restores `data/tunables.json` and edited source files afterwards.

## Headless recording

`capture.recordStart` and `capture.recordStop` drive the dev canvas recorder over the bridge, so an agent can record gameplay without pressing F9 or handling a browser download. Both accept `dryRun: true`. `capture.recordStop` fails with `INVALID_INPUT` if no recording is running. Convert and check the result with `npm run trailer -- convert <file.webm>` and `npm run trailer -- check ...`.
