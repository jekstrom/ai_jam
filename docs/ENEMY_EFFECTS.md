# Enemy Move-Effect System Spec

This spec defines the data model, rules text, telegraphs, resolution order, and QA checks for enemies in **Pip**. Every enemy is authored as validated JSON data. The fight resolver (`src/game/core/fightResolver.ts`) and content adapter (`src/game/core/fightContentAdapter.ts`) read this data directly so agents can add new enemies without writing per-enemy code.

## 1. Backward Compatibility

Existing slice enemies (such as `enemy_grave_goblin` and `enemy_barrow_thrall`) use `src/content/sliceSchemas.ts` with `hp`, `target` (`'host' | 'steel'`), and a repeating list of intents with `name`, `amount`, optional `telegraph`, and optional `warning`.

The new system keeps that shape valid. When an intent has no `effects` array, the adapter normalizes it to a single `damage` effect:

```ts
// target === 'host'
{ kind: 'damage', amount: intent.amount, target: 'host', parry: 'full' }

// target === 'steel'
{ kind: 'damage', amount: intent.amount, target: 'steel', parry: 'none' }
```

When an intent provides `effects`, the resolver executes `effects` in list order and ignores the legacy `amount` field. `EnemyDraftSchema` also accepts legacy `intents` directly (treated as `pattern: { kind: 'cycle', intents }`).

---

## 2. Effect Union (`EnemyEffectSchema`)

Every intent effect, trigger effect, and aura effect belongs to a strict Zod discriminated union keyed by `kind`. Each kind has a deterministic plain-English rules template in `src/content/enemyEffectsSchema.ts` (`renderEnemyEffectText`), so agents never write effect rules text by hand.

Amounts that scale into Act 2 and Act 3 (`amount`, `amountPerHit`, `threshold`, `cageHp`, `baseAmount`) accept either a non-negative safe integer or a canonical `BigNum` (`{ mantissa, exp10 }`).

