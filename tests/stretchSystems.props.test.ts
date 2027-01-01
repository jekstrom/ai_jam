/**
 * Property & contract tests for PIP — the Sword Stretch Engine Systems (docs/CONCEPT.md):
 * - Sensory Escalation (#1): monotonic escalation & granular fluid threshold up to 1e100+
 * - Micro-Jackpots (#2): bounded per-turn combos (pair, two_pair, triple, straight, all_max)
 * - Guard Hints (#3): silver sheen / blood rust foreshadowing without exposing raw alignment
 * - Mutiny, Thrall & Infamy (#4): seeded Will Clash, Thrall vs Thrown Down, wary Suspicion
 * - Die Surgery (#7): Paint Face, Weld Dice, Crack Die into Shards (exact BigNum, Monolith protected)
 * - Offline Seeded Ghost Blades (#11): 100% deterministic offline rival blade generation
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { SeededRng } from '../src/engine/rng.ts';
import {
  MAX_INFAMY,
  WILL_CLASH_SUSPICION_THRESHOLD,
  compareBigNum,
  computeGuardHint,
  computeWaryStartingSuspicion,
  crackDieIntoShards,
  evaluateMicroJackpot,
  evaluateSensoryEscalation,
  fromNumber,
  generateSeededGhostBlade,
  getPaintedFaceBonus,
  normalizeBigNum,
  paintDieFace,
  resolveWillClash,
  shouldTriggerWillClash,
  toNumber,
  weldDice,
  type SurgicalDie,
} from '../src/game/core/index.ts';

describe('Stretch Engine Systems (CONCEPT.md #1, #2, #3, #4, #7, #11)', () => {
  it('evaluates monotonic Sensory Escalation across 1 to 1e100 dice with fluid switch above 2,000', async () => {
    await check(
      'stretch.sensoryEscalation',
      fc.property(
        fc.integer({ min: 0, max: 90 }),
        fc.integer({ min: 1, max: 10 }),
        (expA, deltaExp) => {
          const low = normalizeBigNum(1, expA);
          const high = normalizeBigNum(1, expA + deltaExp);
          const resLow = evaluateSensoryEscalation(low);
          const resHigh = evaluateSensoryEscalation(high);
          expect(resHigh.tierIndex).toBeGreaterThanOrEqual(resLow.tierIndex);
          expect(resHigh.intensity).toBeGreaterThanOrEqual(resLow.intensity);
          expect(resHigh.cameraShakeScale).toBeGreaterThanOrEqual(resLow.cameraShakeScale);
          expect(resHigh.audioLayerGain).toBeGreaterThanOrEqual(resLow.audioLayerGain);
          expect(resHigh.pitchEscalationSemitones).toBeGreaterThanOrEqual(resLow.pitchEscalationSemitones);
          expect(resLow.countLabel.length).toBeGreaterThan(0);
        },
      ),
    );

    expect(evaluateSensoryEscalation(fromNumber(3)).tier).toBe('quiet_clack');
    expect(evaluateSensoryEscalation(fromNumber(3)).useGranularFluid).toBe(false);
    expect(evaluateSensoryEscalation(fromNumber(2000)).useGranularFluid).toBe(false);
    expect(evaluateSensoryEscalation(fromNumber(2001)).useGranularFluid).toBe(true);
    expect(evaluateSensoryEscalation(fromNumber(2400)).tier).toBe('sand_flood');
    expect(evaluateSensoryEscalation(fromNumber(48000)).tier).toBe('sand_flood');
    expect(evaluateSensoryEscalation(fromNumber(100000)).tier).toBe('seismic_avalanche');
    expect(evaluateSensoryEscalation(normalizeBigNum(1, 100)).tier).toBe('singularity_tide');
    expect(evaluateSensoryEscalation(normalizeBigNum(1, 100)).intensity).toBe(1);
  });

  it('detects bounded Micro-Jackpots (pair, two_pair, triple, straight, all_max) from original dice only', () => {
    const mk = (faces: number, val: number, isOriginal = true) => ({
      faces: fromNumber(faces),
      rolledValue: fromNumber(val),
      isOriginal,
    });

    // Peak Roll (all original dice rolled their max)
    const allMax = evaluateMicroJackpot([mk(6, 6), mk(10, 10), mk(20, 20)]);
    expect(allMax.kind).toBe('all_max');
    expect(toNumber(allMax.bonusDamage)).toBe(5);
    expect(allMax.bonusWillpower).toBe(1);

    // Straight (3 consecutive values)
    const straight = evaluateMicroJackpot([mk(6, 2), mk(6, 4), mk(6, 3)]);
    expect(straight.kind).toBe('straight');
    expect(toNumber(straight.bonusDamage)).toBe(4);

    // Triple (+3 dmg & +1 face)
    const triple = evaluateMicroJackpot([mk(6, 4), mk(6, 4), mk(6, 4)]);
    expect(triple.kind).toBe('triple');
    expect(toNumber(triple.bonusDamage)).toBe(3);
    expect(triple.bonusFaceDieIndex).toBe(0);

    // Two pair
    const twoPair = evaluateMicroJackpot([mk(6, 2), mk(6, 2), mk(6, 5), mk(6, 5)]);
    expect(twoPair.kind).toBe('two_pair');
    expect(toNumber(twoPair.bonusDamage)).toBe(2);

    // Single pair
    const pair = evaluateMicroJackpot([mk(6, 1), mk(6, 5), mk(6, 5)]);
    expect(pair.kind).toBe('pair');
    expect(toNumber(pair.bonusDamage)).toBe(1);

    // Copied/spilled dice (`isOriginal: false`) never trigger micro-jackpots!
    const spilledOnly = evaluateMicroJackpot([mk(6, 6, true), mk(6, 6, false), mk(6, 6, false)]);
    expect(spilledOnly.kind).toBe('none');
    expect(toNumber(spilledOnly.bonusDamage)).toBe(0);
  });

  it('computes diegetic Guard Hints between Floor 4 and Floor 7 forges without exposing raw numbers', () => {
    const vowStrong = computeGuardHint({ floor: 3, alignment: 3, currentGuard: 'guard_plain' });
    expect(vowStrong.nextForgeFloor).toBe(4);
    expect(vowStrong.tint).toBe('silver_sheen');
    expect(vowStrong.strength).toBe('strong');
    expect(vowStrong.projectedGuardId).toBe('guard_chapel_cross');
    expect(vowStrong.visualCue).toContain('Pip');

    const vowFaint = computeGuardHint({ floor: 5, alignment: 2, currentGuard: 'guard_nightbird_wings' });
    expect(vowFaint.nextForgeFloor).toBe(7);
    expect(vowFaint.tint).toBe('silver_sheen');
    expect(vowFaint.strength).toBe('faint');
    expect(vowFaint.projectedGuardId).toBe('guard_nightbird_wings');

    const devourStrong = computeGuardHint({ floor: 6, alignment: -4, currentGuard: 'guard_nightbird_wings' });
    expect(devourStrong.tint).toBe('blood_rust');
    expect(devourStrong.strength).toBe('strong');
    expect(devourStrong.projectedGuardId).toBe('guard_coiled_serpents');

    const neutral = computeGuardHint({ floor: 8, alignment: 0, currentGuard: 'guard_nightbird_wings' });
    expect(neutral.nextForgeFloor).toBeNull();
    expect(neutral.tint).toBe('neutral_iron');
    expect(neutral.strength).toBe('none');
  });

  it('resolves deterministic Willpower Clashes into Thrall vs Thrown Down and updates alignment & Infamy', async () => {
    expect(shouldTriggerWillClash(WILL_CLASH_SUSPICION_THRESHOLD - 1, false)).toBe(false);
    expect(shouldTriggerWillClash(WILL_CLASH_SUSPICION_THRESHOLD, false)).toBe(true);
    expect(shouldTriggerWillClash(WILL_CLASH_SUSPICION_THRESHOLD, true)).toBe(false);

    expect(computeWaryStartingSuspicion(0)).toBe(0);
    expect(computeWaryStartingSuspicion(1)).toBe(1);
    expect(computeWaryStartingSuspicion(3)).toBe(2);

    let sawThrall = false;
    let sawThrown = false;

    await check(
      'stretch.willClash',
      fc.property(
        fc.integer({ min: 1, max: 10000 }),
        fc.integer({ min: 0, max: 6 }),
        fc.integer({ min: 0, max: 6 }),
        fc.integer({ min: -10, max: 10 }),
        fc.integer({ min: 0, max: MAX_INFAMY }),
        (seed, willpower, hostEgo, alignment, infamy) => {
          const resA = resolveWillClash({ willpower, hostEgo, alignment, infamy }, new SeededRng(seed));
          const resB = resolveWillClash({ willpower, hostEgo, alignment, infamy }, new SeededRng(seed));
          expect(resA).toEqual(resB);
          expect(resA.deathNotchesAdded).toBe(0);
          expect(resA.alignmentAfter).toBeGreaterThanOrEqual(-10);
          expect(resA.alignmentAfter).toBeLessThanOrEqual(10);
          expect(resA.infamyAfter).toBe(Math.min(MAX_INFAMY, infamy + 1));
          expect(resA.narrative).toContain('Pip');

          if (resA.outcome === 'thrall') {
            sawThrall = true;
            expect(resA.isThrall).toBe(true);
            expect(resA.enterFloorMode).toBe(false);
          } else {
            sawThrown = true;
            expect(resA.isThrall).toBe(false);
            expect(resA.enterFloorMode).toBe(true);
          }
        },
      ),
    );

    expect(sawThrall).toBe(true);
    expect(sawThrown).toBe(true);
  });

  it('performs BigNum-safe Die Surgery (Paint Face, Weld Dice, Crack Shards) while protecting Monolith', async () => {
    const d6: SurgicalDie = { id: 1, faces: fromNumber(6), isMonolith: false, paintedFaces: [] };
    const d10: SurgicalDie = { id: 2, faces: fromNumber(10), isMonolith: false, paintedFaces: [] };
    const monolith: SurgicalDie = { id: 99, faces: fromNumber(100), isMonolith: true, paintedFaces: [] };

    // Paint Face
    const painted = paintDieFace({ die: d6, faceValue: fromNumber(6), bonusDamage: fromNumber(4) });
    expect(toNumber(getPaintedFaceBonus(painted, fromNumber(6)))).toBe(4);
    expect(toNumber(getPaintedFaceBonus(painted, fromNumber(5)))).toBe(0);
    expect(() => paintDieFace({ die: d6, faceValue: fromNumber(7), bonusDamage: fromNumber(2) })).toThrow();

    // Weld Dice (including BigNum scale!)
    const { weldedDie, nextDieId } = weldDice({ dieA: painted, dieB: d10, nextDieId: 10 });
    expect(weldedDie.id).toBe(10);
    expect(nextDieId).toBe(11);
    expect(toNumber(weldedDie.faces)).toBe(16);
    expect(toNumber(getPaintedFaceBonus(weldedDie, fromNumber(6)))).toBe(4);
    expect(() => weldDice({ dieA: d6, dieB: monolith, nextDieId: 12 })).toThrow();

    // Crack into Shards (always >= 2 faces, Monolith protected)
    await check(
      'stretch.dieSurgery',
      fc.property(
        fc.integer({ min: 4, max: 10000 }),
        fc.constantFrom(2 as const, 3 as const),
        (faces, shardCount) => {
          const src: SurgicalDie = { id: 5, faces: fromNumber(faces), isMonolith: false, paintedFaces: [] };
          const cracked = crackDieIntoShards({ die: src, shardCount, nextDieId: 20 });
          expect(cracked.shards.length).toBe(shardCount);
          expect(cracked.nextDieId).toBe(20 + shardCount);
          for (const s of cracked.shards) {
            expect(compareBigNum(s.faces, fromNumber(2))).toBeGreaterThanOrEqual(0);
            expect(s.isMonolith).toBe(false);
          }
        },
      ),
    );
    expect(() => crackDieIntoShards({ die: monolith, shardCount: 2, nextDieId: 30 })).toThrow();
    expect(() => crackDieIntoShards({ die: { id: 6, faces: fromNumber(3), isMonolith: false, paintedFaces: [] }, shardCount: 2, nextDieId: 30 })).toThrow();
  });

  it('generates deterministic offline Seeded Ghost Blades across floors 1-9', () => {
    for (let floor = 1; floor <= 9; floor += 1) {
      const a = generateSeededGhostBlade(42, floor, 0);
      const b = generateSeededGhostBlade(42, floor, 0);
      const c = generateSeededGhostBlade(42, floor, 1);
      expect(a).toEqual(b);
      expect(a.floor).toBe(floor);
      expect(a.id).not.toBe(c.id);
      expect(compareBigNum(a.diceCount, fromNumber(3))).toBeGreaterThanOrEqual(0);
      expect(compareBigNum(a.maxDieFaces, fromNumber(6))).toBeGreaterThanOrEqual(0);
      expect(a.epitaph.length).toBeGreaterThan(10);
    }
  });
});
