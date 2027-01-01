# Reusable Game Systems

Genre-neutral, schema-first game systems built for the starter engine. Every system is DOM-free where possible, uses Zod for config/event/save validation, and exposes inspection and control through the dev bridge (`npm run tool` / MCP).

## 1. Scene Flow & State Machine (`src/systems/sceneFlow.ts`)

- **States:** `boot`, `title`, `game`, `pause`, `ending`, `credits`.
- **Declared edges:** `StateMachine<S>` rejects undeclared transitions without mutating state.
- **Transitions:** `SceneFlow.transition(to, { durationSeconds, instant })` drives deterministic fade-out / state-swap / fade-in cycles via `update(dt)`. When `reducedMotion` is enabled, fades collapse to instant swaps.
- **Bridge ops:** `flow.status`, `flow.transition`.
- **Boot assets:** The runtime creates a `BootAssetLoader` (`src/assets/boot.ts`) and fetches `assets/manifest.json` relative to the Vite base in both dev and the release ZIP. The `boot` scene shows a progress bar and the number of assets processed. When loading finishes, the game moves to `title`, or to `game` for a URL debug jump.
- **Lookup by id:** Use `runtime.assets.getImage(id)`, `runtime.assets.getAtlas(id)` and `runtime.assets.getData(id)` for images, sprite atlases and JSON data. The runtime loads sounds through `runtime.audio`, so `runtime.audio.getLoadedAsset(id)` returns a decoded sound and trailer recordings include playback.
- **Loading failures:** If the manifest is missing or an asset fails or times out, the loader logs a warning and continues. The read-only bridge operation `assets.status` returns progress and the ids of loaded, failed and skipped assets.

## 2. Input System (`src/systems/input.ts`)

- **Typed actions:** `moveUp`, `moveDown`, `moveLeft`, `moveRight`, `confirm`, `cancel`, `pause`, `primary`, `secondary`.
- **Devices:** Keyboard, mouse buttons, Gamepad API (buttons + axes with deadzone threshold), touch regions, and programmatic injection.
- **Rebinding:** Persisted via `SaveSlot` (`starter_keybinds_v1`). `resetBindings()` restores defaults.
- **Deterministic replay:** `startRecording()` / `stopRecording()` produces a Zod-validated `InputRecording` (`{ schemaVersion, seed?, events }`); `startReplay(recording)` reproduces identical per-tick `pressed` / `justPressed` / `justReleased` states.
- **Bridge ops:** `input.inject`, `input.bindings`.

## 3. UI Kit & Screens (`src/ui/uiKit.ts`, `src/ui/screens.ts`, `src/style.css`)

- **Theming:** Styled exclusively via CSS variables (`--ui-bg`, `--ui-surface`, `--ui-border`, `--ui-text`, `--ui-muted`, `--ui-accent`, `--ui-accent-text`, `--ui-danger`, `--ui-radius`, `--ui-font`, `--ui-text-scale`) with neutral defaults.
- **Focus navigation:** `FocusGroup` supports keyboard (`ArrowUp`/`ArrowDown`, `Home`/`End`, `Enter`/`Space`, `Escape`) and Gamepad navigation via `InputManager`.
- **Screen updates:** `ScreenManager` rebuilds the screen when the scene changes. Starting or finishing a fade leaves the mounted screen and its keyboard focus unchanged.
- **Components:** `createButton`, `createSlider`, `createToggle`, `createSelect`, `TooltipManager`, `DialogManager`, `ToastManager`.
- **Screens:** Title, Pause, Settings (audio bus sliders, mute, test sound, interactive keybinds, reduced motion, colorblind palette, text scale, high-contrast focus, fullscreen), Ending, and Credits.

## 4. Audio Mixer & Trailer Tap (`src/systems/audioMixer.ts`, `src/dev/capture.ts`)

- **Buses:** `master`, `music`, `sfx`, `ui`, with all gains strictly clamped to `[0, 1]` and persisted via `SaveSlot` (`starter_audio_v1`).
- **Features:** Automatic music ducking (`triggerDuck` / `updateDuck`), crossfading music (`playMusic`), bounded one-shot pool with pitch/volume variation (`playOneShot`), procedural tone fallback (`playTone`), and `AssetManifest` indexing (`loadFromManifest` / `preloadAsset`).
- **Trailer MediaStream tap:** `AudioMixer.getMediaStream()` taps the post-master bus via `MediaStreamAudioDestinationNode`. `CanvasRecorder` (`src/dev/capture.ts`) muxes this audio track with `canvas.captureStream(60)` automatically in dev mode.
- **Bridge ops:** `audio.status`, `audio.setVolume`.

## 5. Camera 2D (`src/systems/camera.ts`)

- Target follow with configurable deadzone and framerate-independent lerp.
- World bounds clamping (accounts for zoom; centers cleanly if viewport exceeds bounds).
- Zoom clamping (`[minZoom, maxZoom]`), deterministic trauma-based shake (`SeededRng`), and inverse `screenToWorld` / `worldToScreen` helpers.
- Shake zeroes automatically when `reducedMotion` is enabled.

## 6. Tweens, Timers, Sequences & Particles (`src/systems/motion.ts`, `src/systems/particles.ts`)

- **Easings:** 12 standard easings (`linear`, `quad*`, `cubic*`, `sine*`, `backOut`, `bounceOut`) with `f(0)=0` and `f(1)=1`.
- **TweenManager:** Guarantees exact `to` value on completion; supports `delay`, `repeat`, `yoyo`, and `reducedMotion` snapping.
- **TimerManager & SequenceRunner:** Deterministic `after`, `every`, and sequential `wait`/`call` steps driven by `update(dt)`.
- **ParticleSystem:** Zod-validated `EmitterConfigSchema`, deterministic `SeededRng`, strict `maxParticles` cap, and `reducedMotion` suppression.

## 7. Game-Feel Helpers (`src/systems/gameFeel.ts`)

- **Hit-pause:** `triggerHitPause(duration)` + `consumeSimulationDt(dt)` freezes simulation cleanly while conserving elapsed time.
- **Screen flash, squash & stretch, number popups:** All driven by `update(dt)` with optional Canvas 2D draw helpers, and all respect `reducedMotion`.

## 8. Accessibility (`src/systems/accessibility.ts`)

- Persisted settings: `reducedMotion` (seeds from `prefers-reduced-motion` on first run), `colorblindMode` (`none`, `protanopia`, `deuteranopia`, `tritanopia`, `high-contrast`), `textScale` (`0.75`–`1.75`), and `highContrastFocus`.
- `applyAccessibilityToDocument()` pushes semantic colorblind-safe palette variables and data attributes onto `:root`.
- **Bridge ops:** `accessibility.get`, `accessibility.set`.

## 9. Multi-Slot Versioned Saves (`src/systems/saveSlots.ts`)

- Built on `KeyValueStore` from `src/engine/save.ts`.
- Zod-validated slot metadata, slot index, sequential typed migrations (`runMigrations`), `copySlot`, `deleteSlot`, `exportSlot` / `importSlot`, and `getLatestSlot`.
- **Bridge ops:** `saves.list`.