| `kind` | Required / Key Fields | Behavior | Rules-Text Template |
| --- | --- | --- | --- |
| `damage` | `amount`, `target: 'host' \| 'steel'`, `parry: 'full' \| 'none' \| 'partial'`, `parryPercent?` (1–99 when `partial`) | Deals `amount` to host HP or Pip steel. `full`: parry absorbs up to `parryTotal`. `none`: parry absorbs 0. `partial`: parry absorbs at most `floor(amount * parryPercent / 100)`. | `Deal {amount} damage to {target} ({parryLabel}).` |
| `multiHit` | `hits` (1–20), `amountPerHit`, `target: 'host' \| 'steel'` | Strikes `hits` times for `amountPerHit` each. Each die in the parry tray blocks one hit, allocated left to right. Blocked hits deal 0 to host and cost 0 steel (unless a parry trigger fires). Unblocked hits hit `target`. | `Strike {hits} times for {amountPerHit} to {target}; each parry die blocks 1 hit.` |
| `bleed` | `amountPerTurn`, `turns` (1–20) | Adds a bleed stack on the host. Stacks add together and tick at turn start before rolling, ignoring parry. | `Apply {amountPerTurn} bleed for {turns} turns.` |
| `drain` | `amount`, `parry: 'full' \| 'none' \| 'partial'`, `parryPercent?`, `healRatio` (0.1–5, default 1) | Deals `amount` damage to the host. After parry, the enemy heals `floor(hostHpLost * healRatio)`. | `Drain {amount} host HP ({parryLabel}) and heal {pct}% of HP lost.` |
| `heal` | `amount`, `target: 'self' \| 'allies' \| 'lowestAlly'` | Restores `amount` HP to the target, capped at max HP. | `Heal {target} for {amount} HP.` |
| `gainArmor` | `source: 'flat' \| 'parriedDamage'`, `amount?` (for `flat`), `ratio?` (0.1–5, for `parriedDamage`) | Adds enemy armor (absorbed before enemy HP, persists until broken). `parriedDamage` converts damage absorbed by the player's parry into armor. | `Gain {amount} armor.` / `Gain armor equal to {pct}% of parried damage.` |
| `bindDie` | `count` (1–10), `selector: 'highest' \| 'lowest' \| 'leftmost' \| 'random'`, `turns` (1–5) | Freezes the selected die's rolled value for the next `turns` turns. Bound dice cannot be rerolled. | `Bind {count} {selector} die for {turns} turn(s).` |
| `swallowDie` | `count` (1–5), `selector`, `bonusFacesOnReturn` (0–20) | Removes selected dice from the pool and holds them inside the enemy. When the enemy dies, all held dice return with `+bonusFacesOnReturn` faces each. | `Swallow {count} {selector} die; return on death with +{bonus} faces.` |
| `stealDie` | `count` (1–5), `selector`, `duration: 'fight' \| 'turns'`, `turns?` | Removes selected dice from the pool for `turns` turns or until the fight ends (never permanently destroys dice). | `Steal {count} {selector} die for {duration}.` |
| `curseFace` | `mode: 'randomSeeded' \| 'fixed'`, `fixedFace?` (1–100) | Reveals a cursed number at turn start (for `randomSeeded`, rolls `1..min(6, maxDieFaces)` on the fight stream). Any player die showing that number deals its face value to the host when dice lock. | `Curse face {face}; dice rolling it hit the host for their value.` |
| `petrifyDie` | `count` (1–10), `selector`, `lockedValue` (default 1), `duration: 'fight' \| 'turns'`, `turns?` | Locks selected dice so they always roll `lockedValue` for the fight (or `turns` turns). | `Petrify {count} {selector} die to {lockedValue} for {duration}.` |
| `removeFace` | `amount` (1–20), `scope: 'parryDice' \| 'attackDice' \| 'allDice' \| 'selectedDice'`, `duration: 'fight' \| 'permanent'`, `minFaces` (default 2, >= 2), `selector?`, `count?` | Shrinks target dice by `amount` faces, never below `minFaces`. `fight` restores faces after combat; `permanent` persists for the run. | `Remove {amount} face(s) from {scope} for {duration} (min {minFaces}).` |
| `armorFloor` | `minDieValue` (2–100) | Aura or turn effect. Attack dice showing less than `minDieValue` deal 0 damage to this enemy. | `Ignore attack dice below {minDieValue}.` |
| `cage` | `threshold`, `cageHp`, `decayPerTurn` (positive), `blocksEnemyDamage: true` | Traps the host behind a cage. An attack must deal at least `threshold` in one turn to damage the cage (or break it outright when `cageHp <= threshold`). While the cage stands, HP damage cannot reach the enemy. At each turn end, `threshold` and `cageHp` drop by `decayPerTurn` (minimum 1) so no pool can softlock. | `Cage host (threshold {threshold}, HP {cageHp}, decays {decayPerTurn}/turn).` |
| `summon` | `enemyId`, `count` (1–4), `maxBodies` (1–6), `placement: 'right' \| 'left'` | Spawns up to `count` copies of `enemyId` as long as live body count stays at or below `maxBodies`. | `Summon {count} {enemyId} (max {maxBodies} bodies).` |
| `splitOnBigHit` | `threshold`, `intoCount` (2–3), `maxGenerations` (1–3), `maxBodies` (2–6) | When a single attack deals at least `threshold` damage and the enemy survives with HP >= `intoCount` and `generation < maxGenerations` and live bodies < `maxBodies`, splits into `intoCount` bodies with `floor(remainingHp / intoCount)` HP each (remainder to the leftmost body). | `On hit >= {threshold}, split into {intoCount} bodies (max gen {maxGenerations}).` |
| `copyHighestDie` | `multiplier` (0.5–5, default 1), `target: 'host' \| 'steel'`, `parry: 'full' \| 'none' \| 'partial'`, `parryPercent?`, `fallbackAmount` | Sets this enemy's next attack damage to `floor(highestAttackDieThisTurn * multiplier)`, or `fallbackAmount` if the player put no dice in the attack tray. | `Next attack deals {multiplier}x your highest attack die (min {fallbackAmount}).` |
| `rustSocket` | `count` (1–4), `selector: 'random' \| 'leftmost'`, `untilDeath: true` | Disables `count` active rune sockets on Pip until this enemy dies. Disabled sockets grant no passive or trigger effects. | `Rust {count} rune socket(s) shut until death.` |
| `rerollCost` | `amount`, `target: 'host' \| 'steel'` | Aura while alive. Each reroll action costs `amount` host HP or steel (cannot be parried). | `Rerolls cost {amount} {target} while alive.` |
| `blockHostSwap` | `duration: 'whileAlive' \| 'turns'`, `turns?` | Prevents voluntary host swaps and Floor Mode host selection rerolls while active. | `Block host swaps ({duration}).` |
| `infection` | `stacks` (1–10), `damagePerStack`, `carriesToNextHost: true` | Adds infection stacks to the run state. At turn start, deals `stacks * damagePerStack` to the host. When a host dies, stacks carry onto the next host instead of clearing. | `Apply {stacks} infection ({damagePerStack}/stack; carries to next host).` |
| `scaleWithDiceCount` | `baseAmount`, `k` (0.1–10), `maxMultiplier` (1–1000), `target`, `parry`, `parryPercent?` | Deals `floor(baseAmount * min(maxMultiplier, 1 + k * log10(max(1, ownedDiceCount))))` damage. Computes `log10` from `BigNum.exp10 + Math.log10(BigNum.mantissa)` so it handles up to `1e100` dice without overflow. | `Deal {baseAmount} x (1 + {k} * log10(dice), max {maxMultiplier}x) to {target}.` |
| `scaleWithAlignment` | `baseAmount`, `perPoint`, `direction: 'good' \| 'evil' \| 'abs'`, `target`, `parry`, `parryPercent?` | Deals `baseAmount + perPoint * alignmentFactor` where `alignmentFactor` is `max(0, alignment)` for `good`, `max(0, -alignment)` for `evil`, or `abs(alignment)` for `abs`. | `Deal {baseAmount} + {perPoint} per {direction} alignment to {target}.` |
| `execute` | `hpBelowPct` (1–99), `amount`, `parryToSurvive: 'full'`, `target: 'host'` | Deals `amount` host damage. If the host's HP is strictly below `hpBelowPct%` of max HP when the hit lands and the hit is not fully parried, the host dies outright. | `Deal {amount}; kills host below {hpBelowPct}% HP unless fully parried.` |
| `stun` | `target: 'self' \| 'host'`, `turns` (1–3) | Skips the target's next `turns` attack actions. A stunned enemy shows `STUNNED` and skips its intent strike. | `Stun {target} for {turns} turn(s).` |
| `reflect` | `condition: 'emptyParryTray'`, `onTriggerEffects` (non-empty list of non-reflect effects) | Checks `condition` before this intent's other effects fire. When met, cancels the rest of this intent and executes `onTriggerEffects` instead (for example, Gorgon Matron stuns herself when the player leaves the parry tray empty). | `If parry tray is empty, reflect and trigger counter-effect.` |
| `eatDiceInZone` | `zoneCount` (1–5), `duration: 'fight'` | Picks `zoneCount` distinct dice from the rolled pool using the seeded fight stream and marks them as landing in slime. Slime dice are removed for the rest of the fight after the turn resolves (or immediately if left unassigned). | `Slime eats {zoneCount} seeded dice for the fight.` |
| `absorbRolledFace` | `faceValue` (1–20), `scope: 'attackDice' \| 'parryDice' \| 'allDice'`, `duration: 'fight'` | Aura while alive. Any die in `scope` that rolls `faceValue` is absorbed for the rest of the fight after its tray resolves (dealing 0 if in attack tray). | `{scope} rolling {faceValue} are absorbed for the fight.` |
| `healOnParryParity` | `parity: 'even' \| 'odd'`, `healMode: 'dieValue' \| 'flat'`, `flatAmount?` | Aura while alive. Each die placed in the parry tray that shows an `even` (or `odd`) number heals this enemy for its face value (or `flatAmount`). | `Parry dice rolling {parity} heal this enemy.` |
| `rivalParry` | `parryDiceCount` (1–6), `parryDieFaces` (4–20), `bladeHeatRate` (0.1), `lockSteelLoss` (1–10) | Optional elite mechanic (Revenant Duelist). The enemy rolls its own parry dice, absorbs player attack damage up to its parry total, gains Blade Heat on steel loss, and when both sides parry on the same turn ("blades lock"), both Pip and the rival lose `lockSteelLoss` steel. | `Rival sword parries with {parryDiceCount}d{parryDieFaces}; blade lock costs both swords {lockSteelLoss} steel.` |

