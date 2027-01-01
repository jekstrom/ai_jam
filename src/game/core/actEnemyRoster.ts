/**
 * Validated Act 1-3 Enemy & Multi-Body Encounter Catalog + 3 Multi-Phase Act Keeper Bosses.
 *
 * Implements the complete roster specified in docs/ENEMY_EFFECTS.md §11 (Tiers 1-4)
 * plus the three Act Keeper bosses (Floors 3, 6, 9) and alignment-variant Final Boss
 * from docs/CONCEPT.md. Every single enemy and encounter is pure Zod-validated data
 * consumable directly by `enemyEffectsResolver.ts` and `buildIntentTelegraph`.
 */
import { z } from 'zod';
import { asContentId } from '../../content/ids.ts';
import {
  EnemyDraftEntrySchema,
  EnemyEncounterDraftSchema,
  validateEnemyDraftSet,
  type EnemyAct,
  type EnemyDraftEntry,
  type EnemyEncounterDraft,
  type EnemyTier,
} from '../../content/enemyEffectsSchema.ts';

function enemyDraft(raw: Omit<z.input<typeof EnemyDraftEntrySchema>, 'schemaVersion' | 'kind'>): EnemyDraftEntry {
  return EnemyDraftEntrySchema.parse({
    schemaVersion: 1,
    kind: 'entity',
    ...raw,
  });
}

function encounterDraft(raw: Omit<z.input<typeof EnemyEncounterDraftSchema>, 'schemaVersion' | 'kind'>): EnemyEncounterDraft {
  return EnemyEncounterDraftSchema.parse({
    schemaVersion: 1,
    kind: 'encounter',
    ...raw,
  });
}

// ============================================================================
// Summon & Multi-Body Component Entries
// ============================================================================

export const ENEMY_FLAYED_HOUND = enemyDraft({
  id: asContentId('enemy_flayed_hound'),
  name: 'Flayed Hound',
  description: 'Skinless pack-hound that lunges in ragged unison.',
  tags: ['enemy', 'act1', 'pack'],
  tier: 'summon',
  acts: [1, 2],
  floors: { min: 1, max: 5 },
  enemy: {
    hp: 14,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Snap',
          telegraph: 'lunge',
          effects: [{ kind: 'damage', amount: 2, target: 'host', parry: 'full' }],
        },
        {
          name: 'Hamstring',
          telegraph: 'bite',
          effects: [
            { kind: 'damage', amount: 2, target: 'host', parry: 'full' },
            { kind: 'bleed', amountPerTurn: 1, turns: 2 },
          ],
        },
      ],
    },
    auras: [],
    triggers: [],
  },
});

export const ENEMY_BONE_THRALL = enemyDraft({
  id: asContentId('enemy_bone_thrall'),
  name: 'Bone Thrall',
  description: 'Wired ribs marched forward on the piper’s breath.',
  tags: ['enemy', 'summon', 'undead'],
  tier: 'summon',
  acts: [1, 2],
  floors: { min: 2, max: 6 },
  enemy: {
    hp: 12,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Claw',
          telegraph: 'slash',
          effects: [{ kind: 'damage', amount: 3, target: 'host', parry: 'full' }],
        },
      ],
    },
    auras: [],
    triggers: [],
  },
});

export const ENEMY_SLIME_LING = enemyDraft({
  id: asContentId('enemy_slime_ling'),
  name: 'Slime-Ling',
  description: 'Acid globule sloughed off a larger maw.',
  tags: ['enemy', 'summon', 'acid'],
  tier: 'summon',
  acts: [2, 3],
  floors: { min: 4, max: 8 },
  enemy: {
    hp: 14,
    target: 'steel',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Acid Spit',
          telegraph: 'hiss',
          warning: 'STEEL',
          effects: [{ kind: 'damage', amount: 2, target: 'steel', parry: 'none' }],
        },
      ],
    },
    auras: [],
    triggers: [],
  },
});

export const ENEMY_HEADSMAN_LEFT = enemyDraft({
  id: asContentId('enemy_headsman_left'),
  name: 'Left Headsman',
  description: 'Hooded executioner swinging the heavy cleaver.',
  tags: ['enemy', 'act2', 'elite', 'headsman'],
  tier: 'summon',
  acts: [2, 3],
  floors: { min: 5, max: 8 },
  enemy: {
    hp: 48,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Behead',
          telegraph: 'heavy',
          warning: 'EXECUTE',
          effects: [
            { kind: 'execute', hpBelowPct: 35, amount: 7, parryToSurvive: 'full', target: 'host' },
          ],
        },
        {
          name: 'Pommel Smash',
          telegraph: 'strike',
          effects: [
            { kind: 'damage', amount: 5, target: 'host', parry: 'full' },
            { kind: 'bindDie', count: 1, selector: 'lowest', turns: 1 },
          ],
        },
      ],
    },
    auras: [],
    triggers: [],
  },
});

