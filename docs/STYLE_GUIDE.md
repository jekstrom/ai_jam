# Style Guide

This guide sets the visual direction for the sentient-sword roguelike. The sentient sword is called **Pip**; it was formerly called Oath, and the art files and rig parts still use the `oath` name. All concept art uses the `dark_pulp_concept` preset in `content/assets/presets/dark_pulp_concept.json`.

Human art direction for the palette, lighting, and UI color cues was informed by viewing James's pre-jam storyboard (`/workspace/pip-reference/storyboard/`). No pre-jam image or text was copied into this repository or passed to any image model as a reference input.

## Visual direction

The game looks like a 1970s dark sword-and-sorcery paperback cover and painted fantasy magazine illustration, combining Frank Frazetta's heroic oil lighting, the lurid pulp drama of *Heavy Metal* and *Savage Sword of Conan*, and Richard Corben's gritty, sculpted anatomy.

- **Brushwork and light.** Use thick oil brushwork, heavy dark shadows, and eerie **emerald crypt firelight** bouncing off wet stone and hammered iron, balanced against warm torchlight and bronze rim highlights.
- **Anatomy and grit.** Give characters sculptural, muscular builds, scarred metal, worn leather, and real weight. Avoid sterile digital airbrushing, anime gloss, or cute proportions.
- **Bold pulp, stream-safe.** Keep the unapologetic 1970s pulp attitude and heroic skin, while covering breasts, groin, and buttocks with real armor, wraps, or cloth. Keep battle grit within pulp fantasy bounds so the game stays streamable on Twitch and YouTube.
- **Key gameplay visual cues.**
  - **Pip's crossguard eye:** a single large **black eye** with a faint violet glint and a thin violet rim, set in the center of the crossguard, alive and watchful, above **4 large rune sockets** running down the blade fuller. The sockets hold an emerald green, a crimson red, a sapphire blue and a violet gem, in that order from top to bottom, and etched runes run down the fuller between them.
  - **Pip's guards:** Pip starts with a **plain, simple crossguard** of dark iron with bronze end caps. The **night-bird wings**, **gothic chapel cross** and **coiled serpents** guards are later upgrades. Every guard has its eye seat in the same place, so the same black eye sits on all of them.
  - **Combat trays:** **crimson** for the Attack tray and **sapphire** for the Parry tray.
  - **Sword durability (Edge):** a vertical **blue steel** bar beside Pip's portrait.
  - **Dice escalation:** carved **bone dice** in early fights that multiply into mounds and finally surge as a **violet and emerald gemstone-sand** dune fluid.

## Core palette (`dark_pulp_concept`)

| Role | Hex | Notes |
| --- | --- | --- |
| Pitch shadow | `#0E0A0D` | Deepest crypt darks and falloff |
| Charcoal iron | `#241D22` | Forged steel, dark plate, shadows |
| Warm umber | `#3D281D` | Aged leather, wood, stone grime |
| Burnished bronze | `#8C532A` | Crossguard trims, buckles, warm metal |
| Sunbaked flesh | `#C78A5D` | Base skin midtone |
| Warm ochre | `#D8A14B` | Brass, torchlight, gold accents |
| Bone ivory | `#E8DEC4` | Early-fight bone dice and highlights |
| Dried blood | `#5C1418` | Dark cloth, deep reds |
| Lurid crimson | `#B8222B` | Attack tray, capes, battle accents |
| Ember orange | `#E35B24` | Blade heat, forge sparks, fire rim |
| Deep sapphire | `#1C5AA6` | Parry tray, defensive runes |
| Bright blue steel | `#3A8CE8` | Vertical sword durability (Edge) bar |
| Tarnished steel | `#6E747A` | Blade steel, mail, iron plates |
| Emerald firelight | `#2FD17A` | Crypt braziers, rune glow, fluid crest |
| Bruised plum | `#481D4E` | Rogue and sorceress cloth, deep shadows |
| Radiant violet | `#9E3CE8` | The faint glint and rim of Pip's black crossguard eye, and dice-flood sand |

## Silhouette and 2D rig rules

In-game characters use Spine-style rigged 2D parts animated in code, not frame-by-frame sprite sheets. Concept art plans for that split from the start:

- **Facing and framing.** Show every character full-body, side-on or three-quarter view facing right, with clear margin around head, weapon, and feet.
- **Readable silhouette.** Each character reads at a glance from silhouette alone: Pip by its slim rune-socketed blade and black-eyed crossguard, Warrior by heavy shoulders and spiked pauldron, Thief by crouched poise and hooded plum cloak, Ranger by quiver, recurve bow, and ragged emerald cloak, Sorceress by crescent-horned headdress and flowing robes, Dark Knight by towering spiked plate and horned greathelm, and Goblin by hunched stance, oversized ears, and jagged cleaver.
- **Separable parts.** Keep shoulders, elbows, wrists, hips, and knees clear. Do not hide the back arm behind the torso or cross limbs over each other. Draw capes, hair, belts, pouches, and weapons as distinct shapes that an artist can cut onto separate layers later.
- **Shared sword design.** Pip is the hero of the game. Every hero concept that carries a sword holds Pip's exact blade, black crossguard eye with its faint violet glint, and four rune sockets.

## Modular 2D rig kit (random adventurers)

The Warrior, Thief, Ranger, and Sorceress are the four starting characters. Later in a run, Pip passes through many random adventurers, potentially hundreds. Every wielder concept follows one shared kit grammar so parts swap cleanly across characters:

- **Shared body types.** Build human wielders on three base body archetypes — **Heavy** (broad shoulders, thick trunk), **Lean** (athletic, balanced), and **Slight** (compact, wiry) — each in male and female versions, drawn at consistent head-to-body scale.
- **Consistent stance and sword grip.** Every wielder stands in a 3/4 view facing right, full body visible, with the right wrist forward at a matching grip angle and socket point for Pip.
- **Fixed joint pivots.** Align the same 12 core pivots across all body types: neck, left and right shoulders, left and right elbows, left and right wrists (right wrist holds the sword socket), pelvis/hips, left and right knees, and left and right ankles.
- **Swappable part slots.** Design gear as modular layers that snap onto any body type:
  1. Head and face
  2. Hair and headgear
  3. Torso armor or bodice/tunic
  4. Arm armor and pauldrons
  5. Leg armor, trousers, kilt, or boots
  6. Cloak or cape (back layer)
  7. Belt, pouches, and waist gear
  8. Class prop (quiver/bow, belt daggers, arcane focus, war horn/shield)
  9. Palette tint (skin, cloth, metal, and lurid accent swaps)
- **Readable starter silhouettes.** Even though the four starters share this modular kit, each starter keeps a distinct outer silhouette through its signature combination of body type, headgear, cloak, and class prop. See `docs/concepts/modular_kit_sheet.png` for the visual breakdown.

## Concept art workflow and storage

- **Unquantized concept art.** Concept pieces stay unquantized so the painterly oil brushwork remains intact. When we produce final in-game rig parts, we will use a dedicated runtime preset and run `art.process` and `art.check` against its target sizes and transparency rules.
- **Kept out of the shipped ZIP.** Promoted concept picks live under `docs/concepts/picks/` (with alternates under `docs/concepts/alts/`, key moments under `docs/concepts/moments/`, the lineup sheet at `docs/concepts/lineup.png`, and the modular kit sheet at `docs/concepts/modular_kit_sheet.png`) instead of `public/assets/art/`. Vite only bundles `public/` into `dist/` and the itch.io ZIP, so keeping concepts under `docs/concepts/` keeps the release package small while `art.promote` still records every pick in `content/assets/manifest.json` and `docs/AI_LOG.md`.

## Hero roster direction (updated after Warrior quality-bar review)

- **Warrior (kept as quality bar):** `docs/concepts/picks/warrior.png` — Heavy Male archetype; raw oil grit, heavy chiaroscuro, spiked pauldron, crimson cape.
- **Ranger (redone as Male Lean):** `docs/concepts/picks/ranger.png` — Lithe, agile, acrobatic male scout/hunter in a dynamic athletic stance, visibly lighter and faster than the Warrior, carrying a bow/quiver class prop and gripping Pip in his right hand.
- **Thief (redone as petite adult elfin woman):** `docs/concepts/picks/thief.png` — Petite adult woman with pointed elfin ears and fine adult facial structure in tight fitted dark leather, gripping Pip in her right hand.
- **Sorceress (redone as crimson pulp seductress):** `docs/concepts/picks/sorceress.png` — Busty crimson-clad 1970s pulp femme fatale in a bold, confident, stream-safe costume, gripping Pip in her right hand.
- **Generation path:** Hero redo renders use `art.generate` with `provider: "openai"`, `model: "gpt-6.3-astra"`, routing through OpenAI's Responses API `image_generation` tool (`gpt-6.3-astra -> gpt-image-2.6-sunburst`) so Astra plans and directs each render from the brief while recording both `driverModel` and `imageModel` in provenance sidecars.
