# PIP — the Sword: Full Game Vision, Stretch Ideas & Massively Single-Player Design

This document captures long-term vision ideas for expanding **PIP — the Sword** into a full **45–60 minute**, high-dopamine, deeply replayable roguelike built around the core hook: **you are a sentient cursed sword that rolls millions of dice.**

*(For near-term combat and archetype rework notes, see [DESIGN_IDEAS.md](./DESIGN_IDEAS.md).)*

---

## 1. Pushing "You Are The Sword" to Its Wildest Conclusion

In a full 45–60 minute run, your relationship with mortal wielders becomes the central mechanical and narrative drama — turning disposable heroes from flavor text into a tight, nasty risk-reward engine.

### 1.1 The Core Rule: Two Competing Health Bars
- **Host HP (Red) — *Cheap, Replaceable, Snowballing***
  - Heals easily at campfires and taverns.
  - **Host HP hitting 0 is NOT Game Over.** Your wielder collapses and you *CLANG* onto the dungeon floor, waiting for the next fool (or monster!) to pick you up.
  - **Why you still care:** Living hosts earn **Veterancy Ranks** (extra hand size, extra tray slots, passive multipliers, class perks) and carry your reputation. Losing a Rank-5 hero hurts.
- **Sword HP / Steel (Blue) — *Precious, Permanent, Lethal***
  - **Sword HP hitting 0 = YOU SHATTER (Game Over).**
  - Hard to repair (costs real Gold at a Smithy, or sacrificing dice/runes into a Forge).
  - Every time you place dice in the **Parry** tray to save your Host, **blocked damage hits YOU (Sword HP)** instead.

### 1.2 Three Competing Incentives (Protect vs. Harvest vs. Trade Up)
- **Path A — The Loyal Blade (*Protect One Champion*):**
  - Every room a single host survives grants **Veterancy** (e.g., `+15%` power per rank, `+1` Hand Size at Rank 3, `+1` Tray Slot at Rank 6, unlocked Master Stance).
  - Juggle Attack vs. Parry, taking calculated damage onto your steel to fuel **Blade Heat** (Sword HP lost via Parry multiplies your next Attack) and paying Smithies to keep your edge whole.
  - *Tradeoff:* Stronger veterans grow higher **Ego**, making them harder to override with Willpower on the map.
- **Path B — The Soul-Drinker (*Burn Through Hosts Like Fuel*):**
  - Whenever a host dies in your grip, you drink their dying spark:
    - Carves a permanent **Death Notch** into your blade (`+1` Willpower, permanent scaling bonus).
    - **Ghost Inheritance:** Permanently absorb **one of their Class Passives or Signature Traits** into the sword itself (e.g., let a Thief die → permanently remember `+1 Reroll`; let a Sorceress die → permanently remember `+1 Chaos face scaling`). By Act III you can wield 4 stolen class passives in the hands of a cheap Goblin.
  - Zero Parry guilt: dump 100% of your dice into red **Attack** and let your host face-tank everything.
  - *Tradeoff:* Replacement hosts start at Rank 0 (fewer tray slots, low HP, scuffed starting dice), and you forfeit the dead host's momentum/bonuses.
- **Path C — The Body-Hopper (*Host Trading & Monster Hijacking*):**
  - You start in modest mortal hands and **climb the food chain**.
  - If a humanoid monster or elite kills your weak host in combat, **that monster loots you off the corpse** (e.g., intentionally throwing a battered Thief into an Orc Warlord, Cult Zealot, or Fallen Paladin to hijack a 90-HP monster body with wild tray rules like *"First Attack die triggers twice, cannot Parry"*).
  - *Tradeoff:* Monster hosts have chaotic map drives, terrible access to human shops/smithies, and attract **Hero Hunters** trying to reclaim you.

