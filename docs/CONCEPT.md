# Concept: a sentient sword and a flood of dice

The player plays as a sentient sword, and the hook is **runaway exponential dice**: a handful of dice grows into thousands, millions and billions, then flows as a fluid of dice.

## Who the sword is

A smith quenched a dying champion's last oath into a blade, and the oath kept thinking. The sword, called **Oath**, is the hero. It remembers that it swore something but not what, and every blow it lands shakes loose a **memory** in the shape of a die. When the blade shatters, the oath pulls the shards back to the anvil, which is why runs repeat. At the sealed throne at the top of the barrow, Oath has gathered enough memories to recall the whole oath.

**Hosts.** Adventurers, called **hosts**, carry Oath. The player picks one of 4 starters: a warrior, a thief, a ranger or a sorceress. Later hosts are generated from schema content (4 base classes, traits, name parts, rigged head, body, cloak and palette parts, parry styles and gifts), giving hundreds of hosts across many runs. Each host brings a class passive, and each starter adds one gift die or rune to Oath's pool. Oath keeps its dice and runes when hosts change.

**Tone and art.** Grim and brutal, like 1970s Frank Frazetta and Richard Corben paintings. All art is painted 2D with rigs animated in code, not pixel art.

## Core combat

Fights are turn-based. Each turn Oath rolls its dice, and the player drags them between an **attack tray**, which resolves left to right, and a **parry tray**, which blocks the enemy's telegraphed blow. The player has one reroll per turn.

- **Host HP** is cheap and heals at campfires. Damage that gets past the parry tray hits the host.
- **Sword steel** is precious and hard to repair. Parrying moves blocked damage onto Oath's steel. Campfires don't repair steel; only rare forge events do.
- **Blade Heat.** Each point of steel lost adds heat to the next attack: `damage = base attack × (1 + 0.10 × heat)`, where `heat` is the steel lost since Oath's last attack. That attack spends all the heat.
- **Acid enemy.** The acid slime first appears on floor 3. Its attack removes steel directly, bypassing the host, and the parry tray can't block it. That steel loss also adds Blade Heat.
- If host HP reaches 0, the run continues in Floor Mode. If steel reaches 0, Oath shatters and the run ends.

**Growing the dice.** Kills shake loose new dice, and a parry that blocks a whole blow adds one. Copy runes copy a neighbouring die, split runes turn one die into two, echo runes roll a die again, and the face-growth runes below add or multiply faces. The core has two payoff moments:
- **Jackpot spill:** from floor 5, once per floor, three original dice whose rolls fall in the same sixth of their faces spill 12 extra dice per die in the pool. Only starting rolls count, so spilled dice can't trigger another jackpot.
- **Monolith die:** every run gives Oath one monolith die at the end of floor 5. It starts with the highest face count in the pool and collects further face growth into one enormous die. Once per fight the player can put it in the attack tray, where it resolves last and deals twice that tray's total to one target. The blast scatters dice only on screen; Oath keeps its pool.

**Growing faces.** Every die starts with 6 faces and can gain more without a cap. Face counts are big numbers in the schema. In Act 1, growth only adds faces; from The Forge, runes can multiply them, so face counts rise with dice counts. Default rates:
- **Pommel rune:** new dice enter the pool with the face count of the pool's median die.
- **Temper (crossguard):** a perfect parry adds 2 faces to each die that parried.
- **Whetstone (edge):** each die that hits gains 1 face, up to 3 per die per fight.
- **Crucible (tip, from floor 4):** a finisher doubles the faces on one die, once per fight.

The game draws dice as polyhedra up to d20, faceted gems from d21 to about d100, and spheres marked with the face count above that. A roll is a seeded uniform integer from 1 to the face count, computed in core math.

**Blade sockets.** Oath has 4 sockets in the core build: **pommel** (passive), **crossguard** (triggers on parry), **edge** (triggers on attack) and **tip** (finisher). Energy flows from pommel to tip, so the order of runes changes the result. Grip and fuller sockets come later.

**Two ways to play, with no style picker.**
- **Loyal Blade:** keep one host alive to earn veterancy. Proposed ranks after 3, 6 and 9 fights survived: +1 hand size, +1 tray slot, and a class perk.
- **Soul-Drinker:** every host death gives Oath a Death Notch, and Oath inherits that host's class passive for the rest of the run as a **Ghost Trait**, with no cap.

