# Darkest Dungeon × Slay the Spire: 2D Skeletal Animation Deep Research & Reproducible Pipeline

This document synthesizes how **Red Hook Studios (*Darkest Dungeon*)** and **Mega Crit (*Slay the Spire*)** achieve painterly, high-impact 2D combat animation using **Esoteric Software's Spine 2D**, audits all 19 core techniques against our engine (`src/anim/`), and establishes a **reproducible 7-stage process** to take any character from approved concept art paintings (`docs/concepts/poses/<character>/`) to production in-game animation.

---

## Part 1: How *Darkest Dungeon* & *Slay the Spire* Actually Work

Both studios solved the exact same problem we face in **Pip — the Sword**: *how do you animate richly hand-painted 2D dark-fantasy illustrations with real weight, readable silhouettes, and visceral combat punch — without drawing 30+ frame-by-frame sprites per move?*

### Red Hook (*Darkest Dungeon*)
- **Two-mode architecture:**
  1. **Continuous Spine 2D Skeletons for `idle` and `walk`:** Chris Bourassa painted each hero in Photoshop with cleanly separated, **unoccluded** body-part layers (complete hidden shoulders, hips, knees, and cloaks painted behind occluders). Technical animators imported the layers into **Spine 2D**, bound continuous limbs/cloaks to **weighted triangle meshes**, used **2-bone IK** to keep boots planted during heavy marching walks, and layered subtle breathing + damped cloth lag.
  2. **Comic-Panel Heroic Stills + Camera Juice for `attack` and `hurt`:** Rather than forcing a walk rig to contort 150° into an awkward paper-doll swing, *Darkest Dungeon* snaps on the impact frame to a **bold, proportion-breaking comic-panel action pose**, zooms/shakes the camera, flashes the target, triggers **4–6 frames of hitstop freeze**, and fires additive blood/slash VFX sprites before snapping back to combat idle.

### Mega Crit (*Slay the Spire*)
- **Lean Spine 2D Skeletons + Root Motion + VFX:**
  1. **Living Idle Skeleton:** Each hero (`Ironclad`, `Silent`, `Defect`, `Watcher`) and monster runs a clean Spine `.json`/`.atlas`/`.png` skeleton with **mesh-deformed cloth/hair/cloaks**, rhythmic chest breathing, subtle weapon bob, and clean silhouette separation.
  2. **Root Lunge + Hitstop + Additive VFX for Combat:** Attack readability comes from **timing curves and VFX**, not 60-frame sword choreography: a crisp `80–100ms` anticipation coil back, explosive root lunge (`+60–110px`), **additive slash/fire/lightning VFX sprites**, `50–80ms` hitstop freeze, micro screen-shake, white hit flash, and spring recovery (`backOut` / damped spring).

---

## Part 2: Deep Dive on All 19 Core Animation Concepts (With Engine Audit)

### 1. 2D Skeletal Animation
Driving 2D artwork by animating an invisible hierarchy of mathematical transforms (**bones**) rather than redrawing every pixel per frame. Memory stays tiny (1 texture atlas per character), animation runs at native 60–144 FPS with smooth crossfade blending, and procedural effects (hit recoil, breathing, weapon swaps, physics) layer cleanly on top.
- **In our engine (`src/anim/`):** Implemented with zero-GC flat `Float32Array` world transforms in `solver.ts`.

### 2. Cutout Animation
The rigid subset of 2D skeletal animation where each body part is a solid, non-deforming image cutout pinned to a single bone (like paper dolls held together by brass brads).
- **Where it works:** Rigid armor plates, helmets, gauntlets, pauldrons, shields, boots, and **Pip the Sword**.
- **Where it fails:** Bare-skin knees, elbows, waists, flowing hair, and billowing cloaks — bending rigid cutouts past `±15°–20°` exposes rounded "sausage" end-caps or slices dark notches at creases.

### 3. Puppet Animation
The art-direction paradigm of turning one cohesive 2D illustration into an articulated stage puppet (mixing rigid cutouts for armor/weapons with soft weighted meshes for flesh/cloth). *Darkest Dungeon* and *Vanillaware* embrace puppet craft intentionally — dramatic silhouette poses, snappy timing, and layered depth rather than realistic rotoscoping.

