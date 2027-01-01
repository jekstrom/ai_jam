# Concept: a sentient sword and a flood of dice

James signed off on this concept on Dec 31, 2026. Open decisions are listed at the end. The player plays as a sentient sword, and the hook is **runaway exponential dice**. A handful of dice grows into thousands, then millions and billions, and finally flows as a fluid of dice. Judging weights used here: fun 40%, originality 20%, polish 15%, visuals and audio 15%, replayability 10%.

## Who the sword is

A smith quenched a dying champion's last oath into a blade, and the oath kept thinking. The sword, called **Oath**, remembers that it swore something but not what. Every blow it lands shakes loose a **memory**, and each memory takes the shape of a die that rolls for the sword. When the blade breaks, the oath pulls the shards back to the anvil, which is why runs repeat. At the sealed throne at the top of the barrow, Oath finally holds enough memories to recall the whole oath.

**Wielders.** Oath is the hero, and adventurers carry it; Oath keeps its dice pool and runes throughout. The player picks one of 4 starters: a warrior, a thief, a ranger or a sorceress. Each has a class perk, a parry style, a body HP value, and one gift die or rune that joins Oath's pool. Over many runs, hundreds of procedurally generated adventurers may pick up the blade.

**Tone and art.** The tone is grim and brutal, in the style of 1970s Frank Frazetta and Richard Corben paintings. All art is painted 2D, split into parts and animated with rigs in code. There is no pixel art.

## Core verb: how the sword fights

James chose twist A, **the blade that remembers**, and fights are turn-based. The player controls Oath's dice, and the wielder's perks and parry style change how they work. Each turn the sword rolls its dice, and the player splits them between two trays:

- **Attack tray.** The dice resolve left to right, and their total is the damage dealt.
- **Parry tray.** The dice absorb the enemy's telegraphed blow. Absorbed damage lands on Oath's **edge**, its durability. Damage that gets past the parry tray hits the wielder's body HP. Parrying therefore protects the wielder at a cost to the sword.

The player drags dice between trays, chooses which enemy to strike, and can spend one reroll per turn on chosen dice. Enemies show their next move before the player commits, so each turn is a choice between damage and safety. Between fights, the sword moves from room to room on a floor map.

**Where new dice come from.** Kills shake loose new dice, and a parry that blocks a blow completely adds one. Runes set in the blade's sockets change how dice grow:

- **Copy runes** add copies of a neighbouring die when they roll high, and copied dice can copy again.
- **Split runes** turn one die into two smaller ones.
- **Echo runes** roll a die a second time and add the result.
- **Growth runes** raise a die's faces or pips, so each die counts for more.

**The sword outlives its carrier.** When a wielder dies, the run continues. Oath falls to the floor and loses 10% of its maximum edge (proposed), and the player loses the current fight's rewards. In the next room, the player picks who claims Oath from 2 or 3 generated adventurers (default: 3), each shown with name, look, class, 2 traits (usually one boon and one flaw), parry style and gift. A dead wielder's gift die stays in Oath's pool as a **memory die**, because the blade remembers them. The run ends in defeat only when Oath's edge shatters.

The game builds each adventurer from schema content: 4 base classes, a trait pool, name parts, rigged 2D look parts (head, body, cloak, palette), parry styles and gifts. Combining these parts gives hundreds of wielders from a small set of art.

## Engine facts for the dice flood

- The renderer draws up to about **2,000 physical dice** on screen. Dice beyond that merge into a **dice fluid**, a flowing mass with a count label.
- Results always come from the **seeded core math**, never from physics. The dice and fluid on screen only show those results.
- Dice counts and damage use a **big-number type**, so values of 1e100 and beyond are fine.

## One run

The title screen leads to the anvil, where Oath wakes with **3 dice** and the player picks a starter. A run has 9 floors, in 3 acts of 3 floors, and the level generator builds each floor from room chunks. Most rooms are fights; others hold a forge, a shrine or a shop. After each fight the player picks 1 of 3 runes for the blade's sockets (4 at the start). A forge moves or removes runes, and a shrine trades edge for a stronger rune. Each act ends with a keeper boss.

