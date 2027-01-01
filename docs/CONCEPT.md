# Concept: a sentient sword and a flood of dice

James approved the core concept and locked the design decisions in this document. The player plays as a sentient sword, and the hook is **runaway exponential dice**: a handful of dice grows into thousands, millions and billions, then flows as a fluid of dice.

## Who the sword is

A smith quenched a dying champion's last oath into a blade, and the oath kept thinking. The sword, called **Oath**, remembers that it swore something but not what, and every blow shakes loose a **memory** in the shape of a die. When the blade shatters, the oath pulls the shards back to the anvil, which is why runs repeat. It climbs the barrow to the sealed throne to recover that oath.

**Hosts.** Oath is carried by adventurers called hosts. The player picks one of 4 starters: a warrior, a thief, a ranger or a sorceress. Later hosts are generated from schema content (4 base classes, traits, name parts, rigged head, body, cloak and palette parts, parry styles and gifts), giving hundreds of hosts across many runs. Each host brings a class passive, and each starter adds one gift die or rune. Oath keeps its dice and runes when hosts change.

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
- **Monolith die:** every run gives Oath one monolith die at the end of floor 5. It starts with the highest face count in the pool and keeps gaining faces. Once per fight the player can put it in the attack tray, where it resolves last and deals twice that tray's total to one target. The blast scatters dice only on screen; Oath keeps its pool.

**Growing faces.** Every die starts with 6 faces and can gain more without a cap. Face counts are big numbers in the schema. Act 1 growth only adds faces; from The Forge, runes can multiply them. The rates are:
- **Pommel rune:** new dice enter the pool with the face count of the pool's median die.
- **Temper (crossguard):** a perfect parry adds 2 faces to each die that parried.
- **Whetstone (edge):** each die that hits gains 1 face, up to 3 per die per fight.
- **Crucible (tip, from floor 4):** a finisher doubles the faces on one die, once per fight.

The game draws dice as polyhedra up to d20, faceted gems from d21 to about d100, and spheres marked with the face count above that. A roll is a seeded uniform integer from 1 to the face count, computed in core math.

**Blade sockets.** Oath has 4 sockets in the core build: **pommel** (passive), **crossguard** (triggers on parry), **edge** (triggers on attack) and **tip** (finisher). Energy flows from pommel to tip, so the order of runes changes the result. Grip and fuller sockets come later.

**Sword guards.** Oath starts with a **plain guard**. Only two guaranteed forge events change it, so it doesn't flicker every time alignment moves. Every normal run gets its first change at the start of floor 4, about 12–15 minutes in.

| Event | Vow: chapel cross | Mixed: night-bird wings | Devour: coiled serpents |
| --- | --- | --- | --- |
| Start of floor 4 (The Forge) | +3 or higher | Above −3 and below +3 | −3 or lower |
| Start of floor 7 (Singularity) | +4 or higher | Above −4 and below +4 | −4 or lower |

At floor 7 the guard may change to a different ornate guard, and it never returns to plain. The ending card uses the final alignment and the same bands, but that last change is art only.

Each guard adds one small effect to the crossguard area:
- **Chapel cross:** each parry puts 1 less damage on steel, never below 0.
- **Coiled serpents:** damage that reaches steel builds double Blade Heat.
- **Night-bird wings:** Floor Mode shows 4 candidates instead of 3.

**Two ways to play, with no style picker.**
**Loyal Blade** keeps one host alive to raise that host to high levels. **Soul-Drinker** spends hosts: every host death gives Oath a Death Notch, and Oath inherits that host's class passive for the rest of the run as a **Ghost Trait**, with no cap. See Host levels and Ghost Traits below.

**Floor Mode.** When a host dies, combat ends, Oath clangs to the floor, and the player loses that room's loot. Oath also loses that host's class passive, level rewards and tray bonus. Two or three generated adventurers approach, each showing level, HP, Ego, Suspicion, map drive, tray bonus and the trait Oath would inherit, and the player picks one.

**Willpower and Suspicion.** Each host has a map drive that picks the default path: warriors head for fights, thieves for shops and chests, rangers for campfires and treasure, and sorceresses for shrines. Oath can whisper against that drive to choose another path. Each whisper costs Willpower, which refills slowly, adds 1 Suspicion to that host, and moves alignment by −0.5. The host's portrait and every host preview card show Suspicion. Mutiny and Infamy are stretch goals.

## Host levels and Ghost Traits

Hosts level from 1 to 20. Going from level L to L+1 costs **10 + 5 × (L − 1)** XP: 10 XP for level 2 and 1,045 XP in total for level 20. A won fight gives **8 + 4 × floor** XP, an elite gives double and a boss gives triple. Levels stop at 20.