### 1.3 Two Social Meters: Suspicion & Infamy
- **Host Suspicion *(Per-Wielder)*:**
  - Rises when you spend **Willpower** to override their map choice, refuse to parry hits they think you could have blocked, or drink souls / socket dark runes.
  - **At Max Suspicion → MUTINY!** Your hero realizes you are a cursed parasite and tries to cast you into a forge or lock you in an iron chest, triggering a **Will Clash** (roll dice directly against their Ego):
    - *Win:* **Mind-Break** them into a hollow **Thrall** (`0` Ego, total obedience forever, *but* stops earning Veterancy and loses 2 HP per room).
    - *Lose:* They hurl you into the dirt and flee (potentially returning later as an angry mini-boss), dropping you into **Floor Mode** to lure a new host.
- **Dungeon Infamy *(Run-Wide)*:**
  - Rises every time a host dies in your hands or gets mind-broken.
  - **Low Infamy (*"Hero's Blade"*):** Noble heroes (Paladins, Rangers, Knights) eagerly pick you up; village smiths repair Sword HP cheaply; fewer dark/forbidden runes offered.
  - **High Infamy (*"The Widowmaker"*):** Regular heroes recognize you and refuse to touch you (or require massive Willpower to seduce); smiths double repair prices out of fear; **upside:** Bandits, Warlords, Necromancers, and Shady Dealers *crave* your reputation, unlocking black-market Cursed Runes, Soul-Forges, and monster hosts.

### 1.4 The 4-Step Game Loop
1. **The Seduction (Claiming a Vessel):** Fall from the sky (`YOU`) and flash your runes to pick a starting host. Whenever a host dies mid-run, enter **Floor Mode** where 2–3 passing candidates (including the monster that killed your host, scavengers, or knights) approach with previewed HP, Ego, Map Drive, Tray Bonus, and Inheritable Ghost Trait.
2. **The Whisper (Map & Events):** Every host has a preferred **Drive** (Warrior → fights; Thief → shops/chests; Coward → campfires; Zealot → shrines). Going along with them is free (builds Bond, lowers Suspicion). Overriding them with **Willpower** forces your path at the cost of Suspicion.
3. **The Clash (Combat):** Enemy intents threaten **Host HP**, **Sword HP** (*Acid / Sunder / Rust* — directly lethal to you), or **Suspicion** (*Terror / Whispers*). Balance Attack (Red), Parry (Blue), and **Blade Heat** while deciding whether this host is worth bleeding steel to save.
4. **The Forge / Tavern (Between Fights):**
   - **Smithy:** Repair **Sword HP**, temper dice, expand/rearrange **Blade Sockets**.
   - **Tavern / Campfire:** Heal **Host HP** cheaply, lower **Suspicion**, or voluntarily **Abandon Host** by slipping out onto a better mercenary's table.

### 1.5 Core Player Tradeoff Matrix

| Decision | Short-Term Gain | Long-Term Cost / Risk |
|---|---|---|
| **Parry a huge blow** | Saves Veteran Host + builds **Blade Heat** | Damages **YOUR Sword HP** (hard to heal, lethal at 0) |
| **Let your Host die** | Full Attack turn + **Death Notch** + **Inherited Ghost Passive** | Lose Host Veterancy & slots + raises **Infamy** + risky new host |
| **Override Map with Willpower** | Hit the exact Shop/Forge/Elite your build needs | Spikes **Host Suspicion** toward a **Mutiny** |
| **Let a Monster kill your Host** | Hijack an overpowered **Monster Body** | Lose human shops/smiths + Hero Hunters chase you |
| **Mind-Break a mutinous Host** | 100% obedient **Thrall** with zero Ego | Thrall rots slowly and can't gain Veterancy |
| **Stay Loyal (0 Deaths)** | Massive Rank-6 Champion + cheap Smithy repairs | Miss out on Death Notches, Ghost Passives & black-market perks |

