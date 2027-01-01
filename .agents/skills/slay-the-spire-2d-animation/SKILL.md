---
name: slay-the-spire-2d-animation
description: Production workflow for animating painterly 2D characters in the style of Slay the Spire, Darkest Dungeon, and Vanillaware without paper-doll joint breaks. Use whenever designing, rigging, slicing, animating, or reviewing 2D combat characters (idle, attack, hurt, die, pickup, weapon stances).
---

# Slay the Spire × Darkest Dungeon 2D Painterly Animation Pipeline

Use this skill whenever creating, rigging, or animating painterly 2D combat characters (e.g., Frazetta/oil-painted heroes and enemies). It encodes the exact studio techniques used by **Mega Crit (*Slay the Spire*)**, **Red Hook (*Darkest Dungeon*)**, and **Vanillaware (*Dragon's Crown* / *Odin Sphere*)**—and prevents the classic "paper-doll sausage joint" failure mode.

---

## 1. The Cardinal Rule: Never Bend Rigid Cutouts Past ±20–25°

A rigid quad renderer (1 sprite per bone, no vertex skinning) **cannot** bend bare-skin limbs `60°–140°` without popping joints, exposing rounded "sausage" end-caps, or breaking lighting continuity.

Choose the right technique for each animation beat:

| Animation Beat | Studio Pattern | How to Execute |
| :--- | :--- | :--- |
| **`idle` (breathing loop)** | **Darkest Dungeon Multi-Layer Puppet Sliced From Unified Painting** | **Never squish the whole sprite as one flat image.** Slice **5–6 overlapping layers** directly from ONE unified idle painting (`hair_back`, `cloak_skirt`, `arm_offhand`, `arm_lead`, `legs`, `torso_head`) with `12–16px` feathered inward bleed tucked behind natural occluders (shoulders, pauldron, waist belt, collar). Animate each layer on **staggered sine phase lags** (`0.0`, `0.15`, `0.35`, `0.65`, `0.85`, `1.25 rad`) within strict **`±1°–5.5°`** rotation bounds while keeping `legs` grounded (`< 1px` foot slide) so **hair, cloak, arms, torso, and legs visibly breathe independently with ZERO seams**. |
| **`walk` (stride)** | **Darkest Dungeon 2-Bone Knee-Bend Gait** | **Never hop a static 1-piece leg block (causes "crab walk").** Split each leg into **2 hierarchical bones** (`thigh_back → shin_back`, `thigh_front → shin_front`) with hip pivots hidden behind the kilt/skirt and **knee pivots hidden behind fur boot cuffs**. Draw `thigh_front` + `shin_front` **ON TOP** of `thigh_back` + `shin_back`, pull wide combat hips slightly inward toward the walk axis, and drive a real Contact → Passing (foreground overlapping background!) → Push-off cycle with backward knee bend (`+36°–38°` during forward swing, zero forward knee hyperextension) and exact parent-child knee transforms. |
| **`attack` (strike/cleave)** | **Hybrid: Slay the Spire Lunge + Darkest Dungeon Key-Pose Swap** | **Do NOT bend rigid limbs 130°.** Instead: (1) brief `80–120ms` root coil-back, (2) **swap to a unified painted Attack Key Pose** (`attack_one_hand`, `attack_two_hand`, `attack_empty`) on impact frame + explosive root lunge (`+60–110px`), (3) spawn a **tapered razor-edge Slash Crescent / Arcane Blast VFX** + `60ms` hitstop hold, (4) spring smoothly back to layered `idle`. |
| **`hurt` (hit reaction)** | **Slay the Spire / Darkest Dungeon** | Instant `1-frame` root knockback (`-25 to -45px`), silhouette-masked offscreen (`source-in`) white→crimson **hit flash** (`60–120ms`), **painted Hurt Recoil Key Pose**, and damped spring recovery back to `idle`. |
| **`die` (collapse)** | **Darkest Dungeon Key-Pose Swap** | Brief hurt stagger → swap to **painted Fallen/Collapse Key Pose** lying horizontally on the floor plane with weapon resting beside the limp hand ("the host fell, Pip remains"). |
| **`pickup` (wield weapon)** | **2-Pose Swap + Glint VFX** | Empty-handed `idle` → painted **Kneel/Reach Key Pose** reaching for the floor weapon + cross-glint VFX → spring rise into weapon-equipped layered `idle` (`one-hand` or `two-hand`). |
| **Weapon Stances (`empty`, `one-hand`, `two-hand`)** | **Stance-Specific Unified Key Poses + Layered Idle Puppets** | Never force a `one-hand` rigid arm across the torso with IK to fake `two-hand`. Generate stance-specific unified idle & attack key poses (`idle_{one_hand,two_hand,empty}`, `attack_{one_hand,two_hand,empty}`) and slice a dedicated multi-layer idle puppet for each idle stance. |

---

## 2. Art Preparation & Multi-Layer Slicing Rules (Zero "AI Part-Sheet Syndrome")

Never generate 18 disconnected body parts on separate canvases. Disconnected part sheets cause mismatched lighting, inconsistent skin tones, giraffe necks, and closed "sausage" end-caps.

### Step-by-Step Production Pipeline
1. **Lock ONE Master Full-Body Idle Anchor Painting First (`idle_one_hand`)**:
   - Generate on a **flat uniform `#CCCCCC` light neutral gray background** with generous empty margins, zero ground shadow, and zero scenery.
   - **Silhouette Separation Rule**: Pose the anchor so **trailing hair**, **billowing cloak/skirt**, **offhand arm**, and **lead weapon arm** extend cleanly away from the torso and boots. Clean silhouette separation makes multi-layer slicing surgical with zero ghosting!
   - **Physique Hygiene**: If changing a character's physique (e.g., making a character slimmer), **do NOT pass the old bulky turnaround as `extraReferenceImages`** — image-to-image models inherit the reference's muscle bulk. Generate a clean text-anchored master first, inspect at 1:1, and derive all other 8 poses from THAT approved master.
2. **Generate All 8 Remaining Unified Key Poses From the Master Anchor**:
   - Pass the approved `idle_one_hand` anchor as `extraReferenceImages` for `idle_two_hand`, `idle_empty`, `attack_one_hand`, `attack_two_hand`, `attack_empty`, `hurt`, `pickup`, and `die` (for `die`, specify `"ONLY ONE SINGLE FIGURE lying collapsed horizontally"` so the model never superimposes a standing copy).
   - Extract clean transparent PNGs via **border flood-fill (`dist < 28 & chroma < 18`) + interior `#CCCCCC` pocket removal (`size >= 60px, diff < 16, chroma < 10`) + 2px gray-fringe un-premultiply despill**.
   - Normalize standing height (`480px`, `die` ~`244–280px`, `pickup` ~`420px`) and compute grounded `anchorX` from the median opaque pixels in the bottom 12% of the sprite (`anchorY = 0.985`).
3. **Render a Labeled 40px Pixel-Coordinate Grid Before Slicing**:
   - Never guess polygon masks or joint pivots! Render a 40px cyan/yellow coordinate grid over `idle_one_hand.png`, `idle_two_hand.png`, and `idle_empty.png` and inspect it at 1:1 to read exact pixel coordinates of neck nape, shoulders/pauldron, waist belt, hip cloak pin, and planted boots.
4. **Slice 5–6 Overlapping Darkest-Dungeon Idle Layers Directly From Each Unified Idle PNG**:
   - **Z-Order & Inward Bleed Rule (Mathematically Zero-Seam)**:
     - `hair_back` (`z=0`, behind torso): bleed `12–16px` inward behind neck/shoulders; pivot at nape of neck.
     - `cloak_skirt` (`z=1`, behind legs): bleed `14–16px` inward behind hip/belt/pauldron; pivot at cloak clasp or hip belt.
     - `arm_offhand` (`z=2`, behind torso when emerging from side): bleed `12–14px` behind shoulder; pivot at shoulder joint.
     - `arm_lead` (`z=3` behind torso if extended outward, or `z=5` on top if crossing chest in `two-hand`): bleed `12–14px` under shoulder cap/pauldron; pivot at shoulder joint.
     - `legs` (`z=4` or `z=2`, grounded below waist belt): bleed `10–14px` upward behind belt; pivot at planted feet `(anchorX * w, h * 0.985)`.
     - `torso_head` (`z=5` or `z=3`, on top of hair/cloak/legs/side-arms): keeps the full opaque belt/shoulders on top so breathing (`±3.4px` Y, `±1.6°`) and limb rotations (`±3°–5.5°`) can **never** expose a gap!
   - Keep each layer cropped to its tight opaque bounding box and store `{ id, relPath, z, x, y, w, h, pivotX, pivotY }` in `hybridPosePlayer.ts`.
   - Always promote via `node tools/cli.ts art.promote --input '{"id":"...","sourcePath":"...","targetPath":"...","overwrite":true,"recordAiLog":false}'` with `set -e` so every asset is verified and registered in `content/assets/manifest.json`.
5. **Render a 1:1 4-Frame Layered Idle Strip + 3-Stance Peak Excursion Strip**:
   - Composite the sliced layers at `t = 0.0s, 0.65s, 1.31s, 1.96s` over the real dark crypt backdrop (`crypt_bg.png`) and inspect at **1:1 full resolution** to confirm visible independent motion of hair, cloak, arms, torso, and grounded legs with ZERO seam splits or double-vision edges.

---

## 3. Timing & Juice Reference (Slay the Spire Combat Feel)

| Beat | Duration | Motion Curve & Juice |
| :--- | :--- | :--- |
| **Idle Loop** | `2.4s – 3.2s` | Smooth sine wave; torso `±3–5px` Y, head lags `0.35 rad`, cape lags `0.7 rad`. |
| **Attack** | `0.35s – 0.48s` | `0.00–0.10s` coil back (`-15px` X) → `0.10–0.16s` snap lunge (`+85px` X) + Key-Pose swap + Slash VFX → `0.16–0.23s` **hitstop hold** → `0.23–0.44s` spring return (`easeOutBack`). |
| **Hurt** | `0.28s – 0.36s` | `0.00–0.05s` snap knockback (`-35px` X) + white/red flash + Hurt Key-Pose → `0.05–0.14s` pain hold → `0.14–0.32s` damped recovery. |
| **Die** | `0.75s – 0.95s` | `0.00–0.20s` stagger + weapon `drop` event → `0.20–0.65s` collapse to Fallen Key-Pose while weapon arcs & bounces onto floor → hold fallen pose indefinitely with weapon gleaming on floor. |
| **Pickup** | `0.65s – 0.80s` | `0.00–0.32s` drop into Kneel/Reach Key-Pose → `0.36s` `grab` event (`parry_clang` SFX, `< 1px` weapon socket handoff) → `0.36–0.75s` rise & weapon flourish into equipped `idle`. |

---

## 4. Mandatory Visual QA Gate (Never Trust Tiny Thumbnails)

Before approving ANY character rig or animation, inspect **1:1 full-resolution (`>= 400px` tall) close-ups**—never rely solely on tiny `240px` contact sheets:

1. **Joint Seam Audit (1:1 Zoom)**:
   - Check neck-to-chest, both shoulders, both elbows, both wrists, waist/hips, and knees at **rest**, **peak attack**, **peak hurt**, and **fallen**.
   - **Auto-Fail Triggers**: any protruding rounded limb stump past a cuff/hand, any dark gap/notch at an elbow or shoulder, any floating/detached hand, any mismatched skin tone or lighting direction between torso and limbs, or any limb crossing unnaturally over the torso.
2. **Silhouette & Grounding Audit**:
   - Boots stay planted (`< 1px` slide on `idle`/`attack`/`hurt`/`pickup`); zero pixels clip below the floor line.
   - Weapon blade reads cleanly in open space (not hidden behind thighs) and grips sit inside the hand (with front fingers overlapping the hilt).
3. **Motion & Feel Audit**:
   - Play live in-game (at real viewport size) and verify transitions (`idle → attack → idle`, `idle → hurt → idle`, `idle → die`, `pickup → idle`) have zero pop, snappy impact readability, and cohesive Frazetta oil-painting quality.