| Check (4 fights per floor; boss replaces one fight on floors 3, 6, 9) | XP | Level |
| --- | --- | --- |
| First fight / first 3 fights | 12 / 36 | 2 (needs 10) / 3 (needs 25) |
| New host on floor 1, after 5 / 9 fights | 64 / 132 | 4 / 6 |
| New host on floor 3, after 5 / 9 normal fights | 104 / 204 | 6 / 8 |
| Whole run, end of floors 3 / 6 / 8 / 9 | 232 / 632 / 936 / 1,200 | 9 / 15 / 18 / 20 |

So level 2 comes after one fight, level 3 after three, and a host who survives the whole run reaches 18 on floor 8 and 20 on floor 9 (17 and 19 with only normal fights). Later hosts start higher: one beginning on floor 7 can reach levels 9–12 after 5–9 fights, above the usual 4–8.

**Rewards.** Every level gives +8% host max HP and heals the host by the full amount gained. Each level shows a grim level-up beat.
- Levels 4 and 12: +1 hand size. Levels 8 and 16: +1 tray slot.
- Levels 5, 10 and 15: class perk tiers I, II and III. Level 20: the class capstone.

| Class | Perks I / II / III | Capstone at 20 |
| --- | --- | --- |
| Warrior | Parry dice +10% / +20% / +30% | The first hit each fight that would kill the host leaves them at 1 HP |
| Thief | After every 4 / 3 / 2 won fights, gain 10% more dice | The first attack each fight copies its highest die |
| Ranger | Heal 10% / 20% / 30% of host max HP after a won fight | Once per floor, choose any path without spending Willpower |
| Sorceress | Blade Heat gives +12% / +14% / +16% per steel point | Once per fight, roll the attack tray twice and keep the higher total |

**Ghost Traits.** The tier depends on the host's level when Oath loses them:

| Host level | 1–4 | 5–9 | 10–14 | 15–19 | 20 |
| --- | --- | --- | --- | --- | --- |
| Ghost Trait | Faint, tier 1 (×1) | Tier 2 (×2) | Tier 3 (×3) | Tier 4 (×4) | Legendary (×5, and Oath also inherits the capstone) |

Soul-Drinker collects many weak traits; Loyal Blade risks having fewer traits but gets one huge trait from a host kept a long time. Floor Mode shows each candidate's level. Candidates on later floors start at level **1 + floor(floor number / 2)**.

## Engine facts for the dice flood

The renderer draws up to about **2,000 physical dice**; dice beyond that merge into a **dice fluid** that flows like gem-colored sand, with a count label. Results always come from the **seeded core math**, never from physics. Dice counts, face counts, rolls and damage use a **big-number type**, so 1e100 and beyond are fine. Big pools are rolled in groups of dice with the same face count: each group is solved exactly below a size threshold and with a seeded normal approximation above it. Dice shown on screen still get individual results.

## One run

Oath falls into the barrow with **3 dice**, and the player picks a starter. A run has 9 floors in 3 acts, generated from room chunks: **Rust & Spark** (floors 1–3), **The Forge** (4–6) and **Singularity** (7–9). Most rooms are fights; others hold a campfire, forge, shrine or shop.  After each won fight the player picks 1 of 3 runes. Each act ends with a keeper boss.

**Run economy.** Oath's dice pool and runes carry over between every fight and floor for the whole run, including Floor Mode. Whether the player wins or the blade shatters, the pool, runes, Ghost Traits, alignment, guard and run currency reset at the end of the run. Only meta unlocks persist.

| Floor | 1 | 2 | 3 (boss) | 4 | 5 | 6 (boss) | 7 | 8 | 9 (final boss) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Minutes | 3 | 3 | 4 | 3.5 | 3.5 | 4.5 | 4 | 4 | 5 |
| Forge event | — | — | — | Start: first guard | — | — | Start: second guard | — | — |
| Dice | 5 | 6 | 7 | 184 | 2,400 | 48,000 | 1e6 | 1e9 | 1e12 and up |
| Typical faces | 7 | 10 | 14 | 20 | 40 | 80 | 1e3 | 1e5 | 1e8 |
| log10 power band | 0.8–1.8 | 1.0–2.0 | 1.2–2.2 | 2.8–3.8 | 4.2–5.2 | 5.8–6.8 | 8.2–9.2 | 13.2–14.2 | 19.2 and up |

The table shows end-of-floor targets to tune with `qa.simulate`. A fight's power is roughly the number of dice times the average face rolled. Enemy HP scales on the same big-number curve, using the per-floor bands above.