### 1.6 Locked Slice 1 Ruleset Decisions
- **Mid-Combat Host Death (Instant Room End / Flip):** When a host dies mid-fight, combat ends immediately and you **forfeit that room's loot/gold**. If a humanoid monster landed the kill, that monster appears right in **Floor Mode** as a hijackable host candidate alongside passing adventurers; if a mindless beast killed your host, it wanders off and scavengers/adventurers find you.
- **Ghost Traits (Uncapped Hoarding):** Absorbed Ghost Traits stack with **no slot cap**, enabling true late-game "Frankenstein Blade" Soul-Drinker builds (balanced by forfeited loot, loss of Host Veterancy, rising Infamy, and lower-rank replacement vessels).
- **Default Parry vs. Riposte:** By default, **Parry** redirects blocked damage from Host HP onto **Sword HP (Steel)** and builds **Blade Heat** (`+%` next Attack). **Riposte** (reflecting Over-Parry excess damage / stunning attackers) is reserved as an **unlockable Rune, Class Ability, or Ghost Trait** rather than a default mechanic.

### 1.7 Blade Geometry as Your Build Board
- Instead of a flat list of runes, runes are socketed onto an **actual sword diagram** (`Pommel → Grip → Crossguard → Fuller → Edge → Tip`).
- Energy flows up the blade from Pommel to Tip:
  - **Crossguard** runes trigger on **Parry**.
  - **Edge** runes trigger on **Attack**.
  - **Tip** runes fire last as finishers.
- Unlockable sword shapes completely reshape the strategic puzzle:
  - **Greatsword:** Long linear multiplier chain.
  - **Twin Daggers:** Two parallel trays firing simultaneously.
  - **Flamberge:** Wavy blade that bounces triggers back and forth.
  - **Broken Hilt:** Tiny socket space, erratic rolls, massive Willpower.

---

## 2. Three Bold Directions for the Full Game

### Direction A: *Pulp Balatro × Slay the Spire* (Tactical Blade-Builder)
The sharpest evolution of the current prototype into full commercial depth:
- **Die Surgery (The Tarot / Voucher Layer):** Between fights, modify dice directly — paint individual faces (`1 → 6`), weld two dice into a double-effect chimera die, hollow a die out and fill it with venom/gold/souls, or crack a die so it shatters into 8 shards when rolled.
- **5 Earned Game-Breaking Endgame Fantasies:**
  - **Strength:** One screen-cracking obsidian monolith die worth billions.
  - **Agility:** Fluid-physics avalanche of 50,000+ dice flooding the dungeon.
  - **Chaos:** Exploding hyper-dice (`d6 → d24 → d96 → d1000`) that warp combat rules.
  - **Clever:** Rigged casino Yahtzee retrigger chains (*DING-DING-DING-DING*).
  - **Cursed / Parry:** Deliberately absorbing lethal blows onto your steel to build **Vengeance Heat** and reflect `×100` damage back.
- **Enemy Dice Puzzles:** Enemies visibly roll dice at you — matching their face in Parry triggers a **Clash / Deflect**; breaking different defenses rewards either single-hit mass or swarm hit-count.

### Direction B: *Sword-Hilt Physics Machine* (Ballionaire / Peglin × Fluid Dice)
Maximum kinetic dopamine with minimal menu math:
- Your wielder walks and fights along a lush pulp-fantasy comic strip on the top half of the screen.
- On the bottom half is a **cutaway cross-section inside your cursed sword**. When you swing, dice physically tumble through your rune-studded hilt like a dark-fantasy pachinko/pinball engine — hitting *Hydra splitters*, *Forge anvils*, *Void portals*, and *Multiplier bumpers* before blasting out of the blade tip onto monsters as a physical fluid torrent.
- Over 45 minutes you rebuild the internal plumbing of the sword until a single `d6` enters the pommel and triggers a 12-second chain reaction that floods the dungeon floor.

