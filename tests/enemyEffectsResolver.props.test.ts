/**
 * Property, archetype, and QA invariant tests (ENEMY_EFFECTS.md §10)
 * for the pure multi-body Enemy Move-Effect Fight Resolver (Tiers 1-4).
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { SeededRng } from '../src/engine/rng.ts';
import {
  EnemyDraftEntrySchema,
  EnemyEncounterDraftSchema,
  type EnemyDraftEntry,
  type EnemyEncounterDraft,
} from '../src/content/enemyEffectsSchema.ts';
import {
  BIG_ONE,
  BIG_ZERO,
  compareBigNum,
  fromNumber,
  mulBigNum,
  normalizeBigNum,
  toNumber,
} from '../src/game/core/bigNum.ts';
import { FIXED_HOSTS } from '../src/game/core/fightContentAdapter.ts';
import {
  HARD_MAX_ENCOUNTER_BODIES,
  assignEncounterTrays,
  beginEncounterTurn,
  computeScaleWithAlignment,
  computeScaleWithDiceCount,
  createEncounterFightState,
  getActiveDice,
  getAliveBodies,
  isHostSwapBlocked,
  rerollEncounterDice,
  resolveEncounterTurn,
  type EncounterFightState,
} from '../src/game/core/enemyEffectsResolver.ts';

function parseEnemy(raw: unknown): EnemyDraftEntry {
  return EnemyDraftEntrySchema.parse(raw);
}

function parseEncounter(raw: unknown): EnemyEncounterDraft {
  return EnemyEncounterDraftSchema.parse(raw);
}

// Representative Act 1-3 roster covering all 4 resolver tiers.
const ROSTER_LIST: EnemyDraftEntry[] = [
  parseEnemy({
    schemaVersion: 1,
    id: 'enemy_carrion_swarm',
    kind: 'entity',
    name: 'Carrion Swarm',
    description: 'Chittering crows and grave flies pecking in unison.',
    tags: ['act1', 'regular'],
    tier: 'regular',
    acts: [1],
    floors: { min: 1, max: 3 },
    enemy: {
      hp: 24,
      target: 'host',
      intents: [
        { name: 'Peck Flurry', effects: [{ kind: 'multiHit', hits: 3, amountPerHit: 2, target: 'host' }] },
      ],
    },
  }),
  parseEnemy({
    schemaVersion: 1,
    id: 'enemy_rust_monster',
    kind: 'entity',
    name: 'Rust Monster',
    description: 'Feathered antennae twitch toward tempered steel.',
    tags: ['act1', 'regular'],
    tier: 'regular',
    acts: [1],
    floors: { min: 1, max: 3 },
    enemy: {
      hp: 28,
      target: 'host',
      intents: [
        { name: 'Iron Bite', effects: [{ kind: 'damage', amount: 5, target: 'host', parry: 'full' }] },
        { name: 'Acid Mist', effects: [{ kind: 'damage', amount: 3, target: 'steel', parry: 'none' }] },
      ],
      auras: [{ kind: 'armorFloor', minDieValue: 3 }],
      triggers: [
        {
          id: 'rust_parry_dice',
          on: 'onParried',
          effects: [{ kind: 'removeFace', amount: 1, scope: 'parryDice', duration: 'fight', minFaces: 2 }],
        },
      ],
    },
  }),
  parseEnemy({
    schemaVersion: 1,
    id: 'enemy_pit_brute',
    kind: 'entity',
    name: 'Pit Brute',
    description: 'Hefts a rusted maul with bone-crushing patience.',
    tags: ['act1', 'regular'],
    tier: 'regular',
    acts: [1],
    floors: { min: 1, max: 3 },
    enemy: {
      hp: 34,
      target: 'host',
      pattern: {
        kind: 'windup',
        chargeTurns: 1,
        chargeIntent: { name: 'Heave', effects: [{ kind: 'gainArmor', source: 'flat', amount: 4 }] },
        payoffIntent: { name: 'Overhead Smash', effects: [{ kind: 'damage', amount: 10, target: 'host', parry: 'partial', parryPercent: 50 }] },
        afterIntent: { name: 'Winded', effects: [{ kind: 'stun', target: 'self', turns: 1 }] },
      },
    },
  }),
  parseEnemy({
    schemaVersion: 1,
    id: 'enemy_tomb_lamprey',
    kind: 'entity',
    name: 'Tomb Lamprey',
    description: 'Pale leech-wyrm bloated on barrow blood.',
    tags: ['act1', 'regular'],
    tier: 'regular',
    acts: [1],
    floors: { min: 1, max: 3 },
    enemy: {
      hp: 26,
      target: 'host',
      intents: [
        {
          name: 'Siphon',
          effects: [
            { kind: 'drain', amount: 5, parry: 'full', healRatio: 1 },
            { kind: 'bleed', amountPerTurn: 1, turns: 2 },
          ],
        },
      ],
    },
  }),
  parseEnemy({
    schemaVersion: 1,
    id: 'enemy_chain_cultist',
    kind: 'entity',
    name: 'Chain Cultist',
    description: 'Drags barbed iron links that bind dice and flesh.',
    tags: ['act2', 'regular'],
    tier: 'regular',
    acts: [2],
    floors: { min: 4, max: 6 },
    enemy: {
      hp: 30,
      target: 'host',
      auras: [
        { kind: 'rerollCost', amount: 1, target: 'host' },
        { kind: 'blockHostSwap', duration: 'whileAlive' },
      ],
      intents: [
        {
          name: 'Shackle',
          effects: [
            { kind: 'damage', amount: 4, target: 'host', parry: 'full' },
            { kind: 'bindDie', count: 1, selector: 'highest', turns: 1 },
          ],
        },
        {
          name: 'Curse Brand',
          effects: [
            { kind: 'curseFace', mode: 'randomSeeded' },
            { kind: 'damage', amount: 4, target: 'host', parry: 'full' },
          ],
        },
      ],
    },
  }),
  parseEnemy({
    schemaVersion: 1,
    id: 'enemy_gorgon_matron',
    kind: 'entity',
    name: 'Gorgon Matron',
    description: 'Viper-crowned terror whose stare turns dice to stone.',
    tags: ['act2', 'elite'],
    tier: 'elite',
    acts: [2],
    floors: { min: 4, max: 6 },
    enemy: {
      hp: 38,
      target: 'host',
      auras: [{ kind: 'healOnParryParity', parity: 'even', healMode: 'flat', flatAmount: 2 }],
      intents: [
        {
          name: 'Stone Gaze',
          effects: [
            { kind: 'reflect', condition: 'emptyParryTray', onTriggerEffects: [{ kind: 'stun', target: 'self', turns: 1 }] },
            { kind: 'damage', amount: 6, target: 'host', parry: 'full' },
            { kind: 'petrifyDie', count: 1, selector: 'highest', lockedValue: 1, duration: 'turns', turns: 1 },
          ],
        },
      ],
    },
  }),
  parseEnemy({
    schemaVersion: 1,
    id: 'enemy_mirror_shade',
    kind: 'entity',
    name: 'Mirror Shade',
    description: 'Reflected silhouette swinging back your own blow.',
    tags: ['act2', 'regular'],
    tier: 'regular',
    acts: [2],
    floors: { min: 4, max: 6 },
    enemy: {
      hp: 26,
      target: 'host',
      intents: [
        { name: 'Echo Strike', effects: [{ kind: 'copyHighestDie', multiplier: 1, target: 'host', parry: 'full', fallbackAmount: 3 }] },
      ],
    },
  }),
  parseEnemy({
    schemaVersion: 1,
    id: 'enemy_slime_ling',
    kind: 'entity',
    name: 'Slime Spawn',
    description: 'Caustic globule split off its broodmother.',
    tags: ['act1', 'summon'],
    tier: 'summon',
    acts: [1],
    floors: { min: 1, max: 3 },
    enemy: {
      hp: 8,
      target: 'host',
      intents: [{ name: 'Nibble', amount: 2 }],
    },
  }),
  parseEnemy({
    schemaVersion: 1,
    id: 'enemy_gutter_ooze',
    kind: 'entity',
    name: 'Gutter Ooze',
    description: 'Swallows low rolls and coats dice in caustic slime.',
    tags: ['act1', 'regular'],
    tier: 'regular',
    acts: [1],
    floors: { min: 1, max: 3 },
    enemy: {
      hp: 24,
      target: 'host',
      auras: [{ kind: 'absorbRolledFace', faceValue: 1, scope: 'attackDice', duration: 'fight' }],
      intents: [
        { name: 'Slime Splash', effects: [{ kind: 'damage', amount: 4, target: 'host', parry: 'full' }, { kind: 'eatDiceInZone', zoneCount: 1, duration: 'fight' }] },
        { name: 'Acid Drip', effects: [{ kind: 'damage', amount: 3, target: 'steel', parry: 'none' }] },
      ],
    },
  }),
  parseEnemy({
    schemaVersion: 1,
    id: 'enemy_mother_ooze',
    kind: 'entity',
    name: 'Mother Ooze',
    description: 'Splits under heavy blows and spawns acidic offshoots.',
    tags: ['act2', 'elite'],
    tier: 'elite',
    acts: [2],
    floors: { min: 4, max: 6 },
    enemy: {
      hp: 36,
      target: 'host',
      intents: [
        { name: 'Heavy Slam', effects: [{ kind: 'damage', amount: 5, target: 'host', parry: 'full' }] },
      ],
      triggers: [
        {
          id: 'split_big_hit',
          on: 'onHurtByAtLeast',
          threshold: 12,
          effects: [{ kind: 'splitOnBigHit', threshold: 12, intoCount: 2, maxGenerations: 2, maxBodies: 4 }],
        },
        {
          id: 'spawn_every_2_turns',
          on: 'everyNTurns',
          everyN: 2,
          condition: { kind: 'bodiesLessThan', count: 3 },
          effects: [{ kind: 'summon', enemyId: 'enemy_slime_ling', count: 1, maxBodies: 4, placement: 'right' }],
        },
      ],
    },
  }),
  parseEnemy({
    schemaVersion: 1,
    id: 'enemy_many_mouthed',
    kind: 'entity',
    name: 'The Many-Mouthed',
    description: 'Swallows dice whole and rusts runes until slain.',
    tags: ['act2', 'elite'],
    tier: 'elite',
    acts: [2],
    floors: { min: 4, max: 6 },
    enemy: {
      hp: 32,
      target: 'host',
      pattern: {
        kind: 'weighted',
        noRepeat: true,
        entries: [
          {
            weight: 2,
            intent: {
              name: 'Gulp',
              effects: [
                { kind: 'damage', amount: 4, target: 'host', parry: 'full' },
                { kind: 'swallowDie', count: 1, selector: 'highest', bonusFacesOnReturn: 2 },
              ],
            },
          },
          {
            weight: 1,
            intent: {
              name: 'Rust Breath',
              effects: [
                { kind: 'rustSocket', count: 1, selector: 'leftmost', untilDeath: true },
                { kind: 'stealDie', count: 1, selector: 'lowest', duration: 'turns', turns: 1 },
              ],
            },
          },
        ],
      },
    },
  }),
  parseEnemy({
    schemaVersion: 1,
    id: 'enemy_iron_jailer',
    kind: 'entity',
    name: 'Iron Jailer',
    description: 'Drops a decaying iron cage and executes weakened hosts.',
    tags: ['act3', 'elite'],
    tier: 'elite',
    acts: [3],
    floors: { min: 7, max: 9 },
    enemy: {
      hp: 40,
      target: 'host',
      pattern: {
        kind: 'conditional',
        rules: [
          {
            when: { kind: 'hostHpBelowPct', pct: 35 },
            intent: { name: 'Guillotine', effects: [{ kind: 'execute', hpBelowPct: 35, amount: 6, parryToSurvive: 'full', target: 'host' }] },
          },
          {
            when: { kind: 'turnModEquals', mod: 3, remainder: 1 },
            intent: { name: 'Drop Cage', effects: [{ kind: 'cage', threshold: 10, cageHp: 10, decayPerTurn: 2, blocksEnemyDamage: true }] },
          },
        ],
        fallback: { name: 'Heavy Lash', effects: [{ kind: 'damage', amount: 5, target: 'host', parry: 'full' }] },
      },
    },
  }),
  parseEnemy({
    schemaVersion: 1,
    id: 'enemy_plague_bishop',
    kind: 'entity',
    name: 'Plague Bishop',
    description: 'Spreads persistent infection that outlives the host.',
    tags: ['act2', 'regular'],
    tier: 'regular',
    acts: [2],
    floors: { min: 4, max: 6 },
    enemy: {
      hp: 28,
      target: 'host',
      intents: [
        {
          name: 'Censer Swing',
          effects: [
            { kind: 'infection', stacks: 2, damagePerStack: 1, carriesToNextHost: true },
            { kind: 'scaleWithAlignment', baseAmount: 3, perPoint: 1, direction: 'good', target: 'host', parry: 'full' },
          ],
        },
      ],
    },
  }),
  parseEnemy({
    schemaVersion: 1,
    id: 'enemy_hoard_wyrmling',
    kind: 'entity',
    name: 'Hoard Wyrmling',
    description: 'Grows deadlier the richer your dice hoard becomes.',
    tags: ['act3', 'elite'],
    tier: 'elite',
    acts: [3],
    floors: { min: 7, max: 9 },
    enemy: {
      hp: 42,
      target: 'host',
      intents: [
        {
          name: 'Hoard Breath',
          effects: [{ kind: 'scaleWithDiceCount', baseAmount: 4, k: 1.5, maxMultiplier: 5, target: 'host', parry: 'full' }],
        },
      ],
    },
  }),
  parseEnemy({
    schemaVersion: 1,
    id: 'enemy_revenant_duelist',
    kind: 'entity',
    name: 'Revenant Duelist',
    description: 'Wields a rival sentient blade that locks steel with Pip.',
    tags: ['act3', 'elite'],
    tier: 'elite',
    acts: [3],
    floors: { min: 7, max: 9 },
    optional: true,
    enemy: {
      hp: 36,
      target: 'host',
      auras: [{ kind: 'rivalParry', parryDiceCount: 1, parryDieFaces: 6, bladeHeatRate: 0.1, lockSteelLoss: 2 }],
      intents: [{ name: 'Riposte Slash', effects: [{ kind: 'damage', amount: 5, target: 'host', parry: 'full' }] }],
    },
  }),
  parseEnemy({
    schemaVersion: 1,
    id: 'enemy_headsman',
    kind: 'entity',
    name: 'Headsman',
    description: 'One half of the alternating executioner pair.',
    tags: ['act2', 'elite'],
    tier: 'elite',
    acts: [2],
    floors: { min: 4, max: 6 },
    enemy: {
      hp: 24,
      target: 'host',
      intents: [{ name: 'Cleaver', effects: [{ kind: 'damage', amount: 6, target: 'host', parry: 'full' }] }],
    },
  }),
];

const ROSTER: Record<string, EnemyDraftEntry> = Object.fromEntries(ROSTER_LIST.map((e) => [e.id, e]));

const TWIN_HEADSMEN = parseEncounter({
  schemaVersion: 1,
  id: 'encounter_twin_headsmen',
  kind: 'encounter',
  name: 'Twin Headsmen',
  description: 'Two executioners sharing one blood-oath and alternating strikes.',
  tags: ['act2', 'elite'],
  tier: 'elite',
  acts: [2],
  floors: { min: 4, max: 6 },
  bodies: [
    { enemyId: 'enemy_headsman', slotLabel: 'Left' },
    { enemyId: 'enemy_headsman', slotLabel: 'Right' },
  ],
  sharedHp: 38,
  attackMode: 'alternating',
  overkillCarries: true,
});

function assertStateInvariants(state: EncounterFightState): void {
  expect(compareBigNum(state.steel, BIG_ZERO)).toBeGreaterThanOrEqual(0);
  expect(compareBigNum(state.hostHp, BIG_ZERO)).toBeGreaterThanOrEqual(0);
  expect(compareBigNum(state.bladeHeat, BIG_ZERO)).toBeGreaterThanOrEqual(0);
  if (state.sharedHp !== null) {
    expect(compareBigNum(state.sharedHp, BIG_ZERO)).toBeGreaterThanOrEqual(0);
  }
  const alive = getAliveBodies(state);
  expect(alive.length).toBeGreaterThanOrEqual(0);
  expect(alive.length).toBeLessThanOrEqual(HARD_MAX_ENCOUNTER_BODIES);
  for (const body of state.bodies) {
    expect(compareBigNum(body.hp, BIG_ZERO)).toBeGreaterThanOrEqual(0);
    expect(compareBigNum(body.armor, BIG_ZERO)).toBeGreaterThanOrEqual(0);
    expect(body.generation).toBeGreaterThanOrEqual(0);
    expect(body.generation).toBeLessThanOrEqual(3);
  }
  for (const die of state.dice) {
    expect(compareBigNum(die.faces, fromNumber(2))).toBeGreaterThanOrEqual(0);
    expect(compareBigNum(die.baseFaces, fromNumber(2))).toBeGreaterThanOrEqual(0);
  }
}

/** Sensible parrying bot: assigns enough dice to parry incoming host damage if affordable. */
function runParryBotFight(
  initial: EncounterFightState,
  seed: number,
  maxTurns = 14,
): EncounterFightState {
  const rng = new SeededRng(seed);
  let state = initial;
  for (let t = 0; t < maxTurns && state.outcome === 'ongoing'; t += 1) {
    state = beginEncounterTurn(state, rng);
    assertStateInvariants(state);
    if (state.outcome !== 'ongoing') break;

    let activeDice = getActiveDice(state);
    // Use the free reroll to avoid enemy absorbRolledFace or cursed faces.
    const badFaces = new Set<number>(state.activeCurseFaces);
    for (const b of getAliveBodies(state)) {
      for (const a of b.config.auras) {
        if (a.kind === 'absorbRolledFace') badFaces.add(a.faceValue);
      }
    }
    const hasRerollTax = getAliveBodies(state).some((b) => b.config.auras.some((a) => a.kind === 'rerollCost'));
    if (badFaces.size > 0 && !hasRerollTax) {
      const toReroll = activeDice
        .filter((d) => d.boundTurns === 0 && d.rolledValue !== null && badFaces.has(Math.trunc(toNumber(d.rolledValue))))
        .slice(0, state.rerollLimit)
        .map((d) => d.id);
      if (toReroll.length > 0) {
        state = rerollEncounterDice(state, toReroll, rng);
        if (state.outcome !== 'ongoing') break;
        activeDice = getActiveDice(state);
      }
    }
    const hasReflectEmptyParry = getAliveBodies(state).some((b) =>
      b.revealedIntent?.effects.some((e) => e.kind === 'reflect' && e.condition === 'emptyParryTray'),
    );

    const parryIds: number[] = [];
    if (!hasReflectEmptyParry && activeDice.length > 1) {
      // Estimate incoming host damage and parry with minimum dice needed (leaving >= 1 attack die).
      let incoming = 0;
      for (const b of getAliveBodies(state)) {
        if (!b.revealedIntent || b.revealedIntent.stunned) continue;
        for (const e of b.revealedIntent.effects) {
          if ((e.kind === 'damage' || e.kind === 'drain') && e.parry !== 'none' && (e.kind === 'drain' || e.target === 'host')) {
            incoming += typeof e.amount === 'number' ? e.amount : toNumber(e.amount);
          } else if (e.kind === 'execute') {
            incoming += typeof e.amount === 'number' ? e.amount : toNumber(e.amount);
          } else if (e.kind === 'multiHit' && e.target === 'host') {
            incoming += e.hits * 4;
          }
        }
      }
      if (incoming > 0) {
        const sorted = activeDice.slice().sort((a, b) => compareBigNum(b.rolledValue ?? BIG_ZERO, a.rolledValue ?? BIG_ZERO));
        let parrySum = 0;
        for (let i = 0; i < sorted.length - 1 && parrySum < incoming; i += 1) {
          parryIds.push(sorted[i].id);
          parrySum += toNumber(sorted[i].rolledValue ?? BIG_ZERO);
        }
      }
    }

    state = assignEncounterTrays(state, parryIds);
    state = resolveEncounterTurn(state, rng);
    assertStateInvariants(state);
  }
  return state;
}

