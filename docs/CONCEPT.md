# Concept: a sentient sword and a flood of dice

Draft for James's sign-off, Dec 31, 2026. James locked the premise, a roguelike where you play as a sentient sword, and named the hook: **runaway exponential dice**. A handful of dice grows into thousands, then millions and billions, and finally flows as a fluid of dice. Judging weights used here come from the live site: fun 40%, originality 20%, polish 15%, visuals and audio 15%, replayability 10%. Public voting is based on trailers only.

## Who the sword is

A smith quenched a dying champion's last oath into a blade, and the oath kept thinking. The sword, called **Oath**, remembers that it swore something but not what. Every blow it lands shakes loose a **memory**, and each memory takes the shape of a die that rolls for the sword. When the blade breaks, the oath pulls the shards back to the anvil and reforges them, and the memories scatter. That is why runs repeat. At the sealed throne at the top of the barrow, Oath finally holds enough memories to recall the whole oath, and the ending shows what it decides.

## Core verb: how the sword fights

Fights are turn-based. Each turn the sword rolls its dice, and the player splits them between two trays:

- **Attack tray.** The dice resolve left to right, and their total is the damage dealt.
- **Parry tray.** The dice total blocks the enemy's telegraphed blow. Any damage the parry misses lands on the sword's own **edge**, its durability, so a weak parry hurts the blade itself.

The player drags dice between trays, chooses which enemy to strike, and can spend one reroll per turn on chosen dice. Enemies show their next move before the player commits, so each turn is a choice between damage and safety. Between fights, the sword moves from room to room on a floor map.

**Where new dice come from.** Kills shake loose new dice, and a parry that blocks a blow completely adds one. Runes set in the blade's sockets change how dice grow:

- **Copy runes** add copies of a neighbouring die when they roll high, and copied dice can copy again.
- **Split runes** turn one die into two smaller ones.
- **Echo runes** roll a die a second time and add the result.
- **Growth runes** raise a die's faces or pips, so each die counts for more.

Dice carry over from fight to fight within a run, so the pool keeps growing until the blade shatters or the run ends.

## Twists, all built around the dice flood

| Twist | How the sword acts | How the flood shows |
| --- | --- | --- |
| A. The blade that remembers (turn-based dice) | The sword rolls, splits and grows its own dice each turn | Dice pile up on the floor, then merge into a fluid |
| B. Thrown and recalled, dice on impact | Real-time throws and recalls; each hit rolls the sword's dice | Dice burst from each impact and scatter across the room |
| C. Borrowed hands | The sword possesses bodies that carry its dice; bodies burn out | Each body adds its own dice, and the pool stays with the sword |

**A. The blade that remembers.** The player plays the sword directly, with no wielder. Turn-based trays give the player time to set up copy and echo chains, and the payoff is watching a planned chain turn 20 dice into 20,000.

**B. Thrown and recalled, dice on impact.** The sword flies across the room in real time, and every hit rolls its dice pool for damage. This keeps fast motion on screen, but the player has less time to plan tray splits, and the dice engine becomes a damage roll behind the action.

**C. Borrowed hands.** Bodies act as lives and bring traits, and when a body dies the sword keeps its dice. It adds variety, but it needs many animated bodies and splits attention between the body and the dice.

**Recommendation: A.** The hook is the flood, and turn-based trays put the flood and the choices that cause it in the centre of the screen. Planning a chain and then watching it run is the fun (40%), and a sword whose memories are dice is an unusual premise (20%). Dice pouring into a fluid is a clear trailer image (visuals and audio, 15%). B is the fallback if James wants real-time action.

## Engine facts for the dice flood

- The renderer draws up to about **2,000 physical dice** on screen. Dice beyond that merge into a **dice fluid**, a flowing mass with a count label.
- Results always come from the **seeded core math**, never from physics. The dice on screen and the fluid only show results the core already decided.
- Dice counts and damage use a **big-number type**, so values of 1e100 and beyond are fine.

## One run

The title screen leads to the anvil, where Oath wakes with **3 dice**. A run has 3 acts of 3 floors, 9 floors in all, and the level generator builds each floor from room chunks. Most rooms are fights; others hold a forge, a shrine or a shop. After each fight the player picks 1 of 3 runes for the blade's sockets (4 at the start). A forge moves or removes runes, and a shrine trades edge for a stronger rune. Each act ends with a keeper boss.

**Rough dice-count curve** (typical pool at the end of each floor, to tune with `qa.simulate`):

| Floor | 1 | 2 | 3 (boss) | 4 | 5 | 6 (boss) | 7 | 8 | 9 (final boss) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Dice | 5 | 12 | 30 | 150 | 1,000 | 2,000+ | 1e6 | 1e9 | 1e12 and up |

In act 1 the player counts single dice. In act 2 the floor fills, and around floor 6 the pile passes 2,000 and starts to flow as fluid. In act 3 the fluid is the fight, and the count label climbs through millions and billions.

