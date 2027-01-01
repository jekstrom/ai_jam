/**
 * Property tests for docs/ENEMY_EFFECTS.md schemas, rules text templates,
 * <= 3 badge telegraph priority cap, legacy intent normalization, and roster validation.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { asContentId } from '../src/content/ids.ts';
import {
  EnemyDraftEntrySchema,
  EnemyEffectSchema,
  EnemyEncounterDraftSchema,
  MAX_TELEGRAPH_BADGES,
  buildIntentTelegraph,
  normalizeLegacyIntent,
  renderEnemyEffectText,
  validateEnemyDraftSet,
  type EnemyDraftEntry,
  type EnemyEffect,
  type EnemyEncounterDraft,
} from '../src/content/enemyEffectsSchema.ts';

const SAMPLE_EFFECTS: readonly EnemyEffect[] = [
  { kind: 'damage', amount: 6, target: 'host', parry: 'full' },
  { kind: 'damage', amount: 3, target: 'steel', parry: 'none' },
  { kind: 'damage', amount: 8, target: 'host', parry: 'partial', parryPercent: 50 },
  { kind: 'multiHit', hits: 4, amountPerHit: 2, target: 'host' },
  { kind: 'bleed', amountPerTurn: 2, turns: 3 },
  { kind: 'drain', amount: 5, parry: 'full', healRatio: 1 },
  { kind: 'heal', amount: 6, target: 'self' },
  { kind: 'gainArmor', source: 'flat', amount: 8 },
  { kind: 'gainArmor', source: 'parriedDamage', ratio: 1 },
  { kind: 'bindDie', count: 1, selector: 'highest', turns: 1 },
  { kind: 'swallowDie', count: 1, selector: 'highest', bonusFacesOnReturn: 2 },
  { kind: 'stealDie', count: 1, selector: 'lowest', duration: 'turns', turns: 2 },
  { kind: 'curseFace', mode: 'randomSeeded' },
  { kind: 'petrifyDie', count: 1, selector: 'highest', lockedValue: 1, duration: 'fight' },
  { kind: 'removeFace', amount: 1, scope: 'parryDice', duration: 'fight', minFaces: 2 },
  { kind: 'armorFloor', minDieValue: 4 },
  { kind: 'cage', threshold: 10, cageHp: 12, decayPerTurn: 2, blocksEnemyDamage: true },
  { kind: 'summon', enemyId: asContentId('enemy_slime_ling'), count: 1, maxBodies: 4, placement: 'right' },
  { kind: 'splitOnBigHit', threshold: 12, intoCount: 2, maxGenerations: 2, maxBodies: 4 },
  { kind: 'copyHighestDie', multiplier: 1.5, target: 'host', parry: 'full', fallbackAmount: 4 },
  { kind: 'rustSocket', count: 1, selector: 'leftmost', untilDeath: true },
  { kind: 'rerollCost', amount: 2, target: 'host' },
  { kind: 'blockHostSwap', duration: 'whileAlive' },
  { kind: 'infection', stacks: 2, damagePerStack: 1, carriesToNextHost: true },
  { kind: 'scaleWithDiceCount', baseAmount: 4, k: 1.5, maxMultiplier: 10, target: 'host', parry: 'full' },
  { kind: 'scaleWithAlignment', baseAmount: 4, perPoint: 1, direction: 'abs', target: 'host', parry: 'full' },
  { kind: 'execute', hpBelowPct: 30, amount: 7, parryToSurvive: 'full', target: 'host' },
  { kind: 'stun', target: 'self', turns: 1 },
  { kind: 'eatDiceInZone', zoneCount: 2, duration: 'fight' },
  { kind: 'absorbRolledFace', faceValue: 1, scope: 'attackDice', duration: 'fight' },
  { kind: 'healOnParryParity', parity: 'even', healMode: 'dieValue' },
  { kind: 'rivalParry', parryDiceCount: 2, parryDieFaces: 6, bladeHeatRate: 0.1, lockSteelLoss: 2 },
  { kind: 'reflect', condition: 'emptyParryTray', onTriggerEffects: [{ kind: 'stun', target: 'self', turns: 1 }] },
];

describe('ENEMY_EFFECTS.md schemas, rules text, telegraphs, and roster validator', () => {
  it('validates all 30 effect kinds, renders non-empty rules text, and enforces <= 3 telegraph badges sorted by priority', async () => {
    for (const eff of SAMPLE_EFFECTS) {
      const parsed = EnemyEffectSchema.parse(eff);
      const text = renderEnemyEffectText(parsed);
      expect(text.length).toBeGreaterThan(5);
      const badges = buildIntentTelegraph([parsed]);
      expect(badges.length).toBe(1);
    }

    // Legacy normalization check (host -> full parry, steel -> none parry).
    expect(normalizeLegacyIntent({ name: 'Stab', amount: 4 }, 'host')).toEqual([
      { kind: 'damage', amount: 4, target: 'host', parry: 'full' },
    ]);
    expect(normalizeLegacyIntent({ name: 'Acid', amount: 3 }, 'steel')).toEqual([
      { kind: 'damage', amount: 3, target: 'steel', parry: 'none' },
    ]);

    // Property test: any combination of 1..10 effects yields 1..3 telegraph badges in non-decreasing priority order,
    // and execute (priority 1) always ranks ahead of lower-priority effects.
    await check(
      'enemyEffects.telegraphCapAndPriority',
      fc.property(
        fc.array(fc.constantFrom(...SAMPLE_EFFECTS), { minLength: 1, maxLength: 10 }),
        (effects) => {
          const badges = buildIntentTelegraph(effects);
          expect(badges.length).toBeGreaterThanOrEqual(1);
          expect(badges.length).toBeLessThanOrEqual(MAX_TELEGRAPH_BADGES);
          for (let i = 1; i < badges.length; i += 1) {
            expect(badges[i].priority).toBeGreaterThanOrEqual(badges[i - 1].priority);
          }
          if (effects.some((e) => e.kind === 'execute')) {
            expect(badges[0].kind).toBe('execute');
          }
        },
      ),
    );
  });

  it('validates cross-references across enemy drafts and multi-body encounters', () => {
    const slime: EnemyDraftEntry = EnemyDraftEntrySchema.parse({
      schemaVersion: 1,
      id: 'enemy_slime_ling',
      kind: 'entity',
      name: 'Slime Spawn',
      description: 'Acidic drop split from its mother.',
      tags: ['act1', 'summon'],
      tier: 'summon',
      acts: [1],
      floors: { min: 1, max: 3 },
      enemy: {
        hp: 10,
        target: 'steel',
        intents: [{ name: 'Spit', amount: 2 }],
      },
    });
    const mother: EnemyDraftEntry = EnemyDraftEntrySchema.parse({
      schemaVersion: 1,
      id: 'enemy_mother_ooze',
      kind: 'entity',
      name: 'Mother Ooze',
      description: 'A heaving sac of caustic tallow.',
      tags: ['act1', 'elite'],
      tier: 'elite',
      acts: [1],
      floors: { min: 2, max: 3 },
      enemy: {
        hp: { mantissa: 6, exp10: 1 },
        target: 'steel',
        pattern: {
          kind: 'windup',
          chargeTurns: 1,
          chargeIntent: {
            name: 'Swell',
            effects: [{ kind: 'summon', enemyId: 'enemy_slime_ling', count: 1, maxBodies: 4, placement: 'right' }],
          },
          payoffIntent: {
            name: 'Deluge',
            effects: [{ kind: 'damage', amount: 5, target: 'steel', parry: 'none' }],
          },
        },
        triggers: [
          {
            id: 'split_trigger',
            on: 'onHurtByAtLeast',
            threshold: 15,
            effects: [{ kind: 'splitOnBigHit', threshold: 15, intoCount: 2, maxGenerations: 2, maxBodies: 4 }],
          },
        ],
      },
    });
    const encounter: EnemyEncounterDraft = EnemyEncounterDraftSchema.parse({
      schemaVersion: 1,
      id: 'encounter_ooze_brood',
      kind: 'encounter',
      name: 'The Ooze Brood',
      description: 'Mother and spawn hiss across the flagstones.',
      tags: ['act1'],
      tier: 'elite',
      acts: [1],
      floors: { min: 2, max: 3 },
      bodies: [{ enemyId: 'enemy_mother_ooze' }, { enemyId: 'enemy_slime_ling' }],
      attackMode: 'all',
      overkillCarries: true,
    });

    expect(validateEnemyDraftSet([slime, mother], [encounter])).toEqual({ valid: true, issues: [] });

    // Missing summon target fails validation cleanly.
    const broken = validateEnemyDraftSet([mother], [encounter]);
    expect(broken.valid).toBe(false);
    expect(broken.issues.some((i) => i.code === 'DANGLING_ENEMY_REF')).toBe(true);
  });
});