export const ENEMY_HEADSMAN_RIGHT = enemyDraft({
  id: asContentId('enemy_headsman_right'),
  name: 'Right Headsman',
  description: 'Second executioner guarding the block with iron chain.',
  tags: ['enemy', 'act2', 'elite', 'headsman'],
  tier: 'summon',
  acts: [2, 3],
  floors: { min: 5, max: 8 },
  enemy: {
    hp: 48,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Iron Guard',
          telegraph: 'brace',
          effects: [
            { kind: 'gainArmor', source: 'flat', amount: 6 },
            { kind: 'damage', amount: 4, target: 'host', parry: 'full' },
          ],
        },
        {
          name: 'Cull Strike',
          telegraph: 'heavy',
          effects: [{ kind: 'damage', amount: 6, target: 'host', parry: 'partial', parryPercent: 75 }],
        },
      ],
    },
    auras: [],
    triggers: [],
  },
});

export const ENEMY_OATH_SHARD = enemyDraft({
  id: asContentId('enemy_oath_shard'),
  name: 'Broken Oath Shard',
  description: 'A jagged sliver of Pip’s forgotten vow hanging in mid-air.',
  tags: ['enemy', 'summon', 'act3', 'boss'],
  tier: 'summon',
  acts: [3],
  floors: { min: 9, max: 9 },
  enemy: {
    hp: 36,
    target: 'steel',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Splinter Hum',
          telegraph: 'hiss',
          effects: [{ kind: 'damage', amount: 2, target: 'steel', parry: 'none' }],
        },
      ],
    },
    auras: [],
    triggers: [],
  },
});

// ============================================================================
// Tier 1: Core Combat Enemies (Act 1)
// ============================================================================

export const ENEMY_CARRION_SWARM = enemyDraft({
  id: asContentId('enemy_carrion_swarm'),
  name: 'Carrion Swarm',
  description: 'A cloud of iron-beaked crows that peels meat strip by strip.',
  tags: ['enemy', 'act1', 'tier1'],
  tier: 'regular',
  acts: [1],
  floors: { min: 1, max: 3 },
  enemy: {
    hp: 32,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Peck Flurry',
          telegraph: 'swarm',
          effects: [{ kind: 'multiHit', hits: 3, amountPerHit: 2, target: 'host' }],
        },
        {
          name: 'Dive Frenzy',
          telegraph: 'swarm',
          effects: [{ kind: 'multiHit', hits: 2, amountPerHit: 3, target: 'host' }],
        },
      ],
    },
    auras: [],
    triggers: [],
  },
});

export const ENEMY_RUST_MONSTER = enemyDraft({
  id: asContentId('enemy_rust_monster'),
  name: 'Rust Monster',
  description: 'Feathered antennae drink tempered steel and pit bone dice.',
  tags: ['enemy', 'act1', 'act2', 'tier1', 'rust'],
  tier: 'regular',
  acts: [1, 2],
  floors: { min: 2, max: 5 },
  enemy: {
    hp: 36,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Gnaw Edge',
          telegraph: 'hiss',
          warning: 'STEEL',
          effects: [{ kind: 'damage', amount: 3, target: 'steel', parry: 'none' }],
        },
        {
          name: 'Carapace Ram',
          telegraph: 'strike',
          effects: [{ kind: 'damage', amount: 5, target: 'host', parry: 'full' }],
        },
      ],
    },
    auras: [],
    triggers: [
      {
        id: 'rust_parry_faces',
        on: 'onParried',
        effects: [{ kind: 'removeFace', amount: 1, scope: 'parryDice', duration: 'fight', minFaces: 2 }],
      },
    ],
  },
});

export const ENEMY_PIT_BRUTE = enemyDraft({
  id: asContentId('enemy_pit_brute'),
  name: 'Pit Brute',
  description: 'Riveted iron shoulder-plates deflect weak blows until he overextends.',
  tags: ['enemy', 'act1', 'tier1', 'armored'],
  tier: 'regular',
  acts: [1],
  floors: { min: 2, max: 3 },
  enemy: {
    hp: 40,
    target: 'host',
    pattern: {
      kind: 'windup',
      chargeTurns: 1,
      chargeIntent: {
        name: 'Heft Maul',
        telegraph: 'crouch',
        warning: 'HEAVY NEXT',
        effects: [{ kind: 'gainArmor', source: 'flat', amount: 4 }],
      },
      payoffIntent: {
        name: 'Crushing Slam',
        telegraph: 'heavy',
        effects: [{ kind: 'damage', amount: 9, target: 'host', parry: 'full' }],
      },
      afterIntent: {
        name: 'Off-Balance',
        telegraph: 'stunned',
        effects: [{ kind: 'stun', target: 'self', turns: 1 }],
      },
    },
    auras: [{ kind: 'armorFloor', minDieValue: 3 }],
    triggers: [],
  },
});

