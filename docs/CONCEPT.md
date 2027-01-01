# Concept: a sentient sword and a flood of dice

James signed off on this concept on Dec 31, 2026; the decisions still open are at the end. The player plays as a sentient sword, and the hook is **runaway exponential dice**: a handful of dice grows into thousands, millions and billions, then flows as a fluid of dice. Judging weights: fun 40%, originality 20%, polish 15%, visuals and audio 15%, replayability 10%. Public voting is based on trailers only.

## Who the sword is

A smith quenched a dying champion's last oath into a blade, and the oath kept thinking. The sword, called **Oath**, is the hero. It remembers that it swore something but not what, and every blow it lands shakes loose a **memory** in the shape of a die. When the blade shatters, the oath pulls the shards back to the anvil, which is why runs repeat. At the sealed throne at the top of the barrow, Oath has gathered enough memories to recall the whole oath.

**Hosts.** Adventurers carry Oath, and the player calls each one a **host**. The player picks one of 4 starters: a warrior, a thief, a ranger or a sorceress. Later hosts are generated from schema content: 4 base classes, a trait pool, name parts, rigged 2D look parts (head, body, cloak, palette), parry styles and gifts. These combinations give hundreds of hosts across many runs. Each host brings a class passive, and each starter adds one gift die or rune to Oath's pool. Oath keeps its dice and runes when hosts change.

**Tone and art.** Grim and brutal, like 1970s Frank Frazetta and Richard Corben paintings. All art is painted 2D, split into parts and animated with rigs in code. There is no pixel art.

## Core combat

Fights are turn-based (the twist James chose). Each turn Oath rolls its dice, and the player drags them between an **attack tray**, which resolves left to right, and a **parry tray**, which blocks the enemy's telegraphed blow. The player has one reroll per turn.

- **Host HP** is cheap and heals at campfires. Damage that gets past the parry tray hits the host.
- **Sword steel** is precious and hard to repair. Parrying moves blocked damage onto Oath's steel. Campfires don't repair steel; only rare forge events do.
- **Blade Heat.** Each point of steel lost adds heat to the next attack: `damage = base attack × (1 + 0.10 × heat)`, where `heat` is the steel lost since Oath's last attack. Oath spends all heat on its next attack and resets it to 0. For example, losing 3 steel makes the next attack deal ×1.3 damage.
- If host HP reaches 0, the run continues in Floor Mode. If steel reaches 0, Oath shatters and the run ends.

**Growing the dice.** Kills shake loose new dice, and a parry that blocks a whole blow adds one. Copy runes copy a neighbouring die, split runes turn one die into two, echo runes roll a die again, and growth runes add faces or pips.

**Blade sockets.** Oath has 4 sockets in the core build: **pommel** (passive), **crossguard** (triggers on parry), **edge** (triggers on attack) and **tip** (finisher). Energy flows from pommel to tip, so the order of runes changes the result. Grip and fuller sockets come later.

**Two ways to play, with no style picker.**
- **Loyal Blade:** keep one host alive to earn veterancy. Proposed ranks after 3, 6 and 9 fights survived: +1 hand size, +1 tray slot, and a class perk.
- **Soul-Drinker:** every host death gives Oath a Death Notch, and Oath inherits that host's class passive for the rest of the run as a **Ghost Trait**, with no cap.

**Floor Mode.** When a host dies, combat ends, Oath clangs to the floor, and the player loses that room's loot. Oath also loses what that host was giving it: its class passive, veterancy and tray bonus. Two or three generated adventurers approach, each showing HP, Ego, map drive, tray bonus and the trait Oath would inherit, and the player picks one.

**Willpower.** Each host has a map drive that picks the default path on the floor map: warriors head for fights, thieves for shops and chests, rangers for campfires and treasure, and sorceresses for shrines. Overriding the drive spends Willpower, which refills slowly. Ego is shown now and will be used by the later Will Clash.

## Engine facts for the dice flood

The renderer draws up to about **2,000 physical dice**; dice beyond that merge into a **dice fluid** with a count label. Results always come from the **seeded core math**, never from physics. Dice counts and damage use a **big-number type**, so 1e100 and beyond are fine.

## One run

Oath wakes at the anvil with **3 dice**, and the player picks a starter. A run has 9 floors in 3 acts, generated from room chunks: **Rust & Spark** (floors 1–3), **The Forge** (4–6) and **Singularity** (7–9). Most rooms are fights; others hold a campfire, forge, shrine or shop. After each won fight the player picks 1 of 3 runes. Each act ends with a keeper boss.

**Run economy.** Oath's dice pool and runes carry over between every fight and floor for the whole run, including Floor Mode. Whether the player wins or the blade shatters, the pool, runes, Ghost Traits and run currency reset at the end of the run. Only meta unlocks persist.

