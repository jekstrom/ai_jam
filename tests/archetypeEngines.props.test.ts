import { describe, expect, it } from 'vitest';
import {
  applyHitCountShield,
  checkVaultBounty,
  computeVeteranMultiplier,
  createRunStreams,
  evaluateCleverTray,
  evaluateHydraAvalanche,
  evaluateStrengthTray,
  fromNumber,
  getScalingRuneValue,
  paintRiggedDieFace,
  resolveBlueprintSockets,
  resolveEnemyDieMatch,
  rollExplodingChaosDie,
  stampDieSeal,
  stepScalingRune,
  temperMonolithDie,
  toNumber,
  type RiggedDie,
} from '../src/game/core/index.ts';
import { SliceLoop } from '../src/systems/sliceLoop.ts';

describe('Cast-All-At-Once & Left-to-Right Trigger Flow', () => {
  it('allows dragging/reordering dice between Attack and Parry BEFORE casting, then triggers L->R with matching odometer totals', () => {
    const loop = new SliceLoop({ seed: 42 });
    loop.pickHost('warrior');
    expect(loop.fight?.phase).toBe('awaiting_roll');

    // Move die 2 to parry before rolling, and reorder die 1 before die 0 in attack
    loop.setTray([2], 'parry');
    loop.reorderDie(1, 'attack', 0);

    const beforeCastIds = loop.fight?.dice.map((d) => ({ id: d.id, tray: d.tray })) ?? [];
    expect(beforeCastIds[0]).toEqual({ id: 2, tray: 'attack' });
    expect(beforeCastIds[1]).toEqual({ id: 1, tray: 'attack' });
    expect(beforeCastIds[2]).toEqual({ id: 3, tray: 'parry' });

    const { resolution, triggers } = loop.cast();
    expect(triggers.length).toBe(3);
    // Attack dice fire first L->R in exact reordered placement, then Parry dice L->R
    expect(triggers[0].tray).toBe('attack');
    expect(triggers[0].dieId).toBe(2);
    expect(triggers[1].tray).toBe('attack');
    expect(triggers[1].dieId).toBe(1);
    expect(triggers[2].tray).toBe('parry');
    expect(triggers[2].dieId).toBe(3);

    // Final odometer totals must equal resolved Attack Damage and Parry Total
    const last = triggers[triggers.length - 1];
    expect(last.runningAttackTotal).toBe(Math.round(toNumber(resolution.attackDamage)));
    expect(last.runningParryTotal).toBe(Math.round(toNumber(resolution.parryTotal)));
  });
});