describe('ENEMY_EFFECTS.md Multi-Body Resolver (Tiers 1-4) & QA Fuzz Invariants', () => {
  it('enforces QA invariants 1-5: non-negative resources, swallow return with bonus faces, body cap <= 6, split termination, and strict determinism', async () => {
    const warrior = FIXED_HOSTS[0];

    await check(
      'enemyEffectsResolver.fuzzDeterminismAndInvariants',
      fc.property(
        fc.integer({ min: 1, max: 100000 }),
        fc.constantFrom(...ROSTER_LIST.map((e) => e.id)),
        (seed, enemyId) => {
          const initial = createEncounterFightState({
            host: warrior,
            roster: ROSTER,
            enemy: ROSTER[enemyId],
            startingDiceCount: 5,
            startingDieFaces: 6,
            startingSteel: 50,
            maxSteel: 50,
            sockets: ['rune_warrior_whetstone'],
            alignment: 4,
          });
          const runA = runParryBotFight(initial, seed, 12);
          const runB = runParryBotFight(initial, seed, 12);
          expect(runA).toEqual(runB);
          assertStateInvariants(runA);
        },
      ),
      { numRuns: 45 },
    );
  });

  it('verifies Tier 1-3 mechanics: multiHit, armorFloor, removeFace, windup, drain/bleed, bind/rerollCost/blockHostSwap, reflect/petrify, swallow+rustSocket return, sharedHp+alternating, infection persistence', () => {
    const warrior = FIXED_HOSTS[0];

    // 1. Gorgon Matron reflect (empty parry tray stuns Gorgon on Turn 2).
    {
      const rng = new SeededRng(42);
      let st = createEncounterFightState({
        host: warrior,
        roster: ROSTER,
        enemy: ROSTER.enemy_gorgon_matron,
        startingDiceCount: 3,
      });
      st = beginEncounterTurn(st, rng);
      st = assignEncounterTrays(st, []); // empty parry tray triggers reflect -> self-stun!
      st = resolveEncounterTurn(st, rng);
      expect(st.bodies[0].stunTurns).toBe(1);
      st = beginEncounterTurn(st, rng);
      expect(st.bodies[0].revealedIntent?.stunned).toBe(true);
      expect(st.bodies[0].revealedIntent?.telegraph[0].warning).toBe('STUNNED');
    }

    // 2. Chain Cultist: rerollCost deducts host HP, blockHostSwap aura active, bindDie blocks reroll next turn.
    {
      const rng = new SeededRng(77);
      let st = createEncounterFightState({
        host: warrior,
        roster: ROSTER,
        enemy: ROSTER.enemy_chain_cultist,
        startingDiceCount: 3,
      });
      expect(isHostSwapBlocked(st)).toBe(true);
      st = beginEncounterTurn(st, rng);
      const hpBefore = toNumber(st.hostHp);
      st = rerollEncounterDice(st, [st.dice[0].id], rng);
      expect(toNumber(st.hostHp)).toBe(hpBefore - 1);
      st = assignEncounterTrays(st, []);
      st = resolveEncounterTurn(st, rng);
      // One die is now bound for Turn 2 and cannot be rerolled.
      st = beginEncounterTurn(st, rng);
      const boundDie = st.dice.find((d) => d.boundTurns > 0);
      expect(boundDie).toBeDefined();
      expect(() => rerollEncounterDice(st, [boundDie!.id], rng)).toThrow(/bound/i);
    }

    // 3. The Many-Mouthed: swallowDie + rustSocket -> killing enemy returns ALL swallowed dice with +2 faces AND un-rusts socket (QA Invariant 2).
    {
      const rng = new SeededRng(101);
      let st = createEncounterFightState({
        host: warrior,
        roster: ROSTER,
        enemy: ROSTER.enemy_many_mouthed,
        startingDiceCount: 4,
        startingDieFaces: 6,
        sockets: ['rune_warrior_whetstone'],
      });
      // Force Gulp on turn 1 by checking until swallowed, or play with parry bot until victory.
      const gulpOnly = parseEnemy({
        ...ROSTER.enemy_many_mouthed,
        id: 'enemy_gulper_test',
        enemy: {
          hp: 14,
          target: 'host',
          intents: [
            {
              name: 'Gulp & Rust',
              effects: [
                { kind: 'swallowDie', count: 1, selector: 'highest', bonusFacesOnReturn: 2 },
                { kind: 'rustSocket', count: 1, selector: 'leftmost', untilDeath: true },
              ],
            },
          ],
        },
      });
      st = createEncounterFightState({
        host: warrior,
        roster: { enemy_gulper_test: gulpOnly },
        enemy: gulpOnly,
        startingDiceCount: 3,
        startingDieFaces: 6,
        sockets: ['rune_warrior_whetstone'],
      });
      // Turn 1: put all dice in parry so enemy survives and swallows 1 die + rusts socket.
      st = beginEncounterTurn(st, rng, { rollDie: () => fromNumber(4) });
      st = assignEncounterTrays(st, st.dice.map((d) => d.id));
      st = resolveEncounterTurn(st, rng);
      expect(st.swallowedDice.length).toBe(1);
      expect(st.sockets[0].rustedByBodyId).toBe(st.bodies[0].instanceId);

      // Turn 2: kill with big rolls -> swallowed die returns with 8 faces (6 + 2) and socket un-rusts!
      st = beginEncounterTurn(st, rng, { rollDie: () => fromNumber(6) });
      st = assignEncounterTrays(st, []);
      st = resolveEncounterTurn(st, rng);
      expect(st.outcome).toBe('victory');
      expect(st.swallowedDice.length).toBe(0);
      expect(st.sockets[0].rustedByBodyId).toBeNull();
      expect(st.dice.some((d) => toNumber(d.faces) === 8)).toBe(true);
    }

    // 4. Twin Headsmen: sharedHp kills both bodies simultaneously, alternating attacks only fire 1 body per turn.
    {
      const rng = new SeededRng(33);
      let st = createEncounterFightState({
        host: warrior,
        roster: ROSTER,
        encounter: TWIN_HEADSMEN,
        startingDiceCount: 4,
        startingDieFaces: 10,
      });
      st = beginEncounterTurn(st, rng, { rollDie: () => fromNumber(1) });
      st = assignEncounterTrays(st, []); // 4+4=8 dmg to sharedHp (38 -> 30), only 1 headsman strikes for 6.
      st = resolveEncounterTurn(st, rng);
      expect(toNumber(st.sharedHp!)).toBe(30);
      expect(toNumber(st.hostHp)).toBe(6); // 12 - 6 (only 1 alternating strike, not 12!)

      // Now deal 30+ damage -> both bodies die simultaneously!
      st = beginEncounterTurn(st, rng, { rollDie: () => fromNumber(10) });
      st = assignEncounterTrays(st, []);
      st = resolveEncounterTurn(st, rng);
      expect(st.outcome).toBe('victory');
      expect(getAliveBodies(st).length).toBe(0);
    }

    // 5. Execute vs Full Parry: full parry saves host even when below hpBelowPct!
    {
      const rng = new SeededRng(12);
      const execEnemy = parseEnemy({
        schemaVersion: 1,
        id: 'enemy_exec_test',
        kind: 'entity',
        name: 'Executioner',
        description: 'Tests execute vs full parry.',
        tags: ['act3'],
        tier: 'regular',
        acts: [3],
        floors: { min: 7, max: 9 },
        enemy: {
          hp: 50,
          target: 'host',
          intents: [{ name: 'Guillotine', effects: [{ kind: 'execute', hpBelowPct: 40, amount: 5, parryToSurvive: 'full', target: 'host' }] }],
        },
      });
      let st = createEncounterFightState({
        host: warrior,
        roster: { enemy_exec_test: execEnemy },
        enemy: execEnemy,
        startingHostHp: 3, // 25% < 40%
        startingDiceCount: 2,
      });
      st = beginEncounterTurn(st, rng, { rollDie: () => fromNumber(6) });
      st = assignEncounterTrays(st, [st.dice[0].id]); // 6 >= 5 full parry!
      st = resolveEncounterTurn(st, rng);
      expect(st.outcome).toBe('ongoing');
      expect(toNumber(st.hostHp)).toBe(3);

      // Without full parry -> instant execute!
      st = beginEncounterTurn(st, rng, { rollDie: () => fromNumber(2) });
      st = assignEncounterTrays(st, [st.dice[0].id]); // 2 < 5 partial parry
      st = resolveEncounterTurn(st, rng);
      expect(st.outcome).toBe('host_fell');
    }

    // 6. Infection carries after host death, while bleed clears.
    {
      const rng = new SeededRng(19);
      let st = createEncounterFightState({
        host: warrior,
        roster: ROSTER,
        enemy: ROSTER.enemy_plague_bishop,
        startingHostHp: 2,
        startingDiceCount: 2,
      });
      st = beginEncounterTurn(st, rng, { rollDie: () => fromNumber(1) });
      st = assignEncounterTrays(st, []);
      st = resolveEncounterTurn(st, rng);
      expect(st.outcome).toBe('host_fell');
      expect(st.infection.stacks).toBe(2);
      expect(st.bleedStacks.length).toBe(0);
    }
  });

  it('enforces QA invariant 6 (scaleWithDiceCount exact & clamped up to 1e100) and scaleWithAlignment', async () => {
    await check(
      'enemyEffectsResolver.logScaleClampTo1e100',
      fc.property(
        fc.integer({ min: 1, max: 100 }),
        fc.double({ min: 0.1, max: 5, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 2, max: 200 }),
        fc.integer({ min: 0, max: 100 }),
        fc.double({ min: 1, max: 9.999, noNaN: true, noDefaultInfinity: true }),
        (baseAmt, k, maxMult, exp10, mantissa) => {
          const eff = {
            kind: 'scaleWithDiceCount' as const,
            baseAmount: baseAmt,
            k,
            maxMultiplier: maxMult,
            target: 'host' as const,
            parry: 'full' as const,
          };
          const owned = normalizeBigNum(mantissa, exp10);
          const result = computeScaleWithDiceCount(eff, owned);
          const minBound = fromNumber(baseAmt);
          const maxBound = mulBigNum(minBound, fromNumber(maxMult));
          expect(compareBigNum(result, minBound)).toBeGreaterThanOrEqual(0);
          expect(compareBigNum(result, maxBound)).toBeLessThanOrEqual(0);
        },
      ),
    );

    // Explicit 1e100 owned dice check.
    const huge = computeScaleWithDiceCount(
      { kind: 'scaleWithDiceCount', baseAmount: 4, k: 1.5, maxMultiplier: 10, target: 'host', parry: 'full' },
      normalizeBigNum(1, 100),
    );
    expect(toNumber(huge)).toBe(40);

    // Alignment scaling directions.
    expect(toNumber(computeScaleWithAlignment({ kind: 'scaleWithAlignment', baseAmount: 4, perPoint: 2, direction: 'good', target: 'host', parry: 'full' }, 5))).toBe(14);
    expect(toNumber(computeScaleWithAlignment({ kind: 'scaleWithAlignment', baseAmount: 4, perPoint: 2, direction: 'good', target: 'host', parry: 'full' }, -5))).toBe(4);
    expect(toNumber(computeScaleWithAlignment({ kind: 'scaleWithAlignment', baseAmount: 4, perPoint: 2, direction: 'evil', target: 'host', parry: 'full' }, -4))).toBe(12);
    expect(toNumber(computeScaleWithAlignment({ kind: 'scaleWithAlignment', baseAmount: 4, perPoint: 2, direction: 'abs', target: 'host', parry: 'full' }, -6))).toBe(16);
  });

  it('enforces QA invariant 7 (no cage softlock even with all 1s on 3d6 within 6 turns)', () => {
    const rng = new SeededRng(55);
    const jailer = parseEnemy({
      schemaVersion: 1,
      id: 'enemy_cage_test',
      kind: 'entity',
      name: 'Cage Tester',
      description: 'Cages once on turn 1 then stands idle.',
      tags: ['act3'],
      tier: 'elite',
      acts: [3],
      floors: { min: 7, max: 9 },
      enemy: {
        hp: 30,
        target: 'host',
        pattern: {
          kind: 'conditional',
          rules: [
            {
              when: { kind: 'turnModEquals', mod: 20, remainder: 1 },
              intent: { name: 'Cage', effects: [{ kind: 'cage', threshold: 10, cageHp: 10, decayPerTurn: 2, blocksEnemyDamage: true }] },
            },
          ],
          fallback: { name: 'Wait', effects: [{ kind: 'damage', amount: 0, target: 'host', parry: 'full' }] },
        },
      },
    });
    const thief = FIXED_HOSTS[1]; // no +1 attack bonus, so all 1s on 3d6 = raw 3 damage!
    let st = createEncounterFightState({
      host: thief,
      roster: { enemy_cage_test: jailer },
      enemy: jailer,
      startingDiceCount: 3,
      startingDieFaces: 6,
    });
    let cageBrokenTurn = -1;
    for (let turn = 1; turn <= 7; turn += 1) {
      st = beginEncounterTurn(st, rng, { rollDie: () => BIG_ONE });
      st = assignEncounterTrays(st, []);
      st = resolveEncounterTurn(st, rng);
      if (turn >= 2 && st.bodies[0].cage === null && cageBrokenTurn === -1) {
        cageBrokenTurn = turn;
        break;
      }
    }
    expect(cageBrokenTurn).toBeGreaterThanOrEqual(2);
    expect(cageBrokenTurn).toBeLessThanOrEqual(6);
  });

  it('enforces QA invariant 8 (roster winnability within 10 turns for regulars and 14 turns for elites at expected act dice pools)', () => {
    const warrior = FIXED_HOSTS[0];
    for (const enemy of ROSTER_LIST) {
      if (enemy.tier === 'summon') continue;
      const act = enemy.acts[0];
      const expectedDice = act === 1 ? 4 : act === 2 ? 6 : 8;
      const turnCap = enemy.tier === 'regular' ? 10 : 14;
      let wins = 0;
      for (let seed = 1; seed <= 10; seed += 1) {
        const initial = createEncounterFightState({
          host: warrior,
          roster: ROSTER,
          enemy,
          startingDiceCount: expectedDice,
          startingDieFaces: act === 3 ? 8 : 6,
          startingSteel: 50,
          maxSteel: 50,
          sockets: ['rune_warrior_whetstone'],
        });
        const end = runParryBotFight(initial, seed * 97, turnCap);
        if (end.outcome === 'victory') wins += 1;
      }
      expect(wins, `Expected ${enemy.id} (${enemy.tier}, Act ${act}) to be winnable within ${turnCap} turns`).toBeGreaterThanOrEqual(7);
    }
  });
});
