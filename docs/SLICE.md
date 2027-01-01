# First playable slice: Oath

This spec tells the Engine Programmer and Frontend Programmer what to build for the first playable slice of Oath, due Jan 4, 2027. It follows the signed-off concept in [CONCEPT.md](CONCEPT.md) and James's later changes: adventurers called **hosts** carry Oath, the host and the sword have separate health bars, parrying builds Blade Heat, and Oath keeps its dice and runes when a host dies. The Jan 4 build is a subset of the first storyboard path for the game. Placeholder art is fine. All numbers below are starting values for tuning, and the content files hold them so we can change them without code edits.

## 1. Goal, scope and exit criteria

### 1.1 The storyboard path

The first storyboard path runs through these beats:

1. **The fall.** Oath drops onto the crypt floor, and adventurers come to pick it up.
2. **The host pick.** The player chooses who carries Oath.
3. **A parry that builds Blade Heat.** The player blocks a blow, the blocked damage moves onto the steel, and the next attack hits harder.
4. **A map whisper that raises Suspicion.** On the floor map, Oath whispers to its host to change the route, and the host grows suspicious.
5. **A crossroads.** One enemy threatens the host, and an acid enemy damages the sword's steel directly.
6. **Host death into Floor Mode.** The host falls, Oath gains a Death Notch and a Ghost Trait, and a new host picks it up.

### 1.2 What the Jan 4 build must have

- The fall.
- The host pick.
- One fight against the Grave Goblin (`enemy_grave_goblin`, 45 HP), with the steel bar, the host HP bar and Blade Heat on parry.
- A clear screen after the fight, or a shatter screen if the steel runs out.

### 1.3 Stretch tasks, in this order

1. The acid enemy that damages steel.
2. Host death into Floor Mode, with a Death Notch and a Ghost Trait.
3. The map whisper raising a minimal Suspicion.
4. Whetstone, the face-growth rune, in the edge socket.
5. Host levels: the host earns XP, levels up, and gains max HP.
6. One Shrine of Mercy event, with alignment and the blade tint.

Build stretch tasks only after every must-have task is done. If a stretch task is not finished by Jan 4, it moves to the next milestone.

### 1.4 Next milestone

The next milestone after Jan 4 is the whole storyboard path above: the fall, the host pick, Blade Heat on parry, the map whisper with Suspicion, the crossroads with the host-threatening enemy and the acid enemy, and host death into Floor Mode with a Death Notch and a Ghost Trait. Section 9 lists its tasks. The 5-room floor from the concept's slice list also belongs to that milestone.

### 1.5 Exit criteria for Jan 4

The Jan 4 build is playable when all of these are true:

1. A new player can go from the title screen through the fall, the host pick and one fight to the clear screen or the shatter screen without a crash, a soft lock or a console error, in Chrome, Firefox and WebKit.
2. The whole build can be played with the mouse alone and with the keyboard alone.
3. The fight shows both bars, and a parry visibly moves blocked damage onto the steel and raises Blade Heat for the next attack.
4. The same seed and the same choices always give the same results, including the generated host candidates.
5. The pre-push gate passes, including `content.validate` with 0 errors.

If stretch task 2 lands, add: a host death leads to Floor Mode, and the run continues with a new host.

## 2. Screen flow and states

The scene flow in `src/systems/sceneFlow.ts` keeps its scenes (`boot`, `title`, `game`, `pause`, `ending`, `credits`). Inside `game`, a separate `StateMachine` tracks the slice states.

| State | Must or stretch | What the player sees | Leaves to |
| --- | --- | --- | --- |
| `title` (flow scene) | Must | Title "OATH", Start, Settings | `fall` on Start |
| `fall` | Must | Oath drops onto the crypt floor. Three adventurers step into the light. Skippable with confirm. | `host_pick` |
| `host_pick` | Must | 3 generated host cards. The player picks one, who lifts Oath. | `fight` |
| `fight` | Must | The enemy with its intent, dice, attack and parry trays, host HP bar, steel bar, Blade Heat | `clear`, `shatter`, `floor_mode` (stretch), `level_up` (stretch) or `shrine` (stretch) |
| `clear` | Must | Clear stub: dice count, steel left, host HP left, Retry and Title | `title` or a new run |
| `shatter` | Must | Shatter stub: the steel reached 0. Retry and Title | `title` or a new run |
| `floor_mode` | Stretch 2 | The host falls, Oath lies on the floor, a Death Notch and a Ghost Trait appear, then 3 candidate cards | `fight` (next room) or `clear` |
| `floor_map` | Stretch 3 and next milestone | Rooms on a map; the whisper and Suspicion meter | next room |
| `level_up` | Stretch 5 | After a won fight, XP gained, and a level-up beat if the host levels up | `clear` |
| `shrine` | Stretch 6 | Shrine of Mercy with two choices | `clear` |
| `pause` (flow scene) | Must | Resume, Settings, Title | back to `game` |

The slice has no ending. James replaced the keep-or-break ending with shrines and alignment. `clear` says the barrow goes deeper.

Pause works in every `game` state. Retry starts a new run with the same seed plus one, so retries differ but stay reproducible.

## 3. Fight rules

### 3.1 Starting state

- Oath starts with **3 Memory Dice** (`die_memory_d6`). Each die has a face count, 6 by default, and rolls a value from 1 to its face count. Dice can gain faces, with no cap (section 3.7).
- Oath starts with **40 steel** out of 40.
- The host is the one the player picked in `host_pick`. See section 5.
- Blade Heat starts at 0. The edge socket is empty in the Jan 4 build.

### 3.2 Turn order