---

## 3. Passive Auras and Triggered Abilities

Enemies separate ongoing rules from per-turn intents using two optional arrays:

- **`auras`**: Effects active while the enemy is alive (for example `armorFloor`, `rerollCost`, `blockHostSwap`, `absorbRolledFace`, `healOnParryParity`, `rivalParry`). Auras turn off the instant the enemy dies.
- **`triggers`**: Reactive rules shaped as `{ id, on, threshold?, everyN?, condition?, effects }`.

Supported `on` events:

| `on` | Fires When | Extra Field |
| --- | --- | --- |
| `turnStart` | Start of each turn, before rolling | — |
| `turnEnd` | End of each turn, after enemy strikes | — |
| `onHit` | Pip's attack deals > 0 damage to this enemy | — |
| `onHurtByAtLeast` | A single turn's attack deals >= `threshold` to this enemy | `threshold` (BigNum or int) |
| `onParried` | Player puts at least one die in the parry tray against this enemy's strike | — |
| `onFullParried` | Player fully parries this enemy's strike (`parryTotal >= strikeDamage`) | — |
| `onDeath` | This enemy's HP reaches 0 | — |
| `hpBelowPct` | First time this enemy's HP drops below `threshold`% (1–99) | `threshold` |
| `everyNTurns` | Turn number `t` satisfies `t % everyN === 0` (at turn start) | `everyN` (1–10) |
| `onHostDeath` | The active host dies during this fight | — |