// ============================================================================
// Tier 2: Status & Dice-State Enemies (Acts 1-3)
// ============================================================================

export const ENEMY_CHAIN_CULTIST = enemyDraft({
  id: asContentId('enemy_chain_cultist'),
  name: 'Chain Cultist',
  description: 'Hooks dice in rusted links and saws open the host’s grip.',
  tags: ['enemy', 'act1', 'act2', 'tier2'],
  tier: 'regular',
  acts: [1, 2],
  floors: { min: 2, max: 5 },
  enemy: {
    hp: 36,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Shackle Roll',
          telegraph: 'chain',
          effects: [
            { kind: 'bindDie', count: 1, selector: 'lowest', turns: 1 },
            { kind: 'damage', amount: 4, target: 'host', parry: 'full' },
          ],
        },
        {
          name: 'Barbed Lash',
          telegraph: 'strike',
          effects: [
            { kind: 'damage', amount: 4, target: 'host', parry: 'full' },
            { kind: 'bleed', amountPerTurn: 1, turns: 2 },
          ],
        },
      ],
    },
    auras: [],
    triggers: [],
  },
});

export const ENEMY_TOMB_LAMPREY = enemyDraft({
  id: asContentId('enemy_tomb_lamprey'),
  name: 'Tomb Lamprey',
  description: 'Pale jawless leach that fattens on every unblocked drop.',
  tags: ['enemy', 'act1', 'act2', 'tier2'],
  tier: 'regular',
  acts: [1, 2],
  floors: { min: 2, max: 5 },
  enemy: {
    hp: 34,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Blood Siphon',
          telegraph: 'bite',
          effects: [{ kind: 'drain', amount: 5, parry: 'full', healRatio: 1 }],
        },
        {
          name: 'Thrash',
          telegraph: 'strike',
          effects: [{ kind: 'damage', amount: 4, target: 'host', parry: 'full' }],
        },
      ],
    },
    auras: [],
    triggers: [],
  },
});

export const ENEMY_BOG_HAG = enemyDraft({
  id: asContentId('enemy_bog_hag'),
  name: 'Bog Hag',
  description: 'Hexes a number on the bone and taxes every shaky reroll.',
  tags: ['enemy', 'act2', 'tier2', 'curse'],
  tier: 'regular',
  acts: [2],
  floors: { min: 4, max: 6 },
  enemy: {
    hp: 46,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Evil Eye',
          telegraph: 'hex',
          effects: [
            { kind: 'curseFace', mode: 'randomSeeded' },
            { kind: 'damage', amount: 4, target: 'host', parry: 'full' },
          ],
        },
        {
          name: 'Mire Claw',
          telegraph: 'strike',
          effects: [{ kind: 'damage', amount: 6, target: 'host', parry: 'full' }],
        },
      ],
    },
    auras: [{ kind: 'rerollCost', amount: 1, target: 'host' }],
    triggers: [],
  },
});

export const ENEMY_MIRROR_SHADE = enemyDraft({
  id: asContentId('enemy_mirror_shade'),
  name: 'Mirror Shade',
  description: 'Quicksilver wraith that returns Pip’s strongest die back at the host.',
  tags: ['enemy', 'act2', 'tier2'],
  tier: 'regular',
  acts: [2, 3],
  floors: { min: 4, max: 7 },
  enemy: {
    hp: 44,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Mirror Slash',
          telegraph: 'mirror',
          effects: [
            { kind: 'copyHighestDie', multiplier: 1, target: 'host', parry: 'full', fallbackAmount: 4 },
          ],
        },
        {
          name: 'Silver Edge',
          telegraph: 'strike',
          effects: [{ kind: 'damage', amount: 5, target: 'host', parry: 'full' }],
        },
      ],
    },
    auras: [],
    triggers: [],
  },
});

export const ENEMY_PLAGUE_BISHOP = enemyDraft({
  id: asContentId('enemy_plague_bishop'),
  name: 'Plague Bishop',
  description: 'Swings a censer whose rot clings to Pip and jumps to the next host.',
  tags: ['enemy', 'act2', 'act3', 'tier2', 'plague'],
  tier: 'elite',
  acts: [2, 3],
  floors: { min: 5, max: 8 },
  enemy: {
    hp: 58,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Censer Toll',
          telegraph: 'plague',
          effects: [
            { kind: 'infection', stacks: 1, damagePerStack: 1, carriesToNextHost: true },
            { kind: 'damage', amount: 4, target: 'host', parry: 'full' },
          ],
        },
        {
          name: 'Foul Benediction',
          telegraph: 'heal',
          effects: [
            { kind: 'heal', amount: 6, target: 'self' },
            { kind: 'damage', amount: 5, target: 'host', parry: 'full' },
          ],
        },
      ],
    },
    auras: [],
    triggers: [],
  },
});