### 4. Spine-Style 2D Animation
Esoteric Software's **Spine 2D** architecture — the industry standard behind both *Darkest Dungeon* and *Slay the Spire*. A character is split cleanly into:
- **Setup Pose (Bind Pose):** Neutral rest transforms of all bones, slots, and mesh vertices.
- **Skeleton Data (`.rig.json`):** Hierarchy, constraints (IK, transform, physics), slots, attachments, skins, sockets.
- **Animations (`.anim.json`):** Keyframed timelines modifying bone TRS, slot attachments, draw order, IK mix, and events.
- **Texture Atlas (`.atlas.json` + `.png`):** Packed body parts + VFX sprites rendered in a single GPU batch.

### 5. Rig / Skeleton
The complete hierarchical tree rooted at `root` (ground-floor contact point at `(0, 0)`) → `pelvis` → `torso` → `neck`/`head`, `shoulder`→`upper_arm`→`forearm`→`hand`, `thigh`→`shin`→`foot`, plus secondary chains (`cape_0..3`, `hair_0..2`).
- **Rule:** Every hero shares a consistent ground-contact `root` and standardized bone naming (`src/anim/rigSchema.ts`) so combat lunges, footstep events, and Pip's `sword_r` socket work identically across hosts.

### 6. Bone / Joint
A single 2D coordinate frame `(x, y, rotation, scaleX, scaleY, length, inheritRotation)`.
- A **joint** is the bone's origin `(x, y)` inside its parent's space (hip, knee, ankle, shoulder, elbow, wrist).
- In Spine/our engine, local transforms compose recursively top-down in topological order: $M_{\text{world}} = M_{\text{parent}} \cdot M_{\text{local}}$.
- **Crucial rule for natural occluders:** Always place joint origins *under* hardware or cloth (spiked pauldron over shoulder, fur boot cuff over knee, war belt/kilt over hips, leather bracer over wrist).

### 7. Slot / Attachment
- A **Slot** is a named placeholder attached to a bone that defines **draw order**, tint/alpha, and **blend mode** (`normal` vs `additive`). Only one attachment is visible in a slot at a time.
- An **Attachment** is the visual payload inside a slot: either a rigid **Region Attachment** (quad), a **Weighted Mesh Attachment** (deformable triangle mesh), or `null` (hidden).
- **Attachment Keyframing:** Animations can swap a slot's active attachment mid-clip (e.g., `hand_open` → `hand_grip` on `pickup`'s grab frame, or swapping `sword_blade` → `sword_smear` during the 2-frame attack apex).
- **Engine Gap to Close:** Add `slots` attachment-swap timelines and `blendMode` to `src/anim/rigSchema.ts` & `clipSchema.ts`.

### 8. Draw Order
The back-to-front rendering sequence of all slots.
- **Walk Cycle Critical Rule:** Foreground leg (`thigh_front` / `leg_front`) MUST sit above background leg (`thigh_back` / `leg_back`) in draw order so the near leg visibly crosses *over* the far leg at the Passing pose.
- **Dynamic Draw Order Keyframes:** Already supported in `ClipSchema.drawOrder` — lets a sword or offhand arm sweep behind the body on wind-up and in front of the chest on follow-through.

### 9. Skins
Named lookup tables mapping **Skin Placeholders** (abstract slot keys like `pauldron_r`, `cape`, `helmet`) to concrete attachments.
- Enables random adventurers in **Pip — the Sword** to share the exact same heavy/lean/slight skeleton and animations while swapping helmets, cloaks, pauldrons, and kilts cleanly (`RigSchema.skins`).