**Run economy.** Oath keeps every die, memory die and rune for the whole run, including when a wielder dies. Each new wielder adds their gift to Oath's pool. Whether the player wins or the blade shatters, the dice, runes and currency from that run are discarded at the end, and only meta unlocks persist. The next run starts with 3 dice plus the chosen starter's gift.

**Rough dice-count curve** (typical pool at the end of each floor, to tune with `qa.simulate`):

| Floor | 1 | 2 | 3 (boss) | 4 | 5 | 6 (boss) | 7 | 8 | 9 (final boss) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Dice | 5 | 12 | 30 | 150 | 1,000 | 2,000+ | 1e6 | 1e9 | 1e12 and up |

The player counts single dice in act 1. Around floor 6, past 2,000 dice, the pile starts to flow as fluid, and in act 3 the count climbs through millions and billions.

**Endings (GameLord default; James can overrule).** After the final keeper falls, Oath reaches the sealed throne and pours every memory it gathered into the seal. The fallen wielders of that run appear as painted memories, and the player chooses one of two real endings, each with its own scene before the credits. If the player **keeps the oath**, Oath stays at the throne and guards it forever. If the player **breaks the oath**, Oath refuses that duty, the blade cools into ordinary steel, and the wielders who carried it are finally laid to rest. If the edge reaches zero earlier, the shatter scene returns the shards to the anvil.

**The 30-minute path.** At about 3 to 4 minutes per floor, 9 floors and 3 bosses take roughly 32 to 40 minutes. Expect about 4 to 8 wielders per run. Each new wielder is a story beat and a chance to change the build around their perk and gift. A wielder's death slows the run because the player loses rewards and must adapt, but the run continues. The edge penalty keeps deaths costly. A first-time player also spends time reading runes and learning, so the first clear should take at least 30 minutes and usually more. Once the game has a QA adapter, `qa.playtime` checks the 30-minute gate, and timed playtests confirm it.

## Between runs

Only meta unlocks persist between runs. **Memory shards** earned during a run buy unlocks at the anvil: new runes, wielder traits, starting dice and room types. **Oath ranks** unlock after the first ending, and each rank makes runs harder. Seeded floors, generated wielders, rune offers and enemy mixes make runs differ. The meta layer stays small: one currency, about 30 runes, 4 starters and 5 oath ranks.

## Why it is fun to watch

The dice count is a score everyone can read, and viewers can watch it jump. Big moments read at a glance: a brutal kill on a painted battlefield, the first copy chain, the moment the pile turns into fluid, and a final blow past a billion. When a wielder dies, three strangers stand over the blade, and the streamer can ask chat who should pick it up. Trailer beats for the 30 seconds of gameplay, all in-game footage of the painted, rigged art: the warrior lifts Oath with 3 dice, a parry chips the blade, a copy rune doubles a tray, the pile passes 2,000 and becomes fluid, the warrior dies and a new adventurer claims the sword, a rune pick, and the final blow floods the throne room.

## Scope for 28 days

**In:** 4 starters and generated wielders, turn-based dice fights with attack and parry trays, copy, split, echo and growth runes, 9 floors in 3 acts, 3 bosses, about 8 enemy types, about 30 runes, physical dice up to about 2,000 and the dice fluid beyond, big numbers, meta unlocks, title, pause, ending and credits screens, and the trailer.

**Cut:** hand-written quests for individual wielders, real-time combat, dialogue trees, multiplayer and online features.

| When | Milestone |
| --- | --- |
| Jan 1–4 | First playable slice (below) |
| Jan 5–11 | Dice resolver with big numbers, runes, 4 starters, wielder generator and handovers, 9 floors, first boss, death and ending screens |
| Jan 12–18 | All enemies and bosses, about 30 runes, dice fluid rendering, meta unlocks, QA adapter, first `qa.playtime` run |
| Jan 19–24 | Balance with `qa.simulate`, runaway-math fuzzing, art and audio pass, timed playtests |
| Jan 25–28 | Polish, trailer capture and edit, ZIP validation, submission before Jan 28, 9:59 PM PT |