export const ENEMY_GORGON_MATRON = enemyDraft({
  id: asContentId('enemy_gorgon_matron'),
  name: 'Gorgon Matron',
  description: 'Turns bone dice to stone unless Pip drops the guard and mirrors her gaze.',
  tags: ['enemy', 'act2', 'tier2', 'elite'],
  tier: 'elite',
  acts: [2, 3],
  floors: { min: 4, max: 7 },
  enemy: {
    hp: 54,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Stone Gaze',
          telegraph: 'gaze',
          effects: [
            {
              kind: 'reflect',
              condition: 'emptyParryTray',
              onTriggerEffects: [{ kind: 'stun', target: 'self', turns: 1 }],
            },
            { kind: 'petrifyDie', count: 1, selector: 'highest', lockedValue: 1, duration: 'turns', turns: 1 },
            { kind: 'damage', amount: 5, target: 'host', parry: 'full' },
          ],
        },
        {
          name: 'Serpent Lash',
          telegraph: 'strike',
          effects: [{ kind: 'damage', amount: 6, target: 'host', parry: 'full' }],
        },
      ],
    },
    auras: [],
    triggers: [],
  },
});

export const ENEMY_BLACK_ABBESS = enemyDraft({
  id: asContentId('enemy_black_abbess'),
  name: 'The Black Abbess',
  description: 'Drinks even parries, pins the host in place, and judges Pip’s sins.',
  tags: ['enemy', 'act3', 'tier2', 'elite'],
  tier: 'elite',
  acts: [3],
  floors: { min: 7, max: 8 },
  enemy: {
    hp: 68,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Absolution Scourge',
          telegraph: 'zeal',
          effects: [
            { kind: 'scaleWithAlignment', baseAmount: 5, perPoint: 1, direction: 'abs', target: 'host', parry: 'full' },
          ],
        },
        {
          name: 'Chalice Tithe',
          telegraph: 'strike',
          effects: [
            { kind: 'damage', amount: 6, target: 'host', parry: 'full' },
            { kind: 'bleed', amountPerTurn: 1, turns: 2 },
          ],
        },
      ],
    },
    auras: [
      { kind: 'healOnParryParity', parity: 'even', healMode: 'flat', flatAmount: 3 },
      { kind: 'blockHostSwap', duration: 'whileAlive' },
    ],
    triggers: [],
  },
});

// ============================================================================
// Tier 3: Multi-Body, Cages, Swallows, Splits & Summons (Acts 2-3)
// ============================================================================

export const ENEMY_BONE_PIPER = enemyDraft({
  id: asContentId('enemy_bone_piper'),
  name: 'Bone Piper',
  description: 'Plays a femur flute that raises bone thralls until silenced.',
  tags: ['enemy', 'act1', 'act2', 'tier3', 'summoner'],
  tier: 'regular',
  acts: [1, 2],
  floors: { min: 3, max: 6 },
  enemy: {
    hp: 34,
    target: 'host',
    pattern: {
      kind: 'conditional',
      rules: [
        {
          when: { kind: 'bodiesLessThan', count: 2 },
          intent: {
            name: 'Dirge Call',
            telegraph: 'summon',
            effects: [
              { kind: 'summon', enemyId: asContentId('enemy_bone_thrall'), count: 1, maxBodies: 3, placement: 'right' },
              { kind: 'damage', amount: 2, target: 'host', parry: 'full' },
            ],
          },
        },
      ],
      fallback: {
        name: 'Marrow Hymn',
        telegraph: 'heal',
        effects: [
          { kind: 'heal', amount: 4, target: 'allies' },
          { kind: 'damage', amount: 4, target: 'host', parry: 'full' },
        ],
      },
    },
    auras: [],
    triggers: [],
  },
});

export const ENEMY_GUTTER_OOZE = enemyDraft({
  id: asContentId('enemy_gutter_ooze'),
  name: 'Gutter Ooze',
  description: 'Sprawls across the stone, digesting whichever die lands in its slime.',
  tags: ['enemy', 'act2', 'tier3', 'acid'],
  tier: 'regular',
  acts: [2],
  floors: { min: 4, max: 6 },
  enemy: {
    hp: 46,
    target: 'steel',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Slime Trap',
          telegraph: 'slime',
          effects: [
            { kind: 'eatDiceInZone', zoneCount: 1, duration: 'fight' },
            { kind: 'damage', amount: 2, target: 'steel', parry: 'none' },
          ],
        },
        {
          name: 'Lye Splash',
          telegraph: 'hiss',
          effects: [{ kind: 'damage', amount: 3, target: 'steel', parry: 'none' }],
        },
      ],
    },
    auras: [],
    triggers: [],
  },
});