**Act 1: first death, first betrayal.** Floor 1: Oath falls, the player picks a host, and a parry builds Blade Heat. Floor 2: a whisper against the host's drive raises Suspicion. Floor 3: a crossroads fight pairs a bruiser that threatens the host with an acid slime that corrodes steel. In a typical first run the host dies there, starting Floor Mode and giving Oath its first Death Notch and Ghost Trait.

**Act 2: the dice payoff.** The Forge starts with about 7 dice. Copy and split runes grow the pool to about 184 on floor 4; the first jackpot spill reaches about 2,400 on floor 5, where dice begin to merge into sand; on floor 6 about 48,000 dice flood in as sand, and the monolith blasts the pile apart to finish that act's boss. Singularity reaches millions and billions.

**The 30-minute path.** Floors total 34.5 minutes. About 4 to 8 hosts per run means 3 to 7 Floor Modes at about 30 seconds each, for about 36 to 38 minutes in total. Once the game has a QA adapter, `qa.playtime` checks the 30-minute gate, and timed playtests confirm it.

## Alignment and shrines

Alignment runs from **−10 (Devour)** to **+10 (Vow)** and starts at 0. Players see it in Oath's blade tint and whisper voice: cold silver toward Vow, red rust and hunger toward Devour. The exact number stays hidden.

A run has at least 9 shrines, one or more per floor, and the sorceress tends to head for them. Each shrine offers a good option (+1 to +3) and an evil option (−1 to −3). Each option changes alignment by the amount in parentheses:

| Shrine | Good option | Evil option |
| --- | --- | --- |
| Mercy | Spend 25% of Oath's dice to fully heal the host (+1) | Bleed the host to half HP for ×1.5 dice (−1) |
| Release | The host walks free with a blessing; Oath gets that host's Ghost Trait one tier higher and picks a new host in Floor Mode (+3) | Bind the host: overriding their map drive costs no Willpower, but each override adds 2 Suspicion instead of 1 (−2) |
| Altar | Give 1 steel to repair another shrine, which adds an extra shrine to the next floor (+2) | Sacrifice the host: Oath gets that host's Ghost Trait one tier higher and +50% dice (−3) |
| Forge-saint | Trade 25% of Oath's dice to repair 1 steel (+1) | Melt one rune to double the faces on one die (−2) |
| Whisper well | Spend 1 Willpower to set the host's Suspicion to 0 (+1) | Gain 2 Willpower; the host loses 1 Ego (−2) |

Each overriding whisper moves alignment by −0.5. Release and sacrifice apply only their shrine's change, and normal combat deaths are neutral. A released host leaves no Death Notch; a sacrificed host does. Raising a trait above Legendary leaves it at Legendary.

**Endings.** Oath's alignment at the sealed throne decides the ending. Each ending is a painted end card showing the guard for the final alignment, plus one line of narration.

| Alignment | Ending |
| --- | --- |
| +4 or higher | **Good:** Oath seals the throne and the last host walks free |
| −4 or lower | **Evil:** Oath takes the throne through the host, and the flood drowns the realm |
| Between | **Mixed:** Oath is sealed in the throne with the king, and the cycle waits |

**Reachability.** Four shrines of ±1, or two of ±2, reach either ending line. Whispers push only toward Devour (−0.5 each), which good shrines can offset. The generator places each floor's guaranteed shrine on a reachable path.

## Between runs

**Memory shards** earned during a run buy unlocks at the anvil: new runes, host traits, starting dice and room types. All 4 starters are open from the start. After the first ending, **Oath ranks** unlock harder runs. The three endings encourage replays; replayability is 10% of the judging score.

## Why it is fun to watch

Viewers can follow the dice count as it jumps, and in Floor Mode the streamer can ask chat which stranger should pick up the sword. Trailer beats, all in-game footage: Oath falls onto the stone floor; the player picks the first host; a parry heats the blade and later acid eats into Oath's steel; the host dies, Oath clangs down and Floor Mode opens; at a shrine, Oath chooses between healing the host and bleeding them for dice; the heated sword's old guard cracks off and a new guard grows; the count climbs 7 → 184 → 2,400 → 48,000 dice as sand; the monolith blasts the pile apart and finishes the boss; a quick flash shows the good and evil endings.

## Scope for 28 days

**In:** everything described above, with 3 bosses, about 8 enemy types, about 30 runes, menus and the trailer. **Cut:** hand-written quests for individual hosts, real-time combat, dialogue trees, multiplayer and online features.