Dice, runes, wielder parts, enemies and bosses are content entries (`item`, `entity`, `ability`, `modifier`) with effect blocks, written through the `content.*` tools so the schema checks them. Weighted tables supply wielder traits and gifts, rune offers, shop stock and enemy spawns, and `table.sample` checks their odds. `content.draft` can propose candidates with Gemini, and a person reviews each one before `content.promoteDraft`. `qa.simulate` compares win rates and pick rates between balance changes on the same seeds.

## First playable slice

- Title screen with Start and Settings.
- One floor of 4 to 5 rooms, with a floor map for moving between them.
- Turn-based fights: roll, split dice between attack and parry trays, one reroll, resolve left to right.
- Painted, rigged 2D art for the sword, one starter and generated wielders, the enemy and the dice.
- The sword starts with 3 dice plus the warrior's gift, keeps its dice between fights, and shows its edge, the wielder's body HP and the dice count on the HUD.
- One enemy type with a telegraphed attack.
- A pick of 1 of 3 runes after the first fight, including one copy rune, with one working socket.
- Wielder death: Oath loses 10% of maximum edge, keeps the dead wielder's gift as a memory die, and the player picks 1 of 3 generated adventurers in the next room.
- Clear: leaving the last room opens a floor-clear screen. Death: at zero edge the shatter scene plays, then a death screen offers Retry and Title.

## Ideas carried over from PIP

We will rebuild these ideas from the unfinished PIP — the Sword project from scratch. No PIP code, art, prompts or docs go into this repo.

- **Dice-driven combat** with attack and parry trays that resolve left to right.
- **Parried damage lands on the sword (rebuilt from scratch).** Damage the parry tray absorbs chips Oath's edge.
- **Sword sockets and runes**, including **positional rune order**, where a rune reads its neighbour.
- **Hydra-style die copying**, where a die adds copies of another die, as the main source of exponential growth.
- **The sword outlives its carrier (rebuilt from scratch).** Oath keeps its dice and runes when a wielder dies, and another adventurer picks it up. The four base classes are the same as in PIP: warrior, thief, ranger and sorceress.
- **Big-number handling** for dice counts and damage, rebuilt as a new type.

## Runaway-math risk

Exponential growth can break pacing or make a run trivial.

| Risk | Guardrail |
| --- | --- |
| Memory dice: each new wielder adds gifts and memory dice | Each wielder brings one gift, and the edge penalty limits how many wielders a run can lose |
| Early snowball: a copy rune in floor 1 or 2 floods act 1 | Copy runes are rare before floor 3, and copies per trigger are limited early |
| Enemy HP can't keep up, so late fights end in one turn | Enemy HP follows its own exponential curve per floor, tuned to sit just under the typical dice curve so fights last several turns |
| One build trivializes bosses | Bosses have phases or shields that need more than one turn, and no single rune copies without a roll condition |
| Infinite loops or retrigger chains | A die can be copied or echoed at most once per step, repeats never trigger repeats, and each turn has a trigger budget |
| Overflow in paths that use plain numbers | All dice counts and damage use the big-number type; plain numbers only hold screen positions and the drawn dice count |
| Frame cost when thousands of dice appear | At most about 2,000 dice are drawn; above a fixed threshold, totals come from statistical rolling in constant time instead of rolling each die |

**QA fuzz targets.** Run `qa.simulate` over a fixed seed range (for example seeds 1 to 1,000) with random and greedy policies, and check these invariants:

- Every turn resolves within a bounded number of trigger steps and a bounded time.
- The same seed and choices always give the same results.
- No dice count or damage value becomes negative, NaN or infinite in its big-number form.
- A boss on floor 3 or 6 is not beaten in one turn unless the run has a full engine of several matching runes.
- The median dice count per floor stays within a set band around the curve above.
- The drawn dice count never exceeds about 2,000, and results match whether or not the fluid is shown.

## Decisions still open for James

1. Does a dead wielder's gift die stay in Oath's pool? Default: yes.
2. Does the player pick the next wielder, or does the game assign one at random? Default: the player picks 1 of 3.
3. How much edge does Oath lose when a wielder dies? Proposed: 10% of maximum edge.
4. Are all 4 starters open from the start, or are some unlocked between runs?
5. Should the player choose at the throne to keep or break the oath? GameLord's default, which James can overrule: yes, with two real endings.