export const ENEMY_MOTHER_OOZE = enemyDraft({
  id: asContentId('enemy_mother_ooze'),
  name: 'Mother Ooze',
  description: 'Swallows weak rolls of 1 and splits apart under heavy blows.',
  tags: ['enemy', 'act2', 'tier3', 'elite', 'acid'],
  tier: 'elite',
  acts: [2, 3],
  floors: { min: 5, max: 8 },
  enemy: {
    hp: 62,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Acid Wash',
          telegraph: 'hiss',
          effects: [{ kind: 'damage', amount: 2, target: 'steel', parry: 'none' }],
        },
        {
          name: 'Pseudopod Slam',
          telegraph: 'strike',
          effects: [{ kind: 'damage', amount: 5, target: 'host', parry: 'full' }],
        },
      ],
    },
    auras: [{ kind: 'absorbRolledFace', faceValue: 1, scope: 'attackDice', duration: 'fight' }],
    triggers: [
      {
        id: 'mother_split',
        on: 'onHurtByAtLeast',
        threshold: 22,
        effects: [{ kind: 'splitOnBigHit', threshold: 22, intoCount: 2, maxGenerations: 1, maxBodies: 4 }],
      },
      {
        id: 'mother_spawn',
        on: 'everyNTurns',
        everyN: 3,
        condition: { kind: 'bodiesLessThan', count: 3 },
        effects: [{ kind: 'summon', enemyId: asContentId('enemy_slime_ling'), count: 1, maxBodies: 4, placement: 'right' }],
      },
    ],
  },
});

export const ENEMY_MANY_MOUTHED = enemyDraft({
  id: asContentId('enemy_many_mouthed'),
  name: 'The Many-Mouthed',
  description: 'Gulps Pip’s dice whole; slay it to split its belly and claim sharper bones.',
  tags: ['enemy', 'act2', 'act3', 'tier3', 'elite'],
  tier: 'elite',
  acts: [2, 3],
  floors: { min: 5, max: 8 },
  enemy: {
    hp: 52,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Gulp Bone',
          telegraph: 'maw',
          effects: [
            { kind: 'swallowDie', count: 1, selector: 'highest', bonusFacesOnReturn: 2 },
            { kind: 'damage', amount: 4, target: 'host', parry: 'full' },
          ],
        },
        {
          name: 'Snatch Fingers',
          telegraph: 'steal',
          effects: [
            { kind: 'stealDie', count: 1, selector: 'lowest', duration: 'turns', turns: 1 },
            { kind: 'damage', amount: 5, target: 'host', parry: 'full' },
          ],
        },
      ],
    },
    auras: [],
    triggers: [],
  },
});

export const ENEMY_IRON_JAILER = enemyDraft({
  id: asContentId('enemy_iron_jailer'),
  name: 'Iron Jailer',
  description: 'Drops a decaying rib-cage over the host and rusts a rune socket shut.',
  tags: ['enemy', 'act2', 'act3', 'tier3', 'elite'],
  tier: 'elite',
  acts: [2, 3],
  floors: { min: 5, max: 8 },
  enemy: {
    hp: 58,
    target: 'host',
    pattern: {
      kind: 'weighted',
      noRepeat: true,
      entries: [
        {
          weight: 2,
          intent: {
            name: 'Drop Cage',
            telegraph: 'cage',
            effects: [
              { kind: 'cage', threshold: 6, cageHp: 12, decayPerTurn: 2, blocksEnemyDamage: true },
              { kind: 'damage', amount: 4, target: 'host', parry: 'full' },
            ],
          },
        },
        {
          weight: 2,
          intent: {
            name: 'Lock Socket',
            telegraph: 'rust',
            effects: [
              { kind: 'rustSocket', count: 1, selector: 'leftmost', untilDeath: true },
              { kind: 'damage', amount: 5, target: 'host', parry: 'full' },
            ],
          },
        },
        {
          weight: 3,
          intent: {
            name: 'Keyring Bludgeon',
            telegraph: 'strike',
            effects: [{ kind: 'damage', amount: 6, target: 'host', parry: 'full' }],
          },
        },
      ],
    },
    auras: [],
    triggers: [],
  },
});

// ============================================================================
// Tier 4: Scaling & Optional Enemies (Act 3)
// ============================================================================