| When | Milestone |
| --- | --- |
| Jan 1–4 | First playable slice (below) |
| Jan 5–11 | Dice resolver with big numbers, 4 sockets and runes, 4 starters, host generator, Floor Mode, host levels, Ghost Traits, Willpower, Suspicion, acid slime, 9 floors, first boss |
| Jan 12–18 | All enemies and bosses, about 30 runes, shrines and three endings, jackpot spill, monolith die, dice sand, meta unlocks, QA adapter, first `qa.playtime` run; start mutiny if on schedule |
| Jan 19–24 | Balance with `qa.simulate`, runaway-math fuzzing, art and audio, timed playtests |
| Jan 25–28 | Polish, trailer, ZIP validation, submission before Jan 28, 9:59 PM PT |

The `content.*` tools write game content as entries with effect blocks. Weighted tables supply hosts, runes, shops and enemies, and `table.sample` checks their odds. A person reviews any `content.draft` candidates before promoting them.

## First playable slice

Title screen with Start and Settings; one floor of 4 to 5 rooms with a campfire and a shrine; turn-based attack and parry with host HP, steel and Blade Heat; the warrior starter and one enemy type; painted, rigged 2D art for all of them; 3 starting dice that carry over between fights; a pick of 1 of 3 runes for the 4 sockets; one Floor Mode with a choice of 3 generated hosts; and one whisper that spends Willpower and raises Suspicion. Leaving the last room opens a floor-clear screen. At zero steel, Oath shatters and a death screen offers Retry and Title.


The slice spec, with fight rules, content and tasks, is in [SLICE.md](SLICE.md).

## Stretch list

In priority order. S is under 1 day, M is 1–3 days, L is 4+ days.

1. **Sensory escalation as dice counts climb (S):** cheap way to make the flood feel bigger.
2. **Micro-jackpots every turn (S):** adds small rewards between jackpot spills.
3. **Guard hints (S):** between forges, faint silver or rust on the current guard shows where alignment is heading.
4. **Mutiny, Thrall and Infamy (M, week 3 or later):** high Suspicion starts a Will Clash against Ego; Oath wins a Thrall or is thrown down, and either outcome moves alignment.
5. **Enemies visibly roll dice (M):** a matching parry causes a clash.
6. **Grip and fuller sockets; greatsword, twin daggers, flamberge and broken hilt shapes (M):** more builds, with shapes as meta unlocks.
7. **Die surgery (M):** paint faces, weld dice or crack dice into shards.
8. **Endgame fantasies (L):** fluid avalanche variants, exploding hyper-dice, retrigger chains and vengeance parries.
9. **Body-Hopper (L):** lets the killer monster appear in Floor Mode as a candidate host.
10. **Alignment-variant final boss (M):** changes the boss with alignment. **Endless mode (S):** reuses the run after the ending.
11. **Offline seeded ghost blades (M):** imitates rival swords without a server; the only async idea that fits.
- **Out of scope (L):** networked sword ghosts, rival blades, a global dice tide and a World-Eater raid, because the entry is a ZIP judged live and must work offline.


## Ideas carried over from PIP

We will rebuild these ideas from the unfinished PIP — the Sword project, James's PIP vision doc and his PIP storyboard from scratch: dice combat with attack and parry trays, Hydra-style copying, growing faces, positional sockets and big numbers; Blade Heat, Floor Mode, the four host classes, host levels, inherited traits, Willpower, drives and Suspicion; the Act 1 and dice-payoff sequences; and stretch ideas such as die surgery. **The sword outlives its carrier** and **parried damage lands on the sword** are also rebuilt from scratch. No PIP code, art, prompts or docs go into this repo.

## Runaway-math risk

| Risk | Guardrail |
| --- | --- |
| Early snowball from a copy rune in act 1 | Copy runes are rare before floor 3, and copies per trigger are limited early |
| Jackpot spill multiplies the pool by 13 | At most one jackpot per floor, none before floor 5; only the dice rolled at the start of a turn count, so copied or spilled dice can't chain jackpots |
| Monolith die doubles an attack on top of Blade Heat and Ghost Traits | One monolith per run, used at most once per fight, with a fixed ×2; it adds no dice and can't copy itself |
| Ghost Traits have no cap and can multiply each other; level-20 capstones add more multipliers | Each departing host gives Oath one trait at a tier from 1 to 5; repeated copies add together. Ghost Traits can't cause host deaths or trigger Floor Mode. Hosts stop at level 20, and each inherited capstone follows the same once-per-floor or once-per-fight limits as the original |
| Blade Heat combined with other multipliers | Heat is linear, comes only from steel actually lost to parries or acid, and is spent on one attack. Heat is limited by the steel Oath actually has, and repairs are rare |
| Coiled serpents double Blade Heat, on top of other multipliers | One guard at a time, fixed ×2, changed only at two forge events; heat still uses up steel and resets after the next attack. The chapel cross can't reduce steel loss below 0, and the wings add only one Floor Mode candidate |
| Face growth multiplies with dice count, or one build trivializes bosses | Enemy HP scales with dice count × average face on the same big-number curve; Whetstone and Crucible have per-fight limits; bosses have phases or shields |
| Infinite loops or retrigger chains | Energy flows one way from pommel to tip; a die is copied or echoed at most once per step, and each turn has a trigger budget |
| Overflow in plain-number paths | Dice counts, face counts, rolls, damage and enemy HP use the big-number type; plain numbers hold only screen positions, drawn dice counts and small counters |
| Frame cost | At most about 2,000 dice are drawn; above a fixed threshold, the core rolls groups statistically |