**Floor Mode.** When a host dies, combat ends, Oath clangs to the floor, and the player loses that room's loot. Oath also loses that host's class passive, veterancy and tray bonus. Two or three generated adventurers approach, each showing HP, Ego, Suspicion, map drive, tray bonus and the trait Oath would inherit, and the player picks one.

**Willpower and Suspicion.** Each host has a map drive that picks the default path: warriors head for fights, thieves for shops and chests, rangers for campfires and treasure, and sorceresses for shrines. Oath can whisper against that drive to choose another path. Each whisper costs Willpower, which refills slowly, and adds 1 Suspicion to that host. The host's portrait and every host preview card show Suspicion. The mutiny Will Clash, which uses Ego and Suspicion, and Infamy are stretch goals.

## Engine facts for the dice flood

The renderer draws up to about **2,000 physical dice**; dice beyond that merge into a **dice fluid** that flows like gem-colored sand, with a count label. Results always come from the **seeded core math**, never from physics. Dice counts, face counts, rolls and damage use a **big-number type**, so 1e100 and beyond are fine. Big pools are rolled in groups of dice with the same face count: each group is solved exactly below a size threshold and with a seeded normal approximation above it. Dice shown on screen still get individual results.

## One run

Oath falls into the barrow with **3 dice**, and the player picks a starter. A run has 9 floors in 3 acts, generated from room chunks: **Rust & Spark** (floors 1–3), **The Forge** (4–6) and **Singularity** (7–9). Most rooms are fights; others hold a campfire, forge, shrine or shop. After each won fight the player picks 1 of 3 runes. Each act ends with a keeper boss.

**Run economy.** Oath's dice pool and runes carry over between every fight and floor for the whole run, including Floor Mode. Whether the player wins or the blade shatters, the pool, runes, Ghost Traits and run currency reset at the end of the run. Only meta unlocks persist.

| Floor | 1 | 2 | 3 (boss) | 4 | 5 | 6 (boss) | 7 | 8 | 9 (final boss) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Minutes | 3 | 3 | 4 | 3.5 | 3.5 | 4.5 | 4 | 4 | 5 |
| Dice | 5 | 6 | 7 | 184 | 2,400 | 48,000 | 1e6 | 1e9 | 1e12 and up |
| Typical faces | 7 | 10 | 14 | 20 | 40 | 80 | 1e3 | 1e5 | 1e8 |
| log10 power band | 0.8–1.8 | 1.0–2.0 | 1.2–2.2 | 2.8–3.8 | 4.2–5.2 | 5.8–6.8 | 8.2–9.2 | 13.2–14.2 | 19.2 and up |

The table shows targets for the end of each floor, to tune with `qa.simulate`. A fight's power is roughly the number of dice times the average face rolled. Enemy HP scales on the same big-number curve, using the per-floor bands above. Two reference sequences set the pacing.

**Act 1: first death, first betrayal.** On floor 1, Oath falls and the player picks a host, then a first parry builds Blade Heat. On floor 2, a whisper against the host's drive raises Suspicion. On floor 3, the player reaches a crossroads fight against a bruiser that threatens the host and an acid slime that corrodes steel. In a typical first run the host dies on floor 3: Floor Mode opens, and Oath gains its first Death Notch and Ghost Trait. A host who survives keeps earning veterancy.

**Act 2: the dice payoff.** The Forge starts with about 7 dice. On floor 4 copy and split runes grow the pool to about 184. On floor 5 the first jackpot spill takes it to about 2,400, where dice begin to merge into sand. On floor 6 about 48,000 dice flood the room as sand, and the monolith blasts the pile apart to finish that act's boss. Singularity carries the pool through millions and billions.

**Endings (GameLord default; James can overrule).** After the final keeper falls, Oath pours its memories into the seal at the throne, remembers its hosts, and the player chooses one of two real endings. If Oath **keeps the oath**, it stays to guard the throne forever. If Oath **breaks the oath**, it cools into ordinary steel and its hosts are laid to rest.

**The 30-minute path.** The floor times add up to 34.5 minutes. Expect about 4 to 8 hosts per run, which is 3 to 7 Floor Modes at about 30 seconds each, adding 1.5 to 3.5 minutes for a total of about 36 to 38 minutes. A host's death slows the run because the player loses loot, but the run goes on. Once the game has a QA adapter, `qa.playtime` checks the 30-minute gate, and timed playtests confirm it.

## Between runs

