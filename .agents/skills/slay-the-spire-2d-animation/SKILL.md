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
| **`idle` (breathing loop)** | **Slay the Spire / Spine 2D** | Keep bone rotations subtle (**±4° to ±15°**). Drive life through rhythmic chest/torso rise (`2–5px`), staggered head/shoulder phase lag (`0.3–0.5 rad`), gentle weapon bob, and cloth/cape wave (mesh FFD or multi-segment chain). |
| **`attack` (strike/cleave)** | **Hybrid: Slay the Spire Lunge + Darkest Dungeon Key-Pose Swap** | **Do NOT bend rigid limbs 130°.** Instead: (1) brief `80–120ms` root coil-back (tiny skeletal anticipation within `±15°`), (2) **swap to a unified painted Attack Key Pose** (or smear pose) on impact frame + explosive root lunge (`+60–110px`), (3) spawn a bold painted **Slash / Spell VFX arc** + `60ms` hitstop freeze + micro camera shake, (4) spring smoothly back to `idle`. |
| **`hurt` (hit reaction)** | **Slay the Spire / Darkest Dungeon** | Instant `1-frame` root knockback (`-25 to -45px`), brief white/crimson **shader flash** (`60–90ms`), optional **painted Hurt Recoil Key Pose** held `120–180ms`, subtle squash-and-stretch + damped spring recovery back to `idle`. |
| **`die` (collapse)** | **Darkest Dungeon Key-Pose + Separate Prop Physics** | Brief stagger -> swap to **painted Fallen/Collapse Key Pose** (or 2-pose sequence: Stagger -> Fallen on floor) so anatomy, cape drape, and lighting stay 100% cohesive on the ground. Detach persistent props (e.g., **Pip the Sword**) onto an independent parabolic drop + bounce track so the weapon clatters and remains on the floor. |
| **`pickup` (wield weapon)** | **2-Pose Swap + Prop Socket Handoff** | Empty-handed `idle` -> brief painted **Kneel/Reach Key Pose** anchored to the floor weapon (`grab` event + `parry_clang` SFX) -> spring rise into weapon-equipped `idle` (`one-hand` or `two-hand`). |
| **Weapon Stances (`empty`, `one-hand`, `two-hand`)** | **Stance-Specific Base Art / Slot Swaps** | Never force a `one-hand` rigid arm across the torso with IK to fake `two-hand`. Author clean stance-matched arm/hand attachments (or stance base poses) so shoulders, elbows, bracers, and grip angles are anatomically true in every stance. |

---

## 2. Art Preparation & Slicing Rules (Zero "AI Part-Sheet Syndrome")

Never generate 18 disconnected body parts on separate canvases. Disconnected part sheets cause mismatched lighting, inconsistent skin tones, giraffe necks, and closed "sausage" end-caps.

### Step-by-Step Asset Pipeline
1. **Lock One Master Full-Body Painting First**:
   - Paint/generate the character in their **exact in-game neutral combat stance** (facing right, grounded boots, unified lighting, approved silhouette).
2. **Slice From the Unified Painting (Not Separate Part Sheets)**:
   - Extract layers from that single painting so lighting, brushwork, and skin tone match 100% across every seam.
   - **Paint hidden overlap bleed under every seam**—never paint closed rounded caps that protrude past cuffs/joints.
3. **Hide Seams Under Hardware & Clothing**:
   - Place pivots under natural occluders: **gold bracers** at wrists, **pauldron/strap** at shoulders, **collar/necklace/hair** at neck (never paste a long neck cylinder on top of the chest!), **belt/skirt** at hips, **boot cuffs** at knees/ankles.
4. **Separate the Weapon Socket Cleanly**:
   - Keep the weapon (`oath`/Pip) on a dedicated socket layer with a clean **front-fingers overlay (`hand_r_front`)** drawn *over* the hilt so the hand truly wraps around the grip rather than pasting the sword on top of or behind a flat fist.
5. **For Extreme Poses, Generate Unified Pose-Swap Sprites From the Master**:
   - Using the Master Idle painting as image-to-image / character reference, generate cohesive full-body Key Poses (`attack_strike`, `hurt_recoil`, `die_fallen`, `pickup_kneel`) with identical lighting, palette, and scale, matching ground baseline pixel-for-pixel.
6. **If Upgrading the Engine to True Continuous Bending (Vanillaware / Spine Pro)**:
   - Replace rigid quads on bare-skin limbs and cloth (cape, skirt, hair) with **triangulated 2D skinned meshes**:
     - Place a dense vertex loop across each elbow/knee crease with **50% parent / 50% child** smooth weight falloff (never 100/0).
     - Use an FFD lattice or 3–5 bone wave chain for flowing capes/hair.
     - Keep specular highlights diffuse near creases so brushwork never smears.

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