**QA fuzz targets.** Run `qa.simulate` on seeds 1 to 1,000 with random and greedy policies, plus policies that force many host deaths, heavy parrying, stacked face-growth runes, several inherited capstones, the coiled serpents guard with heavy parrying and acid hits, or a jackpot on every floor followed by the monolith. Check that turns resolve in bounded steps and time; the same seed and choices give the same results; no value is negative, NaN or infinite; heat returns to 0 after every attack; jackpots occur at most once per floor and monolith strikes once per fight; acid never damages the host; Suspicion and alignment change only as specified and alignment stays within ±10; floor 3 and 6 bosses aren't beaten in one turn without a full engine; neither play style wins almost every run; dice counts stay near the curve; and at most about 2,000 dice are drawn. Additional checks:
1. The log10 of each die's face count stays within that floor's band (0.5 either side of the typical value in the table, with a separate wider band for the monolith).
2. Every roll is an integer from 1 to the die's face count, never NaN, Infinity or 0, and the same seed gives the same result.
3. No combination of face growth and dice count can one-shot the Act 3 boss before floor 7.
4. Aggregate and individual rolls agree statistically on a sample: their means and spread stay within a set tolerance.
5. XP math is deterministic: the same sequence of fights always gives the same XP and levels, and no host can pass level 20.
6. Level-20 capstones combined with many Ghost Traits stay within bounded turns and don't one-shot bosses without a full engine.
7. Every completed Act 1 changes the guard at the start of floor 4; each forge picks the guard for the current alignment band, the guard never changes between forges or returns to plain, and steel loss is never negative.

## Locked decisions

James locked these decisions on Jan 1, 2027.

1. Blade Heat: +10% damage per steel point lost, spent on the next attack.
2. Host levels run from 1 to 20. Going from level L to L+1 costs 10 + 5 × (L − 1) XP, and a won fight gives 8 + 4 × floor XP (double for elites, triple for bosses). Every level gives +8% host max HP; hand size grows at levels 4 and 12, tray slots at 8 and 16, and class perks unlock at 5, 10, 15 and 20.
3. Ghost Traits have no cap. The tier bands are host levels 1–4, 5–9, 10–14, 15–19 and 20.
4. Campfires don't repair steel; only rare forge events and the forge-saint shrine repair it.
5. All 4 starters are open from the start.
6. The killer monster can't pick up Oath in the core game; that stays deferred with Body-Hopper.
7. The blade tint and whisper voice show alignment; the number stays hidden.
8. Alignment of +4 or higher gives the good ending, and −4 or lower gives the evil ending.
9. The game has a mixed ending for values between those lines: one painted end card and a narration line.
10. Each overriding whisper adds 1 Suspicion, shown on the host's portrait and preview card.
11. Acid damage to steel adds Blade Heat.
12. The jackpot spill starts on floor 5, once per floor, and adds 12 dice per die in the pool. Oath gets one monolith die at the end of floor 5, usable once per fight for a strike of twice the attack tray's total. The first dice payoff comes in Act 2.
13. Face counts have no cap. In Act 1, faces only grow by addition; from The Forge, runes can multiply them. Whetstone adds 1 face per hit, up to 3 per die per fight; Temper adds 2 on a perfect parry; Crucible doubles one die's faces once per fight; the pommel rune gives new dice the pool's median face count.
14. The guard forges happen at the start of floors 4 and 7.
15. At floor 4, +3 or higher gives the chapel cross, −3 or lower gives the coiled serpents, and anything between gives the night-bird wings.
16. At floor 7, using ±4, the guard can change to another ornate guard but never back to plain.
17. The chapel cross puts 1 less damage on steel per parry (never below 0), the coiled serpents double Blade Heat from steel damage, and the night-bird wings show 4 Floor Mode candidates.