Optional `condition` on a trigger:
- `{ kind: 'hpBelowPct', pct }`
- `{ kind: 'bodiesLessThan', count }`
- `{ kind: 'alignmentAtLeast', value }`
- `{ kind: 'alignmentAtMost', value }`
- `{ kind: 'turnAtLeast', turn }`

---

## 4. Intent Patterns (`IntentPatternSchema`)

An enemy declares either the legacy `intents` array (equivalent to `cycle`) or an explicit `pattern`:

1. **`cycle`**: `{ kind: 'cycle', intents: EnemyIntent[] }`. Turn `t` (1-based) uses `intents[(t - 1) % intents.length]`.
2. **`weighted`**: `{ kind: 'weighted', noRepeat: boolean, entries: [{ intent, weight }] }`. Picks one intent per turn from the fight's seeded `enemyAi` stream. When `noRepeat` is true and there are at least 2 entries, excludes the previous turn's intent index.
3. **`conditional`**: `{ kind: 'conditional', rules: [{ when, intent }], fallback: EnemyIntent }`. Evaluates `rules` in order at intent-reveal time and picks the first matching rule, or `fallback`. Supported `when` predicates: `hpBelowPct`, `bodiesLessThan`, `alignmentAtLeast`, `alignmentAtMost`, `hostHpBelowPct`, `turnModEquals` (`mod`, `remainder`).
4. **`windup`**: `{ kind: 'windup', chargeTurns: 1..4, chargeIntent, payoffIntent, afterIntent? }`. Repeats `chargeTurns` turns of `chargeIntent`, then 1 turn of `payoffIntent`, then 1 turn of `afterIntent` (if present, e.g., self-stun), then loops.

---

## 5. Multi-Body Encounters (`EnemyEncounterSchema`)

Single enemies live as `enemy_*.json` entries. Multi-body encounters (such as Flayed Hounds and Twin Headsmen) live as separate `encounter_*.json` entries that reference enemy IDs:

- `bodies`: ordered left-to-right array of `{ enemyId, slotLabel?, hpOverride? }` (1 to 6 bodies).
- `sharedHp`: optional positive integer or `BigNum`. When present, all bodies share one HP pool; damaging any body reduces `sharedHp`, and when `sharedHp` hits 0 all bodies die simultaneously.
- `attackMode`: `'all'` (every alive body executes its intent left to right) or `'alternating'` (turn `t` activates body index `(t - 1) % aliveBodies.length`, so Twin Headsmen alternate left and right strikes).
- `overkillCarries`: boolean, **default `true`**. The player's attack tray always targets the leftmost alive body first. When `overkillCarries` is `true`, excess damage beyond the leftmost body's remaining HP carries left to right onto the next alive body in the same turn. When `false`, excess damage stops at the killed body.

---

## 6. Telegraphs (Stream Readability)

Players watching on stream must read an intent in under a second from across the room. The UI generates telegraphs from the intent's `effects` array—never from hand-written prose.

**Hard cap: at most 3 telegraph badges per intent.** When an intent contains more than 3 effects, `buildIntentTelegraph` sorts effects by severity priority (`execute` > `damage`/`multiHit`/`scale*`/`drain`/`copyHighestDie` > `cage`/`swallowDie`/`petrifyDie`/`curseFace`/`rustSocket` > `bleed`/`infection`/`removeFace`/`bindDie`/`eatDiceInZone` > `summon`/`gainArmor`/`heal`/`stun`/`reflect`) and renders the top 3.

| Effect `kind` | Icon Key | Number Badge | Example Warning Word |
| --- | --- | --- | --- |
| `damage` (host) | `sword_host` | `amount` | `STRIKE` / `HEAVY` |
| `damage` (steel) | `corrode_steel` | `amount` | `STEEL` (unparryable) |
| `multiHit` | `multi_slash` | `{hits}x{amountPerHit}` | `SWARM` |
| `bleed` | `blood_drop` | `{amountPerTurn}/t` | `BLEED` |
| `drain` | `fang_drain` | `amount` | `DRAIN` |
| `heal` | `heart_mend` | `+{amount}` | `HEAL` |
| `gainArmor` | `shield_iron` | `+{amount}` or `PARRY%` | `ARMOR` |
| `bindDie` | `chain_lock` | `{count}d` | `BIND` |
| `swallowDie` | `maw_swallow` | `-{count}d` | `SWALLOW` |
| `stealDie` | `hand_steal` | `-{count}d` | `STEAL` |
| `curseFace` | `skull_face` | `#{face}` | `CURSE {face}` |
| `petrifyDie` | `stone_die` | `{count}d->1` | `PETRIFY` |
| `removeFace` | `rust_chip` | `-{amount}f` | `RUST` |
| `armorFloor` | `plate_floor` | `<{minDieValue}=0` | `PLATED` |
| `cage` | `iron_cage` | `>={threshold}` | `CAGE` |
| `summon` | `skull_summon` | `+{count}` | `SUMMON` |
| `splitOnBigHit` | `ooze_split` | `>={threshold}` | `SPLIT` |
| `copyHighestDie` | `mirror_copy` | `x{multiplier}` | `COPY` |
| `rustSocket` | `socket_rust` | `-{count}R` | `RUST RUNE` |
| `rerollCost` | `cup_blood` | `-{amount}` | `TAX` |
| `blockHostSwap` | `anchor_lock` | `LOCK` | `NO SWAP` |
| `infection` | `plague_cloud` | `+{stacks}` | `PLAGUE` |
| `scaleWithDiceCount` | `dragon_hoard` | `resolvedAmount` | `HOARD` |
| `scaleWithAlignment` | `halo_scourge` | `resolvedAmount` | `ZEAL` |
| `execute` | `guillotine` | `<{hpBelowPct}%` | `EXECUTE` |
| `stun` | `stars_stun` | `{turns}t` | `STUNNED` |
| `reflect` | `mirror_gaze` | `0 PARRY` | `REFLECT` |
| `eatDiceInZone` | `slime_zone` | `{zoneCount}d` | `SLIME` |
| `absorbRolledFace` | `ooze_eat` | `#{faceValue}` | `EAT {faceValue}` |
| `healOnParryParity` | `chalice_even` | `EVEN` / `ODD` | `SOUL SIP` |
| `rivalParry` | `crossed_blades` | `{parryDiceCount}d` | `DUEL` |