| Floor | 1 | 2 | 3 (boss) | 4 | 5 | 6 (boss) | 7 | 8 | 9 (final boss) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Minutes | 3 | 3 | 4 | 3.5 | 3.5 | 4.5 | 4 | 4 | 5 |
| Dice | 5 | 12 | 30 | 150 | 1,000 | 2,000+ | 1e6 | 1e9 | 1e12 and up |

Dice counts are targets for the end of each floor, to tune with `qa.simulate`. Around floor 6 the pile passes 2,000 and starts to flow as fluid.

**Endings (GameLord default; James can overrule).** After the final keeper falls, Oath pours its memories into the seal at the throne, and the hosts it remembers appear as painted memories. The player chooses one of two real endings, each with its own scene. If Oath **keeps the oath**, it stays to guard the throne forever. If Oath **breaks the oath**, it cools into ordinary steel and its hosts are laid to rest. If the steel reaches zero earlier, the shatter scene returns the shards to the anvil.

**The 30-minute path.** The floor times add up to 34.5 minutes. Expect about 4 to 8 hosts per run, which is 3 to 7 Floor Modes at about 30 seconds each, adding 1.5 to 3.5 minutes for a total of about 36 to 38 minutes. Each new host is a story beat and a chance to change the build. A host's death slows the run because the player loses loot, but the run goes on, and a first-time player also reads and learns as they play. Once the game has a QA adapter, `qa.playtime` checks the 30-minute gate, and timed playtests confirm it.

## Between runs

**Memory shards** earned during a run buy unlocks at the anvil: new runes, host traits, starting dice and room types. All 4 starters are open from the start. **Oath ranks** unlock after the first ending, and each rank makes runs harder. Seeded floors, generated hosts, rune offers and enemy mixes make runs differ. Keep it small: one currency, about 30 runes, 4 starters and 5 oath ranks.

## Why it is fun to watch

Viewers can follow the dice count as it jumps. Big moments read at a glance on the painted battlefields: a brutal kill, the first copy chain, Oath glowing hot after a desperate parry, the pile turning into fluid, and a final blow past a billion. In Floor Mode, three strangers stand over the blade, and the streamer can ask chat who should pick it up. Trailer beats, all in-game footage: the warrior lifts Oath with 3 dice, a parry chips the steel and heats the next attack, a copy rune doubles a tray, the warrior dies and a new host claims the sword, the pile becomes fluid, and the final blow floods the throne room.

## Scope for 28 days

**In:** everything described above, with 3 bosses, about 8 enemy types, about 30 runes, title, pause, ending and credits screens, and the trailer. **Cut:** hand-written quests for individual hosts, real-time combat, dialogue trees, multiplayer and online features.

| When | Milestone |
| --- | --- |
| Jan 1–4 | First playable slice (below) |
| Jan 5–11 | Dice resolver with big numbers, 4 sockets and runes, 4 starters, host generator, Floor Mode, veterancy, Ghost Traits, Willpower, 9 floors, first boss |
| Jan 12–18 | All enemies and bosses, about 30 runes, dice fluid, meta unlocks, QA adapter, first `qa.playtime` run; start Suspicion and mutiny if on schedule |
| Jan 19–24 | Balance with `qa.simulate`, runaway-math fuzzing, art and audio, timed playtests |
| Jan 25–28 | Polish, trailer, ZIP validation, submission before Jan 28, 9:59 PM PT |

Dice, runes, host parts, enemies and bosses are content entries with effect blocks, written through the `content.*` tools. Weighted tables supply host traits, gifts, rune offers, shop stock and enemy spawns, and `table.sample` checks their odds. `content.draft` can propose candidates with Gemini for a person to review before `content.promoteDraft`. `qa.simulate` compares balance changes on the same seeds.

## First playable slice

Title screen with Start and Settings; one floor of 4 to 5 rooms with a campfire; turn-based attack and parry with host HP, steel and Blade Heat; the warrior starter and one enemy type; painted, rigged 2D art for all of them; 3 starting dice that carry over between fights; a pick of 1 of 3 runes for the 4 sockets; one Floor Mode with a choice of 3 generated hosts; and Willpower for one map override. Leaving the last room opens a floor-clear screen. At zero steel, Oath shatters and a death screen offers Retry and Title.

## Stretch list

In priority order. S is under 1 day, M is 1–3 days, L is 4+ days.