1. **Roll.** Every die in the pool rolls. A roll is a seeded uniform integer from 1 to that die's face count, computed in core math. The enemy shows its intent for this turn.
2. **Reroll (optional).** Once per turn, the player rerolls up to 2 chosen dice (3 with the thief's Quick Hands).
3. **Split.** The player puts each die in the attack tray or the parry tray. All dice start in the attack tray.
4. **Commit.** The player commits the turn.
5. **Attack.** The attack tray resolves left to right, and the enemy loses HP equal to the attack damage.
6. **Enemy strike.** If the enemy is still alive, it strikes for its intent, and the parry resolves.
7. **End of turn.** New dice from copies and full parries join the pool and roll from the next turn. Blade Heat is set from the steel lost this turn.

"Left to right" means the order the dice joined the pool. Dice never change order.

### 3.3 Attack

The base attack is the sum of the attack dice after modifiers, in this order:

1. Each die's rolled face.
2. The edge-socket rune, if one is set (stretch and next milestone).
3. The host's tray bonus, while that host holds Oath.
4. Trait bonuses.

Then Blade Heat applies: `attack damage = floor(base attack × (1 + 0.10 × heat))`. Heat is spent on this attack and set to 0.

If the attack brings the enemy to 0 HP, the enemy dies, it does not strike, and the kill adds **1 Memory Die** to the pool.

### 3.4 Parry, host HP and steel

- **Parry total** = sum of the parry dice, after the parry style, tray bonus and trait modifiers.
- **Absorbed** = min(parry total, intent). This damage moves from the host onto Oath's steel: steel drops by the absorbed amount.
- **Overflow** = intent − absorbed. This damage hits the host's HP.
- A **full parry** happens when the parry total is at least the intent and the intent is above 0. A full parry adds **1 Memory Die**.
- After the strike, **Blade Heat = steel lost this turn**. Heat carries into the next turn's attack, even across fights.

Two bars:

- **Host HP** is cheap. In the Jan 4 build it does not heal.
- **Steel** is precious. If steel reaches 0, Oath shatters and the run ends.

If steel and host HP both reach 0 on the same strike, the shatter happens first.

In the Jan 4 build, if host HP reaches 0 before stretch task 2 lands, the fight ends and the clear stub says the host fell but Oath remains. Once stretch task 2 lands, host death starts Floor Mode instead (section 5.3).

### 3.5 Blade Heat

Blade Heat is a must-have. It is one stored number and one multiply, and it gives the player a reason to parry: steel spent now becomes damage next turn. The rate is +10% per steel point lost.

### 3.6 How dice grow

| Source | Jan 4 | Rule |
| --- | --- | --- |
| Kill | Must | +1 Memory Die |
| Full parry | Must | +1 Memory Die |
| Twin Memory (`rune_thief_twin`, copy), edge socket | Next milestone | If the leftmost attack die shows 5 or 6, add 1 copy of it (a Memory Die). At most 1 copy per turn. A copy never makes another copy in the same turn. |
| Echoing Oath (`rune_sorceress_echo`, echo), edge socket | Next milestone | The leftmost attack die adds its rolled face to the attack a second time. |
| Whetstone (`rune_warrior_whetstone`, face growth), edge socket | Stretch 4 | Each attack die that hits gains +1 face, up to 6 face gains per fight. See section 3.7. |

In one fight the pool grows from 3 to about 4 to 6 dice. The visible flood needs more fights, which the next milestone adds.

### 3.7 Face counts and Whetstone

James added a core rule: a die can gain faces, with no cap. A die with more faces rolls higher on average, so face growth is a second way for the dice to grow, next to adding dice.

- Each die stores its face count as a big number. New Memory Dice start with 6 faces.
- A roll is a seeded uniform integer from 1 to the face count. For face counts above 2^53, the core draws the roll from the big-number range with the seeded stream, so the result stays exact and repeatable.
- **Whetstone** (`rune_warrior_whetstone`), in the **edge** socket, is the slice's face-growth rune. After the attack resolves, each die in the attack tray that hit gains **+1 face**. A die "hits" when it is in the attack tray and the attack dealt damage.
- Whetstone has a per-fight limit of **6 face gains per fight**. Gains go to attack dice left to right, and once the limit is used, later hits in that fight add no faces. The limit resets at the start of each fight.
- Face counts stay with the die for the rest of the run.

Whetstone is a stretch item for Jan 4 (stretch 4), because the must-have build is the fall, the host pick and one fight. If it lands, Oath starts the fight with Whetstone already in the edge socket, so no rune pick screen is needed. The old Whetstone Memory effect (+1 to each attack die) is replaced by this rule.

### 3.8 Carry-over and rewards

- The dice pool, each die's face count, runes, steel, host HP, Blade Heat, Ghost Traits and Death Notches carry over between fights and through Floor Mode for the whole run.
- Dice keep their identity (which die, which faces) but not their last roll. Every die rolls again at the start of each turn.
- The Jan 4 build has one fight, so it has no reward screen. The next milestone adds the rune pick (1 of 3 from `slice_rune_offers`, set in the **edge** socket) after the first fight, and a choice between **Bind the Wound** (host HP +4, up to maximum) and **Hone the Steel** (steel +3, up to 40) after later fights.
- If the host died in a fight, that room's rewards are lost.

### 3.9 Worked example (seed 7, warrior host)

The player picked a warrior with no attack bonus from traits. The Grave Goblin has 45 HP. Oath has 3 Memory Dice, 40 steel, the host has 12 HP, and heat is 0. The warrior's Heavy Swing adds 1 to each attack die; parry dice get no tray bonus. The warrior's passive, Tempered, does not apply while he is the host, so winning does not restore 2 steel. The rolls use `SeededRng(7).intRange(1, 6)`; live play uses the run's dice stream.

| Turn | Intent | Rolls | Rerolls | Attack tray | Parry tray | Attack damage | Result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Stab 4 | 1, 1, 6 | 1→5, 1→4 | 5, 4, 6 → +1 each = 6, 5, 7 | none | 18 (heat 0) | Goblin 45→27. No parry, so the host takes 4: host HP 12→8. Steel 40. Heat 0. |
| 2 | Feint 3 ("LUNGE NEXT") | 3, 3, 2 | 2→4 | 3, 4 → +1 each = 4, 5 | 3 | 9 (heat 0) | Goblin 27→18. Parry 3 blocks the whole blow: steel 40→37, host HP 8. The full parry adds 1 Memory Die for the next turn. Heat 3. |
| 3 | Lunge 8 | 5, 2, 1, 5 | 1→4, 2→2 | 5, 2, 4, 5 → +1 each = 6, 3, 5, 6 | none | floor(20 × 1.3) = 26 (heat 3) | Goblin 18→0 and dies. The kill adds 1 Memory Die. The goblin doesn't strike, so steel stays at 37 and host HP at 8. Heat 0. |

After the fight, Oath has 5 dice and 37 steel, the host has 8 HP, and Blade Heat is 0. Turn 2 shows a full parry moving 3 damage onto the steel. Turn 3 shows Blade Heat turning 20 damage into 26, which kills the goblin before its Lunge.

With Whetstone in the edge socket (stretch 4), the same moves also grow faces:

| Turn | Attack dice that hit | Face gains | Faces after the turn |
| --- | --- | --- | --- |
| 1 | 3 dice | 3 (limit 6) | 7, 7, 7 |
| 2 | 2 dice | 2 (5 of 6 used) | 7, 8, 8, then 6 for the full-parry die |
| 3 | 4 dice | 1 (limit reached after the leftmost) | 8, 8, 8, 6, then 6 for the kill die |

Both the full-parry die and the kill die join with 6 faces. Face growth changes later rolls, so this table only tracks faces.

## 4. Enemies

### 4.1 Grave Goblin (must)

The Jan 4 first fight is against the Grave Goblin, `enemy_grave_goblin`, from `slice_first_fight_enemies`. It has **45 HP**, and every blow targets the host, so the parry decides how much damage moves onto the steel. It repeats this three-turn cycle; turn 4 starts again with Stab. The game shows each intent and its damage before the player commits.

| Turn in cycle | Intent | Damage | Telegraph | Warning |
| --- | --- | --- | --- | --- |
| 1 | Stab | 4 | Twirl | — |
| 2 | Feint | 3 | Crouch | LUNGE NEXT |
| 3 | Lunge | 8 | Leap | — |

Scratch simulation of the first fight, 3,000 seeds per host:

| Bot | Result |
| --- | --- |
| Sensible parry | Wins 100% of fights in about 4 turns, ending with 31–34 steel and 4–5 host HP |
| Always attack | Loses the host in 34% of fights as the warrior, 95% as the thief and 59% as the sorceress |

If the fight feels too short, the first thing to change is raising the Grave Goblin from 45 to 50 HP.

#### Later enemy: Barrow Thrall

The Barrow Thrall, `enemy_barrow_thrall`, remains available as a later enemy or a room variant. Its intent alternates every turn: **Strike** on odd turns and **Heavy Strike** on even turns. Its blows target the host. Its base `enemy` values are for room 1, and `roomVariants` holds rooms 2–5.

| Fight | HP | Strike | Heavy Strike |
| --- | --- | --- | --- |
| Base values (room 1 variant) | 36 | 4 | 6 |
| Room 2 | 50 | 5 | 7 |
| Room 3 | 64 | 6 | 8 |
| Room 4 | 80 | 6 | 9 |
| Room 5 | 100 | 7 | 10 |

### 4.2 Acid enemy (stretch 1)

The acid enemy attacks the sword, not the host. Its intent is **Acid**: it deals its acid damage straight to steel. Parry dice do not block acid, so the player cannot trade steel for host safety against it. The player beats it by attacking fast. Acid still counts as steel lost, so it adds Blade Heat.

Values: 30 HP, Acid 3 every turn. Tune after playtests. The content entry is not authored yet; see ENG-S1.

## 5. Hosts

A **host** is the adventurer who carries Oath. Oath keeps its dice pool and runes through every host.

### 5.1 The fall and the host pick (must)

After Start, the fall plays: Oath drops onto the crypt floor. Then 3 generated candidates appear, and the player picks one. The candidates come from the seeded generator in section 5.4, so the same seed shows the same three. This replaces the fixed warrior starter from the earlier draft, because the storyboard path opens with a host pick and the pick shows the player that hosts differ.

### 5.2 What a host has

| Part | Meaning |
| --- | --- |
| Class | warrior, thief, ranger or sorceress |
| Traits | 2 traits, usually one boon and one flaw |
| Name | first name plus epithet |
| Look | rigged 2D parts: head, body, cloak, palette |
| Host HP | class HP plus trait changes |
| Ego | shown on the card; used later by Will Clash |
| Map drive | shown on the card; used later by Willpower |
| Parry style | changes how the parry resolves |
| Tray bonus | applies while this host holds Oath |
| Class passive | the trait Oath inherits as a Ghost Trait when this host dies |

| Class | Host HP | Ego | Map drive | Parry style | Tray bonus (while held) | Class passive |
| --- | --- | --- | --- | --- | --- | --- |
| Warrior | 12 | 3 | 2 | Brace: no change | Heavy Swing: +1 to each attack die | Tempered: +2 steel after a won fight |
| Thief | 9 | 5 | 4 | Slip: on a full parry, steel loses half the absorbed damage, rounded down | Quick Hands: reroll up to 3 dice | Opportunist: kills add 1 extra Memory Die |
| Ranger | 10 | 2 | 5 | Deflect: +2 parry total if at least one die is in the parry tray | Steady Guard: +1 to each parry die | Watchful: full parries add 1 extra Memory Die |
| Sorceress | 8 | 4 | 3 | Ward: steel loses 1 less from absorbed damage, minimum 0 | Spell Edge: +2 attack damage | Warding Memory: steel loses 1 less from absorbed damage, minimum 0 |

| Trait | Kind | Effect |
| --- | --- | --- |
| Hardy (`trait_hardy`) | boon | +3 host HP |
| Steady Hand (`trait_steady_hand`) | boon | +1 to each parry die |
| Blooded (`trait_blooded`) | boon | +1 to each attack die |
| Frail (`trait_frail`) | flaw | −3 host HP |
| Reckless (`trait_reckless`) | flaw | overflow damage to the host +1 |
| Scarred Grip (`trait_scarred_grip`) | flaw | steel loses 1 more from absorbed damage |

### 5.3 Host death and Floor Mode (stretch 2)

1. When host HP reaches 0, combat ends at once. The room gives no kill die and no reward.
2. Oath falls to the floor. It loses the dead host's tray bonus, parry style and class passive.
3. Oath gains a **Death Notch** (+1) and inherits the dead host's class passive as a **Ghost Trait** for the rest of the run. Ghost Traits stack.
4. Three generated candidates appear. Each card shows name, look, class, 2 traits, host HP, Ego, map drive, parry style, tray bonus, and the class passive Oath would inherit if this host dies.
5. The player picks one. The new host starts at full host HP.
6. Play continues in the next room. If the host died in the last room, the floor is clear.

There is no steel penalty when a host dies, and there is no gift die. The tray bonus while held and the Ghost Trait after death replace the gift die from the earlier draft. Candidates may share a class.

### 5.4 Host generation

The generator builds each candidate from the parts tables in section 7:

1. Pick a class from `host_classes`.
2. Pick one boon from `host_traits_boon` and one flaw from `host_traits_flaw`.
3. Pick a first name from `host_names_first` and an epithet from `host_names_epithet`.
4. Pick head, body, cloak and palette from the four `host_looks_*` tables.
5. Read host HP, Ego and map drive from the class, and apply trait changes to host HP (minimum 1).
6. Read the parry style, tray bonus and class passive from the class entry's `refs`.

The three candidates in one pick have different names. The generator uses its own random stream (section 6), so host generation never changes dice rolls.

### 5.5 Map whisper and Suspicion (stretch 3)

On the floor map, the player can have Oath whisper to the host once per floor. The whisper raises **Suspicion** by 1, shown as a meter from 0 to 3. In the stretch, Suspicion has no other effect; it only shows. Willpower, map drive and mutiny stay out.

## 5.6 Host levels (stretch 5)

James replaced the veteran ranks with host levels from 1 to 20.

- Each host has a `level` (1 to 20) and `xp`. New hosts start at level 1 with 0 XP.
- Levelling up from level L to L + 1 costs `10 + 5 × (L − 1)` XP. Level 1 to 2 costs 10, 2 to 3 costs 15, 3 to 4 costs 20.
- A won fight gives the host `8 + 4 × floor` XP. On floor 1 that is 12 XP.
- Every level gives +8% host max HP, based on the host's level 1 max HP: max HP at level L = floor(base max HP × (1 + 0.08 × (L − 1))). Current HP rises by the same amount when the host levels up.
- Levels 4 and 12 give +1 hand size, levels 8 and 16 give +1 tray slot, levels 5, 10 and 15 give class perk tiers, and level 20 gives a capstone. None of these matter before level 4, so the slice only needs the HP gain.
- XP does not carry to the next host. On floor 1, a new host starts at level 1. CONCEPT.md starts later candidates at level 1 + floor(floor number / 2).
- At level 20, extra XP is discarded.

In the slice, the picked host earns XP after the fight and can reach about level 3 over the floor. With one fight in the Jan 4 build, 12 XP takes a level 1 host to level 2 with 2 XP left over. Level 3 needs 25 XP in total, so it takes the next milestone's floor.

The level-up beat: after a won fight, the XP bar fills, and if the host levels up, the card shows the new level and the HP gain.

The host card and the Floor Mode candidate previews show the level. Candidates show level 1.

**Ghost Trait tier.** When Floor Mode is in, the Ghost Trait tier follows the dead host's level: levels 1 to 4 faint, 5 to 9 tier 2, 10 to 14 tier 3, 15 to 19 tier 4, 20 legendary. In the slice, hosts die at level 3 or below, so Ghost Traits are faint. Higher tiers can use stronger values later; the slice uses the class passive as written.

## 5.7 Shrine of Mercy and alignment (stretch 6)

Alignment runs from −10 (Devour) to +10 (Vow). Oath starts a run at 0. The blade tint shows which way alignment leans, and the exact number stays hidden.

The slice has one **Shrine of Mercy** event (`shrine_mercy`), shown after the fight if the host survived:

| Choice | Cost | Effect | Alignment |
| --- | --- | --- | --- |
| Mercy (good) | Spend dice equal to 25% of the pool, rounded down, at least 1, the most recently added first | The host heals to full HP | +1 |
| Bleed (evil) | The host's HP drops to half its current HP, rounded down, minimum 1 | Oath's dice pool grows to ×1.5, rounded down; the new dice are Memory Dice with 6 faces | −1 |

Mercy always leaves at least 1 die, because 25% of the pool rounded down is less than the pool. Alignment stays between −10 and +10.

Both choices move alignment by 1: +1 for Mercy and −1 for Bleed. James locked both values.

The blade tint is cheap to add: one colour overlay on the blade that shifts toward cold silver for Vow and toward red rust for Devour, as CONCEPT.md describes, in three steps (leaning Vow, neutral, leaning Devour). If it costs more than that, store alignment and skip the tint.

## 6. Big numbers and determinism

- One run seed drives everything. The run splits it into separate streams with `hashSeed` from `src/engine/rng.ts`: `dice`, `offers`, `hosts` and `rooms`. Each stream is a `SeededRng`.
- Dice counts, dice values and damage use a big-number type. Plain numbers only hold screen positions and the number of dice drawn.
- While the pool has 256 dice or fewer, the core rolls each die. Above 256 dice, the core uses seeded statistical totals. The slice stays far below 256, but the switch must exist and give the same results for the same seed.
- The renderer draws at most about 2,000 physical dice. Dice above that merge into a dice fluid. Drawing never changes results.
- Saves store the run seed, the stream states, the pool, runes, steel, host, Ghost Traits and Death Notches.

## 7. Content list

All records below are in the repo, written with `content.upsert` and checked with `content.validate`.

**Entries**

| ID | Kind | What it is |
| --- | --- | --- |
| `die_memory_d6` | item | Memory Die, `faces` `{ mantissa: 6, exp10: 0 }` |
| `rune_thief_twin` | modifier | Twin Memory, copy rune, edge socket (next milestone) |
| `rune_sorceress_echo` | modifier | Echoing Oath, echo rune, edge socket (next milestone) |
| `rune_warrior_whetstone` | modifier | Whetstone, face-growth rune, edge socket: `stats.faces_per_hit` 1, `stats.face_gains_per_fight` 6 (stretch 4) |
| `enemy_grave_goblin` | entity | Grave Goblin, Jan 4 first fight: 45 HP, targets the host; repeats Stab 4, Feint 3 ("LUNGE NEXT") and Lunge 8 |
| `enemy_barrow_thrall` | entity | Barrow Thrall, later enemy or room variant, with HP and intents per room |
| `reward_bind_wound` | item | Bind the Wound, host HP +4 (next milestone) |
| `reward_hone_steel` | item | Hone the Steel, steel +3 (next milestone) |
| `slice_room_1` … `slice_room_5` | room | Rooms referencing the Barrow Thrall for later floors or room variants; the Jan 4 first fight uses `slice_first_fight_enemies` |
| `host_class_warrior`, `host_class_thief`, `host_class_ranger`, `host_class_sorceress` | entity | Classes with host HP, Ego, map drive; refs name the parry style, tray bonus and class passive |
| `parry_brace`, `parry_slip`, `parry_deflect`, `parry_ward` | modifier | Parry styles |
| `tray_warrior_heavy_swing`, `tray_thief_quick_hands`, `tray_ranger_steady_guard`, `tray_sorceress_spell_edge` | modifier | Tray bonuses |
| `passive_warrior_tempered`, `passive_thief_opportunist`, `passive_ranger_watchful`, `passive_sorceress_wards` | modifier | Class passives and Ghost Traits |
| `trait_hardy`, `trait_steady_hand`, `trait_blooded`, `trait_frail`, `trait_reckless`, `trait_scarred_grip` | modifier | Host traits |
| `name_first_brannoc`, `name_first_ysolde`, `name_first_corvin`, `name_first_maera`, `name_first_osric`, `name_first_tamsin` | item | First names |
| `name_epithet_the_red`, `name_epithet_graveborn`, `name_epithet_one_eye`, `name_epithet_of_the_fens`, `name_epithet_ashwalker`, `name_epithet_the_starved` | item | Epithets |
| `look_head_helm`, `look_head_hood`, `look_head_bare` | item | Head parts |
| `look_body_mail`, `look_body_leather`, `look_body_robe` | item | Body parts |
| `look_cloak_tattered`, `look_cloak_fur`, `look_cloak_none` | item | Cloak parts |
| `look_palette_iron`, `look_palette_moss`, `look_palette_blood`, `look_palette_dusk` | item | Palettes |
| `shrine_mercy` | room | Shrine of Mercy: `good_dice_cost_percent` 25, `good_alignment` 1, `evil_host_hp_percent` 50, `evil_dice_multiplier_percent` 150, `evil_alignment` −1 (stretch 6) |

**Tables**

| ID | Contents |
| --- | --- |
| `slice_starting_dice` | `die_memory_d6` |
| `slice_rune_offers` | the 3 runes |
| `slice_rewards` | the 2 rewards |
| `slice_first_fight_enemies` | `enemy_grave_goblin` |
| `slice_floor_1_rooms` | `slice_room_1` … `slice_room_5` |
| `host_classes` | the 4 classes, each with `start_level` 1 and `start_xp` 0 |
| `slice_shrines` | `shrine_mercy` |
| `host_traits_boon`, `host_traits_flaw` | 3 boons, 3 flaws |
| `host_names_first`, `host_names_epithet` | 6 names each |
| `host_looks_head`, `host_looks_body`, `host_looks_cloak`, `host_looks_palette` | look parts |

The current schema has no die schema and no `faces` field, and no fields for rune behaviour, intents, sockets, host parts, host `level` and `xp`, or shrine options. Host `level` and `xp` are run state, so they belong in the run-state schema rather than in content; classes only store `start_level` and `start_xp`.

Every slice entry carries one placeholder effect (`on_event` "slice_rule": apply tag "slice" to self). The existing catalog property test requires every entry to have rules text, and entries without effects have none. The placeholder does nothing in the game. ENG-01 removes the need for it once real effect blocks exist. The slice stores its rules as numeric `stats`, `tags` and `refs`, and the engine reads them by name. ENG-01, ENG-01b and ENG-S6 add proper fields.

## 8. Task breakdown for Jan 4

Sizes: S is under half a day, M is about a day, L is two days or more.

### 8.1 Engine Programmer

| ID | Task | Acceptance criteria | Depends on | Size |
| --- | --- | --- | --- | --- |
| ENG-01 | Add slice content fields: enemy intents, host class parts, rune socket. Extend `src/content/schemas.ts` and export schemas. | `schemas:check` passes; existing entries still validate; slice entries move from stats-by-name to the new fields through `content.upsert`. | none | M |
| ENG-01b | Add a die schema with a `faces` field stored as the repo's big-number type, default 6, minimum 1. Add a migration so existing die entries without `faces` load with 6, and move `die_memory_d6` to the new field through `content.upsert` or `content.importTable`. | `schemas:check` and `content:validate` pass; `faces` accepts values past 1e100; entries without `faces` read as 6; no hand-edited JSON. | ENG-02 | M |
| ENG-02 | Big-number type (reuse the Engine Programmer's type if it has landed) and seeded streams (`dice`, `offers`, `hosts`, `rooms`) on top of `SeededRng`. | Add, multiply, compare and floor work past 1e100; same seed gives same streams; streams do not affect each other. | none | M |
| ENG-03 | Host model and seeded generator `host.generate` (CLI and MCP tool): class, traits, name, look, HP, Ego, map drive, parry style, tray bonus, class passive. | Same seed and index give the same host; 3 candidates have different names; reads only content tables. | ENG-01, ENG-02 | M |
| ENG-04 | Dice pool and turn resolver: roll, reroll, tray split, attack left to right, parry moving damage to steel, host HP, Blade Heat, kill and full-parry dice. Rolls are seeded uniform integers from 1 to each die's face count. | Matches section 3, including the worked example for seed 7 with a warrior host; resolution is bounded; no NaN; rolls meet the invariants in section 10. | ENG-02 | L |
| ENG-05 | Slice flow: fall, host pick, one fight against the Grave Goblin, clear, shatter, retry, and host death ending the fight until stretch 2. Use `StateMachine` for slice states and `SceneFlow` for scenes. | Section 2 must states and transitions work. | ENG-03, ENG-04 | M |
| ENG-06 | Save and load a run in progress with `SaveSlotManager`. | Save and load give the same next results as not saving. | ENG-05 | S |

### 8.2 Frontend Programmer

| ID | Task | Acceptance criteria | Depends on | Size |
| --- | --- | --- | --- | --- |
| FE-01 | Title screen with Start and Settings, using `ScreenManager` in `src/ui/screens.ts`. | Start plays the fall; Settings works as today. | none | S |
| FE-02 | The fall: Oath drops onto the crypt floor, three adventurers appear. Skippable. Respect reduced motion. | Plays after Start and leads to the host pick. | FE-01 | S |
| FE-03 | Host pick cards: 3 candidates, each with name, look, class, level, 2 traits, host HP, Ego, map drive, parry style, tray bonus and inheritable trait. Mouse and keyboard selection. | Picking a card starts the fight with that host. | ENG-03, FE-02 | M |
| FE-04 | Fight screen: enemy and intent, dice, attack and parry trays, commit and reroll. Drag with mouse; select and move with keyboard or gamepad through existing input actions. | Every action works with mouse alone and keyboard alone; intent is readable before commit. | ENG-04 | L |
| FE-05 | Host HP bar and steel bar, with Blade Heat shown near the attack tray. | Both bars update on each strike; steel looks precious (distinct colour and label); heat shows the next attack multiplier. | FE-04 | M |
| FE-06 | Parry feedback that shows damage moving from the host to the steel: absorbed numbers fly to the steel bar, overflow numbers fly to the host HP bar, and the blade glows with heat. Respect reduced motion. | A viewer can tell which bar took which damage; reduced motion shows the numbers without flight. | FE-05 | M |
| FE-07 | Dice drawing for small pools, with new dice dropping in on kills and full parries. | Pool growth is visible; drawn dice never exceed about 2,000. | FE-04 | S |
| FE-09 | Draw dice by face count, using the Engine Programmer's die generator that takes any face count: real polyhedra up to d20, faceted gems from d21 to about d100, and numbered spheres above about 100. Show the face count on gems and spheres. | Each tier draws the right shape; the shape changes at 21 and about 100 faces; the generator's output matches the die's face count; drawing never changes rolls. | FE-07, engine die generator | M |
| FE-08 | Clear and shatter stubs with Retry and Title. | Both reachable; Retry starts a new run. | ENG-05 | S |

### 8.3 Stretch tasks, in order

| ID | Task | Owner | Acceptance criteria | Depends on | Size |
| --- | --- | --- | --- | --- | --- |
| ENG-S1 | Acid enemy: intent Acid deals damage straight to steel, unblockable by parry, adds Blade Heat. Author `enemy_acid_ooze` with `content.upsert`. | Engine | Acid ignores the parry tray and lowers steel only; content validates. | ENG-04 | S |
| FE-S1 | Acid intent display and steel damage feedback. | Frontend | The player can see that acid hits steel and cannot be parried. | ENG-S1 | S |
| ENG-S2 | Floor Mode: host death ends combat, loot lost, Death Notch, Ghost Trait, 3 candidates, pick, continue. | Engine | Matches section 5.3; dice and runes kept. | ENG-05 | M |
| FE-S2 | Death and hand-off sequence and Floor Mode candidate cards (reuse FE-03 cards), showing Death Notches and Ghost Traits. | Frontend | Cards show every listed field; picking a card continues. | ENG-S2, FE-03 | M |
| ENG-S3 | Map whisper: once per floor, whisper raises Suspicion by 1, capped at 3. | Engine | Suspicion changes only by whisper and resets each run. | ENG-05 | S |
| FE-S3 | Simple floor map, whisper button and Suspicion meter (0 to 3). | Frontend | Whisper raises the meter; no other effects. | ENG-S3 | S |
| ENG-S4 | Whetstone in the edge socket: +1 face to each attack die that hits, up to 6 face gains per fight. Read `rune_warrior_whetstone`. | Engine | Matches section 3.7; face counts persist between fights; the limit resets each fight. | ENG-04, ENG-01b | S |
| FE-S4 | Show face counts on dice and a short face-gain effect when Whetstone adds a face. | Frontend | The player can see which dice gained faces. | ENG-S4, FE-09 | S |
| ENG-S5 | Host levels and XP: add `level` and `xp` to the run-state schema (level 1 to 20, xp a whole number 0 or more); XP per won fight `8 + 4 × floor`; level-up cost `10 + 5 × (L − 1)`; +8% max HP per level; stop at level 20. | Engine | Level and XP follow section 5.6; several level-ups from one XP gain resolve in order; same inputs give same level and XP. | ENG-05 | S |
| FE-S5 | Level-up beat after a won fight, XP bar, level on the host card and on Floor Mode candidate previews, HP gain shown. | Frontend | The player sees XP gained, the new level and the HP gain. | ENG-S5 | S |
| ENG-S6 | Shrine content schema: shrine with options, each with cost, effect and alignment delta; migrate `shrine_mercy` through `content.upsert`. Shrine rules from section 5.7, alignment stored from −10 to +10. | Engine | Schema exported and checked; `shrine_mercy` validates; choices apply cost, effect and alignment. | ENG-05 | M |
| FE-S6 | Shrine choice screen with the two options, their costs and effects, and the blade tint if cheap. | Frontend | Both choices work with mouse and keyboard; unavailable Mercy is shown disabled; the tint shows the lean without the number. | ENG-S6 | S |

### 8.4 Art and audio placeholders

| ID | Task | Acceptance criteria | Size |
| --- | --- | --- | --- |
| ART-01 | Placeholder painted shapes for Oath, the hosts (rigged parts: head, body, cloak, palette), the Grave Goblin, the Barrow Thrall, and dice. No pixel art. | Each part can be swapped for final art by asset id. | M |
| AUD-01 | Placeholder sounds: fall, dice roll, commit, hit, parry, steel chip, dice gained, through `runtime.audio`. | Sounds play on the right events and are in trailer captures. | S |

### 8.5 QA

| ID | Task | Acceptance criteria | Size |
| --- | --- | --- | --- |
| QA-01 | Property tests for the invariants in section 10. | Tests are property-based, with fixed seeds. | M |
| QA-02 | e2e playthrough: title, fall, host pick, fight with a parry, clear; plus shatter. Add Floor Mode if stretch 2 lands. | Passes in Chrome, Firefox and WebKit. | M |
| QA-03 | Playtest of the Jan 4 build with 3 players. | Players understand the two bars and Blade Heat without help; notes on confusing rules. | S |

## 9. Next milestone: the whole storyboard path

| ID | Task | Owner | Size |
| --- | --- | --- | --- |
| NEXT-01 | Any Jan 4 stretch task not finished | Engine, Frontend | S to M |
| NEXT-02 | Floor of 5 rooms with a floor map, rune pick after the first fight, rewards after later fights | Engine, Frontend | L |
| NEXT-03 | Rune effect blocks (`copy_die`, `echo_die`, `grow_die`, `split_die`) and the edge socket | Engine | M |
| NEXT-04 | Crossroads: a choice between a path with the Barrow Thrall, which threatens the host, and a path with the acid enemy, which damages steel | Engine, Frontend | M |
| NEXT-05 | QA adapter for the slice (`src/game/qaAdapter.ts`) following `tools/qa/adapter.ts` | Engine | M |

Later, not in these milestones: Willpower and map drive, mutiny, Body-Hopper, host levels above 3 and their perk tiers, more shrines and alignment effects, die surgery, enemy dice, the pommel, crossguard and tip sockets, and campfires.

### 9.1 Guard tasks

| ID | Task | Owner | Size |
| --- | --- | --- | --- |
| ENG-G1 | Add `guard` (plain, cross, serpents or wings) to the run state; add the deterministic forge events at the start of floors 4 and 7 and each guard's effect hook. Author `guard_plain`, `guard_chapel_cross`, `guard_coiled_serpents` and `guard_nightbird_wings` through the content tools, adding a schema field if needed. Acceptance: the same seed and choices always give the same guard, and the guard matches its alignment band at each forge event. | Engine | M |
| FE-G1 | Build a skippable guard change of about 2–3 seconds: Oath glows hot, the old guard cracks off and the new guard grows in place. Swap the rigged guard part, and show the current guard on the pause screen and run summary. Depends on ENG-G1 and the Art Director's three guard parts. | Frontend | M |
| QA-G1 | Fuzz that the guard always matches the alignment band at each forge event, that 100% of runs reaching floor 4 have changed guard by then, and that the coiled serpents' double Blade Heat stays within the runaway-math limits. | QA | S |
| AV-G1 | Placeholder art and audio for the guard change: the old guard cracking off and the new guard growing, with a sound for each, replaceable by final assets. Depends on FE-G1 to hook into the sequence. | Art, Sound | S |

### 9.2 Shrines, guards, rewards and endings content

The full run's shrines, guards, forges, rewards and endings use the storage convention in section 7. `ENG-S6` and `ENG-G1` still need to add the proper schemas and runtime behavior. The slice tables stay as they are, so the Jan 4 build and its next milestone keep their original offers.

| Content | Entries and tables | Rules for the engine |
| --- | --- | --- |
| Shrines | `shrine_mercy`, `shrine_release`, `shrine_altar`, `shrine_forge_saint`, `shrine_whisper_well` | Each shrine stores costs, effects and alignment under `good_*` and `evil_*` stats, matching CONCEPT.md. It references a `_good` and a `_evil` option entry. Each option's `name` holds its one line of grim text, and `alignment_delta` repeats the shrine's alignment change. |
| Shrine placement | `shrine_placement_rule`; tables `shrine_act_1`, `shrine_act_2`, `shrine_act_3` | The generator places at least one shrine on a reachable path on each of floors 1–9. Act 1 uses floors 1–3, Act 2 uses 4–6 and Act 3 uses 7–9. The forge-saint shrine starts in Act 2 because its evil option multiplies faces. On floor 9, the altar's good option adds its extra shrine to the current floor, on a reachable path after the altar. |
| Sorceress drive | `shrine_placement_rule` | `sorceress_shrine_drive_weight` is 3 and `default_shrine_drive_weight` is 1. This entry stores the sorceress's preference separately from the host class entries. |
| Guards | `guard_plain`, `guard_chapel_cross`, `guard_coiled_serpents`, `guard_nightbird_wings` | Oath starts with `guard_plain`. The chapel cross reduces parry damage to steel by 1, never below 0, using both `parry_steel_reduction` and the existing `steel_relief` name for the same single reduction. The coiled serpents multiply Blade Heat by 2. The night-bird wings offer 4 Floor Mode candidates. |
| Guard forges | `forge_floor_4`, `forge_floor_7` | The engine runs these deterministic events at the start of the named floor. Each lists its guards in `refs` in this order: chapel cross, night-bird wings, coiled serpents. The first takes alignment at or above `vow_alignment_min`, the last takes alignment at or below `devour_alignment_max`, and the wings take everything between. Neither forge can choose `guard_plain`, and neither repairs steel. |
| Steel repairs | `forge_saint_repair`, `forge_rare_act_1`, `forge_rare_act_2`, `forge_rare_act_3`, `reward_hone_steel` | `shrine_forge_saint` refers to `forge_saint_repair`, which describes the same repair as the shrine's good option; apply that repair once. The rare forge tables `forge_act_1` through `forge_act_3` supply each act's rare repair event. `reward_hone_steel` appears there and remains in `slice_rewards`, with its original repair of 3 steel. |
| Rewards and campfires | `reward_act_1`, `reward_act_2`, `reward_act_3`, `reward_campfire`, `reward_campfires` | Act 1 keeps `reward_bind_wound` at 4 host HP. Later acts use `reward_stitch_flesh` (25% of host max HP) and `reward_grave_salve` (40%). The other rewards are `reward_gather_dice`, `reward_still_breath` and `reward_calm_host`. None of the act reward tables repairs steel. A campfire fully heals the host and never repairs steel. |
| Endings | `ending_vow`, `ending_devour`, `ending_mixed` | The engine checks alignment in half-point steps because whispers change it by −0.5. Vow is +4 or higher, Devour is −4 or lower, and the mixed ending is anything strictly between −4 and +4. Each ending references a narration entry, whose `name` is the narration line, and the guard to show on its end card. |

`guard_all`, `forge_guards`, `ending_all` and `shrine_placement` are catalogs. The engine chooses those entries by id or by the rules above rather than sampling them at random.

A shrine option is unavailable when the player can't pay its cost. Dice costs are 25% of the pool, rounded down and at least 1, and always leave at least 1 die; with only 1 die, the option is unavailable. The altar's good option needs at least 2 steel so that paying it doesn't end the run.

Suggested engine tasks, after `ENG-S6` and `ENG-G1`:
- **ENG-C1:** add narrative text fields for shrine options and endings, and migrate the option and narration entries into them through `content.upsert`.
- **ENG-C2:** add an ending schema and select the ending from the final alignment.
- **ENG-C3:** add guaranteed shrine placement to floor specs, with a reference to each act's shrine table, and add a shrine drive weight to host classes.
- **ENG-C4:** add reward, campfire and rare forge schemas and implement their effects.

## 10. QA and fuzz invariants

- Every turn resolves within a bounded number of steps and a bounded time, even with stacked Ghost Traits.
- The same seed and choices always give the same results.
- The same seed gives the same generated hosts, including class, traits, name, look, HP, Ego, map drive, tray bonus and class passive.
- No dice count, damage, steel or host HP is negative, NaN or infinite. Steel and host HP never go above their maximums.
- Blade Heat is 0 after every attack, and heat never exceeds the steel lost since the last attack.
- The pool never shrinks during fights. Only the shrine's Mercy choice removes dice.
- Every roll is an integer from 1 to the die's face count, and never NaN, Infinity or 0.
- The same seed gives the same roll for the same die at the same point in the run.
- Face counts are whole numbers of at least 1, never NaN or infinite, and never decrease during the slice.
- Face counts stay inside a per-floor band. For floor 1, the highest face count at the end of the floor is at most 6 + 6 × fights in the floor (12 after the Jan 4 fight, 36 after a 5-room floor). Later floors get their own bands when they are designed.
- Whetstone grants at most 6 face gains per fight.
- No host goes past level 20, and no host goes below level 1.
- Host level and XP math is deterministic: the same XP gains give the same level and XP.
- Host XP is never negative, and XP left over after a level-up is less than the next level's cost.
- Alignment always stays between −10 and +10.
- Once guards exist (ENG-G1): Blade Heat never exceeds twice the steel lost since the last attack, and only the coiled serpents guard allows the double amount.
- The shrine's Mercy choice never leaves the pool empty, and Bleed never raises host HP.
- A run ends only when steel reaches 0 or the fight is won (or the floor is cleared). Host death never ends the run once Floor Mode exists.
- The drawn dice count never exceeds about 2,000.
- For the next milestone's 5-room floor: across seeds 1 to 1,000, the careful bot clears at least 90% of runs, and the median dice count at floor clear stays between 10 and 22.

## 11. Locked decisions

James locked these decisions on Jan 1, 2027.

1. Hosts have no gift die, and a host's death costs Oath no steel.
2. After a host dies, the player picks the next host from 3 candidates.
3. Blade Heat is +10% per steel point lost, spent on the next attack.
4. The Jan 4 build opens with a pick of 3 generated hosts, instead of a fixed warrior.
5. If the host dies in the Jan 4 build before Floor Mode lands, the fight ends as described in section 3.4.
6. Whetstone adds at most 6 face gains per fight, and floor 1 dice have at most 6 faces plus 6 per fight.
7. Shrine of Mercy: the good choice gives +1 alignment and costs 25% of the dice; the evil choice gives −1 alignment.
8. New hosts start at level 1.

The locked decisions in [CONCEPT.md](CONCEPT.md) also apply where this spec uses them.