After the final keeper falls, Oath reaches the throne and pours every memory it gathered into the seal. The ending scene shows the oath it recalls and its choice to keep or break it, then the credits. If the edge reaches zero earlier, the shatter scene returns the shards to the anvil.

**The 30-minute path.** At about 3 to 4 minutes per floor, 9 floors and 3 bosses take roughly 32 to 40 minutes. A first-time player spends longer reading runes and loses some runs, so a first real ending should take well over 30 minutes. Once the game has a QA adapter, `qa.playtime` checks the 30-minute gate, and timed playtests confirm it.

## Between runs

**Memory shards** persist and buy unlocks at the anvil: new runes, new starting dice and new room types. Starting sets change the early game, for example 3 steady dice or 2 dice plus a copy rune. **Oath ranks** unlock after the first ending, and each rank adds a rule that makes runs harder. Seeded floors, rune offers and enemy mixes make runs differ. The meta layer stays small: one currency, about 30 runes, 3 starting sets and 5 oath ranks.

## Why it is fun to watch

The dice count is a score everyone can read, and viewers can watch it jump. Big moments read at a glance: the first copy chain, the moment the pile turns into fluid, and a final blow whose damage label runs past a billion. Rune picks give chat three clear options to argue about. Trailer beats for the 30 seconds of gameplay: Oath wakes with 3 dice, a parry saves the blade, a copy rune doubles a tray, the pile passes 2,000 and becomes fluid, a rune pick, and the final blow floods the throne room.

## Scope for 28 days

**In:** turn-based dice fights with attack and parry trays, copy, split, echo and growth runes, 9 floors in 3 acts, 3 bosses, about 8 enemy types, about 30 runes, physical dice up to about 2,000 and the dice fluid beyond, big numbers, meta unlocks, title, pause, ending and credits screens, and the trailer.

**Cut:** wielders and possession, real-time combat, dialogue trees, multiplayer and online features.

| When | Milestone |
| --- | --- |
| Jan 1–4 | First playable slice (below) |
| Jan 5–11 | Dice resolver with big numbers, runes, 9 floors, first boss, death and ending screens |
| Jan 12–18 | All enemies and bosses, about 30 runes, dice fluid rendering, meta unlocks, QA adapter, first `qa.playtime` run |
| Jan 19–24 | Balance with `qa.simulate`, runaway-math fuzzing, art and audio pass, timed playtests |
| Jan 25–28 | Polish, trailer capture and edit, ZIP validation, submission before Jan 28, 9:59 PM PT |

Dice, runes, enemies and bosses are content entries (`item`, `entity`, `ability`, `modifier`) with effect blocks, written through the `content.*` tools so the schema checks them. Weighted tables supply rune offers, shop stock and enemy spawns, and `table.sample` checks their odds. `content.draft` can propose candidates with Gemini, and a person reviews each one before `content.promoteDraft`. `qa.simulate` compares win rates and pick rates between balance changes on the same seeds.

## First playable slice

- Title screen with Start and Settings.
- One floor of 4 to 5 rooms, with a floor map for moving between them.
- Turn-based fights: roll, split dice between attack and parry trays, one reroll, resolve left to right.
- The sword starts with 3 dice, gains dice from kills, and shows its edge and dice count on the HUD.
- Physical dice drawn on screen for the small counts in this slice.
- One enemy type with a telegraphed attack.
- A pick of 1 of 3 runes after the first fight, including one copy rune, with one working socket.
- Clear: leaving the last room opens a floor-clear screen. Death: at zero edge the shatter scene plays, then a death screen offers Retry and Title.

## Ideas carried over from PIP

James allowed ideas and mechanics from the unfinished PIP — the Sword project to carry over as design ideas, rebuilt from scratch. No PIP code, art, prompts or docs go into this repo. These PIP ideas are reused:

- **Dice-driven combat** with attack and parry trays that resolve left to right.
- **Parried damage lands on the sword.** Damage a parry misses chips the sword's edge.
- **Sword sockets and runes**, including **positional rune order**, where a rune reads its neighbour.
- **Hydra-style die copying**, where a die adds copies of another die, as the main source of exponential growth.
- **The sword persists when its carrier dies.** Here the sword has no carrier, but the idea shapes the run loop: the blade shatters, the oath reforges it, and unlocks carry over.
- **Big-number handling** for dice counts and damage, rebuilt as a new type.

## Runaway-math risk

Exponential growth is the hook, so the risk is not large numbers but growth that breaks pacing or makes a run trivial.

| Risk | Guardrail |
| --- | --- |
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

## Open questions for James

1. Which twist: A (turn-based dice, recommended), B (real-time throws with dice on impact) or C (borrowed hands)?
2. Should dice carry over between fights, as proposed, or reset each fight and grow only through runes?
3. Should the sword ever have a wielder, or always fight alone?
4. Tone: grim and mythic, or dry and funny with the sword talking back?
5. Art style for the dice and fluid: pixel art, or painted shapes?
6. Run length: 9 floors at about 35 minutes, or fewer, longer floors?
7. Should the ending offer the oath choice, or one fixed ending?