### 10. Mesh Deformation
Replacing a rigid 4-vertex rectangle with a **triangulated 2D polygon mesh** (`vertices`, `uvs`, `triangles`) fitted closely to the painted silhouette with dense interior edge loops along bending creases (knees, elbows, waist, cloak waves).
- **Why this fixes every artifact we saw:**
  - A **single continuous painted leg** (`thigh + knee + fur-cuffed boot`) deformed by a triangle mesh across `thigh` and `shin` bones **can NEVER split or show a gap at the knee**!
  - A **single continuous painted arm** (`bicep + elbow + bracer`) deformed across `upper_arm` and `forearm` **can NEVER expose a sausage end-cap at the elbow**!
  - A **single continuous crimson cloak** deformed across a 4-bone chain (`cape_0 → cape_1 → cape_2 → cape_3`) waves organically like heavy wool instead of swinging like a wooden board!
- **Engine Gap to Close:** Add `mesh` geometry + LBS vertex skinning to `rigSchema.ts`, `solver.ts`, `canvasRigRenderer.ts`, and `rigRenderer.ts`!

### 11. Weights / Skinning (Linear Blend Skinning — LBS)
Assigning normalized bone weights $\sum_k w_{v,k} = 1$ to each mesh vertex $v$. Each vertex stores its bind-pose local coordinates $\mathbf{p}_{v,k}$ in each influencing bone's space; every frame the solver computes:
$$\mathbf{P}_v(t) = \sum_{k} w_{v,k} \cdot \left( M_{\text{world}, b_k}(t) \cdot \mathbf{p}_{v,k} \right)$$
- **Studio Weighting Rules:**
  - Solid regions (shin/boot below knee, forearm below elbow): `100%` single bone so rigid armor/boots never rubber-bend.
  - Crease loops (knee cap, inner elbow, waist): smooth `75/25 → 50/50 → 25/75` gradient across 3 vertex rows so oil brushwork bends smoothly without pinching.
  - Cloak/hair ribbons: smooth overlapping falloff across `cape_0..cape_3` so waves flow continuously down the fabric.

### 12. Forward Kinematics (FK)
Animating a bone chain top-down by directly specifying joint rotations (`pelvis` → `torso` → `upper_arm` → `forearm` → `hand`).
- **Best for:** Expressive arcs (torso lean, head tilt, arm swings, overhead sword wind-ups, cape waves).

### 13. Inverse Kinematics (IK)
Solving bone rotations **bottom-up** so the tip of a 2-bone chain (`thigh` → `shin`, or `upper_arm` → `forearm`) reaches a target `(tx, ty)` using the analytical Law of Cosines:
$$\cos \theta_2 = \operatorname{clamp}\left(\frac{d^2 - L_1^2 - L_2^2}{2 L_1 L_2},\ -1,\ 1\right)$$
with explicit `bendDirection` (`+1` or `-1`, ensuring human knees **only bend backward** and elbows **only bend naturally**) and `mix` (`0..1` blend between FK and IK).
- **Best for:**
  1. **Grounded Foot Planting (Idle & Walk):** Pin `foot_ik_l` and `foot_ik_r` to `y = 0` during stance phase so boots have **mathematically 0.00px foot slide** while the pelvis dips and rises!
  2. **Two-Handed Sword Grip:** Pin the offhand `hand_l` IK target onto Pip's secondary hilt socket (`grip_l`) so both hands stay locked on the sword hilt through every breath and cleave!
- **Engine Gap to Close:** Add `kind: 'ik'` 2-bone runtime IK constraints to `rigSchema.ts` & `solver.ts`!

### 14. Physics Constraints
Spine 4.2-style damped spring-oscillator constraints attached to secondary bones (`cape_0..3`, `hair_0..2`, kilt tassels, belt chains).
- Instead of hand-keyframing cloak sway for every clip, a physics constraint reads the parent bone's **translation velocity & rotation delta**, applies **inertia**, **gravity**, **wind**, **spring stiffness**, and **damping**, and integrates smoothly at fixed dt:
  $$\dot{\omega} = -k(\theta - \theta_{\text{rest}}) - c\omega + F_{\text{inertia}} + F_{\text{wind}} + F_{\text{gravity}}$$
- **Result:** When the Warrior lunges forward to strike or recoils from a hit, his crimson cloak and wild dark hair **automatically whip backward with physical lag and settle naturally**!
- **Engine Gap to Close:** Add `kind: 'physics'` spring-damper constraints to `rigSchema.ts` & `solver.ts`!