export const ENEMY_HOARD_WYRMLING = enemyDraft({
  id: asContentId('enemy_hoard_wyrmling'),
  name: 'Hoard Wyrmling',
  description: 'Grows hotter for every order of magnitude in Pip’s rolling tide.',
  tags: ['enemy', 'act3', 'tier4', 'elite'],
  tier: 'elite',
  acts: [3],
  floors: { min: 7, max: 8 },
  enemy: {
    hp: 72,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Hoard Flame',
          telegraph: 'hoard',
          effects: [
            { kind: 'scaleWithDiceCount', baseAmount: 4, k: 0.5, maxMultiplier: 4, target: 'host', parry: 'full' },
          ],
        },
        {
          name: 'Scale Bastion',
          telegraph: 'brace',
          effects: [
            { kind: 'gainArmor', source: 'flat', amount: 8 },
            { kind: 'damage', amount: 5, target: 'host', parry: 'full' },
          ],
        },
      ],
    },
    auras: [],
    triggers: [],
  },
});

export const ENEMY_REVENANT_DUELIST = enemyDraft({
  id: asContentId('enemy_revenant_duelist'),
  name: 'Revenant Duelist',
  description: 'Wields a rival sentient blade that parries Pip and locks steel.',
  tags: ['enemy', 'act3', 'tier4', 'elite', 'rival'],
  tier: 'elite',
  acts: [3],
  floors: { min: 7, max: 8 },
  optional: true,
  enemy: {
    hp: 64,
    target: 'host',
    pattern: {
      kind: 'cycle',
      intents: [
        {
          name: 'Riposte Thrust',
          telegraph: 'duel',
          effects: [{ kind: 'damage', amount: 6, target: 'host', parry: 'full' }],
        },
        {
          name: 'Cross-Guard Feint',
          telegraph: 'strike',
          effects: [
            { kind: 'damage', amount: 5, target: 'host', parry: 'partial', parryPercent: 75 },
            { kind: 'gainArmor', source: 'flat', amount: 4 },
          ],
        },
      ],
    },
    auras: [
      { kind: 'rivalParry', parryDiceCount: 2, parryDieFaces: 6, bladeHeatRate: 0.1, lockSteelLoss: 2 },
    ],
    triggers: [],
  },
});

// ============================================================================
// Multi-Body Encounters (docs/ENEMY_EFFECTS.md §5 & §11)
// ============================================================================

export const ENCOUNTER_FLAYED_HOUNDS = encounterDraft({
  id: asContentId('encounter_flayed_hounds'),
  name: 'Flayed Hounds',
  description: 'Three skinless hounds lunging together; overkill tears cleanly down the line.',
  tags: ['encounter', 'act1', 'tier3', 'pack'],
  tier: 'regular',
  acts: [1],
  floors: { min: 2, max: 3 },
  bodies: [
    { enemyId: asContentId('enemy_flayed_hound'), slotLabel: 'Lead Hound' },
    { enemyId: asContentId('enemy_flayed_hound'), slotLabel: 'Flank Hound' },
    { enemyId: asContentId('enemy_flayed_hound'), slotLabel: 'Rear Hound' },
  ],
  attackMode: 'all',
  overkillCarries: true,
});

export const ENCOUNTER_TWIN_HEADSMEN = encounterDraft({
  id: asContentId('encounter_twin_headsmen'),
  name: 'Twin Headsmen',
  description: 'Two hooded executioners sharing one blood-bound life and alternating blows.',
  tags: ['encounter', 'act2', 'tier3', 'elite'],
  tier: 'elite',
  acts: [2, 3],
  floors: { min: 5, max: 8 },
  bodies: [
    { enemyId: asContentId('enemy_headsman_left'), slotLabel: 'Left Headsman' },
    { enemyId: asContentId('enemy_headsman_right'), slotLabel: 'Right Headsman' },
  ],
  sharedHp: 74,
  attackMode: 'alternating',
  overkillCarries: true,
});

// ============================================================================
// Three Multi-Phase Act Keeper Bosses (Floors 3, 6, 9 — docs/CONCEPT.md)
// ============================================================================

export const BOSS_ACT_1_BARROW_WARDEN = enemyDraft({
  id: asContentId('boss_barrow_warden'),
  name: 'The Barrow Warden',
  description: 'Act 1 Keeper: iron-plated sentinel who drops an iron cage at half health.',
  tags: ['boss', 'keeper', 'act1', 'floor3'],
  tier: 'boss',
  acts: [1],
  floors: { min: 3, max: 3 },
  enemy: {
    hp: 72,
    target: 'host',
    pattern: {
      kind: 'conditional',
      rules: [
        {
          when: { kind: 'hpBelowPct', pct: 50 },
          intent: {
            name: 'Warden’s Reckoning',
            telegraph: 'heavy',
            warning: 'PHASE 2',
            effects: [
              { kind: 'multiHit', hits: 2, amountPerHit: 4, target: 'host' },
              { kind: 'damage', amount: 2, target: 'steel', parry: 'none' },
            ],
          },
        },
        {
          when: { kind: 'turnModEquals', mod: 3, remainder: 0 },
          intent: {
            name: 'Barrow Cleave',
            telegraph: 'heavy',
            warning: 'HEAVY',
            effects: [{ kind: 'damage', amount: 9, target: 'host', parry: 'full' }],
          },
        },
      ],
      fallback: {
        name: 'Iron Halberd',
        telegraph: 'strike',
        effects: [
          { kind: 'damage', amount: 5, target: 'host', parry: 'full' },
          { kind: 'gainArmor', source: 'flat', amount: 3 },
        ],
      },
    },
    auras: [{ kind: 'armorFloor', minDieValue: 2 }],
    triggers: [
      {
        id: 'warden_phase_2_cage',
        on: 'hpBelowPct',
        threshold: 50,
        effects: [
          { kind: 'cage', threshold: 6, cageHp: 10, decayPerTurn: 2, blocksEnemyDamage: true },
          { kind: 'gainArmor', source: 'flat', amount: 6 },
        ],
      },
      {
        id: 'warden_parry_plate',
        on: 'onParried',
        effects: [{ kind: 'gainArmor', source: 'parriedDamage', ratio: 0.5 }],
      },
    ],
  },
});