**Memory shards** earned during a run buy unlocks at the anvil: new runes, host traits, starting dice and room types. All 4 starters are open from the start. **Oath ranks** unlock after the first ending, and each rank makes runs harder. Keep it to one currency, about 30 runes, 4 starters and 5 oath ranks.

## Why it is fun to watch

Viewers can follow the dice count as it jumps, and in Floor Mode the streamer can ask chat which stranger should pick up the sword. Trailer beats, all in-game footage: Oath falls onto the stone floor; the player picks the first host; a parry heats the blade and later acid eats into Oath's steel; the host dies, Oath clangs down and Floor Mode opens; the count climbs 7 → 184 → 2,400 → 48,000 dice as sand; the monolith blasts the pile apart and finishes the boss.

## Scope for 28 days

**In:** everything described above, with 3 bosses, about 8 enemy types including the acid slime, about 30 runes, menus and the trailer. **Cut:** hand-written quests for individual hosts, real-time combat, dialogue trees, multiplayer and online features.

| When | Milestone |
| --- | --- |
| Jan 1–4 | First playable slice (below) |
| Jan 5–11 | Dice resolver with big numbers, 4 sockets and runes, 4 starters, host generator, Floor Mode, veterancy, Ghost Traits, Willpower, Suspicion, acid slime, 9 floors, first boss |
| Jan 12–18 | All enemies and bosses, about 30 runes, jackpot spill, monolith die, dice sand, meta unlocks, QA adapter, first `qa.playtime` run; start mutiny if on schedule |
| Jan 19–24 | Balance with `qa.simulate`, runaway-math fuzzing, art and audio, timed playtests |
| Jan 25–28 | Polish, trailer, ZIP validation, submission before Jan 28, 9:59 PM PT |

Game content is written through the `content.*` tools as entries with effect blocks. Weighted tables supply hosts, rune offers, shops and enemy spawns, and `table.sample` checks their odds. A person reviews any `content.draft` candidates before `content.promoteDraft`, and `qa.simulate` compares balance changes on the same seeds.

## First playable slice

Title screen with Start and Settings; one floor of 4 to 5 rooms with a campfire; turn-based attack and parry with host HP, steel and Blade Heat; the warrior starter and one enemy type; painted, rigged 2D art for all of them; 3 starting dice that carry over between fights; a pick of 1 of 3 runes for the 4 sockets; one Floor Mode with a choice of 3 generated hosts; and one whisper that spends Willpower and raises Suspicion. Leaving the last room opens a floor-clear screen. At zero steel, Oath shatters and a death screen offers Retry and Title.

## Stretch list

In priority order. S is under 1 day, M is 1–3 days, L is 4+ days.

| # | Feature | Cost | Why |
| --- | --- | --- | --- |
| 1 | Sensory escalation as dice counts climb | S | Cheap way to make the dice flood feel bigger in play and in the trailer |
| 2 | Micro-jackpots every turn | S | Adds smaller rewards between the core jackpot spills |
| 3 | Mutiny and Infamy (week 3 or later) | M | At high Suspicion the host starts a Will Clash, rolling against its Ego: Oath wins a Thrall or is thrown down |
| 4 | Enemies visibly roll dice | M | Matching an enemy's roll with a parry causes a clash, which adds a readable fight moment |
| 5 | Blade sockets for grip and fuller, and extra blade shapes (greatsword, twin daggers, flamberge, broken hilt) | M | Adds build variety; shapes are meta unlocks |
| 6 | Die surgery: paint faces, weld dice, crack dice into shards | M | Lets the player shape individual dice between fights |
| 7 | Endgame fantasies: fluid avalanche variants, exploding hyper-dice, retrigger chains, vengeance parries | L | Adds spectacular late-game builds beyond the core jackpot and monolith |
| 8 | Body-Hopper monster hijack | L | Lets the killer monster approach in Floor Mode as a candidate; needs monster hosts and new rules |
| 9 | Endless mode | S | Reuses the run after the ending for players who want more |
| 10 | Offline seeded "ghost blades" | M | Imitates rival swords without a server; the only async idea that fits the jam |
| — | Network async: sword ghosts, rival blades, global dice tide, World-Eater raid | Out of scope (L) | The entry is a ZIP judged live and must work offline |

## Ideas carried over from PIP

