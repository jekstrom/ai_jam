
# PIP — the Sword: Technical Architecture — Tactile Million-Dice Engine

**Design Target:** Make players say *"how on earth does this run at 120 FPS with so many moving polyhedral dice?"* — while keeping `<100ms` hot-reload iteration speed during development.

*(Pairs with [GAME_VISION.md](./GAME_VISION.md), [STORYBOARD.md](./STORYBOARD.md), [SLICE2_DICE_PAYOFF.md](./SLICE2_DICE_PAYOFF.md), and [SLICE3_BLADE_FORGE.md](./SLICE3_BLADE_FORGE.md).)*

---

## 1. Locked Greenfield Stack (*Fastest Iteration, Native-Class Perf*)

- **App, Game Rules & Content:** **TypeScript + Vite** (`<100ms` HMR for rapid tuning of runes, hosts, Blade Board, shops, and audio).
- **Diegetic UI:** **HTML / CSS** (drag-and-drop parchment trays, Blade Board socketing, crisp serif tooltips, animated brass odometer).
- **Tier 1 Physics (`1 – 300` Hero 3D Dice):** **`@dimforge/rapier3d-compat`** — pre-built deterministic **Rust WASM** 3D rigid-body physics via `npm install`, giving real convex-hull polyhedra (`d4, d6, d8, d12, d20`) with zero Cargo/WASM build overhead.
- **Tier 2 Physics (`300 – 65,536` Simultaneously Moving Cascade Dice):** Pre-allocated **Structure-of-Arrays (SoA) `Float32Array` / `Uint32Array`** cellular falling-sand grid in TypeScript (`~1.5–3ms/frame` in V8 JIT, **zero allocations / zero GC**).
- **Tier 3 Settled Dune (`100K – 1B+` Dice):** **Stamp-and-Forget GPU `WebGLRenderTarget` FBO** (Color + Normal + Height/Depth) + GLSL **gemstone-sand ambient occlusion & dynamic torchlight shader** = **0 physics, 1 quad!**
- **3D/2.5D Battlefield Renderer:** **Three.js** orthographic 2.5D camera with **`InstancedMesh`** (1 single draw call per polyhedron shape: `d4, d6, d8, d12, d20`) and a custom oil-impasto / matcap shader reacting to emerald braziers, violet rifts, and molten Blade Heat.
- **Desktop / Steam Packaging:** **Tauri** (~10 MB native executable, Rust-based Steamworks integration when ready for release).

---

## 2. Why Naive Approaches Fail (and Why This Hits 120+ FPS)

1. **Plain HTML5 Canvas 2D:** CPU draw submission chokes around `2,000–5,000` rotated, shaded dice.
2. **Naive Full 3D Rigid-Body Stacking (`PhysX`, `Chaos`, `Rapier`, `Jolt`):** Stacking `50,000` live colliding polyhedra blows past `16ms` around `2,000–5,000` bodies — even in Unreal Engine 5.
3. **Why Our 3-Tier Hybrid Feels Like 1,000,000 Live Dice:**
   - Only **Tier 1 (`≤300`)** needs expensive convex-on-convex rigid-body resting contacts.
   - Only **Tier 2 (`≤50,000` simultaneously airborne/rolling)** runs fast heightfield/slope cellular particles — and renders in **≤5 GPU instanced draw calls total**.
   - Everything resting `>0.25s` graduates into **Tier 3 (Baked GPU FBO)** — so `50,000` or `50,000,000` settled dice cost **zero CPU and 1 textured quad**, while Jackpot Spills (Beat 3) and Titan Monolith Detonations (Beat 5) carve craters out of the baked FBO and burst fresh live Tier 2 3D polyhedra straight back into the air!

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ TypeScript + HTML/CSS (Instant <100ms Vite HMR)                         │
│ • Game rules: Dice, Runes, Blade Board, Hosts, Ghosts, Suspicion, Map   │
│ • Diegetic parchment UI: drag-drop trays, tooltips, shops, odometer     │
│ • Audio engine (WebAudio pentatonic pitch ladder + ElevenLabs SFX)      │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ Clean DiceSimBackend command API
                                ▼ + Zero-copy Float32Array buffers