export const BOSS_ACT_2_RUST_KING = enemyDraft({
  id: asContentId('boss_rust_king'),
  name: 'The Rust King',
  description: 'Act 2 Keeper: swallows Pip’s steel and runes, turning parried blows into slag plate.',
  tags: ['boss', 'keeper', 'act2', 'floor6', 'rust'],
  tier: 'boss',
  acts: [2],
  floors: { min: 6, max: 6 },
  enemy: {
    hp: 110,
    target: 'host',
    pattern: {
      kind: 'conditional',
      rules: [
        {
          when: { kind: 'hpBelowPct', pct: 60 },
          intent: {
            name: 'Molten Flood',
            telegraph: 'hoard',
            warning: 'PHASE 2',
            effects: [
              { kind: 'scaleWithDiceCount', baseAmount: 4, k: 0.6, maxMultiplier: 4, target: 'host', parry: 'full' },
              { kind: 'damage', amount: 2, target: 'steel', parry: 'none' },
            ],
          },
        },
        {
          when: { kind: 'turnModEquals', mod: 3, remainder: 0 },
          intent: {
            name: 'Devour Socket',
            telegraph: 'rust',
            effects: [
              { kind: 'rustSocket', count: 1, selector: 'leftmost', untilDeath: true },
              { kind: 'damage', amount: 6, target: 'host', parry: 'full' },
            ],
          },
        },
      ],
      fallback: {
        name: 'Corrosive Scepter',
        telegraph: 'strike',
        effects: [
          { kind: 'damage', amount: 6, target: 'host', parry: 'full' },
          { kind: 'damage', amount: 2, target: 'steel', parry: 'none' },
        ],
      },
    },
    auras: [],
    triggers: [
      {
        id: 'rust_king_phase_2_swallow',
        on: 'hpBelowPct',
        threshold: 60,
        effects: [
          { kind: 'swallowDie', count: 1, selector: 'highest', bonusFacesOnReturn: 4 },
          { kind: 'gainArmor', source: 'flat', amount: 10 },
        ],
      },
      {
        id: 'rust_king_slag_armor',
        on: 'onParried',
        effects: [
          { kind: 'gainArmor', source: 'parriedDamage', ratio: 0.5 },
          { kind: 'removeFace', amount: 1, scope: 'parryDice', duration: 'fight', minFaces: 2 },
        ],
      },
    ],
  },
});

export const BOSS_ACT_3_SEALED_THRONE = enemyDraft({
  id: asContentId('boss_sealed_throne'),
  name: 'The Oath-Breaker',
  description: 'Act 3 Final Boss: shifts form to match Pip’s Vow, Mixed, or Devour alignment.',
  tags: ['boss', 'keeper', 'act3', 'floor9', 'final_boss'],
  tier: 'boss',
  acts: [3],
  floors: { min: 9, max: 9 },
  enemy: {
    hp: 145,
    target: 'host',
    pattern: {
      kind: 'conditional',
      rules: [
        {
          when: { kind: 'alignmentAtLeast', value: 4 },
          intent: {
            name: 'Vow Trial',
            telegraph: 'zeal',
            warning: 'VOW FORM',
            effects: [
              { kind: 'scaleWithAlignment', baseAmount: 5, perPoint: 1, direction: 'good', target: 'host', parry: 'full' },
              { kind: 'gainArmor', source: 'flat', amount: 4 },
            ],
          },
        },
        {
          when: { kind: 'alignmentAtMost', value: -4 },
          intent: {
            name: 'Devour Reckoning',
            telegraph: 'guillotine',
            warning: 'DEVOUR FORM',
            effects: [
              { kind: 'execute', hpBelowPct: 30, amount: 7, parryToSurvive: 'full', target: 'host' },
              { kind: 'eatDiceInZone', zoneCount: 1, duration: 'fight' },
            ],
          },
        },
      ],
      fallback: {
        name: 'Shattered Memory',
        telegraph: 'hoard',
        warning: 'MIXED FORM',
        effects: [
          { kind: 'scaleWithDiceCount', baseAmount: 4, k: 0.6, maxMultiplier: 4, target: 'host', parry: 'full' },
          { kind: 'curseFace', mode: 'randomSeeded' },
        ],
      },
    },
    auras: [{ kind: 'armorFloor', minDieValue: 2 }],
    triggers: [
      {
        id: 'throne_phase_2_shards',
        on: 'hpBelowPct',
        threshold: 50,
        effects: [
          { kind: 'gainArmor', source: 'flat', amount: 12 },
          { kind: 'summon', enemyId: asContentId('enemy_oath_shard'), count: 1, maxBodies: 3, placement: 'right' },
        ],
      },
    ],
  },
});