We will rebuild these ideas from the unfinished PIP — the Sword project, James's PIP vision doc and his PIP storyboard from scratch. No PIP code, art, prompts or docs go into this repo.
- Dice-driven combat with attack and parry trays, Hydra-style die copying, growing face counts, positional blade sockets, and big-number handling.
- **The sword outlives its carrier** and **parried damage lands on the sword**, both rebuilt from scratch, along with Blade Heat and Floor Mode.
- The four host classes, veterancy, traits from dead hosts, Willpower, drives and Suspicion.
- The Act 1 sequence with the acid enemy, the dice payoff with the jackpot spill and monolith die, and stretch ideas such as die surgery and enemy dice.

## Runaway-math risk

| Risk | Guardrail |
| --- | --- |
| Early snowball from a copy rune in act 1 | Copy runes are rare before floor 3, and copies per trigger are limited early |
| Jackpot spill multiplies the pool by 13 | At most one jackpot per floor, none before floor 5; only the dice rolled at the start of a turn count, so copied or spilled dice can't chain jackpots |
| Monolith die doubles an attack on top of Blade Heat and Ghost Traits | One monolith per run, used at most once per fight, with a fixed ×2; it adds no dice and can't copy itself |
| Ghost Traits have no cap and can multiply each other | Each death adds that host's class passive once; repeated copies add together. Ghost Traits can't cause host deaths or trigger Floor Mode |
| Blade Heat combined with other multipliers | Heat is linear, comes only from steel actually lost to parries or acid, and is spent on one attack. Heat is limited by the steel Oath actually has, and repairs are rare |
| Face growth multiplies with dice count, or one build trivializes bosses | Enemy HP scales with dice count × average face on the same big-number curve; Whetstone and Crucible have per-fight limits; bosses have phases or shields |
| Infinite loops or retrigger chains | Energy flows one way from pommel to tip; a die is copied or echoed at most once per step, and each turn has a trigger budget |
| Overflow in plain-number paths | Dice counts, face counts, rolls, damage and enemy HP use the big-number type; plain numbers hold only screen positions, drawn dice counts and small counters |
| Frame cost | At most about 2,000 dice are drawn; above a fixed threshold, the core rolls groups statistically |

**QA fuzz targets.** Run `qa.simulate` on seeds 1 to 1,000 with random and greedy policies, plus policies that force many host deaths, heavy parrying, stacked face-growth runes, or a jackpot on every floor followed by the monolith. Check that every turn resolves in bounded trigger steps and time; the same seed and choices give the same results; no value is negative, NaN or infinite; heat returns to 0 after every attack; a floor has at most one jackpot, a fight at most one monolith strike, and acid never damages the host; Suspicion rises by 1 per overriding whisper and stays unchanged otherwise; a floor 3 or 6 boss is not beaten in one turn without a full engine of several matching runes; neither Loyal Blade nor Soul-Drinker wins almost every run; median dice counts stay near the curve; and no more than about 2,000 dice are drawn. Face checks:
1. The log10 of each die's face count stays within that floor's band (0.5 either side of the typical value in the table, with a separate wider band for the monolith).
2. Every roll is an integer from 1 to the die's face count, never NaN, Infinity or 0, and the same seed gives the same result.
3. No combination of face growth and dice count can one-shot the Act 3 boss before floor 7.
4. Aggregate and individual rolls agree statistically on a sample: their means and spread stay within a set tolerance.

## Decisions still open for James

The team will proceed on the defaults for items 1–7. They remain provisional until James replies.

1. Blade Heat rate? Default: +10% per steel point lost, spent on the next attack.
2. Veterancy thresholds and rewards? Default: 3 ranks, at 3, 6 and 9 fights survived, giving +1 hand size, +1 tray slot and a class perk.
3. Should Ghost Traits have a cap? Default: no cap, with the fuzz checks above.
4. Can campfires repair steel? Default: no; only rare forge events repair it.
5. Are all 4 starters open from the start? Default: yes.
6. Can the killer monster pick up Oath? Default: deferred with Body-Hopper.
7. Keep-or-break ending? GameLord's default, which James can overrule: the player chooses, and both choices are real endings.
8. Minimal Suspicion in the core? Default: yes, +1 per overriding whisper and displayed as described above.
9. Does acid add Blade Heat? Default: yes, because every point of steel lost adds heat.
10. Jackpot and monolith rules, and placing the first payoff in Act 2 (floors 4–6)? Default: the rules and floor placement above.
11. Face-growth rate? Default: the rates listed under Growing faces, with no cap.