┌─────────────────────────────────────────────────────────────────────────┐
│ Tier 1 + Tier 2 Dice Simulation Core ("src/sim/")                       │
│ • Tier 1 (1–300 Hero Dice): @dimforge/rapier3d-compat (Rust WASM 3D!)   │
│ • Tier 2 (300–65K Cascade): Pre-allocated SoA Float32Array sand grid    │
│ • Swap-ready: drop in custom Rust/Zig WASM or WebGPU Compute anytime    │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ Direct GPU buffer upload (0 allocations)
                                ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Three.js 2.5D Renderer ("src/render/")                                  │
│ • 1 InstancedMesh draw call per shape (d4 / d6 / d8 / d12 / d20)        │
│ • Orthographic camera + oil-impasto / emerald-violet-molten shader      │
│ • Tier 3 Baked WebGLRenderTarget dune (1M–1B settled dice = 1 quad!)    │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Zero-Allocation Data Contract (`DiceSimBackend`)

Keep the simulation strictly decoupled behind a flat typed-array interface from Day 1 so **Renderer, Rules, and UI never know or care** whether Tier 2 runs in TypeScript, Rust WASM, Zig WASM, or a WebGPU Compute Shader:

```ts
export const INSTANCE_STRIDE = 12; // 12 floats = 48 bytes per active die
// Packed layout per active instance:
// [0..2]  x, y, z          — world position
// [3..6]  qx, qy, qz, qw   — unit quaternion orientation (true 3D tumble)
// [7]     scale            — physical size (swells on high bonus pips / Monolith)
// [8]     colorPacked      — packed RGBA / family palette index
// [9]     shapeAndFace     — encoded polyhedron type (d4..d20) + painted/top face
// [10]    emissiveHeat     — molten Blade Heat / golden Jackpot glow (0..1)
// [11]    flags            — tier, seal glint, freshly split highlight

export interface DiceSimBackend {
  resetRoom(): void;
  spawnHeroDie(spec: HeroDieSpawn): number;
  spawnCascadeBurst(count: number, originX: number, originY: number, family: number, seed: number): void;
  eruptMatchingFromDune(count: number, face: number, minX: number, maxX: number): void;
  detonateDuneCrater(cx: number, cy: number, radius: number, burstCount: number): void;
  step(fixedDt: number): void;

  readonly activeCount: number;
  readonly activeInstances: Float32Array;   // Direct upload -> InstancedBufferAttribute
  readonly newlySettledCount: number;
  readonly newlySettled: Float32Array;      // Stamped ONCE into Tier 3 GPU FBO, then cleared
  readonly totalSettledInRoom: number;      // Drives Scatter/Mound/Dune/Tide/Avalanche tiers
}
```

### Zero-Regret WASM / WebGPU Upgrade Path
- **Start in TypeScript** (`@dimforge/rapier3d-compat` + flat `Float32Array` SoA sand) for instant `<100ms` HMR.
- **Only if profiling ever shows `step()` crossing `4ms`** at `100K+` *simultaneously airborne* dice: replace ONLY `Tier2SandSim.step()` behind `DiceSimBackend` with a ~400-line **Rust WASM** (`wasm-bindgen`), **Zig WASM**, or **Three.js WebGPU Compute Shader** — zero changes to rules, UI, shaders, or Three.js scene setup.

---

## 4. "How Does This Run So Smooth?" Engineering Guardrails

1. **Strict Zero-GC Hot Loop:** Zero `{}`, `[]`, `new Vector3()`, or per-particle closures inside `requestAnimationFrame` or `step()`. Pre-allocate all `Float32Array` / `Int32Array` pools and scratch math variables once at boot.
2. **Fixed-Timestep Simulation (`60 Hz`) + Interpolated High-Refresh Render (`120 / 144 / 240 Hz`):** Physics trajectories and bounce timing stay 100% deterministic across 60Hz laptops, Steam Deck, and 240Hz monitors.
3. **Hard Draw-Call Cap for Dice:** Maximum **5 `InstancedMesh` draw calls** (`d4, d6, d8, d12, d20`) for all active moving dice + **1 draw call** for the entire Tier 3 baked gemstone-sand dune.
4. **Tier 3 Baked Dune FBO Strategy:**
   - Maintain a high-res offscreen **Color + Normal + Depth** render target (`1920×1080` or canvas-matched).
   - Each frame, if `newlySettledCount > 0`, draw ONLY those `newlySettled` 3D dice into the offscreen FBO (incremental stamp, no clear!) and reset `newlySettledCount = 0`.
   - Composite the FBO **behind Layer 3 (rim-lit Hero & Enemies)** using a custom fragment shader that applies interior depth darkening (oil-painted dark-violet/emerald gemstone-sand gradient) and specular crest torch glints.
   - On `detonateDuneCrater` (Beat 5) or `resetRoom()`, mask/clear the FBO in a single GPU pass.
