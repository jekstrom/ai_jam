---
name: slay-the-spire-2d-animation
description: Reproducible Spine-style 2D skeletal animation pipeline (Darkest Dungeon × Slay the Spire) with 2D LBS mesh deformation, runtime 2-bone IK, spring-damper physics constraints, hitstop, and additive VFX sprites. Use whenever creating, rigging, animating, or reviewing 2D combat characters from concept art.
---

# Darkest Dungeon × Slay the Spire: Reproducible 2D Animation Pipeline

Full architectural reference and 19-concept glossary: `docs/ANIMATION_ARCHITECTURE.md`.

---

## Non-Negotiable Architecture Rules

1. **Concept Art Paintings First, Neutral Parts Second:** Never chop up a finished overlapping posed painting (which causes missing occluded pixels, glitched neighbor limbs, and backward boots). Lock 6 concept paintings first (`idle`, `walk`, `attack`, `pickup`, `hurt`, `die`), then paint **unoccluded neutral Setup-Pose parts** matching the concept art.
2. **Weighted Triangle Meshes (LBS) for Continuous Flesh & Cloth:**
   - **Never split bare-skin knees, elbows, or heavy cloaks into rigid 4-vertex rectangles.**
   - Paint each leg (`thigh + knee + forward-right boot`), each arm (`upper arm + elbow + bracer`), the cloak, and trailing hair as **continuous sprites** and deform them with **2D Linear Blend Skinning (LBS) triangle meshes** weighted across their bone chains (`100%` on rigid boots/bracers, smooth `75/25 → 50/50 → 25/75` gradient across knee/elbow creases).
   - Keep rigid cutout quads ONLY for truly rigid hardware (pauldron, belt buckle, Pip's steel blade, helmet).
3. **Runtime 2-Bone IK for Grounded Feet & 2H Grip:**
   - Drive `thigh → shin` legs with **runtime 2-bone IK** (`kind: 'ik'`, `bendDirection` strictly backward so knees can NEVER invert).
   - Lock `foot_ik_l` / `foot_ik_r` to `y = 0` during `idle` and `walk` stance phases for **0.00px foot slide**.
   - Keep **BOTH boots pointing forward-right** and place `leg_front` above `leg_back` in draw order so the foreground leg visibly crosses over the background leg at the Passing pose!
4. **Spring-Damper Physics Constraints for Cloth & Hair:**
   - Drive `cape_0..3` and `hair_0..1` chains with **deterministic spring-damper physics constraints** (`kind: 'physics'`) so cloaks and hair automatically trail, whip on attacks/hurt, and settle naturally.
5. **Combat Juice (Hitstop + Stepped Impact Holds + Additive VFX):**
   - Use **4–5 decisive keyframes** with `stepped` holds on impact, **`triggerHitstop(0.065)`** (4 frames at 60 FPS), silhouette hit flashes, and **`blendMode: 'additive'`** VFX slash/spark sprites.

---

## Reproducible 7-Stage Character Workflow

1. **Stage 1 — Lock 6 Concept Art Paintings (`docs/concepts/poses/<char>/`):**
   - Generate `idle`, `walk`, `attack`, `pickup`, `hurt`, `die` with `dark_pulp_concept` following `docs/STYLE_GUIDE.md`. Get human approval on the 6-pose sheet before touching sprites or rigs.
2. **Stage 2 — Generate Unoccluded Neutral Setup-Pose Parts:**
   - Generate clean separated parts on `#CCCCCC` matching the approved concept art:
     - `leg_front` (continuous hip→knee→forward-right boot) + darkened `leg_back` (`0.86×` brightness, same forward-right boot orientation!)
     - `arm_r` (continuous shoulder→elbow→bracer+fist) & `arm_l` (continuous offhand arm)
     - `torso_pelvis` (torso + belt + kilt/skirt, zero arm/thigh pixels!) + `kilt_front` flap if needed to occlude hips
     - `head` (clean skull/face/neck, zero rear hair) + `hair_back` (strictly behind skull, zero crown/face!)
     - `cloak_back` (100% solid continuous tattered cloak behind body, zero arm notches!)
     - `pauldron_r` (rigid shoulder occluder)
     - `pip_sword` (isolated Pip with black-violet eye + green/red/blue/violet gems) + `hand_r_front` fingers overlay
     - `vfx_slash` (painted bright-on-black additive slash crescent)
3. **Stage 3 — Pack Texture Atlas (`art.pack`):**
   - Extract clean alpha (border flood-fill + interior `#CCCCCC` removal + 2px gray despill), scale uniformly to `~480px` standing height, pack with `>= 4px` padding into `public/assets/art/<char>/`.
4. **Stage 4 — Author Mesh-Skinned Rig (`content/rigs/<char>.rig.json`):**
   - Configure bones, LBS mesh geometry/weights, 2-bone leg IK constraints, spring-damper physics on cape/hair, slot draw order (`leg_front` over `leg_back`, kilt/belt over hips, pauldron over shoulder), and `additive` VFX slot.
5. **Stage 5 — Author All 6 Clips (`content/anims/<char>/*.anim.json`):**
   - `idle`: grounded IK feet, chest breath, head lag, physics cape/hair.
   - `walk`: true 4-beat Contact → Down → Passing (foreground over background!) → Up IK gait with backward knee bend, heavy weight dip, arm counter-swing, and physics cloak trail.
   - `attack`: anticipation coil → explosive lunge + additive slash VFX + `hit` event (65ms hitstop) → `stepped` impact hold → `backOut` recovery.
   - `pickup`: IK kneel → world→socket Pip grab (`< 1px` handoff) + `hand_grip` swap → stand.
   - `hurt`: 1-frame snap recoil + white/crimson flash + physics cloak whip + damped recovery.
   - `die`: stagger → collapse to ground while Pip drops onto independent world bounce track.
6. **Stage 6 — Property Tests & 1:1 Zoomed QA Gate:**
   - Assert normalized LBS weights, finite vertices, `0px` foot slide during stance, backward-only knee bend, and `< 1px` pickup handoff.
   - Inspect **1:1 8-frame walk strip** + **2× zoomed close-ups** of head/crown, pauldron/shoulder, elbow, kilt/hip, knee/boot cuff, both feet direction, and sword grip.
7. **Stage 7 — Live `1280×720` Chromium Verification & Push:**
   - Capture live frames in `?spike=rig&character=<char>` (`idle`, `walk` pass + stride, `attack`, `pickup`, `hurt`, `die`) and live combat room; run full verification gate, log in `docs/AI_LOG.md`, and push to `origin/master`.