---

## 7. Zod Schema Shape

The strict Zod schemas live in `src/content/enemyEffectsSchema.ts` and export JSON Schemas to `schemas/enemy-effects.schema.json` and `schemas/enemy-encounter.schema.json` via `npm run schemas:export`.

Key design rules:
- Every object uses `z.strictObject(...)` so unknown keys fail immediately.
- Every union uses `z.discriminatedUnion('kind', [...])` for fast, exact error paths in MCP and CLI tools.
- `AmountSchema` accepts a non-negative safe integer or a canonical `BigNum`.
- `EnemyDraftEntrySchema` wraps `schemaVersion: 1`, `id`, `kind: 'entity'`, `name`, `description` (one grim line, max 140 chars), `tags`, `tier: 'regular' | 'elite' | 'summon'`, `acts: [1 | 2 | 3]`, `floors: { min, max }`, `optional?: boolean`, and `enemy: EnemyEffectsConfigSchema`.
- `EnemyEncounterDraftSchema` wraps `schemaVersion: 1`, `id`, `kind: 'encounter'`, `name`, `description`, `tags`, `tier`, `acts`, `floors`, `optional?`, `bodies`, `sharedHp?`, `attackMode`, `overkillCarries`.
- `validateEnemyDraftSet(enemies, encounters)` validates all cross-references: every `summon.enemyId` and every `encounter.bodies[].enemyId` must exist in the roster, every ID must be unique, and every intent must produce a valid rules line and <= 3 telegraph icons.

---

## 8. Resolver Resolution Order

The fight resolver (`src/game/core/fightResolver.ts`) executes each turn in this exact order:

1. **Turn Start & Status Ticks**
   - Increment turn counter (`turn = 1, 2, ...`).
   - Run enemy `turnStart` and `everyNTurns` triggers left to right across alive bodies.
   - Tick host **bleed** and **infection** stacks. If host HP reaches 0 here, **host dies immediately** (enter Floor Mode; skip the rest of the turn; infection stacks carry over to the next host).
2. **Intent Reveal**
   - For each alive body, select its intent from its `pattern` (or legacy `intents`). Stunned bodies reveal a `STUNNED` no-op intent and decrement stun by 1 at turn end.
   - Resolve reveal-time effects: roll `curseFace` number on the fight stream, mark `eatDiceInZone` target slots on the fight stream, compute preview amounts for `scaleWithDiceCount` and `scaleWithAlignment`, and build the <= 3 badge telegraph.