### 15. Keyframes
Explicit authored values at specific timestamps (Contact, Down, Passing, Up for walk; Anticipation, Impact, Follow-through, Recovery for attack).
- **Golden Rule of 2D Animation:** Fewer, stronger keyframes with great spacing beat dense muddy keyframes. A great *Darkest Dungeon* / *Slay the Spire* attack uses **4–5 decisive keyframes**, not 30 evenly spaced ones!

### 16. Interpolation / Easing Curves
How values move between keyframes:
- **`stepped`**: Instant 1-frame snap — **essential** for *Darkest Dungeon* comic-panel impact holds, attachment swaps, and hit reactions!
- **`cubicIn` / `quadIn`**: Accelerating into a strike or gravity fall.
- **`cubicOut` / `quadOut`**: Explosive launch decelerating into a hold (lunge apex, knockback recoil).
- **`sineInOut`**: Organic looping motion (breathing, idle weight shift, cloth sway).
- **`backOut`**: Subtle elastic overshoot settling cleanly back into combat stance.
- **In our engine:** All 13 easing modes (`linear`, `quad/cubic/sine/back/bounce`, `stepped`) are already compiled to zero-GC switches in `solver.ts`.

### 17. Hitstop / Freeze Frames
Freezing the attacker & defender animation timelines for **40–90ms (3–6 frames at 60 FPS)** on the exact impact frame of a hit, while keeping micro screen-shake, white silhouette flash, and additive impact sparks alive.
- Sells heavy medieval steel impact immediately — makes a 4-keyframe Spine attack feel heavier than a 60-frame fluid animation without hitstop.
- **Engine Gap to Close:** Add built-in `triggerHitstop(seconds)` timer on `ClipPlayer` triggered automatically by `hit`/`impact` clip events.

### 18. Texture Atlas
Packing all character body-part PNGs (and VFX sprites) into one power-of-two/tight texture sheet with `2–4px` bleed padding and UV rect metadata (`SpriteAtlas`), so an entire character renders in **1 GPU draw call**.
- **Critical Padding Rule:** Always leave `>= 4px` transparent padding around every packed sprite region so linear filtering and mesh border sampling never bleed adjacent atlas pixels!