### Direction C: *Cursed Artifact Odyssey* (Inscryption × Darkest Dungeon × Dice)
A 45-minute **pulp-fantasy story generator**:
- Each run is a 3-Act journey across a hand-inked pulp map (*Sunken Crypts → City of Thieves → Skull Citadel*).
- **The Whisper System:** Every wielder has a personality (*Greedy*, *Honorable*, *Cowardly*, *Reckless*). Spend **Willpower** to whisper intrusive thoughts into their head at shrines, taverns, shops, and forks — sometimes they obey, sometimes they resist and kick down the wrong door.
- **The Final Twist:** The Act III Boss isn't always a monster. If your wielder has high Willpower and realizes *you* are an evil sentient weapon, **they try to cast you into the forge/volcano** — forcing you to fight your own former hero using whichever goblin, bandit, or squire grabs your hilt first.

---

## 3. Structuring the 45–60 Minute Dopamine Arc

A 3-Act escalation curve plus an optional Endless victory lap keeps a 45–60 minute session tightly paced:

| Phase | Target Time | Experience & Escalation |
|---|---|---|
| **Act I: Rust & Spark** | 0–15 min | Grounded start (3–6 dice). Heavy stone clacks. Survival, learning your wielder, picking your first major **Blade Mutation** and core archetype. |
| **Act II: The Forge** | 15–35 min | Mid-run bosses that stress-test one-dimensional builds (armored golems, dice-eating mimics, hex casters). Heavy die-surgery, socket order optimization, risky Willpower gambles. |
| **Act III: Singularity** | 35–50 min | Your engine reaches escape velocity. Audio pitch climbs with each trigger, screen shakes, dice flood the room as sand/fluid, numbers hit millions/billions. The Final Boss fights back with meta-rules (locking sockets, stealing dice, shattering trays). |
| **Endless "Ragnarök"** | 50+ min | Optional victory lap to push a broken blade into scientific notation and pure fluid chaos. |

---

## 4. High-Dopamine & Zero-Grind Replayability Pillars

- **Micro-Jackpots Every Turn:** Don't make players wait 30 minutes for excitement — weave tiny jackpots into every combat:
  - **Clash Parries:** Match an enemy's rolled die to stun them in a shower of sparks.
  - **Vault Bounties:** Roll an exact sum mid-fight to pop open a treasure chest.
  - **Break Bars:** Shatter telegraphed enemy moves with heavy crunch audio/visual feedback.
- **Escalating Sensory Payoff:** Start every fight tactile and grounded (wood, bone, stone). As a combo chains past `10 → 100 → 10,000`, the odometer ticks faster, chime pitch climbs musically, runes ignite up the blade, and dungeon torchlight shifts from pulp green to arcane violet.
- **The Tavern Wall (Persistent Legacy):** Winning (or memorable losing) swords hang on a wooden tavern wall displaying their exact blade shape, socketed runes, dead-wielder notches, and peak dice count.
- **Unlockable Variety Without Stat Grind:**
  - **Sword Chassis** (new socket geometries & passive rules)
  - **Wielder Archetypes & Monster Hosts**
  - **Pulp Curses** (10–15 escalating Ascension/Stake tiers such as *Rusty Steel*, *Stubborn Wielders*, *Loaded Enemy Dice*)
  - **Seeded Daily / Weekly Cursed Runs**

---

## 5. "Massively Single-Player" Mechanics

Everything remains **100% single-player, pausable, and zero-lag**, while players asynchronously leave scars, blades, dice, and legends across a shared dark-fantasy world.

### 5.1 The Catacomb of Fallen Blades (Async Sword Ghosts)
Whenever any player's run ends (victory or death), a compact snapshot of their sword (blade shape, name, runes, signature die, wielder kill-count) enters the global registry.
- **Swords in the Stone:** Stumble upon another real player's failed blade buried in a skeleton on the exact floor they died. Absorb one of their mutated dice (with all painted faces and permanent pips intact) or leave a blessing that grants them a small boon on their next run.
- **Rival Blade Duels:** Elite enemies occasionally enter holding **another real player's winning sword** (*"GRIM-PIP — 14,000 peak dice, 3 dead wielders"*). Beat their compressed dice engine to claim a **Trophy Notch** and loot one of their runes.
- **Challenge Any Wall Blade:** Browse the global Tavern Wall and click **"Challenge This Blade"** to seed a run where that specific player's sword becomes your Act III rival.