5. **Frame Budget Targets (`<5ms` total → 200+ FPS desktop, locked 60–90 FPS Steam Deck):**
   - Tier 1 Rapier3D (`≤300` bodies): `<0.6ms`
   - Tier 2 SoA Cellular Sand (`≤50,000` simultaneously moving): `<2.5ms`
   - Three.js GPU Instanced + Baked Dune Composite: `<1.5ms`

---

## 5. Greenfield Directory Blueprint

```text
src/
├── sim/
│   ├── types.ts              # DiceSimBackend interface & INSTANCE_STRIDE contract
│   ├── heroRapier.ts         # Tier 1: @dimforge/rapier3d-compat convex polyhedra (d4–d20)
│   ├── cascadeSand.ts        # Tier 2: zero-GC SoA Float32Array cellular falling-sand grid
│   └── diceSimManager.ts     # Coordinates Tier 1 -> Tier 2 -> Tier 3 handoff & craters
├── render/
│   ├── polyhedraGeo.ts       # Low-poly bevelled d4/d6/d8/d12/d20 meshes + UV/face maps
│   ├── diceShaders.ts        # Oil-impasto painterly matcap + emerald/violet/molten lighting
│   ├── bakedDuneFbo.ts       # Tier 3: stamp-and-forget WebGLRenderTarget + gemstone-sand shader
│   └── battleStage.ts        # Orthographic 2.5D Three.js scene (layers: crypt -> dune -> fighters -> dice)
├── game/
│   ├── bladeBoard.ts         # Spatial Pommel->Crossguard->Fuller->Edge->Tip circuit & Chassis
│   ├── hosts.ts              # Dual HP, Veterancy, Ego, Suspicion, Mutiny, Infamy, Ghost Traits
│   ├── diceCatalog.ts        # Base dice, Face Painting, Stamps, Chimera Welding, Fenced Dice
│   ├── pileTiers.ts          # Scatter/Mound/Dune/Tide/Avalanche thresholds & archetype payoffs
│   └── runEngine.ts          # Deterministic state machine & combat resolver (unit-tested)
├── ui/
│   ├── hud.ts                # Vertical Red/Blue bronze portraits, Attack/Parry trays, brass odometer
│   ├── bladeBoardUi.ts       # Interactive socket rewiring & live energy-pulse diagram
│   ├── shadyMarketUi.ts      # Die-Surgeon net painter, Dark Cauldron, Furnace, Async Fence
│   └── floorModeUi.ts        # Host death soul harvest & Floor Mode vessel selection
└── audio/
    └── soundEngine.ts        # ElevenLabs SFX + WebAudio pentatonic pitch ladder + 120ms hitstop
```

---

## 6. Engine Alternatives Reference (Why Others Were Deferred)
- **Godot 4 (`MultiMeshInstance3D` + Vulkan Compute):** Strongest native alternative if we ever decide to port post-vertical-slice for Steam/Steam Deck without Tauri.
- **Custom Pure Zig Engine (`SDL3 GPU` + `Clay` + `miniaudio`):** Great systems craft, but adds ~1–2 weeks of UI/font/animation plumbing upfront before gameplay iteration starts.
- **Unreal Engine 5:** Ruled out (2GB+ builds, slow 2D/UI iteration, high GPU floor).

---

## 7. Massively Single-Player Async Backend (Zero Netcode)
All async world features (Fallen Blades, Fenced Player Dice, Relay Anvil, World-Eater Boss HP) run on **tiny JSON payloads (`<1–2 KB`)** over a simple serverless REST endpoint (e.g., **Cloudflare Workers + D1/KV** or **Supabase**), keeping gameplay 100% pausable single-player with seamless offline NPC fallback.