### 19. Additive Particles / VFX Sprites
Energy effects (Pip's slash crescent, ember sparks, violet arcane flame, rune glints, impact bursts) drawn with **additive blending** (`globalCompositeOperation = 'lighter'` in Canvas2D, `THREE.AdditiveBlending` in Three.js) on top of the character.
- Because black (`#000000`) adds `0`, painted VFX sprites glow luminously over dark oil brushwork without muddy alpha halos, bridging the gap across fast 2-frame weapon swings so the eye reads a fluid razor-sharp arc!

---

## Part 3: The Reproducible 7-Stage Pipeline ("Concept Art → In-Game Character")

Every character in **Pip — the Sword** (starting with **Warrior**, then Sorceress, Thief, Ranger, Goblin, Dark Knight) follows this exact reproducible 7-stage recipe:

### Stage 1 — Lock 6 Concept Art Pose Paintings (`docs/concepts/poses/<char>/`)
- Paint **`idle`, `walk`, `attack`, `pickup`, `hurt`, `die`** using `dark_pulp_concept` following `docs/STYLE_GUIDE.md` (1970s Frazetta / Heavy Metal / Savage Sword of Conan oil brushwork, emerald crypt firelight, exact Pip black-eye + 4-gem design).
- **Gate 1 (Human Sign-off):** Review all 6 paintings at 1:1 on the contact sheet (`<char>_poses_sheet.jpg`). Never proceed until silhouette, proportions, sword grip, and costume details are locked!

### Stage 2 — Generate Unoccluded Setup-Pose Parts Layout (Clean Neutral Bind Pose)
- **Never chop up a finished overlapping posed painting!**
- Using the approved `idle` & `walk` concept paintings as visual reference, generate clean, **unoccluded, separated neutral parts** on flat `#CCCCCC` backdrop — painted in **matching 1970s Frazetta oil style** with **100% consistent lighting**:
  1. **Continuous Leg Pair (`leg_front`, `leg_back`)**: Straight neutral 3/4 right-facing leg painted from **upper hip all the way down through the knee into a forward-right-pointing boot** — **BOTH boots pointing forward-right**, zero neighboring leg pixels, full rounded upper-thigh hip cap (tucked under kilt/skirt). `leg_back` darkened `12%` for natural depth!
  2. **Continuous Arm Pair (`arm_r` weapon arm, `arm_l` offhand arm)**: Straight-to-slightly-bent neutral arm from shoulder ball through elbow to bracer/fist — **zero overlap with torso or cloak**, ready for 2-bone mesh bending!
  3. **Core Body Layers**:
     - `torso_pelvis` (scarred torso + baldric + bronze war belt + fur-trimmed battle kilt/loin-drape — with ZERO stray arm or thigh pixels!)
     - `head` (clean head + neck extending 14px down behind collar — ZERO duplicated background hair!)
     - `pauldron_r` (separate spiked iron shoulder cap drawn OVER the right shoulder joint!)
     - `cloak_back` (full continuous tattered crimson cloak from shoulder clasp to ragged hem — 100% solid behind the body, zero notches!)
     - `hair_back` (flowing rear mane trailing behind head/neck — strictly clear of crown/face!)
     - `pip_sword` (razor-clean isolated sentient longsword Pip with purple-rimmed black eye + emerald/crimson/sapphire/violet gems, plus separate `hand_r_front` fingers overlay wrapping over the leather hilt!)
  4. **Action Key-Pose / Smear Attachments (Optional Darkest-Dungeon Impact Swap)**:
     - Clean alpha-extracted `attack_smear` / `hurt_recoil` / `die_fallen` / `pickup_kneel` full-body or weapon-smear attachments for ultra-punchy Darkest-Dungeon combat beats where appropriate.
- **Gate 2 (Parts Inspection):** Inspect every extracted part PNG at 1:1 over dark background (`#18141c`) to confirm zero gray halos, zero cut-off joints, and forward-right boot orientation.

### Stage 3 — Pack Texture Atlas + Author Sidecar (`tools/cli.ts art.pack`)
- Downscale parts uniformly with Lanczos to a consistent standing scale (`~480px` standing height).
- Pack into `public/assets/art/<char>/<char>_mesh_atlas.png` + `.json` with `4px` padding (`art.pack`).
- Record exact pixel pivots and child joint coordinates in `content/rigs/<char>.rig.json`.

### Stage 4 — Build Mesh-Skinned Skeleton + Constraints (`content/rigs/<char>.rig.json`)
- Define topological bone tree:
  - `root` → `pelvis` → `torso` → `neck` → `head` → `hair_0` → `hair_1`
  - `torso` → `cape_0` → `cape_1` → `cape_2` → `cape_3`
  - `torso` → `upper_arm_r` → `forearm_r` → `hand_r` (socket `sword_r`), plus `pauldron_r` (`copyRotation` mix `0.55` of `upper_arm_r`)
  - `torso` → `upper_arm_l` → `forearm_l` → `hand_l` (optional IK target `grip_l` for `two-hand`)
  - `pelvis` → `thigh_l` → `shin_l` → `foot_l` (back leg, IK target `foot_ik_l`, `bendDirection` backward!)
  - `pelvis` → `thigh_r` → `shin_r` → `foot_r` (front leg, IK target `foot_ik_r`, `bendDirection` backward!)
- Generate **triangulated LBS meshes** for `leg_back` (weighted to `thigh_l` + `shin_l`), `leg_front` (weighted to `thigh_r` + `shin_r`), `arm_r` (weighted to `upper_arm_r` + `forearm_r`), `arm_l` (weighted to `upper_arm_l` + `forearm_l`), `cloak_back` (weighted smoothly across `cape_0..3`), and `hair_back` (weighted across `hair_0..1`)!
- Attach **2-bone IK constraints** on both legs (`bendDirection` strictly backward — knees can NEVER invert!) and **Physics constraints** on `cape_0..3` and `hair_0..1`.
- Set exact draw order: `hair_back` → `cloak_back` → `arm_l` → `leg_back` → `torso_pelvis` (kilt occludes back hip!) → `leg_front` (crosses over back leg!) → `kilt_front` (occludes front hip!) → `head` → `arm_r` → `pip_sword` → `hand_r_front` → `pauldron_r` → `vfx_slash` (`blendMode: 'additive'`).

### Stage 5 — Author All 6 Clips (`idle`, `walk`, `attack`, `pickup`, `hurt`, `die`) Using Reference Concept Poses
- Match every clip's key silhouettes directly to the approved Stage 1 concept paintings:
  - **`idle` (2.6s loop):** Both foot IK targets locked at `y = 0` (`0.00px` foot slide); rhythmic `torso` rise (`+4px`), staggered `head` lag, gentle sword counterbalance, physics-driven cloak/hair breeze.
  - **`walk` (0.85s loop):** Classic 4-beat Darkest-Dungeon heavy march (**Contact → Down → Passing → Up**) driven by **foot IK arcs**! During stance, foot IK slides linearly backward along `y = 0` (planted solid on the flagstones); during swing, foot IK lifts in a smooth parabolic arc (`+36px` height) while **2-bone IK bends the knee naturally backward** and `leg_front` visibly crosses over `leg_back`! Counter-swinging arms, heavy `Down` weight dip (`-9px` pelvis), and physics-driven cloak trail!
  - **`attack` (0.48s):** `0.00–0.11s` deep anticipation coil (`cubicIn`) → `0.11–0.17s` explosive lunge + slash (`cubicOut`) + **additive VFX slash crescent** + **`hit` event triggering 65ms Hitstop** → `0.17–0.24s` comic-panel impact hold (`stepped`) → `0.24–0.48s` spring recovery (`backOut`).
  - **`pickup` (0.78s):** IK-driven kneel onto front knee (back shin drops to floor) → hand reaches down to Pip on `world` floor track → `grab` event (`parry_clang` SFX + `hand_open → hand_grip` attachment swap + `world → socket` handoff `< 1px`!) → rise into equipped idle.
  - **`hurt` (0.34s):** 1-frame snap knockback (`-36px`), `stepped` recoil tilt, white→crimson silhouette flash, physics cloak whip, damped recovery.
  - **`die` (0.90s):** Stagger → collapse to floor pose while Pip detaches onto `world` parabolic bounce track and rests gleaming beside the limp hand (*"the host fell, Pip remains"*).

### Stage 6 — Automated Property Tests & Visual 1:1 Close-Up QA Gate
- Run automated invariants (`tests/<char>Anim.props.test.ts`):
  - Zero NaN/non-finite transforms, finite LBS vertex positions, normalized vertex weights (`sum == 1.0 ± 1e-4`), zero foot penetration below `y = 0`, zero foot slide during `idle` and `walk` stance phases, `< 1px` `pickup` handoff, and all atlas parts present.
- Render and inspect **1:1 full-resolution (`>= 450px` tall) multi-frame strips + 2× zoomed joint close-ups** (head/crown, shoulder/pauldron, elbow, hip/kilt, knee/boot cuff, sword grip) across `idle`, `walk` (8 frames), `attack`, `pickup`, `hurt`, and `die`.
- **Zero-tolerance auto-fail checks:** backward-pointing foot, doubled head/hair, knee seam gap, inverted knee, upside-down sword grip, stray neighbor-limb pixels.

### Stage 7 — Live Browser Integration (`?spike=rig` & Crypt Combat) + Full Verification Gate
- Inspect live `1280×720` Chromium screenshots in both `?spike=rig&character=<char>` and live crypt combat (`combatStage.ts`).
- Run full repo gate (`lint`, `lint:toolchain`, `typecheck`, `schemas:check`, `content:validate`, unit/property tests, E2E, `package`), log in `docs/AI_LOG.md`, and push to `origin/master`.