### 5.2 The Black Market Fences Other Players' Trash
Shady dungeon dealers stock **dice that other real players purged, sacrificed, or abandoned** at furnaces.
- A player over-curses a wild `d24` Chaos die and dumps it in Act II → later it appears in your shop tagged *"Dumped by a dying Sorceress — 22g."*
- **The Relay Anvil (Pass-It-Forward Crafting):** At rare shrines, drop one of your dice into a mystic furnace and hammer `+3 pips` or a random seal onto it. It departs into another player's run, and you pull out a stranger's die already forged by multiple hands (*"Tempered by 5 Blades"*).

### 5.3 The Global Dice Tide & Shared World-Eater
Directly extends the millions-of-fluid-dice spectacle across the entire playerbase:
- **Fossilized Dice Dunes:** Every die rolled worldwide feeds a daily regional counter. Rooms where thousands of players spilled millions of dice visibly accumulate **deep background dunes of faded stone dice** from other runs and occasionally kick up stray scavenged dice mid-fight.
- **The World-Eater (Weekly Community Raid Portal):** A colossal cosmic horror with **10 Trillion HP** waits in an optional Act III side-portal. Every player unleashes their broken endgame build for one massive turn (`4.2e8` damage, `90,000` fluid dice) to chip the live global health bar. Defeating it triggers a realm-wide **Blood Moon / Golden Age** event or unlocks a new community rune.

### 5.4 The Living Dungeon Ecosystem (Anti-Meta Evolution)
The dungeon dynamically adapts to what archetypes players are abusing globally:
- If 65% of players are sweeping runs with **Hydra Swarms**, the dungeon spawns more **Iron-Plated Golems** (flat damage reduction per hit), turning **Strength Monoliths** into counter-meta stars.
- If **Strength** dominates, **Glass Phantasms** (1 damage per hit regardless of size) rise in frequency, rewarding swarms and retriggers.
- Each week becomes a named **World Era** (*Age of Avalanches*, *Age of Obsidian*, *Age of the Loaded Die*) with subtle art tints, tavern rumors, and shifting bounties.

### 5.5 Hand-Me-Down Wielders (The Survivor Roster)
- **Retired Legends:** Wielders you keep alive through a full victory retire to the global tavern with earned scars, titles, and quirks (*"Vaelen the Singed — survived 2 runs, hates Mimics, +1 Parry slot"*). Other players can recruit your retired hero as their carrier.
- **Escaped Victims:** Wielders you betrayed (or nearly got killed via Willpower) can appear in other players' dungeons as paranoid **Sword-Hunter NPCs** warning their carrier not to trust talking weapons — raising carrier Willpower resistance until dealt with.

### 5.6 Micro-Strands (Zero-Friction Asynchronous Touches)
- **Phantom Parry Marks:** Surviving a boss blow at 1 HP leaves a glowing rune-scar on that boss floor. For a random stranger later, that scar flashes and auto-parries a lethal hit (*"A distant blade caught the strike for you"*).
- **Blood-Carved Whispers:** Carve short 3-word pulp warnings at map forks (*"LEFT — GREEDY MIMIC"*, *"TAKE TITAN DIE"*), rendered as faint ink margin notes on other players' map scrolls.
- **Weekly Cursed Seed:** Everyone plays the same 45-minute dungeon seed with a shared twist (*"All d6s are d12s, Sword HP cannot heal"*) and competes for peak dice count or fastest clear.

### 5.7 Lightweight Architecture Note
None of these features require real-time multiplayer, lobbies, or netcode:
- Every mechanic runs on **tiny async JSON payloads** (`~1–2 KB` per fallen sword, discarded die, whisper, or World-Eater hit) over a simple serverless API (e.g., Cloudflare Workers + D1/KV or Supabase).
- Everything degrades gracefully offline using curated NPC blades, local run history, and seeded ghost data.