| # | Feature | Cost | Why |
| --- | --- | --- | --- |
| 1 | Sensory escalation as dice counts climb | S | Cheap way to make the dice flood feel bigger in play and in the trailer |
| 2 | Micro-jackpots every turn | S | Gives ordinary turns a small payoff |
| 3 | Suspicion, mutiny and Infamy (week 3 or later) | M | Makes Ego matter: host suspicion leads to a Will Clash against Ego, with Thrall on a win and Oath thrown down on a loss |
| 4 | Enemies visibly roll dice | M | Matching an enemy's roll with a parry causes a clash, which adds a readable fight moment |
| 5 | Blade sockets for grip and fuller, and extra blade shapes (greatsword, twin daggers, flamberge, broken hilt) | M | Adds build variety; shapes are meta unlocks |
| 6 | Die surgery: paint faces, weld dice, crack dice into shards | M | Lets the player shape individual dice between fights |
| 7 | Endgame fantasies: monolith die, fluid avalanche, exploding hyper-dice, retrigger chains, vengeance parries | L | Gives each build a spectacular late game, but needs more math and balance work |
| 8 | Body-Hopper monster hijack | L | Lets the killer monster approach in Floor Mode as a candidate; needs monster hosts and new rules |
| 9 | Endless mode | S | Reuses the run after the ending for players who want more |
| 10 | Offline seeded "ghost blades" | M | Imitates rival swords without a server; the only async idea that fits the jam |
| — | Network async: sword ghosts, rival blades, global dice tide, World-Eater raid | Out of scope (L) | The entry is a ZIP judged live and must work offline |

## Ideas carried over from PIP

We will rebuild these ideas from the unfinished PIP — the Sword project and James's PIP vision doc from scratch, in our own words. No PIP code, art, prompts or docs go into this repo.

- Dice-driven combat with attack and parry trays, Hydra-style die copying, and big-number handling.
- **The sword outlives its carrier (rebuilt from scratch):** Oath keeps its dice and runes when a host dies, and the core adds Floor Mode.
- **Parried damage lands on the sword (rebuilt from scratch):** parrying moves blocked damage onto Oath's steel, and Blade Heat turns that loss into a stronger next attack.
- Host veterancy, taking traits from dead hosts, host Willpower and drives, and the four host classes.
- Sword sockets and runes, with positional order along the blade.
- The stretch ideas listed above that came from PIP, including die surgery, enemy dice and the endgame fantasies.

## Runaway-math risk

| Risk | Guardrail |
| --- | --- |
| Early snowball from a copy rune in act 1 | Copy runes are rare before floor 3, and copies per trigger are limited early |
| Ghost Traits have no cap and can multiply each other | Oath inherits each dead host's listed class passive once per death. When the same trait stacks, repeated copies add together; Ghost Traits cannot create new host deaths or trigger Floor Mode, and QA measures damage per floor against a Loyal Blade run |
| Blade Heat combined with other multipliers | Heat is linear, comes only from steel actually lost, and is spent on one attack. When steel reaches 0 the run ends, so heat cannot exceed 0.10 times the steel Oath has had. Repair events are rare |
| Enemy HP can't keep up, or one build trivializes bosses | Enemy HP follows its own exponential curve per floor, tuned so fights last several turns; bosses have phases or shields |
| Infinite loops or retrigger chains | Energy flows one way from pommel to tip; a die is copied or echoed at most once per step, and each turn has a trigger budget |
| Overflow in plain-number paths | Dice counts and damage use the big-number type; plain numbers hold only screen positions, drawn dice counts and small counters |
| Frame cost | At most about 2,000 dice are drawn; above a fixed threshold, the core rolls dice statistically in constant time |

**QA fuzz targets.** Run `qa.simulate` on seeds 1 to 1,000 with random and greedy policies, plus policies that force many host deaths or heavy parrying. Check that every turn resolves in bounded trigger steps and time; the same seed and choices give the same results; no value is negative, NaN or infinite; heat returns to 0 after every attack; a floor 3 or 6 boss is not beaten in one turn without a full engine of several matching runes; neither Loyal Blade nor Soul-Drinker wins almost every run; median dice counts stay near the curve; and no more than about 2,000 dice are drawn.

## Decisions still open for James

1. Blade Heat rate? Default: +10% per steel point lost, spent on the next attack.
2. Veterancy thresholds and rewards? Default: 3 ranks, at 3, 6 and 9 fights survived, giving +1 hand size, +1 tray slot and a class perk.
3. Should Ghost Traits have a cap? Default: no cap, with the fuzz checks above.
4. Can campfires repair steel? Default: no; only rare forge events repair it.
5. Are all 4 starters open from the start? Default: yes.
6. Can the killer monster pick up Oath? Default: deferred with Body-Hopper.
7. Keep-or-break ending? GameLord's default, which James can overrule: the player chooses, and both choices are real endings.