describe('Archetype Engines & Balatro-Style Mechanics', () => {
  it('Strength: Planet-Cracker Die scales quadratically with Mannaz + Berkano empty slots and spills overkill', () => {
    let mono = { id: 1, faces: 6, bonusPips: 0 };
    mono = temperMonolithDie(mono, 20);
    expect(mono.bonusPips).toBe(20);

    // Single die (rolled 6 + 20 bonus = 26) * 20 (Mannaz) * 8 (Berkano 3 empty slots) = 4160
    const res = evaluateStrengthTray({
      dice: [{ rolledValue: 6, bonusPips: mono.bonusPips }],
      maxTraySlots: 4,
      hasMannaz: true,
      hasBerkano: true,
      enemyRemainingHp: fromNumber(1000),
    });
    expect(res.mannazApplied).toBe(true);
    expect(res.emptySlotMultiplier).toBe(8);
    expect(toNumber(res.totalPower)).toBe(4160);
    expect(toNumber(res.overkillSpill)).toBe(3160);
    expect(res.moltenTier).toBe(2);
  });

  it('Chaos: Exploding Hyper-Die enforces Face-Floor, Side-Scaling, and reality-warping thresholds', () => {
    const rng = createRunStreams(1337).dice;
    const res = rollExplodingChaosDie({
      faces: 100,
      rng,
      hasFaceFloor: true,
      hasSideScaling: true,
    });
    expect(res.rolls[0]).toBeGreaterThanOrEqual(50);
    expect(res.isHyperSphere).toBe(true);
    expect(res.thresholdEffects).toContain('steal_shield');
    expect(res.thresholdEffects).toContain('stun_intent');
    expect(res.thresholdEffects).toContain('mint_gold');
  });

  it('Clever: Face Painting, Seals, Yahtzee/Pair retriggers, and Cross-Tray matching multiply power', () => {
    let die: RiggedDie = { id: 1, faces: [1, 2, 3, 4, 5, 6], seals: {} };
    die = paintRiggedDieFace(die, 0, 6);
    die = stampDieSeal(die, 0, 'retrigger');
    expect(die.faces[0]).toBe(6);
    expect(die.seals[0]).toBe('retrigger');

    const res = evaluateCleverTray({
      trayRolls: [
        { value: 6, seal: 'mult_1_5' },
        { value: 6, seal: 'retrigger' },
        { value: 6, seal: 'gold_3' },
      ],
      otherTrayValues: [6],
    });
    expect(res.setKind).toBe('three_of_a_kind');
    expect(res.retriggerCount).toBe(2);
    expect(res.crossTrayMatches).toBe(3);
    expect(res.goldEarned).toBeGreaterThan(0);
    expect(toNumber(res.totalPower)).toBeGreaterThan(80);
  });

  it('Agility: Hydra copies next die to right (0 pips itself), Uruz copies all to right, and Armor/Thorns counterplay applies', () => {
    const base = evaluateHydraAvalanche({
      orderedDice: [
        { kind: 'hydra', rolledValue: 4, faces: 6 },
        { kind: 'standard', rolledValue: 5, faces: 6 },
        { kind: 'standard', rolledValue: 3, faces: 6 },
      ],
      hasUruz: false,
      enemyFlatArmorPerHit: 2,
      enemyThornsPerHit: 1,
    });
    // Die 1 fires 1 + 4 = 5 times (5 dmg each, 3 after armor); Die 2 fires 1 time (3 dmg, 1 after armor) -> 6 hits total
    expect(base.totalHits).toBe(6);
    expect(toNumber(base.rawDamage)).toBe(28);
    expect(toNumber(base.damageAfterArmor)).toBe(16);
    expect(base.thornsDamageTaken).toBe(6);

    const uruz = evaluateHydraAvalanche({
      orderedDice: [
        { kind: 'hydra', rolledValue: 4, faces: 6 },
        { kind: 'standard', rolledValue: 5, faces: 6 },
        { kind: 'standard', rolledValue: 3, faces: 6 },
      ],
      hasUruz: true,
    });
    // Both standard dice get +4 copies -> 5 + 5 = 10 hits
    expect(uruz.totalHits).toBe(10);
  });

  it('Scaling Runes, Blueprint Copy-Right, Veteran Multipliers, and Enemy Puzzles resolve deterministically', () => {
    const parryRune = stepScalingRune({ kind: 'parry_mult', stacks: 0 }, 3);
    expect(getScalingRuneValue(parryRune).mult).toBeCloseTo(1.6, 5);

    const rollOneRune = stepScalingRune({ kind: 'roll_one_pips', stacks: 0 }, 4);
    expect(getScalingRuneValue(rollOneRune).bonusPips).toBe(8);

    expect(resolveBlueprintSockets(['blueprint', 'blueprint', 'mannaz', null])).toEqual([
      'mannaz',
      'mannaz',
      'mannaz',
      null,
    ]);

    expect(resolveEnemyDieMatch({ enemyDieFace: 5, parryDieFaces: [2, 5], enemyAttackAmount: 7 })).toEqual({
      matched: true,
      reflectedDamage: 14,
      stunnedEnemy: true,
    });
    expect(checkVaultBounty(14, 12, 15, 50)).toEqual({ cracked: true, goldAwarded: 50 });
    expect(applyHitCountShield(3, 3)).toEqual({ shieldRemaining: 0, shattered: true });
    expect(computeVeteranMultiplier(4)).toBeCloseTo(1.6, 5);
  });
});