// ============================================================================
// Complete Catalog & Query Helpers
// ============================================================================

export const ACT_ENEMY_DRAFTS: readonly EnemyDraftEntry[] = Object.freeze([
  // Summons & multi-body parts
  ENEMY_FLAYED_HOUND,
  ENEMY_BONE_THRALL,
  ENEMY_SLIME_LING,
  ENEMY_HEADSMAN_LEFT,
  ENEMY_HEADSMAN_RIGHT,
  ENEMY_OATH_SHARD,
  // Tier 1
  ENEMY_CARRION_SWARM,
  ENEMY_RUST_MONSTER,
  ENEMY_PIT_BRUTE,
  // Tier 2
  ENEMY_CHAIN_CULTIST,
  ENEMY_TOMB_LAMPREY,
  ENEMY_BOG_HAG,
  ENEMY_MIRROR_SHADE,
  ENEMY_PLAGUE_BISHOP,
  ENEMY_GORGON_MATRON,
  ENEMY_BLACK_ABBESS,
  // Tier 3
  ENEMY_BONE_PIPER,
  ENEMY_GUTTER_OOZE,
  ENEMY_MOTHER_OOZE,
  ENEMY_MANY_MOUTHED,
  ENEMY_IRON_JAILER,
  // Tier 4
  ENEMY_HOARD_WYRMLING,
  ENEMY_REVENANT_DUELIST,
  // 3 Multi-Phase Act Keeper Bosses
  BOSS_ACT_1_BARROW_WARDEN,
  BOSS_ACT_2_RUST_KING,
  BOSS_ACT_3_SEALED_THRONE,
]);

export const ACT_ENCOUNTER_DRAFTS: readonly EnemyEncounterDraft[] = Object.freeze([
  ENCOUNTER_FLAYED_HOUNDS,
  ENCOUNTER_TWIN_HEADSMEN,
]);

export const ACT_ENEMY_ROSTER_BY_ID: Readonly<Record<string, EnemyDraftEntry>> = Object.freeze(
  Object.fromEntries(ACT_ENEMY_DRAFTS.map((entry) => [entry.id, entry])),
);

export const ACT_ENCOUNTER_BY_ID: Readonly<Record<string, EnemyEncounterDraft>> = Object.freeze(
  Object.fromEntries(ACT_ENCOUNTER_DRAFTS.map((enc) => [enc.id, enc])),
);

/**
 * Validates the entire built-in Act 1-3 roster + multi-body encounters via `validateEnemyDraftSet`.
 */
export function validateActEnemyCatalog() {
  return validateEnemyDraftSet(ACT_ENEMY_DRAFTS, ACT_ENCOUNTER_DRAFTS);
}

/**
 * Returns all non-summon enemies eligible for a given act and floor (optionally filtered by tier).
 */
export function selectActEnemiesForFloor(
  act: EnemyAct,
  floor: number,
  options?: { tier?: EnemyTier; includeOptional?: boolean },
): EnemyDraftEntry[] {
  const includeOptional = options?.includeOptional ?? false;
  return ACT_ENEMY_DRAFTS.filter((e) => {
    if (e.tier === 'summon') return false;
    if (options?.tier && e.tier !== options.tier) return false;
    if (!includeOptional && e.optional) return false;
    return e.acts.includes(act) && floor >= e.floors.min && floor <= e.floors.max;
  });
}

/**
 * Returns the Act Keeper boss draft for Act 1 (Floor 3), Act 2 (Floor 6), or Act 3 (Floor 9).
 */
export function getActKeeperBoss(act: EnemyAct): EnemyDraftEntry {
  if (act === 1) return BOSS_ACT_1_BARROW_WARDEN;
  if (act === 2) return BOSS_ACT_2_RUST_KING;
  return BOSS_ACT_3_SEALED_THRONE;
}