3. **Roll & Dice-State Application**
   - Roll all active dice in Pip's pool (excluding `swallowDie` / `stealDie` held dice) using the fight's dice stream, respecting each die's current face count (after any `removeFace` reductions, floored at `minFaces`).
   - Apply `bindDie` (overwrite rolled value with previous turn's frozen value; mark non-rerollable) and `petrifyDie` (overwrite rolled value with `lockedValue`).
4. **Reroll Step (Player Input)**
   - Player chooses up to `rerollLimit` non-bound dice to reroll once.
   - If any alive enemy has a `rerollCost` aura, deduct `amount` from host HP or steel immediately (unparryable). If steel hits 0, Pip shatters immediately. If host HP hits 0, host dies immediately.
5. **Split & Curse Check (Player Input)**
   - Player assigns dice to the Attack Tray and Parry Tray.
   - Resolve `curseFace`: any die in either tray showing the cursed number deals its rolled value to host HP immediately. If host HP hits 0, host dies immediately.
   - Resolve `eatDiceInZone`: dice marked as slime-eaten are flagged for removal at turn end (if unassigned, remove now).
6. **Player Attack Resolution (Left to Right)**
   - Filter Attack Tray through `absorbRolledFace` (matching dice are removed for the fight and contribute 0) and `armorFloor` (dice < `minDieValue` contribute 0).
   - Sum remaining attack dice + host attack bonuses, multiply by `1 + 0.10 * bladeHeat`, and reset `bladeHeat` to 0.
   - Record `highestAttackDieThisTurn` for `copyHighestDie`.
   - If the leftmost alive target has an active `cage`: if total attack < `cage.threshold`, deal 0 damage to cage and enemy; otherwise subtract total attack from `cage.cageHp` (excess breaks the cage and spills onto the enemy).
   - If the target has `rivalParry`, roll rival parry dice, absorb up to rival parry total, and record rival steel loss / Blade Heat.
   - Apply remaining damage to enemy armor first, then enemy HP (or `sharedHp`), moving left to right across alive bodies if `overkillCarries` is `true`.
   - Fire `onHit`, `onHurtByAtLeast` (including `splitOnBigHit`), and `hpBelowPct` triggers on damaged bodies.
   - Check enemy deaths: any body at 0 HP dies immediately. Fire its `onDeath` triggers, release all `swallowDie` dice with `bonusFacesOnReturn`, un-rust sockets it rusted, and turn off its auras. If all bodies are dead, **player wins immediately** (skip enemy strikes).
7. **Enemy Strikes (Left to Right, Effects in List Order)**
   - Determine acting bodies (`all` alive bodies, or the active body for `alternating`).
   - For each acting body (skipping stunned or already-dead bodies):
     - Check `reflect` first. If its condition (`emptyParryTray`) holds, cancel the rest of this intent and run `onTriggerEffects`.
     - Check `healOnParryParity` aura: heal the enemy for each matching die in the player's parry tray.
     - Execute each effect in `intent.effects` in order:
       - **Single-hit damage / drain / execute / scaled damage**: compute `parryCap` (`full`: `parryTotal`, `none`: `0`, `partial`: `floor(dmg * parryPercent / 100)`). `absorbed = min(parryCap, dmg)`, `overflow = dmg - absorbed`. Apply host parry modifiers (Ward/Slip), deduct steel loss (track `steelLostThisTurn`), deduct `overflow` from host HP. For `drain`, heal enemy `floor(overflow * healRatio)`. For `execute`, if host HP < `hpBelowPct%` and `absorbed < dmg`, set host HP to 0.
       - **`multiHit`**: allocate parry dice left to right, 1 die = 1 blocked hit. Unblocked hits deal `amountPerHit` each to `target`.
       - Fire `onParried` / `onFullParried` triggers on the enemy (for example Rust Monster's `removeFace` on parry dice, or Rust King's `gainArmor` from parried damage).
     - After each body's strike, check defeat: if steel hits 0, **Pip shatters** (shatter beats host death on ties). If host HP hits 0, **host dies** (fire `onHostDeath` triggers and enter Floor Mode).
8. **End of Turn**
   - Set `bladeHeat = steelLostThisTurn`.
   - Grant +1 Memory Die (d6) if the player achieved at least one full parry this turn.
   - Decrement turn-based durations (bleed turns, stun turns, bind turns, temporary steals, cage decay by `decayPerTurn`).
   - Run enemy `turnEnd` triggers (for example Mother Ooze spawning a slime, or Gutter Ooze / slime zone cleanup).

### Ties and Edge Cases
- **Steel 0 and Host HP 0 on the same step:** Shatter wins (run ends).
- **Enemy killed mid-strike or on attack:** A dead body never executes its intent, never triggers `turnEnd`, and immediately returns all swallowed dice and un-rusts its sockets.
- **Host dies from turn-start bleed/infection:** Turn stops before roll; infection stacks carry onto the next host; bleed clears with the dead host.
- **Summons over `maxBodies`:** Excess summons are silently skipped; body count never exceeds `maxBodies`.
- **Splitting at 1 HP:** If `remainingHp < intoCount`, `splitOnBigHit` does not trigger (a 1 HP ooze cannot split into 0 HP bodies).
- **Execute vs Full Parry:** If `absorbed >= dmg` (a full parry), `execute` does not kill the host regardless of host HP percentage.
- **Cage softlock prevention:** Every turn end reduces `cage.threshold` and `cage.cageHp` by `decayPerTurn` (floor 1), guaranteeing any 3-die pool breaks the cage within a few turns.

---

## 9. Determinism and Big Numbers

- Every random choice (`weighted` intent, `curseFace`, `eatDiceInZone`, `bindDie`/`swallowDie`/`rustSocket` with `selector: 'random'`, `rivalParry` rolls) pulls from the seeded fight PRNG stream (`src/game/core/runStreams.ts`). No `Math.random()` is allowed.
- All damage, HP, armor, and cage amounts use `BigNum` internally. `scaleWithDiceCount` computes `log10(ownedDice)` directly as `ownedDice.exp10 + Math.log10(ownedDice.mantissa)` and clamps the multiplier to `maxMultiplier`, staying exact and finite up to `1e100` dice.

---

## 10. QA Fuzz Invariants

Property and fuzz tests for the resolver must assert all of the following across random seeds and all roster enemies:

1. **No negative resources:** Enemy HP, shared HP, armor, host HP, Pip steel, and die face counts never drop below 0; die face counts never drop below `minFaces` (minimum 2).
2. **Swallowed dice always return:** After any fight won against an enemy with `swallowDie`, every swallowed die is back in Pip's pool with its `bonusFacesOnReturn` applied.
3. **Body cap holds:** Live body count is always `>= 0` and `<= maxBodies` (hard ceiling 6).
4. **Splits terminate:** `generation` strictly increases on every split and never exceeds `maxGenerations`.
5. **Strict determinism:** Running the same fight seed, host, dice pool, and player action sequence twice produces byte-identical final states and event logs.
6. **Log-scale clamp safety:** `scaleWithDiceCount` stays within `[baseAmount, baseAmount * maxMultiplier]` for owned dice counts from `1` up to `1e100`.
7. **No cage softlock:** Even with minimum rolls (all 1s on 3d6), a cage's `decayPerTurn` reduces its threshold to breakable range within 6 turns.
8. **Roster winnability:** A sensible parrying bot beats every Act 1–3 regular enemy within 10 turns and every elite within 14 turns at its act's expected dice pool.

---

## 11. Build Order for the Resolver Team

Implement the resolver in 4 tiers so each tier unlocks playable enemies right away:

| Tier | Effects & Systems | Size | Enemies Unlocked |
| --- | --- | --- | --- |
| **Tier 1 (Core Combat)** | `damage` (`full`/`none`/`partial`), `multiHit`, `removeFace`, `armorFloor`, `stun`, `windup` pattern, `onParried` trigger | **S** | Grave Goblin, Barrow Thrall, **Carrion Swarm**, **Rust Monster**, **Pit Brute** |
| **Tier 2 (Status & Dice State)** | `bleed`, `drain`, `heal`, `gainArmor`, `bindDie`, `curseFace`, `copyHighestDie`, `rerollCost`, `blockHostSwap`, `infection`, `petrifyDie`, `reflect`, `healOnParryParity` | **M** | Chain Cultist, Tomb Lamprey, Bog Hag, Mirror Shade, Plague Bishop, Gorgon Matron, The Black Abbess |
| **Tier 3 (Bodies, Cages & Swallows)** | Multi-body encounters (`sharedHp`, `alternating`, `overkillCarries`), `summon`, `splitOnBigHit`, `absorbRolledFace`, `swallowDie`, `stealDie`, `cage`, `execute`, `eatDiceInZone`, `rustSocket`, `conditional`/`weighted` patterns | **L** | Flayed Hounds, Bone Piper, Gutter Ooze, Mother Ooze, The Rust King, The Many-Mouthed, Twin Headsmen, Iron Jailer |
| **Tier 4 (Scaling & Optional)** | `scaleWithDiceCount`, `scaleWithAlignment`, `rivalParry` (optional) | **S** | Hoard Wyrmling, Revenant Duelist (optional) |
